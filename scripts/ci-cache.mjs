// Cache keys, fine-grained task fingerprints, and signed CI state for
// .forgejo/workflows/cloudflare.yml.
//
// Every cache key lives in a namespace derived from a repository secret and masked in logs, so a
// job without that secret cannot predict a key and plant an entry under it. The unified state file
// is authenticated with HMAC-SHA256 over canonical JSON, so it is accepted only if a trusted run
// holding the secret wrote it for the same runtime environment. See "CI caching and its trust
// model" in README.md.
import { execFileSync } from 'node:child_process';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { appendFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

// Bump to invalidate every cached install and validation/deploy state entry.
export const SCHEMA = 'v2';
export const markerDirectory = join(homedir(), '.cache', 'portfolio-ci');
export const stateFile = join(markerDirectory, 'state.json');

// Files that no validation step reads except `prettier --check`. Keep this list narrow:
// tests/ci-pipeline.test.mjs fails if source, scripts or tests start reading them.
export function isDocumentationPath(path) {
  return /^[^/]+\.md$/.test(path) || /^\.agents\/.+\.md$/.test(path);
}

function isPrettierIgnored(path) {
  return (
    path.startsWith('portfolio/dist/') ||
    path.startsWith('node_modules/') ||
    path.startsWith('.astro/') ||
    path.startsWith('.wrangler/') ||
    path.startsWith('.cache/') ||
    path.startsWith('.agents/') ||
    path === 'AGENTS.md' ||
    path.startsWith('previews/') ||
    path.startsWith('public/fonts/') ||
    path.startsWith('public/images/') ||
    path === 'package-lock.json' ||
    path.startsWith('test-results/') ||
    path.startsWith('playwright-report/') ||
    path.endsWith('.cmd')
  );
}

const KNOWN_EXACT_PATHS = new Set([
  '.editorconfig',
  '.forgejo/workflows/cloudflare.yml',
  '.gitattributes',
  '.gitignore',
  '.npmrc',
  '.oxlintrc.json',
  '.prettierignore',
  '.prettierrc.json',
  'astro.config.mjs',
  'package-lock.json',
  'package.json',
  'playwright.config.mjs',
  'scripts/check-content.mjs',
  'scripts/ci-cache.mjs',
  'scripts/ci-validate.sh',
  'scripts/configure-cloudflare.mjs',
  'scripts/deploy-workers.mjs',
  'scripts/deployment-api.mjs',
  'scripts/deployment-assets.mjs',
  'scripts/pr-preview.sh',
  'scripts/pr-worker.mjs',
  'scripts/run-parallel.sh',
  'tsconfig.json',
  'wrangler.json',
]);

const KNOWN_PREFIXES = [
  'lint/',
  'src/',
  'public/',
  'assets/',
  'previews/',
  'tests/e2e/',
  'worker/',
];
const UNIT_TEST_FILE = /^tests\/([^/]+)\.test\.mjs$/;

export function isKnownClassifiedPath(path) {
  return (
    KNOWN_EXACT_PATHS.has(path) ||
    KNOWN_PREFIXES.some((prefix) => path.startsWith(prefix)) ||
    UNIT_TEST_FILE.test(path)
  );
}

const sha256 = (...parts) => {
  const hash = createHash('sha256');
  for (const part of parts) hash.update(String(part)).update('\0');
  return hash.digest('hex');
};

const hmac = (secret, label) => createHmac('sha256', secret).update(label).digest('hex');

const entryPath = (entry) => entry.slice(entry.indexOf('\t') + 1);

// `entries` are `git ls-tree -r -z` records: "<mode> <type> <object>\t<path>".
export function codeTreeKey(entries) {
  const code = entries.filter((entry) => !isDocumentationPath(entryPath(entry)));
  return sha256(...code);
}

export function namespace(secret) {
  return hmac(secret, `portfolio-ci-namespace-${SCHEMA}`).slice(0, 32);
}

export function marker(secret, key) {
  return hmac(secret, `portfolio-ci-validated-${SCHEMA}\0${key}`);
}

export function verifyMarker(secret, key, contents) {
  const expected = Buffer.from(marker(secret, key));
  const actual = Buffer.from(String(contents ?? '').trim());
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

// portfolio/dist is not tracked in Git; CI builds it from these inputs. Checks that read the
// build hash these inputs instead, and ci-validate.sh rebuilds whenever one of them runs.
function isBuildInput(path) {
  return (
    path.startsWith('src/') ||
    path.startsWith('public/') ||
    path.startsWith('assets/') ||
    path === 'astro.config.mjs' ||
    path === 'tsconfig.json' ||
    path === 'package.json' ||
    path === 'package-lock.json'
  );
}

const CORE_TASK_MATCHERS = {
  format: (path) =>
    !isPrettierIgnored(path) ||
    path === '.prettierrc.json' ||
    path === '.prettierignore' ||
    path === 'package.json' ||
    path === 'package-lock.json',
  // The rules in lint/rules/ also read wrangler.json, stylesheets, shell scripts and any file a
  // test references, so lint depends on every file except documentation.
  lint: (path) => !isDocumentationPath(path),
  build: (path) => isBuildInput(path) || path === 'scripts/ci-validate.sh' || path === '.gitignore',
  types: (path) =>
    (path.startsWith('src/') &&
      !path.startsWith('src/scripts/') &&
      (path.startsWith('src/content/') || /\.(?:ts|tsx|astro|mjs|js)$/.test(path))) ||
    path === 'tsconfig.json' ||
    path === 'astro.config.mjs' ||
    path === 'package.json' ||
    path === 'package-lock.json',
  content: (path) =>
    isBuildInput(path) ||
    path === 'wrangler.json' ||
    path === 'src/lib/content.mjs' ||
    path === 'scripts/check-content.mjs' ||
    path === 'scripts/deployment-assets.mjs' ||
    path === 'package-lock.json',
  workers: (path) =>
    isBuildInput(path) ||
    path.startsWith('worker/') ||
    path === 'wrangler.json' ||
    path === 'scripts/deploy-workers.mjs' ||
    path === 'scripts/deployment-assets.mjs' ||
    path === 'scripts/configure-cloudflare.mjs' ||
    path === 'scripts/deployment-api.mjs' ||
    path === 'package-lock.json',
  e2e: (path) =>
    isBuildInput(path) ||
    path.startsWith('tests/e2e/') ||
    path === 'playwright.config.mjs' ||
    path === 'scripts/deploy-workers.mjs' ||
    path === 'scripts/deployment-assets.mjs' ||
    path === 'scripts/configure-cloudflare.mjs' ||
    path === 'scripts/deployment-api.mjs' ||
    path === 'wrangler.json' ||
    path === 'package-lock.json',
};

const KNOWN_UNIT_TEST_MATCHERS = {
  'unit:ci-pipeline': (path) =>
    path === '.forgejo/workflows/cloudflare.yml' ||
    path.startsWith('scripts/') ||
    path.startsWith('src/') ||
    path.startsWith('tests/') ||
    path.startsWith('worker/') ||
    path === 'astro.config.mjs' ||
    path === 'playwright.config.mjs' ||
    path === 'package.json' ||
    path === 'package-lock.json' ||
    path === 'tsconfig.json',
  'unit:configure-cloudflare': (path) =>
    path === 'tests/configure-cloudflare.test.mjs' ||
    path === 'scripts/configure-cloudflare.mjs' ||
    path === 'scripts/deploy-workers.mjs' ||
    path === 'scripts/pr-worker.mjs' ||
    path === 'scripts/deployment-api.mjs' ||
    path === 'scripts/deployment-assets.mjs' ||
    path === 'src/lib/control-characters.mjs' ||
    path === 'wrangler.json' ||
    path === 'package-lock.json',
  'unit:infra': (path) =>
    path === 'tests/infra.test.mjs' ||
    path === 'scripts/deployment-assets.mjs' ||
    path === 'scripts/deployment-api.mjs' ||
    path === 'scripts/deploy-workers.mjs' ||
    path === 'scripts/pr-worker.mjs' ||
    path === 'scripts/configure-cloudflare.mjs' ||
    path === 'src/lib/control-characters.mjs' ||
    path === 'wrangler.json' ||
    path === 'package-lock.json',
  'unit:infra-analytics': (path) =>
    path === 'tests/infra-analytics.test.mjs' ||
    path === 'public/analytics.js' ||
    path === 'package-lock.json',
  'unit:llms': (path) =>
    path === 'tests/llms.test.mjs' ||
    path === 'src/lib/content.mjs' ||
    path === 'src/lib/llms.mjs' ||
    path === 'src/lib/control-characters.mjs' ||
    path === 'package-lock.json',
  'unit:portfolio-tools': (path) =>
    path === 'tests/portfolio-tools.test.mjs' ||
    path === 'src/scripts/portfolio-tools.mjs' ||
    path === 'package-lock.json',
  'unit:frontend-interactions': (path) =>
    path === 'tests/frontend-interactions.test.mjs' ||
    (path.startsWith('src/') && !path.startsWith('src/content/projects/')) ||
    path.startsWith('public/') ||
    path.startsWith('assets/') ||
    path === 'astro.config.mjs' ||
    path === 'tsconfig.json' ||
    path === 'package.json' ||
    path === 'package-lock.json',
  'unit:markdown-content': (path) =>
    path === 'tests/markdown-content.test.mjs' ||
    path.startsWith('src/') ||
    path.startsWith('public/') ||
    path.startsWith('assets/') ||
    path === 'astro.config.mjs' ||
    path === 'tsconfig.json' ||
    path === 'package.json' ||
    path === 'package-lock.json' ||
    path === 'scripts/deployment-assets.mjs',
  'unit:worker-proxy': (path) =>
    path === 'tests/worker-proxy.test.mjs' ||
    path.startsWith('worker/') ||
    path === 'wrangler.json' ||
    path === 'package-lock.json',
  // Also runs scripts/ci-validate.sh through bash and reads .gitattributes through
  // `git check-attr`, which portfolio/scripts-ci-task-inputs cannot detect.
  'unit:bug-regressions': (path) =>
    path === 'tests/bug-regressions.test.mjs' ||
    path === 'scripts/check-content.mjs' ||
    path === 'src/lib/content.mjs' ||
    path === 'src/layouts/SiteLayout.astro' ||
    path === '.forgejo/workflows/cloudflare.yml' ||
    path === '.gitattributes' ||
    path === 'playwright.config.mjs' ||
    path === 'scripts/ci-validate.sh' ||
    path === 'scripts/configure-cloudflare.mjs' ||
    path === 'scripts/deploy-workers.mjs' ||
    path === 'scripts/deployment-api.mjs' ||
    path === 'scripts/deployment-assets.mjs' ||
    path === 'src/lib/control-characters.mjs' ||
    path === 'scripts/pr-preview.sh' ||
    path === 'scripts/pr-worker.mjs' ||
    path === 'wrangler.json' ||
    path === 'package-lock.json',
};

// Compute deterministic per-task hashes directly from `git ls-tree -r -z --full-tree HEAD` entries.
// Any non-documentation file outside known classified paths is mixed into a global salt included
// in EVERY task hash so new root/config files fail closed and never silently skip validation.
export function taskHashes(entries) {
  const parsed = entries.map((entry) => ({ entry, path: entryPath(entry) }));
  const unknownEntries = parsed
    .filter(({ path }) => !isDocumentationPath(path) && !isKnownClassifiedPath(path))
    .map(({ entry }) => entry);
  const globalSalt = sha256('global-unknown', ...unknownEntries);
  const full = sha256('full', ...entries);

  const hashes = { full };
  for (const [task, match] of Object.entries(CORE_TASK_MATCHERS)) {
    const matched = parsed.filter(({ path }) => match(path)).map(({ entry }) => entry);
    hashes[task] = sha256(task, globalSalt, ...matched);
  }

  // Discover every `tests/*.test.mjs` file dynamically. Known unit tests get fine-grained hashes;
  // unknown test files fail closed by hashing against the full tree.
  const unitTasks = [];
  for (const { path } of parsed) {
    const match = UNIT_TEST_FILE.exec(path);
    if (match) unitTasks.push(`unit:${match[1]}`);
  }
  unitTasks.sort();
  for (const task of unitTasks) {
    const matcher = KNOWN_UNIT_TEST_MATCHERS[task];
    if (matcher) {
      const matched = parsed.filter(({ path }) => matcher(path)).map(({ entry }) => entry);
      hashes[task] = sha256(task, globalSalt, ...matched);
    } else {
      hashes[task] = sha256(task, globalSalt, full);
    }
  }

  return hashes;
}

export function allowedEmailsHash(raw) {
  const emails = [
    ...new Set(
      String(raw ?? '')
        .toLowerCase()
        .split(',')
        .map((address) => address.trim())
        .filter(Boolean),
    ),
  ].sort();
  return sha256('allowed-emails', ...emails);
}

export function deployKey(
  entries,
  { deployBranch, protectProduction = 'true', allowedEmails = '' } = {},
) {
  if (!deployBranch) return '';
  const protect = String(protectProduction || 'true');
  const relevant = entries.filter((entry) => {
    const path = entryPath(entry);
    return (
      isBuildInput(path) ||
      path.startsWith('worker/') ||
      path === 'wrangler.json' ||
      path === 'package-lock.json' ||
      path === 'scripts/deployment-assets.mjs' ||
      path === 'scripts/configure-cloudflare.mjs' ||
      path === 'scripts/deploy-workers.mjs' ||
      path === 'scripts/deployment-api.mjs'
    );
  });
  return sha256(
    'deploy',
    SCHEMA,
    String(deployBranch),
    protect,
    allowedEmailsHash(allowedEmails),
    ...relevant,
  );
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const pairs = Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`);
    return `{${pairs.join(',')}}`;
  }
  return JSON.stringify(value);
}

function isStringMap(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return Object.values(value).every((item) => typeof item === 'string');
}

function sortedMap(object) {
  return Object.fromEntries(Object.entries(object ?? {}).sort(([a], [b]) => a.localeCompare(b)));
}

export function signState(secret, payload) {
  const normalized = {
    schema: payload?.schema ?? SCHEMA,
    environment: String(payload?.environment ?? ''),
    tasks: sortedMap(payload?.tasks),
    deploys: sortedMap(payload?.deploys),
  };
  const signature = hmac(secret, `portfolio-ci-state-${SCHEMA}\0${canonicalJson(normalized)}`);
  return { ...normalized, signature };
}

export function verifyState(secret, rawOrObject, expectedEnvironment) {
  if (!secret || !rawOrObject) return null;
  let parsed = rawOrObject;
  if (typeof rawOrObject === 'string') {
    try {
      parsed = JSON.parse(rawOrObject);
    } catch {
      return null;
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  if (parsed.schema !== SCHEMA) return null;
  if (typeof parsed.environment !== 'string' || typeof parsed.signature !== 'string') return null;
  if (!isStringMap(parsed.tasks) || !isStringMap(parsed.deploys)) return null;
  if (expectedEnvironment !== undefined && parsed.environment !== expectedEnvironment) return null;

  const signed = signState(secret, parsed);
  const expected = Buffer.from(signed.signature, 'utf8');
  const actual = Buffer.from(parsed.signature, 'utf8');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;

  return {
    schema: signed.schema,
    environment: signed.environment,
    tasks: signed.tasks,
    deploys: signed.deploys,
  };
}

export function planValidation(hashes, verifiedState) {
  const allTasks = Object.keys(hashes).filter((name) => name !== 'full');
  if (verifiedState?.tasks?.full === hashes.full) {
    return { scope: 'full', tasks: [], allTasks };
  }
  const tasks = allTasks.filter((name) => verifiedState?.tasks?.[name] !== hashes[name]);
  if (tasks.length === 0) return { scope: 'full', tasks: [], allTasks };
  if (tasks.length === 1 && tasks[0] === 'format') return { scope: 'format', tasks, allTasks };
  if (tasks.length === allTasks.length) return { scope: 'none', tasks, allTasks };
  return { scope: 'partial', tasks, allTasks };
}

export function shouldDeploy({
  eventName,
  deployBranch,
  runAttempt = '1',
  currentDeployKey,
  verifiedState,
}) {
  if (eventName !== 'push') return false;
  if (!deployBranch || !currentDeployKey) return true;
  if (String(runAttempt || '1') !== '1') return true;
  return verifiedState?.deploys?.[`deploy:${deployBranch}`] !== currentDeployKey;
}

// npm records what it installed in node_modules/.package-lock.json. Reuse a restored tree only
// when it agrees with package-lock.json; otherwise the workflow reinstalls with `npm ci`.
export function modulesMatchLockfile(lockfile, installed) {
  const wanted = lockfile?.packages;
  const present = installed?.packages;
  if (!wanted || !present) return false;
  for (const [path, entry] of Object.entries(present)) {
    if (wanted[path]?.version !== entry.version) return false;
  }
  for (const [path, entry] of Object.entries(wanted)) {
    if (!path || entry.optional || entry.devOptional || entry.os || entry.cpu || entry.libc)
      continue;
    if (!present[path]) return false;
  }
  return true;
}

function readNpmVersion() {
  const binDir = dirname(process.execPath);
  for (const candidate of [
    join(binDir, '..', 'lib', 'node_modules', 'npm', 'package.json'),
    join(binDir, 'node_modules', 'npm', 'package.json'),
  ]) {
    try {
      const version = JSON.parse(readFileSync(candidate, 'utf8'))?.version;
      if (typeof version === 'string' && version.trim()) return version.trim();
    } catch {}
  }
  return execFileSync('npm', ['--version'], {
    encoding: 'utf8',
    shell: process.platform === 'win32',
  }).trim();
}

// Validation results depend on the image's Node, npm, OS and bundled browsers, not only the tree.
function environmentKey() {
  const read = (path) => {
    try {
      return readFileSync(path, 'utf8');
    } catch {
      return '';
    }
  };
  let browsers = [];
  try {
    browsers = readdirSync(process.env.PLAYWRIGHT_BROWSERS_PATH || '/ms-playwright').sort();
  } catch {}
  return sha256(
    process.version,
    process.platform,
    process.arch,
    readNpmVersion(),
    read('/etc/os-release'),
    ...browsers,
  ).slice(0, 16);
}

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

function gitTreeEntries() {
  return git('ls-tree', '-r', '-z', '--full-tree', 'HEAD').split('\0').filter(Boolean);
}

function readRestoredState(secret, environment) {
  let raw = '';
  try {
    raw = readFileSync(stateFile, 'utf8');
  } catch {
    return { present: false, state: null };
  }
  return { present: true, state: verifyState(secret, raw, environment) };
}

function output(values) {
  const lines = Object.entries(values).map(([name, value]) => `${name}=${value}\n`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, lines.join(''));
  else process.stdout.write(lines.join(''));
}

function keys() {
  const env = process.env;
  const secret = env.CI_CACHE_SECRET || '';
  const lock = sha256(
    readFileSync('package-lock.json', 'utf8'),
    readFileSync('package.json', 'utf8'),
    readFileSync('.npmrc', 'utf8'),
  );
  if (!secret) {
    // Without the secret, use only the npm download cache, which `npm ci` verifies.
    console.log('CI_CACHE_SECRET is empty; skipping install and state caches.');
    output({ enabled: false, npm_key: `npm-${lock}`, npm_restore_key: 'npm-' });
    return;
  }
  const ns = namespace(secret);
  console.log(`::add-mask::${ns}`);
  const environment = environmentKey();
  const prefix = `portfolio-ci-${SCHEMA}-${ns}`;
  const tree = git('rev-parse', 'HEAD^{tree}').trim();
  const isPush = env.EVENT_NAME === 'push';
  const deployBranch = isPush ? env.DEPLOY_BRANCH || '' : '';
  const currentDeployKey = deployBranch
    ? deployKey(gitTreeEntries(), {
        deployBranch,
        protectProduction: env.PROTECT_PRODUCTION || 'true',
        allowedEmails: env.ACCESS_ALLOWED_EMAILS || '',
      })
    : '';
  // On push, suffix the save key with the branch and deploy fingerprint so a push deploy on the
  // exact same tree as a merged PR never collides with the immutable PR state cache key.
  const stateKey = currentDeployKey
    ? `${prefix}-state-${environment}-${tree}-${deployBranch}-${currentDeployKey.slice(0, 12)}`
    : `${prefix}-state-${environment}-${tree}`;
  const stateRestoreKey = `${prefix}-state-${environment}-`;
  output({
    enabled: true,
    environment,
    modules_key: `${prefix}-modules-${environment}-${lock}`,
    npm_key: `${prefix}-npm-${lock}`,
    npm_restore_key: `${prefix}-npm-`,
    state_key: stateKey,
    state_restore_key: stateRestoreKey,
    deploy_key: currentDeployKey,
  });
  console.log(
    `Tree ${tree}; environment ${environment}${currentDeployKey ? `; deploy ${currentDeployKey.slice(0, 12)}` : ''}.`,
  );
}

function inspect() {
  const env = process.env;
  const secret = env.CI_CACHE_SECRET || '';
  const environment = env.ENVIRONMENT_KEY || environmentKey();
  const eventName = env.EVENT_NAME || '';
  const prAction = env.PR_ACTION || '';
  const trusted = env.IS_SAME_REPO !== 'false';
  const deployBranch = eventName === 'push' ? env.DEPLOY_BRANCH || '' : '';
  const currentDeployKey = env.DEPLOY_KEY || '';
  const runAttempt = String(env.RUN_ATTEMPT || env.GITHUB_RUN_ATTEMPT || '1');

  const entries = gitTreeEntries();
  const hashes = taskHashes(entries);
  const { present, state: verifiedState } =
    secret && trusted ? readRestoredState(secret, environment) : { present: false, state: null };

  if (present && !verifiedState) {
    console.log('Ignoring restored CI state with an invalid signature or mismatched environment.');
  }

  const plan = planValidation(hashes, verifiedState);
  const deployNeeded = shouldDeploy({
    eventName,
    deployBranch,
    runAttempt,
    currentDeployKey,
    verifiedState,
  });
  const needsModules = !(
    (eventName === 'pull_request_target' && prAction === 'closed') ||
    (eventName === 'push' && plan.scope === 'full' && !deployNeeded)
  );
  const stateStale = Boolean(
    secret && trusted && (!verifiedState || verifiedState.tasks.full !== hashes.full),
  );

  if (plan.scope === 'full') {
    console.log('All validation tasks already passed for this revision in this environment.');
  } else if (plan.scope === 'none') {
    console.log(`Running full validation (${plan.tasks.length} tasks).`);
  } else {
    console.log(
      `Running ${plan.tasks.length}/${plan.allTasks.length} validation tasks: ${plan.tasks.join(', ')}.`,
    );
  }
  if (eventName === 'push') {
    console.log(
      deployNeeded
        ? `Cloudflare deployment required for ${deployBranch || 'push'} (attempt ${runAttempt}).`
        : `Skipping Cloudflare deployment for ${deployBranch}: assets and Access settings are unchanged.`,
    );
  }
  if (!needsModules) {
    console.log(
      'Skipping node_modules restore because neither validation nor deployment will run.',
    );
  }

  output({
    scope: plan.scope,
    tasks: plan.tasks.join(','),
    deploy_needed: deployNeeded,
    needs_modules: needsModules,
    state_stale: stateStale,
  });
}

function verifyModules() {
  let install = true;
  if (process.env.MODULES_HIT === 'true') {
    try {
      const lockfile = JSON.parse(readFileSync('package-lock.json', 'utf8'));
      const installed = JSON.parse(readFileSync('node_modules/.package-lock.json', 'utf8'));
      install = !modulesMatchLockfile(lockfile, installed);
    } catch {}
    console.log(
      install ? 'Restored node_modules disagrees with package-lock.json.' : 'Reusing node_modules.',
    );
  }
  output({ install });
}

function mark() {
  const env = process.env;
  const secret = env.CI_CACHE_SECRET;
  if (!secret) throw new Error('CI_CACHE_SECRET is required to sign CI state.');
  const environment = env.ENVIRONMENT_KEY || environmentKey();
  const validated = env.VALIDATED === 'true';
  const deployed = env.DEPLOYED === 'true';
  const deployBranch = env.DEPLOY_BRANCH || '';
  const currentDeployKey = env.DEPLOY_KEY || '';
  const stateHit = env.STATE_HIT === 'true';

  const { state: verified } = readRestoredState(secret, environment);
  const nextTasks = validated ? taskHashes(gitTreeEntries()) : { ...verified?.tasks };
  const nextDeploys = { ...verified?.deploys };
  if (deployed && deployBranch && currentDeployKey) {
    nextDeploys[`deploy:${deployBranch}`] = currentDeployKey;
  }

  const changed =
    !verified ||
    canonicalJson(verified.tasks) !== canonicalJson(sortedMap(nextTasks)) ||
    canonicalJson(verified.deploys) !== canonicalJson(sortedMap(nextDeploys));
  const save = changed && !stateHit;

  if (save) {
    mkdirSync(markerDirectory, { recursive: true });
    const signed = signState(secret, {
      schema: SCHEMA,
      environment,
      tasks: nextTasks,
      deploys: nextDeploys,
    });
    writeFileSync(stateFile, `${JSON.stringify(signed)}\n`);
    console.log('Signed updated CI state cache.');
  } else {
    console.log('CI state cache is already up to date; skipping save.');
  }
  output({ save });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const commands = { keys, inspect, 'verify-modules': verifyModules, mark };
  const command = commands[process.argv[2]];
  if (!command) {
    throw new Error('Usage: node scripts/ci-cache.mjs keys|inspect|verify-modules|mark');
  }
  command();
}
