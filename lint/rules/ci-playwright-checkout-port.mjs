const normalize = (path) => path.replaceAll('\\', '/');
const keyName = (property) =>
  property.key?.type === 'Identifier' ? property.key.name : property.key?.value;
const literalPort = /:\d{2,5}(?:[/?#]|$)|\s\d{2,5}(?:\s|$)/;

// The static text of a string or template literal; `${…}` holes become spaces.
function staticText(node) {
  if (node?.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node?.type === 'TemplateLiteral') return node.quasis.map((q) => q.value.cooked).join(' ');
  return undefined;
}

const property = (object, name) =>
  object?.type === 'ObjectExpression'
    ? object.properties.find((p) => p.type === 'Property' && keyName(p) === name)
    : undefined;

export default {
  meta: {
    type: 'problem',
    docs: {
      description:
        'When the Playwright web server may be reused (`reuseExistingServer` is not `false`), its port must come from the checkout rather than a literal. With a fixed port, one worktree reuses the server that another worktree started and tests that build instead.',
    },
    schema: [],
  },
  create(context) {
    if (!/(^|\/)playwright\.config\.[cm]?[jt]s$/.test(normalize(context.filename))) return {};
    return {
      ObjectExpression(config) {
        const server = property(config, 'webServer')?.value;
        if (server?.type !== 'ObjectExpression') return;
        const reuse = property(server, 'reuseExistingServer')?.value;
        if (!reuse || (reuse.type === 'Literal' && reuse.value === false)) return;
        const candidates = [
          property(server, 'url')?.value,
          property(server, 'command')?.value,
          property(server, 'port')?.value,
          property(property(config, 'use')?.value, 'baseURL')?.value,
        ];
        for (const node of candidates) {
          if (!node) continue;
          const fixed =
            (node.type === 'Literal' && typeof node.value === 'number') ||
            literalPort.test(staticText(node) ?? '');
          if (!fixed) continue;
          context.report({
            node,
            message:
              'This reusable Playwright server has a fixed port, so another checkout could answer for it. Derive the port from the checkout path.',
          });
        }
      },
    };
  },
};
