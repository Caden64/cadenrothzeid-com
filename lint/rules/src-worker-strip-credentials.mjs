const FUNCTIONS = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);

// `x.headers`, where x is anything (the incoming request or an upstream response).
const isHeadersOf = (node) =>
  node?.type === 'MemberExpression' &&
  !node.computed &&
  node.property.type === 'Identifier' &&
  node.property.name === 'headers';

function enclosingFunction(context, node) {
  const ancestors = context.sourceCode.getAncestors(node);
  for (let index = ancestors.length - 1; index >= 0; index -= 1) {
    if (FUNCTIONS.has(ancestors[index].type)) return ancestors[index];
  }
  return ancestors[0];
}

// Whether `<target>.delete('<header>')` appears in the function's source.
function deletes(context, scope, target, header) {
  const escaped = target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`\\b${escaped}\\s*\\.\\s*delete\\(\\s*['"\`]${header}['"\`]`, 'i');
  return pattern.test(context.sourceCode.getText(scope));
}

export default {
  meta: {
    type: 'problem',
    docs: {
      description:
        "The Worker proxy must strip visitor credentials: headers copied from a request must delete `cookie` and `authorization` (PostHog's Bearer project key may be kept conditionally), and a response re-wrapped from upstream must delete `set-cookie`.",
    },
    schema: [],
  },
  create(context) {
    const file = context.filename.replaceAll('\\', '/');
    if (!/(^|\/)worker\/.+\.m?js$/.test(file)) return {};
    return {
      VariableDeclarator(node) {
        if (node.id.type !== 'Identifier' || node.init?.type !== 'NewExpression') return;
        const { callee, arguments: args } = node.init;
        if (callee.type !== 'Identifier') return;
        const name = node.id.name;
        const scope = enclosingFunction(context, node);
        if (callee.name === 'Headers' && isHeadersOf(args[0])) {
          for (const header of ['cookie', 'authorization']) {
            if (!deletes(context, scope, name, header)) {
              context.report({
                node,
                message: `Delete the visitor's \`${header}\` header from \`${name}\` before forwarding it; the proxy must not pass first-party credentials to PostHog.`,
              });
            }
          }
        }
        if (
          callee.name === 'Response' &&
          args[1]?.type === 'Identifier' &&
          args[0]?.type === 'MemberExpression' &&
          !deletes(context, scope, `${name}.headers`, 'set-cookie')
        ) {
          context.report({
            node,
            message: `Delete \`set-cookie\` from \`${name}.headers\`; the proxy must not let PostHog set cookies on this origin.`,
          });
        }
      },
    };
  },
};
