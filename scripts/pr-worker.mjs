import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import base from '../wrangler.json' with { type: 'json' };
import {
  accountRequest,
  findAccessApp,
  listAccessApps,
  previewDomain,
  protectPreviews,
  removeAccessApp,
  zoneRequest,
} from './configure-cloudflare.mjs';
import { wrangler } from './deploy-workers.mjs';
import { retryAfterMs } from './deployment-api.mjs';

const nativePreviews = `/workers/workers/${base.env.production.name}/previews`;
const stagedFingerprints = new Map();

async function settle(promises) {
  const results = await Promise.allSettled(promises);
  const failure = results.find((result) => result.status === 'rejected');
  if (failure) throw failure.reason;
  return results.map((result) => result.value);
}

class PublicPreviewError extends Error {}
class UnexpectedPreviewUrlError extends Error {}
class PreviewPublicationError extends Error {
  constructor(message, cause, publication, identified = false) {
    super(message, { cause });
    this.publication = publication;
    this.identified = identified;
  }
}

function preview(number) {
  if (!/^[1-9]\d*$/.test(number) || !Number.isSafeInteger(Number(number))) {
    throw new Error('Expected a positive decimal PR number.');
  }
  return {
    worker: `caden-portfolio-pr-${number}`,
    host: `pr-${number}-preview.rothzeid.com`,
    appName: `Caden portfolio (PR ${number})`,
  };
}

async function workerDomain({ host, worker }) {
  // A hostname attached elsewhere or a Worker serving another domain needs manual review.
  const [atHost, onWorker] = await Promise.all([
    accountRequest(`/workers/domains?hostname=${host}`),
    accountRequest(`/workers/domains?service=${worker}`),
  ]);
  for (const { result, result_info } of [atHost, onWorker]) {
    if (
      result.length > 1 ||
      result_info?.total_pages > 1 ||
      result.some(
        (d) =>
          !d.id || d.hostname !== host || d.service !== worker || d.environment !== 'production',
      )
    ) {
      throw new Error(`Conflicting Worker custom domain for ${host}.`);
    }
  }
  if (
    atHost.result[0]?.id !== onWorker.result[0]?.id ||
    atHost.result[0]?.zone_id !== onWorker.result[0]?.zone_id
  ) {
    throw new Error(`Worker domain is changing for ${host}. Retry after Cloudflare has settled.`);
  }
  return atHost.result[0];
}

function validId(value) {
  return typeof value === 'string' && /^[a-z0-9-]+$/i.test(value);
}

function urlList(value) {
  return Array.isArray(value) && value.every((url) => typeof url === 'string');
}

async function readPreviewOutput(path, name) {
  const records = (await readFile(path, 'utf8'))
    .trim()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line));
  const previews = records.filter((record) => record?.type === 'preview');
  const record = previews[0];
  if (
    previews.length !== 1 ||
    record.version !== 1 ||
    record.worker_name !== base.env.production.name ||
    record.preview_name !== name ||
    !validId(record.preview_id) ||
    record.preview_id === name ||
    !validId(record.deployment_id) ||
    !urlList(record.preview_urls) ||
    !urlList(record.deployment_urls)
  ) {
    throw new Error('Expected one Wrangler preview record for the selected Worker and PR.');
  }
  return {
    preview: { id: record.preview_id, name, urls: record.preview_urls },
    deployment: { id: record.deployment_id, urls: record.deployment_urls },
  };
}

