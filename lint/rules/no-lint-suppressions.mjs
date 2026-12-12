const directive = /(?:oxlint|eslint|stylelint)-disable|@ts-(?:ignore|expect-error|nocheck)\b/;

function suppressions(text) {
  const hits = [];
  const lines = text.split('\n');
  let block = false;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (block) {
      if (directive.test(line)) hits.push(index + 1);
      if (line.includes('*/')) block = false;
      continue;
    }
    const blockStart = line.indexOf('/*');
    if (blockStart !== -1) {
      const blockEnd = line.indexOf('*/', blockStart + 2);
      const region = blockEnd === -1 ? line.slice(blockStart) : line.slice(blockStart, blockEnd);
      if (directive.test(region)) hits.push(index + 1);
      if (blockEnd === -1) block = true;
      continue;
    }
    const slash = line.indexOf('//');
    if (slash !== -1 && directive.test(line.slice(slash))) hits.push(index + 1);
  }
  return hits;
}

export default {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Lint suppressions are not allowed. A control-character check belongs in hasControlCharacter() in src/lib/control-characters.mjs, which walks char codes so no-control-regex stays quiet. Any other finding is fixed in the code or in the rule.',
    },
    schema: [],
  },
  create(context) {
    return {
      Program(node) {
        const text = context.sourceCode.getText();
        for (const line of suppressions(text)) {
          context.report({
            node,
            loc: {
              start: { line, column: 0 },
              end: { line, column: Math.max(text.split('\n')[line - 1].length, 1) },
            },
            message:
              'Do not suppress a lint. Reject control characters with hasControlCharacter() in src/lib/control-characters.mjs (it walks char codes, so no-control-regex does not apply). For any other finding, change the code or the rule.',
          });
        }
      },
    };
  },
};
