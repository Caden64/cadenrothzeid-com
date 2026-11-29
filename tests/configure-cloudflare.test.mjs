import assert from "node:assert/strict";
import { test } from "node:test";
import { configure } from "../scripts/configure-cloudflare.mjs";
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
    return Response.json(responses.shift());
  });
  return calls;
}

const success = result => ({ success: true, result });

test("production defaults to a hostname-wide policy for only the allowed emails", async t => {
  const calls = mockCloudflare(t, [success([]), success({ id: "new-app" })], {
    ACCESS_ALLOWED_EMAILS: "Viewer@example.com, viewer@example.com",
    PROTECT_PRODUCTION: "",
  });
  await configure("production");
  assert.deepEqual(calls.map(call => call.method), ["GET", "POST"]);
  const desired = application("production");
  const body = calls[1].body;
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
    success([application("preview"), application("production")]), success({}),
  ], { PROTECT_PRODUCTION: "false" });
  await configure("production");
  assert.deepEqual(calls.map(call => call.method), ["GET", "DELETE"]);
  assert.match(calls[1].pathname, /\/access\/apps\/production-id$/);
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
    { ...success([app]), result_info: { total_pages: 2 } },
    { ...success([conflict]), result_info: { total_pages: 2 } },
  ], { PROTECT_PRODUCTION: "false" });
  await assert.rejects(configure("production"), /Conflicting Access application/);
  assert.deepEqual(calls.map(call => [call.method, call.searchParams.get("page")]), [["GET", "1"], ["GET", "2"]]);
});

test("an Access API failure rejects the deployment prerequisite", async t => {
  const calls = mockCloudflare(t, [
    success([]), { success: false, errors: [{ message: "Insufficient permission" }] },
  ]);
  await assert.rejects(configure("preview"), /Insufficient permission/);
  assert.deepEqual(calls.map(call => call.method), ["GET", "POST"]);
});
