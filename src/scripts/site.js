import '@ui-sdk/web/button';
import '@ui-sdk/web/dialog';
import '@ui-sdk/web/field';
import '@ui-sdk/web/input';
import '@ui-sdk/web/progress';
import { createToaster } from '@ui-sdk/web/toast';
import '@ui-sdk/web/toggle';
import './agent.js';
import { installTrackedSearch } from './search-analytics.js';

const root = document.documentElement;
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const toaster = createToaster({ duration: 2400 });
document.querySelector('#live-toast').toaster = toaster;

function announce(message) {
  toaster.dismiss();
  toaster(message);
}

async function copyText(value) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value);
      return;
    } catch {
      // Try the selection API when clipboard permissions are unavailable.
    }
  }
  const previous = document.activeElement;
  const input = document.createElement('textarea');
  input.className = 'clipboard-fallback';
  input.value = value;
  input.readOnly = true;
  document.body.append(input);
  try {
    input.select();
    if (!document.execCommand('copy')) throw new Error('Clipboard unavailable');
  } finally {
    input.remove();
    previous?.focus({ preventScroll: true });
  }
}

for (const button of document.querySelectorAll('[data-copy-email]')) {
  button.hidden = false;
  let reset;
  const label = button.querySelector('[data-copy-label]');
  button.closest('ui-button').addEventListener('action', (event) => {
    event.detail.waitUntil(
      (async () => {
        try {
          await copyText(button.dataset.copyEmail);
          clearTimeout(reset);
          button.dataset.copied = '';
          label.textContent = 'Copied';
          reset = setTimeout(() => {
            delete button.dataset.copied;
            label.textContent = 'Copy';
          }, 2000);
          announce('Email copied to clipboard');
          window.portfolioAnalytics?.capture('contact_intent', { method: 'copy' });
        } catch {
          announce('Could not copy the email address. The address is in the contact card.');
        }
      })(),
    );
  });
}

for (const button of document.querySelectorAll('[data-share-url]')) {
  button.hidden = false;
  button.closest('ui-button').addEventListener('action', (event) => {
    event.detail.waitUntil(
      (async () => {
        try {
          await copyText(button.dataset.shareUrl);
          announce('Project link copied to clipboard');
          window.portfolioAnalytics?.capture('project_shared', {
            project_slug: button.dataset.shareSlug,
            method: 'copy',
          });
        } catch {
          announce('Could not copy the project link. You can copy it from the address bar.');
        }
      })(),
    );
  });
}

function trackLink(event) {
  if (event.type === 'auxclick' && event.button !== 1) return;
  const link = event.target.closest?.('a[href]');
  if (!link) return;
  const { projectSlug, projectAction, surface, socialPlatform, projectTag, projectDirection } =
    link.dataset;
  if (link.protocol === 'mailto:') {
    window.portfolioAnalytics?.capture('contact_intent', { method: 'mailto' });
  } else if (link.hasAttribute('data-resume-link')) {
    window.portfolioAnalytics?.capture('resume_clicked', { surface });
  } else if (socialPlatform) {
    window.portfolioAnalytics?.capture('social_link_clicked', {
      surface,
      platform: socialPlatform,
    });
  } else if (projectTag) {
    window.portfolioAnalytics?.capture('project_tag_clicked', { surface, tag: projectTag });
  } else if (projectSlug && projectDirection) {
    window.portfolioAnalytics?.capture('project_navigation_clicked', {
      surface,
      project_slug: projectSlug,
      target_project_slug: link.dataset.targetProjectSlug,
      direction: projectDirection,
    });
  } else if (projectSlug && projectAction) {
    const eventName = {
      repo: 'project_repo_clicked',
      demo: 'project_demo_clicked',
      visit: 'project_link_clicked',
    }[projectAction];
    if (eventName) window.portfolioAnalytics?.capture(eventName, { project_slug: projectSlug });
  }
}

document.addEventListener('click', trackLink, true);
document.addEventListener('auxclick', trackLink, true);
const post = document.querySelector('[data-post-slug]');
if (post)
  window.portfolioAnalytics?.capture('project_viewed', { project_slug: post.dataset.postSlug });

const themeButton = document.querySelector('[data-theme-toggle]');
const themeToggle = themeButton?.closest('ui-toggle');
if (themeToggle) {
  function setTheme(light) {
    if (light) root.dataset.theme = 'light';
    else delete root.dataset.theme;
    themeToggle.pressed = light;
    document.querySelector('meta[name="theme-color"]').content = light ? '#f6f1f5' : '#101114';
  }
  setTheme(root.dataset.theme === 'light');
  themeButton.hidden = false;
  themeToggle.addEventListener('pressedchange', (event) => {
    const light = event.detail.value;
    setTheme(light);
    try {
      localStorage.setItem('portfolio-theme', light ? 'light' : 'dark');
    } catch {
      // Theme still applies on this page if local storage is unavailable.
    }
  });
  window.addEventListener('storage', (event) => {
    if (event.key === 'portfolio-theme') setTheme(event.newValue === 'light');
  });
}

