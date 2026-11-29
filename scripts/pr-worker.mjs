import { execFileSync } from "node:child_process";
import { copyFile, lstat, mkdir, mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import base from "../wrangler.json" with { type: "json" };
import { accountRequest, configureAccess } from "./configure-cloudflare.mjs";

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
  async function copyDirectory(from, to) {
    await mkdir(to);
    for (const entry of await readdir(from, { withFileTypes: true })) {
      const name = entry.name;
      if (name.startsWith(".") || /^(?:_worker\.js|_routes\.json|_redirects|_headers|wrangler\.(?:toml|jsonc?)|node_modules)$/i.test(name)) {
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

export async function deployPreview(number, source, publish = directory => {
  const wrangler = fileURLToPath(new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url));
  execFileSync(process.execPath, [wrangler, "deploy", "--config", "wrangler.json"], { cwd: directory, stdio: "inherit" });
}) {
  const target = preview(number);
  const directory = await mkdtemp(join(tmpdir(), "portfolio-pr-"));
  try {
    await copyAssets(source, join(directory, "assets"));
    await writeFile(join(directory, "wrangler.json"), JSON.stringify({
      name: target.worker, compatibility_date: base.compatibility_date,
      workers_dev: false, preview_urls: false, assets: { directory: "./assets" },
      routes: [{ pattern: target.host, custom_domain: true, enabled: true, previews_enabled: false }],
    }));
    await workerDomain(target);
    await configureAccess(target.host, target.appName, true);
    await publish(directory);
    console.log(`Deployed PR ${number} to https://${target.host}`);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export async function deletePreview(number) {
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
