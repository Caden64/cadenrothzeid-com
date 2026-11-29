import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { configure } from "../scripts/configure-cloudflare.mjs";
import { deployPreview, deletePreview, deleteLegacyPreview, publishPreview } from "../scripts/pr-worker.mjs";
import config from "../wrangler.json" with { type: "json" };

function application(environment) {
  const domain = config.env[environment].routes[0].pattern;
  return {
    id: environment + "-id",
    type: "self_hosted",
    name: `Caden portfolio (${environment})`,
    domain,
    destinations: [{ type: "public", uri: domain }],
  };
}

function mockCloudflare(t, responses, settings = {}) {
  const originalEnv = process.env;
  t.after(() => { process.env = originalEnv; });
  process.env = {
    ...originalEnv,
    CLOUDFLARE_ACCOUNT_ID: "test-account",
    CLOUDFLARE_API_TOKEN: "test-token",
    ACCESS_ALLOWED_EMAILS: "viewer@example.com",
    PROTECT_PRODUCTION: "",
    ...settings,
  };
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const { pathname, searchParams } = new URL(url);
    const method = options.method ?? "GET";
    const body = options.body && JSON.parse(options.body);
    calls.push({ method, pathname, searchParams, body });
    assert.ok(responses.length, `Unexpected ${method} ${pathname}`);
    const next = responses.shift();
    return next instanceof Response ? next : Response.json(next);
  });
  return calls;
}

const success = result => ({ success: true, result });

test("production defaults to a hostname-wide policy for only the allowed emails", async t => {
  const calls = mockCloudflare(t, [success([]), success({}), success([]), success({ id: "new-app" })], {
    ACCESS_ALLOWED_EMAILS: "Viewer@example.com, viewer@example.com",
    PROTECT_PRODUCTION: "",
  });
  await configure("production");
  assert.deepEqual(calls.map(call => call.method), ["GET", "POST", "GET", "POST"]);
  const desired = application("production");
  const body = calls[3].body;
  assert.equal(body.domain, desired.domain);
  assert.deepEqual(body.destinations, desired.destinations);
  assert.equal(body.policies.length, 1);
  assert.equal(body.policies[0].decision, "allow");
  assert.deepEqual(body.policies[0].include, [{ email: { email: "viewer@example.com" } }]);
});

test("preview stays private when production is public and an unchanged policy needs no writes", async t => {
  const policy = {
    id: "policy-id", name: "Portfolio viewers", decision: "allow",
    include: [{ email: { email: "viewer@example.com" } }],
  };
  const calls = mockCloudflare(t, [success([application("preview")]), success([policy])], {
    PROTECT_PRODUCTION: "false",
  });
  await configure("preview");
  assert.deepEqual(calls.map(call => call.method), ["GET", "GET"]);
});

test("the public switch removes only the production application", async t => {
  const calls = mockCloudflare(t, [
    success([]), success({}), success([application("preview"), application("production")]), success({}),
  ], { PROTECT_PRODUCTION: "false" });
  await configure("production");
  assert.deepEqual(calls.map(call => call.method), ["GET", "POST", "GET", "DELETE"]);
  assert.match(calls[3].pathname, /\/access\/apps\/production-id$/);
});

test("an allowlist change updates the existing preview policy", async t => {
  const policy = {
    id: "existing-policy", name: "Portfolio viewers", decision: "allow",
    include: [{ email: { email: "former@example.com" } }],
  };
  const calls = mockCloudflare(t, [
    success([application("preview")]), success([policy]), success({}),
  ]);
  await configure("preview");
  assert.deepEqual(calls.map(call => call.method), ["GET", "GET", "PUT"]);
  assert.match(calls[2].pathname, /\/preview-id\/policies\/existing-policy$/);
  assert.deepEqual(calls[2].body.include, [{ email: { email: "viewer@example.com" } }]);
});

test("a conflicting path on a later results page prevents any write", async t => {
  const app = application("production");
  const conflict = { type: "self_hosted", name: "Existing application", domain: app.domain + "/admin" };
  const calls = mockCloudflare(t, [
    success([]), success({}), { ...success([app]), result_info: { total_pages: 2 } },
    { ...success([conflict]), result_info: { total_pages: 2 } },
  ], { PROTECT_PRODUCTION: "false" });
  await assert.rejects(configure("production"), /Conflicting Access application/);
  assert.deepEqual(calls.slice(2).map(call => [call.method, call.searchParams.get("page")]), [["GET", "1"], ["GET", "2"]]);
});