for (const image of document.querySelectorAll('[data-cover-image]')) {
  function useFallback() {
    image.hidden = true;
  }
  if (image.complete && image.naturalWidth === 0) useFallback();
  image.addEventListener('error', useFallback, { once: true });
}

const dialogs = [...document.querySelectorAll('ui-dialog')];
const anyDialogOpen = () => dialogs.some((dialog) => dialog.open);

function installDialog(dialog, onOpen) {
  if (!dialog) return false;
  const content = dialog.querySelector('ui-dialog-content');
  dialog.addEventListener('openchange', (event) => {
    if (!event.detail.value) return;
    if (dialogs.some((other) => other !== dialog && other.open)) {
      event.preventDefault();
    } else {
      onOpen?.();
    }
  });
  dialog.addEventListener('openchangecomplete', (event) => {
    if (!event.detail.value) content.dispatchEvent(new Event('close'));
  });
  return true;
}

const command = document.querySelector('[data-command-dialog]');
const commandContent = command?.querySelector('ui-dialog-content');
const commandOpen = document.querySelector('[data-command-open]');
const commandInput = command?.querySelector('[data-command-search]');
const commandEntries = [...(command?.querySelectorAll('[data-command-entry]') ?? [])];
const commandEmpty = command?.querySelector('[data-command-empty]');
let commandResize;
let commandQuery = '';
const filterCommand = () => {
  const animate = command.open && !reducedMotion.matches;
  // Read the current (possibly mid-animation) height before the results change.
  const from = animate ? commandContent.getBoundingClientRect().height : 0;
  const words = commandInput.value.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
  const revealed = [];
  let visible = 0;
  for (const entry of commandEntries) {
    const text = `${entry.textContent} ${entry.dataset.commandEntry}`.toLocaleLowerCase();
    const wasHidden = entry.hidden;
    entry.hidden = !words.every((word) => text.includes(word));
    if (!entry.hidden) {
      visible++;
      if (wasHidden) revealed.push(entry);
    }
  }
  if (commandEmpty.hidden && visible === 0) revealed.push(commandEmpty);
  commandEmpty.hidden = visible > 0;
  if (animate) {
    commandResize?.cancel();
    const to = commandContent.getBoundingClientRect().height;
    const timing = { duration: 240, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' };
    if (Math.abs(to - from) > 1) {
      commandResize = commandContent.animate(
        { height: [`${from}px`, `${to}px`], overflow: ['clip', 'clip'] },
        timing,
      );
    }
    for (const element of revealed) {
      element.animate({ opacity: [0, 1], translate: ['0 -0.25rem', '0 0'] }, timing);
    }
  }
  return visible;
};
if (
  installDialog(command, () => {
    commandInput.closest('ui-input').value = commandQuery;
    commandQuery = '';
    filterCommand();
  })
) {
  commandOpen.hidden = false;
  for (const button of document.querySelectorAll('[data-command-query]')) {
    button.disabled = false;
    button.addEventListener('click', () => {
      if (command.open || anyDialogOpen()) return;
      commandQuery = button.dataset.commandQuery;
      command.api.setOpen(true);
    });
  }
  // An agent's setValue fires input too, so this also filters for it.
  installTrackedSearch(commandInput, 'command_palette', filterCommand);
  command.addEventListener('click', (event) => {
    if (event.target.closest('a[href]')) command.api.setOpen(false);
  });
  document.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      if (command.open) command.api.setOpen(false);
      else if (!anyDialogOpen()) command.api.setOpen(true);
    }
  });
  command.addEventListener('keydown', (event) => {
    const results = commandEntries
      .filter((entry) => !entry.hidden)
      .map((entry) => entry.querySelector('a'));
    if (!results.length) return;
    if (event.key === 'Enter' && event.target === commandInput) {
      event.preventDefault();
      results[0].click();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const index = results.indexOf(document.activeElement);
      if (event.target !== commandInput && index < 0) return;
      const step = event.key === 'ArrowDown' ? 1 : -1;
      const next =
        index < 0
          ? step > 0
            ? 0
            : results.length - 1
          : (index + step + results.length) % results.length;
      event.preventDefault();
      results[next].focus();
    }
  });
}

