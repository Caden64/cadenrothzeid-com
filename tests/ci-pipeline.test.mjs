import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import {
  SCHEMA,
  allowedEmailsHash,
  codeTreeKey,
  deployKey,
  isDocumentationPath,
  isKnownClassifiedPath,
  marker,
  modulesMatchLockfile,
  namespace,
  planValidation,
  shouldDeploy,
  signState,
  taskHashes,
  verifyMarker,
  verifyState,
} from '../scripts/ci-cache.mjs';

const repository = fileURLToPath(new URL('..', import.meta.url));
const workflow = parse(readFileSync(join(repository, '.github/workflows/cloudflare.yml'), 'utf8'));
const steps = workflow.jobs.portfolio.steps;
const entry = (path, object = 'a'.repeat(40)) => `100644 blob ${object}\t${path}`;

const baseTree = [
  entry('.editorconfig'),
  entry('.github/workflows/cloudflare.yml'),
  entry('.gitignore'),
  entry('.oxlintrc.json'),
  entry('.prettierignore'),
  entry('.prettierrc.json'),
  entry('AGENTS.md'),
  entry('README.md'),
  entry('assets/icon.png'),
  entry('astro.config.mjs'),
  entry('package-lock.json'),
  entry('package.json'),
  entry('playwright.config.mjs'),
  entry('public/analytics.js'),
  entry('public/profile.json'),
  entry('scripts/check-content.mjs'),
  entry('scripts/ci-cache.mjs'),
  entry('scripts/ci-validate.sh'),
  entry('scripts/configure-cloudflare.mjs'),
  entry('scripts/deploy-workers.mjs'),
  entry('scripts/deployment-api.mjs'),
  entry('scripts/deployment-assets.mjs'),
  entry('scripts/pr-worker.mjs'),
  entry('src/components/ProjectCard.astro'),
  entry('src/content/projects/def-con-34.md'),
  entry('src/lib/content.mjs'),
  entry('src/lib/llms.mjs'),
  entry('src/scripts/portfolio-tools.mjs'),
  entry('src/scripts/site.js'),
  entry('src/styles/site.css'),
  entry('tests/ci-pipeline.test.mjs'),
  entry('tests/configure-cloudflare.test.mjs'),
  entry('tests/e2e/portfolio.spec.mjs'),
  entry('tests/frontend-interactions.test.mjs'),
  entry('tests/infra-analytics.test.mjs'),
  entry('tests/infra.test.mjs'),
  entry('tests/llms.test.mjs'),
  entry('tests/markdown-content.test.mjs'),
  entry('tests/portfolio-tools.test.mjs'),
  entry('tests/worker-proxy.test.mjs'),
  entry('tsconfig.json'),
  entry('worker/index.js'),
  entry('wrangler.json'),
];

function mutateEntry(entries, path, object = 'b'.repeat(40)) {
  return entries.map((item) => (item.endsWith(`\t${path}`) ? entry(path, object) : item));
}

function changedTasks(before, after) {
  return Object.keys(after)
    .filter((name) => name !== 'full' && before[name] !== after[name])
    .sort();
}

test('only root and agent-skill Markdown counts as documentation', () => {
  for (const path of ['README.md', 'IMPLEMENTATION.md', 'AGENTS.md', '.agents/skills/x/SKILL.md']) {
    assert.equal(isDocumentationPath(path), true, path);
  }
  for (const path of [
    'src/content/projects/post.md',
    'public/notes.md',
    'portfolio/dist/llms.md',
    'tests/README.md',
    'previews/README.md',
    'README.mdx',
    'package.json',
    '.agents/skills/x/run.mjs',
  ]) {
    assert.equal(isDocumentationPath(path), false, path);
  }
});

