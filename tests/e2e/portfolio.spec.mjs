import { test, expect } from '@playwright/test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const axePath = require.resolve('axe-core/axe.min.js');

test('copy feedback resets after repeated clicks', async ({ page }) => {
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
  await page.clock.runFor(1500);
  await copy.click();
  await expect(label).toHaveText('Copied');
  // The second click restarts the 2-second timer, so the first timer must not reset the label.
  await page.clock.runFor(1500);
  await expect(label).toHaveText('Copied');
  await page.clock.runFor(600);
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
  page,
}) => {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  const projectUrl = await page.locator('a[href^="/projects/"]').first().getAttribute('href');
  for (const url of ['/', projectUrl, '/404.html']) {
    await page.goto(url);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
      `Horizontal overflow on ${url}`,
    ).toBe(true);
    await page.addScriptTag({ path: axePath });
    const violations = await page.evaluate(async () => {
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
    const brokenImages = await page
      .locator('img')
      .evaluateAll((images) =>
        images.filter((img) => img.complete && img.naturalWidth === 0).map((img) => img.src),
      );
    expect(brokenImages, `Broken images on ${url}`).toEqual([]);
  }
  expect(errors).toEqual([]);
});
