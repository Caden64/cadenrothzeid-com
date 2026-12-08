import { relative } from 'node:path';
import { fileURLToPath } from 'node:url';

// Functions that change Access applications, and the index of the argument that takes the
// shared snapshot from listAccessApps().
const mutators = new Map([
  ['configureAccess', 3],
  ['protectPreviews', 0],
]);
const validators = new Set(['matchAccessApp', 'findAccessApp']);

const root = fileURLToPath(new URL('../../', import.meta.url));
const normalize = (path) => path.replaceAll('\\', '/');
const calleeName = (call) =>
  call.callee.type === 'Identifier'
    ? call.callee.name
    : call.callee.type === 'MemberExpression'
      ? call.callee.property.name
      : undefined;
const isFunction = (node) =>
  ['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'].includes(node?.type);

// The nearest block or function body, so separate branches are checked separately.
function scopeOf(node) {
  for (let current = node.parent; current; current = current.parent) {
    if (current.type === 'BlockStatement' || isFunction(current) || current.type === 'Program')
      return current;
  }
  return undefined;
}

export default {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Code that changes more than one Cloudflare Access application in one step must first validate every target against one listAccessApps() snapshot (matchAccessApp) and pass that snapshot to each change. Otherwise a conflict found on a later application leaves the earlier one already changed.',
    },
    schema: [],
  },
  create(context) {
    if (!/^scripts\/[^/]+\.m?js$/.test(normalize(relative(root, context.filename)))) return {};
    const scopes = new Map();
    const entry = (scope) => {
      if (!scopes.has(scope)) scopes.set(scope, { changes: [], validations: [] });
      return scopes.get(scope);
    };
    return {
      CallExpression(node) {
        const name = calleeName(node);
        if (mutators.has(name)) entry(scopeOf(node)).changes.push(node);
        else if (validators.has(name)) entry(scopeOf(node)).validations.push(node);
      },
      'Program:exit'() {
        for (const { changes, validations } of scopes.values()) {
          if (changes.length < 2) continue;
          const first = Math.min(...changes.map((call) => call.range[0]));
          const validatedFirst = validations.filter((call) => call.range[0] < first).length;
          for (const call of changes) {
            const snapshot = call.arguments[mutators.get(calleeName(call))];
            if (!snapshot || validatedFirst < changes.length) {
              context.report({
                node: call,
                message: `This step changes ${changes.length} Access applications. Validate each against one listAccessApps() snapshot with matchAccessApp() before the first change, and pass the snapshot to ${calleeName(call)}().`,
              });
            }
          }
        }
      },
    };
  },
};
