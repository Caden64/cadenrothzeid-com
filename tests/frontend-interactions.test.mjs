import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, sep } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { chromium, expect } from '@playwright/test';

const run = promisify(execFile);

const repository = fileURLToPath(new URL('..', import.meta.url));
const origin = 'http://portfolio-frontend.test';
const longTitle = 'LongProjectTitle'.repeat(16);
const longTag = 'LongProjectTag'.repeat(18);
const longLink = `https://example.test/${'document'.repeat(40)}`;
const address = 'portfolio@example.test';
const symlinkType = process.platform === 'win32' ? 'junction' : 'dir';
const mimeTypes = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.xml': 'application/xml; charset=utf-8',
};

async function unlinkIfPresent(path) {
  await unlink(path).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
  });
}

async function buildFixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'portfolio-frontend-'));
  const modules = join(root, 'node_modules');
  const assets = join(root, 'assets');
  t.after(async () => {
    await Promise.all([unlinkIfPresent(modules), unlinkIfPresent(assets)]);
    await rm(root, { recursive: true, force: true });
  });

  const projects = join('src', 'content', 'projects');
  const excludedProjects = join(repository, projects);
  const pagesDir = join(repository, 'src', 'pages');
  const pagesPrefix = `${pagesDir}${sep}`;
  const allowedPages = new Set([
    join(pagesDir, 'index.astro'),
    join(pagesDir, 'projects'),
    join(pagesDir, 'projects', '[slug].astro'),
  ]);
  const publicImagesPrefix = `${join(repository, 'public', 'images')}${sep}`;
  const ditherSteps = join(repository, 'public', 'images', 'dither-steps.svg');

  await Promise.all([
    ...['src', 'public', 'package.json', 'astro.config.mjs', 'tsconfig.json'].map((name) =>
      cp(join(repository, name), join(root, name), {
        recursive: true,
        filter: (source) =>
          source !== excludedProjects &&
          (!source.startsWith(pagesPrefix) || allowedPages.has(source)) &&
          !(source.startsWith(publicImagesPrefix) && source !== ditherSteps),
      }),
    ),
    symlink(join(repository, 'node_modules'), modules, symlinkType),
    symlink(join(repository, 'assets'), assets, symlinkType),
  ]);
  await mkdir(join(root, projects), { recursive: true });
  await Promise.all([
    writeFile(
      join(root, 'astro.fixture.config.mjs'),
      `import config from './astro.config.mjs';
export default {
  ...config,
  cacheDir: './.cache/astro',
  vite: { ...config.vite, cacheDir: './.cache/vite', build: { minify: false } },
};`,
    ),
    writeFile(
      join(root, 'public', 'profile.json'),
      JSON.stringify({
        name: 'Fixture Portfolio',
        email: address,
        github: 'https://github.com/fixture',
        linkedin: 'https://www.linkedin.com/in/fixture',
        resume: 'https://example.test/resume.pdf',
        stack: [longTag],
      }),
    ),
    writeFile(
      join(root, 'public', 'fixture.svg'),
      '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="9"><rect width="16" height="9" /></svg>',
    ),
    writeFile(
      join(root, 'public', 'fixture-second.svg'),
      '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="9"><circle cx="8" cy="4" r="3" /></svg>',
    ),
    writeFile(
      join(root, projects, 'first.md'),
      `---
slug: first-project
title: ${longTitle}
summary: Item with a gallery and long metadata.
tags: [${longTag}]
role: ${longTag}
order: 0
related: [neighbor-alias]
repoUrl: ${longLink}
gallery:
  - image: fixture.svg
    alt: First picture
    caption: First caption
  - image: fixture-second.svg
    alt: Second picture
    caption: ${longTag}
---

See the [project website](${longLink}).
`,
    ),
    writeFile(
      join(root, projects, 'neighbor.md'),
      `---
slug: neighbor-project
title: Fixture neighbor
summary: Adjacent project selected as a related post.
order: 1
aliases: [neighbor-alias]
---

An adjacent post.
`,
    ),
    writeFile(
      join(root, projects, 'draft.md'),
      `---
slug: hidden-draft
title: Hidden draft
summary: Private test project.
draft: true
---

An unpublished post.
`,
    ),
  ]);
  await run(
    process.execPath,
    [join(modules, 'astro', 'bin', 'astro.mjs'), 'build', '--config', 'astro.fixture.config.mjs'],
    {
      cwd: root,
      env: { ...process.env, ASTRO_TELEMETRY_DISABLED: '1' },
      timeout: 90_000,
      windowsHide: true,
    },
  );
  return join(root, 'portfolio', 'dist');
}

