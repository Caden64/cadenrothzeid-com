import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const READS_WHOLE_TREE = /['"`]ls-files['"`]/;

export default {
  meta: {
    type: 'problem',
    docs: {
      description:
        'scripts/ci-cache.mjs must not register a fine-grained hash for a test that reads the whole tracked tree (git ls-files). Unregistered tests hash against the full tree and rerun on every change, which such a test needs.',
    },
    schema: [],
  },
  create(context) {
    const file = context.filename.replaceAll('\\', '/');
    if (!/(^|\/)scripts\/ci-cache\.mjs$/.test(file)) return {};
    const tests = join(dirname(context.filename), '..', 'tests');
    return {
      Property(node) {
        const key = node.key.type === 'Literal' ? node.key.value : undefined;
        const name = typeof key === 'string' ? key.match(/^unit:([\w.-]+)$/)?.[1] : undefined;
        if (!name) return;
        const path = join(tests, `${name}.test.mjs`);
        if (!existsSync(path) || !READS_WHOLE_TREE.test(readFileSync(path, 'utf8'))) return;
        context.report({
          node: node.key,
          message: `tests/${name}.test.mjs reads the whole tracked tree, so it must not get a fine-grained cache hash; remove this entry so it hashes against the full tree.`,
        });
      },
    };
  },
};
