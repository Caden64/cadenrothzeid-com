import { readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const cssPath = 'src/styles/site.css';

const normalize = (selector) =>
  selector
    .replace(/\s+/g, ' ')
    .replace(/\(\s+|\s+\)/g, (m) => m.trim())
    .trim();

// Splits a selector list on commas outside parentheses.
function splitList(list) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < list.length; index += 1) {
    const char = list[index];
    if (char === '(') depth += 1;
    else if (char === ')') depth -= 1;
    else if (char === ',' && depth === 0) {
      parts.push(list.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(list.slice(start));
  return parts.map(normalize).filter(Boolean);
}

// Expands `:is(a, b)::before` into [{ selector: 'a', pseudo: '::before' }, ...].
function expand(selector) {
  const match = /^:is\((.*)\)(::[\w-]+)?$/.exec(selector);
  if (match)
    return splitList(match[1]).map((inner) => ({ selector: inner, pseudo: match[2] ?? '' }));
  const pseudo = /::[\w-]+$/.exec(selector)?.[0] ?? '';
  return [{ selector: normalize(selector.slice(0, selector.length - pseudo.length)), pseudo }];
}

function cssSets() {
  const css = readFileSync(new URL(cssPath, root), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const halo = new Set();
  const dither = new Set();
  for (const [, prelude, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const entries = splitList(prelude).flatMap(expand);
    if (/var\(--halo-x\b/.test(body)) {
      for (const { selector, pseudo } of entries) if (pseudo) halo.add(selector);
    }
    if (/background-position:\s*var\(--dither-x\b/.test(body)) {
      for (const { selector, pseudo } of entries) if (!pseudo) dither.add(selector);
    }
  }
  return { halo, dither };
}

const stringValue = (node) =>
  node?.type === 'Literal' && typeof node.value === 'string'
    ? node.value
    : node?.type === 'TemplateLiteral' && node.expressions.length === 0
      ? node.quasis[0].value.cooked
      : undefined;

// Resolves `[...].join(', ')`, a string, or a template that interpolates known lists.
function selectorsOf(node, known) {
  if (
    node?.type === 'CallExpression' &&
    node.callee.type === 'MemberExpression' &&
    node.callee.property.name === 'join' &&
    node.callee.object.type === 'ArrayExpression'
  ) {
    const values = node.callee.object.elements.map(stringValue);
    return values.includes(undefined) ? undefined : values.map(normalize);
  }
  const text = stringValue(node);
  if (text !== undefined) return splitList(text);
  if (node?.type === 'TemplateLiteral') {
    let list = [];
    for (const [index, quasi] of node.quasis.entries()) {
      list.push(...splitList(quasi.value.cooked));
      const expression = node.expressions[index];
      if (!expression) continue;
      if (expression.type !== 'Identifier' || !known.has(expression.name)) return undefined;
      list = list.concat(known.get(expression.name));
    }
    return list;
  }
  return undefined;
}

const difference = (a, b) => [...a].filter((value) => !b.has(value));

export default {
  meta: {
    type: 'problem',
    docs: {
      description: `pointer.js must list the same dithered blocks as ${cssPath}: haloSurfaces matches the selectors with a halo layer (a ::before/::after masked at --halo-x/y), and ditherSurfaces matches the selectors whose resting dither is aligned with --dither-x/y.`,
    },
    schema: [],
  },
  create(context) {
    const file = context.filename.replaceAll('\\', '/');
    if (!/(^|\/)src\/scripts\/pointer\.js$/.test(file)) return {};
    const known = new Map();
    const declarators = new Map();
    return {
      VariableDeclarator(node) {
        if (node.id.type !== 'Identifier') return;
        if (!['haloSurfaces', 'ditherSurfaces'].includes(node.id.name)) return;
        declarators.set(node.id.name, node);
        const selectors = selectorsOf(node.init, known);
        if (selectors) known.set(node.id.name, selectors);
      },
      'Program:exit'(program) {
        let css;
        try {
          css = cssSets();
        } catch {
          context.report({
            node: program,
            message: `Could not read ${cssPath} to check the halo selectors.`,
          });
          return;
        }
        for (const [name, expected, what] of [
          ['haloSurfaces', css.halo, 'a halo layer'],
          ['ditherSurfaces', css.dither, 'a resting dither aligned with --dither-x/y'],
        ]) {
          const node = declarators.get(name) ?? program;
          const listed = known.get(name);
          if (!listed) {
            context.report({
              node,
              message: `Declare \`${name}\` as a list of string selectors so it can be checked against ${cssPath}.`,
            });
            continue;
          }
          const actual = new Set(listed);
          const missing = difference(expected, actual);
          const extra = difference(actual, expected);
          if (missing.length || extra.length) {
            context.report({
              node,
              message: `\`${name}\` must list exactly the ${cssPath} selectors with ${what}.${missing.length ? ` Missing: ${missing.join(', ')}.` : ''}${extra.length ? ` Not in ${cssPath}: ${extra.join(', ')}.` : ''}`,
            });
          }
        }
      },
    };
  },
};
