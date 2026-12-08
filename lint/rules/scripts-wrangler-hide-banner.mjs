import { relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const launchers = new Set(['spawn', 'spawnSync', 'execFile', 'execFileSync', 'fork', 'execute']);
const banner = 'WRANGLER_HIDE_BANNER';

const root = fileURLToPath(new URL('../../', import.meta.url));
const normalize = (path) => path.replaceAll('\\', '/');
const keyName = (property) =>
  property.key?.type === 'Identifier' ? property.key.name : property.key?.value;
const isProcessEnv = (node) =>
  node?.type === 'MemberExpression' &&
  node.object.type === 'Identifier' &&
  node.object.name === 'process' &&
  (node.property.name === 'env' || node.property.value === 'env');

// Follows `const name = { ... }` in the same file so `{ env }` and `env: env` resolve.
function resolveObject(node, declarations) {
  if (node?.type === 'Identifier') node = declarations.get(node.name);
  return node?.type === 'ObjectExpression' ? node : undefined;
}

export default {
  meta: {
    type: 'suggestion',
    docs: {
      description:
        "Wrangler launches in scripts/ must set WRANGLER_HIDE_BANNER: 'true' before spreading process.env: the banner's npm update check is a registry request on every run, and an explicit environment variable must still be able to override it.",
    },
    schema: [],
  },
  create(context) {
    if (!/^scripts\/[^/]+\.m?js$/.test(normalize(relative(root, context.filename)))) return {};
    const declarations = new Map();
    const launches = [];
    const environments = [];
    let usesWrangler = false;
    return {
      ImportSpecifier(node) {
        if (node.local.name === 'wrangler') usesWrangler = true;
      },
      VariableDeclarator(node) {
        if (node.id.name === 'wrangler') usesWrangler = true;
        if (node.id.type === 'Identifier' && node.init) declarations.set(node.id.name, node.init);
      },
      ObjectExpression(node) {
        if (node.properties.some((p) => p.type === 'SpreadElement' && isProcessEnv(p.argument)))
          environments.push(node);
      },
      CallExpression(node) {
        if (node.callee.type === 'Identifier' && launchers.has(node.callee.name))
          launches.push(node);
      },
      'Program:exit'() {
        if (!usesWrangler) return;
        for (const env of environments) {
          const spread = env.properties.findIndex(
            (p) => p.type === 'SpreadElement' && isProcessEnv(p.argument),
          );
          const hide = env.properties.findIndex(
            (p) => p.type === 'Property' && keyName(p) === banner,
          );
          if (hide === -1 || hide > spread) {
            context.report({
              node: env,
              message: `Set ${banner}: 'true' before ...process.env so Wrangler skips its npm update check unless the caller overrides it.`,
            });
          }
        }
        for (const call of launches) {
          const options = resolveObject(call.arguments.at(-1), declarations);
          const env = options?.properties.find(
            (p) => p.type === 'Property' && keyName(p) === 'env',
          );
          const variables = resolveObject(env?.value, declarations);
          if (!variables?.properties.some((p) => p.type === 'Property' && keyName(p) === banner)) {
            context.report({
              node: call,
              message: `Pass an \`env\` object that sets ${banner} to this Wrangler launch; inheriting process.env runs the banner's npm update check.`,
            });
          }
        }
      },
    };
  },
};