const gallery = document.querySelector('[data-gallery-dialog]');
if (gallery) {
  const photos = [...document.querySelectorAll('[data-gallery-image]')];
  const frame = gallery.querySelector('[data-gallery-full-image]');
  const caption = gallery.querySelector('[data-gallery-caption]');
  const position = gallery.querySelector('[data-gallery-position]');
  const status = gallery.querySelector('[data-gallery-status]');
  const close = gallery.querySelector('[data-gallery-close]');
  let index = 0;
  const renderPhoto = (next) => {
    index = (next + photos.length) % photos.length;
    const link = photos[index];
    const photo = document.createElement('img');
    photo.alt = link.querySelector('img').alt;
    photo.src = link.href;
    photo.addEventListener(
      'error',
      () => {
        const fallback = document.createElement('a');
        fallback.href = link.href;
        fallback.textContent = 'Open the original image';
        if (frame.contains(photo)) frame.replaceChildren(fallback);
      },
      { once: true },
    );
    if (frame.contains(document.activeElement)) close.focus({ preventScroll: true });
    frame.replaceChildren(photo);
    caption.textContent = link.dataset.caption;
    caption.hidden = !caption.textContent;
    position.textContent = `Image ${index + 1} of ${photos.length}`;
    const description = photo.alt || caption.textContent;
    status.textContent = [position.textContent, description].filter(Boolean).join('. ');
  };
  installDialog(gallery, () => {
    if (!frame.childElementCount && photos.length) renderPhoto(0);
  });
  const galleryOpen = document.querySelector('[data-gallery-open]');
  if (galleryOpen) galleryOpen.hidden = false;
  photos.forEach((link, i) =>
    link.addEventListener('click', (event) => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      event.preventDefault();
      // Focus returns to the element focused before opening, and Safari doesn't focus clicked links.
      link.focus({ preventScroll: true });
      renderPhoto(i);
      gallery.api.setOpen(true);
    }),
  );
  gallery.querySelectorAll('[data-gallery-step]').forEach((button) => {
    button
      .closest('ui-button')
      .addEventListener('action', () => renderPhoto(index + Number(button.dataset.galleryStep)));
  });
  gallery.addEventListener('keydown', (event) => {
    if (photos.length < 2 || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    renderPhoto(index + (event.key === 'ArrowLeft' ? -1 : 1));
  });
}

// The table of contents is a collapsible card on narrow screens. In the wide
// layout it sits open in the side column, so it is held open there.
const tocDetails = document.querySelector('.post-toc [data-toc]');
const tocSummary = tocDetails?.querySelector('summary');
const tocThumb = tocDetails?.querySelector('.toc-thumb');
const tocWide = matchMedia('(min-width: 70rem)');
const syncTocLayout = () => {
  if (!tocDetails || !tocSummary) return;
  if (tocWide.matches) {
    tocDetails.open = true;
    tocSummary.tabIndex = -1;
  } else {
    tocSummary.removeAttribute('tabindex');
  }
};
tocDetails?.addEventListener('toggle', () => {
  if (tocWide.matches && !tocDetails.open) tocDetails.open = true;
});
syncTocLayout();

// Highlight the table-of-contents entry for the section being read, and slide the
// rail thumb to it in the wide layout.
const tocLinks = [...document.querySelectorAll('.post-toc a[href^="#"]')];
const tocTargets = tocLinks
  .map((link) => [link, document.getElementById(decodeURIComponent(link.hash.slice(1)))])
  .filter(([, heading]) => heading);
if (tocTargets.length) {
  let frame = 0;
  let current = null;
  const placeThumb = () => {
    if (!tocThumb) return;
    const track = tocThumb.parentElement;
    if (!tocWide.matches || !current || !track) {
      tocThumb.hidden = true;
      delete tocThumb.dataset.ready;
      return;
    }
    tocThumb.hidden = false;
    tocThumb.style.translate = `0 ${current.offsetTop}px`;
    tocThumb.style.height = `${current.offsetHeight}px`;
    // Animate moves only after the first placement, so the thumb does not slide in on load.
    if (!tocThumb.dataset.ready) requestAnimationFrame(() => (tocThumb.dataset.ready = ''));
    // Keep the active entry visible when the rail itself scrolls.
    const top = current.offsetTop;
    const bottom = top + current.offsetHeight;
    if (top < track.scrollTop) track.scrollTop = top - 8;
    else if (bottom > track.scrollTop + track.clientHeight)
      track.scrollTop = bottom - track.clientHeight + 8;
  };
  const paint = () => {
    frame = 0;
    let active = tocTargets[0][0];
    for (const [link, heading] of tocTargets) {
      if (heading.getBoundingClientRect().top > innerHeight * 0.3) break;
      active = link;
    }
    if (active !== current) {
      current?.removeAttribute('aria-current');
      active.setAttribute('aria-current', 'location');
      current = active;
    }
    placeThumb();
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(paint);
  };
  window.addEventListener('scroll', schedule, { passive: true });
  window.addEventListener('resize', schedule, { passive: true });
  tocWide.addEventListener('change', () => {
    syncTocLayout();
    schedule();
  });
  paint();
}

const progress = document.querySelector('[data-reading-progress]');
const postBody = document.querySelector('#post-body');
if (progress && postBody) {
  let frame = 0;
  const paint = () => {
    frame = 0;
    if (reducedMotion.matches) return;
    const bounds = postBody.getBoundingClientRect();
    const line = 78;
    const fraction = Math.min(
      1,
      Math.max(0, (line - bounds.top) / Math.max(1, bounds.height - innerHeight + line + 48)),
    );
    progress.value = fraction * 100;
  };
  const schedule = () => {
    if (!frame && !reducedMotion.matches) frame = requestAnimationFrame(paint);
  };
  const sync = () => {
    progress.hidden = reducedMotion.matches;
    schedule();
  };
  window.addEventListener('scroll', schedule, { passive: true });
  window.addEventListener('resize', schedule, { passive: true });
  reducedMotion.addEventListener('change', sync);
  sync();
}
