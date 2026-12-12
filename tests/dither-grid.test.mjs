import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { ungriddedDither } from '../lint/rules/site-dither-grid.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const tile =
  "url('data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 width=%278%27 height=%278%27%3E%3Cpath d=%27M0 0h2v2H0zM4 4h2v2H4z%27 fill=%27%23f472b6%27/%3E%3C/svg%3E')";

test('an 8px dither image without the document grid is rejected', () => {
  assert.deepEqual(ungriddedDither(`.search-field {\n  background-image: ${tile};\n}\n`), [
    '.search-field',
  ]);
});

test('the same dither passes when the rule sets the grid offset', () => {
  const css = `.search-field {\n  background-image: ${tile};\n  background-position: var(--dither-x, 0px) var(--dither-y, 0px);\n}\n`;
  assert.deepEqual(ungriddedDither(css), []);
});

test('the current stylesheet keeps every 8px dither on the document grid', () => {
  assert.deepEqual(ungriddedDither(readFileSync(`${root}/src/styles/site.css`, 'utf8')), []);
});

test('dither added for tags, buttons, and the search field was off the grid until the position rule', (t) => {
  const revisions = {
    '6503c8e': ['.tag-chip', '.btn'],
    '5eff958': ['.search-field'],
    '383a26c': ['.search-field'],
  };
  let sawHistory = false;
  for (const [revision, selectors] of Object.entries(revisions)) {
    if (spawnSync('git', ['cat-file', '-e', `${revision}^{commit}`], { cwd: root }).status !== 0) {
      continue;
    }
    sawHistory = true;
    const css = execFileSync('git', ['show', `${revision}:src/styles/site.css`], {
      cwd: root,
      encoding: 'utf8',
    });
    const missing = ungriddedDither(css);
    for (const selector of selectors) {
      assert.ok(missing.includes(selector), `${revision} should report ${selector}`);
    }
  }
  if (!sawHistory) t.skip('checkout has no history for the dither commits');
});
