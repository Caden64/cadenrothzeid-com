import { test, expect } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    window.copiedText = [];
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async (text) => window.copiedText.push(text) },
    });
  });
});

async function open(page, url) {
  await page.goto(url);
  await page.waitForFunction(() => window.portfolioAgent);
}

function snapshot(page) {
  return page.evaluate(() =>
    window.portfolioAgent
      .snapshot()
      .filter((entry) => entry.component !== 'more')
      .map(({ ref, component, label, actions, open, pressed, value }) => ({
        ref,
        component,
        label,
        actions,
        open,
        pressed,
        value,
      })),
  );
}

async function expectNamed(page, labels) {
  const entries = await snapshot(page);
  for (const entry of entries)
    expect(entry.label, `${entry.component} ${entry.ref} has no name`).toBeTruthy();
  const names = entries.map((entry) => entry.label);
  for (const label of labels) expect(names, `${label} is missing`).toContain(label);
  return entries;
}

// The agent API reads and drives component state rather than layout, so flows that never
// touch geometry run once, on desktop. Homepage controls and dialog/toast layout run on both.
const desktopOnly = { tag: '@desktop-only' };

async function act(page, ...steps) {
  const result = await page.evaluate(
    (steps) =>
      window.portfolioAgent
        .act({ steps })
        .then((result) => ({ ok: result.ok, error: result.error?.message })),
    steps,
  );
  expect(result.ok, result.error).toBe(true);
}

