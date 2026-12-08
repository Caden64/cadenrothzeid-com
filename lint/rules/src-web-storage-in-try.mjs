const STORAGE = new Set(['localStorage', 'sessionStorage']);

// Whether node sits inside the `try` block (not the handler) of an enclosing try statement.
function insideTry(context, node) {
  const [start, end] = node.range;
  return context.sourceCode
    .getAncestors(node)
    .some(
      (ancestor) =>
        ancestor.type === 'TryStatement' &&
        ancestor.block.range[0] <= start &&
        end <= ancestor.block.range[1],
    );
}

const storageName = (node) => {
  if (node.type === 'Identifier') return STORAGE.has(node.name) ? node.name : undefined;
  if (
    node.type === 'MemberExpression' &&
    !node.computed &&
    node.object.type === 'Identifier' &&
    ['window', 'self', 'globalThis'].includes(node.object.name) &&
    STORAGE.has(node.property.name)
  )
    return node.property.name;
  return undefined;
};

export default {
  meta: {
    type: 'problem',
    docs: {
      description:
        "Browser code must access localStorage/sessionStorage inside a try block: storage can be disabled or throw in the current browsing context, and the page (and the visitor's choice in this tab) must keep working without it.",
    },
    schema: [],
  },
  create(context) {
    const file = context.filename.replaceAll('\\', '/');
    if (!/(^|\/)(src\/.+\.(m?js|astro)|public\/.+\.m?js)$/.test(file)) return {};
    const seen = new Set();
    return {
      MemberExpression(node) {
        // Check `localStorage.x` / `window.localStorage.x`, i.e. an actual use of the store.
        const name = storageName(node.object);
        if (!name || seen.has(node.object) || insideTry(context, node)) return;
        seen.add(node.object);
        context.report({
          node,
          message: `Wrap this ${name} access in try/catch: storage can be disabled in the current browsing context, and the page must keep working without it.`,
        });
      },
    };
  },
};
