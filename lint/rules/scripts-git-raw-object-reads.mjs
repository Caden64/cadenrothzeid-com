// Git commands that expand files through the work tree, .gitattributes filters or textconv.
const expanding = new Set([
  'archive',
  'checkout',
  'check-attr',
  'restore',
  'show',
  'stash',
  'switch',
  'worktree',
  'read-tree',
  'checkout-index',
]);
const expandingFlags = new Set(['--filters', '--textconv', '--path', '--worktree']);

const normalize = (path) => path.replaceAll('\\', '/');
const stringValue = (node) =>
  node?.type === 'Literal' && typeof node.value === 'string' ? node.value : undefined;

export default {
  meta: {
    type: 'problem',
    docs: {
      description:
        'scripts/deployment-assets.mjs extracts untrusted PR trees from Git object metadata (`ls-tree`) and raw blob bytes (`cat-file --batch`, one process for all blobs). It must not use checkout, archive, attributes, filters or textconv, and must not spawn `cat-file` once per file.',
    },
    schema: [],
  },
  create(context) {
    if (!normalize(context.filename).endsWith('scripts/deployment-assets.mjs')) return {};
    return {
      ArrayExpression(node) {
        const args = node.elements.map(stringValue);
        const command = args[0];
        if (command === undefined) return;
        if (expanding.has(command)) {
          context.report({
            node,
            message: `\`git ${command}\` can apply checkout, attributes or filters to untrusted tree content. Read metadata with \`ls-tree\` and bytes with \`cat-file --batch\`.`,
          });
          return;
        }
        if (command !== 'cat-file') return;
        const flag = args.slice(1).find((arg) => expandingFlags.has(arg));
        if (flag) {
          context.report({
            node,
            message: `\`git cat-file ${flag}\` can transform blob bytes. Use \`cat-file --batch\`, which returns raw object bytes.`,
          });
        } else if (!args.some((arg) => arg?.startsWith('--batch'))) {
          context.report({
            node,
            message:
              'Read every blob through one `git cat-file --batch` process instead of one process per file.',
          });
        }
      },
    };
  },
};
