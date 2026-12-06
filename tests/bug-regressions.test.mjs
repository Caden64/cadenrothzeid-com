// One property-based test per bug this repository has fixed. Each test names the commit or PR
// that fixed the bug and checks the invariant it restored over generated inputs, so a regression
// is caught even when it doesn't reproduce the exact example that first exposed the bug.
// Browser-only fixes live in tests/e2e/bug-regressions.spec.mjs.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import fc from 'fast-check';
import playwrightConfig, { checkoutPort } from '../playwright.config.mjs';
import {
  configure,
  findAccessApp,
  previewAccessName,
  previewDomain,
} from '../scripts/configure-cloudflare.mjs';
import { requestJson } from '../scripts/deployment-api.mjs';
import { htmlElements, validatePath } from '../scripts/deployment-assets.mjs';
import { deleteLegacyPreview, publishPreview, verifyPreviewUrls } from '../scripts/pr-worker.mjs';
import wrangler from '../wrangler.json' with { type: 'json' };

const root = fileURLToPath(new URL('..', import.meta.url));
const cloudflareEnv = ['CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_API_TOKEN', 'ACCESS_ALLOWED_EMAILS'];

// Replace process.env and fetch for one test. Unexpected network access fails loudly.
function sandbox(t, env = {}) {
  const originalEnv = process.env;
  const originalFetch = globalThis.fetch;
  process.env = { ...originalEnv, PROTECT_PRODUCTION: '', ...env };
  for (const name of cloudflareEnv) if (!(name in env)) delete process.env[name];
  globalThis.fetch = async (url) => {
    throw new Error(`Unexpected network request to ${url}`);
  };
  t.after(() => {
    process.env = originalEnv;
    globalThis.fetch = originalFetch;
  });
}

const cloudflareSettings = {
  CLOUDFLARE_ACCOUNT_ID: 'test-account',
  CLOUDFLARE_API_TOKEN: 'test-token',
  ACCESS_ALLOWED_EMAILS: 'viewer@example.com',
  PROTECT_PRODUCTION: 'true',
};
const ok = (result, extra = {}) => Response.json({ success: true, errors: [], result, ...extra });
const failed = (status, code) =>
  Response.json({ success: false, errors: [{ code, message: `error ${code}` }] }, { status });

const prNumber = fc.integer({ min: 1, max: 999_999 }).map(String);
const sha = fc.stringMatching(/^[0-9a-f]{40}$/);
const cloudflareId = fc.stringMatching(/^[a-z0-9][a-z0-9-]{0,31}$/);
const dnsLabel = fc
  .stringMatching(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/)
  .filter((label) => !/^pr-\d+$/.test(label));
const parses = (text) => {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
};

// --- a4c5e27, f6a73ba (#9): Cloudflare and Forgejo responses -------------------------------

const nullBodyStatuses = new Set([204, 205, 304]);
const httpMethod = fc.constantFrom('GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE');
const responseBody = fc.oneof(
  fc.json(),
  fc.json().map((json) => json.slice(0, Math.max(1, json.length - 1))),
  fc.string({ minLength: 1 }),
  fc.constantFrom('null', '<!doctype html><title>502 Bad Gateway</title>', 'upstream reset'),
);

test('requestJson rejects any non-JSON or failed body with its HTTP status, never a SyntaxError (#9)', async () => {
  // #9: an HTML 502 threw a bare SyntaxError without the status, and a JSON `null` body
  // crashed on `data.success` with a TypeError.
  await fc.assert(
    fc.asyncProperty(
      httpMethod,
      fc.integer({ min: 200, max: 599 }).filter((status) => !nullBodyStatuses.has(status)),
      responseBody,
      fc.boolean(),
      async (method, status, body, requireSuccess) => {
        let result;
        let error;
        try {
          result = await requestJson(
            'https://api.example.test/resource',
            { method },
            {
              service: 'Test',
              path: '/resource',
              requireSuccess,
              wait: async () => {},
              fetcher: async () => new Response(body, { status }),
            },
          );
        } catch (caught) {
          error = caught;
        }
        const data = parses(body) ? JSON.parse(body) : undefined;
        const accepted =
          status < 300 && parses(body) && (!requireSuccess || data?.success === true);
        if (accepted) {
          assert.equal(error, undefined);
          assert.deepEqual(result, data);
          return;
        }
        assert.ok(error, 'expected a rejection');
        assert.equal(error.constructor, Error, `${error.name}: ${error.message}`);
        assert.equal(error.status, status);
        assert.ok(Array.isArray(error.codes));
        assert.ok(error.message.includes(`(${status})`), error.message);
      },
    ),
  );
});

test('requestJson treats any empty successful DELETE or 204 response as done (a4c5e27)', async () => {
  // a4c5e27: Access cleanup called response.json() on a 204 DELETE and threw.
  const emptySuccess = fc.oneof(
    fc.tuple(fc.constant('DELETE'), fc.integer({ min: 200, max: 299 })),
    fc.tuple(httpMethod, fc.constant(204)),
  );
  await fc.assert(
    fc.asyncProperty(emptySuccess, async ([method, status]) => {
      const result = await requestJson(
        'https://api.example.test/resource',
        { method },
        {
          service: 'Test',
          path: '/resource',
          requireSuccess: true,
          fetcher: async () => new Response(nullBodyStatuses.has(status) ? null : '', { status }),
        },
      );
      assert.equal(result, undefined);
    }),
  );
});

// --- 058f24d (#11), f6a73ba (#9): Wrangler's structured preview output ---------------------

function previewRecord(name) {
  return fc.record({
    type: fc.constant('preview'),
    version: fc.constant(1),
    worker_name: fc.constant(wrangler.env.production.name),
    preview_name: fc.constant(name),
    preview_id: cloudflareId.filter((id) => id !== name),
    deployment_id: cloudflareId,
    preview_urls: fc.array(fc.webUrl(), { maxLength: 3 }),
    deployment_urls: fc.array(fc.webUrl(), { maxLength: 3 }),
  });
}
const otherRecord = fc.oneof(
  fc.record({
    type: fc.constantFrom('wrangler-session', 'version-upload', 'deploy', 'log'),
    version: fc.nat(3),
  }),
  fc.dictionary(
    fc.string().filter((key) => key !== 'type'),
    fc.jsonValue(),
    { maxKeys: 4 },
  ),
);
const wranglerOutput = prNumber.chain((number) =>
  fc.record({
    number: fc.constant(number),
    record: previewRecord(`pr-${number}`),
    noise: fc.array(otherRecord, { maxLength: 4 }),
    at: fc.nat(),
    eol: fc.constantFrom('\n', '\r\n'),
    trailing: fc.boolean(),
  }),
);
function jsonl(records, eol, trailing) {
  return records.map((record) => JSON.stringify(record)).join(eol) + (trailing ? eol : '');
}
function withRecord(noise, record, at) {
  const records = [...noise];
  records.splice(at % (noise.length + 1), 0, ...[record].flat());
  return records;
}
async function publishWithOutput(directory, number, output) {
  return publishPreview(directory, number, (_executable, _args, options) => {
    writeFileSync(options.env.WRANGLER_OUTPUT_FILE_PATH, output);
    // #11: Wrangler prints asset progress and a different JSON shape on stdout.
    return '🌀 Building list of assets...\n{"preview":{"urls":[]}}';
  });
}

