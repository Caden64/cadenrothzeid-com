import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

const normalize = (path) => path.replaceAll('\\', '/');
const PLAYWRIGHT = new Set(['@playwright/test', 'playwright', 'playwright-core']);
const BROWSERS = new Set(['chromium', 'firefox', 'webkit']);
const ASTRO_CLI = /(^|\/)astro\/bin\/astro\.mjs$/;

// The entries of `heavy_unit_set=( … )` in scripts/ci-validate.sh, or undefined without one.
function heavyUnits(script) {
  const body = script.match(/^heavy_unit_set=\(([\s\S]*?)\)/m)?.[1];
  if (body === undefined) return undefined;
  return new Set(
    body
      .split('\n')
      .map((line) =>
        line
          .replace(/#.*/, '')
          .trim()
          .replace(/^["']|["']$/g, ''),
      )
      .filter(Boolean),
  );
}

export default {
  meta: {
    type: 'problem',
    docs: {
      description:
        "A unit test that launches a browser or runs the Astro CLI must be listed in heavy_unit_set in scripts/ci-validate.sh. CI then runs it apart from the light tests and drains it before Playwright e2e and astro check start, so the two never compete for the runner's single CPU and 1 GB of memory.",
    },
    schema: [],
  },
  create(context) {
    const file = normalize(context.filename);
    if (!/(^|\/)tests\/[^/]+\.test\.mjs$/.test(file)) return {};
    const scriptPath = join(dirname(context.filename), '..', 'scripts', 'ci-validate.sh');
    if (!existsSync(scriptPath)) return {};
    const entry = `tests/${basename(context.filename)}`;
    let reported = false;
    const check = (node, why) => {
      if (reported) return;
      const heavy = heavyUnits(readFileSync(scriptPath, 'utf8'));
      if (heavy?.has(entry)) return;
      reported = true;
      context.report({
        node,
        message: heavy
          ? `This test ${why}; add "${entry}" to heavy_unit_set in scripts/ci-validate.sh so it never runs beside the post-build checks.`
          : `This test ${why}, but scripts/ci-validate.sh has no heavy_unit_set; partition heavy unit tests and wait for them before the post-build checks.`,
      });
    };
    return {
      ImportDeclaration(node) {
        if (!PLAYWRIGHT.has(node.source.value)) return;
        const browser = node.specifiers.find(
          (s) => s.type === 'ImportSpecifier' && BROWSERS.has(s.imported.name ?? s.imported.value),
        );
        if (browser) check(browser, `launches ${browser.imported.name ?? browser.imported.value}`);
      },
      Literal(node) {
        if (typeof node.value === 'string' && ASTRO_CLI.test(node.value))
          check(node, 'runs the Astro CLI');
      },
      CallExpression(node) {
        // join(modules, 'astro', 'bin', 'astro.mjs')
        const parts = node.arguments
          .filter((arg) => arg.type === 'Literal' && typeof arg.value === 'string')
          .map((arg) => arg.value)
          .join('/');
        if (ASTRO_CLI.test(parts)) check(node, 'runs the Astro CLI');
      },
    };
  },
};
