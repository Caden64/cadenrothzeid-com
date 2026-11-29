const slug = new URLSearchParams(location.search).get('slug');
if (slug) {
  const link = [...document.querySelectorAll('[data-legacy-slug]')].find((item) =>
    item.dataset.legacySlug.split(' ').includes(slug),
  );
  if (link) location.replace(link.href);
  else {
    document.querySelector('[data-legacy-title]').textContent = 'Project not found';
    document.querySelector('[data-legacy-status]').textContent =
      'This project link may have changed. Choose one of the available posts below.';
  }
}
