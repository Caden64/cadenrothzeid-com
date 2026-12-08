import { relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const normalize = (path) => path.replaceAll('\\', '/');
const isFunction = (node) =>
  ['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'].includes(node?.type);
const calleeName = (call) =>
  call.callee.type === 'Identifier'
    ? call.callee.name
    : call.callee.type === 'MemberExpression'
      ? call.callee.property.name
      : undefined;

// The static text of a string or template literal, with `${…}` holes kept as `*`.
function pathText(node) {
  if (node?.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node?.type === 'TemplateLiteral') return node.quasis.map((q) => q.value.cooked).join('*');
  return undefined;
}

function enclosingFunction(node) {
  for (let current = node.parent; current; current = current.parent)
    if (isFunction(current)) return current;
  return undefined;
}

// What a call removes: the Worker service, its custom domain, or its Access application.
function removal(call) {
  const deletes = call.arguments.some((a) => a?.type === 'Literal' && a.value === 'DELETE');
  const path = pathText(call.arguments[0]);
  if (deletes && path && /^\/workers\/(?:services|scripts)\//.test(path)) return 'worker';
  if (deletes && /Worker/.test(calleeName(call) ?? '')) return 'worker';
  if (deletes && path?.startsWith('/workers/domains/')) return 'domain';
  if (calleeName(call) === 'removeAccessApp') return 'access';
  const [, , protect] = call.arguments;
  if (
    calleeName(call) === 'configureAccess' &&
    protect?.type === 'Literal' &&
    protect.value === false
  )
    return 'access';
  return undefined;
}

export default {
  meta: {
    type: 'problem',
    docs: {
      description:
        "When cleanup deletes a Worker service, it must delete the Worker before detaching its custom domain or removing its Access application. The domain is the evidence that the Worker is ours, and the Access app keeps it private, so both must stay in place if the Worker's deletion fails.",
    },
    schema: [],
  },
  create(context) {
    if (!/^scripts\/[^/]+\.m?js$/.test(normalize(relative(root, context.filename)))) return {};
    const functions = new Map();
    return {
      CallExpression(node) {
        const kind = removal(node);
        if (!kind) return;
        const owner = enclosingFunction(node);
        if (!functions.has(owner)) functions.set(owner, []);
        functions.get(owner).push({ kind, node });
      },
      'Program:exit'() {
        for (const removals of functions.values()) {
          const workers = removals.filter((r) => r.kind === 'worker');
          if (!workers.length) continue;
          const firstWorker = Math.min(...workers.map((r) => r.node.range[0]));
          for (const { kind, node } of removals) {
            if (kind === 'worker' || node.range[0] > firstWorker) continue;
            context.report({
              node,
              message: `Delete the Worker service before ${kind === 'domain' ? 'detaching its custom domain' : 'removing its Access application'}, so a failed Worker deletion leaves its ownership evidence and protection in place.`,
            });
          }
        }
      },
    };
  },
};
