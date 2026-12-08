const NAVIGATIONS = new Set(['goto', 'reload']);
const FUNCTIONS = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);

const isClockCall = (node, method) =>
  node.type === 'CallExpression' &&
  node.callee.type === 'MemberExpression' &&
  !node.callee.computed &&
  node.callee.property.name === method &&
  node.callee.object.type === 'MemberExpression' &&
  !node.callee.object.computed &&
  node.callee.object.property.name === 'clock';

function collectNavigations(node, found) {
  if (!node || typeof node.type !== 'string') return;
  if (
    node.type === 'CallExpression' &&
    node.callee.type === 'MemberExpression' &&
    !node.callee.computed &&
    NAVIGATIONS.has(node.callee.property.name)
  )
    found.push(node);
  for (const [key, value] of Object.entries(node)) {
    if (key === 'parent') continue;
    if (Array.isArray(value)) for (const child of value) collectNavigations(child, found);
    else if (value && typeof value === 'object') collectNavigations(value, found);
  }
}

export default {
  meta: {
    type: 'problem',
    docs: {
      description:
        'In browser tests, call clock.pauseAt() only after the page has loaded (after goto()/reload() in the same function, with no navigation after it), so page load, click and assertion latency cannot consume a timer window.',
    },
    schema: [],
  },
  create(context) {
    const file = context.filename.replaceAll('\\', '/');
    if (!/(^|\/)tests\/e2e\/.+\.m?js$/.test(file)) return {};
    return {
      CallExpression(node) {
        if (!isClockCall(node, 'pauseAt')) return;
        let scope = node.parent;
        while (scope && !FUNCTIONS.has(scope.type)) scope = scope.parent;
        const navigations = [];
        collectNavigations(scope?.body, navigations);
        const [start, end] = node.range ?? [node.start, node.end];
        const before = navigations.some((call) => (call.range?.[1] ?? call.end) <= start);
        const after = navigations.some((call) => (call.range?.[0] ?? call.start) >= end);
        if (before && !after) return;
        context.report({
          node,
          message: after
            ? 'Navigation after clock.pauseAt() reloads the page under frozen time; pause the clock after the last goto()/reload().'
            : 'Freeze time after loading: call clock.pauseAt() after page.goto()/reload() in the same function, so load and click latency cannot consume a timer window.',
        });
      },
    };
  },
};
