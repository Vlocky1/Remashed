// The launch intro: shown as soon as Remashed starts (in place of "Loading…"). The logo draws itself (an animated
// WebP: Chromium plays it off the main thread, so it stays smooth while Remashed loads; everything else in the intro
// only moves with transform / opacity, also off the main thread). The intro
// stays until the app is ready (at least 1.75 s), then the interface slides into place. A click skips it.
// Only Preferences > Appearance > Launch animation turns it off; the choice is also kept in localStorage
// so it is known before the library loads.
import { h } from './dom.js';

const KEY = 'remashed.intro';
export const introWanted = () => localStorage.getItem(KEY) !== '0';
export const rememberIntro = (on) => localStorage.setItem(KEY, on ? '1' : '0');

export function playIntro({ ready = Promise.resolve(), minMs = 1750 } = {}) {
  if (document.querySelector('.intro')) return null;
  const el = h('div.intro', { 'aria-hidden': 'true' },
    h('div.intro-glow'),
    h('div.intro-stage', {},
      h('div.intro-ring'), h('div.intro-ring.r2'),
      h('img.intro-logo', { src: 'assets/logo-anim.webp', alt: '' })),
    h('div.intro-word', {}, 're', h('b', {}, 'mash'), 'ed'),
    h('div.intro-bar', {}, h('i')));
  const timers = [];
  let done = false;
  const end = () => {
    if (done) return;
    done = true;
    if (window.__intro) window.__intro.end = Math.round(performance.now());
    timers.forEach(clearTimeout);
    el.classList.add('out');
    document.body.classList.add('intro-reveal');
    setTimeout(() => el.remove(), 450);
    setTimeout(() => document.body.classList.remove('intro-reveal'), 1300);
  };
  el.end = end;
  // frame gaps while the intro shows (read by the self-test)
  const stats = (window.__intro = { frames: 0, maxGap: 0, over50: 0, start: Math.round(performance.now()) });
  let last = performance.now();
  const tick = (t) => { const g = t - last; last = t; stats.frames++; stats.maxGap = Math.max(stats.maxGap, Math.round(g)); if (g > 50) { stats.over50++; (stats.gaps ||= []).push([Math.round(t - g), Math.round(g)]); } if (!done) requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
  el.addEventListener('pointerdown', end, { once: true });
  document.body.append(el);
  const min = new Promise((r) => timers.push(setTimeout(r, minMs)));
  timers.push(setTimeout(() => el.classList.add('wait'), minMs + 400)); // still loading: the bar breathes
  Promise.all([min, Promise.resolve(ready).catch(() => {})]).then(end);
  return el;
}
