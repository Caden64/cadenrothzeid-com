import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const analytics = await readFile(new URL('../public/analytics.js', import.meta.url), 'utf8');
const preferenceKey = 'portfolio-analytics-opt-out';

function launch({
  hostname = 'caden.rothzeid.com',
  navigator = {},
  apiHost = '/e',
  uiHost = 'https://us.posthog.com',
  projectToken = 'phc_publicToken',
  storage = new Map(),
  hasScript = true,
  capture,
  withToggle = false,
} = {}) {
  const scripts = [];
  const events = [];
  const toggle = withToggle
    ? {
        localName: 'ui-toggle',
        attributes: new Map(),
        listeners: {},
        pressed: false,
        setAttribute(name, value) {
          this.attributes.set(name, value);
        },
        removeAttribute(name) {
          this.attributes.delete(name);
        },
        addEventListener(name, action) {
          this.listeners[name] = action;
        },
      }
    : null;
  const button = {
    parentElement: toggle,
    classList: { add() {} },
    hidden: true,
    setAttribute(name, value) {
      this[name] = value;
    },
    addEventListener(name, action) {
      this[name] = action;
    },
  };
  const document = {
    currentScript: hasScript ? { dataset: { projectToken, apiHost, uiHost } } : null,
    createElement() {
      return {
        remove() {
          this.removed = true;
        },
      };
    },
    querySelectorAll() {
      return [button];
    },
    head: {
      appendChild(script) {
        scripts.push(script);
      },
    },
  };
  const calls = [];
  const window = {
    localStorage: {
      getItem: (key) => storage.get(key),
      setItem: (key, value) => storage.set(key, value),
      removeItem: (key) => storage.delete(key),
    },
    addEventListener(name, handler) {
      this[name] = handler;
    },
    posthog: {
      init(token, config) {
        calls.push({ token, config });
        config.loaded({
          capture: capture ?? ((...args) => events.push(args)),
          opt_out_capturing: () => calls.push('opted out'),
          opt_in_capturing: () => calls.push('opted in'),
        });
      },
    },
  };
  runInNewContext(analytics, {
    window,
    document,
    navigator,
    location: { hostname, origin: `https://${hostname}` },
    setTimeout: (fn) => {
      window.fireTimeout = fn;
    },
    clearTimeout: () => {},
  });
  return { window, scripts, events, calls, button, toggle, storage };
}

test('analytics ignores preview hosts, missing configuration, and browser privacy signals', () => {
  for (const options of [
    { hostname: 'preview-caden.rothzeid.com' },
    { projectToken: '' },
    { apiHost: 'https://us.i.posthog.com' },
    { apiHost: '//attacker.example/e' },
    { uiHost: 'https://attacker.example' },
    { hasScript: false },
    { navigator: { globalPrivacyControl: true } },
    { navigator: { doNotTrack: '1' } },
  ]) {
    const { window, scripts, button } = launch(options);
    assert.equal(window.portfolioAnalytics, undefined);
    assert.equal(scripts.length, 0);
    assert.equal(button.hidden, true);
  }
});

test('analytics drains a bounded startup queue and uses immediate delivery after initialization', () => {
  const { window, scripts, calls, events } = launch();
  for (let index = 0; index < 50; index++)
    window.portfolioAnalytics.capture(`event-${index}`, { index });
  assert.equal(scripts[0].src, 'https://caden.rothzeid.com/e/static/array.js');
  assert.equal(scripts[0].async, true);
  scripts[0].onload();
  assert.equal(calls[0].config.api_host, 'https://caden.rothzeid.com/e');
  assert.equal(calls[0].config.ui_host, 'https://us.posthog.com');
  assert.equal(calls[0].config.respect_dnt, true);
  assert.equal(calls[0].config.session_recording.maskAllInputs, true);
  assert.equal(events.length, 25);
  window.portfolioAnalytics.capture('project_repo_clicked', { project_slug: 'portfolio' });
  assert.equal(events.at(-1)[0], 'project_repo_clicked');
  assert.equal(events.at(-1)[2].send_instantly, true);
});

test('analytics honors a saved opt-out before loading and permits explicit re-enabling', () => {
  const storage = new Map([[preferenceKey, '1']]);
  const { window, scripts, calls, events, button } = launch({ storage });
  assert.equal(button.hidden, false);
  assert.equal(button['aria-pressed'], 'true');
  window.portfolioAnalytics.capture('skipped');
  assert.equal(scripts.length, 0);
  button.click();
  assert.equal(storage.has(preferenceKey), false);
  assert.equal(button['aria-pressed'], 'false');
  scripts[0].onload();
  assert.equal(calls.at(-1), 'opted in');
  assert.equal(events.length, 0);
  button.click();
  assert.equal(storage.get(preferenceKey), '1');
  assert.equal(calls.at(-1), 'opted out');
  window.portfolioAnalytics.capture('also skipped');
  assert.equal(events.length, 0);
});

test('an opt-out or timeout during loading blocks late SDK initialization and queued events', () => {
  for (const duringLoad of [({ button }) => button.click(), ({ window }) => window.fireTimeout()]) {
    const state = launch();
    state.window.portfolioAnalytics.capture('pending');
    duringLoad(state);
    assert.equal(state.scripts[0].removed, true);
    state.scripts[0].onload();
    assert.equal(state.calls.length, 0);
    assert.equal(state.events.length, 0);
  }
});

test('analytics SDK failures do not interrupt the site interaction', () => {
  const { window, scripts } = launch({
    capture() {
      throw new Error('blocked');
    },
  });
  window.portfolioAnalytics.capture('queued');
  assert.doesNotThrow(() => scripts[0].onload());
  assert.doesNotThrow(() => window.portfolioAnalytics.capture('ready'));
});

test('analytics syncs ui-toggle before and after upgrade and across storage events', () => {
  const storage = new Map([[preferenceKey, '1']]);
  const { window, scripts, calls, button, toggle } = launch({ storage, withToggle: true });
  assert.equal(toggle.attributes.get('default-pressed'), '');
  assert.equal(toggle.attributes.has('pressed'), false);
  assert.equal(button['aria-pressed'], 'true');

  toggle.api = {};
  button.click();
  assert.equal(storage.get(preferenceKey), '1');

  toggle.listeners.pressedchange({ detail: { value: false } });
  assert.equal(storage.has(preferenceKey), false);
  assert.equal(toggle.pressed, false);
  scripts[0].onload();
  assert.equal(calls.at(-1), 'opted in');

  window.storage({ key: preferenceKey, newValue: '1' });
  assert.equal(toggle.pressed, true);
  assert.equal(calls.at(-1), 'opted out');
});
