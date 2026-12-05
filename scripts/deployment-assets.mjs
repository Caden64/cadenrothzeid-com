import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, lstat, mkdir, opendir, readFile, realpath, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parse } from 'parse5';

const mib = 1024 * 1024;
export const assetLimits = { files: 500, fileBytes: 10 * mib, totalBytes: 64 * mib };

function validatePath(path) {
  if (path === '.well-known' || path === '.well-known/security.txt') return;
  for (const part of path.split('/')) {
    if (
      part.startsWith('.') ||
      /^(?:_worker\.js|_routes\.json|_redirects|_headers|wrangler\.(?:toml|jsonc?)|node_modules)$/i.test(
        part,
      )
    ) {
      throw new Error(`Unexpected control file in the asset directory: ${JSON.stringify(path)}`);
    }
    if (
      !part ||
      /[\\:<>"|?*\u0000-\u001f\u007f]|[ .]$/.test(part) ||
      /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)
    ) {
      throw new Error(`Invalid static asset path: ${JSON.stringify(path)}`);
    }
  }
  if (path.length > 240 || path.split('/').length > 20)
    throw new Error('Static asset path is too long or nested.');
}

function assetInventory() {
  const assets = [];
  const paths = new Set();
  let bytes = 0;
  return {
    add(path, size, oid) {
      validatePath(path);
      if (path === '.well-known') throw new Error('Expected a directory at .well-known.');
      if (!Number.isSafeInteger(size) || size < 0 || size > assetLimits.fileBytes) {
        throw new Error(
          `Static asset exceeds the ${assetLimits.fileBytes / mib} MiB file limit: ${path}`,
        );
      }
      bytes += size;
      if (assets.length >= assetLimits.files || bytes > assetLimits.totalBytes) {
        throw new Error(
          `Static assets exceed the ${assetLimits.files} file or ${assetLimits.totalBytes / mib} MiB total limit.`,
        );
      }
      const folded = path.toLowerCase();
      if (paths.has(folded)) throw new Error(`Duplicate static asset path: ${path}`);
      paths.add(folded);
      assets.push({ path, size, oid });
    },
    finish() {
      if (!assets.some((asset) => asset.path === 'index.html'))
        throw new Error('Missing static asset index.html.');
      return assets;
    },
  };
}

export async function inspectAssets(source) {
  if (
    relative(resolve(source), await realpath(source)) !== '' ||
    !(await lstat(source)).isDirectory()
  ) {
    throw new Error('The asset root must be a directory without symlink components.');
  }
  const inventory = assetInventory();
  let entries = 0;
  async function walk(path = '') {
    const directory = await opendir(join(source, path));
    for await (const entry of directory) {
      const asset = path ? `${path}/${entry.name}` : entry.name;
      validatePath(asset);
      if (asset === '.well-known/security.txt' && !entry.isFile()) {
        throw new Error(`Unexpected control file in the asset directory: ${JSON.stringify(asset)}`);
      }
      if (++entries > assetLimits.files * 2)
        throw new Error('Too many static asset directory entries.');
      if (entry.isDirectory()) await walk(asset);
      else if (entry.isFile()) inventory.add(asset, (await lstat(join(source, asset))).size);
      else throw new Error('Static assets must contain only regular files and directories.');
    }
  }
  await walk();
  return inventory.finish();
}

async function writeAssets(destination, assets, write) {
  await mkdir(destination);
  for (const asset of assets) {
    const path = join(destination, asset.path);
    await mkdir(dirname(path), { recursive: true });
    await write(asset, path);
  }
}

export async function copyAssets(source, destination) {
  const assets = await inspectAssets(source);
  await writeAssets(destination, assets, (asset, path) =>
    copyFile(join(source, asset.path), path, constants.COPYFILE_EXCL),
  );
  return assets;
}

export async function extractGitAssets(tree, destination, cwd = process.cwd()) {
  if (!/^[a-f0-9]{40}([a-f0-9]{24})?$/.test(tree))
    throw new Error('Expected a Git object ID for the static asset tree.');
  const git = (args, maxBuffer) =>
    execFileSync('git', args, { cwd, maxBuffer, stdio: ['ignore', 'pipe', 'inherit'] });
  // Read metadata before expanding any file. Do not use checkout, archive, or attributes.
  const raw = git(['ls-tree', '-rlz', tree], 1024 * 1024);
  const entries = new TextDecoder('utf-8', { fatal: true }).decode(raw).split('\0');
  entries.pop();
  const inventory = assetInventory();
  for (const entry of entries) {
    const match = /^100(?:644|755) blob ([a-f0-9]{40}(?:[a-f0-9]{24})?) +([0-9]+)\t([\s\S]+)$/.exec(
      entry,
    );
    if (!match)
      throw new Error('The preview tree must contain only regular files with relative paths.');
    const [, oid, size, path] = match;
    inventory.add(path, Number(size), oid);
  }
  const assets = inventory.finish();
  const blobs = readGitBlobs(assets, cwd);
  await writeAssets(destination, assets, async ({ oid }, path) => {
    await writeFile(path, blobs.get(oid), { flag: 'wx' });
  });
}

