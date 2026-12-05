import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { satteri } from '@astrojs/markdown-satteri';
import { chromium } from '@playwright/test';
import sharp from 'sharp';
import config from '../astro.config.mjs';
import { htmlElements, inspectAssets, writeAssetHeaders } from '../scripts/deployment-assets.mjs';

const run = promisify(execFile);
const repository = fileURLToPath(new URL('..', import.meta.url));
const draftSlug = 'fixture-private-draft';
const draftAlias = 'fixture-private-alias';
const draftText = 'Only the development server should render this fixture.';
const draftArtwork = 'fixture-private-artwork-unique';
const draftReferenceArtwork = 'fixture-private-reference-artwork-unique';
const sharedArtwork = 'fixture-shared-artwork';
const referenceArtwork = 'fixture-reference-artwork-unique';
const publicArtwork = 'fixture-public-artwork.png';
const publicArtworkHref = `/${publicArtwork}?download=100%25`;
const publishedSlug = 'fixture-published';

async function checkImageDimensions(bytes, expected) {
  const { width, height } = await sharp(bytes).metadata();
  assert.deepEqual([width, height], expected);
}

function artworkPath(html, alt) {
  for (const element of htmlElements(html)) {
    if (element.tagName !== 'img') continue;
    const attrs = new Map(element.attrs.map(({ name, value }) => [name, value]));
    if (attrs.get('alt') === alt) return attrs.get('src');
  }
}

test('Markdown image references with query strings or fragments use native URLs', async () => {
  const options = { syntaxHighlight: false };
  const native = await satteri().createRenderer(options);
  const configured = await config.markdown.processor.createRenderer(options);

  for (const [url, expected] of [
    ['./artwork.png?v=1', './artwork.png?v=1'],
    ['./artwork.png#view', './artwork.png#view'],
    ['./artwork.png?download=100%', './artwork.png?download=100%25'],
  ]) {
    const markdown = `![Artwork][image]\n\n[image]: ${url}\n`;
    const { code } = await configured.render(markdown);
    assert.doesNotMatch(code, /__ASTRO_IMAGE_/);
    assert.equal(code, (await native.render(markdown)).code);
    assert.equal(artworkPath(code, 'Artwork'), expected);
  }
});

async function createFixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'portfolio-markdown-'));
  const modules = join(root, 'node_modules');
  t.after(async () => {
    await unlink(modules).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    });
    await rm(root, { recursive: true, force: true });
  });

  await Promise.all(
    ['src', 'public', 'assets', 'package.json', 'astro.config.mjs', 'tsconfig.json'].map((name) =>
      cp(join(repository, name), join(root, name), { recursive: true }),
    ),
  );
  await symlink(
    join(repository, 'node_modules'),
    modules,
    process.platform === 'win32' ? 'junction' : 'dir',
  );

  // Share the installed dependencies while keeping build and content caches inside the fixture.
  await writeFile(
    join(root, 'astro.fixture.config.mjs'),
    `
    import config from './astro.config.mjs';
    export default {
      ...config,
      cacheDir: './.cache/astro',
      vite: { ...config.vite, cacheDir: './.cache/vite' },
    };
  `,
  );

  const args = (command) => [
    join(modules, 'astro/bin/astro.mjs'),
    command,
    '--config',
    'astro.fixture.config.mjs',
  ];
  const options = {
    cwd: root,
    env: { ...process.env, ASTRO_TELEMETRY_DISABLED: '1' },
    windowsHide: true,
  };
  return {
    root,
    astro: (command) => run(process.execPath, args(command), { ...options, timeout: 90_000 }),
    dev: () =>
      spawn(process.execPath, [...args('dev'), '--host', '127.0.0.1', '--port', '0'], options),
  };
}

const devStartTimeoutMs = 45_000;
const devRequestTimeoutMs = 45_000;

