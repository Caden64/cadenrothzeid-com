// Markup that makes the SVG rasterizer look up fonts on the host system.
const FONT_LOOKUP = /<(?:text|tspan|textPath)\b|\bfont-family\b|\bfont\s*[:=]/i;

export default {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Social images must draw text as glyph outlines from the checked-in fonts, never as SVG <text> or font-family, so OS font discovery cannot alter the rendered PNG.',
    },
    schema: [],
  },
  create(context) {
    const file = context.filename.replaceAll('\\', '/');
    if (!/(^|\/)src\/(lib\/social-image\.ts|pages\/social\/.+\.ts)$/.test(file)) return {};
    const check = (node, text) => {
      if (!FONT_LOOKUP.test(text)) return;
      context.report({
        node,
        message:
          'Do not render social-image text with SVG <text> or font-family: the rasterizer would use OS fonts. Draw glyph outlines from the checked-in fonts instead.',
      });
    };
    return {
      Literal(node) {
        if (typeof node.value === 'string') check(node, node.value);
      },
      TemplateElement(node) {
        check(node, node.value.cooked ?? node.value.raw);
      },
    };
  },
};
