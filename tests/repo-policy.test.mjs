// Repository rules that used to live only in prose instructions for people and agents.
// Not registered in scripts/ci-cache.mjs on purpose: it reads the whole tree, so it hashes
// against the full tree and reruns on every change.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (path) => readFileSync(join(root, path), 'utf8');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
const tracked = git('ls-files', '-z').split('\0').filter(Boolean);
const packageJson = JSON.parse(read('package.json'));

test('Cloudflare Workers is the only hosting and CI/CD target', () => {
  const otherHosting =
    /(^|\/)(vercel\.json|netlify\.toml|fly\.toml|render\.ya?ml|firebase\.json|app\.ya?ml|Procfile|Dockerfile|Containerfile|(docker-)?compose\.ya?ml)$|(^|\/)\.(vercel|netlify|github)\//;
  const offenders = tracked.filter(
    (path) => !path.startsWith('previews/legacy/') && otherHosting.test(path),
  );
  assert.deepEqual(offenders, [], 'Remove hosting configuration for other providers.');

  const workflows = tracked.filter((path) => path.startsWith('.forgejo/'));
  assert.deepEqual(workflows, ['.forgejo/workflows/cloudflare.yml']);

  for (const [name, command] of Object.entries(packageJson.scripts)) {
    if (/deploy|publish|release/i.test(name)) {
      assert.match(command, /^node scripts\/deploy-workers\.mjs \w+$/, `npm script ${name}`);
    }
  }

  const deploymentSurface = tracked.filter(
    (path) =>
      ['package.json', 'wrangler.json', 'astro.config.mjs'].includes(path) ||
      /^(\.forgejo|scripts|worker)\//.test(path),
  );
  for (const path of deploymentSurface) {
    assert.doesNotMatch(read(path), /chatgpt|openai/i, `${path} must not target OpenAI hosting.`);
  }
});

test('the archived previews are never built or deployed', () => {
  const references = tracked.filter(
    (path) =>
      !path.startsWith('previews/') &&
      !path.startsWith('portfolio/dist/') &&
      path !== 'tests/repo-policy.test.mjs' &&
      /\.(m?js|ts|astro|json|ya?ml|sh)$/.test(path) &&
      /previews\/legacy|legacy\/Dockerfile/.test(read(path)),
  );
  assert.deepEqual(references, []);
  assert.doesNotMatch(read('astro.config.mjs'), /publicDir:\s*['"][^'"]*previews/);
});

test('the CI container matches the installed Playwright version and is digest-pinned', () => {
  const workflow = read('.forgejo/workflows/cloudflare.yml');
  const match = workflow.match(
    /container: mcr\.microsoft\.com\/playwright:v([\d.]+)-\w+@sha256:[0-9a-f]{64}\n/,
  );
  assert.ok(match, 'Pin the Playwright container by version tag and sha256 digest.');
  assert.equal(match[1], packageJson.devDependencies['@playwright/test']);
  const lock = JSON.parse(read('package-lock.json'));
  assert.equal(lock.packages['node_modules/@playwright/test'].version, match[1]);
});

// PR closure skips `npm ci`, so pr-worker.mjs must load with no installed packages.
test('pr-worker.mjs statically imports only Node built-ins and local files', () => {
  const staticImport =
    /(?:^|\n)\s*(?:import|export)\b[^;]*?\bfrom\s*['"]([^'"]+)['"]|(?:^|\n)\s*import\s*['"]([^'"]+)['"]/g;
  const seen = new Set();
  const visit = (path) => {
    if (seen.has(path)) return;
    seen.add(path);
    if (path.endsWith('.json')) return;
    for (const match of read(path).matchAll(staticImport)) {
      const specifier = match[1] ?? match[2];
      if (specifier.startsWith('node:')) continue;
      assert.ok(
        specifier.startsWith('.'),
        `${path} statically imports the package ${specifier}; use a dynamic import() instead.`,
      );
      visit(posix.join(posix.dirname(path), specifier));
    }
  };
  visit('scripts/pr-worker.mjs');
  assert.ok(seen.size > 1);
});

test('security.txt expires in the future and less than a year ahead (RFC 9116)', () => {
  const [, expires] = read('src/pages/.well-known/security.txt.ts').match(/Expires: (\S+Z)/);
  const remaining = Date.parse(expires) - Date.now();
  assert.ok(remaining > 0, `security.txt expired on ${expires}. Set a new date.`);
  assert.ok(remaining <= 365 * 86_400_000, `security.txt Expires ${expires} is over a year away.`);
});

test('every tracked text file checks out with LF line endings', () => {
  const wrong = git('ls-files', '--eol')
    .split('\n')
    .filter(Boolean)
    .map((line) => line.match(/^i\/(\S*)\s+w\/(\S*)\s+attr\/(.*?)\s*\t(.*)$/))
    .filter(([, index]) => index !== '-text' && index !== 'none' && index !== '')
    .filter(([, index, , attr, path]) =>
      path.endsWith('.cmd')
        ? !attr.includes('eol=crlf')
        : index === 'crlf' || !attr.includes('eol=lf'),
    )
    .map(([, , , , path]) => path);
  assert.deepEqual(wrong, [], 'Fix .gitattributes so these files check out with LF.');
});

test('site code uses ui-sdk entry points and components instead of hand-rolled widgets', () => {
  const sources = tracked.filter((path) => /^src\/.*\.(astro|m?js|ts)$/.test(path));
  for (const path of sources) {
    const source = read(path);
    assert.doesNotMatch(source, /@ui-sdk\/[\w-]+\/internal/, `${path}: never import internals.`);
    assert.doesNotMatch(
      source,
      /['"]@ui-sdk\/[\w-]+['"]/,
      `${path}: import each component from its entry, such as @ui-sdk/web/dialog.`,
    );
    assert.doesNotMatch(
      source,
      /\brole['"]?\s*[=:,]\s*['"`](dialog|alertdialog|listbox|menu|menubar|tablist|switch|slider|radiogroup|toolbar|tree|combobox)['"`]/,
      `${path}: use the ui-sdk component instead of hand-rolling this ARIA role.`,
    );
  }
});

test('browser tests use a per-checkout port so parallel worktrees never share a server', () => {
  const config = read('playwright.config.mjs');
  assert.doesNotMatch(config, /127\.0\.0\.1:\d{2,5}/, 'Derive the port from the checkout path.');
  assert.match(config, /reuseExistingServer/);
});