export async function publishPreview(
  directory,
  number,
  execute = execFileSync,
  { contentHash } = {},
) {
  preview(number);
  const name = `pr-${number}`;
  const fingerprint = contentHash ?? stagedFingerprints.get(resolve(directory));
  const tag = fingerprint ? `${fingerprint}-${randomUUID()}` : randomUUID();
  const outputDirectory = await mkdtemp(join(resolve(directory), '.wrangler-output-'));
  try {
    const outputPath = join(outputDirectory, 'preview.jsonl');
    let commandError;
    try {
      execute(
        process.execPath,
        [
          wrangler,
          'preview',
          '--name',
          name,
          '--tag',
          tag,
          '--ignore-base-config',
          '--json',
          '--config',
          'wrangler.json',
        ],
        {
          cwd: directory,
          // Hiding the banner also skips Wrangler's npm update check.
          env: {
            WRANGLER_HIDE_BANNER: 'true',
            ...process.env,
            WRANGLER_OUTPUT_FILE_PATH: outputPath,
          },
          // Asset progress and the human-facing JSON both appear on stdout.
          stdio: ['ignore', 'ignore', 'inherit'],
        },
      );
    } catch (error) {
      commandError = error;
    }

    let publication;
    let outputError;
    try {
      publication = await readPreviewOutput(outputPath, name);
    } catch (error) {
      outputError = error;
    }
    if (publication && !commandError) return publication;

    const message = commandError
      ? `Wrangler preview exited unsuccessfully for ${name}.`
      : `Wrangler preview did not write a valid structured result for ${name}.`;
    if (publication) {
      throw new PreviewPublicationError(message, commandError, publication, true);
    }

    // A failed response or missing file can follow the deployment POST. Use its unique tag
    // to distinguish this invocation from the preflight deployment or a concurrent writer.
    let observed;
    try {
      observed = await findPreviewPublication(name, tag);
    } catch (error) {
      throw new Error(
        `${message} Could not check Cloudflare for deployment tag ${tag}. Inspect ${name} before retrying.`,
        { cause: error },
      );
    }
    const identified = observed?.deployment.annotations?.['workers/tag'] === tag;
    const detail = identified
      ? message
      : `${message} Cloudflare did not report the deployment tagged ${tag} as latest. Inspect ${name} before retrying.`;
    throw new PreviewPublicationError(detail, commandError ?? outputError, observed, identified);
  } finally {
    await rm(outputDirectory, { recursive: true, force: true });
  }
}

export async function verifyPreviewUrls(
  number,
  publication,
  verify,
  { probeIncomplete = false } = {},
) {
  const expected = `https://pr-${number}.${previewDomain}`;
  const stableUrls = publication?.preview?.urls ?? [];
  const deploymentUrls = publication?.deployment?.urls ?? [];
  const deploymentUrl = new RegExp(
    `^https://(?!pr-\\d+\\.)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.${previewDomain.replaceAll('.', '\\.')}/?$`,
  );
  const invalidShape = !Array.isArray(stableUrls) || !Array.isArray(deploymentUrls);
  const unexpectedStable = invalidShape
    ? []
    : stableUrls.filter((url) => url !== expected && url !== `${expected}/`);
  const unexpectedDeployment = invalidShape
    ? []
    : deploymentUrls.filter((url) => typeof url !== 'string' || !deploymentUrl.test(url));
  if (invalidShape || unexpectedStable.length || unexpectedDeployment.length) {
    const details = [];
    if (invalidShape) details.push('URL list is not an array');
    if (unexpectedStable.length) details.push(`preview: ${unexpectedStable.join(', ')}`);
    if (unexpectedDeployment.length) details.push(`deployment: ${unexpectedDeployment.join(', ')}`);
    throw new UnexpectedPreviewUrlError(
      `An unexpected preview URL is enabled (${details.join('; ')}). Keeping the legacy preview.`,
    );
  }
  const complete = stableUrls.length > 0 && deploymentUrls.length > 0;
  if (complete || probeIncomplete) await verify([expected, ...new Set(deploymentUrls)]);
  if (!complete) {
    throw new Error('Preview URLs are not ready. Retry after domain provisioning.');
  }
}