test('the code tree key ignores documentation and tracks everything else', () => {
  const base = [entry('README.md'), entry('src/index.astro'), entry('package-lock.json')];
  const key = codeTreeKey(base);
  assert.equal(codeTreeKey([entry('README.md', 'b'.repeat(40)), ...base.slice(1)]), key);
  assert.equal(codeTreeKey(base.slice(1)), key);
  assert.notEqual(codeTreeKey([base[0], entry('src/index.astro', 'b'.repeat(40)), base[2]]), key);
  assert.notEqual(codeTreeKey([...base, entry('src/new.ts')]), key);
  assert.notEqual(
    codeTreeKey([base[0], `100755 blob ${'a'.repeat(40)}\tsrc/index.astro`, base[2]]),
    key,
  );
});

test('validation markers verify only with the same secret and key', () => {
  const signed = marker('secret', 'key-1');
  assert.equal(verifyMarker('secret', 'key-1', `${signed}\n`), true);
  assert.equal(verifyMarker('other', 'key-1', signed), false);
  assert.equal(verifyMarker('secret', 'key-2', signed), false);
  assert.equal(verifyMarker('secret', 'key-1', ''), false);
  assert.equal(verifyMarker('secret', 'key-1', undefined), false);
  assert.equal(verifyMarker('secret', 'key-1', signed.slice(1)), false);
  assert.notEqual(namespace('secret'), namespace('other'));
  assert.match(namespace('secret'), /^[0-9a-f]{32}$/);
});

test('per-task hashing isolates changes precisely and fails closed on unknown files', () => {
  const before = taskHashes(baseTree);

  // README.md only affects formatting (plus full tree hash).
  assert.deepEqual(changedTasks(before, taskHashes(mutateEntry(baseTree, 'README.md'))), [
    'format',
  ]);

  // AGENTS.md is prettier-ignored documentation, so no validation task needs to rerun.
  assert.deepEqual(changedTasks(before, taskHashes(mutateEntry(baseTree, 'AGENTS.md'))), []);

  // Project markdown changes exclude unit:frontend-interactions (which filters out src/content/projects).
  // Build inputs also rerun the checks that read the uncommitted build: content, workers and e2e.
  assert.deepEqual(
    changedTasks(before, taskHashes(mutateEntry(baseTree, 'src/content/projects/def-con-34.md'))),
    [
      'build',
      'content',
      'e2e',
      'format',
      'lint',
      'types',
      'unit:ci-pipeline',
      'unit:markdown-content',
      'workers',
    ],
  );

  // Stylesheets and client scripts under src/scripts/ do not invalidate TypeScript/Astro type checks.
  assert.deepEqual(changedTasks(before, taskHashes(mutateEntry(baseTree, 'src/styles/site.css'))), [
    'build',
    'content',
    'e2e',
    'format',
    'lint',
    'unit:ci-pipeline',
    'unit:frontend-interactions',
    'unit:markdown-content',
    'workers',
  ]);
  assert.deepEqual(changedTasks(before, taskHashes(mutateEntry(baseTree, 'src/scripts/site.js'))), [
    'build',
    'content',
    'e2e',
    'format',
    'lint',
    'unit:ci-pipeline',
    'unit:frontend-interactions',
    'unit:markdown-content',
    'workers',
  ]);

  // E2E test edits skip build, types, content, workers, and unrelated unit tests.
  assert.deepEqual(
    changedTasks(before, taskHashes(mutateEntry(baseTree, 'tests/e2e/portfolio.spec.mjs'))),
    ['e2e', 'format', 'lint', 'unit:ci-pipeline'],
  );

  // Worker proxy edits only rerun format, lint, workers, ci-pipeline, and worker-proxy.
  assert.deepEqual(changedTasks(before, taskHashes(mutateEntry(baseTree, 'worker/index.js'))), [
    'format',
    'lint',
    'unit:ci-pipeline',
    'unit:worker-proxy',
    'workers',
  ]);

  // Single unit test edits only rerun format, lint, that unit test, and ci-pipeline.
  assert.deepEqual(
    changedTasks(before, taskHashes(mutateEntry(baseTree, 'tests/infra.test.mjs'))),
    ['format', 'lint', 'unit:ci-pipeline', 'unit:infra'],
  );

  // Linter configuration edits only rerun lint and formatting.
  assert.deepEqual(changedTasks(before, taskHashes(mutateEntry(baseTree, '.oxlintrc.json'))), [
    'format',
    'lint',
  ]);

  // Unknown unit test files are auto-discovered and fail closed against the full tree.
  const withNewTest = [...baseTree, entry('tests/new-feature.test.mjs')];
  const hashesWithNewTest = taskHashes(withNewTest);
  assert.ok(hashesWithNewTest['unit:new-feature']);
  const mutatedUnrelated = taskHashes(mutateEntry(withNewTest, 'README.md'));
  assert.notEqual(
    hashesWithNewTest['unit:new-feature'],
    mutatedUnrelated['unit:new-feature'],
    'discovered unknown unit tests must hash against the full tree',
  );

  // Fail-closed global salt: any unknown non-documentation file invalidates EVERY task.
  for (const unknownPath of [
    'postcss.config.mjs',
    'scripts/unclassified.mjs',
    'tests/helper.mjs',
  ]) {
    const withUnknown = taskHashes([...baseTree, entry(unknownPath)]);
    const allTasks = Object.keys(before)
      .filter((name) => name !== 'full')
      .sort();
    assert.deepEqual(changedTasks(before, withUnknown), allTasks, unknownPath);
  }
});

