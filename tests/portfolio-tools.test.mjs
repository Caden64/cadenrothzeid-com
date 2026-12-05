import assert from 'node:assert/strict';
import { test } from 'node:test';
import { portfolioTools, registerPortfolioTools } from '../src/scripts/portfolio-tools.mjs';

test('registerPortfolioTools is a no-op without document.modelContext', () => {
  const originalDocument = globalThis.document;
  try {
    delete globalThis.document;
    assert.doesNotThrow(() => registerPortfolioTools()());

    globalThis.document = {};
    assert.doesNotThrow(() => registerPortfolioTools()());
  } finally {
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
  }
});

test('registerPortfolioTools registers each tool once per modelContext and aborts on cleanup', () => {
  const originalDocument = globalThis.document;
  const calls = [];
  const modelContext = {
    registerTool(tool, options) {
      calls.push({ tool, options });
      return Promise.resolve();
    },
  };
  try {
    globalThis.document = { modelContext };
    const unregisterFirst = registerPortfolioTools();
    const unregisterSecond = registerPortfolioTools();

    assert.equal(unregisterSecond, unregisterFirst);
    assert.equal(calls.length, portfolioTools.length);
    assert.deepEqual(
      calls.map(({ tool }) => tool.name),
      ['get_profile', 'list_projects', 'get_project'],
    );
    assert.ok(calls.every(({ options }) => options?.signal instanceof AbortSignal));
    assert.ok(calls.every(({ options }) => !options.signal.aborted));

    unregisterFirst();
    assert.ok(calls.every(({ options }) => options.signal.aborted));

    const unregisterAgain = registerPortfolioTools();
    assert.equal(calls.length, portfolioTools.length * 2);
    unregisterAgain();
  } finally {
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
  }
});
