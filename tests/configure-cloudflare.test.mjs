import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { configure } from '../scripts/configure-cloudflare.mjs';
import {
  deployPreview,
  deletePreview,
  deleteLegacyPreview,
  publishPreview,
} from '../scripts/pr-worker.mjs';
import config from '../wrangler.json' with { type: 'json' };

function application(environment) {
  const domain = config.env[environment].routes[0].pattern;
  return {
    id: environment + '-id',
    type: 'self_hosted',
    name: `Caden portfolio (${environment})`,
    domain,
    destinations: [{ type: 'public', uri: domain }],
  };
}

function mockCloudflare(t, responses, settings = {}) {
  const originalEnv = process.env;
  t.after(() => {
    process.env = originalEnv;
  });
  process.env = {
    ...originalEnv,
    CLOUDFLARE_ACCOUNT_ID: 'test-account',
    CLOUDFLARE_API_TOKEN: 'test-token',
    ACCESS_ALLOWED_EMAILS: 'viewer@example.com',
    PROTECT_PRODUCTION: '',
    ...settings,
  };
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const { hostname, pathname, searchParams } = new URL(url);
    const method = options.method ?? 'GET';
    const body = options.body && JSON.parse(options.body);
    calls.push({ method, hostname, pathname, searchParams, body });
    assert.ok(responses.length, `Unexpected ${method} ${pathname}`);
    const next = responses.shift();
    return next instanceof Response ? next : Response.json(next);
  });
  return calls;
}

const success = (result) => ({ success: true, result });

test('production defaults to a hostname-wide policy for only the allowed emails', async (t) => {
  const calls = mockCloudflare(
    t,
    [success([]), success({}), success([]), success({ id: 'new-app' })],
    {
      ACCESS_ALLOWED_EMAILS: 'Viewer@example.com, viewer@example.com',
      PROTECT_PRODUCTION: '',
    },
  );
  await configure('production');
  assert.deepEqual(
    calls.map((call) => call.method),
    ['GET', 'POST', 'GET', 'POST'],
  );
  const desired = application('production');
  const body = calls[3].body;
  assert.equal(body.domain, desired.domain);
  assert.deepEqual(body.destinations, desired.destinations);
  assert.equal(body.policies.length, 1);
  assert.equal(body.policies[0].decision, 'allow');
  assert.deepEqual(body.policies[0].include, [{ email: { email: 'viewer@example.com' } }]);
});

test('preview stays private when production is public and an unchanged policy needs no writes', async (t) => {
  const policy = {
    id: 'policy-id',
    name: 'Portfolio viewers',
    decision: 'allow',
    include: [{ email: { email: 'viewer@example.com' } }],
  };
  const calls = mockCloudflare(t, [success([application('preview')]), success([policy])], {
    PROTECT_PRODUCTION: 'false',
  });
  await configure('preview');
  assert.deepEqual(
    calls.map((call) => call.method),
    ['GET', 'GET'],
  );
});

test('the public switch removes only the production application', async (t) => {
  const calls = mockCloudflare(
    t,
    [
      success([]),
      success({}),
      success([application('preview'), application('production')]),
      success({}),
    ],
    { PROTECT_PRODUCTION: 'false' },
  );
  await configure('production');
  assert.deepEqual(
    calls.map((call) => call.method),
    ['GET', 'POST', 'GET', 'DELETE'],
  );
  assert.match(calls[3].pathname, /\/access\/apps\/production-id$/);
});

test('an allowlist change updates the existing preview policy', async (t) => {
  const policy = {
    id: 'existing-policy',
    name: 'Portfolio viewers',
    decision: 'allow',
    include: [{ email: { email: 'former@example.com' } }],
  };
  const calls = mockCloudflare(t, [
    success([application('preview')]),
    success([policy]),
    success({}),
  ]);
  await configure('preview');
  assert.deepEqual(
    calls.map((call) => call.method),
    ['GET', 'GET', 'PUT'],
  );
  assert.match(calls[2].pathname, /\/preview-id\/policies\/existing-policy$/);
  assert.deepEqual(calls[2].body.include, [{ email: { email: 'viewer@example.com' } }]);
});

test('a conflicting path on a later results page prevents any write', async (t) => {
  const app = application('production');
  const conflict = {
    type: 'self_hosted',
    name: 'Existing application',
    domain: app.domain + '/admin',
  };
  const calls = mockCloudflare(
    t,
    [
      success([]),
      success({}),
      { ...success([app]), result_info: { total_pages: 2 } },
      { ...success([conflict]), result_info: { total_pages: 2 } },
    ],
    { PROTECT_PRODUCTION: 'false' },
  );
  await assert.rejects(configure('production'), /Conflicting Access application/);
  assert.deepEqual(
    calls.slice(2).map((call) => [call.method, call.searchParams.get('page')]),
    [
      ['GET', '1'],
      ['GET', '2'],
    ],
  );
});

