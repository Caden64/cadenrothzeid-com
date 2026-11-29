(() => {
  "use strict";

  const { projectToken, apiHost } = document.currentScript.dataset;
  if (!projectToken || location.hostname !== "caden.rothzeid.com") return;

  // Deep-linked projects can open before the analytics SDK finishes loading.
  const pending = [];
  window.portfolioAnalytics = {
    capture(event, properties) {
      pending.push([event, properties]);
    },
  };

  const sdk = document.createElement("script");
  const assetHost = new URL(apiHost);
  if (["us.i.posthog.com", "eu.i.posthog.com"].includes(assetHost.hostname)) {
    assetHost.hostname = assetHost.hostname.replace(".i.", "-assets.i.");
  }
  sdk.src = assetHost.href.replace(/\/$/, "") + "/static/array.js";
  sdk.async = true;
  sdk.crossOrigin = "anonymous";
  sdk.onload = () => {
    window.posthog.init(projectToken, {
      api_host: apiHost,
      defaults: "2026-05-30",
      capture_pageview: true,
      capture_pageleave: true,
      autocapture: true,
      capture_performance: true,
      disable_session_recording: false,
      session_recording: { maskAllInputs: true },
      loaded(client) {
        window.portfolioAnalytics = client;
        for (const [event, properties] of pending) client.capture(event, properties);
        pending.length = 0;
      },
    });
  };
  sdk.onerror = () => {
    delete window.portfolioAnalytics;
    pending.length = 0;
  };
  document.head.appendChild(sdk);
})();
