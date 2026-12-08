import { readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);

const stringValue = (node) =>
  node?.type === 'Literal' && typeof node.value === 'string'
    ? node.value
    : node?.type === 'TemplateLiteral' && node.expressions.length === 0
      ? node.quasis[0].value.cooked
      : undefined;

function runWorkerFirst() {
  try {
    const text = readFileSync(new URL('wrangler.json', root), 'utf8');
    const config = JSON.parse(text);
    const value = config.assets?.run_worker_first;
    return value === true ? true : Array.isArray(value) ? value : [];
  } catch {
    return undefined;
  }
}

export default {
  meta: {
    type: 'problem',
    docs: {
      description:
        "The Worker's PROXY_PREFIX must be listed as `<prefix>/*` in wrangler.json assets.run_worker_first. Wrangler runs the Worker only for those paths and serves every other request as a static asset, so an unlisted prefix never reaches the PostHog proxy.",
    },
    schema: [],
  },
  create(context) {
    const file = context.filename.replaceAll('\\', '/');
    if (!/(^|\/)worker\/index\.m?js$/.test(file)) return {};
    return {
      VariableDeclarator(node) {
        if (node.id.type !== 'Identifier' || node.id.name !== 'PROXY_PREFIX') return;
        const prefix = stringValue(node.init);
        if (prefix === undefined) return;
        const routes = runWorkerFirst();
        if (routes === undefined) {
          context.report({ node, message: 'Could not read wrangler.json to check PROXY_PREFIX.' });
          return;
        }
        if (routes === true || routes.includes(`${prefix}/*`)) return;
        context.report({
          node: node.init,
          message: `wrangler.json assets.run_worker_first must include "${prefix}/*"; otherwise Wrangler serves ${prefix}/ requests as static assets and the Worker never proxies them.`,
        });
      },
    };
  },
};