test('every tracked file in the repository is classified or documentation', () => {
  const tracked = execFileSync('git', ['ls-tree', '-r', '-z', '--name-only', 'HEAD'], {
    cwd: repository,
    encoding: 'utf8',
  })
    .split('\0')
    .filter(Boolean);
  const unclassified = tracked.filter(
    (path) => !isDocumentationPath(path) && !isKnownClassifiedPath(path),
  );
  assert.deepEqual(unclassified, []);
});

test('signed CI state verifies round-trip and rejects tampering or environment mismatches', () => {
  const hashes = taskHashes(baseTree);
  const signed = signState('super-secret', {
    schema: SCHEMA,
    environment: 'env-1234567890ab',
    tasks: hashes,
    deploys: { 'deploy:main': 'd'.repeat(64) },
  });
  const json = JSON.stringify(signed);

  const verified = verifyState('super-secret', json, 'env-1234567890ab');
  assert.ok(verified);
  assert.deepEqual(verified.tasks, hashes);
  assert.deepEqual(verified.deploys, { 'deploy:main': 'd'.repeat(64) });

  // Wrong secret, wrong environment, tampered payload, truncated signature, bad schema/JSON.
  assert.equal(verifyState('wrong-secret', json, 'env-1234567890ab'), null);
  assert.equal(verifyState('super-secret', json, 'env-different000'), null);
  assert.equal(
    verifyState(
      'super-secret',
      JSON.stringify({ ...signed, tasks: { ...signed.tasks, build: '0'.repeat(64) } }),
      'env-1234567890ab',
    ),
    null,
  );
  assert.equal(
    verifyState(
      'super-secret',
      JSON.stringify({ ...signed, deploys: { 'deploy:main': 'f'.repeat(64) } }),
      'env-1234567890ab',
    ),
    null,
  );
  assert.equal(
    verifyState(
      'super-secret',
      JSON.stringify({ ...signed, signature: signed.signature.slice(1) }),
      'env-1234567890ab',
    ),
    null,
  );
  assert.equal(
    verifyState('super-secret', JSON.stringify({ ...signed, schema: 'v0' }), 'env-1234567890ab'),
    null,
  );
  assert.equal(verifyState('super-secret', '{not-json', 'env-1234567890ab'), null);

  // Planning transitions from full hit -> format-only -> partial -> cold miss.
  assert.deepEqual(planValidation(hashes, verified).scope, 'full');
  assert.deepEqual(planValidation(hashes, verified).tasks, []);

  const docPlan = planValidation(taskHashes(mutateEntry(baseTree, 'README.md')), verified);
  assert.equal(docPlan.scope, 'format');
  assert.deepEqual(docPlan.tasks, ['format']);

  const e2ePlan = planValidation(
    taskHashes(mutateEntry(baseTree, 'tests/e2e/portfolio.spec.mjs')),
    verified,
  );
  assert.equal(e2ePlan.scope, 'partial');
  assert.deepEqual(e2ePlan.tasks, ['format', 'lint', 'e2e', 'unit:ci-pipeline']);

  const coldPlan = planValidation(hashes, null);
  assert.equal(coldPlan.scope, 'none');
  assert.equal(coldPlan.tasks.length, coldPlan.allTasks.length);
});

