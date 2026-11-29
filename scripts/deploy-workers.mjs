import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import base from '../wrangler.json' with { type: 'json' };
import { configure, isProductionProtected } from './configure-cloudflare.mjs';
import { copyAssets, writeAssetHeaders } from './deployment-assets.mjs';

export const wrangler = fileURLToPath(
  new URL('../node_modules/wrangler/bin/wrangler.js', import.meta.url),
);
const root = fileURLToPath(new URL('../', import.meta.url));

export async function stageWorker(directory, environment, publicProduction) {
  const assetsDirectory = join(directory, 'assets');
  const inventory = await copyAssets(join(root, base.assets.directory), assetsDirectory);
  await writeAssetHeaders(assetsDirectory, inventory, {
    production: environment === 'production',
    publicProduction,
  });
  const { $schema, ...config } = base;
  const path = join(directory, 'wrangler.json');
  await writeFile(
    path,
    JSON.stringify({ ...config, assets: { ...config.assets, directory: './assets' } }),
  );
  return path;
}

async function deploy(environment, { dryRun = false, publicProduction = false } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'portfolio-worker-'));
  try {
    const config = await stageWorker(directory, environment, publicProduction);
    if (!dryRun) await configure(environment);
    const args = [wrangler, 'deploy', '--env', environment, '--config', config];
    if (dryRun) args.push('--dry-run');
    execFileSync(process.execPath, args, { cwd: root, stdio: 'inherit' });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const [environment] = process.argv.slice(2);
    if (environment === 'check') {
      await deploy('preview', { dryRun: true });
      await deploy('production', { dryRun: true, publicProduction: true });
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
