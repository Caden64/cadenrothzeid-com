import { readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const scriptPath = 'scripts/ci-validate.sh';

export default {
  meta: {
    type: 'problem',
    docs: {
      description: `Every CI_* environment variable a test reads must be exported by ${scriptPath}; otherwise the CI-only branch it guards never runs in CI.`,
    },
    schema: [],
  },
  create(context) {
    const file = context.filename.replaceAll('\\', '/');
    if (!/(^|\/)tests\/.+\.test\.m?js$/.test(file)) return {};
    let script;
    const exported = (name) => {
      script ??= (() => {
        try {
          return readFileSync(new URL(scriptPath, root), 'utf8');
        } catch {
          return '';
        }
      })();
      return new RegExp(`^\\s*export\\s+${name}=`, 'm').test(script);
    };
    return {
      MemberExpression(node) {
        const { object, property } = node;
        if (
          object.type !== 'MemberExpression' ||
          object.object.type !== 'Identifier' ||
          object.object.name !== 'process' ||
          object.property.name !== 'env'
        )
          return;
        const name =
          !node.computed && property.type === 'Identifier'
            ? property.name
            : property.type === 'Literal'
              ? property.value
              : undefined;
        if (typeof name !== 'string' || !/^CI_[A-Z0-9_]+$/.test(name) || exported(name)) return;
        context.report({
          node,
          message: `${scriptPath} does not export ${name}, so this test never sees it in CI. Export it there or stop reading it.`,
        });
      },
    };
  },
};
