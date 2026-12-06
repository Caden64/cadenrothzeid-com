// Property-based regression tests for fixed bugs that only show in a real browser.
// The Node-side regressions live in tests/bug-regressions.test.mjs.
import { test, expect } from '@playwright/test';
import fc from 'fast-check';

// Both behaviors need a fine pointer or are page logic that does not depend on the viewport.
const desktopOnly = { tag: '@desktop-only' };

test(
  'the identity tile background covers every pointer parallax offset (#22)',
  desktopOnly,
  async ({ page }) => {
    // #22: the dither layer had `inset: 0` while the pointer shifted it up to 8px, exposing a gap
    // at the tile's right or bottom edge.
    test.setTimeout(120_000);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.goto('/');
    const tile = page.locator('.tile-identity');
    await expect(tile).toBeVisible();

    const measure = () =>
      tile.evaluate(async (element) => {
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const after = getComputedStyle(element, '::after');
        const px = (value) => Number.parseFloat(value) || 0;
        return {
          shift: ['--pointer-x', '--pointer-y'].map((name) =>
            px(element.style.getPropertyValue(name)),
          ),
          // Computed `translate` omits a zero y value ("4px"), and is "none" at rest.
          translate: [...(after.translate === 'none' ? [] : after.translate.split(' ')), '0', '0']
            .slice(0, 2)
            .map(px),
          inset: ['top', 'right', 'bottom', 'left'].map((side) => px(after[side])),
        };
      });

    const position = fc.double({ min: -0.25, max: 1.25, noNaN: true });
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1024, max: 1920 }),
        fc.integer({ min: 700, max: 1200 }),
        position,
        position,
        async (width, height, fx, fy) => {
          await page.setViewportSize({ width, height });
          await tile.scrollIntoViewIfNeeded();
          const box = await tile.boundingBox();
          await page.mouse.move(box.x + fx * box.width, box.y + fy * box.height);
          const { shift, translate, inset } = await measure();
          const [top, right, bottom, left] = inset.map((value) => -value);
          // The target offset and any in-between transition frame must stay inside the bleed.
          for (const [x, y] of [shift, translate]) {
            expect(Math.abs(x)).toBeLessThanOrEqual(Math.min(left, right));
            expect(Math.abs(y)).toBeLessThanOrEqual(Math.min(top, bottom));
          }
        },
      ),
      { numRuns: 25 },
    );

    // Guard against a vacuous pass: the far corner must produce the full offset.
    const box = await tile.boundingBox();
    await page.mouse.move(box.x + box.width - 1, box.y + box.height - 1);
    const { shift } = await measure();
    expect(shift.map(Math.abs)).toEqual([8, 8]);
  },
);

test(
  'copy feedback and its toast follow the latest click for any click timing (#14, #13)',
  desktopOnly,
  async ({ page }) => {
    // #14: the label's reset timer from an earlier click could clear "Copied" right after a
    // later click. #13: the toast region showed as an empty box when it had no message.
    test.setTimeout(180_000);
    const labelMs = 2000;
    const toastMs = 2400;
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => {} } });
    });
    await page.clock.install();
    const copy = page.getByRole('button', { name: 'Copy email address' });
    const label = copy.locator('[data-copy-label]');
    const toasts = page.getByRole('region', { name: 'Notifications' }).getByRole('listitem');

    async function expectState(sinceClick) {
      await expect(label).toHaveText(sinceClick < labelMs ? 'Copied' : 'Copy');
      // An empty toast is never visible, whatever the timing.
      await expect(toasts.filter({ visible: true, hasNotText: /\S/ })).toHaveCount(0);
      const shown = toasts.filter({ visible: true, hasText: 'Email copied' });
      if (sinceClick < toastMs) await expect(shown).not.toHaveCount(0);
      else await expect(shown).toHaveCount(0);
    }

    // Keep every pause clear of the 2000 and 2400 ms boundaries so timer rounding can't flake.
    const pause = fc.oneof(
      fc.integer({ min: 0, max: 1900 }),
      fc.integer({ min: 2100, max: 2300 }),
      fc.integer({ min: 2500, max: 5000 }),
    );
    await fc.assert(
      fc.asyncProperty(
        fc.array(pause, { minLength: 1, maxLength: 5 }),
        pause,
        async (gaps, tail) => {
          await page.goto('/');
          await expect(copy).toBeVisible();
          // Freeze time after loading so click and assertion latency cannot consume a window.
          const now = await page.evaluate(() => Date.now());
          await page.clock.pauseAt(now + 60_000);
          await copy.click();
          await expectState(0);
          for (const gap of gaps) {
            await page.clock.fastForward(gap);
            await expectState(gap);
            await copy.click();
            await expectState(0);
          }
          await page.clock.fastForward(tail);
          await expectState(tail);
        },
      ),
      { numRuns: 8 },
    );
  },
);

