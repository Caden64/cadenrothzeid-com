// fast-check properties that start child processes on every run.
const MAX_RUNS = 30;
const SPAWNERS = new Set([
  'spawn',
  'spawnSync',
  'exec',
  'execSync',
  'execFile',
  'execFileSync',
  'fork',
]);

const calleeName = (callee) =>
  callee.type === 'Identifier'
    ? callee.name
    : callee.type === 'MemberExpression' && !callee.computed
      ? callee.property.name
      : undefined;

function spawnsProcess(node) {
  if (!node || typeof node.type !== 'string') return false;
  if (node.type === 'CallExpression' && SPAWNERS.has(calleeName(node.callee))) return true;
  for (const [key, value] of Object.entries(node)) {
    if (key === 'parent') continue;
    if (Array.isArray(value)) {
      if (value.some(spawnsProcess)) return true;
    } else if (value && typeof value === 'object' && spawnsProcess(value)) return true;
  }
  return false;
}

const isFcCall = (node, names) =>
  node?.type === 'CallExpression' &&
  node.callee.type === 'MemberExpression' &&
  node.callee.object.type === 'Identifier' &&
  node.callee.object.name === 'fc' &&
  names.includes(node.callee.property.name);

export default {
  meta: {
    type: 'problem',
    docs: {
      description: `A fast-check property that spawns child processes must set numRuns <= ${MAX_RUNS}. Each run can start dozens of processes, and CI runs these tests beside the Astro build and the heavy unit tests on a 1-vCPU, 1 GB runner. A low count still fails on every reintroduced bug.`,
    },
    schema: [],
  },
  create(context) {
    const file = context.filename.replaceAll('\\', '/');
    if (!/(^|\/)tests\/[^/]+\.test\.mjs$/.test(file)) return {};
    return {
      CallExpression(node) {
        if (!isFcCall(node, ['assert'])) return;
        const [property, options] = node.arguments;
        if (!isFcCall(property, ['property', 'asyncProperty'])) return;
        const predicate = property.arguments.at(-1);
        if (!spawnsProcess(predicate)) return;
        const numRuns =
          options?.type === 'ObjectExpression'
            ? options.properties.find(
                (p) => p.type === 'Property' && (p.key.name ?? p.key.value) === 'numRuns',
              )
            : undefined;
        if (!numRuns) {
          context.report({
            node,
            message: `This property spawns child processes; set { numRuns } to at most ${MAX_RUNS} (fast-check defaults to 100) so it doesn't starve the 1-vCPU CI runner.`,
          });
        } else if (numRuns.value.type !== 'Literal' || !(numRuns.value.value <= MAX_RUNS)) {
          context.report({
            node: numRuns,
            message: `This property spawns child processes; keep numRuns at most ${MAX_RUNS} so it doesn't starve the 1-vCPU CI runner.`,
          });
        }
      },
    };
  },
};
