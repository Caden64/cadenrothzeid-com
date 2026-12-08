const normalize = (path) => path.replaceAll('\\', '/');
const SUFFIX_MATCHES = new Set(['endsWith']);

function references(node, name) {
  if (!node || typeof node.type !== 'string') return false;
  if (node.type === 'Identifier') return node.name === name;
  for (const [key, value] of Object.entries(node)) {
    if (key === 'parent') continue;
    if (Array.isArray(value)) {
      if (value.some((child) => references(child, name))) return true;
    } else if (value && typeof value === 'object' && references(value, name)) return true;
  }
  return false;
}

export default {
  meta: {
    type: 'problem',
    docs: {
      description:
        "Deployment scripts must not accept a URL by suffix-matching previewDomain. Every PR and deployment shares that domain, so endsWith() also accepts another PR's stable URL, nested hosts and look-alike hosts; compare the exact expected URL or an anchored single-label pattern.",
    },
    schema: [],
  },
  create(context) {
    if (!/(^|\/)(?<!src\/)scripts\/.+\.m?js$/.test(normalize(context.filename))) return {};
    return {
      CallExpression(node) {
        const { callee } = node;
        if (
          callee.type !== 'MemberExpression' ||
          callee.computed ||
          !SUFFIX_MATCHES.has(callee.property.name) ||
          !node.arguments.some((arg) => references(arg, 'previewDomain'))
        )
          return;
        context.report({
          node,
          message: `${callee.property.name}() on previewDomain accepts other PRs' and nested hosts. Match the exact URL, or a pattern anchored to one DNS label under previewDomain.`,
        });
      },
    };
  },
};
