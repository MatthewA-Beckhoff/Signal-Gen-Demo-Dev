// Floor 13 decoration (SPEC 8). All of it hangs on one switch: status.bTheme from the PLC.
// It is false during fire recall, so decoration is never mistaken for a real alarm.
import { h, svg } from './format.js';

export const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** A black cat, drawn as inline SVG so nothing external is loaded. */
export function catIcon() {
  return svg('svg', { viewBox: '0 0 32 32', class: 'sym sym-cat', 'aria-hidden': 'true', focusable: 'false' },
    svg('path', { d: 'M5 4 L12 10 L20 10 L27 4 L27 17 C27 24 22 28 16 28 C10 28 5 24 5 17 Z', fill: '#0b0b10' }),
    svg('ellipse', { cx: '11.5', cy: '16', rx: '2.6', ry: '3', fill: '#ffd400' }),
    svg('ellipse', { cx: '20.5', cy: '16', rx: '2.6', ry: '3', fill: '#ffd400' }),
    svg('rect', { x: '11', y: '14.5', width: '1', height: '3', fill: '#0b0b10' }),
    svg('rect', { x: '20', y: '14.5', width: '1', height: '3', fill: '#0b0b10' }),
    svg('path', { d: 'M14.5 21 L17.5 21 L16 22.5 Z', fill: '#ff8fa3' }));
}

/** A broken mirror: oval glass with cracks. */
export function mirrorIcon() {
  return svg('svg', { viewBox: '0 0 32 32', class: 'sym sym-mirror', 'aria-hidden': 'true', focusable: 'false' },
    svg('ellipse', { cx: '16', cy: '15', rx: '10', ry: '13', fill: '#cfe3f3', stroke: '#7a5a2b', 'stroke-width': '2.5' }),
    svg('path', { d: 'M16 2 L14 11 L19 15 L13 19 L17 28 M14 11 L7 8 M19 15 L26 13 M13 19 L8 23', fill: 'none', stroke: '#27384a', 'stroke-width': '1.2', 'stroke-linejoin': 'round' }));
}

/** Flames along the bottom of a box: pure CSS shapes, a few at different speeds. */
export function flames(count = 9) {
  const box = h('span', { class: 'flames', 'aria-hidden': 'true' });
  for (let i = 0; i < count; i++) {
    const f = h('span', { class: 'flame' });
    f.style.setProperty('--i', String(i));
    f.style.setProperty('--n', String(count));
    box.append(f);
  }
  return box;
}

/**
 * The car light flickers by dimming. The PLC decides when; this keeps the page below 3 flashes
 * a second (each flash = dim + undim = 2 changes) whatever arrives, and shows nothing at all
 * for people who asked for reduced motion.
 */
export function createFlickerGate(minGapMs = 250) {
  let shown = false;
  let changedAt = -Infinity;
  return (wanted, now = performance.now()) => {
    if (reducedMotion()) return false;
    if (wanted !== shown && now - changedAt >= minGapMs) { shown = wanted; changedAt = now; }
    return shown;
  };
}