test('an Access API failure rejects the deployment prerequisite', async (t) => {
  const calls = mockCloudflare(t, [
    success([]),
    { success: false, errors: [{ message: 'Insufficient permission' }] },
  ]);
  await assert.rejects(configure('preview'), /Insufficient permission/);
  assert.deepEqual(
    calls.map((call) => call.method),
    ['GET', 'POST'],
  );
});

const prDomain = {
  id: 'domain-123',
  hostname: 'pr-17-preview.rothzeid.com',
  service: 'caden-portfolio-pr-17',
  environment: 'production',
  zone_id: 'zone-id',
};
const prApp = {
  id: 'pr-app',
  type: 'self_hosted',
  name: 'Caden portfolio (PR 17)',
  domain: prDomain.hostname,
};

async function assetDirectory(t) {
  const directory = await mkdtemp(join(tmpdir(), 'portfolio-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, 'index.html'), '<h1>PR preview</h1>');
  return directory;
}

const productionDomain = {
  hostname: 'caden.rothzeid.com',
  service: config.env.production.name,
  zone_id: 'zone-id',
  previews_enabled: false,
};
const nativePrerequisites = () => [
  success({ enabled: false, previews_enabled: false }),
  success([]),
  success([productionDomain]),
];
const workerAbsent = () =>
  Response.json({ success: false, errors: [{ code: 10007 }] }, { status: 404 });
const legacyAbsent = () => [success([]), success([]), success([]), workerAbsent()];
const stablePreview = 'https://pr-17.previews.rothzeid.com';
const nativePath = `/client/v4/accounts/test-account/workers/workers/${config.env.production.name}/previews`;
const publication = (deploymentId, previewId = 'native-preview-id') => ({
  preview: { id: previewId, name: 'pr-17', urls: [stablePreview] },
  deployment: {
    id: deploymentId,
    urls: [`https://${deploymentId}-pr-17.previews.rothzeid.com`],
  },
});
const previewAbsent = () =>
  Response.json({ success: false, errors: [{ code: 10025 }] }, { status: 404 });
const accessRedirect = (url) =>
  new Response(null, {
    status: 302,
    headers: {
      'CF-Ray': 'cloudflare-edge',
      Location: `https://team.cloudflareaccess.com/cdn-cgi/access/login/${new URL(url).hostname}`,
    },
  });
const accessRedirects = ({ preview, deployment }) =>
  [...preview.urls, ...deployment.urls].map(accessRedirect);
const newNativeDomain = () => [...nativePrerequisites(), success([]), success({}), success({})];

test('PR deploy protects all preview URLs before attaching the preview-only domain and publishing', async (t) => {
  const placeholder = publication('placeholder');
  const published = publication('published');
  const calls = mockCloudflare(
    t,
    [
      ...newNativeDomain(),
      previewAbsent(),
      ...accessRedirects(placeholder),
      ...accessRedirects(published),
      ...legacyAbsent(),
    ],
    { PROTECT_PRODUCTION: 'false' },
  );
  const source = await assetDirectory(t);
  const securityText = 'Contact: mailto:security@example.com\n';
  await mkdir(join(source, '.well-known'));
  await writeFile(join(source, '.well-known/security.txt'), securityText);
  let staged;
  const publishedContents = [];
  await deployPreview('17', source, async (directory, number) => {
    staged = directory;
    assert.equal(number, '17');
    assert.equal(calls[4].body.domain, '*.previews.rothzeid.com');
    assert.deepEqual(calls[5].body, {
      hostname: 'previews.rothzeid.com',
      service: config.env.production.name,
      zone_id: 'zone-id',
      environment: 'production',
      enabled: false,
      previews_enabled: true,
    });
    const worker = JSON.parse(await readFile(join(directory, 'wrangler.json'), 'utf8'));
    assert.equal(worker.name, config.env.production.name);
    assert.equal(worker.workers_dev, false);
    assert.equal(worker.preview_urls, false);
    assert.deepEqual(worker.previews, {});
    assert.equal(worker.routes, undefined);
    publishedContents.push(
      await readFile(join(directory, worker.assets.directory, 'index.html'), 'utf8'),
    );
    const headers = await readFile(join(directory, worker.assets.directory, '_headers'), 'utf8');
    assert.match(headers, /X-Robots-Tag: noindex, nofollow/);
    assert.match(headers, /Cache-Control: private, no-store/);
    assert.doesNotMatch(headers, /posthog/);
    if (publishedContents.length === 1) return placeholder;
    assert.equal(
      await readFile(join(directory, worker.assets.directory, '.well-known/security.txt'), 'utf8'),
      securityText,
    );
    assert.deepEqual(
      calls.slice(-2).map((call) => [call.method, call.pathname]),
      [
        ['HEAD', '/'],
        ['HEAD', '/'],
      ],
    );
    return published;
  });
  assert.deepEqual(publishedContents, [
    '<!doctype html><title>Preview setup</title>',
    '<h1>PR preview</h1>',
  ]);
  assert.ok(
    calls
      .filter((c) => c.method === 'DELETE')
      .every((c) => !c.pathname.endsWith(config.env.production.name)),
  );
  await assert.rejects(readFile(join(staged, 'wrangler.json')), { code: 'ENOENT' });
});

test('PR deploy stops before domain changes or publication when Access fails', async (t) => {
  const calls = mockCloudflare(t, [
    ...nativePrerequisites(),
    success([]),
    { success: false, errors: [{ message: 'Access denied' }] },
  ]);
  await assert.rejects(
    deployPreview('17', await assetDirectory(t), () => assert.fail('published')),
    /Access denied/,
  );
  assert.equal(calls.length, 5);
});

test('PR deploy refuses alternative public URLs', async (t) => {
  const responses = nativePrerequisites();
  responses[0] = success({ enabled: false, previews_enabled: true });
  const calls = mockCloudflare(t, responses);
  await assert.rejects(
    deployPreview('17', await assetDirectory(t), () => assert.fail('published')),
    /Disable workers.dev/,
  );
  assert.ok(calls.every((c) => c.method === 'GET'));
});

test('PR deploy refuses a more specific Access application that could bypass the wildcard', async (t) => {
  mockCloudflare(t, [
    ...nativePrerequisites(),
    success([{ type: 'self_hosted', name: 'Other', domain: 'pr-17.previews.rothzeid.com/admin' }]),
  ]);
  await assert.rejects(
    deployPreview('17', await assetDirectory(t), () => assert.fail('published')),
    /Conflicting Access/,
  );
});

test('PR deploy rejects Cloudflare control files before calling Cloudflare', async (t) => {
  const calls = mockCloudflare(t, []);
  const source = await assetDirectory(t);
  await writeFile(join(source, '_worker.js'), '');
  await assert.rejects(deployPreview('17', source), /control file/);
  assert.equal(calls.length, 0);
});

test('PR deploy limits the hidden asset exception to a root .well-known/security.txt file', async (t) => {
  const calls = mockCloudflare(t, []);

  const hiddenFile = await assetDirectory(t);
  await writeFile(join(hiddenFile, '.well-known'), '');
  await assert.rejects(deployPreview('17', hiddenFile), /directory.*\.well-known/);

  const nested = await assetDirectory(t);
  await mkdir(join(nested, 'nested', '.well-known'), { recursive: true });
  await writeFile(join(nested, 'nested', '.well-known', 'security.txt'), '');
  await assert.rejects(deployPreview('17', nested), /control file.*\.well-known/);

  const otherFile = await assetDirectory(t);
  await mkdir(join(otherFile, '.well-known'));
  await writeFile(join(otherFile, '.well-known', 'other.txt'), '');
  await assert.rejects(deployPreview('17', otherFile), /control file.*other\.txt/);

  const directory = await assetDirectory(t);
  await mkdir(join(directory, '.well-known', 'security.txt'), { recursive: true });
  await assert.rejects(deployPreview('17', directory), /control file.*security\.txt/);

  assert.equal(calls.length, 0);
});

test('PR deploy rejects symlinked entries and asset root ancestors', async (t) => {
  mockCloudflare(t, []);
  const source = await assetDirectory(t);
  const actual = await assetDirectory(t);
  await mkdir(join(actual, 'dist'));
  const linked = join(source, 'linked');
  await symlink(actual, linked, 'junction');
  await assert.rejects(deployPreview('17', join(linked, 'dist')), /symlink/);
  await assert.rejects(deployPreview('17', source), /regular files/);
});

test('PR cleanup deletes the Worker first, then detaches a remaining domain and removes Access', async (t) => {
  const calls = mockCloudflare(t, [
    success([prDomain]),
    success([prDomain]),
    success([prApp, application('production')]),
    success([]),
    new Response(null, { status: 204 }),
    success([prDomain]),
    success([prDomain]),
    success({}),
    success({}),
  ]);
  await deleteLegacyPreview('17');
  assert.deepEqual(
    calls.filter((call) => call.method === 'DELETE').map((call) => call.pathname),
    [
      '/client/v4/accounts/test-account/workers/services/caden-portfolio-pr-17',
      '/client/v4/accounts/test-account/workers/domains/domain-123',
      '/client/v4/accounts/test-account/access/apps/pr-app',
    ],
  );
  assert.equal(calls[3].pathname, '/client/v4/zones/zone-id/workers/routes');
  assert.equal(calls[4].searchParams.get('force'), 'false');
});

test('PR cleanup tolerates an already removed Worker', async (t) => {
  const calls = mockCloudflare(t, [
    success([prDomain]),
    success([prDomain]),
    success([prApp]),
    success([]),
    workerAbsent(),
    success([]),
    success([]),
    success({}),
  ]);
  await deleteLegacyPreview('17');
  assert.equal(calls.at(-1).method, 'DELETE');
  assert.match(calls.at(-1).pathname, /\/access\/apps\/pr-app$/);
});

test('PR cleanup can resume when the first service deletion fails before removing the domain', async (t) => {
  const calls = mockCloudflare(t, [
    success([prDomain]),
    success([prDomain]),
    success([prApp]),
    success([]),
    { success: false, errors: [{ message: 'In use' }] },
    success([prDomain]),
    success([prDomain]),
    success([prApp]),
    success([]),
    new Response(null, { status: 204 }),
    success([]),
    success([]),
    success({}),
  ]);
  await assert.rejects(deleteLegacyPreview('17'), /In use/);
  assert.equal(calls.length, 5);
  assert.ok(
    calls
      .filter((call) => call.method === 'DELETE')
      .every((call) => call.pathname.includes('/workers/services/')),
  );
  await deleteLegacyPreview('17');
  assert.deepEqual(
    calls.filter((call) => call.method === 'DELETE').map((call) => call.pathname),
    [
      '/client/v4/accounts/test-account/workers/services/caden-portfolio-pr-17',
      '/client/v4/accounts/test-account/workers/services/caden-portfolio-pr-17',
      '/client/v4/accounts/test-account/access/apps/pr-app',
    ],
  );
});

test('PR cleanup can resume after the service and custom domain disappear during the first run', async (t) => {
  const calls = mockCloudflare(t, [
    success([prDomain]),
    success([prDomain]),
    success([prApp]),
    success([]),
    new Response(null, { status: 204 }),
    { success: false, errors: [{ message: 'Interrupted after deletion' }] },
    success([]),
    success([]),
    success([]),
    success([prApp]),
    workerAbsent(),
    success({}),
  ]);
  await assert.rejects(deleteLegacyPreview('17'), /Interrupted after deletion/);
  await deleteLegacyPreview('17');
  assert.deepEqual(
    calls.filter((call) => call.method === 'DELETE').map((call) => call.pathname),
    [
      '/client/v4/accounts/test-account/workers/services/caden-portfolio-pr-17',
      '/client/v4/accounts/test-account/access/apps/pr-app',
    ],
  );
});

test('legacy cleanup removes only the exact stale Access app when the old domain is absent', async (t) => {
  const calls = mockCloudflare(t, [
    success([]),
    success([]),
    success([prApp]),
    workerAbsent(),
    success({}),
  ]);
  await deleteLegacyPreview('17');
  const deleted = calls.filter((call) => call.method === 'DELETE').map((call) => call.pathname);
  assert.deepEqual(deleted, ['/client/v4/accounts/test-account/access/apps/pr-app']);
});

test('legacy cleanup is repeatable when the domain, Worker and Access app are already absent', async (t) => {
  const calls = mockCloudflare(t, legacyAbsent());
  await deleteLegacyPreview('17');
  assert.deepEqual(
    calls.map((call) => call.method),
    ['GET', 'GET', 'GET', 'GET'],
  );
});

test('legacy cleanup reports an orphan and preserves its Access app when only the domain is absent', async (t) => {
  const calls = mockCloudflare(t, [
    success([]),
    success([]),
    success([prApp]),
    success({ id: prDomain.service }),
  ]);
  await assert.rejects(
    deleteLegacyPreview('17'),
    /still exists without its verified custom domain/,
  );
  assert.ok(calls.every((call) => call.method === 'GET'));
});

test('legacy cleanup stops when another route in the zone uses the verified Worker', async (t) => {
  const calls = mockCloudflare(t, [
    success([prDomain]),
    success([prDomain]),
    success([prApp]),
    success([{ pattern: 'other.rothzeid.com/*', script: prDomain.service }]),
  ]);
  await assert.rejects(deleteLegacyPreview('17'), /A Worker Route also uses caden-portfolio-pr-17/);
  assert.ok(calls.every((call) => call.method === 'GET'));
});

test('legacy cleanup checks for conflicting Access apps before detaching a verified domain', async (t) => {
  const calls = mockCloudflare(t, [
    success([prDomain]),
    success([prDomain]),
    success([{ ...prApp, name: 'Other app' }]),
  ]);
  await assert.rejects(deleteLegacyPreview('17'), /Conflicting Access application/);
  assert.ok(calls.every((c) => c.method === 'GET'));
});

test('PR cleanup rejects mismatched domains and invalid PR numbers', async (t) => {
  const calls = mockCloudflare(t, [success([{ ...prDomain, service: 'production' }]), success([])]);
  await assert.rejects(deleteLegacyPreview('17'), /Conflicting Worker/);
  await assert.rejects(deleteLegacyPreview('../'), /decimal PR number/);
  assert.deepEqual(
    calls.map((call) => call.method),
    ['GET', 'GET'],
  );
});

test('native cleanup deletes only the selected preview and keeps shared protection', async (t) => {
  const calls = mockCloudflare(t, [new Response(null, { status: 204 }), ...legacyAbsent()]);
  await deletePreview('17');
  assert.equal(calls[0].pathname, `${nativePath}/pr-17`);
  assert.equal(calls[0].method, 'DELETE');
  assert.ok(calls.every((c) => !(c.method === 'DELETE' && c.pathname.includes('/access/apps/'))));
});

test('native cleanup tolerates an absent preview but stops on other errors', async (t) => {
  mockCloudflare(t, [previewAbsent(), ...legacyAbsent()]);
  await deletePreview('17');
});

test('native cleanup does not retire legacy resources after a deletion failure', async (t) => {
  const calls = mockCloudflare(t, [{ success: false, errors: [{ message: 'Permission denied' }] }]);
  await assert.rejects(deletePreview('17'), /Permission denied/);
  assert.equal(calls.length, 1);
  await assert.rejects(deletePreview('../'), /decimal PR number/);
});

function wranglerRecords({ preview, deployment }) {
  return [
    { type: 'wrangler-session', version: 1, wrangler_version: '4.168.0' },
    {
      type: 'preview',
      version: 1,
      worker_name: config.env.production.name,
      preview_id: preview.id,
      preview_name: preview.name,
      preview_slug: preview.name,
      preview_urls: preview.urls,
      deployment_id: deployment.id,
      deployment_urls: deployment.urls,
    },
  ];
}

function writeWranglerRecords(path, records) {
  writeFileSync(path, records.map((record) => JSON.stringify(record)).join('\n') + '\n');
}

test('Wrangler reads a fresh JSONL file after mixed asset progress and JSON stdout', async (t) => {
  const directory = await assetDirectory(t);
  const published = publication('published');
  const outputPaths = new Set();
  const execute = (executable, args, options) => {
    assert.equal(executable, process.execPath);
    assert.deepEqual(args.slice(1), [
      'preview',
      '--name',
      'pr-17',
      '--tag',
      args[5],
      '--ignore-base-config',
      '--json',
      '--config',
      'wrangler.json',
    ]);
    assert.match(args[5], /^[a-f\d-]{36}$/);
    assert.equal(options.cwd, directory);
    assert.equal(options.stdio[1], 'ignore');
    const path = options.env.WRANGLER_OUTPUT_FILE_PATH;
    assert.equal(existsSync(path), false);
    outputPaths.add(path);
    writeWranglerRecords(path, wranglerRecords(published));
    return `🌀 Building list of assets...\n✨ Read 1 file from the assets directory.\n${JSON.stringify(published, null, 2)}\n`;
  };
  assert.deepEqual(await publishPreview(directory, '17', execute), published);
  assert.deepEqual(await publishPreview(directory, '17', execute), published);
  assert.equal(outputPaths.size, 2);
  assert.ok([...outputPaths].every((path) => !existsSync(dirname(path))));
});

test('invalid or unreadable Wrangler records are reconciled and their temporary output is removed', async (t) => {
  const record = wranglerRecords(publication('published'))[1];
  const cases = [
    [{ type: 'wrangler-session' }],
    [record, record],
    [{ ...record, version: 2 }],
    [{ ...record, worker_name: 'different-worker' }],
    [{ ...record, preview_name: 'pr-18' }],
    [{ ...record, deployment_id: '' }],
    [{ ...record, deployment_urls: [42] }],
    undefined,
    '{invalid JSONL}',
  ];
  for (const [index, records] of cases.entries()) {
    await t.test('invalid output ' + index, async (t) => {
      const directory = await assetDirectory(t);
      const calls = mockCloudflare(t, [previewAbsent(), previewAbsent(), previewAbsent()]);
      let outputPath;
      await assert.rejects(
        publishPreview(directory, '17', (_, _args, options) => {
          outputPath = options.env.WRANGLER_OUTPUT_FILE_PATH;
          if (typeof records === 'string') writeFileSync(outputPath, records);
          else if (records) writeWranglerRecords(outputPath, records);
          return JSON.stringify(record);
        }),
        /did not write a valid structured result/,
      );
      assert.equal(calls.length, 3);
      assert.ok(calls.every(({ method }) => method === 'GET'));
      assert.equal(existsSync(dirname(outputPath)), false);
    });
  }
});

test('first deployment stops at the trusted placeholder when its URL is publicly reachable', async (t) => {
  const placeholder = publication('placeholder');
  const calls = mockCloudflare(t, [
    ...newNativeDomain(),
    previewAbsent(),
    new Response(null, { status: 200 }),
    accessRedirect(placeholder.deployment.urls[0]),
  ]);
  let count = 0;
  await assert.rejects(
    deployPreview('17', await assetDirectory(t), async (dir) => {
      count++;
      assert.match(await readFile(join(dir, 'assets/index.html'), 'utf8'), /Preview setup/);
      return placeholder;
    }),
    /did not require Access sign-in/,
  );
  assert.equal(count, 1);
  assert.ok(calls.every((c) => c.method !== 'DELETE'));
});

test('an unsafe existing preview stops preflight before publishing or deleting anything', async (t) => {
  const existing = publication('existing');
  const calls = mockCloudflare(t, [
    ...newNativeDomain(),
    success(existing.preview),
    success(existing.deployment),
    new Response(null, { status: 200 }),
    accessRedirect(existing.deployment.urls[0]),
  ]);
  await assert.rejects(
    deployPreview('17', await assetDirectory(t), () => assert.fail('published before Access')),
    /did not require Access sign-in/,
  );
  assert.ok(calls.every((c) => c.method !== 'DELETE'));
});

test('an existing deployment without its immutable URL cannot pass preflight', async (t) => {
  const existing = publication('existing');
  mockCloudflare(t, [
    ...newNativeDomain(),
    success(existing.preview),
    success({ ...existing.deployment, urls: [] }),
  ]);
  await assert.rejects(
    deployPreview('17', await assetDirectory(t), () => assert.fail('published before Access')),
    /Preview URLs are not ready/,
  );
});

test('failed upload leaves the prior native preview and legacy PR Worker in place', async (t) => {
  const existing = publication('existing');
  const calls = mockCloudflare(t, [
    ...newNativeDomain(),
    success(existing.preview),
    success(existing.deployment),
    ...accessRedirects(existing),
  ]);
  await assert.rejects(
    deployPreview('17', await assetDirectory(t), () => {
      throw new Error('Upload failed');
    }),
    /Upload failed/,
  );
  assert.ok(calls.every((c) => c.method !== 'DELETE'));
});

test('ambiguous Wrangler output is reconciled by the attempt tag before withdrawing exposed content', async (t) => {
  const existing = publication('existing');
  const published = publication('published');
  const responses = [
    ...newNativeDomain(),
    success(existing.preview),
    success(existing.deployment),
    ...accessRedirects(existing),
  ];
  const calls = mockCloudflare(t, responses);
  const publish = (directory, number) =>
    publishPreview(directory, number, (_, args, options) => {
      const records = wranglerRecords(published);
      writeWranglerRecords(options.env.WRANGLER_OUTPUT_FILE_PATH, [...records, records[1]]);
      const tagged = { ...published.deployment, annotations: { 'workers/tag': args[5] } };
      responses.push(
        success(published.preview),
        success(tagged),
        accessRedirect(stablePreview),
        new Response(null, { status: 200 }),
        success(published.preview),
        success(tagged),
        new Response(null, { status: 204 }),
      );
    });
  await assert.rejects(
    deployPreview('17', await assetDirectory(t), publish),
    /did not write a valid structured result.*did not require Access sign-in at published-pr-17.*Withdrew pr-17/,
  );
  assert.deepEqual(
    calls.slice(-7).map(({ method, pathname }) => [method, pathname]),
    [
      ['GET', `${nativePath}/pr-17`],
      ['GET', `${nativePath}/native-preview-id/deployments/latest`],
      ['HEAD', '/'],
      ['HEAD', '/'],
      ['GET', `${nativePath}/pr-17`],
      ['GET', `${nativePath}/native-preview-id/deployments/latest`],
      ['DELETE', `${nativePath}/native-preview-id`],
    ],
  );
});

test('a Wrangler process failure with a valid result still checks the newly deployed URLs', async (t) => {
  const existing = publication('existing');
  const published = publication('published');
  const calls = mockCloudflare(t, [
    ...newNativeDomain(),
    success(existing.preview),
    success(existing.deployment),
    ...accessRedirects(existing),
    ...accessRedirects(published),
  ]);
  const publish = (directory, number) =>
    publishPreview(directory, number, (_, _args, options) => {
      writeWranglerRecords(options.env.WRANGLER_OUTPUT_FILE_PATH, wranglerRecords(published));
      throw new Error('Wrangler exited after writing the file');
    });
  await assert.rejects(
    deployPreview('17', await assetDirectory(t), publish),
    /exited unsuccessfully/,
  );
  assert.deepEqual(
    calls.slice(-2).map(({ method }) => method),
    ['HEAD', 'HEAD'],
  );
  assert.ok(calls.every(({ method }) => method !== 'DELETE'));
});

test('a missing Wrangler result checks a concurrently published URL and leaves its identity alone', async (t) => {
  const existing = publication('existing');
  const newer = publication('newer');
  const calls = mockCloudflare(t, [
    ...newNativeDomain(),
    success(existing.preview),
    success(existing.deployment),
    ...accessRedirects(existing),
    ...Array.from({ length: 3 }, () => [success(newer.preview), success(newer.deployment)]).flat(),
    accessRedirect(stablePreview),
    new Response(null, { status: 200 }),
  ]);
  const publish = (directory, number) =>
    publishPreview(directory, number, () => {
      throw new Error('Wrangler exited before writing the file');
    });
  await assert.rejects(
    deployPreview('17', await assetDirectory(t), publish),
    /Inspect pr-17 before retrying.*did not require Access sign-in at newer-pr-17/,
  );
  assert.ok(calls.every(({ method }) => method !== 'DELETE'));
});

test('an exposed immutable URL withdraws only the newly updated PR preview', async (t) => {
  const existing = publication('existing');
  const published = publication('published');
  const calls = mockCloudflare(t, [
    ...newNativeDomain(),
    success(existing.preview),
    success(existing.deployment),
    ...accessRedirects(existing),
    accessRedirect(stablePreview),
    new Response(null, { status: 200 }),
    success(published.preview),
    success(published.deployment),
    new Response(null, { status: 204 }),
  ]);
  await assert.rejects(
    deployPreview('17', await assetDirectory(t), () => published),
    /did not require Access sign-in at published-pr-17.*Withdrew pr-17 and its deployments/,
  );
  assert.deepEqual(
    calls.slice(-3).map((call) => [call.method, call.pathname]),
    [
      ['GET', `${nativePath}/pr-17`],
      ['GET', `${nativePath}/native-preview-id/deployments/latest`],
      ['DELETE', `${nativePath}/native-preview-id`],
    ],
  );
  assert.equal(calls.filter((call) => call.method === 'DELETE').length, 1);
});

test('an exposed stable URL withdraws the published preview with an empty immutable URL list', async (t) => {
  const existing = publication('existing');
  const published = publication('published');
  published.deployment.urls = [];
  const calls = mockCloudflare(t, [
    ...newNativeDomain(),
    success(existing.preview),
    success(existing.deployment),
    ...accessRedirects(existing),
    new Response(null, { status: 200 }),
    success(published.preview),
    success(published.deployment),
    new Response(null, { status: 204 }),
  ]);
  await assert.rejects(
    deployPreview('17', await assetDirectory(t), () => published),
    /did not require Access sign-in at pr-17\.previews.*Withdrew pr-17 and its deployments/,
  );
  assert.equal(calls.at(-4).method, 'HEAD');
  assert.equal(calls.at(-4).hostname, new URL(stablePreview).hostname);
  assert.deepEqual(
    calls.slice(-3).map(({ method, pathname }) => [method, pathname]),
    [
      ['GET', `${nativePath}/pr-17`],
      ['GET', `${nativePath}/native-preview-id/deployments/latest`],
      ['DELETE', `${nativePath}/native-preview-id`],
    ],
  );
  assert.equal(calls.filter(({ method }) => method === 'DELETE').length, 1);
});

test('protected known URLs cannot complete a publication with missing immutable URL metadata', async (t) => {
  const existing = publication('existing');
  const published = publication('published');
  delete published.deployment.urls;
  const calls = mockCloudflare(t, [
    ...newNativeDomain(),
    success(existing.preview),
    success(existing.deployment),
    ...accessRedirects(existing),
    accessRedirect(stablePreview),
  ]);
  let postUploadCallIndex;
  const publish = () => {
    postUploadCallIndex = calls.length;
    return published;
  };
  await assert.rejects(
    deployPreview('17', await assetDirectory(t), publish),
    /Preview URLs are not ready/,
  );
  assert.deepEqual(
    calls.slice(postUploadCallIndex).map(({ method, hostname }) => [method, hostname]),
    [['HEAD', new URL(stablePreview).hostname]],
  );
});

test('an exposed immutable URL triggers withdrawal when stable URL metadata is missing and its host is unavailable', async (t) => {
  const existing = publication('existing');
  const published = publication('published');
  delete published.preview.urls;
  const calls = mockCloudflare(t, [
    ...newNativeDomain(),
    success(existing.preview),
    success(existing.deployment),
    ...accessRedirects(existing),
    new Response(null, { status: 503 }),
    new Response(null, { status: 200 }),
    success(published.preview),
    success(published.deployment),
    new Response(null, { status: 204 }),
  ]);
  await assert.rejects(
    deployPreview('17', await assetDirectory(t), () => published),
    /did not require Access sign-in at published-pr-17.*Withdrew pr-17 and its deployments/,
  );
  assert.deepEqual(
    calls.slice(-5, -3).map(({ method, hostname }) => [method, hostname]),
    [
      ['HEAD', new URL(stablePreview).hostname],
      ['HEAD', new URL(published.deployment.urls[0]).hostname],
    ],
  );
  assert.deepEqual(
    calls.filter(({ method }) => method === 'DELETE').map(({ pathname }) => pathname),
    [`${nativePath}/native-preview-id`],
  );
});

test('exposure rollback preserves a native preview that received a newer deployment', async (t) => {
  const existing = publication('existing');
  const published = publication('published');
  const newer = publication('newer');
  const calls = mockCloudflare(t, [
    ...newNativeDomain(),
    success(existing.preview),
    success(existing.deployment),
    ...accessRedirects(existing),
    new Response(null, { status: 200 }),
    accessRedirect(published.deployment.urls[0]),
    success(newer.preview),
    success(newer.deployment),
  ]);
  await assert.rejects(
    deployPreview('17', await assetDirectory(t), () => published),
    /Could not withdraw pr-17: The named preview or latest deployment changed/,
  );
  assert.ok(calls.every((c) => c.method !== 'DELETE'));
});

test('short deployment-id subdomains under the preview domain pass while external or multi-label URLs are rejected', async (t) => {
  const existing = {
    preview: { id: 'native-preview-id', name: 'pr-17', urls: [stablePreview] },
    deployment: {
      id: 'bc875db9-1234-4567-89ab-cdef01234567',
      urls: ['https://bc875db9.previews.rothzeid.com'],
    },
  };
  const published = {
    preview: { id: 'native-preview-id', name: 'pr-17', urls: [stablePreview] },
    deployment: {
      id: '9a0b1c2d-1234-4567-89ab-cdef01234567',
      urls: ['https://9a0b1c2d.previews.rothzeid.com'],
    },
  };
  mockCloudflare(t, [
    ...newNativeDomain(),
    success(existing.preview),
    success(existing.deployment),
    ...accessRedirects(existing),
    ...accessRedirects(published),
    ...legacyAbsent(),
  ]);
  await deployPreview('17', await assetDirectory(t), () => published);

  for (const badUrl of [
    'https://bc875db9.example.workers.dev',
    'https://nested.bc875db9.previews.rothzeid.com',
    'https://pr-17.previews.rothzeid.com',
  ]) {
    mockCloudflare(t, [
      ...newNativeDomain(),
      success(existing.preview),
      success({ ...existing.deployment, urls: [badUrl] }),
    ]);
    await assert.rejects(
      deployPreview('17', await assetDirectory(t), () => assert.fail('published')),
      new RegExp(`An unexpected preview URL is enabled.*${badUrl.replaceAll('.', '\\.')}`),
    );
  }
});