export async function waitForProtectedPreview(urls, { fetcher = fetch, wait = delay } = {}) {
  if (!urls?.length) throw new Error('Wrangler did not report a private preview URL.');
  for (let attempt = 0; attempt < 5; attempt++) {
    const results = await Promise.allSettled(
      urls.map(async (url) => {
        let response;
        try {
          response = await fetcher(url, {
            method: 'HEAD',
            redirect: 'manual',
            signal: AbortSignal.timeout(5_000),
          });
        } catch {
          return { pending: true };
        }
        const destination = URL.parse(response.headers.get('Location') ?? '');
        const host = new URL(url).hostname;
        const protectedHost =
          response.status === 302 &&
          response.headers.has('CF-Ray') &&
          destination?.protocol === 'https:' &&
          destination.hostname.endsWith('.cloudflareaccess.com') &&
          destination.pathname === `/cdn-cgi/access/login/${host}`;
        if (protectedHost) return { pending: false };
        if (response.ok)
          throw new PublicPreviewError(
            `Preview did not require Access sign-in at ${host}. Keeping the legacy preview.`,
          );
        return {
          pending: true,
          retryAfter: retryAfterMs(response.headers.get('Retry-After')) ?? 0,
        };
      }),
    );
    const failures = results.filter((result) => result.status === 'rejected');
    if (failures.length) {
      const exposure = failures.find(({ reason }) => reason instanceof PublicPreviewError);
      throw (exposure ?? failures[0]).reason;
    }
    const checks = results
      .filter((result) => result.status === 'fulfilled')
      .map(({ value }) => value);
    if (checks.every((check) => !check.pending)) return;
    const pause = Math.max(1000 * 2 ** attempt, ...checks.map((check) => check.retryAfter ?? 0));
    if (attempt === 4 || pause > 10_000) break;
    await wait(pause);
  }
  throw new Error(
    'Preview URL is not ready or Access protection could not be confirmed. Keeping the legacy preview; retry after domain provisioning.',
  );
}

async function inspectPreviewEnvironment(name) {
  const worker = base.env.production.name;
  const [{ result: subdomain }, atHost, onWorker, apps, existing] = await settle([
    accountRequest(`/workers/scripts/${worker}/subdomain`),
    accountRequest(`/workers/domains?hostname=${previewDomain}`),
    accountRequest(`/workers/domains?service=${worker}`),
    listAccessApps(),
    nativePreview(name),
  ]);
  if (subdomain.enabled !== false || subdomain.previews_enabled !== false) {
    throw new Error('Disable workers.dev and version URLs before publishing private previews.');
  }
  const productionHost = base.env.production.routes[0].pattern;
  const production = onWorker.result.find((d) => d.hostname === productionHost);
  if (
    !production?.zone_id ||
    production.service !== worker ||
    production.previews_enabled !== false ||
    onWorker.result_info?.total_pages > 1 ||
    atHost.result_info?.total_pages > 1 ||
    atHost.result.length > 1 ||
    onWorker.result.some((d) => d.hostname !== productionHost && d.hostname !== previewDomain) ||
    atHost.result.some(
      (d) => d.service !== worker || d.hostname !== previewDomain || d.enabled !== false,
    )
  ) {
    throw new Error('Conflicting Worker preview domains. Production routing was not changed.');
  }
  const configureDomain = async () => {
    await protectPreviews(apps);
    if (atHost.result[0]?.previews_enabled !== true) {
      // Attach only the preview hostname; never upload or deploy a production version.
      await accountRequest('/workers/domains', 'PUT', {
        hostname: previewDomain,
        service: worker,
        zone_id: production.zone_id,
        environment: 'production',
        enabled: false,
        previews_enabled: true,
      });
    }
  };
  const [, latest] = await settle([
    configureDomain(),
    existing ? latestPreviewDeployment(name) : undefined,
  ]);
  return { apps, existing, latest };
}

async function nativePreview(identifier) {
  try {
    return (await accountRequest(`${nativePreviews}/${encodeURIComponent(identifier)}`)).result;
  } catch (error) {
    if (error.status !== 404 || !error.codes?.includes(10025)) throw error;
  }
}

async function latestPreviewDeployment(identifier) {
  try {
    return (
      await accountRequest(`${nativePreviews}/${encodeURIComponent(identifier)}/deployments/latest`)
    ).result;
  } catch (error) {
    if (error.status !== 404 || !error.codes?.includes(10222)) throw error;
  }
}

async function findPreviewPublication(name, tag) {
  let observed;
  for (const pause of [0, 250, 500]) {
    if (pause) await delay(pause);
    const preview = await nativePreview(name);
    if (!preview) continue;
    if (preview.name !== name || !validId(preview.id) || preview.id === name) {
      throw new Error('Cloudflare returned an unexpected named Preview.');
    }
    const deployment = await latestPreviewDeployment(preview.id);
    if (!deployment) continue;
    if (!validId(deployment.id)) throw new Error('Cloudflare returned an invalid deployment ID.');
    observed = { preview, deployment };
    if (deployment.annotations?.['workers/tag'] === tag) break;
  }
  return observed;
}

