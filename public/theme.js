document.documentElement.dataset.js = '';
try {
  if (localStorage.getItem('portfolio-theme') === 'light')
    document.documentElement.dataset.theme = 'light';
} catch {
  // Storage can be disabled in the current browsing context.
}