test('deploy fingerprinting skips unchanged pushes and reruns on config, asset, or attempt changes', () => {
  const email = 'Viewer@Example.com';
  const baseDeploy = deployKey(baseTree, {
    deployBranch: 'main',
    protectProduction: '',
    allowedEmails: `${email}, viewer@example.com `,
  });

  // Never leaks raw emails into hashes or keys.
  assert.ok(!allowedEmailsHash(email).includes('viewer'));
  assert.ok(!baseDeploy.includes('viewer'));

  // Normalization: empty PROTECT_PRODUCTION defaults to 'true'; email case/order/duplicates match.
  assert.equal(
    deployKey(baseTree, {
      deployBranch: 'main',
      protectProduction: 'true',
      allowedEmails: 'viewer@example.com',
    }),
    baseDeploy,
  );

  // Branch separation: preview and main get distinct keys.
  const previewDeploy = deployKey(baseTree, {
    deployBranch: 'preview',
    protectProduction: 'true',
    allowedEmails: 'viewer@example.com',
  });
  assert.notEqual(previewDeploy, baseDeploy);

  const verifiedState = {
    schema: SCHEMA,
    environment: 'env',
    tasks: {},
    deploys: { 'deploy:main': baseDeploy },
  };

  // Unchanged push on attempt 1 skips deploy.
  assert.equal(
    shouldDeploy({
      eventName: 'push',
      deployBranch: 'main',
      runAttempt: '1',
      currentDeployKey: baseDeploy,
      verifiedState,
    }),
    false,
  );

  // Docs/tests/CI changes do not change the deploy key.
  const docsKey = deployKey(mutateEntry(baseTree, 'README.md'), {
    deployBranch: 'main',
    protectProduction: 'true',
    allowedEmails: 'viewer@example.com',
  });
  assert.equal(docsKey, baseDeploy);
  assert.equal(
    shouldDeploy({
      eventName: 'push',
      deployBranch: 'main',
      runAttempt: '1',
      currentDeployKey: docsKey,
      verifiedState,
    }),
    false,
  );

  // Manual rerun (RUN_ATTEMPT > 1) forces deploy reconciliation even with a matching key.
  assert.equal(
    shouldDeploy({
      eventName: 'push',
      deployBranch: 'main',
      runAttempt: '2',
      currentDeployKey: baseDeploy,
      verifiedState,
    }),
    true,
  );

  // Toggling PROTECT_PRODUCTION invalidates the deploy key.
  const publicKey = deployKey(baseTree, {
    deployBranch: 'main',
    protectProduction: 'false',
    allowedEmails: 'viewer@example.com',
  });
  assert.notEqual(publicKey, baseDeploy);
  assert.equal(
    shouldDeploy({
      eventName: 'push',
      deployBranch: 'main',
      runAttempt: '1',
      currentDeployKey: publicKey,
      verifiedState,
    }),
    true,
  );

  // Changing ACCESS_ALLOWED_EMAILS invalidates the deploy key.
  const newEmailsKey = deployKey(baseTree, {
    deployBranch: 'main',
    protectProduction: 'true',
    allowedEmails: 'viewer@example.com, second@example.com',
  });
  assert.notEqual(newEmailsKey, baseDeploy);
  assert.equal(
    shouldDeploy({
      eventName: 'push',
      deployBranch: 'main',
      runAttempt: '1',
      currentDeployKey: newEmailsKey,
      verifiedState,
    }),
    true,
  );

  // Changing build inputs or deployment scripts invalidates the deploy key.
  for (const path of [
    'src/styles/site.css',
    'public/analytics.js',
    'astro.config.mjs',
    'worker/index.js',
    'wrangler.json',
    'scripts/deployment-assets.mjs',
    'scripts/configure-cloudflare.mjs',
    'scripts/deploy-workers.mjs',
    'scripts/deployment-api.mjs',
  ]) {
    const mutated = deployKey(mutateEntry(baseTree, path), {
      deployBranch: 'main',
      protectProduction: 'true',
      allowedEmails: 'viewer@example.com',
    });
    assert.notEqual(mutated, baseDeploy, path);
  }

  // Non-push events never trigger push deploy.
  assert.equal(
    shouldDeploy({
      eventName: 'pull_request_target',
      deployBranch: 'main',
      runAttempt: '1',
      currentDeployKey: publicKey,
      verifiedState: null,
    }),
    false,
  );
});

