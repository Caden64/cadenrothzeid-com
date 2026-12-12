// Repository rules for people and agents, enforced as tests.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { projectIdentity, publishedSlugGaps } from '../src/lib/published-slugs.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (path) => readFileSync(join(root, path), 'utf8');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
const tracked = git('ls-files', '-z').split('\0').filter(Boolean);
const packageJson = JSON.parse(read('package.json'));

test('Cloudflare Workers is the only hosting and CI/CD target', () => {
  const otherHosting =
    /(^|\/)(vercel\.json|netlify\.toml|fly\.toml|render\.ya?ml|firebase\.json|app\.ya?ml|Procfile|Dockerfile|Containerfile|(docker-)?compose\.ya?ml)$|(^|\/)\.(vercel|netlify)\//;
  const offenders = tracked.filter(
    (path) => !path.startsWith('previews/legacy/') && otherHosting.test(path),
  );
  assert.deepEqual(offenders, [], 'Remove hosting configuration for other providers.');

  const workflows = tracked.filter(
    (path) => path.startsWith('.github/') || path.startsWith('.forgejo/'),
  );
  assert.deepEqual(workflows, ['.github/workflows/cloudflare.yml']);

  for (const [name, command] of Object.entries(packageJson.scripts)) {
    if (/deploy|publish|release/i.test(name)) {
      assert.match(command, /^node scripts\/deploy-workers\.mjs \w+$/, `npm script ${name}`);
    }
  }

  const deploymentSurface = tracked.filter(
    (path) =>
      ['package.json', 'wrangler.json', 'astro.config.mjs'].includes(path) ||
      /^(\.github\/workflows|scripts|worker)\//.test(path),
  );
  for (const path of deploymentSurface) {
    assert.doesNotMatch(read(path), /chatgpt|openai/i, `${path} must not target OpenAI hosting.`);
  }
});

test('the archived previews are never built or deployed', () => {
  const references = tracked.filter(
    (path) =>
      !path.startsWith('previews/') &&
      path !== 'tests/repo-policy.test.mjs' &&
      /\.(m?js|ts|astro|json|ya?ml|sh)$/.test(path) &&
      /previews\/legacy|legacy\/Dockerfile/.test(read(path)),
  );
  assert.deepEqual(references, []);
  assert.doesNotMatch(read('astro.config.mjs'), /publicDir:\s*['"][^'"]*previews/);
});

test('the CI container matches the installed Playwright version and is digest-pinned', () => {
  const workflow = read('.github/workflows/cloudflare.yml');
  const match = workflow.match(
    /container: mcr\.microsoft\.com\/playwright:v([\d.]+)-\w+@sha256:[0-9a-f]{64}\n/,
  );
  assert.ok(match, 'Pin the Playwright container by version tag and sha256 digest.');
  assert.equal(match[1], packageJson.devDependencies['@playwright/test']);
  const lock = JSON.parse(read('package-lock.json'));
  assert.equal(lock.packages['node_modules/@playwright/test'].version, match[1]);
});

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

test('projectIdentity reads flow and block alias lists', () => {
  assert.deepEqual(projectIdentity('---\nslug: a\naliases: [old-slug]\n---\n'), {
    slug: 'a',
    draft: false,
    aliases: ['old-slug'],
  });
  assert.deepEqual(projectIdentity('---\nslug: a\naliases:\n  - old-slug\n---\n').aliases, [
    'old-slug',
  ]);
});

test('every published project slug stays reachable after a rename', () => {
  const registry = JSON.parse(read('src/content/published-slugs.json'));
  assert.ok(Array.isArray(registry), 'src/content/published-slugs.json must be a list of slugs.');
  const projects = readdirSync(join(root, 'src/content/projects'), { recursive: true })
    .filter((name) => String(name).endsWith('.md'))
    .map((name) => projectIdentity(read(join('src/content/projects', String(name)))));
  const { missing, unregistered } = publishedSlugGaps(projects, registry);
  assert.deepEqual(
    unregistered,
    [],
    `Add ${unregistered.join(', ')} to src/content/published-slugs.json when you publish the project. Leave that slug in the file if you rename it, and put the old slug in aliases.`,
  );
  assert.deepEqual(
    missing,
    [],
    `${missing.join(', ')} is listed in src/content/published-slugs.json but no published project has that slug or alias. Add it to aliases so /projects/<slug> keeps redirecting. Do not remove it from the registry.`,
  );
  for (const slug of ['hnh-microlab', 'def-con-34', 'def-con-34-nixos']) {
    assert.ok(
      registry.includes(slug),
      `${slug} was published (def-con-34-nixos was the public URL until 0afae9d). Keep it in src/content/published-slugs.json.`,
    );
  }
});

test('browser tests use a per-checkout port so parallel worktrees never share a server', () => {
  const config = read('playwright.config.mjs');
  assert.doesNotMatch(config, /127\.0\.0\.1:\d{2,5}/, 'Derive the port from the checkout path.');
  assert.match(config, /reuseExistingServer/);
});