test("an Access API failure rejects the deployment prerequisite", async t => {
  const calls = mockCloudflare(t, [
    success([]), { success: false, errors: [{ message: "Insufficient permission" }] },
  ]);
  await assert.rejects(configure("preview"), /Insufficient permission/);
  assert.deepEqual(calls.map(call => call.method), ["GET", "POST"]);
});

const prDomain = {
  id: "domain-123", hostname: "pr-17-preview.rothzeid.com", service: "caden-portfolio-pr-17", environment: "production",
};
const prApp = { id: "pr-app", type: "self_hosted", name: "Caden portfolio (PR 17)", domain: prDomain.hostname };

async function assetDirectory(t) {
  const directory = await mkdtemp(join(tmpdir(), "portfolio-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, "index.html"), "<h1>PR preview</h1>");
  return directory;
}

const productionDomain = { hostname: "caden.rothzeid.com", service: config.env.production.name, zone_id: "zone-id", previews_enabled: false };
const nativePrerequisites = () => [success({ enabled: false, previews_enabled: false }), success([]), success([productionDomain])];
const legacyAbsent = () => [success([]), success([]), Response.json({ success: false, errors: [{ code: 10007 }] }, { status: 404 }), success([])];

test("PR deploy protects all preview URLs before attaching the preview-only domain and publishing", async t => {
  const calls = mockCloudflare(t, [...nativePrerequisites(), success([]), success({}), success({}), ...legacyAbsent()], { PROTECT_PRODUCTION: "false" });
  const source = await assetDirectory(t);
  const securityText = "Contact: mailto:security@example.com\n";
  await mkdir(join(source, ".well-known"));
  await writeFile(join(source, ".well-known", "security.txt"), securityText);
  let staged;
  await deployPreview("17", source, async (directory, number) => {
    staged = directory;
    assert.equal(number, "17");
    assert.equal(calls[4].body.domain, "*.previews.rothzeid.com");
    assert.deepEqual(calls[5].body, { hostname: "previews.rothzeid.com", service: config.env.production.name, zone_id: "zone-id", environment: "production", enabled: false, previews_enabled: true });
    const worker = JSON.parse(await readFile(join(directory, "wrangler.json"), "utf8"));
    assert.equal(worker.name, config.env.production.name);
    assert.equal(worker.workers_dev, false);
    assert.equal(worker.preview_urls, false);
    assert.deepEqual(worker.previews, {});
    assert.equal(worker.routes, undefined);
    assert.equal(await readFile(join(directory, worker.assets.directory, "index.html"), "utf8"), "<h1>PR preview</h1>");
    assert.equal(await readFile(join(directory, worker.assets.directory, ".well-known", "security.txt"), "utf8"), securityText);
  });
  assert.ok(calls.filter(c => c.method === "DELETE").every(c => !c.pathname.endsWith(config.env.production.name)));
  await assert.rejects(readFile(join(staged, "wrangler.json")), { code: "ENOENT" });
});

test("PR deploy stops before domain changes or publication when Access fails", async t => {
  const calls = mockCloudflare(t, [...nativePrerequisites(), success([]), { success: false, errors: [{ message: "Access denied" }] }]);
  await assert.rejects(deployPreview("17", await assetDirectory(t), () => assert.fail("published")), /Access denied/);
  assert.equal(calls.length, 5);
});

test("PR deploy refuses alternative public URLs", async t => {
  const responses = nativePrerequisites();
  responses[0] = success({ enabled: false, previews_enabled: true });
  const calls = mockCloudflare(t, responses);
  await assert.rejects(deployPreview("17", await assetDirectory(t), () => assert.fail("published")), /Disable workers.dev/);
  assert.ok(calls.every(c => c.method === "GET"));
});

test("PR deploy refuses a more specific Access application that could bypass the wildcard", async t => {
  mockCloudflare(t, [...nativePrerequisites(), success([{ type: "self_hosted", name: "Other", domain: "pr-17.previews.rothzeid.com/admin" }])]);
  await assert.rejects(deployPreview("17", await assetDirectory(t), () => assert.fail("published")), /Conflicting Access/);
});

test("PR deploy rejects Cloudflare control files before calling Cloudflare", async t => {
  const calls = mockCloudflare(t, []);
  const source = await assetDirectory(t);
  await writeFile(join(source, "_worker.js"), "");
  await assert.rejects(deployPreview("17", source), /control file/);
  assert.equal(calls.length, 0);
});

test("PR deploy limits the hidden asset exception to a root .well-known/security.txt file", async t => {
  const calls = mockCloudflare(t, []);

  const hiddenFile = await assetDirectory(t);
  await writeFile(join(hiddenFile, ".well-known"), "");
  await assert.rejects(deployPreview("17", hiddenFile), /control file.*\.well-known/);

  const nested = await assetDirectory(t);
  await mkdir(join(nested, "nested", ".well-known"), { recursive: true });
  await writeFile(join(nested, "nested", ".well-known", "security.txt"), "");
  await assert.rejects(deployPreview("17", nested), /control file.*\.well-known/);

  const otherFile = await assetDirectory(t);
  await mkdir(join(otherFile, ".well-known"));
  await writeFile(join(otherFile, ".well-known", "other.txt"), "");
  await assert.rejects(deployPreview("17", otherFile), /control file.*other\.txt/);

  const directory = await assetDirectory(t);
  await mkdir(join(directory, ".well-known", "security.txt"), { recursive: true });
  await assert.rejects(deployPreview("17", directory), /control file.*security\.txt/);

  assert.equal(calls.length, 0);
});

test("PR deploy rejects symlinked entries and asset root ancestors", async t => {
  mockCloudflare(t, []);
  const source = await assetDirectory(t);
  const actual = await assetDirectory(t);
  await mkdir(join(actual, "dist"));
  const linked = join(source, "linked");
  await symlink(actual, linked, "junction");
  await assert.rejects(deployPreview("17", join(linked, "dist")), /symlink/);
  await assert.rejects(deployPreview("17", source), /regular files/);
});

test("PR cleanup detaches the hostname and deletes its Worker before removing Access", async t => {
  const calls = mockCloudflare(t, [success([prDomain]), success([prDomain]), success({}),
    new Response(null, { status: 204 }), success([prApp, application("production")]), success({})]);
  await deleteLegacyPreview("17");
  assert.deepEqual(calls.filter(call => call.method === "DELETE").map(call => call.pathname), [
    "/client/v4/accounts/test-account/workers/domains/domain-123",
    "/client/v4/accounts/test-account/workers/scripts/caden-portfolio-pr-17",
    "/client/v4/accounts/test-account/access/apps/pr-app",
  ]);
});

test("PR cleanup tolerates an already removed Worker", async t => {
  const absent = Response.json({ success: false, errors: [{ code: 10007, message: "Missing Worker" }] }, { status: 404 });
  const calls = mockCloudflare(t, [success([]), success([]), absent, success([])]);
  await deleteLegacyPreview("17");
  assert.equal(calls.at(-1).method, "GET");
  assert.match(calls.at(-1).pathname, /\/access\/apps$/);
});

test("PR cleanup preserves Access when Worker removal fails", async t => {
  const calls = mockCloudflare(t, [success([]), success([]), { success: false, errors: [{ message: "In use" }] }]);
  await assert.rejects(deleteLegacyPreview("17"), /In use/);
  assert.equal(calls.length, 3);
});

test("PR cleanup rejects mismatched domains and invalid PR numbers", async t => {
  const calls = mockCloudflare(t, [success([{ ...prDomain, service: "production" }]), success([])]);
  await assert.rejects(deleteLegacyPreview("17"), /Conflicting Worker/);
  await assert.rejects(deleteLegacyPreview("../"), /decimal PR number/);
  assert.deepEqual(calls.map(call => call.method), ["GET", "GET"]);
});

test("native cleanup deletes only the selected preview and keeps shared protection", async t => {
  const calls = mockCloudflare(t, [new Response(null, { status: 204 }), ...legacyAbsent()]);
  await deletePreview("17");
  assert.equal(calls[0].pathname, "/client/v4/accounts/test-account/workers/workers/" + config.env.production.name + "/previews/pr-17");
  assert.equal(calls[0].method, "DELETE");
  assert.ok(calls.every(c => !(c.method === "DELETE" && c.pathname.includes("/access/apps/"))));
});

test("native cleanup tolerates an absent preview but stops on other errors", async t => {
  mockCloudflare(t, [Response.json({ success: false, errors: [{ code: 10025 }] }, { status: 404 }), ...legacyAbsent()]);
  await deletePreview("17");
});

test("native cleanup does not retire legacy resources after a deletion failure", async t => {
  const calls = mockCloudflare(t, [{ success: false, errors: [{ message: "Permission denied" }] }]);
  await assert.rejects(deletePreview("17"), /Permission denied/);
  assert.equal(calls.length, 1);
  await assert.rejects(deletePreview("../"), /decimal PR number/);
});

const previewRecord = {
  type: "preview",
  version: 1,
  worker_name: config.env.production.name,
  preview_name: "pr-17",
  preview_id: "preview-id",
  deployment_id: "deployment-id",
  preview_urls: ["https://pr-17.previews.rothzeid.com"],
  deployment_urls: ["https://abc-pr-17.previews.rothzeid.com"],
};

function previewOutput(...records) {
  return records.map(record => JSON.stringify(record)).join("\r\n") + "\r\n";
}

test("Wrangler publishes a named native preview even when stdout includes asset progress", async () => {
  const paths = [];
  const execute = (executable, args, options) => {
    assert.equal(executable, process.execPath);
    assert.deepEqual(args.slice(1), ["preview", "--name", "pr-17", "--ignore-base-config", "--json", "--config", "wrangler.json"]);
    assert.equal(options.cwd, "staged");
    const path = options.env.WRANGLER_OUTPUT_FILE_PATH;
    assert.equal(existsSync(path), false);
    paths.push(path);
    writeFileSync(path, previewOutput({ type: "session", version: 1 }, previewRecord));
    return '🌀 Building list of assets...\n{"preview":{"urls":[]}}';
  };
  await publishPreview("staged", "17", execute);
  await publishPreview("staged", "17", execute);
  assert.notEqual(paths[0], paths[1]);
  assert.ok(paths.every(path => !existsSync(path)));
});

test("publishing rejects invalid Wrangler records and removes temporary output", async () => {
  for (const records of [
    [{ type: "session" }],
    [previewRecord, previewRecord],
    [{ ...previewRecord, version: 2 }],
    [{ ...previewRecord, worker_name: "different-worker" }],
    [{ ...previewRecord, preview_name: "pr-18" }],
    [{ ...previewRecord, deployment_id: "" }],
    [{ ...previewRecord, deployment_urls: [42] }],
  ]) {
    let outputPath;
    await assert.rejects(publishPreview("staged", "17", (_, _args, options) => {
      outputPath = options.env.WRANGLER_OUTPUT_FILE_PATH;
      writeFileSync(outputPath, previewOutput(...records));
    }), /Expected one Wrangler preview record/);
    assert.equal(existsSync(outputPath), false);
  }
});

test("publishing requires readable Wrangler JSONL output", async () => {
  for (const output of [undefined, "{invalid JSONL}"]) {
    await assert.rejects(publishPreview("staged", "17", (_, _args, options) => {
      if (output !== undefined) writeFileSync(options.env.WRANGLER_OUTPUT_FILE_PATH, output);
      return JSON.stringify(previewRecord);
    }), /Could not read Wrangler preview output/);
  }
});

test("publishing requires the expected private URL before legacy cleanup", async () => {
  for (const record of [
    { ...previewRecord, preview_urls: [] },
    { ...previewRecord, deployment_urls: ["https://other.workers.dev"] },
    { ...previewRecord, deployment_urls: ["http://abc-pr-17.previews.rothzeid.com"] },
  ]) {
    await assert.rejects(publishPreview("staged", "17", (_, _args, options) => {
      writeFileSync(options.env.WRANGLER_OUTPUT_FILE_PATH, previewOutput(record));
    }), /Preview URL is not ready/);
  }
});

test("failed upload leaves the old PR Worker in place", async t => {
  const calls = mockCloudflare(t, [...nativePrerequisites(), success([]), success({}), success({})]);
  await assert.rejects(deployPreview("17", await assetDirectory(t), async () => { throw new Error("Upload failed"); }), /Upload failed/);
  assert.ok(calls.every(c => c.method !== "DELETE"));
});
