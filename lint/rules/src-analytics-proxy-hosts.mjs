import { readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const layoutPath = 'src/layouts/SiteLayout.astro';

const stringValue = (node) =>
  node?.type === 'Literal' && typeof node.value === 'string'
    ? node.value
    : node?.type === 'TemplateLiteral' && node.expressions.length === 0
      ? node.quasis[0].value.cooked
      : undefined;

const region = (host) =>
  /^https:\/\/(us|eu)(?:-assets)?\.(?:i\.)?posthog\.com$/.exec(host ?? '')?.[1];

function analyticsScriptAttributes() {
  let layout;
  try {
    layout = readFileSync(new URL(layoutPath, root), 'utf8');
  } catch {
    return undefined;
  }
  const tag = [...layout.matchAll(/<script\b[^>]*>/g)]
    .map(([text]) => text)
    .find((text) => /\bsrc=["']\/analytics\.js["']/.test(text));
  if (!tag) return undefined;
  const attribute = (name) => new RegExp(`\\b${name}=["']([^"']*)["']`).exec(tag)?.[1];
  return { apiHost: attribute('data-api-host'), uiHost: attribute('data-ui-host') };
}

export default {
  meta: {
    type: 'problem',
    docs: {
      description: `analytics.js must be configured to match the Worker proxy: its data-api-host in ${layoutPath} is the same-origin path the Worker serves (PROXY_PREFIX), and its data-ui-host is the PostHog app for the region API_HOST and ASSET_HOST forward to.`,
    },
    schema: [],
  },
  create(context) {
    const file = context.filename.replaceAll('\\', '/');
    if (!/(^|\/)worker\/index\.m?js$/.test(file)) return {};
    const constants = new Map();
    return {
      VariableDeclarator(node) {
        if (node.id.type !== 'Identifier') return;
        if (['PROXY_PREFIX', 'API_HOST', 'ASSET_HOST'].includes(node.id.name))
          constants.set(node.id.name, node);
      },
      'Program:exit'(program) {
        const prefix = constants.get('PROXY_PREFIX');
        if (!prefix) return;
        const attributes = analyticsScriptAttributes();
        if (!attributes) {
          context.report({
            node: program,
            message: `Could not find the /analytics.js script tag in ${layoutPath} to check its proxy hosts.`,
          });
          return;
        }
        const prefixValue = stringValue(prefix.init);
        if (prefixValue !== undefined && attributes.apiHost !== prefixValue) {
          context.report({
            node: prefix,
            message: `The /analytics.js data-api-host in ${layoutPath} is "${attributes.apiHost}", but the Worker proxies "${prefixValue}". They must match, or analytics requests miss the proxy.`,
          });
        }
        const uiRegion = region(attributes.uiHost);
        for (const name of ['API_HOST', 'ASSET_HOST']) {
          const node = constants.get(name);
          const host = stringValue(node?.init);
          if (!node || host === undefined) continue;
          if (region(host) !== uiRegion) {
            context.report({
              node,
              message: `${name} (${host}) and the /analytics.js data-ui-host in ${layoutPath} (${attributes.uiHost}) must use the same PostHog region.`,
            });
          }
        }
      },
    };
  },
};
