const normalize = (path) => path.replaceAll('\\', '/');
const mutating = new Set(['POST', 'PUT', 'PATCH']);
const keyName = (property) =>
  property.key?.type === 'Identifier' ? property.key.name : property.key?.value;

// The static text of a string or template literal, with `${…}` holes kept as `*`.
function pathText(node) {
  if (node?.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node?.type === 'TemplateLiteral') return node.quasis.map((q) => q.value.cooked).join('*');
  return undefined;
}

export default {
  meta: {
    type: 'problem',
    docs: {
      description:
        'scripts/pr-worker.mjs publishes PRs only as Wrangler previews: it may run only `wrangler preview`, must not upload Worker scripts or versions through the API, and may attach a Worker domain only with `enabled: false` so the production hostname never serves PR code.',
    },
    schema: [],
  },
  create(context) {
    if (!normalize(context.filename).endsWith('scripts/pr-worker.mjs')) return {};
    return {
      ArrayExpression(node) {
        const [first, ...rest] = node.elements;
        if (first?.type !== 'Identifier' || first.name !== 'wrangler') return;
        const command = rest.find((e) => e?.type === 'Literal' && typeof e.value === 'string');
        if (command?.value !== 'preview') {
          context.report({
            node: command ?? node,
            message: `PR previews may run only \`wrangler preview\`, never \`wrangler ${command?.value ?? '…'}\`, which can upload or deploy a production version.`,
          });
        }
      },
      CallExpression(node) {
        const [path, method, body] = node.arguments;
        const text = pathText(path);
        if (text === undefined || !text.startsWith('/workers/')) return;
        const verb = method?.type === 'Literal' ? method.value : undefined;
        if (!mutating.has(verb)) return;
        if (
          /^\/workers\/(?:scripts|services)\//.test(text) ||
          /\/(?:versions|deployments|content)\b/.test(text)
        ) {
          context.report({
            node,
            message: `PR previews must not ${verb} Worker scripts, versions or deployments through the API (${text}); publish with \`wrangler preview\`.`,
          });
          return;
        }
        if (text.startsWith('/workers/domains')) {
          const enabled =
            body?.type === 'ObjectExpression' &&
            body.properties.find((p) => p.type === 'Property' && keyName(p) === 'enabled');
          if (!enabled || enabled.value.type !== 'Literal' || enabled.value.value !== false) {
            context.report({
              node,
              message:
                'Attach a Worker domain from pr-worker.mjs only with a literal `enabled: false`, so the hostname serves previews and never the production version.',
            });
          }
        }
      },
    };
  },
};