function createAssetReader(output) {
  const cache = new Map();
  return (relativePath) => {
    let pending = cache.get(relativePath);
    if (!pending) {
      const fullPath = join(output, relativePath);
      const contentType = mimeTypes[extname(fullPath).toLowerCase()] ?? 'application/octet-stream';
      pending = readFile(fullPath)
        .then((body) => ({ body, contentType }))
        .catch((error) => {
          if (error.code === 'ENOENT') return null;
          throw error;
        });
      cache.set(relativePath, pending);
    }
    return pending;
  };
}

async function fixtureContext(browser, readAsset) {
  const context = await browser.newContext({
    viewport: { width: 320, height: 800 },
    reducedMotion: 'reduce',
  });
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/analytics.js') {
      return route.fulfill({
        body: 'window.fixtureAnalyticsPage = location.href;',
        contentType: 'text/javascript',
      });
    }
    const path = url.pathname === '/' ? '/index.html' : url.pathname;
    const file = path.includes('.') ? path : `${path}.html`;
    const asset = await readAsset(decodeURIComponent(file));
    if (!asset) return route.fulfill({ status: 404 });
    return route.fulfill(asset);
  });
  await context.addInitScript((fixtureOrigin) => {
    if (location.origin !== fixtureOrigin) return;
    window.portfolioAnalytics = {
      capture(name, properties) {
        const events = JSON.parse(sessionStorage.getItem('fixture-events') ?? '[]');
        events.push({ name, properties });
        sessionStorage.setItem('fixture-events', JSON.stringify(events));
      },
    };
  }, origin);
  return context;
}

async function events(page) {
  return page.evaluate(() => JSON.parse(sessionStorage.getItem('fixture-events') ?? '[]'));
}

async function captured(page, name, properties) {
  await expect.poll(() => events(page), { intervals: [50] }).toContainEqual({ name, properties });
}

async function fits(page, selector) {
  const overflowing = await page
    .locator(selector)
    .evaluateAll((elements) =>
      elements
        .filter((element) => element.scrollWidth > element.clientWidth + 1)
        .map((element) => element.className || element.tagName),
    );
  expect(overflowing, `Unexpected horizontal overflow for ${selector}`).toEqual([]);
}

// scripts/ci-validate.sh sets CI_SERIAL=1 on small runners, where overlapping subtests starve
// each other. Running them one at a time there takes longer, so the suite gets more time.
const serialCi = process.env.CI_SERIAL === '1';

