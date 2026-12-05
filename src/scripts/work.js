import '@ui-sdk/web/button';
import '@ui-sdk/web/field';
import '@ui-sdk/web/input';
import '@ui-sdk/web/toggle';
import { withSource } from '@ui-sdk/web/observe';
import { installTrackedSearch } from './search-analytics.js';

const search = document.querySelector('[data-project-search]');
if (search) {
  const field = search.closest('ui-input');
  const grid = document.querySelector('#projects-grid');
  const cards = [...grid.querySelectorAll('[data-project-card]')].map((card) => ({
    card,
    tags: JSON.parse(card.dataset.projectTags),
    text: card.dataset.searchText.toLocaleLowerCase(),
  }));
  const group = document.querySelector('#tag-filter-bar');
  const toggles = [...(group?.querySelectorAll('ui-toggle') ?? [])].map((toggle) => ({
    value: toggle.getAttribute('value'),
    tag: toggle.querySelector('[data-filter-tag]').dataset.filterTag,
  }));
  const count = document.querySelector('#project-count');
  const status = document.querySelector('#projects-status');
  const reset = document.querySelector('[data-reset-filters]').closest('ui-button');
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
    return visible;
  }

  function showTag() {
    const value = toggles.find((toggle) => toggle.tag === tag)?.value;
    if (group && value != null) group.value = [value];
  }

  function fromLocation() {
    const params = new URLSearchParams(location.search);
    const candidate = params.get('tag') ?? '';
    tag = toggles.some((toggle) => toggle.tag === candidate) ? candidate : '';
    const query = history.state?.projectSearchQuery ?? '';
    // Until ui-input mounts on the next microtask, its value setter leaves the native input alone.
    search.value = query;
    field.value = query;
    showTag();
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

  group?.addEventListener('valuechange', (event) => {
    const [value] = event.detail.value;
    // deselectable="false" doesn't stop api.setValue([]), so an empty value means All.
    if (value == null) {
      event.preventDefault();
      const source = event.detail.source;
      queueMicrotask(() => withSource(source, () => group.api.setValue([toggles[0].value])));
      return;
    }
    const next = toggles.find((toggle) => toggle.value === value)?.tag ?? '';
    if (next === tag) return;
    tag = next;
    const result_count = update('pushState');
    window.portfolioAnalytics?.capture('project_filter_changed', {
      surface: 'work',
      tag: tag || null,
      result_count,
    });
  });
  installTrackedSearch(search, 'work', () => update('replaceState'));
  reset.addEventListener('action', () => {
    field.value = '';
    tag = '';
    showTag();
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
