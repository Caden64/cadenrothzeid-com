import { test, expect } from '@playwright/test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  inlineHashes,
  inspectAssets,
  writeAssetHeaders,
} from '../../scripts/deployment-assets.mjs';

const dist = fileURLToPath(new URL('../../portfolio/dist', import.meta.url));
const staticAssetPattern =
  /\.(?:css|m?js|json|woff2?|png|webp|avif|jpe?g|gif|svg|ico|xml|txt|md|webmanifest)$/i;

// The policy is one response header for every viewport; staging it per project repeats work.
const desktopOnly = { tag: '@desktop-only' };

test('generated deployment CSP permits core site interactions', desktopOnly, async ({ page }) => {
  const staging = await mkdtemp(join(tmpdir(), 'portfolio-csp-test-'));
  let policy;
  try {
    const assets = await inspectAssets(dist);
    const hashes = await inlineHashes(dist, assets);
    await writeAssetHeaders(staging, assets, {
      production: true,
      publicProduction: true,
      hashes,
    });
    const headers = await readFile(join(staging, '_headers'), 'utf8');
    policy = headers.match(/^\s+Content-Security-Policy: (.+)$/m)?.[1];
    expect(policy).toBeTruthy();
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
  // Only intercept document navigations so static assets bypass Playwright's route layer.
  await page.route(
    (url) => !staticAssetPattern.test(url.pathname),
    async (route) => {
      if (!route.request().isNavigationRequest()) return route.continue();
      const response = await route.fetch();
      await route.fulfill({
        response,
        headers: { ...response.headers(), 'content-security-policy': policy },
      });
    },
  );
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => {} } });
    window.policyViolations = [];
    document.addEventListener('securitypolicyviolation', (event) => {
      window.policyViolations.push({
        directive: event.effectiveDirective,
        resource: event.blockedURI,
      });
    });
  });
  await page.goto('/');
  await page.getByRole('button', { name: /^CTF(?:\s|$)/ }).click();
  await expect(page.locator('[data-project-card]:visible')).toHaveCount(1);
  await page.keyboard.press('Control+k');
  const searchDialog = page.getByRole('dialog', { name: 'Search the portfolio' });
  await expect(searchDialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(searchDialog).toBeHidden();
  await page.getByRole('button', { name: 'Light theme' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.getByRole('button', { name: 'Copy email address' }).click();
  await expect(page.getByRole('region', { name: 'Notifications' })).toContainText('Email copied');
  await page.getByRole('button', { name: 'Terminal', exact: true }).click();
  const terminal = page.getByRole('dialog', { name: 'Portfolio terminal' });
  await terminal.getByRole('textbox', { name: 'Terminal command' }).fill('cat stack');
  await terminal.getByRole('button', { name: 'Run' }).click();
  await expect(terminal.locator('[data-terminal-output]')).toContainText('Rust');
  await page.keyboard.press('Escape');
  await expect(terminal).toBeHidden();
  // ui-sdk only styles itself through adopted sheets under this policy.
  expect(await page.evaluate(() => document.adoptedStyleSheets.length)).toBeGreaterThan(0);
  await expect(page.locator('#tag-filter-bar')).toHaveCSS('display', 'flex');
  expect(await page.evaluate(() => window.policyViolations)).toEqual([]);
  await page.locator('[data-project-card]:visible a[href^="/projects/"]').first().click();
  await expect(page.locator('main article')).toBeVisible();
  // The reading progress bar hides under prefers-reduced-motion: reduce.
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.evaluate(() => scrollTo({ top: document.body.scrollHeight / 2, behavior: 'instant' }));
  const indicator = page.locator('[data-reading-progress] [data-slot="progress-indicator"]');
  await expect
    .poll(async () => (await indicator.boundingBox())?.width ?? 0, { intervals: [20, 50, 100] })
    .toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Copy link' }).click();
  await expect(page.getByRole('region', { name: 'Notifications' })).toContainText(
    'Project link copied',
  );
  expect(await page.evaluate(() => window.policyViolations)).toEqual([]);
});
