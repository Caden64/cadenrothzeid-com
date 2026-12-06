import { createHash } from 'node:crypto';
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';

// Each checkout gets its own port. With a shared port, reuseExistingServer would let one worktree's
// tests run against another worktree's build.
export function checkoutPort(checkout) {
  return 20_000 + (createHash('sha256').update(checkout).digest().readUInt32BE(0) % 20_000);
}
const port = checkoutPort(fileURLToPath(new URL('.', import.meta.url)));

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  // Tests mostly wait on the browser, so small CI machines benefit from one worker per core.
  // Locally, capping workers avoids spawning excessive Chromium instances across the two projects.
  workers: process.env.CI ? '100%' : Math.min(4, availableParallelism()),
  reporter: 'list',
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    reducedMotion: 'reduce',
    trace: 'on-first-retry',
    launchOptions: {
      args: ['--disable-dev-shm-usage'],
    },
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
    // Tests tagged @desktop-only exercise behavior that does not depend on the viewport.
    { name: 'mobile', use: { ...devices['Pixel 7'] }, grepInvert: /@desktop-only/ },
  ],
  webServer: {
    // Serves the built portfolio/dist with `astro preview` routing, without booting Vite.
    command: `node tests/e2e/static-server.mjs ${port}`,
    url: `http://127.0.0.1:${port}`,
    reuseExistingServer: !process.env.CI,
  },
});
