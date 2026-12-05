import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../worker/index.js';
import config from '../wrangler.json' with { type: 'json' };

function setup(t, response = () => new Response('ok', { headers: { 'set-cookie': 'a=b' } })) {
  const fetches = [];
  const cache = new Map();
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    fetches.push({ url: String(url), init });
    return response();
  });
  globalThis.caches = {
    default: {
      match: async (request) => cache.get(request.url)?.clone(),
      put: async (request, value) => cache.set(request.url, value),
    },
  };
  t.after(() => delete globalThis.caches);
  const waits = [];
  const env = { ASSETS: { fetch: async () => new Response('asset') } };
  const run = (path, init) =>
    worker.fetch(new Request(`https://caden.rothzeid.com${path}`, init), env, {
      waitUntil: (promise) => waits.push(promise),
    });
  return { fetches, run, waits };
}

test('Wrangler runs the Worker only for the proxy path', () => {
  assert.deepEqual(config.assets.run_worker_first, ['/e/*']);
  assert.equal(config.assets.binding, 'ASSETS');
});

test('proxy forwards ingestion with visitor IP and without site credentials', async (t) => {
  const { fetches, run } = setup(t);
  const response = await run('/e/i/v0/e/?compression=gzip', {
    method: 'POST',
    headers: {
      cookie: 'session=secret',
      authorization: 'Basic c2VjcmV0',
      'CF-Connecting-IP': '203.0.113.7',
    },
    body: 'payload',
  });
  assert.equal(fetches[0].url, 'https://us.i.posthog.com/i/v0/e/?compression=gzip');
  const { headers, body, method, redirect } = fetches[0].init;
  assert.equal(method, 'POST');
  assert.equal(redirect, 'manual');
  assert.equal(new TextDecoder().decode(body), 'payload');
  assert.equal(headers.get('cookie'), null);
  assert.equal(headers.get('authorization'), null);
  assert.equal(headers.get('x-forwarded-for'), '203.0.113.7');
  assert.equal(response.headers.get('set-cookie'), null);
});

test('proxy keeps PostHog project keys', async (t) => {
  const { fetches, run } = setup(t);
  await run('/e/flags/?v=2', { method: 'POST', headers: { authorization: 'Bearer phc_abc' } });
  assert.equal(fetches[0].init.headers.get('authorization'), 'Bearer phc_abc');
});

test('proxy serves SDK assets from the asset host and caches them', async (t) => {
  const { fetches, run, waits } = setup(t, () => new Response('sdk'));
  assert.equal(await (await run('/e/static/array.js')).text(), 'sdk');
  await Promise.all(waits);
  assert.equal(await (await run('/e/static/array.js')).text(), 'sdk');
  assert.deepEqual(
    fetches.map((f) => f.url),
    ['https://us-assets.i.posthog.com/static/array.js'],
  );
  await run('/e/array/phc_abc/config.js');
  assert.equal(fetches.at(-1).url, 'https://us-assets.i.posthog.com/array/phc_abc/config.js');
});

test('requests outside the proxy path fall through to static assets', async (t) => {
  const { fetches, run } = setup(t);
  assert.equal(await (await run('/ever/after')).text(), 'asset');
  assert.equal(fetches.length, 0);
});