test(
  'every dithered block shares one dot grid and repeats the cursor halo',
  desktopOnly,
  async ({ page }) => {
    // The halo used to light only tiles and project cards; other opaque dithered blocks hid it,
    // and each block's resting dots started at its own corner, off the halo's grid.
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.goto('/');
    const frames = () =>
      page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      );
    // Where the first dot of a layer's pattern lands on the document, mod 8.
    const gridOf = (node, pseudo) => {
      const bounds = node.getBoundingClientRect();
      const [x, y] = getComputedStyle(node, pseudo)
        .backgroundPosition.split(' ')
        .map((value) => Number.parseFloat(value) || 0);
      const mod8 = (value) => Math.round(((value % 8) + 8) % 8) % 8;
      return [
        mod8(bounds.left + node.clientLeft + scrollX + x),
        mod8(bounds.top + node.clientTop + scrollY + y),
      ];
    };

    await frames();
    const resting = await page.evaluate(
      ([source]) => {
        const gridOf = new Function(`return ${source}`)();
        const blocks = document.querySelectorAll(
          '.tile, .project-card, .site-header, .btn, .tag-chip, .stack-list :is(a, span), .role-pill, .count-pill, .copy-pill',
        );
        return [...blocks]
          .filter((node) => node.getClientRects().length)
          .map((node) => gridOf(node).join(','));
      },
      [gridOf.toString()],
    );
    expect(resting.length).toBeGreaterThan(5);
    expect(new Set(resting)).toEqual(new Set(['0,0']));

    const measure = (element, pseudo) =>
      element.evaluate(
        async (node, [pseudo, source]) => {
          await new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          );
          const gridOf = new Function(`return ${source}`)();
          const layer = getComputedStyle(node, pseudo);
          return {
            halo: node.hasAttribute('data-pointer-halo'),
            opacity: layer.opacity,
            // The layer must receive the cursor position, not its parked -300px default.
            centred: !layer.maskImage.includes('-300px'),
            // Hover lifts move a block, so compare against its own resting dots.
            sameGrid: gridOf(node, pseudo).join() === gridOf(node).join(),
          };
        },
        [pseudo, gridOf.toString()],
      );

    const viewport = page.viewportSize();
    for (const [selector, pseudo] of [
      ['.tile', '::before'],
      ['.site-header', '::before'],
      ['.stack-list :is(a, span)', '::after'],
      ['.btn:visible', '::before'],
      ['.search-field:visible', '::before'],
    ]) {
      const element = page.locator(selector).first();
      if (!(await element.isVisible())) continue;
      await element.scrollIntoViewIfNeeded();
      // Scrolling resets the halo, so let its scroll event pass before moving.
      await frames();
      const box = await element.boundingBox();
      await page.mouse.move(box.x + box.width / 2 + 3, box.y + box.height / 2 + 3);
      await expect
        .poll(() => measure(element, pseudo), { message: selector })
        .toEqual({ halo: true, opacity: '1', centred: true, sameGrid: true });

      // The far viewport corner is well outside the 180px reach.
      const x = box.x + box.width / 2 < viewport.width / 2 ? viewport.width - 1 : 0;
      const y = box.y + box.height / 2 < viewport.height / 2 ? viewport.height - 1 : 0;
      const dx = Math.max(box.x - x, 0, x - box.x - box.width);
      const dy = Math.max(box.y - y, 0, y - box.y - box.height);
      if (Math.hypot(dx, dy) < 200) continue;
      await page.mouse.move(x, y);
      await expect.poll(async () => (await measure(element, pseudo)).halo).toBe(false);
    }
  },
);