test('publishPreview finds the one preview record among any other JSONL records (#11)', async (t) => {
  // #11: the result was parsed from stdout, which also carries asset progress.
  sandbox(t);
  const directory = await mkdtemp(join(tmpdir(), 'portfolio-property-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await fc.assert(
    fc.asyncProperty(wranglerOutput, async ({ number, record, noise, at, eol, trailing }) => {
      const output = jsonl(withRecord(noise, record, at), eol, trailing);
      const publication = await publishWithOutput(directory, number, output);
      assert.deepEqual(publication, {
        preview: { id: record.preview_id, name: `pr-${number}`, urls: record.preview_urls },
        deployment: { id: record.deployment_id, urls: record.deployment_urls },
      });
      assert.deepEqual(await readdir(directory), []);
    }),
    { numRuns: 50 },
  );
});

test('publishPreview rejects every malformed or ambiguous preview record (#11, #9)', async (t) => {
  // #9: a record whose preview_id was the preview *name* was accepted, so withdrawal could
  // delete by name instead of by the published ID.
  sandbox(t);
  const directory = await mkdtemp(join(tmpdir(), 'portfolio-property-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const corruption = fc.constantFrom(
    (record, name) => ({ ...record, preview_id: name }),
    (record) => ({ ...record, version: 2 }),
    (record) => ({ ...record, worker_name: 'another-worker' }),
    (record, name) => ({ ...record, preview_name: `${name}0` }),
    (record) => ({ ...record, preview_id: 'not an id!' }),
    (record) => ({ ...record, deployment_id: '' }),
    (record) => ({ ...record, preview_urls: [42] }),
    (record) => ({ ...record, deployment_urls: 'https://example.com' }),
    (record) => [record, record],
    () => [],
  );
  await fc.assert(
    fc.asyncProperty(
      wranglerOutput,
      corruption,
      async ({ number, record, noise, at, eol, trailing }, corrupt) => {
        const output = jsonl(withRecord(noise, corrupt(record, `pr-${number}`), at), eol, trailing);
        await assert.rejects(publishWithOutput(directory, number, output));
        assert.deepEqual(await readdir(directory), [], 'temporary output is removed');
      },
    ),
    { numRuns: 50 },
  );
});

// --- f6a73ba (#9), 857dfbf (#13): which preview URLs may be live ---------------------------

const slash = fc.constantFrom('', '/');

test('verifyPreviewUrls accepts the PR URL and any single-label deployment host (#13)', async () => {
  // #13: short deployment IDs such as https://bc875db9.previews.rothzeid.com were rejected.
  await fc.assert(
    fc.asyncProperty(
      prNumber,
      fc.array(slash, { minLength: 1, maxLength: 2 }),
      fc.array(fc.tuple(dnsLabel, slash), { minLength: 1, maxLength: 4 }),
      async (number, stableSlashes, deployments) => {
        const expected = `https://pr-${number}.${previewDomain}`;
        const deploymentUrls = deployments.map(
          ([label, end]) => `https://${label}.${previewDomain}${end}`,
        );
        let probed;
        await verifyPreviewUrls(
          number,
          {
            preview: { urls: stableSlashes.map((end) => expected + end) },
            deployment: { urls: deploymentUrls },
          },
          async (urls) => {
            probed = urls;
          },
        );
        assert.deepEqual(probed, [expected, ...new Set(deploymentUrls)]);
      },
    ),
  );
});

test('verifyPreviewUrls rejects any foreign, nested, insecure, or other-PR URL (#9)', async () => {
  // #9: any https URL under the preview domain passed, including another PR's stable URL.
  const otherPr = (number) =>
    fc.integer({ min: 1, max: 999_999 }).filter((other) => String(other) !== number);
  const badDeployment = (number) =>
    fc.oneof(
      fc
        .domain()
        .filter((domain) => !domain.endsWith(previewDomain))
        .map((domain) => `https://${domain}`),
      fc.tuple(dnsLabel, dnsLabel).map(([a, b]) => `https://${a}.${b}.${previewDomain}`),
      dnsLabel.map((label) => `http://${label}.${previewDomain}`),
      dnsLabel.map((label) => `https://${label}.${previewDomain}.attacker.test`),
      dnsLabel.map((label) => `https://${label}.${previewDomain}/path`),
      fc.integer({ min: 1, max: 999_999 }).map((pr) => `https://pr-${pr}.${previewDomain}`),
      fc.constant(String(number)),
    );
  const badStable = (number) =>
    fc.oneof(
      otherPr(number).map((other) => `https://pr-${other}.${previewDomain}`),
      fc.constant(`http://pr-${number}.${previewDomain}`),
      fc.constant(`https://pr-${number}.${previewDomain}/path`),
      fc.constant(`https://pr-${number}.${previewDomain}.attacker.test`),
    );
  const scenario = prNumber.chain((number) =>
    fc.record({
      number: fc.constant(number),
      where: fc.constantFrom('preview', 'deployment'),
      badPreview: badStable(number),
      badDeployment: badDeployment(number),
      good: fc.array(dnsLabel, { maxLength: 3 }),
      at: fc.nat(),
    }),
  );
  await fc.assert(
    fc.asyncProperty(scenario, async ({ number, where, badPreview, badDeployment, good, at }) => {
      const expected = `https://pr-${number}.${previewDomain}`;
      const stable = [expected];
      const deployments = good.map((label) => `https://${label}.${previewDomain}`);
      const bad = where === 'preview' ? badPreview : badDeployment;
      const list = where === 'preview' ? stable : deployments;
      list.splice(at % (list.length + 1), 0, bad);
      let probed = false;
      await assert.rejects(
        verifyPreviewUrls(
          number,
          { preview: { urls: stable }, deployment: { urls: deployments } },
          async () => {
            probed = true;
          },
        ),
        (error) => {
          assert.match(error.message, /An unexpected preview URL is enabled/);
          assert.ok(error.message.includes(bad), `the message names ${bad}`);
          return true;
        },
      );
      assert.equal(probed, false, 'nothing is probed once an unexpected URL is seen');
    }),
  );
});

// --- d10ee94 (#10): the hidden-file exception for security.txt -----------------------------

const reservedName = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
const controlName =
  /^(?:_worker\.js|_routes\.json|_redirects|_headers|wrangler\.(?:toml|jsonc?)|node_modules)$/i;
const plainSegment = fc
  .stringMatching(/^[a-z0-9][a-z0-9_-]{0,11}(?:\.[a-z0-9]{1,4})?$/)
  .filter((segment) => !reservedName.test(segment) && !controlName.test(segment));

test('validatePath allows exactly the root .well-known/security.txt among hidden paths (#10)', () => {
  // #10: security.txt was rejected as a hidden control file. The exception must stay limited to
  // that one root path; every other hidden segment is still refused.
  assert.doesNotThrow(() => validatePath('.well-known'));
  assert.doesNotThrow(() => validatePath('.well-known/security.txt'));
  const hiddenSegment = fc.oneof(
    plainSegment.map((segment) => `.${segment}`),
    fc.constantFrom('.well-known', '.git', '.env', '.', '..'),
  );
  const hiddenPath = fc.oneof(
    fc
      .tuple(
        fc.array(plainSegment, { maxLength: 4 }),
        hiddenSegment,
        fc.nat(),
        fc.array(plainSegment, { maxLength: 2 }),
      )
      .map(([segments, hidden, at, tail]) => {
        const parts = [...segments];
        parts.splice(at % (parts.length + 1), 0, hidden);
        return [...parts, ...tail].join('/');
      }),
    fc
      .array(plainSegment, { minLength: 1, maxLength: 3 })
      .map((dirs) => `${dirs.join('/')}/.well-known/security.txt`),
    plainSegment.filter((name) => name !== 'security.txt').map((name) => `.well-known/${name}`),
    plainSegment.map((name) => `.well-known/security.txt/${name}`),
  );
  fc.assert(
    fc.property(hiddenPath, (path) => {
      fc.pre(path !== '.well-known' && path !== '.well-known/security.txt');
      assert.throws(() => validatePath(path), /Unexpected control file/);
    }),
  );
  fc.assert(
    fc.property(fc.array(plainSegment, { minLength: 1, maxLength: 6 }), (segments) => {
      assert.doesNotThrow(() => validatePath(segments.join('/')));
    }),
  );
});

// --- a2cde34 (#8), f6a73ba (#9), fc82397 (#20): Cloudflare Access applications ------------

const productionHost = wrangler.env.production.routes[0].pattern;
const productionName = 'Caden portfolio (production)';
const wildcardHost = `*.${previewDomain}`;

function accessApp(host, name, id) {
  return {
    id,
    type: 'self_hosted',
    name,
    domain: host,
    destinations: [{ type: 'public', uri: host }],
  };
}
const unrelatedApp = fc
  .record({
    id: cloudflareId,
    name: fc.string().filter((name) => name !== productionName && name !== previewAccessName),
    domain: fc
      .domain()
      .filter(
        (domain) =>
          domain !== productionHost &&
          domain !== previewDomain &&
          !domain.endsWith(`.${previewDomain}`),
      ),
  })
  .map(({ id, name, domain }) => accessApp(domain, name, id));
const underPreviews = fc
  .tuple(
    fc.array(dnsLabel, { minLength: 1, maxLength: 3 }),
    fc.constantFrom('', '/', '/admin', '/a/b'),
  )
  .map(([labels, path]) => `${labels.join('.')}.${previewDomain}${path}`);

test('findAccessApp never returns an Access app without an ID (#9)', async () => {
  // #9: a matching app with no `id` led to DELETE /access/apps/undefined.
  const target = fc.constantFrom(
    [productionHost, productionName],
    [wildcardHost, previewAccessName],
  );
  await fc.assert(
    fc.asyncProperty(
      target,
      fc.constantFrom(undefined, null, '', 0, false),
      cloudflareId,
      fc.array(unrelatedApp, { maxLength: 4 }),
      fc.nat(),
      async ([host, name], missing, id, others, at) => {
        const withApp = (app) => {
          const apps = [...others];
          apps.splice(at % (apps.length + 1), 0, app);
          return apps;
        };
        await assert.rejects(
          findAccessApp(host, name, withApp(accessApp(host, name, missing))),
          /Conflicting Access application/,
        );
        const found = await findAccessApp(host, name, withApp(accessApp(host, name, id)));
        assert.equal(found.id, id);
      },
    ),
  );
});

test('findAccessApp refuses any narrower app under the preview wildcard (a2cde34)', async () => {
  // a2cde34: overlap was checked by exact host, so pr-17.previews.rothzeid.com/admin in another
  // app could take precedence over the wildcard Access policy.
  await fc.assert(
    fc.asyncProperty(
      underPreviews,
      fc.constantFrom('domain', 'self_hosted_domains', 'destination'),
      fc.string(),
      fc.boolean(),
      fc.array(unrelatedApp, { maxLength: 3 }),
      async (uri, field, name, withWildcard, others) => {
        const offender = accessApp('unrelated.example.com', name, 'offender-id');
        if (field === 'domain') offender.domain = uri;
        if (field === 'self_hosted_domains') offender.self_hosted_domains = [uri];
        if (field === 'destination') offender.destinations.push({ type: 'public', uri });
        const apps = [...others, offender];
        if (withWildcard) apps.unshift(accessApp(wildcardHost, previewAccessName, 'wildcard-id'));
        await assert.rejects(findAccessApp(wildcardHost, previewAccessName, apps), /Conflicting/);
      },
    ),
  );
});

test('configure(production) mutates nothing when either Access app conflicts (#20)', async (t) => {
  // #20: the preview wildcard app was updated before the production app was validated, so a
  // conflict on the second left the first half-applied.
  sandbox(t, cloudflareSettings);
  const conflict = fc.oneof(
    fc.record({ target: fc.constant('preview'), uri: underPreviews, name: fc.string() }),
    fc.record({
      target: fc.constant('production'),
      uri: fc.constantFrom(productionHost, `${productionHost}/admin`, `${productionHost}/e`),
      name: fc.string().filter((name) => name !== productionName),
    }),
    fc.record({
      target: fc.constantFrom('preview', 'production'),
      kind: fc.constantFrom('duplicate', 'no-id', 'ssh', 'override', 'extra-destination'),
    }),
  );
  await fc.assert(
    fc.asyncProperty(
      fc.boolean(),
      fc.boolean(),
      conflict,
      fc.array(unrelatedApp, { maxLength: 3 }),
      async (havePreview, haveProduction, bad, others) => {
        const host = bad.target === 'preview' ? wildcardHost : productionHost;
        const name = bad.target === 'preview' ? previewAccessName : productionName;
        let offender;
        if (bad.uri) {
          offender = accessApp('unrelated.example.com', bad.name, 'offender-id');
          offender.destinations.push({ type: 'public', uri: bad.uri });
        } else {
          offender = accessApp(host, name, 'offender-id');
          if (bad.kind === 'no-id') delete offender.id;
          if (bad.kind === 'ssh') offender.type = 'ssh';
          if (bad.kind === 'override') offender.destinations[0].overrides = [{ path: '/admin' }];
          if (bad.kind === 'extra-destination')
            offender.destinations.push({ type: 'public', uri: `${host}/admin` });
        }
        const apps = [...others, offender];
        if (havePreview || (bad.kind === 'duplicate' && bad.target === 'preview'))
          apps.unshift(accessApp(wildcardHost, previewAccessName, 'preview-id'));
        if (haveProduction || (bad.kind === 'duplicate' && bad.target === 'production'))
          apps.unshift(accessApp(productionHost, productionName, 'production-id'));
        const calls = [];
        globalThis.fetch = async (url, options) => {
          calls.push(options.method ?? 'GET');
          if (options.method === 'GET' && new URL(url).pathname.endsWith('/access/apps'))
            return ok(apps, { result_info: { total_pages: 1 } });
          return ok({});
        };
        await assert.rejects(configure('production'), /Conflicting Access application/);
        assert.deepEqual(calls, ['GET'], 'only the app listing ran');
      },
    ),
    { numRuns: 60 },
  );
});

// --- f6a73ba (#9): legacy PR Worker cleanup ------------------------------------------------

test('legacy cleanup deletes only a verified Worker, then its domain, then its Access app (#9)', async (t) => {
  // #9: cleanup deleted the domain before the Worker, deleted the Worker without the domain as
  // proof of ownership, ignored Worker Routes using it, and accepted domain records whose
  // zone_id disagreed.
  sandbox(t, cloudflareSettings);
  const scenario = fc.record({
    number: prNumber,
    domain: fc.option(fc.record({ id: cloudflareId, zone_id: cloudflareId }), { nil: undefined }),
    serviceView: fc.constantFrom('same', 'same', 'other-id', 'other-zone', 'missing'),
    routeUsesWorker: fc.boolean(),
    otherRoutes: fc.nat(3),
    workerExists: fc.boolean(),
    workerDeleteFails: fc.boolean(),
    afterDelete: fc.constantFrom('detached', 'still-attached', 'changed'),
    app: fc.boolean(),
  });
  await fc.assert(
    fc.asyncProperty(scenario, async (s) => {
      const worker = `caden-portfolio-pr-${s.number}`;
      const host = `pr-${s.number}-preview.rothzeid.com`;
      const record = (fields) => ({
        ...fields,
        hostname: host,
        service: worker,
        environment: 'production',
      });
      let workerDeleted = false;
      let domainDeleted = false;
      const calls = [];
      const atHost = () => {
        if (!s.domain || domainDeleted) return [];
        if (!workerDeleted) return [record(s.domain)];
        if (s.afterDelete === 'detached') return [];
        if (s.afterDelete === 'changed') return [record({ ...s.domain, id: `${s.domain.id}x` })];
        return [record(s.domain)];
      };
      const onService = () => {
        if (workerDeleted || !s.domain) return atHost();
        if (s.serviceView === 'missing') return [];
        if (s.serviceView === 'other-id') return [record({ ...s.domain, id: `${s.domain.id}x` })];
        if (s.serviceView === 'other-zone')
          return [record({ ...s.domain, zone_id: `${s.domain.zone_id}x` })];
        return [record(s.domain)];
      };
      globalThis.fetch = async (url, options) => {
        const { pathname, searchParams } = new URL(url);
        const method = options.method;
        calls.push(`${method} ${pathname}`);
        if (pathname.endsWith('/workers/domains') && searchParams.has('hostname'))
          return ok(atHost(), { result_info: { total_pages: 1 } });
        if (pathname.endsWith('/workers/domains') && searchParams.has('service'))
          return ok(onService(), { result_info: { total_pages: 1 } });
        if (pathname.endsWith('/workers/routes')) {
          const routes = Array.from({ length: s.otherRoutes }, (_, i) => ({
            id: `r${i}`,
            script: 'other',
          }));
          if (s.routeUsesWorker) routes.push({ id: 'mine', script: worker });
          return ok(routes, { result_info: { total_pages: 1, total_count: routes.length } });
        }
        if (pathname.endsWith(`/workers/services/${worker}`)) {
          if (!s.workerExists || workerDeleted) return failed(404, 10007);
          if (method === 'GET') return ok({});
          if (s.workerDeleteFails) return failed(409, 10013);
          workerDeleted = true;
          return ok(null);
        }
        if (method === 'DELETE' && pathname.includes('/workers/domains/')) {
          domainDeleted = true;
          return ok(null);
        }
        if (method === 'DELETE' && pathname.includes('/access/apps/')) return ok(null);
        throw new Error(`Unexpected request ${method} ${url}`);
      };
      const apps = s.app ? [accessApp(host, `Caden portfolio (PR ${s.number})`, 'legacy-app')] : [];
      let error;
      try {
        await deleteLegacyPreview(s.number, apps);
      } catch (caught) {
        error = caught;
      }
      const deletes = calls.filter((call) => call.startsWith('DELETE'));
      const workerDelete = deletes.findIndex((call) => call.includes('/workers/services/'));
      const appDelete = deletes.findIndex((call) => call.includes('/access/apps/'));
      const verified = s.domain && s.serviceView === 'same';

      if (s.domain && !verified) assert.deepEqual(deletes, [], 'disagreeing domain records');
      if (verified && s.routeUsesWorker) assert.deepEqual(deletes, [], 'a Route uses the Worker');
      if (!s.domain && s.workerExists) assert.deepEqual(deletes, [], 'unverified legacy Worker');
      if (workerDelete >= 0)
        assert.ok(verified && !s.routeUsesWorker, 'Worker deleted without proof');
      if (appDelete >= 0) {
        assert.equal(appDelete, deletes.length - 1, 'the Access app is removed last');
        assert.ok(!s.workerExists || workerDeleted, 'the Worker is gone first');
        assert.deepEqual(atHost(), [], 'the domain is gone first');
      }
      const clean =
        (!s.domain && !s.workerExists) ||
        (verified &&
          !s.routeUsesWorker &&
          !(s.workerExists && s.workerDeleteFails) &&
          (s.afterDelete !== 'changed' || !s.workerExists));
      if (clean) {
        assert.equal(error, undefined, error?.message);
        assert.equal(appDelete >= 0, s.app);
      } else {
        assert.ok(error, 'unsafe cleanup must fail');
        assert.equal(appDelete, -1);
      }
    }),
    { numRuns: 150 },
  );
});

// --- Code embedded in shell and workflow YAML ----------------------------------------------
// The Forgejo client in pr-preview.sh and the stale-event guard in the workflow are inline
// Node modules. Run the real extracted source with a stubbed fetch, process and console.

const previewScript = readFileSync(join(root, 'scripts/pr-preview.sh'), 'utf8');
const workflow = readFileSync(join(root, '.forgejo/workflows/cloudflare.yml'), 'utf8');

function dedent(text) {
  const lines = text.split('\n');
  const indent = Math.min(
    ...lines.filter((line) => line.trim()).map((line) => line.match(/^ */)[0].length),
  );
  return lines.map((line) => line.slice(indent)).join('\n');
}
const forgejoClient = previewScript
  .match(/<<'JS'\n([\s\S]*?)\nJS\n/)?.[1]
  .replace(
    '"./scripts/deployment-api.mjs"',
    JSON.stringify(pathToFileURL(join(root, 'scripts/deployment-api.mjs')).href),
  );
const staleGuard = dedent(
  workflow.match(/- name: Check the live PR revision[\s\S]*?<<'JS'\n([\s\S]*?)\n\s*JS\n/)?.[1] ??
    '',
);

let embeddedRuns = 0;
async function runEmbedded(source, { argv = [], env, fetch }) {
  const logs = [];
  const originalFetch = globalThis.fetch;
  globalThis.__bugRegressionHarness = {
    process: { argv: [process.execPath, '-', ...argv], env },
    console: { log: (...parts) => logs.push(parts.join(' ')) },
  };
  globalThis.fetch = fetch;
  try {
    // Import declarations are hoisted, so this binding shadows the globals for the whole module.
    const code = `const { process, console } = globalThis.__bugRegressionHarness;\n${source}\n// ${++embeddedRuns}`;
    await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
  } finally {
    globalThis.fetch = originalFetch;
    delete globalThis.__bugRegressionHarness;
  }
  return logs;
}

const marker = '<!-- forgejo-portfolio-pr-preview -->';
const forgejoEnv = (number, owner, user) => ({
  FORGEJO_SERVER_URL: 'https://forge.test/',
  FORGEJO_REPOSITORY: `${owner}/portfolio`,
  PREVIEW_API_TOKEN: 'token',
  PREVIEW_API_USER: user,
  PR_NUMBER: number,
});
const ownerName = fc
  .stringMatching(/^[A-Za-z][A-Za-z0-9-]{0,15}$/)
  .filter((name) => name.toLowerCase() !== 'mallory');
const recase = (name) =>
  fc
    .array(fc.boolean(), { minLength: name.length, maxLength: name.length })
    .map((upper) =>
      [...name].map((char, i) => (upper[i] ? char.toUpperCase() : char.toLowerCase())).join(''),
    );

test('the Forgejo client reports fork PRs and never reserves a fork branch name (aa3f930)', async () => {
  // aa3f930: fork PRs had no way to publish or comment. The client must classify them so the
  // script switches to the repository-owner token.
  assert.ok(forgejoClient, 'the embedded Forgejo client was found in pr-preview.sh');
  await fc.assert(
    fc.asyncProperty(
      prNumber,
      fc.constantFrom('open', 'closed'),
      sha,
      fc.nat(3),
      fc.nat(3),
      fc.constantFrom('head', 'base', 'neither'),
      async (number, state, head, headRepo, baseRepo, named) => {
        const branch = `previews/pr-${number}`;
        const pr = {
          state,
          head: { sha: head, ref: named === 'head' ? branch : 'feature', repo: { id: headRepo } },
          base: { ref: named === 'base' ? branch : 'main', repo: { id: baseRepo } },
        };
        const [line] = await runEmbedded(forgejoClient, {
          argv: ['state'],
          env: forgejoEnv(number, 'owner', 'x-access-token'),
          fetch: async () => Response.json(pr),
        });
        const [liveState, liveHead, availability, source] = line.split(' ');
        const fork = headRepo !== baseRepo;
        assert.deepEqual([liveState, liveHead], [state, head]);
        assert.equal(source, fork ? 'fork' : 'local');
        assert.equal(
          availability,
          named === 'base' || (named === 'head' && !fork) ? 'reserved' : 'available',
        );
      },
    ),
    { numRuns: 60 },
  );
});

test('the Forgejo client edits its one trusted preview comment instead of duplicating it (aa3f930, #9)', async () => {
  // aa3f930: on fork PRs the comment is written as the repository owner, whose login can differ
  // in case, so the existing comment was not found and a duplicate was posted. #9 capped the
  // comment search, which could page forever.
  const scenario = ownerName.chain((owner) =>
    fc.record({
      number: prNumber,
      owner: fc.constant(owner),
      fork: fc.boolean(),
      operation: fc.constantFrom('open', 'closed'),
      head: sha,
      pages: fc.array(
        fc.array(
          fc.record({
            login: fc.oneof(
              fc.constantFrom('forgejo-actions', 'gitea-actions', 'Forgejo-Actions', 'mallory'),
              recase(owner),
            ),
            body: fc.oneof(
              fc.constant(`${marker}\nold preview`),
              fc.constant('LGTM'),
              fc.string().map((text) => marker + text),
            ),
          }),
          { minLength: 1, maxLength: 4 },
        ),
        { maxLength: 4 },
      ),
      current: fc.boolean(),
    }),
  );
  await fc.assert(
    fc.asyncProperty(scenario, async ({ number, owner, fork, operation, head, pages, current }) => {
      const desired =
        marker +
        '\n' +
        (operation === 'closed'
          ? 'The Cloudflare preview was removed when this pull request closed.'
          : `[Open the Cloudflare preview](https://pr-${number}.${previewDomain}) for commit \`${head.slice(0, 12)}\`.`);
      let id = 0;
      const comments = pages.map((page) =>
        page.map(({ login, body }) => ({
          id: ++id,
          user: { login },
          body: current && body.startsWith(marker) ? desired : body,
        })),
      );
      const trusted = ['forgejo-actions', 'gitea-actions', ...(fork ? [owner.toLowerCase()] : [])];
      const isOurs = (c) =>
        trusted.includes(c.user.login.toLowerCase()) && c.body.startsWith(marker);
      const pageOfOurs = comments.findIndex((page) => page.some(isOurs));
      const ours = pageOfOurs >= 0 ? comments[pageOfOurs].find(isOurs) : undefined;

      const reads = [];
      const writes = [];
      await runEmbedded(forgejoClient, {
        argv: [operation, head],
        env: forgejoEnv(number, owner, fork ? owner : 'x-access-token'),
        fetch: async (url, options) => {
          const { pathname, searchParams } = new URL(url);
          if (options.method === 'GET') {
            assert.equal(pathname, `/api/v1/repos/${owner}/portfolio/issues/${number}/comments`);
            const page = Number(searchParams.get('page'));
            reads.push(page);
            return Response.json(comments[page - 1] ?? []);
          }
          writes.push({ method: options.method, pathname, body: JSON.parse(options.body).body });
          return Response.json({});
        },
      });

      if (ours) {
        assert.deepEqual(
          reads,
          Array.from({ length: pageOfOurs + 1 }, (_, i) => i + 1),
        );
        const expected =
          ours.body === desired
            ? []
            : [
                {
                  method: 'PATCH',
                  pathname: `/api/v1/repos/${owner}/portfolio/issues/comments/${ours.id}`,
                  body: desired,
                },
              ];
        assert.deepEqual(writes, expected);
      } else {
        assert.deepEqual(
          reads,
          Array.from({ length: comments.length + 1 }, (_, i) => i + 1),
        );
        const expected =
          operation === 'closed'
            ? []
            : [
                {
                  method: 'POST',
                  pathname: `/api/v1/repos/${owner}/portfolio/issues/${number}/comments`,
                  body: desired,
                },
              ];
        assert.deepEqual(writes, expected);
      }
    }),
    { numRuns: 80 },
  );

  // A server that never returns an empty page or our comment must not be paged forever.
  const reads = [];
  await assert.rejects(
    runEmbedded(forgejoClient, {
      argv: ['open', 'a'.repeat(40)],
      env: forgejoEnv('7', 'owner', 'x-access-token'),
      fetch: async (url) => {
        reads.push(url);
        // Stop a regressed client here so it fails this assertion instead of hanging the run.
        if (reads.length > 100) throw new Error('read past page 100');
        return Response.json([{ id: 1, user: { login: 'mallory' }, body: marker }]);
      },
    }),
    /exceeded 100 pages/,
  );
  assert.equal(reads.length, 100);
});

test('a burst of queued PR events deploys only the live revision once (#9)', async (t) => {
  // #9: every queued synchronize event rebuilt and redeployed the same live head, so N pushes
  // meant N deployments. Stale events must exit before checkout.
  assert.ok(staleGuard.includes('current='), 'the stale-event guard was found in the workflow');
  assert.match(
    workflow,
    /EXPECTED_PR_HEAD: \$\{\{ forgejo\.event\.pull_request\.head\.sha \}\}\n\s+EXPECTED_PR_STATE: \$\{\{ forgejo\.event\.action == 'closed' && 'closed' \|\| 'open' \}\}/,
  );
  const directory = await mkdtemp(join(tmpdir(), 'portfolio-guard-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const output = join(directory, 'output');
  await fc.assert(
    fc.asyncProperty(
      prNumber,
      fc.uniqueArray(sha, { minLength: 1, maxLength: 6 }),
      fc.boolean(),
      fc.boolean(),
      async (number, pushes, closed, reopenedFirst) => {
        const events = pushes.map((head, i) => ({
          action: i === 0 ? (reopenedFirst ? 'reopened' : 'opened') : 'synchronize',
          head,
        }));
        if (closed) events.push({ action: 'closed', head: pushes.at(-1) });
        const live = { state: closed ? 'closed' : 'open', head: { sha: pushes.at(-1) } };
        const deployed = [];
        for (const event of events) {
          await writeFile(output, '');
          await runEmbedded(staleGuard, {
            env: {
              FORGEJO_SERVER_URL: 'https://forge.test',
              FORGEJO_REPOSITORY: 'owner/portfolio',
              FORGEJO_TOKEN: 'token',
              PR_NUMBER: number,
              EXPECTED_PR_HEAD: event.head,
              EXPECTED_PR_STATE: event.action === 'closed' ? 'closed' : 'open',
              GITHUB_OUTPUT: output,
            },
            fetch: async (url) => {
              assert.equal(new URL(url).pathname, `/api/v1/repos/owner/portfolio/pulls/${number}`);
              return Response.json(live);
            },
          });
          const current = readFileSync(output, 'utf8').match(/^current=(true|false)$/m)?.[1];
          if (current === 'true') deployed.push(event.action);
        }
        assert.deepEqual(deployed, closed ? ['closed'] : [events.at(-1).action]);
      },
    ),
    { numRuns: 40 },
  );
});

// --- f6a73ba (#9): pr-preview.sh publishes the preview branch only after a deploy ---------

function findBash() {
  if (process.platform !== 'win32') return 'bash';
  // Avoid the WSL launcher in System32; use the Git for Windows bash next to git.
  const exec = execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim();
  return [join(exec, '../../../bin/bash.exe'), join(exec, '../../../usr/bin/bash.exe')].find(
    existsSync,
  );
}

const stubNode = `#!/usr/bin/env bash
log() { printf '%s\\n' "$*" >> "$HARNESS_LOG"; }
if [[ $1 == --input-type=module ]]; then
  cat > /dev/null
  if [[ $3 == state ]]; then
    calls=$(( $(cat "$HARNESS_DIR/state-calls" 2>/dev/null || echo 0) + 1 ))
    echo "$calls" > "$HARNESS_DIR/state-calls"
    log state
    if (( calls == 1 )); then echo "$STATE_INITIAL"; else echo "$STATE_LATER"; fi
  else
    log "comment $3"
  fi
  exit 0
fi
if [[ $1 == scripts/pr-worker.mjs ]]; then
  log "worker $2 $3"
  exit "$WORKER_STATUS"
fi
echo "unexpected node $*" >&2
exit 97
`;
const stubGit = `#!/usr/bin/env bash
log() { printf '%s\\n' "$*" >> "$HARNESS_LOG"; }
while [[ $1 == -c ]]; do shift 2; done
[[ $1 == --config-env=* ]] && shift
case $1 in
  # Like git, succeed with no output when the branch does not exist.
  ls-remote) if [[ -n $OLD ]]; then printf '%s\\t%s\\n' "$OLD" "$4"; fi ;;
  fetch) ;;
  rev-parse)
    case $2 in
      FETCH_HEAD) echo "$OLD" ;;
      --verify) echo tree-oid ;;
      *) echo "$OLD_TREE" ;;
    esac ;;
  # The PR head is already present (-e succeeds) and the dist path is a tree (-t).
  cat-file) if [[ $2 == -t ]]; then echo tree; fi ;;
  show)
    case $3 in
      --format=%s) echo "$OLD_SUBJECT" ;;
      --format=%ae) echo forgejo-actions@localhost ;;
      --format=%B) printf '%s\\n' "$OLD_MESSAGE" ;;
    esac ;;
  mktree) cat > /dev/null; echo snapshot-tree ;;
  commit-tree) echo new-commit ;;
  push) log "push \${*: -1}" ;;
  *) echo "unexpected git $*" >&2; exit 98 ;;
esac
`;

test('pr-preview.sh skips stale runs and pushes the preview branch only after a successful deploy (#9)', async (t) => {
  // #9: previews/pr-N was pushed before the deploy, so a failed deploy still advertised the new
  // source, and a stale queued run could still deploy.
  const bash = findBash();
  if (!bash) return t.skip('bash is not available');
  const directory = await mkdtemp(join(tmpdir(), 'portfolio-pr-preview-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const stubs = join(directory, 'bin');
  await mkdir(stubs);
  await writeFile(join(stubs, 'node'), stubNode, { mode: 0o755 });
  await writeFile(join(stubs, 'git'), stubGit, { mode: 0o755 });
  const owner = 'owner/portfolio';

  const scenario = fc.record({
    number: prNumber,
    liveState: fc.constantFrom('open', 'closed'),
    liveHead: sha,
    otherHead: sha,
    staleHead: fc.boolean(),
    expectedState: fc.constantFrom('open', 'open', 'closed'),
    availability: fc.constantFrom('available', 'available', 'reserved'),
    source: fc.constantFrom('local', 'fork'),
    changesDuringDeploy: fc.boolean(),
    workerFails: fc.boolean(),
    old: fc.option(sha, { nil: '' }),
    oldOwned: fc.boolean(),
    oldCurrent: fc.boolean(),
  });
  let run = 0;
  await fc.assert(
    fc.asyncProperty(scenario, async (s) => {
      fc.pre(s.otherHead !== s.liveHead);
      const runDirectory = join(directory, `run-${++run}`);
      await mkdir(runDirectory);
      const log = join(runDirectory, 'log');
      await writeFile(log, '');
      const initial = `${s.liveState} ${s.liveHead} ${s.availability} ${s.source}`;
      const subject = `Cloudflare preview for ${owner}#${s.number}`;
      const result = spawnSync(
        bash,
        [
          '-c',
          'PATH="$(cygpath -u "$STUBS" 2>/dev/null || printf %s "$STUBS"):$PATH"; exec bash scripts/pr-preview.sh',
        ],
        {
          cwd: root,
          encoding: 'utf8',
          env: {
            ...process.env,
            STUBS: stubs,
            HARNESS_LOG: log,
            HARNESS_DIR: runDirectory,
            FORGEJO_SERVER_URL: 'https://forge.test',
            FORGEJO_REPOSITORY: owner,
            FORGEJO_TOKEN: 'token',
            PREVIEW_REPO_TOKEN: 'fork-token',
            PR_NUMBER: s.number,
            EXPECTED_PR_HEAD: s.staleHead ? s.otherHead : s.liveHead,
            EXPECTED_PR_STATE: s.expectedState,
            STATE_INITIAL: initial,
            STATE_LATER: s.changesDuringDeploy
              ? `${s.liveState} ${s.otherHead} ${s.availability} ${s.source}`
              : initial,
            WORKER_STATUS: s.workerFails ? '1' : '0',
            OLD: s.old,
            OLD_SUBJECT: s.oldOwned ? subject : 'Someone else',
            OLD_MESSAGE: s.oldCurrent ? `${subject}\n\nSource: ${s.liveHead}` : 'older',
            OLD_TREE: s.oldCurrent ? 'snapshot-tree' : 'old-tree',
          },
        },
      );
      const lines = readFileSync(log, 'utf8').split('\n').filter(Boolean);
      const worker = lines.findIndex((line) => line.startsWith('worker '));
      const pushes = lines.filter((line) => line.startsWith('push '));
      const comments = lines.filter((line) => line.startsWith('comment '));
      const context = `${JSON.stringify(s)}\n${lines.join('\n')}\n${result.stderr}`;

      const stale = (s.liveState === 'open' && s.staleHead) || s.expectedState !== s.liveState;
      if (stale) {
        assert.equal(result.status, 0, context);
        assert.deepEqual(lines, ['state'], context);
        return;
      }
      const ref = `refs/heads/previews/pr-${s.number}`;
      const branchOurs = s.availability === 'available' && (!s.old || s.oldOwned);
      if (s.liveState === 'closed') {
        assert.equal(lines[worker], `worker delete ${s.number}`, context);
      } else {
        assert.equal(lines[worker], `worker deploy-tree ${s.number}`, context);
      }
      if (s.workerFails) {
        assert.notEqual(result.status, 0, context);
        assert.deepEqual([pushes, comments], [[], []], context);
        return;
      }
      assert.equal(result.status, 0, context);
      for (const push of pushes)
        assert.ok(lines.indexOf(push) > worker, `push after the deploy\n${context}`);
      if (s.liveState === 'closed') {
        assert.deepEqual(pushes, branchOurs && s.old ? [`push :${ref}`] : [], context);
      } else {
        const publish = !s.changesDuringDeploy && branchOurs && !(s.old && s.oldCurrent);
        assert.deepEqual(pushes, publish ? [`push new-commit:${ref}`] : [], context);
      }
      assert.deepEqual(comments, s.changesDuringDeploy ? [] : [`comment ${s.liveState}`], context);
    }),
    // Each run starts dozens of processes. CI runs this file beside the Astro build and the
    // heavy unit tests on a 1-vCPU, 1 GB runner, so keep the count low; it still fails on every
    // reintroduced bug.
    { numRuns: 15 },
  );
});

// --- 576894a, 4ae9fa7 (#21): heavy unit tests must finish before post-build checks --------

const ciHeavyUnits = new Set([
  'tests/frontend-interactions.test.mjs',
  'tests/markdown-content.test.mjs',
]);

const stubCiNpm = `#!/usr/bin/env bash
if [[ $1 != run || $# -ne 2 ]]; then
  echo "unexpected npm $*" >&2
  exit 96
fi
script="$2"
case "$script" in
  format:check) task=format; is_post=0 ;;
  build) task=build; is_post=0 ;;
  check:types|check) task=types; is_post=1 ;;
  check:content) task=content; is_post=1 ;;
  check:workers) task=workers; is_post=1 ;;
  test:e2e) task=e2e; is_post=1 ;;
  *) echo "unexpected npm $*" >&2; exit 96 ;;
esac
printf 'START npm %s %s\\n' "$$" "$script" >> "$HARNESS_LOG"
if [[ $is_post == 1 ]]; then
  : > "$HARNESS_DIR/post-started"
fi
if [[ $task == build && -n \${BUILD_SLEEP:-} ]]; then
  sleep "$BUILD_SLEEP"
fi
printf 'END npm %s %s\\n' "$$" "$script" >> "$HARNESS_LOG"
if [[ ",$FAIL_TASKS," == *",$task,"* ]]; then
  exit 1
fi
exit 0
`;

const stubCiNode = `#!/usr/bin/env bash
if [[ $1 != --test || $2 != --test-concurrency=$EXPECT_CONCURRENCY || $# -lt 3 ]]; then
  echo "unexpected node $*" >&2
  exit 97
fi
shift 2
has_heavy=0
has_light=0
for file in "$@"; do
  case "$file" in
    tests/frontend-interactions.test.mjs|tests/markdown-content.test.mjs) has_heavy=1 ;;
    *) has_light=1 ;;
  esac
done
printf 'START node %s %s\\n' "$$" "$*" >> "$HARNESS_LOG"
if [[ $has_heavy == 1 && \${HEAVY_WAIT_TICKS:-0} -gt 0 ]]; then
  if [[ \${WAIT_FOR_GIT:-0} == 1 ]]; then
    ticks=0
    while [[ ! -e "$HARNESS_DIR/git-done" && ! -e "$HARNESS_DIR/post-started" && $ticks -lt 40 ]]; do
      sleep 0.05
      ticks=$((ticks + 1))
    done
  fi
  ticks=0
  while [[ ! -e "$HARNESS_DIR/post-started" && $ticks -lt $HEAVY_WAIT_TICKS ]]; do
    sleep "\${HEAVY_SLEEP_STEP:-0.05}"
    ticks=$((ticks + 1))
  done
fi
printf 'END node %s %s\\n' "$$" "$*" >> "$HARNESS_LOG"
if [[ $has_heavy == 1 && ",$FAIL_TASKS," == *",heavy,"* ]]; then
  exit 1
fi
if [[ $has_light == 1 && ",$FAIL_TASKS," == *",light,"* ]]; then
  exit 1
fi
exit 0
`;

const stubCiGit = `#!/usr/bin/env bash
if [[ $1 == status && $2 == --porcelain ]]; then
  printf 'EVENT git status\\n' >> "$HARNESS_LOG"
  if [[ $DIST_DIRTY == 1 ]]; then
    printf ' M portfolio/dist/index.html\\n'
  fi
  : > "$HARNESS_DIR/git-done"
  exit 0
fi
if [[ $1 == status && $2 == --short ]]; then
  if [[ $DIST_DIRTY == 1 ]]; then
    printf ' M portfolio/dist/index.html\\n'
  fi
  exit 0
fi
echo "unexpected git $*" >&2
exit 98
`;

test('ci-validate.sh partitions heavy unit tests and drains them before any post-build check (576894a, 4ae9fa7)', async (t) => {
  // 576894a / 4ae9fa7: browser/build-heavy unit tests ran concurrently with post-build checks
  // (Playwright e2e, astro check), starving the 1-vCPU, 1 GB CI runner. Heavy files must run in their own
  // node --test invocation and finish before any post-build job launches.
  const bash = findBash();
  if (!bash) return t.skip('bash is not available');
  const directory = await mkdtemp(join(tmpdir(), 'portfolio-ci-validate-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const stubs = join(directory, 'bin');
  await mkdir(stubs);
  await writeFile(join(stubs, 'npm'), stubCiNpm, { mode: 0o755 });
  await writeFile(join(stubs, 'node'), stubCiNode, { mode: 0o755 });
  await writeFile(join(stubs, 'git'), stubCiGit, { mode: 0o755 });

  const repoUnitFiles = readdirSync(join(root, 'tests'))
    .filter((name) => name.endsWith('.test.mjs'))
    .map((name) => `tests/${name}`)
    .sort();
  const repoHeavyFiles = repoUnitFiles.filter((file) => ciHeavyUnits.has(file));
  const repoLightFiles = repoUnitFiles.filter((file) => !ciHeavyUnits.has(file));
  const hasAstroDir = existsSync(join(root, '.astro'));

  const lightUnitNames = ['llms', 'infra', 'worker-proxy', 'portfolio-tools'];
  const heavyUnitNames = ['frontend-interactions', 'markdown-content'];
  const postNames = ['types', 'content', 'workers', 'e2e'];
  const allFailTargets = ['format', 'build', 'light', 'heavy', ...postNames];

  const scenario = fc.record({
    mode: fc.constantFrom(
      'plan',
      'plan',
      'plan',
      'plan',
      'plan',
      'plan',
      'plan',
      'full',
      'full',
      'format',
    ),
    format: fc.boolean(),
    build: fc.boolean(),
    lightUnits: fc.subarray(lightUnitNames),
    heavyUnits: fc.subarray(heavyUnitNames),
    post: fc.subarray(postNames),
    emptyToken: fc.constantFrom(false, false, false, true),
    rotate: fc.nat(32),
    distDirty: fc.constantFrom(false, false, false, false, true),
    heavySlower: fc.constantFrom(true, true, true, false),
    serial: fc.boolean(),
    failTasks: fc.oneof(
      { weight: 3, arbitrary: fc.constant([]) },
      { weight: 4, arbitrary: fc.constant(['heavy']) },
      {
        weight: 3,
        arbitrary: fc.constantFrom(
          ['format'],
          ['build'],
          ['light'],
          ['types'],
          ['content'],
          ['workers'],
          ['e2e'],
        ),
      },
      { weight: 2, arbitrary: fc.subarray(allFailTargets, { minLength: 1 }) },
    ),
  });

  let run = 0;
  await fc.assert(
    fc.asyncProperty(scenario, async (s) => {
      const runDirectory = join(directory, `run-${++run}`);
      await mkdir(runDirectory);
      const log = join(runDirectory, 'log');
      await writeFile(log, '');

      const expectedFormat = s.mode === 'format' || s.mode === 'full' || s.format;
      const expectedBuild = s.mode === 'full' || (s.mode === 'plan' && s.build);
      const expectedLight =
        s.mode === 'full'
          ? repoLightFiles
          : s.mode === 'plan'
            ? s.lightUnits.map((name) => `tests/${name}.test.mjs`).sort()
            : [];
      const expectedHeavy =
        s.mode === 'full'
          ? repoHeavyFiles
          : s.mode === 'plan'
            ? s.heavyUnits.map((name) => `tests/${name}.test.mjs`).sort()
            : [];
      const expectedPost = s.mode === 'full' ? postNames : s.mode === 'plan' ? s.post : [];

      const failSet = new Set(s.failTasks);
      const buildFails = expectedBuild && failSet.has('build');
      const distCheckFails = expectedBuild && !buildFails && s.distDirty;
      const buildOk = !buildFails && !distCheckFails;
      const postRuns = buildOk && expectedPost.length > 0;

      const planTokens = [];
      if (s.mode === 'plan') {
        if (s.format) planTokens.push('format');
        if (s.build) planTokens.push('build');
        for (const name of s.lightUnits) planTokens.push(`unit:${name}`);
        for (const name of s.heavyUnits) planTokens.push(`unit:${name}`);
        for (const name of s.post) planTokens.push(name);
        if (s.emptyToken) planTokens.push('');
        if (planTokens.length > 1) {
          const offset = s.rotate % planTokens.length;
          planTokens.push(...planTokens.splice(0, offset));
        }
      }

      const stretchHeavy = s.heavySlower && expectedHeavy.length > 0 && postRuns;
      const stretchBuild = !s.heavySlower && expectedBuild && expectedHeavy.length > 0 && postRuns;

      const result = spawnSync(
        bash,
        [
          '-c',
          'PATH="$(cygpath -u "$STUBS" 2>/dev/null || printf %s "$STUBS"):$PATH"; exec bash scripts/ci-validate.sh "$1"',
          '_',
          s.mode,
        ],
        {
          cwd: root,
          encoding: 'utf8',
          env: {
            ...process.env,
            STUBS: stubs,
            CI_SERIAL: s.serial ? '1' : '0',
            EXPECT_CONCURRENCY: s.serial ? '1' : '4',
            HARNESS_LOG: log,
            HARNESS_DIR: runDirectory,
            CI_TASKS: planTokens.join(','),
            FAIL_TASKS: s.failTasks.join(','),
            DIST_DIRTY: s.distDirty ? '1' : '0',
            HEAVY_WAIT_TICKS: stretchHeavy ? '4' : '0',
            HEAVY_SLEEP_STEP: process.platform === 'win32' ? '0.08' : '0.04',
            WAIT_FOR_GIT: stretchHeavy && expectedBuild ? '1' : '0',
            BUILD_SLEEP: stretchBuild ? (process.platform === 'win32' ? '0.05' : '0.04') : '',
          },
        },
      );

      const lines = readFileSync(log, 'utf8').split('\n').filter(Boolean);
      const context = `${JSON.stringify(s)}\nCI_TASKS=${planTokens.join(',')}\nstatus=${result.status}\n${lines.join('\n')}\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`;

      assert.equal(result.signal, null, context);
      assert.doesNotMatch(result.stderr, /unexpected (npm|node|git) /, context);

      const events = lines.map((line, index) => {
        const [phase, kind, id, ...rest] = line.split(' ');
        return { index, phase, kind, id, detail: rest.join(' '), args: rest };
      });

      // Every started job must finish before ci-validate.sh exits.
      const started = events.filter((e) => e.phase === 'START');
      const ended = events.filter((e) => e.phase === 'END');
      assert.equal(started.length, ended.length, `unmatched START/END\n${context}`);
      const endByKey = new Map();
      for (const e of ended) {
        const key = `${e.kind}:${e.id}:${e.detail}`;
        assert.ok(!endByKey.has(key), `duplicate END ${key}\n${context}`);
        endByKey.set(key, e.index);
      }
      const spans = started.map((e) => {
        const key = `${e.kind}:${e.id}:${e.detail}`;
        const endIndex = endByKey.get(key);
        assert.ok(
          endIndex !== undefined && endIndex > e.index,
          `missing END for ${key}\n${context}`,
        );
        return { ...e, startIndex: e.index, endIndex };
      });

      // Heavy and light unit test files must never share a `node --test` invocation.
      const nodeSpans = spans.filter((e) => e.kind === 'node');
      const heavySpans = [];
      const lightSpans = [];
      for (const span of nodeSpans) {
        const heavy = span.args.filter((file) => ciHeavyUnits.has(file));
        const light = span.args.filter((file) => !ciHeavyUnits.has(file));
        assert.ok(
          !(heavy.length > 0 && light.length > 0),
          `heavy and light files mixed in one node --test call: ${span.detail}\n${context}`,
        );
        if (heavy.length > 0) heavySpans.push(span);
        else lightSpans.push(span);
      }

      assert.equal(heavySpans.length, expectedHeavy.length > 0 ? 1 : 0, context);
      assert.equal(lightSpans.length, expectedLight.length > 0 ? 1 : 0, context);
      assert.deepEqual(heavySpans.flatMap((span) => span.args).sort(), expectedHeavy, context);
      assert.deepEqual(lightSpans.flatMap((span) => span.args).sort(), expectedLight, context);

      // Verify exact set of npm scripts launched.
      const npmSpans = spans.filter((e) => e.kind === 'npm');
      const expectedScripts = [];
      if (expectedFormat) expectedScripts.push('format:check');
      if (expectedBuild) expectedScripts.push('build');
      const expectedPostScripts = [];
      if (postRuns) {
        for (const name of expectedPost) {
          if (name === 'types')
            expectedPostScripts.push(expectedBuild || hasAstroDir ? 'check:types' : 'check');
          if (name === 'content') expectedPostScripts.push('check:content');
          if (name === 'workers') expectedPostScripts.push('check:workers');
          if (name === 'e2e') expectedPostScripts.push('test:e2e');
        }
        expectedScripts.push(...expectedPostScripts);
      }
      assert.deepEqual(npmSpans.map((span) => span.detail).sort(), expectedScripts.sort(), context);

      // Build and heavy unit tests must both finish before any post-build job starts.
      const postScriptSet = new Set(expectedPostScripts);
      const postSpans = npmSpans.filter((span) => postScriptSet.has(span.detail));
      const buildSpan = npmSpans.find((span) => span.detail === 'build');
      const gitStatusEvent = events.find((e) => e.phase === 'EVENT' && e.kind === 'git');
      assert.equal(Boolean(gitStatusEvent), expectedBuild && !buildFails, context);

      if (buildSpan) {
        for (const postSpan of postSpans) {
          assert.ok(
            postSpan.startIndex > buildSpan.endIndex,
            `post-build ${postSpan.detail} started before build ended\n${context}`,
          );
          assert.ok(
            postSpan.startIndex > gitStatusEvent.index,
            `post-build ${postSpan.detail} started before dist check\n${context}`,
          );
        }
      }
      if (heavySpans.length > 0) {
        const heavyEnd = heavySpans[0].endIndex;
        for (const postSpan of postSpans) {
          assert.ok(
            postSpan.startIndex > heavyEnd,
            `post-build ${postSpan.detail} started before heavy unit tests finished\n${context}`,
          );
        }
      }

      // Serial mode (small runners) never runs two jobs at once.
      if (s.serial) {
        const ordered = [...spans].sort((a, b) => a.startIndex - b.startIndex);
        for (let i = 1; i < ordered.length; i++) {
          assert.ok(
            ordered[i].startIndex > ordered[i - 1].endIndex,
            `serial mode overlapped ${ordered[i - 1].detail} and ${ordered[i].detail}
${context}`,
          );
        }
      }

      // Exit status must be non-zero iff some launched job failed (or dist was dirty).
      const anyLaunchedFailed =
        (expectedFormat && failSet.has('format')) ||
        buildFails ||
        distCheckFails ||
        (expectedLight.length > 0 && failSet.has('light')) ||
        (expectedHeavy.length > 0 && failSet.has('heavy')) ||
        (postRuns && expectedPost.some((name) => failSet.has(name)));
      assert.equal(result.status !== 0, anyLaunchedFailed, context);
    }),
    // Kept low for the same reason as the pr-preview.sh property above.
    { numRuns: 12 },
  );
});

// --- 6fedb1a, fc82397, 5c00c9f (#23): line endings ---------------------------------------

test('every text path checks out with LF, and .cmd files with CRLF (#23)', () => {
  // #23 and earlier: per-extension eol rules missed new file types, so Windows checkouts got
  // CRLF, changing Astro's asset hashes and failing Prettier.
  const extension = fc.constantFrom(
    '',
    '.js',
    '.mjs',
    '.cjs',
    '.ts',
    '.astro',
    '.css',
    '.md',
    '.json',
    '.jsonc',
    '.yml',
    '.yaml',
    '.sh',
    '.txt',
    '.html',
    '.svg',
    '.toml',
    '.xml',
    '.webmanifest',
    '.d.ts',
    '.env',
    '.cmd',
  );
  const path = fc
    .tuple(
      fc.array(fc.stringMatching(/^[a-z0-9_-]{1,10}$/), { maxLength: 4 }),
      fc.stringMatching(/^[A-Za-z0-9_-]{1,12}$/),
      extension,
    )
    .map(([dirs, name, ext]) => [...dirs, name + ext].join('/'));
  fc.assert(
    fc.property(fc.uniqueArray(path, { minLength: 1, maxLength: 25 }), (paths) => {
      const output = execFileSync('git', ['check-attr', '--stdin', 'eol'], {
        cwd: root,
        input: paths.join('\n') + '\n',
        encoding: 'utf8',
      });
      const eol = new Map(
        output
          .trim()
          .split('\n')
          .map((line) => {
            const [file, , value] = line.split(': ');
            return [file, value];
          }),
      );
      for (const file of paths)
        assert.equal(eol.get(file), file.endsWith('.cmd') ? 'crlf' : 'lf', file);
    }),
    { numRuns: 30 },
  );
});

// --- 5c00c9f (#23): browser tests in parallel worktrees ----------------------------------

test('each checkout path gets its own browser-test port (#23)', () => {
  // #23: every worktree used port 4322, and reuseExistingServer ran one worktree's tests
  // against another worktree's build.
  const port = checkoutPort(root);
  assert.equal(playwrightConfig.use.baseURL, `http://127.0.0.1:${port}`);
  assert.equal(playwrightConfig.webServer.url, `http://127.0.0.1:${port}`);
  assert.ok(playwrightConfig.webServer.command.endsWith(` ${port}`));
  const checkout = fc
    .array(fc.stringMatching(/^[A-Za-z0-9._ -]{1,16}$/), { minLength: 1, maxLength: 6 })
    .map((parts) => `${process.platform === 'win32' ? 'C:\\' : '/'}${parts.join('/')}/`);
  fc.assert(
    fc.property(fc.uniqueArray(checkout, { minLength: 8, maxLength: 20 }), (checkouts) => {
      const ports = checkouts.map(checkoutPort);
      for (const [i, value] of ports.entries()) {
        assert.ok(Number.isInteger(value) && value >= 20_000 && value < 40_000, String(value));
        assert.equal(checkoutPort(checkouts[i]), value, 'the port is stable for a checkout');
      }
      assert.ok(new Set(ports).size > 1, 'the port depends on the checkout path');
    }),
  );
});

// --- 3f9315b (#18): the web manifest behind Cloudflare Access ----------------------------

test('every built page requests the web manifest with credentials (#18)', () => {
  // #18: without crossorigin="use-credentials" the manifest request carried no Access cookie
  // and was redirected to the sign-in page. This checks every page, not a sample.
  // Pages come from the Git index, not the working tree: CI runs this file while `astro build`
  // empties and rewrites portfolio/dist, and ci-validate.sh then checks the build matches Git.
  const git = (args, input) => execFileSync('git', args, { cwd: root, input, maxBuffer: 1 << 28 });
  const pages = git(['ls-files', '-z', '--', 'portfolio/dist'])
    .toString('utf8')
    .split('\0')
    .filter((file) => file.endsWith('.html'));
  assert.ok(pages.length > 0, 'portfolio/dist has committed pages');
  // `git cat-file --batch` prints "<oid> blob <size>\n<content>\n" per page, in order.
  const batch = git(['cat-file', '--batch'], pages.map((page) => `:${page}\n`).join(''));
  let offset = 0;
  let manifests = 0;
  for (const page of pages) {
    const headerEnd = batch.indexOf(10, offset);
    const [, type, size] = batch.toString('utf8', offset, headerEnd).split(' ');
    assert.equal(type, 'blob', `${page} is in the index`);
    const html = batch.toString('utf8', headerEnd + 1, headerEnd + 1 + Number(size));
    offset = headerEnd + 2 + Number(size);
    for (const { tagName, attrs } of htmlElements(html)) {
      const attr = (name) => attrs.find((a) => a.name === name)?.value;
      if (tagName !== 'link' || !attr('rel')?.split(/\s+/).includes('manifest')) continue;
      manifests++;
      assert.equal(
        attr('crossorigin'),
        'use-credentials',
        `${page} links the manifest without credentials`,
      );
    }
  }
  assert.ok(manifests > 0, 'at least one page links the manifest');
});
