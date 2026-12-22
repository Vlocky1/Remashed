// The blocks of a track, as a DJ counts them: 32 beats, counted again from each drop, break or build-up.
// Read from what Reboxed already knows (the beat grid and the low / mid / high waveform): for each beat
// how loud each band is, then the best cut of the whole track into blocks (dynamic programming): 32
// beats whenever it fits, shorter only where the music itself starts something new.
import { Beatgrid, toBeatgrid } from './beatgrid.js';

export const BLOCK = 32; // beats

const mean = (a, i, j) => { let s = 0; let n = 0; for (let k = Math.max(0, i); k < Math.min(a.length, j); k++) { s += a[k]; n++; } return n ? s / n : 0; };
const pct = (a, p) => { const s = Float32Array.from(a).sort(); return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * p))] : 0; };
const r2 = (x) => Math.round(x * 100) / 100;

/** A waveform band as bytes (Reboxed stores them in base64). */
function bytes(x) {
  if (!x || typeof x !== 'string') return x ?? null;
  const s = atob(x); const out = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i); return out;
}
/** The same waveform with its bands as bytes (once: it is read several times). */
export const openWave = (w) => (w && typeof w.low === 'string' ? { ...w, low: bytes(w.low), mid: bytes(w.mid), high: bytes(w.high) } : w ?? null);

/** The same grid with twice as many beats (a track written at half its tempo). */
export function doubled(grid) {
  const g = toBeatgrid(grid); if (!g) return null;
  const beats = g.beats ? g.beats.flatMap((t, i) => (i + 1 < g.beats.length ? [t, (t + g.beats[i + 1]) / 2] : [t])) : null;
  return new Beatgrid({ bpm: g.bpm * 2, firstBeat: g.firstBeat, beat: ((g.beat - 1) * 2) % 4 + 1, ...(beats ? { beats } : {}) }).toJSON();
}

/**
 * Each beat from the first bar line: {n, i0, low[], mid[], high[], kick[]} (0..1 of the track's loud part).
 * shift: beats between the bar lines of the grid and the real ones (see barShift).
 */
export function beatProfile(grid, wave, shift = 0) {
  const g = toBeatgrid(grid); const w = openWave(wave);
  if (!g || !w?.low?.length || !w.mid?.length || !w.high?.length || !(w.pps > 0)) return null;
  const { pps, low, mid, high } = w; const end = low.length / pps;
  let i0 = Math.ceil(g.indexAt(0) - 0.02); while (g.barPos(i0) !== shift) i0++;
  const n = Math.max(0, Math.floor(g.indexAt(end) - i0));
  const out = { n, i0, low: new Float32Array(n), mid: new Float32Array(n), high: new Float32Array(n), kick: new Float32Array(n) };
  for (let k = 0; k < n; k++) {
    const a = Math.max(0, Math.round(g.timeOf(i0 + k) * pps)); const z = Math.max(a + 1, Math.round(g.timeOf(i0 + k + 1) * pps));
    out.low[k] = mean(low, a, z); out.mid[k] = mean(mid, a, z); out.high[k] = mean(high, a, z);
    // a kick: the lows jump up at the beat (from just before it to just after)
    let before = 255; for (let i = Math.max(0, a - 6); i <= a; i++) before = Math.min(before, low[i] ?? 0);
    let after = 0; for (let i = a; i < a + 12; i++) after = Math.max(after, low[i] ?? 0);
    out.kick[k] = Math.max(0, after - before);
  }
  for (const b of ['low', 'mid', 'high', 'kick']) { const ref = pct(out[b], 0.92) || 1; for (let k = 0; k < n; k++) out[b][k] = Math.min(1.25, out[b][k] / ref); }
  return out;
}

/**
 * Where the real bar lines are: 0 (the grid is right), 1, 2 or 3 beats later. Music changes on the first
 * beat of a bar: when its biggest changes all fall on another beat of the grid, that one is the first.
 * One beat early (3) is most often a kick played as a pick-up: the melody must agree.
 */
export function barShift(p) {
  const S = [p.low, p.mid, p.high, p.kick].map((f) => { const c = new Float32Array(p.n + 1); for (let i = 0; i < p.n; i++) c[i + 1] = c[i] + f[i]; return c; });
  const count = (W) => {
    const N = new Float32Array(p.n); for (let k = 4; k < p.n - 4; k++) for (let b = 0; b < 4; b++) N[k] += (W[b] * Math.abs(S[b][k + 4] - 2 * S[b][k] + S[b][k - 4])) / 4;
    const top = [];
    for (let k = 4; k < p.n - 4; k++) { let peak = N[k] > 0.12; for (let q = -6; peak && q <= 6; q++) if (N[k + q] > N[k] || (N[k + q] === N[k] && q < 0)) peak = false; if (peak) top.push([k, N[k]]); }
    const best = top.sort((a, b) => b[1] - a[1]).slice(0, 16); const w = [0, 0, 0, 0]; for (const [k, v] of best) w[k % 4] += v;
    const s = w[0] + w[1] + w[2] + w[3] || 1; return { w: w.map((v) => v / s), n: best.length };
  };
  const all = count([0.35, 0.2, 0.15, 0.3]); const b = all.w.indexOf(Math.max(...all.w));
  if (b === 0 || all.n < 4 || all.w[b] < 0.5 || all.w[b] < 1.8 * all.w[0]) return 0;
  const tune = count([0.05, 0.5, 0.45, 0]); return tune.w[b] > (b === 3 ? 0.5 : 0.35) && tune.w[b] > 1.3 * tune.w[0] ? b : 0;
}

