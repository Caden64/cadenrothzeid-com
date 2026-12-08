import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { taskHashes } from '../../scripts/ci-cache.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const normalize = (path) => path.replaceAll('\\', '/');

// Repository files a module names: relative specifiers and URLs (`'../scripts/x.mjs'`), and
// paths joined onto the repository root (`join(root, 'scripts/x.sh')`).
const relativeReference = /['"`](\.{1,2}\/[^'"`$\s]+)['"`]/g;
const rootReference = /\b(?:join|resolve)\(\s*(?:root|repository|repo)\s*,\s*['"`]([^'"`$]+)['"`]/g;
const specifier =
  /(?:^|[^.\w])(?:import|export)\s[^'"`;]*?from\s*['"]([^'"]+)['"]|(?:^|[^.\w])import\s*\(?\s*['"]([^'"]+)['"]/g;

function referencedFiles(file) {
  const text = readFileSync(join(root, file), 'utf8');
  const found = new Set();
  let usesPackages = false;
  for (const [, path] of text.matchAll(relativeReference))
    found.add(posix.normalize(posix.join(posix.dirname(file), path)));
  for (const [, path] of text.matchAll(rootReference)) found.add(posix.normalize(path));
  for (const match of text.matchAll(specifier)) {
    const name = match[1] ?? match[2];
    if (!name.startsWith('.') && !name.startsWith('node:')) usesPackages = true;
  }
  return { found, usesPackages };
}

// Every repository file `entry` reads, following JavaScript modules it references.
function inputsOf(entry) {
  const inputs = new Set();
  const pending = [entry];
  while (pending.length) {
    const file = pending.pop();
    if (inputs.has(file) || /^(?:\.\.|node_modules)\//.test(file) || !existsSync(join(root, file)))
      continue;
    inputs.add(file);
    if (!/\.m?js$/.test(file)) continue;
    const { found, usesPackages } = referencedFiles(file);
    if (usesPackages) inputs.add('package-lock.json');
    pending.push(...found);
  }
  return inputs;
}

// Tasks and the files that start them: `tests/<name>.test.mjs` runs as `unit:<name>`, and a
// `check:<task>` package script of the form `node <file>` runs as `<task>`.
function taskEntries() {
  const tasks = new Map();
  for (const name of readdirSync(join(root, 'tests'))) {
    const match = /^(.+)\.test\.mjs$/.exec(name);
    if (match) tasks.set(`unit:${match[1]}`, `tests/${name}`);
  }
  const { scripts = {} } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  for (const [name, command] of Object.entries(scripts)) {
    const match = /^check:([\w-]+)$/.exec(name);
    const file = /^node ([\w./-]+\.m?js)(?:\s|$)/.exec(command)?.[1];
    if (match && file) tasks.set(match[1], posix.normalize(file));
  }
  return tasks;
}

const entry = (path, object) => `100644 blob ${object.repeat(40)}\t${path}`;

export default {
  meta: {
    type: 'problem',
    docs: {
      description:
        "scripts/ci-cache.mjs must fingerprint every repository file a CI task reads: the task's test or `check:` script and the modules, URLs and root-joined paths it references, transitively, plus package-lock.json when they import packages. Otherwise CI reuses a stale result after that file changes.",
    },
    schema: [],
  },
  create(context) {
    if (!normalize(context.filename).endsWith('scripts/ci-cache.mjs')) return {};
    const keys = new Map();
    return {
      Property(node) {
        const key = node.key?.type === 'Literal' ? node.key.value : node.key?.name;
        if (typeof key === 'string') keys.set(key, node);
      },
      'Program:exit'(program) {
        for (const [task, start] of taskEntries()) {
          const inputs = [...inputsOf(start)].sort();
          const base = inputs.map((path) => entry(path, 'a'));
          const before = taskHashes(base)[task];
          if (before === undefined) continue;
          const missing = inputs.filter((path) => {
            const changed = base.map((line, i) => (inputs[i] === path ? entry(path, 'b') : line));
            return taskHashes(changed)[task] === before;
          });
          if (!missing.length) continue;
          context.report({
            node: keys.get(task) ?? program,
            message: `The ${task} fingerprint ignores ${missing.join(', ')}, which ${start} reads. Add ${missing.length > 1 ? 'them' : 'it'} to the matcher so a change reruns ${task}.`,
          });
        }
      },
    };
  },
};
