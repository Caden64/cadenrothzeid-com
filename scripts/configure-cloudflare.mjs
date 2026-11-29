// Reconcile Access before Wrangler publishes the environment's custom domain.
import config from "../wrangler.json" with { type: "json" };
import { pathToFileURL } from "node:url";

function required(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Set ${name} before deploying.`);
  return value;
}

function allowedEmails() {
  const addresses = required("ACCESS_ALLOWED_EMAILS").toLowerCase().split(",");
  const emails = [...new Set(addresses.map(address => address.trim()))].sort();
  if (emails.some(email => !/^[^@*,\s]+@[^@*,\s]+\.[^@*,\s]+$/.test(email))) {
    throw new Error("ACCESS_ALLOWED_EMAILS must contain comma-separated email addresses.");
  }
  return emails;
}

export async function configure(environment) {
  if (!["preview", "production"].includes(environment)) {
    throw new Error("Usage: node scripts/configure-cloudflare.mjs preview|production");
  }
  const settings = { ...config, ...config.env[environment] };
  const domain = settings.routes?.[0];
  if (settings.workers_dev !== false || settings.preview_urls !== false || settings.route ||
      settings.routes?.length !== 1 || domain.custom_domain !== true || domain.enabled === false || domain.previews_enabled !== false ||
      !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(domain.pattern)) {
    throw new Error("Configure one exact Worker custom domain and disable alternative deployment URLs.");
  }
  const host = domain.pattern;

  const protectProduction = process.env.PROTECT_PRODUCTION || "true";
  if (!["true", "false"].includes(protectProduction)) {
    throw new Error("PROTECT_PRODUCTION must be true or false.");
  }
  const protect = environment === "preview" || protectProduction === "true";
  const emails = protect ? allowedEmails() : [];
  const base = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(required("CLOUDFLARE_ACCOUNT_ID"))}/access/apps`;
  const token = required("CLOUDFLARE_API_TOKEN");
  const name = `Caden portfolio (${environment})`;

  async function request(suffix, method = "GET", body) {
    const response = await fetch(base + suffix, {
      method,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30000),
    });
    const data = await response.json();
    if (!response.ok || !data.success) {
      const errors = data.errors?.map(error => error.message).join(", ");
      throw new Error(`Cloudflare Access ${method} ${suffix} failed (${response.status}): ${errors || response.statusText}`);
    }
    return data;
  }

  // Match the app name AND its sole destination before editing or deleting it.
  // Separate path-level apps take precedence over a hostname-wide Access policy.
  let app;
  for (let page = 1; ; page++) {
    const data = await request(`?per_page=100&page=${page}`);
    for (const candidate of data.result) {
      const destinations = candidate.destinations ?? [];
      const uris = [candidate.domain, ...(candidate.self_hosted_domains ?? []), ...destinations.map(d => d.uri)].filter(Boolean);
      if (candidate.name !== name && !uris.some(uri => uri.split("/")[0] === host)) continue;
      if (app || candidate.type !== "self_hosted" || candidate.name !== name || candidate.domain !== host ||
          uris.some(uri => uri !== host) || destinations.some(d => d.type !== "public" || d.overrides?.length)) {
        throw new Error(`Conflicting Access application for ${host}. Review its name, destinations, and path rules.`);
      }
      app = candidate;
    }
    const lastPage = data.result_info?.total_pages;
    if (lastPage === undefined ? data.result.length < 100 : page >= lastPage) break;
  }

  if (!protect) {
    if (app) await request(`/${app.id}`, "DELETE");
    console.log(`Production Access application removed or already absent for ${host}.`);
    return;
  }

  const policy = {
    name: "Portfolio viewers",
    decision: "allow",
    precedence: 1,
    include: emails.map(email => ({ email: { email } })),
  };
  if (!app) {
    await request("", "POST", {
      type: "self_hosted", name, domain: host,
      destinations: [{ type: "public", uri: host }],
      policies: [policy],
    });
  } else {
    if (app.options_preflight_bypass) throw new Error(`Disable the preflight bypass on ${name}.`);
    const path = `/${app.id}/policies`;
    const { result: policies } = await request(`${path}?per_page=2`);
    if (policies.length !== 1 || policies[0].name !== policy.name) {
      throw new Error(`Review the policies on ${name}. Expected the single Portfolio viewers policy.`);
    }
    // This endpoint updates only an application-scoped policy.
    const current = policies[0];
    const currentEmails = (current.include ?? []).map(rule => rule.email?.email?.toLowerCase()).sort();
    if (current.decision !== "allow" || JSON.stringify(currentEmails) !== JSON.stringify(emails)) {
      await request(`${path}/${current.id}`, "PUT", policy);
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
