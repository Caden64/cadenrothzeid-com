import { installTrackedSearch } from './search-analytics.js';

const search = document.querySelector('[data-project-search]');
if (search) {
  const grid = document.querySelector('#projects-grid');
  const cards = [...grid.querySelectorAll('[data-project-card]')].map((card) => ({
    card,
    tags: JSON.parse(card.dataset.projectTags),
    text: card.dataset.searchText.toLocaleLowerCase(),
  }));
  const buttons = [...document.querySelectorAll('[data-filter-tag]')];
  const count = document.querySelector('#project-count');
  const status = document.querySelector('#projects-status');
  const reset = document.querySelector('[data-reset-filters]');
  let tag = '';

  function render() {
    const words = search.value.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
    let visible = 0;
    for (const { card, tags, text } of cards) {
      const match = (!tag || tags.includes(tag)) && words.every((word) => text.includes(word));
      card.hidden = !match;
      if (match) visible++;
    }
    const message =
      visible === cards.length
        ? `${visible} ${visible === 1 ? 'project' : 'projects'}`
        : `${visible} of ${cards.length} projects`;
    if (count.textContent !== message) count.textContent = message;
    grid.dataset.count = String(visible);
    grid.hidden = visible === 0;
    status.hidden = visible > 0;
    for (const button of buttons)
      button.setAttribute('aria-pressed', String(button.dataset.filterTag === tag));
    return visible;
  }

  function fromLocation() {
    const params = new URLSearchParams(location.search);
    const candidate = params.get('tag') ?? '';
    tag = buttons.some((button) => button.dataset.filterTag === candidate) ? candidate : '';
    search.value = history.state?.projectSearchQuery ?? '';
    render();
  }

  function update(mode) {
    const url = new URL(location.href);
    const query = search.value.trim();
    if (tag) url.searchParams.set('tag', tag);
    else url.searchParams.delete('tag');
    if (url.href !== location.href || query !== (history.state?.projectSearchQuery ?? '')) {
      history[mode]({ ...history.state, projectSearchQuery: query }, '', url);
    }
    return render();
  }

  for (const button of buttons)
    button.addEventListener('click', () => {
      if (tag === button.dataset.filterTag) return;
      tag = button.dataset.filterTag;
      const result_count = update('pushState');
      window.portfolioAnalytics?.capture('project_filter_changed', {
        surface: 'work',
        tag: tag || null,
        result_count,
      });
    });
  installTrackedSearch(search, 'work', () => update('replaceState'));
  reset.addEventListener('click', () => {
    search.value = '';
    tag = '';
    const result_count = update('pushState');
    window.portfolioAnalytics?.capture('project_filters_reset', {
      surface: 'work',
      result_count,
    });
    search.focus({ preventScroll: true });
  });
  window.addEventListener('popstate', fromLocation);
  fromLocation();
  document.querySelectorAll('[data-filter-controls]').forEach((element) => {
    element.hidden = false;
  });
}

function redirectLegacyHash() {
  if (!location.hash.startsWith('#project-')) return;
  const slug = location.hash.slice('#project-'.length);
  const target = [...document.querySelectorAll('[data-legacy-slug]')].find((link) =>
    link.dataset.legacySlug.split(' ').includes(slug),
  );
  if (target) location.replace(target.href);
}
window.addEventListener('hashchange', redirectLegacyHash);
redirectLegacyHash();
