const motion = window.matchMedia(
  '(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)',
);
const root = document.documentElement;
const surfaces = '.tile, .project-card, .post-media, .empty-card';
// Dithered blocks that repaint the cursor halo over their own background.
// Keep in step with the halo layer rules in site.css.
const haloSurfaces = [
  '.tile',
  '.project-card',
  '.site-header',
  '.skip-link',
  '.nav-link',
  '.nav-pill',
  '.icon-button',
  '.tag-chip',
  '.stack-list :is(a, span)',
  '.count-pill',
  '.role-pill',
  '.filter-chip',
  '.btn',
  '.card-ext-link',
  '.copy-pill',
  '.search-field',
  '.footer-top',
  '.empty-card',
].join(', ');
// Every block with a resting dither, including ones that never host a halo layer.
const ditherSurfaces = `${haloSurfaces}, .brand-mark, .card-open-btn`;
const haloRadius = 180;
const haloProps = ['--halo-x', '--halo-y'];
const halos = new Set();
let active = null;
let point = null;
let frame = 0;
const pulses = new Set();

function clearSurface() {
  if (!active) return;
  active.removeAttribute('data-pointer-active');
  for (const name of ['--pointer-x', '--pointer-y', '--shadow-x', '--shadow-y']) {
    active.style.removeProperty(name);
  }
  active = null;
}

function clearHalo(surface) {
  surface.removeAttribute('data-pointer-halo');
  for (const name of haloProps) surface.style.removeProperty(name);
  halos.delete(surface);
}

// A see-through fill already shows the halo behind it; repainting it there would
// double the dots, so only blocks with an opaque fill draw their own layer.
function isOpaque(surface) {
  const color = getComputedStyle(surface).backgroundColor;
  const alpha = color.startsWith('rgba(') ? Number.parseFloat(color.split(',')[3]) : 1;
  return alpha >= 1;
}

const px = (value) => `${Math.round(value * 100) / 100}px`;
const gridOffset = (value) => px(-(((Math.round(value) % 8) + 8) % 8));

// Each dithered block's dots start at its own corner, so neighbouring patterns
// (and the cursor halo showing through a tinted fill) would sit on different
// grids. Shift every pattern onto one 8px grid anchored to the document; the
// halo layers reuse the same offset. Positions only change with layout, so this
// runs on load and resize rather than per frame.
function alignBlock(block) {
  const bounds = block.getBoundingClientRect();
  if (!bounds.width || !bounds.height) return false;
  // Backgrounds start at the padding box, just inside the border.
  block.style.setProperty('--dither-x', gridOffset(bounds.left + block.clientLeft + scrollX));
  block.style.setProperty('--dither-y', gridOffset(bounds.top + block.clientTop + scrollY));
  return true;
}

let alignFrame = 0;
function alignDither() {
  alignFrame = 0;
  for (const block of document.querySelectorAll(ditherSurfaces)) alignBlock(block);
}
const queueAlign = () => {
  if (!alignFrame) alignFrame = requestAnimationFrame(alignDither);
};

// Opaque surfaces hide the page-level halo, so each one within its reach draws
// the same checker in local coordinates, on the shared document grid.
function paintHalos(x, y) {
  const near = [];
  for (const surface of document.querySelectorAll(haloSurfaces)) {
    const bounds = surface.getBoundingClientRect();
    if (!bounds.width || !bounds.height) continue;
    const dx = Math.max(bounds.left - x, 0, x - bounds.right);
    const dy = Math.max(bounds.top - y, 0, y - bounds.bottom);
    if (dx * dx + dy * dy >= haloRadius * haloRadius || !isOpaque(surface)) continue;
    // The ::before layer fills the padding box, just inside the border.
    near.push([surface, bounds.left + surface.clientLeft, bounds.top + surface.clientTop]);
  }
  const lit = new Set(near.map(([surface]) => surface));
  for (const surface of halos) if (!lit.has(surface)) clearHalo(surface);
  for (const [surface, left, top] of near) {
    // Blocks hidden at the last alignment pass (dialogs, filtered cards) catch up here.
    if (!surface.style.getPropertyValue('--dither-x')) alignBlock(surface);
    surface.dataset.pointerHalo = '';
    surface.style.setProperty('--halo-x', px(x - left));
    surface.style.setProperty('--halo-y', px(y - top));
    halos.add(surface);
  }
}

