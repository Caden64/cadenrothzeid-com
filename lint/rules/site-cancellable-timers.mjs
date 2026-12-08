const isGlobalCall = (callee, name) =>
  (callee.type === 'Identifier' && callee.name === name) ||
  (callee.type === 'MemberExpression' &&
    !callee.computed &&
    callee.object.type === 'Identifier' &&
    ['window', 'self', 'globalThis'].includes(callee.object.name) &&
    callee.property.name === name);

// Where a timer handle is stored: `timer = setTimeout(...)`, `state.timer = ...` or `let timer = ...`.
function handleOf(context, node) {
  const parent = node.parent;
  if (parent?.type === 'AssignmentExpression' && parent.right === node)
    return context.sourceCode.getText(parent.left);
  if (
    parent?.type === 'VariableDeclarator' &&
    parent.init === node &&
    parent.id.type === 'Identifier'
  )
    return parent.id.name;
  return undefined;
}

export default {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Page scripts must keep every setTimeout handle and clearTimeout it: visitors repeat actions, and a timer left over from an earlier one fires on top of the state a later one just set (resetting a label or hiding a fresh message too early).',
    },
    schema: [],
  },
  create(context) {
    const file = context.filename.replaceAll('\\', '/');
    if (!/(^|\/)(src\/.+\.(m?js|ts|astro)|public\/.+\.m?js)$/.test(file)) return {};
    const timers = [];
    const cleared = new Set();
    return {
      CallExpression(node) {
        if (isGlobalCall(node.callee, 'clearTimeout') && node.arguments[0])
          cleared.add(context.sourceCode.getText(node.arguments[0]));
        else if (isGlobalCall(node.callee, 'setTimeout'))
          timers.push({ node, handle: handleOf(context, node) });
      },
      'Program:exit'() {
        for (const { node, handle } of timers) {
          if (handle === undefined)
            context.report({
              node,
              message:
                'Store this setTimeout handle and clearTimeout it before re-arming, so a timer from an earlier action cannot undo a later one.',
            });
          else if (!cleared.has(handle))
            context.report({
              node,
              message: `\`${handle}\` holds a timer that is never passed to clearTimeout; clear it before re-arming so a timer from an earlier action cannot undo a later one.`,
            });
        }
      },
    };
  },
};
