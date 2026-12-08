const SPAWNERS = new Set(['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync']);

const calleeName = (callee) =>
  callee.type === 'Identifier'
    ? callee.name
    : callee.type === 'MemberExpression' && !callee.computed
      ? callee.property.name
      : undefined;

const literalText = (node) =>
  node?.type === 'Literal' && typeof node.value === 'string'
    ? node.value
    : node?.type === 'TemplateLiteral' && node.expressions.length === 0
      ? node.quasis[0].value.cooked
      : undefined;

export default {
  meta: {
    type: 'problem',
    docs: {
      description:
        "Tests must not spawn a bare `bash`. On Windows PATH resolves it to the WSL launcher in System32; resolve Git for Windows' bash next to git (findBash()) instead.",
    },
    schema: [],
  },
  create(context) {
    const file = context.filename.replaceAll('\\', '/');
    if (!/(^|\/)tests\/.+\.m?js$/.test(file)) return {};
    return {
      CallExpression(node) {
        if (!SPAWNERS.has(calleeName(node.callee))) return;
        const command = literalText(node.arguments[0]);
        if (command === undefined || !/^bash(\.exe)?(\s|$)/i.test(command.trim())) return;
        context.report({
          node: node.arguments[0],
          message:
            'Do not spawn a bare `bash`: on Windows it is the WSL launcher in System32. Use findBash() to get the Git for Windows bash.',
        });
      },
    };
  },
};
