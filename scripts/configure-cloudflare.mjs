// Reconcile Access before Wrangler publishes the environment's custom domain.
import config from '../wrangler.json' with { type: 'json' };
import { pathToFileURL } from 'node:url';
import { requestJson } from './deployment-api.mjs';

function required(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Set ${name} before deploying.`);
  return value;
}

function cloudflareRequest(path, method, body) {
  return requestJson(
    `https://api.cloudflare.com/client/v4${path}`,
    {
      method,
      headers: {
        Authorization: `Bearer ${required('CLOUDFLARE_API_TOKEN')}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    },
    { service: 'Cloudflare', path, requireSuccess: true },
  );
}

export function accountRequest(path, method = 'GET', body) {
  const account = encodeURIComponent(required('CLOUDFLARE_ACCOUNT_ID'));
  return cloudflareRequest(`/accounts/${account}${path}`, method, body);
}

export function zoneRequest(zone, path) {
  return cloudflareRequest(`/zones/${encodeURIComponent(zone)}${path}`, 'GET');
}

function allowedEmails() {
  const addresses = required('ACCESS_ALLOWED_EMAILS').toLowerCase().split(',');
  const emails = [...new Set(addresses.map((address) => address.trim()))].sort();
  if (emails.some((email) => !/^[^@*,\s]+@[^@*,\s]+\.[^@*,\s]+$/.test(email))) {
    throw new Error('ACCESS_ALLOWED_EMAILS must contain comma-separated email addresses.');
  }
  return emails;
}

export const previewDomain = 'previews.rothzeid.com';
export const previewAccessName = 'Caden portfolio (PR previews)';

export async function protectPreviews(apps) {
  // Covers stable PR URLs and immutable deployment URLs. Keep this policy on cleanup.
  await configureAccess(`*.${previewDomain}`, previewAccessName, true, apps);
}

export function isProductionProtected() {
  const value = process.env.PROTECT_PRODUCTION || 'true';
  if (!['true', 'false'].includes(value))
    throw new Error('PROTECT_PRODUCTION must be true or false.');
  return value === 'true';
}

export async function configure(environment) {
  if (!['preview', 'production'].includes(environment)) {
    throw new Error('Usage: node scripts/configure-cloudflare.mjs preview|production');
  }
  const settings = { ...config, ...config.env[environment] };
  const domain = settings.routes?.[0];
  const previewRoute = settings.routes?.[1];
  const validPreviewRoute =
    environment === 'production' &&
    settings.routes?.length === 2 &&
    previewRoute.pattern === previewDomain &&
    previewRoute.custom_domain === true &&
    previewRoute.enabled === false &&
    previewRoute.previews_enabled === true;
  if (
    settings.workers_dev !== false ||
    settings.preview_urls !== false ||
    settings.route ||
    (settings.routes?.length !== 1 && !validPreviewRoute) ||
    domain.custom_domain !== true ||
    domain.enabled === false ||
    domain.previews_enabled !== false ||
    !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(domain.pattern)
  ) {
    throw new Error(
      'Configure the production hostname and optional preview-only domain; disable alternative deployment URLs.',
    );
  }
  const host = domain.pattern;

  const protect = environment === 'preview' || isProductionProtected();
  if (validPreviewRoute) {
    const apps = await listAccessApps();
    // Validate both applications against the shared snapshot before mutating either.
    matchAccessApp(apps, `*.${previewDomain}`, previewAccessName);
    matchAccessApp(apps, host, `Caden portfolio (${environment})`);
    const results = await Promise.allSettled([
      protectPreviews(apps),
      configureAccess(host, `Caden portfolio (${environment})`, protect, apps),
    ]);
    const failure = results.find((result) => result.status === 'rejected');
    if (failure) throw failure.reason;
  } else {
    await configureAccess(host, `Caden portfolio (${environment})`, protect);
  }
}

export async function listAccessApps() {
  const apps = [];
  for (let page = 1; ; page++) {
    const data = await accountRequest(`/access/apps?per_page=100&page=${page}`);
    apps.push(...data.result);
    const lastPage = data.result_info?.total_pages;
    if (lastPage === undefined ? data.result.length < 100 : page >= lastPage) break;
  }
  return apps;
}

function matchAccessApp(apps, host, name) {
  // Match the app name AND its sole destination before editing or deleting it.
  // Separate path-level apps take precedence over a hostname-wide Access policy.
  let app;
  for (const candidate of apps) {
    const destinations = candidate.destinations ?? [];
    const uris = [
      candidate.domain,
      ...(candidate.self_hosted_domains ?? []),
      ...destinations.map((d) => d.uri),
    ].filter(Boolean);
    const overlaps = (uri) => {
      const hostname = uri.split('/')[0];
      return hostname === host || (host.startsWith('*.') && hostname.endsWith(host.slice(1)));
    };
    if (candidate.name !== name && !uris.some(overlaps)) continue;
    if (
      app ||
      !candidate.id ||
      candidate.type !== 'self_hosted' ||
      candidate.name !== name ||
      candidate.domain !== host ||
      uris.some((uri) => uri !== host) ||
      destinations.some((d) => d.type !== 'public' || d.overrides?.length)
    ) {
      throw new Error(
        `Conflicting Access application for ${host}. Review its name, destinations, and path rules.`,
      );
    }
    app = candidate;
  }
  return app;
}

export async function findAccessApp(host, name, apps) {
  return matchAccessApp(apps ?? (await listAccessApps()), host, name);
}

export async function removeAccessApp(id) {
  await accountRequest(`/access/apps/${encodeURIComponent(id)}`, 'DELETE');
}

export async function configureAccess(host, name, protect, apps) {
  const emails = protect ? allowedEmails() : [];
  const request = (suffix, method, body) => accountRequest('/access/apps' + suffix, method, body);
  const app =
    apps !== undefined ? matchAccessApp(apps, host, name) : await findAccessApp(host, name);

  if (!protect) {
    if (app) await removeAccessApp(app.id);
    console.log(`Access application removed or already absent for ${host}.`);
    return;
  }

  const policy = {
    name: 'Portfolio viewers',
    decision: 'allow',
    precedence: 1,
    include: emails.map((email) => ({ email: { email } })),
  };
  if (!app) {
    await request('', 'POST', {
      type: 'self_hosted',
      name,
      domain: host,
      destinations: [{ type: 'public', uri: host }],
      policies: [policy],
    });
  } else {
    if (app.options_preflight_bypass) throw new Error(`Disable the preflight bypass on ${name}.`);
    const path = `/${app.id}/policies`;
    const { result: policies } = await request(`${path}?per_page=2`);
    if (policies.length !== 1 || policies[0].name !== policy.name) {
      throw new Error(
        `Review the policies on ${name}. Expected the single Portfolio viewers policy.`,
      );
    }
    // This endpoint updates only an application-scoped policy.
    const current = policies[0];
    const currentEmails = (current.include ?? [])
      .map((rule) => rule.email?.email?.toLowerCase())
      .sort();
    if (current.decision !== 'allow' || JSON.stringify(currentEmails) !== JSON.stringify(emails)) {
      await request(`${path}/${current.id}`, 'PUT', policy);
    }
  }
  console.log(`Cloudflare Access requires sign-in on ${host}.`);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    await configure(process.argv[2]);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
