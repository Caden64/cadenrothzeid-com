import { relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const normalize = (path) => path.replaceAll('\\', '/');
const helper = 'scripts/deployment-api.mjs';
const bodyReaders = new Set(['json', 'text', 'arrayBuffer', 'blob', 'formData']);
const memberName = (node) =>
  node.computed
    ? node.property.type === 'Literal'
      ? node.property.value
      : undefined
    : node.property.name;
const isJsonParse = (node) =>
  node?.type === 'CallExpression' &&
  node.callee.type === 'MemberExpression' &&
  node.callee.object.type === 'Identifier' &&
  node.callee.object.name === 'JSON' &&
  memberName(node.callee) === 'parse';
// `JSON.parse(raw)`, or a fallback such as `raw && JSON.parse(raw)`.
const parses = (node) =>
  isJsonParse(node) || (node?.type === 'LogicalExpression' && isJsonParse(node.right));

// True when `node` runs only after a test that already checked `name`, as in
// `Array.isArray(data?.errors) ? data.errors : []` or `data && data.result`.
function guarded(node, name, sourceCode) {
  const checks = new RegExp(`(^|[^.\\w$])${name}(\\?\\.|\\s*(&&|\\)|$))`);
  for (let child = node, parent = node.parent; parent; child = parent, parent = parent.parent) {
    const test =
      ((parent.type === 'ConditionalExpression' || parent.type === 'IfStatement') &&
        child === parent.consequent &&
        parent.test) ||
      (parent.type === 'LogicalExpression' &&
        parent.operator === '&&' &&
        child === parent.right &&
        parent.left);
    if (test && checks.test(sourceCode.getText(test))) return true;
  }
  return false;
}

export default {
  meta: {
    type: 'problem',
    docs: {
      description: `Deployment scripts read API response bodies only through requestJson() in ${helper}, which reports the HTTP status for HTML, empty or \`null\` bodies and treats an empty 204 or DELETE as success. requestJson itself reads the body as text, never with response.json(), and accesses the parsed value only with optional chaining because a JSON body can be \`null\`.`,
    },
    schema: [],
  },
  create(context) {
    const filename = normalize(relative(root, context.filename));
    if (!/^scripts\/[^/]+\.m?js$/.test(filename)) return {};
    const inHelper = filename === helper;
    const parsed = new Set();
    const accesses = [];
    return {
      CallExpression(node) {
        const { callee } = node;
        if (callee.type !== 'MemberExpression' || node.arguments.length) return;
        const name = memberName(callee);
        if (!bodyReaders.has(name)) return;
        if (name === 'json') {
          context.report({
            node,
            message:
              'response.json() throws a bare SyntaxError on an HTML or empty body and loses the status. Use requestJson(), which reads text and reports the status.',
          });
        } else if (!inHelper) {
          context.report({
            node,
            message: `Read API responses through requestJson() in ${helper} instead of calling .${name}() here, so failures keep their HTTP status and empty successes are handled.`,
          });
        }
      },
      VariableDeclarator(node) {
        if (inHelper && node.id.type === 'Identifier' && parses(node.init))
          parsed.add(node.id.name);
      },
      AssignmentExpression(node) {
        if (inHelper && node.left.type === 'Identifier' && parses(node.right))
          parsed.add(node.left.name);
      },
      MemberExpression(node) {
        if (inHelper && node.object.type === 'Identifier' && !node.optional) accesses.push(node);
      },
      'Program:exit'() {
        for (const node of accesses) {
          const { name } = node.object;
          if (!parsed.has(name) || guarded(node, name, context.sourceCode)) continue;
          context.report({
            node,
            message: `A JSON response body can be \`null\`. Read ${node.object.name} with optional chaining so a null body reports the HTTP failure instead of a TypeError.`,
          });
        }
      },
    };
  },
};
