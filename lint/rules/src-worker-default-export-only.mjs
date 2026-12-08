export default {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Worker modules may only export the default handler object: Cloudflare Workers reject non-handler named exports, so helpers and constants stay module-private.',
    },
    schema: [],
  },
  create(context) {
    const file = context.filename.replaceAll('\\', '/');
    if (!/(^|\/)worker\/.+\.m?js$/.test(file)) return {};
    const report = (node) =>
      context.report({
        node,
        message:
          'Workers reject non-handler named exports. Keep this module-private and export only the default handler object.',
      });
    return {
      ExportNamedDeclaration: report,
      ExportAllDeclaration: report,
    };
  },
};