// what a block shorter than 32 beats costs (index: bars). 16 beats happens; 8 is a pick-up; the rest is rare
const PEN = [0, 1.5, 0.95, 1.5, 0.42, 1.5, 0.95, 1.5, 0];

/** The block lines (beat numbers of the profile), and how much the music changes at each. */
export function blockCuts(p) {
  const bars = Math.floor(p.n / 4); if (bars < 8) return null;
  const F = ['low', 'mid', 'high', 'kick'].map((b) => Float32Array.from({ length: bars }, (_, j) => mean(p[b], 4 * j, 4 * j + 4)));
  const W = [0.35, 0.2, 0.15, 0.3];
  const jump = (j, w) => { if (j < 1 || j > bars - 1) return 0; let s = 0; for (let b = 0; b < 4; b++) s += W[b] * Math.abs(mean(F[b], j, j + w) - mean(F[b], j - w, j)); return s; };
  const N = Float32Array.from({ length: bars + 1 }, (_, j) => 0.45 * jump(j, 4) + 0.35 * jump(j, 2) + 0.2 * jump(j, 1));
  const ref = Math.max(0.12, pct(N, 0.985)); for (let j = 0; j <= bars; j++) N[j] = Math.min(1.2, N[j] / ref);
  const best = new Float32Array(bars + 1).fill(-1e9); const prev = new Int32Array(bars + 1).fill(-1);
  for (let j = 0; j <= Math.min(8, bars); j++) { best[j] = j === 0 ? 0 : N[j] - PEN[j] * 0.5; prev[j] = j === 0 ? -1 : 0; } // the first block may be cut anywhere
  for (let j = 1; j <= bars; j++) for (let L = 1; L <= 8 && L <= j; L++) { const s = best[j - L] + N[j] - PEN[L]; if (s > best[j]) { best[j] = s; prev[j] = j - L; } }
  const cuts = []; let j = bars; { let e = -1e9; for (let k = Math.max(0, bars - 7); k <= bars; k++) if (best[k] > e) { e = best[k]; j = k; } }
  for (; j >= 0; j = prev[j]) { cuts.push(j); if (prev[j] < 0) break; }
  cuts.reverse();
  return { lines: cuts.map((x) => 4 * x), change: cuts.map((x) => N[x]) };
}

/**
 * A track's blocks: {blocks: [{at (s), end (s), k (beat number), beats, low, mid, high, kick, level, what}],
 * profile, grid, shift}. what: drop (all of it plays), groove (a kick, not at full strength), break (no
 * kick), build (the last block without a kick before a drop). null when the grid or the waveform is missing.
 */
export function trackBlocks(grid, wave) {
  const g = toBeatgrid(grid); const w = openWave(wave);
  let p = beatProfile(g, w); if (!p) return null;
  const shift = barShift(p); if (shift) p = beatProfile(g, w, shift);
  const c = blockCuts(p); if (!c) return null;
  const out = [];
  for (let i = 0; i + 1 < c.lines.length; i++) {
    const [k, z] = [c.lines[i], c.lines[i + 1]];
    const b = { k, beats: z - k, at: g.timeOf(p.i0 + k), end: g.timeOf(p.i0 + z), change: r2(c.change[i]) };
    for (const f of ['low', 'mid', 'high', 'kick']) b[f] = r2(mean(p[f], k, z));
    b.level = r2(0.45 * b.low + 0.35 * b.mid + 0.2 * b.high);
    out.push(b);
  }
  const top = pct(out.map((b) => b.level), 0.85) || 1;
  for (const b of out) {
    const loud = b.level >= 0.8 * top && b.low >= 0.6; const kick = b.kick >= 0.42;
    // in hard music the tail of a kick fills the whole beat: lows as loud as the loudest parts are kicks too
    b.what = b.low < 0.38 ? 'break' : loud && (kick || b.low >= (g.bpm >= 145 ? 0.6 : 0.72)) ? 'drop' : kick ? 'groove' : 'break';
  }
  for (let i = 0; i + 1 < out.length; i++) if (out[i].what === 'break' && out[i + 1].what === 'drop') out[i].what = 'build';
  return { blocks: out, profile: p, grid: g, shift };
}
