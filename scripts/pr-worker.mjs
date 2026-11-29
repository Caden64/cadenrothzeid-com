import { execFileSync } from "node:child_process";
import { copyFile, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import base from "../wrangler.json" with { type: "json" };
import { accountRequest, configureAccess, previewDomain, protectPreviews } from "./configure-cloudflare.mjs";

function preview(number) {
  if (!/^[1-9]\d*$/.test(number) || !Number.isSafeInteger(Number(number))) {
    throw new Error("Expected a positive decimal PR number.");
  }
  return {
    worker: `caden-portfolio-pr-${number}`,
    host: `pr-${number}-preview.rothzeid.com`,
    appName: `Caden portfolio (PR ${number})`,
  };
}

async function copyAssets(source, destination) {
  // Git symlinks can also replace an ancestor of the requested dist directory.
  if (relative(resolve(source), await realpath(source)) !== "" || !(await lstat(source)).isDirectory()) {
    throw new Error("The asset root must be a directory without symlink components.");
  }
  const wellKnownDirectory = join(source, ".well-known");
  async function copyDirectory(from, to) {
    await mkdir(to);
    for (const entry of await readdir(from, { withFileTypes: true })) {
      const name = entry.name;
      const securityFile = from === wellKnownDirectory && name === "security.txt" && entry.isFile();
      const securityDirectory = from === source && name === ".well-known" && entry.isDirectory();
      const controlFile = /^(?:_worker\.js|_routes\.json|_redirects|_headers|wrangler\.(?:toml|jsonc?)|node_modules)$/i.test(name);
      if (controlFile || (name.startsWith(".") && !securityDirectory) ||
          (from === wellKnownDirectory && !securityFile)) {
        throw new Error(`Unexpected control file in the asset directory: ${JSON.stringify(name)}`);
      }
      const path = join(from, name);
      if (entry.isDirectory()) await copyDirectory(path, join(to, name));
      else if (entry.isFile()) await copyFile(path, join(to, name));
      else throw new Error("The preview assets must contain only regular files and directories.");
    }
  }
  await copyDirectory(source, destination);
  if (!(await lstat(join(destination, "index.html"))).isFile()) throw new Error("Missing preview index.html.");
}

async function workerDomain({ host, worker }) {
  // A hostname attached elsewhere or a Worker serving another domain needs manual review.
  const [atHost, onWorker] = await Promise.all([
    accountRequest(`/workers/domains?hostname=${host}`),
    accountRequest(`/workers/domains?service=${worker}`),
  ]);
  for (const { result, result_info } of [atHost, onWorker]) {
    if (result.length > 1 || result_info?.total_pages > 1 ||
        result.some(d => !d.id || d.hostname !== host || d.service !== worker || d.environment !== "production")) {
      throw new Error(`Conflicting Worker custom domain for ${host}.`);
    }
  }
  if (atHost.result[0]?.id !== onWorker.result[0]?.id) {
    throw new Error(`Worker domain is changing for ${host}. Retry after Cloudflare has settled.`);
  }
  return atHost.result[0];
}

async function readPreviewRecord(path, name) {
  let records;
  try {
    records = (await readFile(path, "utf8")).trim().split(/\r?\n/).map(line => JSON.parse(line));
  } catch (cause) {
    throw new Error(`Could not read Wrangler preview output for ${name}.`, { cause });
  }
  const previews = records.filter(record => record?.type === "preview");
  const [record] = previews;
  if (previews.length !== 1 || record.version !== 1 ||
      record.worker_name !== base.env.production.name || record.preview_name !== name ||
      ![record.preview_id, record.deployment_id].every(id => typeof id === "string" && /^[a-z0-9-]+$/i.test(id)) ||
      ![record.preview_urls, record.deployment_urls].every(urls =>
        Array.isArray(urls) && urls.every(url => typeof url === "string"))) {
    throw new Error("Expected one Wrangler preview record for the selected Worker and PR.");
  }
  return record;
}

export async function publishPreview(directory, number, execute = execFileSync) {
  const wrangler = fileURLToPath(new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url));
  preview(number);
  const name = `pr-${number}`;
  const outputDirectory = await mkdtemp(join(tmpdir(), "portfolio-wrangler-"));
  try {
    const outputPath = join(outputDirectory, "preview.jsonl");
    execute(process.execPath, [wrangler, "preview", "--name", name, "--ignore-base-config", "--json", "--config", "wrangler.json"], {
      cwd: directory,
      env: { ...process.env, WRANGLER_OUTPUT_FILE_PATH: outputPath },
      // Wrangler can print asset progress on stdout even with --json.
      stdio: ["ignore", "ignore", "inherit"],
    });
    const record = await readPreviewRecord(outputPath, name);
    const expected = `https://${name}.${previewDomain}`;
    const urls = [...record.preview_urls, ...record.deployment_urls];
    if (!record.preview_urls.includes(expected) || urls.some(url => {
      const parsed = new URL(url);
      return parsed.protocol !== "https:" || !parsed.hostname.endsWith(`.${previewDomain}`);
    })) {
      throw new Error("Preview URL is not ready or an unexpected host is enabled. Keeping the legacy preview; retry after domain provisioning.");
    }
  } finally {
    await rm(outputDirectory, { recursive: true, force: true });
  }
}

