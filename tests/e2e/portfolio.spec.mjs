import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const axeSource = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');

// The reset timer is page logic that does not depend on the viewport.
test('copy feedback resets after repeated clicks', { tag: '@desktop-only' }, async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => {} } });
  });
  await page.clock.install();
  await page.goto('/');
  const copy = page.getByRole('button', { name: 'Copy email address' });
  const label = copy.locator('[data-copy-label]');
  await expect(copy).toBeVisible();
  // Freeze time after loading so click and assertion latency cannot consume the reset window.
  const now = await page.evaluate(() => Date.now());
  await page.clock.pauseAt(now + 60_000);
  await copy.click();
  await expect(label).toHaveText('Copied');
  await page.clock.fastForward(1500);
  await copy.click();
  await expect(label).toHaveText('Copied');
  // The second click restarts the 2-second timer, so the first timer must not reset the label.
  await page.clock.fastForward(1500);
  await expect(label).toHaveText('Copied');
  await page.clock.fastForward(600);
  await expect(label).toHaveText('Copy');
});

test('project filters survive reload and keyboard search opens', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: /^CTF(?:\s|$)/ }).click();
  await expect(page).toHaveURL(/tag=CTF/);
  await page.reload();
  await expect(page.locator('[data-project-card]:visible')).toHaveCount(1);
  await expect(page.locator('[data-project-card]:visible')).toContainText('HnH Microlab');
  await page.keyboard.press('Control+k');
  const dialog = page.getByRole('dialog', { name: 'Search the portfolio' });
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).not.toBeVisible();
});

test('homepage and project navigation work without JavaScript', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto(baseURL);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Caden');
  const project = page.locator('a[href^="/projects/"]').first();
  await expect(project).toBeVisible();
  await project.click();
  await expect(page.locator('main article')).toBeVisible();
  await expect(page.locator('main article h1')).not.toBeEmpty();
  await context.close();
});

test('public pages have no serious accessibility violations or runtime errors', async ({
  context,
  page,
  request,
}) => {
  const [{ slug }] = await (await request.get('/projects.json')).json();
  const projectUrl = `/projects/${slug}`;
  const extraPages = await Promise.all([context.newPage(), context.newPage()]);
  const targets = [
    { targetPage: page, url: '/' },
    { targetPage: extraPages[0], url: projectUrl },
    { targetPage: extraPages[1], url: '/404.html' },
  ];
  const errors = [];
  try {
    const results = await Promise.allSettled(
      targets.map(async ({ targetPage, url }) => {
        targetPage.on('pageerror', (error) => errors.push(`${url}: ${error.message}`));
        await targetPage.goto(url);
        if (url === '/') {
          expect(
            await targetPage.locator('a[href^="/projects/"]').first().getAttribute('href'),
          ).toBe(projectUrl);
        }
        expect(
          await targetPage.evaluate(
            () => document.documentElement.scrollWidth <= window.innerWidth + 1,
          ),
          `Horizontal overflow on ${url}`,
        ).toBe(true);
        await targetPage.addScriptTag({ content: axeSource });
        const violations = await targetPage.evaluate(async () => {
          const result = await window.axe.run(document, {
            runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] },
          });
          return result.violations
            .filter((item) => ['serious', 'critical'].includes(item.impact))
            .map((item) => ({
              id: item.id,
              description: item.description,
              nodes: item.nodes.map((node) => node.target),
            }));
        });
        expect(violations, `Accessibility violations on ${url}`).toEqual([]);
        const brokenImages = await targetPage
          .locator('img')
          .evaluateAll((images) =>
            images.filter((img) => img.complete && img.naturalWidth === 0).map((img) => img.src),
          );
        expect(brokenImages, `Broken images on ${url}`).toEqual([]);
      }),
    );
    const failure = results.find((result) => result.status === 'rejected');
    if (failure) throw failure.reason;
  } finally {
    await Promise.all(extraPages.map((extraPage) => extraPage.close()));
  }
  expect(errors).toEqual([]);
});
