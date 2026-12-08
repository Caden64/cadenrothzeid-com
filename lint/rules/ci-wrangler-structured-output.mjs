import { relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const normalize = (path) => path.replaceAll('\\', '/');
const outputFile = 'WRANGLER_OUTPUT_FILE_PATH';
const keyName = (property) =>
  property.key?.type === 'Identifier' ? property.key.name : property.key?.value;
const isString = (node, value) => node?.type === 'Literal' && node.value === value;
const isWrangler = (node) =>
  (node?.type === 'Identifier' && node.name === 'wrangler') ||
  (node?.type === 'Literal' &&
    typeof node.value === 'string' &&
    /(^|\/)wrangler(\.js)?$/.test(node.value));

// Follows `const name = …` in the same file so arrays and options passed by name resolve.
const resolve = (node, declarations) =>
  node?.type === 'Identifier' && declarations.has(node.name) ? declarations.get(node.name) : node;

function wranglerArgs(call, declarations) {
  for (const argument of call.arguments) {
    const array = resolve(argument, declarations);
    if (array?.type === 'ArrayExpression' && array.elements.some(isWrangler)) return array;
  }
  return undefined;
}

function setsOutputFile(call, declarations) {
  const options = resolve(call.arguments.at(-1), declarations);
  if (options?.type !== 'ObjectExpression') return false;
  const env = options.properties.find((p) => p.type === 'Property' && keyName(p) === 'env');
  const variables = resolve(env?.value, declarations);
  return (
    variables?.type === 'ObjectExpression' &&
    variables.properties.some((p) => p.type === 'Property' && keyName(p) === outputFile)
  );
}

export default {
  meta: {
    type: 'problem',
    docs: {
      description: `Scripts must read Wrangler's machine-readable results from the file named by ${outputFile}, never from its stdout: Wrangler prints asset progress and human-facing JSON on stdout even with --json, so parsing stdout fails or reads the wrong shape.`,
    },
    schema: [],
  },
  create(context) {
    if (!/^scripts\/[^/]+\.m?js$/.test(normalize(relative(root, context.filename)))) return {};
    const declarations = new Map();
    const calls = [];
    const parses = [];
    return {
      VariableDeclarator(node) {
        if (node.id.type === 'Identifier' && node.init) declarations.set(node.id.name, node.init);
      },
      CallExpression(node) {
        const { callee } = node;
        if (
          callee.type === 'MemberExpression' &&
          callee.object.type === 'Identifier' &&
          callee.object.name === 'JSON' &&
          keyName({ key: callee.property }) === 'parse'
        )
          parses.push(node);
        else calls.push(node);
      },
      'Program:exit'() {
        const launches = new Set();
        for (const call of calls) {
          const args = wranglerArgs(call, declarations);
          if (!args) continue;
          launches.add(call);
          if (
            args.elements.some((e) => isString(e, '--json')) &&
            !setsOutputFile(call, declarations)
          )
            context.report({
              node: call,
              message: `Set ${outputFile} in this Wrangler launch's env and read the result from that file; stdout mixes asset progress with human-facing JSON.`,
            });
        }
        for (const parse of parses) {
          let source = parse.arguments[0];
          if (source?.type === 'AwaitExpression') source = source.argument;
          source = resolve(source, declarations);
          if (source?.type === 'AwaitExpression') source = source.argument;
          if (!launches.has(source)) continue;
          context.report({
            node: parse,
            message: `Wrangler's stdout is not a JSON document. Read the structured result from ${outputFile} instead.`,
          });
        }
      },
    };
  },
};
