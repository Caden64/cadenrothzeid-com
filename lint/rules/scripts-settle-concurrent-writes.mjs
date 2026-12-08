import { relative } from 'node:path';
import { fileURLToPath } from 'node:url';

// Calls that create, change or remove files, including the deployment scripts' staging helpers.
const writes =
  /\b(?:write\w*|copy\w*|stage\w*|append\w*|link|symlink|rename|mkdir|mkdtemp|rm|rmdir|unlink|cp|truncate)\s*\(/;

const root = fileURLToPath(new URL('../../', import.meta.url));
const normalize = (path) => path.replaceAll('\\', '/');

export default {
  meta: {
    type: 'problem',
    docs: {
      description:
        'In scripts/, run concurrent file writes with Promise.allSettled (or a settle() helper) rather than Promise.all, so a failure is reported only after every write has settled and callers never remove a directory while another write is still running.',
    },
    schema: [],
  },
  create(context) {
    if (!/^scripts\/[^/]+\.m?js$/.test(normalize(relative(root, context.filename)))) return {};
    return {
      CallExpression(node) {
        const { callee } = node;
        if (
          callee.type !== 'MemberExpression' ||
          callee.object.type !== 'Identifier' ||
          callee.object.name !== 'Promise' ||
          !['all', 'any', 'race'].includes(callee.property.name)
        )
          return;
        const [argument] = node.arguments;
        if (!argument || !writes.test(context.sourceCode.getText(argument))) return;
        context.report({
          node,
          message: `Promise.${callee.property.name} rejects while other file writes may still be running, so cleanup can race them. Use Promise.allSettled and report the first failure afterwards.`,
        });
      },
    };
  },
};
