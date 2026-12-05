(() => {
  'use strict';

  // apiHost is the same-origin proxy path served by worker/index.js; uiHost is the PostHog app
  // for the region that proxy forwards to.
  const { projectToken, apiHost, uiHost } = document.currentScript?.dataset ?? {};
  if (
    location.hostname !== 'caden.rothzeid.com' ||
    !/^phc_[a-z\d]+$/i.test(projectToken ?? '') ||
    !/^\/[a-z\d-]+$/i.test(apiHost ?? '') ||
    !['https://us.posthog.com', 'https://eu.posthog.com'].includes(uiHost) ||
    window.portfolioAnalytics
  )
    return;
  const api = location.origin + apiHost;
  if (
    navigator.globalPrivacyControl === true ||
    [navigator.doNotTrack, window.doNotTrack, navigator.msDoNotTrack].some((value) =>
      /^(1|yes)$/i.test(value),
    )
  )
    return;

  const preferenceKey = 'portfolio-analytics-opt-out';
  let optedOut;
  try {
    optedOut = window.localStorage.getItem(preferenceKey) === '1';
  } catch {
    return;
  }

  const buttons = document.querySelectorAll('[data-analytics-opt-out]');
  const pending = [];
  let client;
  let sdk;
  let timer;

  window.portfolioAnalytics = {
    capture(event, properties) {
      if (optedOut) return;
      if (client) {
        try {
          client.capture(event, properties, { send_instantly: true });
        } catch {
          // Capturing an event is independent of the interaction it measures.
        }
      } else if (sdk && pending.length < 25) {
        pending.push([event, properties]);
      }
    },
  };

  function stopLoading() {
    clearTimeout(timer);
    sdk?.remove();
    sdk = undefined;
    pending.length = 0;
  }

  function loadAnalytics(resume = false) {
    if (optedOut || sdk || client) return;
    const script = document.createElement('script');
    sdk = script;
    script.src = `${api}/static/array.js`;
    script.async = true;
    script.crossOrigin = 'anonymous';
    script.onerror = () => {
      if (sdk === script) stopLoading();
    };
    script.onload = () => {
      if (sdk !== script || optedOut) return;
      try {
        window.posthog.init(projectToken, {
          api_host: api,
          ui_host: uiHost,
          defaults: '2026-05-30',
          persistence: 'localStorage',
          person_profiles: 'never',
          respect_dnt: true,
          capture_pageview: true,
          capture_pageleave: true,
          autocapture: true,
          capture_performance: true,
          mask_all_text: true,
          mask_all_element_attributes: true,
          disable_capture_url_hashes: true,
          before_send: (event) => (optedOut ? null : event),
          disable_session_recording: false,
          session_recording: { maskAllInputs: true, maskTextSelector: '[data-analytics-private]' },
          loaded(ready) {
            if (optedOut) {
              ready.opt_out_capturing();
              return;
            }
            if (sdk !== script) return;
            clearTimeout(timer);
            client = ready;
            if (resume) client.opt_in_capturing({ captureEventName: false });
            for (const [event, properties] of pending.splice(0))
              window.portfolioAnalytics.capture(event, properties);
          },
        });
      } catch {
        stopLoading();
      }
    };
    timer = setTimeout(stopLoading, 10_000);
    document.head.appendChild(script);
  }

  function toggleOf(button) {
    const parent = button.parentElement;
    return parent?.localName === 'ui-toggle' ? parent : null;
  }

  function showPreference(button) {
    const toggle = toggleOf(button);
    if (toggle?.api) {
      toggle.pressed = optedOut;
      return;
    }
    button.setAttribute('aria-pressed', String(optedOut));
    if (!toggle) return;
    if (optedOut) toggle.setAttribute('default-pressed', '');
    else toggle.removeAttribute('default-pressed');
  }

  function updatePreference(value) {
    optedOut = value;
    for (const button of buttons) showPreference(button);
    try {
      if (optedOut) {
        stopLoading();
        client?.opt_out_capturing();
      } else if (client) {
        client.opt_in_capturing({ captureEventName: false });
      } else {
        loadAnalytics(true);
      }
    } catch {
      // Leave the site preference in effect if the SDK is unavailable.
    }
  }

  function choosePreference(value) {
    if (value === optedOut) return;
    try {
      if (value) window.localStorage.setItem(preferenceKey, '1');
      else window.localStorage.removeItem(preferenceKey);
    } catch {
      // The action still applies in this tab.
    }
    updatePreference(value);
  }

  for (const button of buttons) {
    const toggle = toggleOf(button);
    button.hidden = false;
    button.classList.add('ph-no-capture');
    showPreference(button);
    // An upgraded <ui-toggle> reports clicks and agent changes alike through pressedchange.
    button.addEventListener('click', () => {
      if (!toggle?.api) choosePreference(!optedOut);
    });
    toggle?.addEventListener('pressedchange', (event) => choosePreference(event.detail.value));
  }
  window.addEventListener('storage', (event) => {
    if (event.key === preferenceKey && optedOut !== (event.newValue === '1'))
      updatePreference(event.newValue === '1');
  });
  loadAnalytics();
})();