async function checkDevelopmentPreview(dev) {
  const server = dev();
  const closed = once(server, 'close');
  let output = '';
  server.stderr.setEncoding('utf8').on('data', (chunk) => {
    output += chunk;
  });
  let timeout;
  try {
    const origin = await Promise.race([
      closed.then((code) => {
        throw new Error(`Astro dev closed (${code}). ${output}`);
      }),
      new Promise((resolve) => {
        server.stdout.setEncoding('utf8').on('data', (chunk) => {
          output += chunk;
          const url = output.match(/http:\/\/127\.0\.0\.1:[1-9]\d*/)?.[0];
          if (url) resolve(url);
        });
      }),
      new Promise((_, reject) => {
        timeout = setTimeout(
          () => reject(new Error(`Astro dev did not start. ${output}`)),
          devStartTimeoutMs,
        );
      }),
    ]);
    const response = await fetch(`${origin}/projects/${draftSlug}`, {
      signal: AbortSignal.timeout(devRequestTimeoutMs),
    });
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /Draft preview/);
    assert.ok(html.includes(draftText));
    const published = await fetch(`${origin}/projects/${publishedSlug}`, {
      signal: AbortSignal.timeout(devRequestTimeoutMs),
    });
    assert.equal(published.status, 200);
    const publishedHtml = await published.text();
    const images = [
      [html, 'Private artwork', [19, 13]],
      [html, 'Private reference artwork', [29, 19]],
      [html, 'Shared artwork', [23, 17]],
      [publishedHtml, 'Shared artwork', [23, 17]],
      [publishedHtml, 'Reference artwork', [31, 21]],
    ];
    for (const [markup, alt, dimensions] of images) {
      const image = artworkPath(markup, alt);
      assert.ok(image, `The development page renders "${alt}"`);
      const artwork = await fetch(new URL(image, origin), {
        signal: AbortSignal.timeout(devRequestTimeoutMs),
      });
      assert.equal(artwork.status, 200, alt);
      assert.match(artwork.headers.get('content-type'), /^image\//, alt);
      await checkImageDimensions(Buffer.from(await artwork.arrayBuffer()), dimensions);
    }
    const catalog = await fetch(`${origin}/projects.json`, {
      signal: AbortSignal.timeout(devRequestTimeoutMs),
    });
    assert.doesNotMatch(await catalog.text(), new RegExp(draftSlug));
    const publishedMarkdown = await fetch(`${origin}/projects/${publishedSlug}.md`, {
      signal: AbortSignal.timeout(devRequestTimeoutMs),
    });
    assert.equal(publishedMarkdown.status, 200);
    assert.equal(publishedMarkdown.headers.get('content-type'), 'text/markdown; charset=utf-8');
    const publishedMarkdownBody = await publishedMarkdown.text();
    assert.match(publishedMarkdownBody, /^# Fixture published\n/);
    assert.ok(publishedMarkdownBody.includes('## Fixture heading'));
    const draftMarkdown = await fetch(`${origin}/projects/${draftSlug}.md`, {
      signal: AbortSignal.timeout(devRequestTimeoutMs),
    });
    assert.equal(draftMarkdown.status, 404);
    const llms = await fetch(`${origin}/llms.txt`, {
      signal: AbortSignal.timeout(devRequestTimeoutMs),
    });
    assert.equal(llms.status, 200);
    assert.equal(llms.headers.get('content-type'), 'text/plain; charset=utf-8');
    const llmsBody = await llms.text();
    assert.ok(llmsBody.includes(`https://caden.rothzeid.com/projects/${publishedSlug}.md`));
    assert.doesNotMatch(llmsBody, new RegExp(draftSlug));
    const llmsFull = await fetch(`${origin}/llms-full.txt`, {
      signal: AbortSignal.timeout(devRequestTimeoutMs),
    });
    assert.equal(llmsFull.status, 200);
    assert.equal(llmsFull.headers.get('content-type'), 'text/plain; charset=utf-8');
    const llmsFullBody = await llmsFull.text();
    assert.ok(llmsFullBody.includes('# Fixture published'));
    assert.doesNotMatch(llmsFullBody, new RegExp(draftSlug));
  } finally {
    clearTimeout(timeout);
    server.kill();
    await closed;
  }
}

async function checkMarkdownRendering(output, rendered) {
  await writeAssetHeaders(output, await inspectAssets(output), {
    production: true,
    publicProduction: true,
  });
  const headers = await readFile(join(output, '_headers'), 'utf8');
  const policy = headers.match(/^  Content-Security-Policy: (.+)$/m)?.[1];
  assert.ok(policy);
  assert.doesNotMatch(policy, /'unsafe-inline'/);

  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(30_000);
    const origin = 'http://portfolio-markdown.test';
    const projectUrl = `${origin}/projects/${publishedSlug}`;
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.href === projectUrl) {
        return route.fulfill({
          body: rendered,
          contentType: 'text/html',
          headers: { 'content-security-policy': policy },
        });
      }
      if (url.origin !== origin) return route.abort();
      return route.fulfill({ path: join(output, decodeURIComponent(url.pathname)) });
    });
    await page.addInitScript(() => {
      window.policyViolations = [];
      document.addEventListener('securitypolicyviolation', (event) => {
        window.policyViolations.push(event.effectiveDirective);
      });
    });
    await page.goto(projectUrl);
    const table = page.locator('.post-prose table');
    for (const selector of ['thead th', 'tbody td']) {
      const cells = table.locator(selector);
      const alignments = await cells.evaluateAll((elements) =>
        elements.map((element) => getComputedStyle(element).textAlign),
      );
      assert.deepEqual(alignments, ['left', 'center', 'right']);
    }
    assert.equal(await table.locator('[style]').count(), 0);
    for (const [alt, dimensions] of [
      ['Shared artwork', [23, 17]],
      ['Reference artwork', [31, 21]],
      ['Shared reference', [23, 17]],
      ['Shortcut artwork', [31, 21]],
      ['Public artwork', [31, 21]],
    ]) {
      const image = page.getByAltText(alt, { exact: true });
      await image.scrollIntoViewIfNeeded();
      const size = await image.evaluate(async (element) => {
        await element.decode();
        return [element.naturalWidth, element.naturalHeight];
      });
      assert.deepEqual(size, dimensions, alt);
    }
    assert.equal(
      await page.getByAltText('Reference artwork', { exact: true }).getAttribute('title'),
      'Image title',
    );
    assert.equal(
      await page.getByRole('link', { name: 'Same reference definition' }).getAttribute('href'),
      publicArtworkHref,
    );
    assert.equal(
      await page.getByAltText('Public artwork', { exact: true }).getAttribute('src'),
      publicArtworkHref,
    );
    const block = page.locator('.post-prose pre');
    assert.equal(await block.getAttribute('tabindex'), '0');
    const code = block.locator('code');
    assert.match(await code.textContent(), /const example = 'Highlighted code';/);
    const color = (locator) => locator.evaluate((element) => getComputedStyle(element).color);
    const keyword = code.locator('.token.keyword');
    const string = code.locator('.token.string');
    const keywordColor = await color(keyword);
    const stringColor = await color(string);
    assert.notEqual(keywordColor, stringColor);
    assert.notEqual(keywordColor, await color(code));
    await page.locator('[data-theme-toggle]').click();
    assert.notEqual(await color(keyword), keywordColor);
    assert.notEqual(await color(keyword), await color(string));
    assert.deepEqual(await page.evaluate(() => window.policyViolations), []);
  } finally {
    await browser.close();
  }
}

