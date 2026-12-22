// The track playing from end to end: its waveform, cut into the blocks the DJ counts (drops, build-ups,
// breaks), what was played, and where the transition is planned. A click skips a part of it.
import { h } from './dom.js';

const COLORS = { drop: '#ff4fa3', groove: '#a46bd6', build: '#fcbb40', break: '#5f6b85' };
const FONT = '600 10px "Segoe UI", system-ui, sans-serif';
const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

export class DjWave {
  /** landing(s) → {at} | null: where a click at s would go. jump(s): do it. */
  constructor({ landing, jump }) {
    this.landing = landing; this.jump = jump; this.S = null; this.hover = null; this.state = null;
    this.base = document.createElement('canvas'); // the waveform itself, painted once per track
    this.el = h('canvas.dj-wave', {
      onmousemove: (e) => { this.hover = this.timeAt(e); this.draw(); }, onmouseleave: () => { this.hover = null; this.draw(); },
      onclick: (e) => { this.jump(this.timeAt(e)); this.draw(); },
    });
    new ResizeObserver(() => { this.painted = null; this.draw(); }).observe(this.el);
  }

  timeAt(e) { const r = this.el.getBoundingClientRect(); return ((e.clientX - r.left) / r.width) * this.length; }

  /** S: what is known of the track (study.js), length: s, state: {at, plan, fired, name}. */
  show(S, length, state) { if (S !== this.S || length !== this.length) { this.S = S; this.length = length; this.painted = null; } this.state = state; this.draw(); }

  paint(W, H, dpr) {
    const { S, length } = this; const c = this.base; c.width = W; c.height = H; const g = c.getContext('2d'); const w = S.wave; const mid = H / 2;
    const blockAt = (t) => S.blocks.findLast((b) => b.at <= t && t < b.end)?.what ?? 'break';
    const step = Math.max(1, Math.round(dpr)); const n = Math.floor(W / step); const col = [];
    for (let x = 0; x < n; x++) {
      const t0 = (x / n) * length; const t1 = ((x + 1) / n) * length; let lo = 0; let hi = 0;
      if (w?.low) {
        const i0 = Math.floor(t0 * w.pps); const i1 = Math.max(i0 + 1, Math.floor(t1 * w.pps)); let k = 0;
        for (let i = i0; i < i1 && i < w.low.length; i++) { lo += 0.6 * w.low[i] + 0.4 * w.mid[i]; hi += w.high[i]; k++; }
        lo /= (k || 1) * 255; hi /= (k || 1) * 255;
      } else { const b = S.blocks.findLast((y) => y.at <= t0); lo = b ? 0.25 + 0.6 * b.level : 0.1; } // no waveform: the blocks alone
      col.push([lo, hi, blockAt((t0 + t1) / 2)]);
    }
    const top = Math.max(0.05, ...col.map((x) => x[0]));
    col.forEach(([lo, hi, what], x) => {
      const a = Math.max(1, (lo / top) * (mid - 9 * dpr)); g.fillStyle = COLORS[what]; g.fillRect(x * step, mid - a, step, 2 * a);
      const b = Math.min(a, (hi / top) * mid * 0.8); g.fillStyle = 'rgba(255,255,255,.4)'; g.fillRect(x * step, mid - b, step, 2 * b);
    });
    g.fillStyle = 'rgba(255,255,255,.22)'; for (const b of S.blocks) g.fillRect(Math.round((b.at / length) * W), 0, Math.max(1, Math.round(dpr * 0.75)), 5 * dpr); // the lines of the blocks
    this.painted = `${W}x${H}`;
  }

  draw() {
    const { S, el, length, state } = this; if (!S || !state || !el.clientWidth) return;
    const dpr = window.devicePixelRatio || 1; const W = Math.round(el.clientWidth * dpr); const H = Math.round(el.clientHeight * dpr);
    if (el.width !== W || el.height !== H) { el.width = W; el.height = H; }
    if (this.painted !== `${W}x${H}`) this.paint(W, H, dpr);
    const g = el.getContext('2d'); const X = (t) => (t / length) * W; g.clearRect(0, 0, W, H); g.drawImage(this.base, 0, 0);
    g.fillStyle = 'rgba(14,14,15,.62)'; g.fillRect(0, 0, X(state.at), H); // already played
    g.font = FONT.replace('10px', `${Math.round(10 * dpr)}px`); g.textBaseline = 'bottom';
    const { plan } = state;
    if (plan) { // where the next track comes in, and the line where it takes over
      const x0 = X(plan.outAt); const line = X(plan.line.a); const x1 = X(plan.line.a + (plan.post * 60) / S.bpm);
      g.fillStyle = 'rgba(255,255,255,.16)'; g.fillRect(x0, 0, Math.max(2 * dpr, x1 - x0), H); g.fillStyle = '#fff'; g.fillRect(line - dpr, 0, 2 * dpr, H);
      const right = line + g.measureText(state.name).width + 8 * dpr < W; g.textAlign = right ? 'left' : 'right'; g.fillText(state.name, line + (right ? 6 : -6) * dpr, H - 2 * dpr);
    }
    const to = this.hover != null && !state.fired ? this.landing(this.hover) : null;
    if (to) { const x = X(to.at); g.fillStyle = '#7fd4ff'; g.fillRect(x - dpr / 2, 0, dpr, H); g.textAlign = x > W - 60 * dpr ? 'right' : 'left'; g.fillText(fmt(to.at), x + (x > W - 60 * dpr ? -5 : 5) * dpr, 13 * dpr); }
    const x = X(state.at); g.fillStyle = '#fff'; g.fillRect(x - dpr, 0, 2 * dpr, H); g.beginPath(); g.moveTo(x - 5 * dpr, 0); g.lineTo(x + 5 * dpr, 0); g.lineTo(x, 6 * dpr); g.fill();
    el.style.cursor = to ? 'pointer' : 'default';
  }
}
