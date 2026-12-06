const motion = window.matchMedia(
  '(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)',
);
const root = document.documentElement;
const surfaces = '.tile, .project-card, .post-media, .empty-card';
// Surfaces that repaint the cursor halo dither over their own opaque background.
const haloSurfaces = '.tile, .project-card';
const haloRadius = 180;
const haloProps = ['--halo-x', '--halo-y', '--halo-grid-x', '--halo-grid-y'];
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

const px = (value) => `${Math.round(value * 100) / 100}px`;

// Opaque surfaces hide the page-level halo, so each one within its reach draws
// the same checker in local coordinates, shifted onto the viewport's 8px grid.
function paintHalos(x, y) {
  const near = [];
  for (const surface of document.querySelectorAll(haloSurfaces)) {
    const bounds = surface.getBoundingClientRect();
    if (!bounds.width || !bounds.height) continue;
    const dx = Math.max(bounds.left - x, 0, x - bounds.right);
    const dy = Math.max(bounds.top - y, 0, y - bounds.bottom);
    if (dx * dx + dy * dy >= haloRadius * haloRadius) continue;
    // The ::before layer fills the padding box, just inside the border.
    near.push([surface, bounds.left + surface.clientLeft, bounds.top + surface.clientTop]);
  }
  const lit = new Set(near.map(([surface]) => surface));
  for (const surface of halos) if (!lit.has(surface)) clearHalo(surface);
  for (const [surface, left, top] of near) {
    surface.dataset.pointerHalo = '';
    surface.style.setProperty('--halo-x', px(x - left));
    surface.style.setProperty('--halo-y', px(y - top));
    surface.style.setProperty('--halo-grid-x', px(-(left % 8)));
    surface.style.setProperty('--halo-grid-y', px(-(top % 8)));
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

// A hover lift moves a surface after the last pointermove; re-align its halo once it settles.
document.addEventListener('transitionend', (event) => {
  if (!point || frame || event.propertyName !== 'transform') return;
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
