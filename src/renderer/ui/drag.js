// Something is taken from a list (a track, a phrase, an action) and carried to the timeline. Pointer events
// only: it follows the hand, and shows what will happen where it is.
import { h } from './dom.js';

/** Starts once the pointer has really moved. over(x, y) → true where it can be dropped; drop(x, y); away() when it is given up. */
export function carry(e, { label, over, drop, away = () => {}, click = null }) {
  if (e.button !== 0) return; const x0 = e.clientX; const y0 = e.clientY; let ghost = null;
  const move = (ev) => {
    if (!ghost) { if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 5) return; ghost = h('div.carried', {}, label); document.body.append(ghost); document.body.classList.add('carrying'); }
    ghost.style.transform = `translate(${ev.clientX + 12}px, ${ev.clientY + 8}px)`; ghost.classList.toggle('no', !over(ev.clientX, ev.clientY));
  };
  const end = (ev, ok) => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', stop); window.removeEventListener('keydown', key, true); document.body.classList.remove('carrying'); if (!ghost) { if (ok) click?.(ev); return; } ghost.remove(); if (ok && over(ev.clientX, ev.clientY)) drop(ev.clientX, ev.clientY); away(); };
  const up = (ev) => end(ev, true); const stop = (ev) => end(ev, false); const key = (ev) => { if (ev.key === 'Escape') { ev.stopPropagation(); end(ev, false); } };
  window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', stop); window.addEventListener('keydown', key, true);
}