function reset() {
  cancelAnimationFrame(frame);
  frame = 0;
  point = null;
  clearSurface();
  for (const surface of halos) clearHalo(surface);
  root.removeAttribute('data-pointer-visible');
  root.style.removeProperty('--mouse-x');
  root.style.removeProperty('--mouse-y');
  for (const pulse of pulses) pulse.remove();
  pulses.clear();
}

function paint() {
  frame = 0;
  if (!point || !motion.matches) return;
  const { x, y, target } = point;
  const surface = target?.isConnected ? target.closest(surfaces) : null;
  const bounds = surface?.getBoundingClientRect();
  const haloX = Math.round(x / 8) * 8;
  const haloY = Math.round(y / 8) * 8;
  root.dataset.pointerVisible = '';
  // The fixed page halo follows the document grid too (scrolling resets the halo).
  root.style.setProperty('--scroll-grid-x', gridOffset(scrollX));
  root.style.setProperty('--scroll-grid-y', gridOffset(scrollY));
  root.style.setProperty('--mouse-x', `${haloX}px`);
  root.style.setProperty('--mouse-y', `${haloY}px`);
  paintHalos(haloX, haloY);

  if (surface !== active) {
    clearSurface();
    active = surface;
  }
  if (!bounds?.width || !bounds.height) return;
  const dx = Math.max(-1, Math.min(1, ((x - bounds.left) / bounds.width) * 2 - 1));
  const dy = Math.max(-1, Math.min(1, ((y - bounds.top) / bounds.height) * 2 - 1));
  active.dataset.pointerActive = '';
  active.style.setProperty('--pointer-x', `${Math.round(dx * 8)}px`);
  active.style.setProperty('--pointer-y', `${Math.round(dy * 8)}px`);
  active.style.setProperty('--shadow-x', `${Math.round(4 - dx * 3)}px`);
  active.style.setProperty('--shadow-y', `${Math.round(4 - dy * 3)}px`);
}

document.addEventListener(
  'pointermove',
  (event) => {
    if (!motion.matches || event.pointerType === 'touch') return;
    point = { x: event.clientX, y: event.clientY, target: event.target };
    if (!frame) frame = requestAnimationFrame(paint);
  },
  { passive: true },
);

// A hover lift moves a surface, and a hover fill can turn see-through, after the last
// pointermove; re-check its halo once the transition settles.
document.addEventListener('transitionend', (event) => {
  const settles = ['transform', 'background-color'].includes(event.propertyName);
  if (!point || frame || !settles) return;
  if (event.target instanceof Element && event.target.matches(haloSurfaces)) {
    frame = requestAnimationFrame(paint);
  }
});

document.addEventListener(
  'pointerdown',
  (event) => {
    if (!motion.matches || event.pointerType === 'touch' || event.button !== 0) return;
    // A short square pulse adds feedback without capturing clicks or hiding the cursor.
    if (pulses.size >= 8) return;
    const pulse = document.createElement('span');
    pulse.className = 'pixel-click';
    pulse.setAttribute('aria-hidden', 'true');
    pulse.style.left = `${event.clientX}px`;
    pulse.style.top = `${event.clientY}px`;
    const removePulse = () => {
      pulse.remove();
      pulses.delete(pulse);
    };
    pulse.addEventListener('animationend', removePulse, { once: true });
    pulse.addEventListener('animationcancel', removePulse, { once: true });
    pulses.add(pulse);
    document.body.appendChild(pulse);
  },
  { passive: true },
);

document.documentElement.addEventListener('pointerleave', reset);
window.addEventListener('blur', reset);
window.addEventListener('scroll', reset, { passive: true });
document.addEventListener('visibilitychange', () => {
  if (document.hidden) reset();
});
motion.addEventListener('change', reset);

// Layout moves blocks on load, font swaps, resizes and filtering (which resizes the body).
alignDither();
document.fonts?.ready.then(queueAlign);
new ResizeObserver(queueAlign).observe(document.body);
window.addEventListener('resize', queueAlign, { passive: true });
