import { test, expect } from '@playwright/test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stageWorker } from '../../scripts/deploy-workers.mjs';

test('generated deployment CSP permits core site interactions', async ({ page }, testInfo) => {
  // The policy is one response header for every viewport; staging it per project repeats work.
  test.skip(testInfo.project.name !== 'desktop', 'The CSP is viewport-independent.');
  const staging = await mkdtemp(join(tmpdir(), 'portfolio-csp-test-'));
  let policy;
  try {
    await stageWorker(staging, 'production', true);
    const headers = await readFile(join(staging, 'assets', '_headers'), 'utf8');
    policy = headers.match(/^\s+Content-Security-Policy: (.+)$/m)?.[1];
    expect(policy).toBeTruthy();
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
  await page.route('**/*', async (route) => {
    if (!route.request().isNavigationRequest()) return route.continue();
    const response = await route.fetch();
    await route.fulfill({
      response,
      headers: { ...response.headers(), 'content-security-policy': policy },
    });
  });
  await page.addInitScript(() => {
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
  await expect(page.getByRole('dialog', { name: 'Search the portfolio' })).toBeVisible();
  await page.keyboard.press('Escape');
  expect(await page.evaluate(() => window.policyViolations)).toEqual([]);
  await page.locator('[data-project-card]:visible a[href^="/projects/"]').first().click();
  await expect(page.locator('main article')).toBeVisible();
  expect(await page.evaluate(() => window.policyViolations)).toEqual([]);
});
