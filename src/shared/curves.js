// What the actions of a lane do to its levels, tone and space, as curves along the timeline (in beats). The
// audio graph writes them on its nodes, piece by piece, live or offline: the same curves either way. Every
// change is over a few milliseconds before its line, so the hit on the line is already as it must be.
import { ACTIONS } from './actions.js';
import { endOf } from './project.js';

/** A value along the timeline: straight lines (or exponential ones, for frequencies) between points. */
export class Curve {
  constructor(value, exp = false) { this.first = value; this.exp = exp; this.p = []; }
  /** Goes from its value at beat a to v at beat z. */
  to(a, z, v) { const now = this.p.length ? this.p.at(-1)[1] : this.first; if (!this.p.length || a > this.p.at(-1)[0]) this.p.push([a, now]); this.p.push([Math.max(z, a), v]); return this; }
  /** Its value at a beat (after the change when it jumps there). */
  at(b) {
    const p = this.p; if (!p.length || b < p[0][0]) return this.first; if (b >= p.at(-1)[0]) return p.at(-1)[1];
    let lo = 0; let hi = p.length - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (p[m][0] <= b) lo = m; else hi = m; }
    const [a, u] = p[lo]; const [z, v] = p[hi]; const k = (b - a) / (z - a || 1); return this.exp ? u * (v / u) ** k : u + (v - u) * k;
  }
  get still() { return !this.p.some((x) => x[1] !== this.first); }
  /** What to write on a parameter for [b0, b1): [[beat, value, jump]], the first one a jump. */
  steps(b0, b1) {
    const out = [[b0, this.at(b0), true]];
    for (let i = 0; i < this.p.length; i++) { const [b, v] = this.p[i]; if (b <= b0 || b >= b1) continue; out.push([b, v, i > 0 && this.p[i - 1][0] === b]); }
    if (!this.still) { let end = this.at(b1); const j = this.p.findIndex((x) => x[0] === b1); if (j >= 0) end = this.p[j][1]; out.push([b1, end, false]); }
    return out;
  }
}

const db = (x) => 10 ** (x / 20);
/** Sweeps of the filter: from … to (Hz). */
export const SWEEP = { up: ['highpass', 25, 1400], back: ['highpass', 1400, 25], down: ['lowpass', 18000, 260], open: ['lowpass', 260, 18000] };

/**
 * The curves of a lane, a track or the master: only what its actions need.
 * {inserts: [{type, freq, wet}], levels: [Curve], echoes: [{time (beats), send, back}], reverb: {send, back}|null, gate: Curve|null}
 */
export function curvesOf(project, lane) {
  const beat = 60000 / project.bpm; const ms = (x) => x / beat; const LEAD = ms(10); const TAIL = ms(3);
  const all = project.actions.filter((a) => a.lane === lane && ACTIONS[a.type].kind !== 'time').sort((a, b) => a.at - b.at); const of = (t) => all.filter((a) => a.type === t);
  /** On during its actions: over [line - 10 ms, line - 3 ms] at both ends. */
  const during = (list, off = 0, on = () => 1) => { const c = new Curve(off); for (const a of list) { const [s, e] = [Math.max(0, a.at - LEAD), Math.max(0, a.at - TAIL)]; if (a.at <= 0) { c.first = on(a); } else c.to(s, e, on(a)); c.to(endOf(a) - LEAD, endOf(a) - TAIL, off); } return c; };
  const out = { inserts: [], levels: [], echoes: [], reverb: null, gate: null };

  const cut = of('lowcut'); if (cut.length) { const freq = new Curve(cut[0].value, true); for (const a of cut) if (a.at > 0) freq.to(Math.max(0, a.at - LEAD), Math.max(0, a.at - LEAD), a.value); out.inserts.push({ type: 'highpass', freq, wet: during(cut), q: [0.54, 1.31] }); }
  for (const type of ['highpass', 'lowpass']) {
    const l = of('filter').filter((a) => SWEEP[a.value][0] === type); if (!l.length) continue; const freq = new Curve(SWEEP[l[0].value][1], true);
    for (const a of l) { const [, from, to] = SWEEP[a.value]; const s = Math.max(0, a.at - LEAD); freq.to(s, s, from); freq.to(s, endOf(a) - LEAD, to); }
    out.inserts.push({ type, freq, wet: during(l), q: [0.6, 1.6] });
  }
  if (of('volume').length) out.levels.push(during(of('volume'), 1, (a) => db(a.value)));
  if (of('mute').length) out.levels.push(during(of('mute'), 1, () => 0));
  if (of('fade').length) {
    const c = new Curve(1); for (const a of of('fade')) { const n = 24; const y = (x) => (a.value === 'out' ? Math.cos((Math.PI / 2) * x) : Math.sin((Math.PI / 2) * x)); const s = Math.max(0, a.at - TAIL); const len = endOf(a) - TAIL - s; if (s <= 0) c.first = y(0); else c.to(s, s, y(0)); for (let k = 1; k <= n; k++) c.to(s + ((k - 1) / n) * len, s + (k / n) * len, k === n && a.value === 'out' ? 0 : y(k / n)); c.to(endOf(a) - TAIL, endOf(a) - TAIL, 1); }
    out.levels.push(c);
  }
  const silences = of('silence'); if (silences.length) out.gate = during(silences, 1, () => 0);
  /** What rings is cut by a silence, and stays cut until something new is sent to it (or it has died). */
  const back = (list, ring) => { const c = new Curve(1); for (const s of silences) { const next = list.find((a) => a.at >= s.at + s.len - 0.01); const z = Math.min(next ? next.at - LEAD : Infinity, endOf(s) + ring); c.to(Math.max(0, s.at - LEAD), Math.max(0, s.at - TAIL), 0); c.to(Math.max(endOf(s), z), Math.max(endOf(s), z), 1); } return c; };
  for (const time of [...new Set(of('echo').map((a) => a.value))]) { const l = of('echo').filter((a) => a.value === time); out.echoes.push({ time, send: during(l), back: back(l, 8) }); }
  if (of('reverb').length) out.reverb = { send: during(of('reverb'), 0, (a) => a.value), back: back(of('reverb'), ms(3000)) };
  return out;
}