test('an agent can name and drive every homepage control', async ({ page }) => {
  await open(page, '/');
  await expectNamed(page, [
    'Search portfolio',
    'Light theme',
    'Copy email address',
    'Search projects',
    'Filter projects by tag',
  ]);

  await act(page, { ref: 'Light theme', action: 'setPressed', args: [true] });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(page.getByRole('button', { name: 'Light theme' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  expect(await page.evaluate(() => localStorage.getItem('portfolio-theme'))).toBe('light');
  await act(page, { ref: 'Light theme', action: 'setPressed', args: [false] });
  await expect(page.locator('html')).not.toHaveAttribute('data-theme', /./);

  const totalProjects = await page.locator('[data-project-card]').count();
  await act(page, { ref: 'Filter projects by tag', action: 'setValue', args: [['CTF']] });
  await expect(page).toHaveURL(/[?&]tag=CTF/);
  await expect(page.locator('[data-project-card]:visible')).toHaveCount(1);
  await expect(page.getByRole('button', { name: /^CTF(?:\s|$)/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  await page.locator('.search-field svg').first().click();
  await expect(page.getByRole('searchbox', { name: 'Search projects' })).toBeFocused();

  await act(page, { ref: 'Search projects', action: 'setValue', args: ['no such project'] });
  await expect(page.locator('[data-project-card]:visible')).toHaveCount(0);
  await expect(page.locator('#projects-status')).toBeVisible();
  await act(page, { ref: 'Show all projects', action: 'press' });
  await expect(page.getByRole('searchbox', { name: 'Search projects' })).toHaveValue('');
  await expect(page).not.toHaveURL(/tag=/);
  await expect(page.locator('[data-project-card]:visible')).toHaveCount(totalProjects);
  await expect(page.getByRole('button', { name: /^All(?:\s|$)/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  await act(page, { ref: 'Copy email address', action: 'press' });
  const toast = page.getByRole('region', { name: 'Notifications' }).getByRole('listitem');
  await expect(toast).toHaveText('Email copied to clipboard');
  expect(await page.evaluate(() => window.copiedText)).toHaveLength(1);
});

test('an agent can open, use and close the command search', desktopOnly, async ({ page }) => {
  await open(page, '/');
  await act(page, { ref: 'Search portfolio', action: 'setOpen', args: [true] });
  const dialog = page.getByRole('dialog', { name: 'Search the portfolio' });
  await expect(dialog).toBeVisible();
  const initialLinks = await dialog.getByRole('link').count();
  const entries = await expectNamed(page, ['Search the portfolio', 'Filter pages and projects']);
  expect(entries.find((entry) => entry.label === 'Search the portfolio')?.open).toBe(true);

  await act(page, { ref: 'Filter pages and projects', action: 'setValue', args: ['microlab'] });
  await expect(dialog.getByRole('link')).toHaveText(['HnH Microlab']);
  await act(page, { ref: 'Filter pages and projects', action: 'setValue', args: ['zzzz'] });
  await expect(dialog.getByRole('status')).toHaveText('No matching pages or projects.');

  await act(page, { ref: 'Search the portfolio', action: 'setOpen', args: [false] });
  await expect(dialog).toBeHidden();
  await act(page, { ref: 'Search portfolio', action: 'setOpen', args: [true] });
  await expect(dialog.getByRole('link')).toHaveCount(initialLinks);
  await act(page, { ref: 'Search the portfolio', action: 'press', args: ['Close search'] });
  await expect(dialog).toBeHidden();
});

test(
  'a post tag opens the command search filtered to that tag',
  desktopOnly,
  async ({ page, request }) => {
    const projects = await (await request.get('/projects.json')).json();
    const { slug, tags } = projects.find((project) => project.tags.length > 0);
    await open(page, `/projects/${slug}`);
    await page.getByRole('button', { name: `Search projects tagged ${tags[0]}` }).click();
    const dialog = page.getByRole('dialog', { name: 'Search the portfolio' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('searchbox')).toHaveValue(tags[0]);
    const { title } = projects.find((project) => project.slug === slug);
    await expect(dialog.getByRole('link', { name: title, exact: true })).toBeVisible();
    const untagged = projects.find(
      (project) =>
        !`${project.title} ${project.tags.join(' ')}`.toLowerCase().includes(tags[0].toLowerCase()),
    );
    if (untagged) await expect(dialog.getByRole('link', { name: untagged.title })).toBeHidden();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await page.getByRole('button', { name: 'Search portfolio' }).click();
    await expect(dialog.getByRole('searchbox')).toHaveValue('');
  },
);

test('an agent can copy a project link', desktopOnly, async ({ page, request }) => {
  const [{ slug }] = await (await request.get('/projects.json')).json();
  const href = `/projects/${slug}`;
  await open(page, href);
  await expectNamed(page, ['Search portfolio', 'Light theme', 'Copy link']);
  await act(page, { ref: 'Copy link', action: 'press' });
  await expect(page.getByRole('region', { name: 'Notifications' })).toContainText(
    'Project link copied to clipboard',
  );
  expect(await page.evaluate(() => window.copiedText)).toEqual([expect.stringContaining(href)]);
});

test(
  'an agent can opt out of analytics on the production host',
  desktopOnly,
  async ({ page, baseURL }) => {
    // analytics.js only reveals the opt-out on the production hostname, so serve it from preview.
    await page.route('https://caden.rothzeid.com/**', async (route) => {
      const { pathname } = new URL(route.request().url());
      // Keep the PostHog proxy path offline.
      if (pathname.startsWith('/e/')) return route.abort();
      const response = await route.fetch({ url: new URL(pathname, baseURL).href });
      await route.fulfill({ response });
    });
    await open(page, 'https://caden.rothzeid.com/privacy');
    await expectNamed(page, ['Search portfolio', 'Light theme', 'Opt out of analytics']);
    await act(page, { ref: 'Opt out of analytics', action: 'setPressed', args: [true] });
    const optOut = page.getByRole('button', { name: 'Opt out of analytics' });
    await expect(optOut).toHaveAttribute('aria-pressed', 'true');
    expect(await page.evaluate(() => localStorage.getItem('portfolio-analytics-opt-out'))).toBe(
      '1',
    );
    await page.reload();
    await page.waitForFunction(() => window.portfolioAgent);
    await expect(optOut).toHaveAttribute('aria-pressed', 'true');
    await optOut.click();
    await expect(optOut).toHaveAttribute('aria-pressed', 'false');
    expect(
      await page.evaluate(() =>
        document.querySelector('[data-analytics-opt-out]').parentElement.hasAttribute('pressed'),
      ),
    ).toBe(false);
    expect(await page.evaluate(() => localStorage.getItem('portfolio-analytics-opt-out'))).toBe(
      null,
    );
    await page.evaluate(() => {
      window.dispatchEvent(
        new StorageEvent('storage', { key: 'portfolio-analytics-opt-out', newValue: '1' }),
      );
    });
    await expect(optOut).toHaveAttribute('aria-pressed', 'true');
  },
);

test('dialogs are centered, toasts stay clear, and the reading bar follows scroll', async ({
  context,
  page,
  request,
}) => {
  const [{ slug }] = await (await request.get('/projects.json')).json();
  const href = `/projects/${slug}`;
  const projectPage = await context.newPage();
  try {
    // Load the project page in parallel with the homepage dialog and toast checks.
    const readingBarCheck = (async () => {
      // The reading progress bar hides under prefers-reduced-motion: reduce.
      await projectPage.emulateMedia({ reducedMotion: 'no-preference' });
      await open(projectPage, href);
      const indicator = projectPage.locator(
        '[data-reading-progress] [data-slot="progress-indicator"]',
      );
      await projectPage.evaluate(() =>
        scrollTo({ top: document.body.scrollHeight / 2, behavior: 'instant' }),
      );
      await expect
        .poll(async () => (await indicator.boundingBox())?.width ?? 0, {
          intervals: [20, 50, 100],
        })
        .toBeGreaterThan(0);
    })();

    const homepageCheck = (async () => {
      // Time still flows, but the toast's 2.4-second dismissal timer can be fast-forwarded.
      await page.clock.install();
      await open(page, '/');
      expect(await page.locator('a[href^="/projects/"]').first().getAttribute('href')).toBe(href);
      await page.getByRole('button', { name: 'Search portfolio' }).click();
      const dialog = page.getByRole('dialog', { name: 'Search the portfolio' });
      await expect(dialog).toBeVisible();
      const viewport = page.viewportSize();
      const box = await dialog.boundingBox();
      expect(box.x).toBeGreaterThan(0);
      expect(Math.abs(box.x + box.width / 2 - viewport.width / 2)).toBeLessThan(2);
      expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
      const backdrop = await page.locator('#command-search .dialog-backdrop').boundingBox();
      expect(backdrop).toMatchObject({
        x: 0,
        y: 0,
        width: viewport.width,
        height: viewport.height,
      });
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();

      await page.getByRole('button', { name: 'Copy email address' }).click();
      const toast = page.getByRole('region', { name: 'Notifications' }).getByRole('listitem');
      await expect(toast).toBeVisible();
      const toastBox = await toast.boundingBox();
      expect(toastBox.x).toBeGreaterThanOrEqual(0);
      expect(toastBox.x + toastBox.width).toBeLessThanOrEqual(viewport.width);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        viewport.width,
      );
      await expect(page.locator('#live-toast')).toHaveCSS('pointer-events', 'none');
      await page.clock.fastForward(2400);
      await expect(toast).toBeHidden();
    })();

    const results = await Promise.allSettled([homepageCheck, readingBarCheck]);
    const failure = results.find((result) => result.status === 'rejected');
    if (failure) throw failure.reason;
  } finally {
    await projectPage.close();
  }
});

test(
  'WebMCP registers ui-sdk and portfolio content tools without throwing when absent',
  desktopOnly,
  async ({ context, page, baseURL }) => {
    const installModelContext = () => {
      const registered = [];
      window.webMcpTools = registered;
      Object.defineProperty(document, 'modelContext', {
        configurable: true,
        writable: true,
        value: {
          // ui-sdk chains .catch() on registerTool(), so the stub returns a Promise.
          registerTool(tool, options) {
            registered.push({ tool, options });
            return Promise.resolve();
          },
        },
      });
    };

    const [absentPage, nestedPage] = await Promise.all([context.newPage(), context.newPage()]);
    const pageErrors = [];
    for (const target of [page, absentPage, nestedPage])
      target.on('pageerror', (error) => pageErrors.push(error.message));

    try {
      await Promise.all([
        page.addInitScript(installModelContext),
        nestedPage.addInitScript(installModelContext),
      ]);

      const settled = await Promise.allSettled([
        (async () => {
          await open(absentPage, '/');
          return absentPage.evaluate(() => 'modelContext' in document);
        })(),
        open(page, '/'),
        (async () => {
          await open(nestedPage, '/projects/hnh-microlab');
          return nestedPage.evaluate(() => {
            const tool = window.webMcpTools.find(({ tool }) => tool.name === 'get_profile')?.tool;
            return tool.execute({});
          });
        })(),
      ]);
      const failure = settled.find((result) => result.status === 'rejected');
      if (failure) throw failure.reason;
      const [absentHasModelContext, , nestedProfile] = settled.map((result) => result.value);

      expect(absentHasModelContext).toBe(false);
      expect(pageErrors).toEqual([]);

      const metadata = await page.evaluate(() =>
        window.webMcpTools.map(({ tool, options }) => ({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema,
          annotations: tool.annotations,
          hasExecute: typeof tool.execute === 'function',
          hasAbortSignal: options?.signal instanceof AbortSignal,
        })),
      );

      const names = metadata.map((entry) => entry.name);
      expect(new Set(names).size).toBe(names.length);
      expect(names).toEqual(
        expect.arrayContaining([
          'snapshot',
          'query',
          'act',
          'get_profile',
          'list_projects',
          'get_project',
        ]),
      );

      for (const entry of metadata) {
        expect(entry.description, `${entry.name} needs a description`).toBeTruthy();
        expect(entry.inputSchema?.type, `${entry.name} needs an object inputSchema`).toBe('object');
        expect(entry.inputSchema?.properties, `${entry.name} needs schema properties`).toEqual(
          expect.any(Object),
        );
        expect(entry.hasExecute, `${entry.name} needs execute()`).toBe(true);
        expect(entry.hasAbortSignal, `${entry.name} should pass an AbortSignal`).toBe(true);
      }

      for (const name of ['get_profile', 'list_projects', 'get_project']) {
        const entry = metadata.find((item) => item.name === name);
        expect(entry?.annotations?.readOnlyHint, `${name} should be read-only`).toBe(true);
      }

      const getProjectSchema = metadata.find((item) => item.name === 'get_project')?.inputSchema;
      expect(getProjectSchema?.required).toEqual(['slug']);
      expect(getProjectSchema?.properties?.slug?.type).toBe('string');

      const results = await page.evaluate(async () => {
        const byName = new Map(window.webMcpTools.map(({ tool }) => [tool.name, tool]));
        return {
          snapshot: await byName.get('snapshot').execute({}),
          profile: await byName.get('get_profile').execute({}),
          projects: await byName.get('list_projects').execute({}),
          microlab: await byName.get('get_project').execute({ slug: 'hnh-microlab' }),
          nixos: await byName.get('get_project').execute({ slug: 'def-con-34-nixos' }),
          unknown: await byName.get('get_project').execute({ slug: 'does-not-exist' }),
          missing: await byName.get('get_project').execute({}),
        };
      });

      expect(Array.isArray(results.snapshot)).toBe(true);
      expect(results.snapshot.length).toBeGreaterThan(0);

      expect(results.profile).toMatchObject({
        name: 'Caden Rothzeid',
        summary: expect.stringContaining('cybersecurity'),
        focus: 'Cybersecurity & systems',
        stack: expect.arrayContaining(['Rust', 'Go', 'Python']),
        contact: { email: 'contact@cadenrothzeid.com' },
        links: {
          portfolio: expect.stringMatching(/\/$/),
          github: 'https://github.com/Caden64',
        },
      });

      expect(results.projects.projects).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            slug: 'hnh-microlab',
            title: 'HnH Microlab',
            summary: expect.stringContaining('Firecracker'),
            url: expect.stringMatching(/\/projects\/hnh-microlab$/),
          }),
          expect.objectContaining({
            slug: 'def-con-34-nixos',
            title: 'DEF CON 34 NixOS',
            summary: expect.stringContaining('NixOS'),
            url: expect.stringMatching(/\/projects\/def-con-34-nixos$/),
          }),
        ]),
      );

      expect(results.microlab).toMatchObject({
        slug: 'hnh-microlab',
        title: 'HnH Microlab',
        summary: expect.stringContaining('Firecracker'),
        url: expect.stringMatching(/\/projects\/hnh-microlab$/),
        repoUrl: 'https://github.com/Caden64/microlab-ansible',
        tags: expect.arrayContaining(['Firecracker', 'CTF']),
        star: {
          situation: expect.any(String),
          task: expect.any(String),
          action: expect.any(String),
          result: expect.any(String),
        },
        details: expect.stringContaining('Hackers and Hops'),
      });

      expect(results.nixos).toMatchObject({
        slug: 'def-con-34-nixos',
        title: 'DEF CON 34 NixOS',
        url: expect.stringMatching(/\/projects\/def-con-34-nixos$/),
        details: expect.stringContaining('NixOS'),
      });

      expect(results.unknown).toEqual({
        error: expect.stringMatching(/does-not-exist.*hnh-microlab/),
      });
      expect(results.missing).toEqual({
        error: expect.stringContaining('slug is required'),
      });

      expect(nestedProfile.links.portfolio).toBe(new URL('/', baseURL).href);
      expect(pageErrors).toEqual([]);
    } finally {
      await Promise.all([absentPage.close(), nestedPage.close()]);
    }
  },
);
