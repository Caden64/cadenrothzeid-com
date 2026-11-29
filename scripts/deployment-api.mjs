import { setTimeout as delay } from 'node:timers/promises';

const retryableMethods = new Set(['GET', 'HEAD', 'PUT', 'DELETE']);
const attempts = 4;
const maxWait = 10_000;

export function retryAfterMs(value, now = Date.now()) {
  if (!value) return null;
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000;
  const date = Date.parse(trimmed);
  return Number.isFinite(date) ? Math.max(0, date - now) : null;
}

export async function requestJson(
  url,
  options,
  { service, path, requireSuccess = false, wait = delay, fetcher = fetch },
) {
  const method = options.method ?? 'GET';
  for (let attempt = 1; ; attempt++) {
    const backoff = 250 * 2 ** (attempt - 1);
    let response;
    let raw;
    let pause;
    try {
      response = await fetcher(url, {
        ...options,
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      });
      // A 429 is a refusal to run the request. Other failures could have applied it.
      const retryable =
        response.status === 429 || (response.status >= 500 && retryableMethods.has(method));
      const retryDelay = retryAfterMs(response.headers.get('Retry-After')) ?? backoff;
      if (attempt < attempts && retryable && retryDelay <= maxWait) {
        await response.body?.cancel().catch(() => {});
        pause = retryDelay;
      } else {
        raw = await response.text();
      }
    } catch (error) {
      if (!(error instanceof TypeError || ['TimeoutError', 'AbortError'].includes(error?.name))) {
        throw error;
      }
      if (attempt === attempts || !retryableMethods.has(method)) {
        throw new Error(`${service} ${method} ${path} failed: ${error.message}`, { cause: error });
      }
      pause = backoff;
    }
    if (pause !== undefined) {
      await wait(pause);
      continue;
    }
    if (!raw && response.ok && (response.status === 204 || method === 'DELETE')) return;
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      throw Object.assign(
        new Error(
          `${service} ${method} ${path} failed (${response.status}): expected a JSON response.`,
        ),
        {
          status: response.status,
          codes: [],
        },
      );
    }
    if (!response.ok || (requireSuccess && data?.success !== true)) {
      const errors = Array.isArray(data?.errors) ? data.errors : [];
      const message =
        errors
          .map((error) => error?.message)
          .filter(Boolean)
          .join(', ') ||
        response.statusText ||
        'Request failed.';
      throw Object.assign(
        new Error(`${service} ${method} ${path} failed (${response.status}): ${message}`),
        {
          status: response.status,
          codes: errors.map((error) => error?.code),
        },
      );
    }
    return data;
  }
}