async function configurePreviewDomain() {
  const worker = base.env.production.name;
  const [{ result: subdomain }, atHost, onWorker] = await Promise.all([
    accountRequest(`/workers/scripts/${worker}/subdomain`),
    accountRequest(`/workers/domains?hostname=${previewDomain}`),
    accountRequest(`/workers/domains?service=${worker}`),
  ]);
  if (subdomain.enabled !== false || subdomain.previews_enabled !== false) {
    throw new Error("Disable workers.dev and version URLs before publishing private previews.");
  }
  const productionHost = base.env.production.routes[0].pattern;
  const production = onWorker.result.find(d => d.hostname === productionHost);
  if (!production?.zone_id || production.service !== worker || production.previews_enabled !== false ||
      onWorker.result_info?.total_pages > 1 || atHost.result_info?.total_pages > 1 || atHost.result.length > 1 ||
      onWorker.result.some(d => d.hostname !== productionHost && d.hostname !== previewDomain) ||
      atHost.result.some(d => d.service !== worker || d.hostname !== previewDomain || d.enabled !== false)) {
    throw new Error("Conflicting Worker preview domains. Production routing was not changed.");
  }
  await protectPreviews();
  if (atHost.result[0]?.previews_enabled !== true) {
    // Attach only the preview hostname; never upload or deploy a production version.
    await accountRequest("/workers/domains", "PUT", {
      hostname: previewDomain, service: worker, zone_id: production.zone_id,
      environment: "production", enabled: false, previews_enabled: true,
    });
  }
}

export async function deployPreview(number, source, publish = publishPreview) {
  preview(number);
  const directory = await mkdtemp(join(tmpdir(), "portfolio-pr-"));
  try {
    await copyAssets(source, join(directory, "assets"));
    await writeFile(join(directory, "wrangler.json"), JSON.stringify({
      name: base.env.production.name, compatibility_date: base.compatibility_date,
      workers_dev: false, preview_urls: false, assets: { directory: "./assets" },
      previews: {},
    }));
    await configurePreviewDomain();
    await publish(directory, number);
    // Only retire the old PR Worker after the native preview was published.
    await deleteLegacyPreview(number);
    console.log(`Deployed PR ${number} to https://pr-${number}.${previewDomain}`);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export async function deletePreview(number) {
  preview(number);
  try {
    await accountRequest(`/workers/workers/${base.env.production.name}/previews/pr-${number}`, "DELETE");
  } catch (error) {
    if (error.status !== 404 || !error.codes?.includes(10025)) throw error;
  }
  // The shared preview domain and wildcard Access app must survive other PRs closing.
  await deleteLegacyPreview(number);
}

export async function deleteLegacyPreview(number) {
  const target = preview(number);
  const domain = await workerDomain(target);
  if (domain) await accountRequest(`/workers/domains/${encodeURIComponent(domain.id)}`, "DELETE");
  try {
    await accountRequest(`/workers/scripts/${target.worker}`, "DELETE");
  } catch (error) {
    // Wrangler recognizes both codes for a missing Worker.
    if (error.status !== 404 || !error.codes?.some(code => code === 10007 || code === 10090)) throw error;
  }
  await configureAccess(target.host, target.appName, false);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [action, number, source, ...extra] = process.argv.slice(2);
  try {
    if (action === "deploy" && source && !extra.length) await deployPreview(number, source);
    else if (action === "delete" && number && !source) await deletePreview(number);
    else throw new Error("Usage: node scripts/pr-worker.mjs deploy PR_NUMBER ASSETS_DIR | delete PR_NUMBER");
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
