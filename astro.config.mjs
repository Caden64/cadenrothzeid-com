import { defineConfig } from 'astro/config';
import { satteri } from '@astrojs/markdown-satteri';
import { imageHref, sanitizeHref } from './src/lib/content.mjs';

const resolveImageReferences = () => {
  const definitions = new Map();

  return [
    {
      name: 'collect-image-reference-definitions',
      definition({ identifier, url, title }) {
        if (!definitions.has(identifier)) definitions.set(identifier, { url, title });
      },
    },
    {
      name: 'resolve-image-references',
      imageReference(node, context) {
        const definition = definitions.get(node.identifier);
        if (!definition) return;

        const { url } = definition;
        if (!imageHref(url)) {
          context.replaceNode(node, { type: 'text', value: node.alt ?? '' });
        } else if (!url.startsWith('/') && !URL.canParse(url) && !/[?#]/.test(url)) {
          // Astro collects imports from inline image nodes. Other references use native URL rendering.
          context.replaceNode(node, { type: 'image', alt: node.alt, ...definition });
        }
      },
    },
  ];
};

const restrictMarkdown = () => ({
  html(node, context) {
    context.removeNode(node);
  },
  heading(node, context) {
    if (node.depth === 1) context.setField(node, 'depth', 2);
  },
  link(node, context) {
    if (!sanitizeHref(node.url)) context.replaceNode(node, node.children);
  },
  image(node, context) {
    if (!imageHref(node.url)) context.replaceNode(node, { type: 'text', value: node.alt ?? '' });
  },
  definition(node, context) {
    if (!sanitizeHref(node.url)) context.removeNode(node);
  },
});

const focusCodeBlocks = () => ({
  element: {
    filter: ['pre'],
    visit(node, context) {
      context.setProperty(node, 'tabIndex', 0);
    },
  },
});

const styleTableAlignment = {
  name: 'style-table-alignment',
  element: {
    filter: ['th', 'td'],
    visit(node, context) {
      const { style, className } = node.properties;
      if (typeof style !== 'string') return;

      context.setProperty(node, 'style', null);
      const alignment = /^text-align: (left|center|right)$/.exec(style)?.[1];
      if (alignment) {
        const classes = Array.isArray(className) ? className : [];
        context.setProperty(node, 'className', [...classes, `markdown-align-${alignment}`]);
      }
    },
  },
};

export default defineConfig({
  site: 'https://caden.rothzeid.com',
  outDir: './portfolio/dist',
  trailingSlash: 'never',
  build: { format: 'file' },
  prefetch: { defaultStrategy: 'hover' },
  markdown: {
    processor: satteri({
      mdastPlugins: [resolveImageReferences, restrictMarkdown],
      hastPlugins: [focusCodeBlocks, styleTableAlignment],
    }),
    syntaxHighlight: 'prism',
  },
});