test(
  'built portfolio interactions with optional content',
  { timeout: serialCi ? 300_000 : 120_000, concurrency: !serialCi },
  async (t) => {
    // Overlap Chromium startup with the fixture build, then run subtests concurrently in one browser.
    const browserPromise = chromium.launch();
    let browser;
    try {
      const [output, launched] = await Promise.all([buildFixture(t), browserPromise]);
      browser = launched;
      const readAsset = createAssetReader(output);
      const subtest = (name, fn) => t.test(name, fn);
      await Promise.all([
        subtest(
          'reports public interaction metadata and keeps private search text out of URLs',
          async () => {
            const context = await fixtureContext(browser, readAsset);
            try {
              const page = await context.newPage();
              await page.goto(`${origin}/?q=neighbor#work`);
              const search = page.getByRole('searchbox', { name: 'Search projects' });
              await expect(search).toHaveValue('neighbor');
              await expect(page.locator('[data-project-card]:visible')).toHaveCount(1);
              await expect(page).toHaveURL(`${origin}/#work`);
              expect(await page.evaluate(() => window.fixtureAnalyticsPage)).toBe(
                `${origin}/#work`,
              );
              await expect(
                page.getByRole('link', { name: 'Email me' }),
              ).toHaveAccessibleDescription(address);

              const privateQuery = 'private-input@example.test'.repeat(12);
              await search.fill(privateQuery);
              await captured(page, 'portfolio_search_used', {
                surface: 'work',
                query_length: 256,
                result_count: 0,
              });
              await expect(page).toHaveURL(`${origin}/#work`);
              await page.reload();
              await expect(search).toHaveValue(privateQuery);
              await page.getByRole('button', { name: 'Show all projects' }).click();
              await captured(page, 'project_filters_reset', { surface: 'work', result_count: 2 });
              await expect(search).toBeFocused();
              await page.goBack();
              await expect(search).toHaveValue(privateQuery);
              await page.goForward();
              await expect(search).toHaveValue('');

              await page
                .locator('#tag-filter-bar')
                .getByRole('button', { name: new RegExp(longTag) })
                .click();
              await captured(page, 'project_filter_changed', {
                surface: 'work',
                tag: longTag,
                result_count: 1,
              });
              await expect(page).toHaveURL((url) => url.searchParams.get('tag') === longTag);
              await page.locator('.stack-list a').click();
              await captured(page, 'project_tag_clicked', { surface: 'stack', tag: longTag });

              await page
                .locator('header')
                .getByRole('link', { name: /^Resume/ })
                .click();
              await captured(page, 'resume_clicked', { surface: 'header' });
              await page
                .locator('#contact')
                .getByRole('link', { name: /Resume/ })
                .click();
              await captured(page, 'resume_clicked', { surface: 'contact' });
              await page
                .locator('#contact')
                .getByRole('link', { name: /LinkedIn/ })
                .click();
              await captured(page, 'social_link_clicked', {
                surface: 'contact',
                platform: 'linkedin',
              });
              await page
                .locator('#contact')
                .getByRole('link', { name: /GitHub/ })
                .click();
              await captured(page, 'social_link_clicked', {
                surface: 'contact',
                platform: 'github',
              });

              const trigger = page.getByRole('button', { name: 'Search portfolio' });
              await trigger.click();
              const command = page.getByRole('dialog', { name: 'Search the portfolio' });
              await command.getByRole('searchbox').fill('neighbor');
              await expect(command.getByRole('link')).toHaveText('Fixture neighbor');
              await page.keyboard.press('Escape');
              await expect(command).toBeHidden();
              await expect(trigger).toBeFocused();
              await captured(page, 'portfolio_search_used', {
                surface: 'command_palette',
                query_length: 8,
                result_count: 1,
              });

              await search.focus();
              await page.keyboard.press('Control+k');
              const commandSearch = command.getByRole('searchbox');
              await expect(commandSearch).toBeFocused();
              await commandSearch.fill('neighbor');
              await command.evaluate((dialog) => {
                window.fixtureCommandClosed = new Promise((resolve) => {
                  dialog.addEventListener('close', () => resolve(), { once: true });
                });
              });
              await page.keyboard.press('Escape');
              await expect(command).toBeHidden();
              await page.evaluate(() => window.fixtureCommandClosed);
              await expect(search).toBeFocused();
              expect(JSON.stringify(await events(page))).not.toContain('private-input');
            } finally {
              await context.close();
            }
          },
        ),

        subtest('captures a pending Work search once during immediate reload', async () => {
          const context = await fixtureContext(browser, readAsset);
          try {
            const page = await context.newPage();
            await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
            await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'));
            await page.goto(`${origin}/#work`);
            const search = page.getByRole('searchbox', { name: 'Search projects' });
            const privateQuery = 'private-input@example.test'.repeat(12);

            await search.fill(privateQuery);
            await expect(search).toBeFocused();
            expect(await events(page)).toEqual([]);
            await page.reload();

            const expected = [
              {
                name: 'portfolio_search_used',
                properties: { surface: 'work', query_length: 256, result_count: 0 },
              },
            ];
            await expect(search).toHaveValue(privateQuery);
            expect(await events(page)).toEqual(expected);
            await page.reload();
            await expect(search).toHaveValue(privateQuery);
            expect(await events(page)).toEqual(expected);

            await search.fill('neighbor');
            await page.clock.runFor(350);
            expected.push({
              name: 'portfolio_search_used',
              properties: { surface: 'work', query_length: 8, result_count: 1 },
            });
            expect(await events(page)).toEqual(expected);
            await page.reload();
            expect(await events(page)).toEqual(expected);
          } finally {
            await context.close();
          }
        }),

        subtest('keeps the cards, chips and dialogs within 320 pixels', async () => {
          const context = await fixtureContext(browser, readAsset);
          try {
            const page = await context.newPage();
            await page.goto(origin);
            await expect(page.getByRole('searchbox', { name: 'Search projects' })).toBeVisible();
            await fits(
              page,
              'html, .project-title, .tag-chip, .role-pill, .filter-chip, .count-pill',
            );
            await page
              .locator('#tag-filter-bar')
              .getByRole('button', { name: new RegExp(longTag) })
              .click();
            await expect(page.locator('[data-project-card]:visible')).toHaveCount(1);
            await fits(page, 'html, .project-card, .project-title, .filter-chip');
            await page.getByRole('button', { name: 'Search portfolio' }).click();
            await fits(page, '.command-dialog, .command-results a');
            await page.keyboard.press('Escape');
            await expect(page.getByRole('dialog', { name: 'Search the portfolio' })).toBeHidden();
            await page.getByRole('button', { name: 'Terminal', exact: true }).click();
            const dialog = page.getByRole('dialog', { name: 'Portfolio terminal' });
            const input = dialog.getByRole('textbox', { name: 'Terminal command' });
            await expect(input).toBeFocused();
            await page.keyboard.press('Control+k');
            await expect(input).toBeFocused();
            await expect(page.getByRole('dialog', { name: 'Search the portfolio' })).toBeHidden();
            await expect(dialog).toContainText('Show commands');
            await input.fill('ls projects');
            await input.press('Enter');
            await expect(dialog.getByRole('link')).toHaveCount(2);
            await expect(dialog.getByRole('link', { name: longTitle })).toHaveAttribute(
              'href',
              '/projects/first-project',
            );
            await expect(dialog).not.toContainText('Hidden draft');
            await fits(page, '.terminal-dialog, .terminal-output a');
            await input.fill('arbitrary private value');
            await dialog.getByRole('button', { name: 'Run' }).click();
            await expect(dialog).toContainText('Command unavailable');
            await expect(dialog).not.toContainText('arbitrary private value');
            await input.fill('clear');
            await input.press('Enter');
            await expect(dialog.locator('[data-terminal-output]')).toHaveText('Output cleared.');
            await input.fill('cat stack');
            await input.press('Escape');
            await expect(dialog).toBeHidden();
            await expect(page.getByRole('button', { name: 'Terminal', exact: true })).toBeFocused();
          } finally {
            await context.close();
          }
        }),

        subtest(
          'announces gallery changes and preserves author-selected neighboring projects',
          async () => {
            const context = await fixtureContext(browser, readAsset);
            try {
              const page = await context.newPage();
              await page.goto(`${origin}/projects/first-project`);
              const related = page.getByRole('region', { name: 'Related projects' });
              await expect(related.getByRole('link', { name: 'Fixture neighbor' })).toBeVisible();
              const opener = page.getByRole('link', { name: 'Open image 1: First picture' });
              await opener.press('Enter');
              const gallery = page.getByRole('dialog', { name: `${longTitle} gallery` });
              await expect(gallery.getByRole('button', { name: 'Close gallery' })).toBeFocused();
              const status = gallery.getByRole('status');
              await expect(status).toHaveAttribute('aria-atomic', 'true');
              await expect(status).toHaveText('Image 1 of 2. First picture');
              const nextImage = gallery.getByRole('button', { name: 'Next image' });
              await nextImage.click();
              await expect(nextImage).toBeFocused();
              await expect(status).toHaveText('Image 2 of 2. Second picture');
              await expect(gallery.getByRole('img')).toHaveAttribute('alt', 'Second picture');
              await expect(gallery.locator('figcaption')).toHaveText(longTag);
              await fits(page, 'html, .gallery-dialog, .gallery-dialog figcaption');
              await nextImage.press('ArrowLeft');
              await expect(status).toHaveText('Image 1 of 2. First picture');
              await expect(nextImage).toBeFocused();
              await page.keyboard.press('Escape');
              await expect(gallery).toBeHidden();
              await expect(opener).toBeFocused();

              await page.locator('#post-nav [rel=next]').click();
              await expect(page).toHaveURL(`${origin}/projects/neighbor-project`);
              await captured(page, 'project_navigation_clicked', {
                surface: 'project_navigation',
                project_slug: 'first-project',
                target_project_slug: 'neighbor-project',
                direction: 'next',
              });
              await page.locator('#post-nav [rel=prev]').click();
              await expect(page).toHaveURL(`${origin}/projects/first-project`);
              await captured(page, 'project_navigation_clicked', {
                surface: 'project_navigation',
                project_slug: 'neighbor-project',
                target_project_slug: 'first-project',
                direction: 'previous',
              });

              await page.emulateMedia({ media: 'print' });
              const action = page.getByRole('link', { name: /View repository/ });
              await expect(action).toHaveCSS('white-space', 'normal');
              await expect(action).toHaveCSS('color', 'rgb(17, 17, 17)');
              await expect(page.locator('.post-prose a')).toHaveCSS('color', 'rgb(17, 17, 17)');
              await expect(page.locator('.tag-chip')).toHaveCSS('color', 'rgb(51, 51, 51)');
              await fits(page, 'html, .post-actions a, .tag-chip');
            } finally {
              await context.close();
            }
          },
        ),

        subtest('lets an agent discover, open, step through and close the gallery', async () => {
          const context = await fixtureContext(browser, readAsset);
          try {
            const page = await context.newPage();
            await page.goto(`${origin}/projects/first-project`);
            await page.waitForFunction(() => window.portfolioAgent);
            const snapshot = () =>
              page.evaluate(() =>
                window.portfolioAgent
                  .snapshot()
                  .filter((entry) => entry.component !== 'more')
                  .map(({ ref, component, label }) => ({ ref, component, label })),
              );
            const act = async (...steps) => {
              const result = await page.evaluate(
                (steps) =>
                  window.portfolioAgent
                    .act({ steps })
                    .then((result) => ({ ok: result.ok, error: result.error?.message })),
                steps,
              );
              expect(result.ok, result.error).toBe(true);
            };
            const unnamed = async () => (await snapshot()).filter((entry) => !entry.label);
            expect(await unnamed(), 'Unnamed agent components').toEqual([]);
            expect((await snapshot()).map((entry) => entry.label)).toEqual(
              expect.arrayContaining(['Copy link', 'Open gallery']),
            );
            await expect(page.locator('[data-gallery-full-image] img')).toHaveCount(0);

            await act({ ref: 'Open gallery', action: 'setOpen', args: [true] });
            const galleryName = `${longTitle} gallery`;
            const gallery = page.getByRole('dialog', { name: galleryName });
            const status = gallery.getByRole('status');
            await expect(status).toHaveText('Image 1 of 2. First picture');
            expect(await unnamed(), 'Unnamed agent components').toEqual([]);
            expect((await snapshot()).map((entry) => entry.label)).toEqual(
              expect.arrayContaining([galleryName, 'Next image', 'Previous image']),
            );
            await act({ ref: 'Next image', action: 'press' });
            await expect(status).toHaveText('Image 2 of 2. Second picture');
            await expect(gallery.getByRole('img')).toHaveAttribute('alt', 'Second picture');
            await act({ ref: 'Previous image', action: 'press' });
            await expect(status).toHaveText('Image 1 of 2. First picture');
            await act({ ref: galleryName, action: 'press', args: ['Close gallery'] });
            await expect(gallery).toBeHidden();
          } finally {
            await context.close();
          }
        }),

        subtest('keeps gallery focus when an arrow key removes the image fallback', async () => {
          const context = await fixtureContext(browser, readAsset);
          try {
            const page = await context.newPage();
            await page.route(`${origin}/fixture.svg`, (route) => route.fulfill({ status: 404 }));
            await page.goto(`${origin}/projects/first-project`);
            const opener = page.getByRole('link', { name: 'Open image 1: First picture' });
            await opener.press('Enter');

            const gallery = page.getByRole('dialog', { name: `${longTitle} gallery` });
            const fallback = gallery.getByRole('link', { name: 'Open the original image' });
            await fallback.focus();
            await expect(fallback).toBeFocused();
            await page.keyboard.press('ArrowRight');

            await expect(gallery.getByRole('status')).toHaveText('Image 2 of 2. Second picture');
            const image = gallery.getByRole('img', { name: 'Second picture' });
            await expect
              .poll(() => image.evaluate((element) => element.naturalWidth))
              .toBeGreaterThan(0);
            await expect(fallback).toHaveCount(0);
            await expect(gallery.getByRole('button', { name: 'Close gallery' })).toBeFocused();
            await page.keyboard.press('Escape');
            await expect(gallery).toBeHidden();
            await expect(opener).toBeFocused();
          } finally {
            await context.close();
          }
        }),
      ]);
    } finally {
      await (browser ?? (await browserPromise.catch(() => undefined)))?.close();
    }
  },
);
