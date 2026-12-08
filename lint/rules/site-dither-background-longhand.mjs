import { readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const cssPath = 'src/styles/site.css';

// Splits on commas outside parentheses and brackets.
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

// The compound selector after the last combinator.
function subjectOf(selector) {
  let depth = 0;
  let start = 0;
  for (let index = 0; index < selector.length; index += 1) {
    const char = selector[index];
    if (char === '(' || char === '[') depth += 1;
    else if (char === ')' || char === ']') depth -= 1;
    else if (depth === 0 && /[\s>+~]/.test(char)) start = index + 1;
  }
  return selector.slice(start);
}

// Index just past the parenthesis that closes the one at `open`.
function closing(text, open) {
  let depth = 0;
  for (let index = open; index < text.length; index += 1) {
    if (text[index] === '(') depth += 1;
    else if (text[index] === ')' && --depth === 0) return index + 1;
  }
  return text.length;
}

const add = (a, b) => a.map((value, index) => value + b[index]);
const compare = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

// [ids, classes/attributes/pseudo-classes, types/pseudo-elements], per Selectors Level 4.
function specificity(selector) {
  let total = [0, 0, 0];
  let rest = '';
  for (let index = 0; index < selector.length;) {
    const match = /^:(is|not|has|where)\(/.exec(selector.slice(index));
    if (match) {
      const end = closing(selector, index + match[0].length - 1);
      if (match[1] !== 'where') {
        const inner = selector.slice(index + match[0].length, end - 1);
        const max = splitList(inner)
          .map(specificity)
          .reduce((best, value) => (compare(value, best) > 0 ? value : best), [0, 0, 0]);
        total = add(total, max);
      }
      rest += ' ';
      index = end;
    } else if (selector[index] === '[') {
      index = selector.indexOf(']', index) + 1 || selector.length;
      total = add(total, [0, 1, 0]);
      rest += ' ';
    } else {
      rest += selector[index];
      index += 1;
    }
  }
  rest = rest.replace(/:[\w-]+\([^)]*\)/g, ':x');
  total = add(total, [(rest.match(/#[\w-]+/g) ?? []).length, 0, 0]);
  total = add(total, [0, (rest.match(/\.[\w-]+|(?<!:):[\w-]+/g) ?? []).length, 0]);
  total = add(total, [0, 0, (rest.match(/::[\w-]+|(?:^|[\s>+~(])[a-z][\w-]*/gi) ?? []).length]);
  return total;
}

function classesOf(compound) {
  let text = compound;
  for (let open = text.indexOf(':not('); open !== -1; open = text.indexOf(':not(')) {
    text = text.slice(0, open) + text.slice(closing(text, open + 4));
  }
  return [...text.matchAll(/\.([\w-]+)/g)].map((match) => match[1]);
}

// Classes the subject compound requires (not those inside :not()). A subject with no class,
// like `.stack-list a`, is keyed by its parent compound's classes instead.
function subjectKeys(selector) {
  const subject = subjectOf(selector);
  const own = classesOf(subject);
  if (own.length) return new Set(own);
  const parent = subjectOf(selector.slice(0, selector.length - subject.length).trimEnd());
  return new Set(classesOf(parent).map((name) => `${name} *`));
}

// Style rules in source order, with the at-rules that contain them.
function styleRules(css) {
  const rules = [];
  const stack = [];
  let start = 0;
  for (let index = 0; index < css.length; index += 1) {
    const char = css[index];
    if (char === '{') {
      const prelude = css.slice(start, index).trim();
      if (prelude.startsWith('@')) stack.push(prelude);
      else {
        const end = css.indexOf('}', index);
        rules.push({
          prelude,
          body: css.slice(index + 1, end),
          line: css.slice(0, start + /^\s*/.exec(css.slice(start))[0].length).split('\n').length,
          print: stack.some((at) => /^@media\b[^{]*\bprint\b/.test(at)),
        });
        index = end;
      }
      start = index + 1;
    } else if (char === '}') {
      stack.pop();
      start = index + 1;
    } else if (char === ';') {
      start = index + 1;
    }
  }
  return rules;
}

function shorthandOverrides(source) {
  // Blank comments out but keep their newlines, so line numbers still match the file.
  const css = source.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '));
  const rules = styleRules(css).filter((rule) => !rule.print);
  const entries = (rule) =>
    splitList(rule.prelude)
      .map((selector) => ({ selector, subject: subjectOf(selector) }))
      .filter(({ subject }) => !subject.includes('::'))
      .map(({ selector }) => ({
        selector,
        spec: specificity(selector),
        classes: subjectKeys(selector),
      }));

  const dithers = [];
  for (const [order, rule] of rules.entries()) {
    if (!/(^|[;\s])background-image\s*:[^;]*url\(/.test(rule.body)) continue;
    for (const entry of entries(rule)) dithers.push({ ...entry, order, rule });
  }

  const problems = [];
  for (const [order, rule] of rules.entries()) {
    const shorthand = /(?:^|[;\s])background\s*:([^;]*)/.exec(rule.body);
    if (!shorthand || /url\(/.test(shorthand[1])) continue;
    for (const entry of entries(rule)) {
      const covered = dithers.find(
        (dither) =>
          [...entry.classes].some((name) => dither.classes.has(name)) &&
          (compare(entry.spec, dither.spec) > 0 ||
            (compare(entry.spec, dither.spec) === 0 && order > dither.order)),
      );
      if (covered)
        problems.push(
          `\`${entry.selector}\` (line ${rule.line}) sets \`background:${shorthand[1]}\`, which resets the dither image from \`${covered.selector}\` (line ${covered.rule.line})`,
        );
    }
  }
  return problems;
}

export default {
  meta: {
    type: 'problem',
    docs: {
      description: `Dithered blocks get their dot pattern from a background-image rule in ${cssPath}. Any rule that would win over it for the same element (a hover, pressed or theme state) must set background-color, not the \`background\` shorthand, which resets background-image and removes the pattern.`,
    },
    schema: [],
  },
  create(context) {
    const file = context.filename.replaceAll('\\', '/');
    if (!/(^|\/)src\/scripts\/pointer\.js$/.test(file)) return {};
    return {
      'Program:exit'(program) {
        let problems;
        try {
          problems = shorthandOverrides(readFileSync(new URL(cssPath, root), 'utf8'));
        } catch {
          context.report({
            node: program,
            message: `Could not read ${cssPath} to check the dithered backgrounds.`,
          });
          return;
        }
        for (const problem of problems)
          context.report({
            node: program,
            message: `${cssPath}: ${problem}. Set background-color instead so the dots stay.`,
          });
      },
    };
  },
};
