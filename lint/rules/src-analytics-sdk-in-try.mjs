// Names that hold the PostHog SDK in public/analytics.js (window.posthog, the ready client).
const SDK_NAMES = new Set(['posthog', 'client', 'ready']);

function insideTry(context, node) {
  const [start, end] = node.range;
  return context.sourceCode
    .getAncestors(node)
    .some(
      (ancestor) =>
        ancestor.type === 'TryStatement' &&
        ancestor.block.range[0] <= start &&
        end <= ancestor.block.range[1],
    );
}

// The identifier a callee like `client.capture` or `window.posthog.init` is called on.
function sdkObject(callee) {
  if (callee.type !== 'MemberExpression') return undefined;
  let object = callee.object;
  if (
    object.type === 'MemberExpression' &&
    !object.computed &&
    object.object.type === 'Identifier' &&
    object.object.name === 'window'
  )
    object = object.property;
  return object.type === 'Identifier' && SDK_NAMES.has(object.name) ? object.name : undefined;
}

export default {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Calls into the PostHog SDK in analytics.js must sit (lexically) inside a try block: a failing or missing SDK must not break the interaction being measured or the visitor’s analytics preference.',
    },
    schema: [],
  },
  create(context) {
    const file = context.filename.replaceAll('\\', '/');
    if (!/(^|\/)public\/analytics\.js$/.test(file)) return {};
    return {
      CallExpression(node) {
        const name = sdkObject(node.callee);
        if (!name || insideTry(context, node)) return;
        context.report({
          node,
          message: `Wrap this ${name} SDK call in try/catch: analytics failures must not break the interaction it measures or the visitor's preference.`,
        });
      },
    };
  },
};
