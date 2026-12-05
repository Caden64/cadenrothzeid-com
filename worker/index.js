// First-party PostHog proxy. Wrangler runs this Worker only for PROXY_PREFIX paths
// (assets.run_worker_first); every other request is served as a static asset.
// Workers reject non-handler named exports, so keep these module-private.
const PROXY_PREFIX = '/e';
const API_HOST = 'https://us.i.posthog.com';
const ASSET_HOST = 'https://us-assets.i.posthog.com';

async function retrieveAsset(request, target, ctx) {
  const cacheable = request.method === 'GET';
  const cached = cacheable && (await caches.default.match(request));
  if (cached) return cached;
  const response = await fetch(target, { method: request.method });
  if (cacheable && response.ok) ctx.waitUntil(caches.default.put(request, response.clone()));
  return response;
}

async function forwardRequest(request, target) {
  const headers = new Headers(request.headers);
  headers.delete('cookie');
  // Forward PostHog project keys, which the SDK sends as a Bearer token; strip other credentials.
  if (!/^Bearer ph[csx]_/.test(headers.get('authorization') ?? '')) headers.delete('authorization');
  // Keep visitor geolocation accurate instead of reporting Cloudflare's data centers.
  headers.set('X-Forwarded-For', request.headers.get('CF-Connecting-IP') ?? '');
  const response = await fetch(target, {
    method: request.method,
    headers,
    body: ['GET', 'HEAD'].includes(request.method) ? null : await request.arrayBuffer(),
    redirect: 'manual',
  });
  const proxied = new Response(response.body, response);
  proxied.headers.delete('set-cookie');
  return proxied;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith(`${PROXY_PREFIX}/`)) return env.ASSETS.fetch(request);
    const path = url.pathname.slice(PROXY_PREFIX.length) + url.search;
    return /^\/(?:static|array)\//.test(path)
      ? retrieveAsset(request, ASSET_HOST + path, ctx)
      : forwardRequest(request, API_HOST + path);
  },
};