async function removeNativePreview(identifier) {
  try {
    await accountRequest(`${nativePreviews}/${encodeURIComponent(identifier)}`, 'DELETE');
  } catch (error) {
    if (error.status !== 404 || !error.codes?.includes(10025)) throw error;
  }
}

async function withdrawPublishedPreview(number, publication) {
  const previewId = publication?.preview?.id;
  const deploymentId = publication?.deployment?.id;
  const name = `pr-${number}`;
  if (!validId(previewId) || previewId === name || !validId(deploymentId)) {
    throw new Error('Wrangler did not identify the published preview and deployment.');
  }
  const [current, latest] = await Promise.all([
    nativePreview(name),
    latestPreviewDeployment(previewId),
  ]);
  if (current?.id !== previewId || current.name !== name || latest?.id !== deploymentId) {
    throw new Error('The named preview or latest deployment changed after publication.');
  }
  // Cloudflare deletes a Preview and its deployments together. It has no conditional delete.
  await removeNativePreview(previewId);
}

async function publishAndVerify(directory, number, publish, verify, withdrawOnExposure) {
  let publication;
  let failure;
  try {
    publication = await publish(directory, number);
  } catch (error) {
    if (!(error instanceof PreviewPublicationError) || !error.publication) throw error;
    publication = error.publication;
    failure = error;
  }

  try {
    await verifyPreviewUrls(number, publication, verify, { probeIncomplete: true });
  } catch (error) {
    const message = failure ? `${failure.message} ${error.message}` : error.message;
    if (
      withdrawOnExposure &&
      (!failure || failure.identified) &&
      (error instanceof PublicPreviewError || error instanceof UnexpectedPreviewUrlError)
    ) {
      const name = `pr-${number}`;
      try {
        await withdrawPublishedPreview(number, publication);
      } catch (withdrawalError) {
        throw new Error(`${message} Could not withdraw ${name}: ${withdrawalError.message}`, {
          cause: withdrawalError,
        });
      }
      throw new Error(`${message} Withdrew ${name} and its deployments.`, { cause: error });
    }
    if (failure) throw new Error(message, { cause: error });
    throw error;
  }
  if (failure) throw failure;
}

async function stagePreview(directory, options = {}) {
  // Lazy so PR cleanup can run without installed packages (deployment-assets needs parse5).
  const { copyAssets, extractGitAssets, stagedFingerprint, writeAssetHeaders } =
    await import('./deployment-assets.mjs');
  const assetsDirectory = join(directory, 'assets');
  let inventory;
  if (options.tree) {
    inventory = await extractGitAssets(options.tree, assetsDirectory, options.cwd);
  } else if (options.source) {
    inventory = await copyAssets(options.source, assetsDirectory);
  } else {
    // Use only trusted placeholder bytes to provision the first PR and deployment hostnames.
    await mkdir(assetsDirectory, { recursive: true });
    await writeFile(
      join(assetsDirectory, 'index.html'),
      '<!doctype html><title>Preview setup</title>',
    );
    inventory = [{ path: 'index.html' }];
  }
  await writeAssetHeaders(assetsDirectory, inventory);
  await writeFile(
    join(directory, 'wrangler.json'),
    JSON.stringify({
      name: base.env.production.name,
      compatibility_date: base.compatibility_date,
      workers_dev: false,
      preview_urls: false,
      // PR previews never load analytics, so they stay assets-only without the proxy Worker.
      assets: { directory: './assets', not_found_handling: base.assets.not_found_handling },
      previews: {},
    }),
  );
  return options.source || options.tree ? stagedFingerprint(directory, inventory) : undefined;
}