test('restored packages must agree with the lockfile', () => {
  const lockfile = {
    packages: {
      '': { name: 'root' },
      'node_modules/a': { version: '1.0.0' },
      'node_modules/b': { version: '2.0.0', dev: true },
      'node_modules/c': { version: '3.0.0', optional: true, os: ['darwin'] },
    },
  };
  const installed = {
    packages: {
      'node_modules/a': { version: '1.0.0' },
      'node_modules/b': { version: '2.0.0' },
    },
  };
  assert.equal(modulesMatchLockfile(lockfile, installed), true);
  const outdated = { packages: { ...installed.packages, 'node_modules/a': { version: '0.9.0' } } };
  assert.equal(modulesMatchLockfile(lockfile, outdated), false);
  assert.equal(
    modulesMatchLockfile(lockfile, { packages: { 'node_modules/a': { version: '1.0.0' } } }),
    false,
  );
  const extra = { packages: { ...installed.packages, 'node_modules/x': { version: '1.0.0' } } };
  assert.equal(modulesMatchLockfile(lockfile, extra), false);
  assert.equal(modulesMatchLockfile(lockfile, undefined), false);
});

test('validation code does not read documentation-only files', () => {
  // The documentation shortcut reruns only prettier for these files. If validation starts
  // reading them, narrow isDocumentationPath in scripts/ci-cache.mjs.
  const skip = new Set(['scripts/ci-cache.mjs', 'tests/ci-pipeline.test.mjs']);
  const code = /\.(?:mjs|cjs|js|ts|astro|json|sh)$/;
  const files = ['astro.config.mjs', 'playwright.config.mjs', 'package.json', 'tsconfig.json'];
  const walk = (directory) => {
    for (const item of readdirSync(join(repository, directory), { withFileTypes: true })) {
      const path = `${directory}/${item.name}`;
      if (item.isDirectory()) walk(path);
      else if (code.test(item.name) && !skip.has(path)) files.push(path);
    }
  };
  ['src', 'scripts', 'tests', 'worker'].forEach(walk);
  const reference = /README|IMPLEMENTATION\.md|AGENTS\.md|\.agents\b/;
  const offenders = files.filter((file) =>
    reference.test(readFileSync(join(repository, file), 'utf8')),
  );
  assert.deepEqual(
    offenders.map((file) => relative('.', file)),
    [],
  );
});

