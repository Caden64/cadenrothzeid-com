import { installTrackedSearch } from './search-analytics.js';

const root = document.documentElement;
const toast = document.querySelector('#live-toast');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
let toastTimer;
let toastFrame;

function announce(message) {
  clearTimeout(toastTimer);
  cancelAnimationFrame(toastFrame);
  toast.textContent = '';
  toastFrame = requestAnimationFrame(() => {
    toast.textContent = message;
    toastTimer = setTimeout(() => {
      toast.textContent = '';
    }, 2400);
  });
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
  button.addEventListener('click', async () => {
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
  });
}

for (const button of document.querySelectorAll('[data-share-url]')) {
  button.hidden = false;
  button.addEventListener('click', async () => {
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
if (themeButton) {
  function setTheme(light) {
    if (light) root.dataset.theme = 'light';
    else delete root.dataset.theme;
    themeButton.setAttribute('aria-pressed', String(light));
    document.querySelector('meta[name="theme-color"]').content = light ? '#f6f1f5' : '#101114';
  }
  setTheme(root.dataset.theme === 'light');
  themeButton.hidden = false;
  themeButton.addEventListener('click', () => {
    const light = root.dataset.theme !== 'light';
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

function installDialog(dialog) {
  if (typeof dialog?.showModal !== 'function') return false;
  dialog.querySelector('[data-dialog-close]').addEventListener('click', () => dialog.close());
  dialog.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    dialog.close();
  });
  return true;
}

const command = document.querySelector('[data-command-dialog]');
if (installDialog(command)) {
  const open = document.querySelector('[data-command-open]');
  const input = command.querySelector('[data-command-search]');
  const entries = [...command.querySelectorAll('[data-command-entry]')];
  const empty = command.querySelector('[data-command-empty]');
  let resize;
  const filter = () => {
    const animate = command.open && !reducedMotion.matches;
    // Read the current (possibly mid-animation) height before the results change.
    const from = animate ? command.getBoundingClientRect().height : 0;
    const words = input.value.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
    const revealed = [];
    let visible = 0;
    for (const entry of entries) {
      const text = `${entry.textContent} ${entry.dataset.commandEntry}`.toLocaleLowerCase();
      const wasHidden = entry.hidden;
      entry.hidden = !words.every((word) => text.includes(word));
      if (!entry.hidden) {
        visible++;
        if (wasHidden) revealed.push(entry);
      }
    }
    if (empty.hidden && visible === 0) revealed.push(empty);
    empty.hidden = visible > 0;
    if (animate) {
      resize?.cancel();
      const to = command.getBoundingClientRect().height;
      const timing = { duration: 240, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' };
      if (Math.abs(to - from) > 1) {
        resize = command.animate(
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
  const show = (trigger) => {
    if (command.open || document.querySelector('dialog[open]')) return;
    input.value = '';
    filter();
    // Pointer activation does not focus buttons in every browser.
    trigger?.focus({ preventScroll: true });
    command.showModal();
    input.focus();
  };
  open.hidden = false;
  open.addEventListener('click', () => show(open));
  installTrackedSearch(input, 'command_palette', filter);
  command.addEventListener('click', (event) => {
    if (event.target.closest('a[href]')) command.close();
  });
  document.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      if (command.open) command.close();
      else show();
    }
  });
  command.addEventListener('keydown', (event) => {
    const results = entries
      .filter((entry) => !entry.hidden)
      .map((entry) => entry.querySelector('a'));
    if (!results.length) return;
    if (event.key === 'Enter' && event.target === input) {
      event.preventDefault();
      results[0].click();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const index = results.indexOf(document.activeElement);
      if (event.target !== input && index < 0) return;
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

const terminal = document.querySelector('[data-terminal-dialog]');
if (installDialog(terminal)) {
  const open = document.querySelector('[data-terminal-open]');
  const form = terminal.querySelector('[data-terminal-form]');
  const input = form.querySelector('input');
  const output = terminal.querySelector('[data-terminal-output]');
  const commands = new Map(
    [...terminal.querySelectorAll('[data-terminal-command]')].map((template) => [
      template.dataset.terminalCommand,
      template,
    ]),
  );
  const fallback = terminal.querySelector('[data-terminal-fallback]');
  const render = (query) => {
    const template = commands.get(query) ?? fallback;
    output.replaceChildren(template.content.cloneNode(true));
  };
  open.hidden = false;
  open.addEventListener('click', () => {
    if (document.querySelector('dialog[open]')) return;
    input.value = '';
    render('help');
    terminal.showModal();
    input.focus();
  });
  terminal.addEventListener('close', () => open.focus({ preventScroll: true }));
  output.addEventListener('click', (event) => {
    if (event.target.closest('a[href]')) terminal.close();
  });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const query = input.value.trim().toLowerCase().replace(/\s+/g, ' ');
    if (query) render(query);
    input.value = '';
    input.focus();
  });
}

const gallery = document.querySelector('[data-gallery-dialog]');
if (installDialog(gallery)) {
  const photos = [...document.querySelectorAll('[data-gallery-image]')];
  const frame = gallery.querySelector('[data-gallery-full-image]');
  const caption = gallery.querySelector('[data-gallery-caption]');
  const position = gallery.querySelector('[data-gallery-position]');
  const status = gallery.querySelector('[data-gallery-status]');
  const close = gallery.querySelector('[data-dialog-close]');
  let index = 0;
  let opener;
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
  photos.forEach((link, i) =>
    link.addEventListener('click', (event) => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      event.preventDefault();
      opener = link;
      renderPhoto(i);
      gallery.showModal();
      close.focus();
    }),
  );
  gallery.addEventListener('close', () => opener?.focus({ preventScroll: true }));
  gallery.querySelectorAll('[data-gallery-step]').forEach((button) => {
    button.addEventListener('click', () => renderPhoto(index + Number(button.dataset.galleryStep)));
  });
  gallery.addEventListener('keydown', (event) => {
    if (photos.length < 2 || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    renderPhoto(index + (event.key === 'ArrowLeft' ? -1 : 1));
  });
}

const progress = document.querySelector('[data-reading-progress]');
const postBody = document.querySelector('#post-body');
if (progress && postBody) {
  let frame = 0;
  const bar = progress.firstElementChild;
  const paint = () => {
    frame = 0;
    if (reducedMotion.matches) return;
    const bounds = postBody.getBoundingClientRect();
    const line = 78;
    const fraction = Math.min(
      1,
      Math.max(0, (line - bounds.top) / Math.max(1, bounds.height - innerHeight + line + 48)),
    );
    bar.style.setProperty('--progress', String(fraction));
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