// Read every blob through one `git cat-file --batch` process instead of one process per file.
// Like `cat-file blob`, batch mode returns raw object bytes without filters or attributes.
function readGitBlobs(assets, cwd) {
  const expected = new Map(assets.map(({ oid, size }) => [oid, size]));
  if (!expected.size) return expected;
  const oids = [...expected.keys()];
  const total = oids.reduce((sum, oid) => sum + expected.get(oid) + oid.length + 64, 0);
  const output = execFileSync('git', ['cat-file', '--batch'], {
    cwd,
    input: `${oids.join('\n')}\n`,
    maxBuffer: Math.max(total, 1024),
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const blobs = new Map();
  let offset = 0;
  for (const oid of oids) {
    const end = output.indexOf(10, offset);
    const header = end === -1 ? '' : output.toString('utf8', offset, end);
    const size = expected.get(oid);
    if (header !== `${oid} blob ${size}` || output[end + 1 + size] !== 10)
      throw new Error('Unexpected Git blob while extracting static assets.');
    blobs.set(oid, output.subarray(end + 1, end + 1 + size));
    offset = end + 2 + size;
  }
  if (offset !== output.length)
    throw new Error('Unexpected Git output while extracting static assets.');
  return blobs;
}

export function* htmlElements(source) {
  const pending = [parse(source)];
  while (pending.length) {
    const node = pending.pop();
    if (node.tagName) yield node;
    for (const child of node.childNodes ?? []) pending.push(child);
  }
}

function addInlineHashes(html, hashes) {
  for (const { tagName, attrs, childNodes } of htmlElements(html)) {
    if (tagName !== 'script' && tagName !== 'style') continue;
    if (
      attrs.some(
        (attr) =>
          attr.name === 'src' ||
          (attr.name === 'type' && /^application\/(ld\+)?json$/i.test(attr.value)),
      )
    )
      continue;
    const code = childNodes.map((node) => node.value ?? '').join('');
    if (code.trim()) {
      const hash = createHash('sha256').update(code).digest('base64');
      hashes[tagName].add(`'sha256-${hash}'`);
    }
  }
}

export async function writeAssetHeaders(
  directory,
  assets,
  { production = false, publicProduction = false } = {},
) {
  const hashes = { script: new Set(), style: new Set() };
  for (const { path } of assets) {
    if (/\.html?$/i.test(path))
      addInlineHashes(await readFile(join(directory, path), 'utf8'), hashes);
  }
  const sdkHosts = production
    ? ' https://us-assets.i.posthog.com https://eu-assets.i.posthog.com'
    : '';
  const apiHosts = production ? ' https://us.i.posthog.com https://eu.i.posthog.com' : '';
  const csp = [
    "default-src 'none'",
    "base-uri 'none'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "form-action 'self'",
    `script-src 'self'${sdkHosts}${hashes.script.size ? ' ' + [...hashes.script].join(' ') : ''}`,
    `style-src 'self'${hashes.style.size ? ' ' + [...hashes.style].join(' ') : ''}`,
    "img-src 'self' https: data:",
    "font-src 'self'",
    "manifest-src 'self'",
    `connect-src 'self'${apiHosts}${sdkHosts}`,
    ...(production ? ["worker-src 'self' blob: data:"] : []),
  ].join('; ');
  if (csp.length + '  Content-Security-Policy: '.length > 2000) {
    throw new Error(
      'Static asset CSP exceeds the Cloudflare header rule limit. Move inline scripts or styles to files.',
    );
  }
  const lines = [
    '/*',
    `  Content-Security-Policy: ${csp}`,
    '  Strict-Transport-Security: max-age=31536000',
    '  X-Content-Type-Options: nosniff',
    '  X-Frame-Options: DENY',
    '  Referrer-Policy: strict-origin-when-cross-origin',
    '  Permissions-Policy: camera=(), geolocation=(), microphone=(), payment=(), usb=()',
  ];
  if (!publicProduction) lines.push('  Cache-Control: private, no-store');
  if (!production) lines.push('  X-Robots-Tag: noindex, nofollow');
  if (publicProduction) {
    // Only emit immutable caching for exact filenames in Astro's generated asset directory.
    const fingerprinted = assets
      .map((asset) => asset.path)
      .filter((path) =>
        /^_astro\/[a-z\d_.-]+\.[a-z\d_-]{8,}\.(?:css|m?js|woff2?|svg|avif|webp|png|jpe?g|gif)$/i.test(
          path,
        ),
      )
      .sort();
    for (const path of fingerprinted.slice(0, 99))
      lines.push('', `/${path}`, '  Cache-Control: public, max-age=31536000, immutable');
  }
  await writeFile(join(directory, '_headers'), lines.join('\n') + '\n', { flag: 'wx' });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [action, tree, destination] = process.argv.slice(2);
  try {
    if (action !== 'extract' || !tree || !destination)
      throw new Error('Usage: node scripts/deployment-assets.mjs extract TREE DESTINATION');
    await extractGitAssets(tree, destination);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
