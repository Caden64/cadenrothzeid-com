import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import base from '../wrangler.json' with { type: 'json' };
import { configure, isProductionProtected } from './configure-cloudflare.mjs';

export const wrangler = fileURLToPath(
  new URL('../node_modules/wrangler/bin/wrangler.js', import.meta.url),
);
const root = fileURLToPath(new URL('../', import.meta.url));
const source = join(root, base.assets.directory);

// Inspect and scan the build's inline code once when staging several environments from it.
async function inspectBuild() {
  const { inlineHashes, inspectAssets } = await import('./deployment-assets.mjs');
  const assets = await inspectAssets(source);
  const hashes = await inlineHashes(source, assets);
  return { assets, hashes };
}

export async function stageWorker(directory, environment, publicProduction, hashes, assets) {
  // Lazy so PR cleanup, which only needs `wrangler`, can run without installed packages.
  const { copyAssets, writeAssetHeaders } = await import('./deployment-assets.mjs');
  const assetsDirectory = join(directory, 'assets');
  const inventory = await copyAssets(source, assetsDirectory, await assets);
  await writeAssetHeaders(assetsDirectory, inventory, {
    production: environment === 'production',
    publicProduction,
    hashes: await hashes,
  });
  const { $schema, ...config } = base;
  const path = join(directory, 'wrangler.json');
  await writeFile(
    path,
    JSON.stringify({
      ...config,
      // The staged config lives in a temporary directory, so point Wrangler at the repo's Worker.
      main: join(root, config.main),
      assets: { ...config.assets, directory: './assets' },
    }),
  );
  return path;
}

function run(command, args) {
  return new Promise((resolve, reject) => {
    // The banner's npm update check is a registry request on every run; skip it unless overridden.
    const env = { WRANGLER_HIDE_BANNER: 'true', ...process.env };
    const child = spawn(command, args, { cwd: root, env, stdio: 'inherit' });
    child.on('error', reject);
    child.on('exit', (code, signal) =>
      code === 0 ? resolve() : reject(new Error(`Wrangler failed (${signal ?? code}).`)),
    );
  });
}

async function settle(promises) {
  const results = await Promise.allSettled(promises);
  const failure = results.find((result) => result.status === 'rejected');
  if (failure) throw failure.reason;
  return results.map((result) => result.value);
}

async function deploy(
  environment,
  { dryRun = false, publicProduction = false, hashes, assets } = {},
) {
  const directory = await mkdtemp(join(tmpdir(), 'portfolio-worker-'));
  try {
    // Staging is local, so it overlaps the Access API calls that must finish before Wrangler.
    const [config] = await settle([
      stageWorker(directory, environment, publicProduction, hashes, assets),
      dryRun || configure(environment),
    ]);
    const args = [wrangler, 'deploy', '--env', environment, '--config', config];
    if (dryRun) args.push('--dry-run');
    await run(process.execPath, args);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const [environment] = process.argv.slice(2);
    if (environment === 'check') {
      // Each dry run stages its own temporary directory, so both can run at once.
      const build = inspectBuild();
      build.catch(() => {});
      const assets = build.then((info) => info.assets);
      const hashes = build.then((info) => info.hashes);
      assets.catch(() => {});
      hashes.catch(() => {});
      await settle([
        deploy('preview', { dryRun: true, hashes, assets }),
        deploy('production', { dryRun: true, publicProduction: true, hashes, assets }),
      ]);
    } else if (['preview', 'production'].includes(environment)) {
      await deploy(environment, {
        publicProduction: environment === 'production' && !isProductionProtected(),
      });
    } else {
      throw new Error('Usage: node scripts/deploy-workers.mjs preview|production|check');
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
