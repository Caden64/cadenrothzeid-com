export function installTrackedSearch(input, surface, renderResults) {
  let timer;
  let properties;

  function capture() {
    clearTimeout(timer);
    const pending = properties;
    properties = undefined;
    if (pending) window.portfolioAnalytics?.capture('portfolio_search_used', pending);
  }

  input.addEventListener('input', () => {
    const result_count = renderResults();
    clearTimeout(timer);
    properties = {
      surface,
      query_length: Math.min(input.value.trim().length, 256),
      result_count,
    };
    timer = setTimeout(capture, 350);
  });
  input.addEventListener('blur', capture);
  window.addEventListener('pagehide', capture);
}
