const FUNCTIONS = new Set(['FunctionExpression', 'ArrowFunctionExpression']);

const isPromise = (node) =>
  (node?.type === 'NewExpression' &&
    node.callee.type === 'Identifier' &&
    node.callee.name === 'Promise') ||
  (node?.type === 'CallExpression' &&
    node.callee.type === 'MemberExpression' &&
    node.callee.object.type === 'Identifier' &&
    node.callee.object.name === 'Promise');

function collectReturns(node, found) {
  if (!node || typeof node.type !== 'string') return;
  if (node.type === 'ReturnStatement') found.push(node);
  for (const [key, value] of Object.entries(node)) {
    if (key === 'parent') continue;
    if (Array.isArray(value)) for (const child of value) collectReturns(child, found);
    else if (
      value &&
      typeof value === 'object' &&
      !FUNCTIONS.has(value.type) &&
      value.type !== 'FunctionDeclaration'
    )
      collectReturns(value, found);
  }
}

function returnsPromise(fn) {
  if (fn.async) return true;
  if (fn.body.type !== 'BlockStatement') return isPromise(fn.body);
  const last = fn.body.body.at(-1);
  if (last?.type !== 'ReturnStatement') return false;
  const returns = [];
  collectReturns(fn.body, returns);
  return returns.every((statement) => isPromise(statement.argument));
}

const keyName = (key) => (key.type === 'Identifier' ? key.name : key.value);

export default {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Test stubs of modelContext.registerTool() must return a Promise (be async or return Promise.*), because ui-sdk chains .catch() on the result.',
    },
    schema: [],
  },
  create(context) {
    const file = context.filename.replaceAll('\\', '/');
    if (!/(^|\/)tests\/.+\.m?js$/.test(file)) return {};
    const check = (fn, node) => {
      if (!fn || !FUNCTIONS.has(fn.type) || returnsPromise(fn)) return;
      context.report({
        node,
        message:
          'registerTool() stubs must return a Promise: ui-sdk calls .catch() on the result. Make the stub async or return Promise.resolve().',
      });
    };
    return {
      Property(node) {
        if (!node.computed && keyName(node.key) === 'registerTool') check(node.value, node);
      },
      AssignmentExpression(node) {
        const target = node.left;
        if (
          target.type === 'MemberExpression' &&
          !target.computed &&
          target.property.name === 'registerTool'
        )
          check(node.right, node);
      },
    };
  },
};
