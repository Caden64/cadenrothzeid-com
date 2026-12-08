import { readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const cssPath = 'src/styles/site.css';
const SHIFTS = ['--pointer-x', '--pointer-y'];

const normalize = (selector) => selector.replace(/\s+/g, ' ').trim();

// Selectors translated by the pointer shift, and the inset each selector declares.
function cssLayers() {
  const css = readFileSync(new URL(cssPath, root), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const moved = new Set();
  const insets = new Map();
  for (const [, prelude, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = prelude.split(',').map(normalize);
    if (/(?:^|[;\s])(?:translate|transform)\s*:[^;]*var\(--pointer-[xy]\b/.test(body))
      for (const selector of selectors) moved.add(selector);
    const inset = /(?:^|[;\s])inset\s*:([^;]*)/.exec(body)?.[1];
    if (inset) for (const selector of selectors) insets.set(selector, inset.trim());
  }
  return { moved, insets };
}

// The largest bleed every side gets from an `inset` value (e.g. `-8px` -> 8), or 0.
function bleed(inset) {
  const sides = inset.split(/\s+/).map((value) => {
    if (/^0(?:px)?$/.test(value)) return 0;
    const match = /^-(\d+(?:\.\d+)?)px$/.exec(value);
    return match ? Number(match[1]) : -Infinity;
  });
  return Math.min(...sides);
}

const isSetProperty = (node, name) =>
  node.callee.type === 'MemberExpression' &&
  node.callee.property.name === 'setProperty' &&
  node.arguments[0]?.type === 'Literal' &&
  node.arguments[0].value === name;

// N in a value built from `Math.round(<unit offset> * N)`.
function scaleOf(node) {
  let found;
  const visit = (child) => {
    if (!child || typeof child.type !== 'string' || found !== undefined) return;
    if (
      child.type === 'BinaryExpression' &&
      child.operator === '*' &&
      child.right.type === 'Literal' &&
      typeof child.right.value === 'number'
    ) {
      found = child.right.value;
      return;
    }
    for (const [key, value] of Object.entries(child)) {
      if (key === 'parent') continue;
      if (Array.isArray(value)) value.forEach(visit);
      else if (value && typeof value === 'object') visit(value);
    }
  };
  visit(node);
  return found;
}

export default {
  meta: {
    type: 'problem',
    docs: {
      description: `Layers that ${cssPath} translates by --pointer-x/--pointer-y must bleed past their box (a negative inset) by at least the largest shift pointer.js sets; otherwise the parallax uncovers the edge of the tile behind them.`,
    },
    schema: [],
  },
  create(context) {
    const file = context.filename.replaceAll('\\', '/');
    if (!/(^|\/)src\/scripts\/pointer\.js$/.test(file)) return {};
    const shifts = [];
    return {
      CallExpression(node) {
        const name = SHIFTS.find((shift) => isSetProperty(node, shift));
        if (!name) return;
        const scale = scaleOf(node.arguments[1]);
        if (scale === undefined) {
          context.report({
            node,
            message: `Build ${name} as \`Math.round(offset * N)\` with a literal N, so the parallax bleed in ${cssPath} can be checked against it.`,
          });
          return;
        }
        shifts.push({ node, name, scale });
      },
      'Program:exit'(program) {
        if (!shifts.length) return;
        let layers;
        try {
          layers = cssLayers();
        } catch {
          context.report({
            node: program,
            message: `Could not read ${cssPath} to check the parallax bleed.`,
          });
          return;
        }
        for (const { node, name, scale } of shifts) {
          for (const selector of layers.moved) {
            const inset = layers.insets.get(selector);
            const reach = inset === undefined ? 0 : bleed(inset);
            if (reach >= Math.abs(scale)) continue;
            context.report({
              node,
              message: `${name} shifts \`${selector}\` up to ${Math.abs(scale)}px, but its inset in ${cssPath} is ${inset === undefined ? 'unset' : `\`${inset}\``}. Give it \`inset: -${Math.abs(scale)}px\` (or more) so the shift never exposes a gap at its edge.`,
            });
          }
        }
      },
    };
  },
};