async function deployStagedPreview(number, staging, publish, verify) {
  preview(number);
  const directory = await mkdtemp(join(tmpdir(), 'portfolio-pr-'));
  const resolvedDirectory = resolve(directory);
  try {
    // Validate and stage untrusted assets before any Cloudflare call.
    const contentHash = await stagePreview(directory, staging);
    if (contentHash) stagedFingerprints.set(resolvedDirectory, contentHash);
    const name = `pr-${number}`;
    const { apps, existing, latest } = await inspectPreviewEnvironment(name);
    if (latest) {
      await verifyPreviewUrls(number, { preview: existing, deployment: latest }, verify);
    } else {
      const placeholder = join(directory, 'placeholder');
      await stagePreview(placeholder);
      await publishAndVerify(placeholder, number, publish, verify, false);
    }
    const tag = latest?.annotations?.['workers/tag'];
    const upToDate =
      typeof contentHash === 'string' &&
      typeof tag === 'string' &&
      tag.startsWith(`${contentHash}-`);
    if (!upToDate) {
      await publishAndVerify(directory, number, publish, verify, true);
    }
    // Only retire the old PR Worker after publication and the anonymous Access check.
    await deleteLegacyPreview(number, apps);
    console.log(
      upToDate
        ? `Preview PR ${number} is already up to date at https://pr-${number}.${previewDomain}`
        : `Deployed PR ${number} to https://pr-${number}.${previewDomain}`,
    );
  } finally {
    stagedFingerprints.delete(resolvedDirectory);
    await rm(directory, { recursive: true, force: true });
  }
}

export async function deployPreview(
  number,
  source,
  publish = publishPreview,
  verify = waitForProtectedPreview,
) {
  await deployStagedPreview(number, { source }, publish, verify);
}

export async function deployPreviewTree(
  number,
  tree,
  { cwd, publish = publishPreview, verify = waitForProtectedPreview } = {},
) {
  await deployStagedPreview(number, { tree, cwd }, publish, verify);
}

export async function deletePreview(number) {
  preview(number);
  await removeNativePreview(`pr-${number}`);
  // The shared preview domain and wildcard Access app must survive other PRs closing.
  await deleteLegacyPreview(number);
}

async function legacyWorkerRequest(worker, method) {
  const path = `/workers/services/${worker}${method === 'DELETE' ? '?force=false' : ''}`;
  try {
    await accountRequest(path, method);
    return true;
  } catch (error) {
    // These are the Worker-not-found codes recognized by Wrangler.
    if (error.status !== 404 || !error.codes?.some((code) => code === 10007 || code === 10090))
      throw error;
    return false;
  }
}

export async function deleteLegacyPreview(number, apps) {
  const target = preview(number);
  const [domain, app] = await settle([
    workerDomain(target),
    findAccessApp(target.host, target.appName, apps),
  ]);
  if (domain) {
    if (!validId(domain.zone_id)) throw new Error(`Missing zone for ${target.host}.`);
    const { result, result_info } = await zoneRequest(domain.zone_id, '/workers/routes');
    if (
      !Array.isArray(result) ||
      result_info?.total_pages > 1 ||
      result_info?.total_count > result.length
    ) {
      throw new Error(`Could not inspect Worker Routes in the zone for ${target.host}.`);
    }
    if (result.some((route) => route?.script === target.worker)) {
      throw new Error(`A Worker Route also uses ${target.worker}. Review it before cleanup.`);
    }

    // Wrangler deletes the service with the custom domain still attached. Keep the
    // ownership evidence and Access app in place if service deletion fails.
    await legacyWorkerRequest(target.worker, 'DELETE');
    const remaining = await workerDomain(target);
    if (remaining) {
      if (remaining.id !== domain.id || remaining.zone_id !== domain.zone_id) {
        throw new Error(`Worker domain changed during cleanup for ${target.host}.`);
      }
      await accountRequest(`/workers/domains/${encodeURIComponent(remaining.id)}`, 'DELETE');
    }
  } else if (await legacyWorkerRequest(target.worker, 'GET')) {
    throw new Error(
      `The legacy Worker ${target.worker} still exists without its verified custom domain. Review the Worker before cleanup.`,
    );
  }
  if (app) await removeAccessApp(app.id);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [action, number, target, ...extra] = process.argv.slice(2);
  try {
    if (action === 'deploy' && target && !extra.length) await deployPreview(number, target);
    else if (action === 'deploy-tree' && target && !extra.length)
      await deployPreviewTree(number, target);
    else if (action === 'delete' && number && !target) await deletePreview(number);
    else
      throw new Error(
        'Usage: node scripts/pr-worker.mjs deploy PR_NUMBER ASSETS_DIR | deploy-tree PR_NUMBER TREE_OID | delete PR_NUMBER',
      );
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