test('Markdown renders published projects under the deployment CSP and keeps draft artwork private', async (t) => {
  const { root, astro, dev } = await createFixture(t);
  const projects = join(root, 'src', 'content', 'projects', 'fixtures');
  const fixture = join(projects, 'draft-fixture.md');
  await mkdir(projects);
  const privateImage = await sharp({
    create: { width: 19, height: 13, channels: 3, background: '#92be6a' },
  })
    .png()
    .toBuffer();
  const sharedImage = await sharp({
    create: { width: 23, height: 17, channels: 3, background: '#6abe92' },
  })
    .png()
    .toBuffer();
  const privateReferenceImage = await sharp({
    create: { width: 29, height: 19, channels: 3, background: '#6a92be' },
  })
    .png()
    .toBuffer();
  const referenceImage = await sharp({
    create: { width: 31, height: 21, channels: 3, background: '#be926a' },
  })
    .png()
    .toBuffer();
  await writeFile(join(projects, `${draftArtwork}.png`), privateImage);
  await writeFile(join(projects, `${draftReferenceArtwork}.png`), privateReferenceImage);
  await writeFile(join(projects, `${sharedArtwork}.png`), sharedImage);
  await writeFile(join(projects, `${referenceArtwork}.png`), referenceImage);
  await writeFile(join(root, 'public', publicArtwork), referenceImage);
  await writeFile(
    fixture,
    `---
title: Fixture draft
summary: A fixture used to test draft exclusion.
slug: ${draftSlug}
aliases: [${draftAlias}]
draft: true
---

${draftText}

![Private artwork](./${draftArtwork}.png)

![Private reference artwork][private]

![Shared artwork][shared]

[private]: ./${draftReferenceArtwork}.png
[shared]: ./${sharedArtwork}.png
`,
  );
  await writeFile(
    join(projects, 'published-fixture.md'),
    `---
title: Fixture published
summary: A fixture with Markdown features.
slug: ${publishedSlug}
date: '2025-01-01'
aliases: [fixture-old-slug]
related: [${draftSlug}]
---

## Fixture heading

**Bold Markdown** and [a safe link](https://example.com).

<span data-markdown-fixture>Raw HTML</span>

![Shared artwork](./${sharedArtwork}.png)

![Reference artwork][ FIXTURE  \\[Art\\] ]

![Shared reference][]

![Shortcut artwork]

![Public artwork][public artwork]

[Same reference definition][public artwork].

![External literal percent][external percent] [External percent link][external percent].

![External escaped percent][external escape] [External escape link][external escape].

![Blocked reference][blocked]

![Undefined reference][missing]

[fixture \\[art\\]]: ./${referenceArtwork}.png "Image title"
[FIXTURE \\[ART\\]]: ./duplicate-definition-must-not-resolve.png
[shared reference]: ./${sharedArtwork}.png
[shortcut artwork]: ./${referenceArtwork}.png
[public artwork]: /${publicArtwork}?download=100%
[external percent]: https://example.com/100%.png
[external escape]: https://example.com/%25FF.png
[blocked]: javascript:alert(1)

| Left | Center | Right |
| :--- | :----: | ----: |
| One  | Two    | Three |

\`\`\`js
const example = 'Highlighted code';
\`\`\`
`,
  );

  await checkDevelopmentPreview(dev);
  await astro('build');
  const output = join(root, 'portfolio', 'dist');
  const hnh = await readFile(join(output, 'projects', 'hnh-microlab.html'), 'utf8');
  const nixos = await readFile(join(output, 'projects', 'def-con-34-nixos.html'), 'utf8');
  assert.match(hnh, /<h2\b[^>]*id="star-summary-heading"[^>]*>\s*At a glance\b/);
  assert.match(hnh, /<h2\b[^>]*id="infrastructure-automation"[^>]*>\s*Infrastructure automation\b/);
  assert.match(hnh, /one Firecracker microVM per team per challenge/);
  assert.match(nixos, /<h2\b[^>]*id="star-summary-heading"[^>]*>\s*At a glance\b/);
  assert.match(nixos, /same shared module graph/);
  const rendered = await readFile(join(output, 'projects', `${publishedSlug}.html`), 'utf8');
  assert.match(rendered, /<h2\b[^>]*id="fixture-heading"/);
  assert.match(rendered, /<strong>Bold Markdown<\/strong>/);
  assert.match(rendered, /href="https:\/\/example\.com\/?"/);
  assert.match(rendered, /Highlighted code/);
  assert.doesNotMatch(rendered, /data-markdown-fixture/);
  assert.equal(artworkPath(rendered, 'External literal percent'), 'https://example.com/100%25.png');
  assert.equal(artworkPath(rendered, 'External escaped percent'), 'https://example.com/%25FF.png');
  assert.match(rendered, /href="https:\/\/example\.com\/100%25\.png">External percent link<\/a>/);
  assert.match(rendered, /href="https:\/\/example\.com\/%25FF\.png">External escape link<\/a>/);
  assert.match(rendered, /<p>Blocked reference<\/p>/);
  assert.match(rendered, /!\[Undefined reference\]\[missing\]/);
  assert.doesNotMatch(rendered, /javascript:alert/);
  for (const [alt, dimensions] of [
    ['Shared artwork', [23, 17]],
    ['Reference artwork', [31, 21]],
  ]) {
    const image = artworkPath(rendered, alt);
    assert.match(image, /^\/_astro\//);
    await checkImageDimensions(await readFile(join(output, image)), dimensions);
  }

  const feed = await readFile(join(output, 'rss.xml'), 'utf8');
  assert.match(feed, /<pubDate>Wed, 01 Jan 2025 00:00:00 GMT<\/pubDate>/);
  const catalog = JSON.parse(await readFile(join(output, 'projects.json'), 'utf8'));
  assert.deepEqual(
    catalog.map((project) => project.slug),
    ['hnh-microlab', 'def-con-34-nixos', publishedSlug],
  );
  assert.equal(typeof catalog[0].star?.result, 'string');
  assert.equal(typeof catalog[1].star?.result, 'string');
  assert.equal(catalog[2].star, undefined);
  const security = await readFile(join(output, '.well-known', 'security.txt'), 'utf8');
  assert.match(security, /^Contact: mailto:/m);
  assert.match(
    security,
    /^Canonical: https:\/\/caden\.rothzeid\.com\/\.well-known\/security\.txt$/m,
  );
  const llms = await readFile(join(output, 'llms.txt'), 'utf8');
  assert.ok(llms.includes('https://caden.rothzeid.com/projects/hnh-microlab.md'));
  assert.ok(llms.includes('HTML: https://caden.rothzeid.com/projects/hnh-microlab'));
  assert.ok(llms.includes('https://caden.rothzeid.com/projects.json'));
  assert.ok(llms.includes('https://caden.rothzeid.com/rss.xml'));
  assert.ok(llms.includes('https://caden.rothzeid.com/sitemap.xml'));
  assert.ok(llms.includes('https://caden.rothzeid.com/llms-full.txt'));
  assert.ok(llms.includes('https://github.com/Caden64'));
  assert.ok(llms.includes('mailto:caden@caden64.com'));
  const hnhMarkdown = await readFile(join(output, 'projects', 'hnh-microlab.md'), 'utf8');
  assert.match(hnhMarkdown, /^# HnH Microlab\n/);
  assert.ok(hnhMarkdown.includes('## STAR Summary'));
  assert.ok(hnhMarkdown.includes('one Firecracker microVM per team per challenge'));
  const publishedMarkdown = await readFile(join(output, 'projects', `${publishedSlug}.md`), 'utf8');
  assert.match(publishedMarkdown, /^# Fixture published\n/);
  assert.ok(publishedMarkdown.includes('- Published: 2025-01-01'));
  assert.ok(publishedMarkdown.includes('## Fixture heading'));
  const llmsFull = await readFile(join(output, 'llms-full.txt'), 'utf8');
  assert.ok(llmsFull.includes('# HnH Microlab'));
  assert.ok(llmsFull.includes('# DEF CON 34 NixOS'));
  assert.ok(llmsFull.includes('# Fixture published'));

  const entries = await readdir(output, { withFileTypes: true, recursive: true });
  const privateMarkers = [draftSlug, draftAlias, draftArtwork, draftReferenceArtwork];
  for (const entry of entries) {
    for (const marker of privateMarkers) assert.ok(!entry.name.includes(marker), entry.name);
    if (!entry.isFile()) continue;
    const bytes = await readFile(join(entry.parentPath, entry.name));
    for (const marker of [...privateMarkers, draftText, privateImage, privateReferenceImage]) {
      assert.ok(!bytes.includes(marker), entry.name);
    }
  }

  await checkMarkdownRendering(output, rendered);

  await writeFile(
    fixture,
    `---
title: Fixture with an invalid slug
summary: A fixture used to test frontmatter errors.
slug: Invalid Slug
---
`,
  );
  await assert.rejects(astro('sync'), (error) => {
    assert.match(
      error.stderr + error.stdout,
      /Use lowercase letters and numbers separated by hyphens/,
    );
    return true;
  });
});
