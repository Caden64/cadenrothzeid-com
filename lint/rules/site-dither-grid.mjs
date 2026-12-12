import { readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const cssPath = 'src/styles/site.css';
const tile = /M4(?:%20|\s)4h2v2H4z/;
const gridded = /background-position:\s*var\(--(?:dither-x|scroll-grid-x)\b/;

function splitList(list) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < list.length; index += 1) {
    const char = list[index];
    if (char === '(' || char === '[') depth += 1;
    else if (char === ')' || char === ']') depth -= 1;
    else if (char === ',' && depth === 0) {
      parts.push(list.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(list.slice(start));
  return parts.map((part) => part.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

function closing(text, open) {
  let depth = 0;
  for (let index = open; index < text.length; index += 1) {
    if (text[index] === '(') depth += 1;
    else if (text[index] === ')' && --depth === 0) return index + 1;
  }
  return text.length;
}

function expand(selector) {
  const found = /:(?:is|where)\(/.exec(selector);
  if (!found) return [selector];
  const open = found.index + found[0].length - 1;
  const end = closing(selector, open);
  const before = selector.slice(0, found.index);
  const after = selector.slice(end);
  return splitList(selector.slice(open + 1, end - 1)).flatMap((part) =>
    expand(`${before}${part}${after}`),
  );
}

function stripTheme(selector) {
  return selector.replace(/^:root(?:\[data-theme=(['"])light\1\])?\s+/, '');
}

function stripState(selector) {
  return selector
    .replace(/:is\(\[aria-pressed=['"]true['"]\],\s*\[data-pressed\]\)/g, '')
    .replace(/:(?:hover|focus-within|focus-visible|focus|active)\b/g, '')
    .replace(/\[(?:data-pressed|data-copied|aria-pressed=['"]true['"])\]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function rulesOf(css) {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [];
  let start = 0;
  const stack = [];
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (char === '{') {
      const prelude = source.slice(start, index).trim();
      if (prelude.startsWith('@')) stack.push(prelude);
      else {
        const end = source.indexOf('}', index);
        rules.push({ prelude, body: source.slice(index + 1, end) });
        index = end;
      }
      start = index + 1;
    } else if (char === '}') {
      stack.pop();
      start = index + 1;
    } else if (char === ';') start = index + 1;
  }
  return rules;
}

function bases(selector) {
  const pseudo = /::[\w-]+$/.exec(selector)?.[0] ?? '';
  const element = stripState(stripTheme(selector.slice(0, selector.length - pseudo.length)));
  return expand(element).map((base) => ({ pseudo, base }));
}

function covers(selector, aligned) {
  if (aligned.has(selector)) return true;
  const withoutNot = selector.replace(/:not\([^)]*\)/g, '');
  if (withoutNot !== selector && aligned.has(withoutNot)) return true;
  for (const candidate of aligned) {
    if (
      selector.endsWith(` ${candidate}`) ||
      selector.endsWith(`>${candidate}`) ||
      selector.endsWith(`> ${candidate}`)
    )
      return true;
  }
  const single = /^\.([\w-]+)$/.exec(selector);
  if (!single) return false;
  for (const candidate of aligned) {
    const base = /^\.([\w-]+)$/.exec(candidate);
    if (base && single[1].startsWith(`${base[1]}-`)) return true;
  }
  return false;
}

export function ungriddedDither(css) {
  const rules = rulesOf(css);
  const aligned = new Map();
  const note = (pseudo, base) => {
    if (!aligned.has(pseudo)) aligned.set(pseudo, new Set());
    aligned.get(pseudo).add(base);
  };
  for (const rule of rules) {
    if (!gridded.test(rule.body)) continue;
    for (const selector of splitList(rule.prelude))
      for (const { pseudo, base } of bases(selector)) note(pseudo, base);
  }
  const missing = [];
  for (const rule of rules) {
    if (!tile.test(rule.body) || !/background-image\s*:/.test(rule.body)) continue;
    if (gridded.test(rule.body)) continue;
    for (const selector of splitList(rule.prelude)) {
      for (const { pseudo, base } of bases(selector)) {
        const group = aligned.get(pseudo) ?? new Set();
        if (!covers(base, group)) missing.push(`${base}${pseudo}`);
      }
    }
  }
  return [...new Set(missing)];
}

export default {
  meta: {
    type: 'problem',
    docs: {
      description: `Every 8px dither background in ${cssPath} has to sit on the shared document grid. The rule that sets the image must also set background-position to var(--dither-x) (or var(--scroll-grid-x) for the page halo), or a selector that already matches that element must. Separate selector lists drifted when dither was added to tags, buttons, and the search field.`,
    },
    schema: [],
  },
  create(context) {
    const file = context.filename.replaceAll('\\', '/');
    if (!/(^|\/)src\/scripts\/pointer\.js$/.test(file)) return {};
    return {
      'Program:exit'(program) {
        let missing;
        try {
          missing = ungriddedDither(readFileSync(new URL(cssPath, root), 'utf8'));
        } catch {
          context.report({
            node: program,
            message: `Could not read ${cssPath} to check that dither images sit on the document grid.`,
          });
          return;
        }
        if (!missing.length) return;
        context.report({
          node: program,
          message: `${missing.join(', ')} set an 8px dither background-image without a document-grid offset. Add background-position: var(--dither-x, 0px) var(--dither-y, 0px) on that selector (the page halo uses var(--scroll-grid-x) instead). A .btn-* control is already gridded by .btn. pointer.js ditherSurfaces must list the same selectors as the position rule.`,
        });
      },
    };
  },
};
