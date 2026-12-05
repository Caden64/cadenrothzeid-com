import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import {
  assetLimits,
  extractGitAssets,
  inspectAssets,
  writeAssetHeaders,
} from '../scripts/deployment-assets.mjs';
import { requestJson, retryAfterMs } from '../scripts/deployment-api.mjs';
import { waitForProtectedPreview } from '../scripts/pr-worker.mjs';

const serviceUrl = 'https://api.invalid/resource';
const service = { service: 'Test API', path: '/resource', requireSuccess: true };

async function scratch(t) {
  const dir = await mkdtemp(join(tmpdir(), 'portfolio-infra-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function gitIn(directory, args, input) {
  return new Promise((resolve, reject) => {
    const child = spawn('git', args, {
      cwd: directory,
      stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const stdout = [];
    const stderr = [];
    child.stdout.on('data', (chunk) => stdout.push(chunk));
    child.stderr.on('data', (chunk) => stderr.push(chunk));
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve(Buffer.concat(stdout).toString('utf8').trim());
      else reject(new Error(`git ${args.join(' ')} exited ${code}: ${Buffer.concat(stderr)}`));
    });
    if (input !== undefined) child.stdin.end(input);
  });
}

// The extractor normally runs from the workflow checkout. Use an isolated Git repository.
function extractGitAssetsFrom(tree, output, directory) {
  return extractGitAssets(tree, join(directory, output), directory);
}

describe('infrastructure', { concurrency: true }, () => {
  test('API requests retry throttling and rate-limited server errors before reading success', async () => {
    const pauses = [];
    const responses = [
      new Response('busy', { status: 429, headers: { 'Retry-After': '2' } }),
      new Response('gateway', { status: 503 }),
      Response.json({ success: true, result: 'updated' }),
    ];
    const result = await requestJson(
      serviceUrl,
      { method: 'PUT' },
      {
        ...service,
        wait: async (pause) => pauses.push(pause),
        fetcher: async (_url, options) => {
          assert.equal(options.method, 'PUT');
          assert.equal(options.redirect, 'error');
          return responses.shift();
        },
      },
    );
    assert.equal(result.result, 'updated');
    assert.deepEqual(pauses, [2000, 500]);
  });

  test('API retries stop at the attempt bound and preserve a non-JSON response status', async () => {
    let attempts = 0;
    const pauses = [];
    await assert.rejects(
      requestJson(
        serviceUrl,
        {},
        {
          ...service,
          fetcher: async () => {
            attempts++;
            return new Response('<h1>unavailable</h1>', { status: 502 });
          },
          wait: async (pause) => pauses.push(pause),
        },
      ),
      { message: /Test API GET \/resource failed \(502\): expected a JSON response/, status: 502 },
    );
    assert.equal(attempts, 4);
    assert.deepEqual(pauses, [250, 500, 1000]);
  });

  test('API avoids repeating ambiguous writes and retries only within its delay limit', async () => {
    for (const [method, response] of [
      ['POST', new Response('gateway', { status: 503 })],
      ['GET', new Response('limited', { status: 429, headers: { 'Retry-After': '60' } })],
    ]) {
      let attempts = 0;
      await assert.rejects(
        requestJson(
          serviceUrl,
          { method },
          {
            ...service,
            wait: () => assert.fail('Unexpected retry'),
            fetcher: async () => {
              attempts++;
              return response;
            },
          },
        ),
        { status: response.status },
      );
      assert.equal(attempts, 1);
    }
    const now = Date.UTC(2026, 10, 29, 12, 30, 0);
    assert.equal(retryAfterMs('Sun, 29 Nov 2026 12:30:02 GMT', now), 2000);
    assert.equal(retryAfterMs('Sun, 29 Nov 2026 12:29:59 GMT', now), 0);
    assert.equal(retryAfterMs('invalid', now), null);
  });

  test('API retries request and response-body network failures for retry-safe methods', async () => {
    for (const method of ['GET', 'PUT', 'DELETE']) {
      const pauses = [];
      let requests = 0;
      const result = await requestJson(
        serviceUrl,
        { method },
        {
          ...service,
          wait: async (pause) => pauses.push(pause),
          fetcher: async () => {
            requests++;
            if (requests === 1) throw new TypeError('fetch failed');
            if (requests === 2) throw new DOMException('timed out', 'TimeoutError');
            if (requests === 3) {
              return new Response(
                new ReadableStream({
                  start(controller) {
                    controller.error(new TypeError('terminated'));
                  },
                }),
              );
            }
            return Response.json({ success: true });
          },
        },
      );
      assert.equal(result.success, true);
      assert.deepEqual(pauses, [250, 500, 1000]);
    }
  });

  test('API caps retries for network errors and does not replay ambiguous POST or PATCH', async () => {
    for (const [method, expectedAttempts] of [
      ['GET', 4],
      ['POST', 1],
      ['PATCH', 1],
    ]) {
      let requests = 0;
      await assert.rejects(
        requestJson(
          serviceUrl,
          { method },
          {
            ...service,
            fetcher: async () => {
              requests++;
              throw new DOMException('timed out', 'TimeoutError');
            },
            wait: async () => {},
          },
        ),
        { message: `Test API ${method} /resource failed: timed out` },
      );
      assert.equal(requests, expectedAttempts);
    }
  });

  test('preview readiness retries and confirms the expected anonymous Access challenge', async () => {
    const url = 'https://pr-3.previews.rothzeid.com';
    const pauses = [];
    const checks = [
      new Response(null, { status: 503, headers: { 'Retry-After': '3' } }),
      new Response(null, {
        status: 302,
        headers: {
          Location:
            'https://team.cloudflareaccess.com/cdn-cgi/access/login/pr-3.previews.rothzeid.com',
          'CF-Ray': 'abc',
        },
      }),
    ];
    await waitForProtectedPreview([url], {
      fetcher: async (checked, options) => {
        assert.equal(checked, url);
        assert.equal(options.method, 'HEAD');
        assert.equal(options.redirect, 'manual');
        return checks.shift();
      },
      wait: async (pause) => pauses.push(pause),
    });
    assert.deepEqual(pauses, [3000]);
  });

  test('preview readiness stops after five attempts if an unrelated edge page is returned', async () => {
    let checks = 0;
    const url = 'https://pr-3.previews.rothzeid.com';
    await assert.rejects(
      waitForProtectedPreview([url], {
        fetcher: async () => {
          checks++;
          return new Response(null, {
            status: 302,
            headers: { Location: 'https://example.com/login' },
          });
        },
        wait: async () => {},
      }),
      /Access protection could not be confirmed/,
    );
    assert.equal(checks, 5);
  });

  test('oversized Git blobs and control files are rejected before any preview files are extracted', async (t) => {
    const directory = await scratch(t);
    const largePath = join(directory, 'too-large.webp');
    await Promise.all([
      gitIn(directory, ['init', '--bare', '-q', '--template=']),
      writeFile(join(directory, 'index.html'), 'portfolio'),
      writeFile(largePath, '').then(() => truncate(largePath, assetLimits.fileBytes + 1)),
      writeFile(join(directory, '_headers'), 'untrusted control file'),
    ]);
    const [indexOid, largeOid, headersOid] = (
      await gitIn(
        directory,
        ['-c', 'core.compression=0', 'hash-object', '-w', '--no-filters', '--stdin-paths'],
        'index.html\ntoo-large.webp\n_headers\n',
      )
    ).split(/\r?\n/);
    const [largeTree, controlTree] = (
      await gitIn(
        directory,
        ['mktree', '--batch'],
        [
          `100644 blob ${indexOid}\tindex.html`,
          `100644 blob ${largeOid}\ttoo-large.webp`,
          '',
          `100644 blob ${indexOid}\tindex.html`,
          `100644 blob ${headersOid}\t_headers`,
          '',
        ].join('\n'),
      )
    ).split(/\r?\n/);
    await assert.rejects(
      extractGitAssetsFrom(largeTree, 'preview', directory),
      /10 MiB file limit/,
    );
    await assert.rejects(access(join(directory, 'preview')), { code: 'ENOENT' });
    await assert.rejects(extractGitAssetsFrom(controlTree, 'preview', directory), /control file/);
    await assert.rejects(access(join(directory, 'preview')), { code: 'ENOENT' });
  });

  test('Git extraction preserves file bytes and permits only the deployed security.txt hidden path', async (t) => {
    const directory = await scratch(t);
    const payload = Buffer.from([0, 255, 13, 10, 7]);
    await Promise.all([
      gitIn(directory, ['init', '--bare', '-q', '--template=']),
      mkdir(join(directory, '.well-known')).then(() =>
        Promise.all([
          writeFile(join(directory, '.well-known/security.txt'), 'contact'),
          writeFile(join(directory, '.well-known/other.txt'), 'unexpected'),
        ]),
      ),
      writeFile(join(directory, 'index.html'), payload),
    ]);
    const [indexOid, securityOid, otherOid] = (
      await gitIn(
        directory,
        ['hash-object', '-w', '--no-filters', '--stdin-paths'],
        'index.html\n.well-known/security.txt\n.well-known/other.txt\n',
      )
    ).split(/\r?\n/);
    const [validWellKnown, invalidWellKnown] = (
      await gitIn(
        directory,
        ['mktree', '--batch'],
        [
          `100644 blob ${securityOid}\tsecurity.txt`,
          '',
          `100644 blob ${securityOid}\tsecurity.txt`,
          `100644 blob ${otherOid}\tother.txt`,
          '',
        ].join('\n'),
      )
    ).split(/\r?\n/);
    const [validTree, invalidTree] = (
      await gitIn(
        directory,
        ['mktree', '--batch'],
        [
          `100644 blob ${indexOid}\tindex.html`,
          `040000 tree ${validWellKnown}\t.well-known`,
          '',
          `100644 blob ${indexOid}\tindex.html`,
          `040000 tree ${invalidWellKnown}\t.well-known`,
          '',
        ].join('\n'),
      )
    ).split(/\r?\n/);
    await extractGitAssetsFrom(validTree, 'preview', directory);
    const [extractedPayload, extractedSecurity] = await Promise.all([
      readFile(join(directory, 'preview/index.html')),
      readFile(join(directory, 'preview/.well-known/security.txt'), 'utf8'),
    ]);
    assert.deepEqual(extractedPayload, payload);
    assert.equal(extractedSecurity, 'contact');
    await assert.rejects(
      extractGitAssetsFrom(invalidTree, 'preview-again', directory),
      /control file/,
    );
  });

  test('static staging limits the number of assets', async (t) => {
    const directory = await scratch(t);
    await Promise.all([
      writeFile(join(directory, 'index.html'), ''),
      ...Array.from({ length: assetLimits.files }, (_, index) =>
        writeFile(join(directory, `asset-${index}.txt`), ''),
      ),
    ]);
    await assert.rejects(inspectAssets(directory), /500 file/);
  });

  test('static staging combines file sizes before allowing a copy', async (t) => {
    const directory = await scratch(t);
    const count = Math.floor(assetLimits.totalBytes / assetLimits.fileBytes) + 1;
    await Promise.all([
      writeFile(join(directory, 'index.html'), ''),
      ...Array.from({ length: count }, async (_, index) => {
        const path = join(directory, `asset-${index}.webp`);
        await writeFile(path, '');
        await truncate(path, assetLimits.fileBytes);
      }),
    ]);
    await assert.rejects(inspectAssets(directory), /64 MiB total limit/);
  });

  test('trusted headers support existing inline code, require revalidation by default, and isolate preview analytics', async (t) => {
    const script = 'import "/_astro/page.Q1w2e3r4.js";';
    const style = 'body { color: red }';
    const hash = (value) => `'sha256-${createHash('sha256').update(value).digest('base64')}'`;
    await Promise.all(
      [
        [false, false],
        [true, false],
        [true, true],
      ].map(async ([production, publicProduction]) => {
        const directory = await scratch(t);
        await mkdir(join(directory, '_astro'));
        await Promise.all([
          writeFile(join(directory, '_astro/page.Q1w2e3r4.js'), ''),
          writeFile(join(directory, '_astro/plain.js'), ''),
          writeFile(join(directory, 'projects.json'), '[]'),
          writeFile(
            join(directory, 'index.html'),
            `<script type="module">${script}</script><style>${style}</style>`,
          ),
        ]);
        await writeAssetHeaders(directory, await inspectAssets(directory), {
          production,
          publicProduction,
        });
        const headers = await readFile(join(directory, '_headers'), 'utf8');
        assert.ok(headers.includes(hash(script)));
        assert.ok(headers.includes(hash(style)));
        assert.ok(headers.includes("frame-ancestors 'none'"));
        assert.equal(headers.includes('noindex, nofollow'), !production);
        // PostHog traffic goes through the same-origin proxy, so no environment allows its hosts.
        assert.doesNotMatch(headers, /posthog/);
        assert.equal(headers.includes('Cache-Control: private, no-store'), !publicProduction);
        assert.equal(
          headers.includes(
            '/_astro/page.Q1w2e3r4.js\n  Cache-Control: public, max-age=31536000, immutable',
          ),
          publicProduction,
        );
        assert.doesNotMatch(headers, /\/_astro\/plain\.js|\/projects\.json/);
      }),
    );
  });
});