test('workflow actions stay pinned and unified state cache never trusts fork runs', () => {
  for (const step of steps.filter((step) => step.uses)) {
    assert.match(step.uses, /@[0-9a-f]{40}$/, step.uses);
  }
  const checkout = steps.find((step) => step.uses?.includes('actions/checkout'));
  assert.equal(checkout.with['persist-credentials'], false);
  assert.equal(String(workflow.env.GIT_CONFIG_COUNT), '1');
  assert.equal(workflow.env.GIT_CONFIG_KEY_0, 'safe.directory');
  assert.equal(workflow.env.GIT_CONFIG_VALUE_0, '*');

  const named = (name) => steps.find((step) => step.name === name);
  const indexOf = (name) => steps.findIndex((step) => step.name === name);
  const sameRepository =
    'github.event.pull_request.head.repo.id == github.event.pull_request.base.repo.id';

  // Unified state cache restores BEFORE node_modules and includes Prettier cache.
  const stateRestore = named('Restore CI state cache');
  assert.ok(stateRestore);
  assert.ok(stateRestore.if.includes("steps.keys.outputs.enabled == 'true'"));
  assert.ok(stateRestore.if.includes(sameRepository));
  assert.ok(stateRestore.with.path.includes('~/.cache/portfolio-ci/state.json'));
  assert.ok(stateRestore.with.path.includes('.cache/prettier/.prettier-cache'));
  assert.ok(indexOf('Restore CI state cache') < indexOf('Restore installed packages'));

  // node_modules restore is skipped when neither validation nor deploy needs it.
  const modulesRestore = named('Restore installed packages');
  assert.ok(modulesRestore.if.includes("steps.plan.outputs.needs_modules == 'true'"));

  // Validation and deployment gates stay strict.
  const validate = named('Validate the revision before deployment');
  assert.ok(validate.if.includes(sameRepository));
  assert.match(validate.run, /scripts\/ci-validate\.sh/);
  const deploy = named('Deploy to Cloudflare');
  assert.ok(deploy.if.includes("github.event_name == 'push'"));
  assert.ok(deploy.if.includes("steps.plan.outputs.deploy_needed == 'true'"));

  // Exactly one state cache restore and one state cache save, both gated on trusted runs.
  const stateRestores = steps.filter(
    (step) => step.uses?.includes('/restore@') && step.with.path.includes('portfolio-ci'),
  );
  const stateSaves = steps.filter(
    (step) => step.uses?.includes('/save@') && step.with.path.includes('portfolio-ci'),
  );
  assert.equal(stateRestores.length, 1);
  assert.equal(stateSaves.length, 1);

  const signStep = named('Sign CI state cache');
  const saveStep = stateSaves[0];
  assert.ok(signStep);
  for (const writer of [signStep, saveStep]) {
    assert.ok(writer.if.includes("steps.keys.outputs.enabled == 'true'"), writer.name);
    assert.ok(writer.if.includes(sameRepository), writer.name);
  }
  assert.ok(saveStep.if.includes("steps.mark.outcome == 'success'"));
  assert.ok(saveStep.if.includes("steps.mark.outputs.save == 'true'"));
  assert.ok(saveStep.with.path.includes('~/.cache/portfolio-ci/state.json'));
  assert.ok(saveStep.with.path.includes('.cache/prettier/.prettier-cache'));
});

test('ci-validate partitions heavy unit tests so they never overlap post-build checks', () => {
  const script = readFileSync(join(repository, 'scripts/ci-validate.sh'), 'utf8');
  const match = script.match(/heavy_unit_set=\(([\s\S]*?)\)/);
  assert.ok(match, 'heavy_unit_set must be defined in scripts/ci-validate.sh');

  const heavyUnits = [...match[1].matchAll(/"([^"]+)"/g)].map(([, file]) => file);
  assert.deepEqual(heavyUnits, [
    'tests/frontend-interactions.test.mjs',
    'tests/markdown-content.test.mjs',
  ]);
  for (const file of heavyUnits) {
    assert.equal(existsSync(join(repository, file)), true, file);
  }

  const drainHeavyIndex = script.indexOf('finish_job "$heavy_idx"');
  const launchPostIndex = script.indexOf('for i in "${!post_cmds[@]}"; do');
  assert.ok(drainHeavyIndex !== -1, 'heavy unit job must be awaited before post-build checks');
  assert.ok(launchPostIndex !== -1, 'post-build checks loop must exist');
  assert.ok(
    drainHeavyIndex < launchPostIndex,
    'heavy unit tests must finish before post-build checks launch',
  );
});
