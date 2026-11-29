const motion = window.matchMedia(
  '(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)',
);
const root = document.documentElement;
const surfaces = '.tile, .project-card, .post-media, .empty-card';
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

function reset() {
  cancelAnimationFrame(frame);
  frame = 0;
  point = null;
  clearSurface();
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
  root.dataset.pointerVisible = '';
  root.style.setProperty('--mouse-x', `${Math.round(x / 8) * 8}px`);
  root.style.setProperty('--mouse-y', `${Math.round(y / 8) * 8}px`);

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
