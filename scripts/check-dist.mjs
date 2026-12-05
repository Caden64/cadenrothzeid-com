// CI rejects commits whose portfolio/dist differs from a fresh build. Rebuild locally and fail
// when that changed anything, so a stale build is caught before it is committed.
import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = fileURLToPath(new URL('../portfolio/dist', import.meta.url));

function snapshot() {
  const files = new Map();
  for (const entry of readdirSync(dist, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    files.set(
      relative(dist, path).replaceAll('\\', '/'),
      createHash('sha256').update(readFileSync(path)).digest('hex'),
    );
  }
  return files;
}

const before = snapshot();
execSync('npx astro build', { stdio: 'inherit' });
const after = snapshot();
const changed = [...new Set([...before.keys(), ...after.keys()])]
  .filter((path) => before.get(path) !== after.get(path))
  .sort();

if (changed.length) {
  console.error(`portfolio/dist was stale. The build updated ${changed.length} file(s):`);
  for (const path of changed.slice(0, 20)) console.error(`  ${path}`);
  console.error('Commit the rebuilt portfolio/dist files with your source changes.');
  process.exitCode = 1;
} else {
  console.log('portfolio/dist matches a fresh build.');
}
