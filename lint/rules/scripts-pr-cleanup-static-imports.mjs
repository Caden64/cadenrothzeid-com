// `pr-preview.sh` runs `node scripts/pr-worker.mjs delete` before (or without) `npm ci`, so the
// static import graph of pr-worker.mjs must load with only Node built-ins and repository files.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));

const entry = 'scripts/pr-worker.mjs';
const staticImport =
  /^\s*(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]|^\s*import\s*['"]([^'"]+)['"]/gm;

const normalize = (path) => path.replaceAll('\\', '/');
const key = (path) => (process.platform === 'win32' ? normalize(path).toLowerCase() : path);
const isBuiltin = (specifier) => specifier.startsWith('node:');
const isRelative = (specifier) => specifier.startsWith('./') || specifier.startsWith('../');

function staticSpecifiers(file) {
  return [...readFileSync(file, 'utf8').matchAll(staticImport)].map((m) => m[1] ?? m[2]);
}

// Returns the first package specifier reachable through static imports of `file`, or undefined.
function firstPackage(file, seen = new Set()) {
  if (seen.has(file) || !existsSync(file) || file.endsWith('.json')) return undefined;
  seen.add(file);
  for (const specifier of staticSpecifiers(file)) {
    if (isBuiltin(specifier)) continue;
    if (!isRelative(specifier)) return { specifier, via: file };
    const found = firstPackage(resolve(dirname(file), specifier), seen);
    if (found) return found;
  }
  return undefined;
}

function cleanupGraph() {
  const files = new Set();
  const visit = (file) => {
    if (files.has(key(file)) || !existsSync(file) || file.endsWith('.json')) return;
    files.add(key(file));
    for (const specifier of staticSpecifiers(file))
      if (isRelative(specifier)) visit(resolve(dirname(file), specifier));
  };
  visit(resolve(root, entry));
  return files;
}

export default {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Modules statically reachable from scripts/pr-worker.mjs may import only node: built-ins, JSON and repository modules, because PR cleanup runs without installed packages. Load package-backed modules such as deployment-assets.mjs (parse5) with a lazy `await import()`.',
    },
    schema: [],
  },
  create(context) {
    const filename = resolve(context.filename);
    const graph = cleanupGraph();
    if (!graph.has(key(filename))) return {};
    const check = (node) => {
      const specifier = node.source?.value;
      if (typeof specifier !== 'string' || isBuiltin(specifier)) return;
      if (!isRelative(specifier)) {
        context.report({
          node: node.source,
          message: `PR cleanup loads ${normalize(entry)} without installed packages, so this module cannot statically import '${specifier}'. Use a lazy \`await import()\` where it is needed.`,
        });
        return;
      }
      const found = firstPackage(resolve(dirname(filename), specifier));
      if (found) {
        context.report({
          node: node.source,
          message: `'${specifier}' statically imports the package '${found.specifier}' (via ${normalize(relative(root, found.via))}), and PR cleanup runs without installed packages. Load it with a lazy \`await import()\` where it is needed.`,
        });
      }
    };
    return {
      ImportDeclaration: check,
      ExportNamedDeclaration: check,
      ExportAllDeclaration: check,
    };
  },
};
