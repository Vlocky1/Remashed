// Brings a whole stem to the tempo of a mashup without changing its key, and to its key without changing
// its tempo. The sound is copied as it is and only cut where it has to be: the fewer the cuts, the less
// there is to hear. Drums are cut right before their hits, so each hit falls exactly where the grid of the
// mashup says and none is altered; the rest is cut where the sound looks the most like itself a moment
// earlier or later. Same tempo and same key: the samples of the source, untouched. Pure: runs in a worker
// and in the tests.
import { toBeatgrid } from './beatgrid.js';

const clamp16 = (x) => (x > 32767 ? 32767 : x < -32768 ? -32768 : Math.round(x));
export const pitchRatio = (semitones) => 2 ** ((semitones || 0) / 12);

// ---------------------------------------------------------------- pitch: read faster or slower

const TAPS = 32; const PHASES = 512; const tables = new Map();
/** Windowed sinc, one row per phase: cut = how much of the band is kept (reading faster must not fold). */
function sinc(cut) {
  const key = Math.round(cut * 1000); if (tables.has(key)) return tables.get(key);
  const t = new Float32Array((PHASES + 1) * TAPS);
  for (let p = 0; p <= PHASES; p++) {
    let sum = 0;
    for (let k = 0; k < TAPS; k++) {
      const x = k - TAPS / 2 + 1 - p / PHASES; const w = x / (TAPS / 2);
      const h = Math.abs(w) >= 1 ? 0 : (x === 0 ? 1 : Math.sin(Math.PI * x * cut) / (Math.PI * x * cut)) * (0.42 + 0.5 * Math.cos(Math.PI * w) + 0.08 * Math.cos(2 * Math.PI * w));
      t[p * TAPS + k] = h; sum += h;
    }
    for (let k = 0; k < TAPS; k++) t[p * TAPS + k] /= sum;
  }
  tables.set(key, t); return t;
}
/** The sound read at another speed (interleaved stereo): ratio 2 = one octave up, half as long. */
export function resample(pcm, ratio) {
  const n = pcm.length >> 1; const m = Math.floor(n / ratio); const out = new Int16Array(m * 2);
  const table = sinc(Math.min(1, 0.97 / ratio)); const half = TAPS / 2 - 1;
  for (let i = 0; i < m; i++) {
    const x = i * ratio; const k = Math.floor(x); const f = (x - k) * PHASES; const p = Math.floor(f); const g = f - p; const row = p * TAPS; const from = k - half;
    let l = 0; let r = 0;
    if (from >= 0 && from + TAPS <= n) for (let j = 0, s = from * 2; j < TAPS; j++, s += 2) { const h = table[row + j] + (table[row + TAPS + j] - table[row + j]) * g; l += pcm[s] * h; r += pcm[s + 1] * h; }
    else for (let j = 0; j < TAPS; j++) { const s = (from + j) * 2; if (s < 0 || s >= n * 2) continue; const h = table[row + j] + (table[row + TAPS + j] - table[row + j]) * g; l += pcm[s] * h; r += pcm[s + 1] * h; }
    out[i * 2] = clamp16(l); out[i * 2 + 1] = clamp16(r);
  }
  return out;
}

// ---------------------------------------------------------------- hits

const HOP = 64;
/** How sharply the sound starts, every 64 samples: the energy of its slope against what came just before. */
export function attacks(pcm) {
  const n = Math.floor((pcm.length >> 1) / HOP); const e = new Float32Array(n); let pl = 0; let pr = 0;
  for (let i = 0, s = 0; i < n; i++) {
    let sum = 0;
    for (let k = 0; k < HOP; k++, s += 2) { const l = pcm[s]; const r = pcm[s + 1]; sum += (l - pl) * (l - pl) + (r - pr) * (r - pr); pl = l; pr = r; }
    e[i] = Math.sqrt(sum / (HOP * 2));
  }
  const sorted = Float32Array.from(e.filter((_, i) => i % 7 === 0)).sort(); const loud = sorted[Math.floor(sorted.length * 0.95)] || 0; const floor = Math.max(6, loud * 0.04);
  const rise = new Float32Array(n);
  for (let i = 1; i < n; i++) {
    let before = 0; for (let k = Math.max(0, i - 9); k < i; k++) before = Math.max(before, e[k]);
    rise[i] = Math.max(e[i], e[i + 1] ?? 0) / (before + floor);
  }
  return { rise, level: e, loud, floor };
}
/** Where the hits start, in samples: at least 35 ms from one to the next. */
export function hitsOf(pcm, rate = 44100, { rise, level, loud } = attacks(pcm)) {
  const out = []; const gap = Math.round(0.035 * rate / HOP); let last = -gap;
  for (let i = 1; i < rise.length; i++) {
    if (rise[i] < 1.9 || i - last < gap) continue;
    // the strongest rise of the next few steps is the hit; it starts where it leaves what came before
    let top = i; for (let k = i + 1; k < Math.min(rise.length, i + 5); k++) if (rise[k] > rise[top]) top = k;
    if (Math.max(level[top], level[top + 1] ?? 0, level[top + 2] ?? 0) < loud * 0.12) continue;
    out.push(i * HOP); last = top;
  }
  return out;
}

/**
 * Where drums and bass must be cut first (samples): {hits, kicks}. The hits found in the drums, and each
 * beat of the grid, for hard kicks run into one another and hide where they start; kicks: those that carry
 * lows, for the bass is cut with them, so both stay one sound.
 */
export function marksOf(drums, grid, rate = 44100) {
  const g = toBeatgrid(grid); const n = drums.length >> 1; const own = hitsOf(drums, rate); const beats = []; const near = Math.round(0.02 * rate); let k = 0;
  for (let i = Math.ceil(g.indexAt(0)); ; i++) { const b = Math.round((g.timeOf(i) - 0.0015) * rate); if (b >= n) break; if (b <= 0) continue; while (k < own.length && own[k] < b - near) k++; if (!(k < own.length && own[k] <= b + near)) beats.push(b); }
  const hits = [...own.map((h) => [h, 0]), ...beats.map((h) => [h, 1])].sort((x, y) => x[0] - y[0]);
  const c = 1 - Math.exp((-2 * Math.PI * 140) / rate); const w = Math.round(0.03 * rate); let top = 0;
  const lows = hits.map(([h]) => { let l1 = 0; let l2 = 0; let a = 0; let b = 0; for (let i = Math.max(0, h - w - 800); i < Math.min(n, h + w); i++) { l1 += c * (drums[i * 2] + drums[i * 2 + 1] - l1); l2 += c * (l1 - l2); if (i >= h) b += l2 * l2; else if (i >= h - w) a += l2 * l2; } top = Math.max(top, b); return [a, b]; });
  return { hits: hits.map((x) => x[0]), kicks: hits.filter(([, beat], i) => lows[i][1] > top * 0.05 && (beat || lows[i][1] > lows[i][0] * 1.3)).map((x) => x[0]) };
}

// ---------------------------------------------------------------- cuts

/** How each part is cut (seconds): the furthest it goes from its place, and how long two pieces overlap. */
const WAYS = {
  drums: { far: 0.009, cross: 0.005 }, bass: { far: 0.0125, cross: 0.012 }, other: { far: 0.009, cross: 0.009 }, vocals: { far: 0.0105, cross: 0.009 }, full: { far: 0.0105, cross: 0.009 },
};
const DEC = 4; // the search works on a quarter of the samples, then sharpens on all of them

/**
 * A stem in the time of the mashup: {pcm, start, spb, cuts}. Sample 0 is beat `start` of the source, and a
 * beat is `spb` samples (not a whole number) everywhere (start is not whole either when the sound is the source's own). o: {rate, grid, bpm, pitch, part, hits (samples of
 * the source: where to cut first; 'own' = found here), alloc (where the result goes)}.
 */
export function stretch(pcm, { rate = 44100, grid, bpm, pitch = 0, part = 'full', hits = null, alloc = (n) => new Int16Array(n) } = {}) {
  const g = toBeatgrid(grid); const spb = (60 / bpm) * rate; const frames = pcm.length >> 1; const p = pitchRatio(pitch);
  const start = Math.floor(g.indexAt(0) + 1e-6); const end = Math.ceil(g.indexAt(frames / rate) - 1e-6); const size = Math.ceil((end - start) * spb);
  const steady = !g.beats; const ratio = steady ? (g.period * rate) / spb : (g.timeOf(end) - g.timeOf(start)) * rate / size; // how much of the source goes by in one sample
  if (p === 1 && steady && Math.abs(ratio - 1) < 2e-6) return { pcm, start: g.indexAt(0), spb, cuts: 0 }; // the same tempo: the same samples, no copy
  const src = p === 1 ? pcm : resample(pcm, p); const n = src.length >> 1; const way = WAYS[part] ?? WAYS.full;
  const T = steady ? ((t0, k) => (i) => t0 + i * k)(g.timeOf(start) * rate / p, ratio / p) : (i) => g.timeOf(start + i / spb) * rate / p;
  const back = (q) => (g.indexAt(q * p / rate) - start) * spb; // where a sample of the source belongs
  const sharp = attacks(src); const marks = (hits === 'own' ? hitsOf(src, rate, sharp) : (hits ?? []).map((h) => h / p)).filter((h) => h > 0 && h < n);

  // a quarter of the samples, mono, with sums of squares to compare pieces of the same size
  const low = new Float32Array(Math.floor(n / DEC)); for (let i = 0, s = 0; i < low.length; i++) { let x = 0; for (let k = 0; k < DEC * 2; k++) x += src[s++]; low[i] = x / (DEC * 2); }
  const sq = new Float64Array(low.length + 1); for (let i = 0; i < low.length; i++) sq[i + 1] = sq[i] + low[i] * low[i];
  const power = (a, len) => { const x = Math.max(0, Math.min(low.length, a)); const y = Math.max(0, Math.min(low.length, a + len)); return sq[y] - sq[x]; };
  const attack = (a, b) => { let m = 0; for (let i = Math.max(0, Math.floor(a / HOP)); i <= Math.min(sharp.rise.length - 1, Math.floor(b / HOP)); i++) if (sharp.rise[i] > m) m = sharp.rise[i]; return m; };

  const out = alloc(size * 2); const S = (s) => Math.round(s * rate); const far = S(way.far); const X = S(way.cross); const guard = S(0.002); const HX = S(0.005); const least = S(0.025);
  let pos = 0; let d = Math.round(T(0)); let cuts = 0; let mark = 0;
  /** Plays on from pos to z, then from z - x to z goes over to the offset e. */
  const copy = (z) => { const a = Math.max(pos, -d); const b = Math.min(z, n - d, size); if (b > a) out.set(src.subarray((a + d) * 2, (b + d) * 2), a * 2); pos = z; };
  const turn = (a, x, e) => {
    copy(a);
    let xy = 0; let xx = 1; let yy = 1;
    for (let k = 0; k < x; k += 2) { const i = (a + k + d) * 2; const j = (a + k + e) * 2; const u = (src[i] ?? 0) + (src[i + 1] ?? 0); const v = (src[j] ?? 0) + (src[j + 1] ?? 0); xy += u * v; xx += u * u; yy += v * v; }
    const like = Math.max(0, Math.min(1, xy / Math.sqrt(xx * yy)));
    for (let k = 0; k < x && a + k < size; k++) {
      const w = 0.5 - 0.5 * Math.cos(Math.PI * (k + 0.5) / x); const v = 1 - w; const m = 1 / Math.sqrt(w * w + v * v + 2 * w * v * like);
      const i = (a + k + d) * 2; const j = (a + k + e) * 2; const o = (a + k) * 2;
      for (let c = 0; c < 2; c++) out[o + c] = clamp16(((i >= 0 && i < n * 2 ? src[i + c] : 0) * v + (j >= 0 && j < n * 2 ? src[j + c] : 0) * w) * m);
    }
    pos = a + x; d = e; cuts++;
  };
  /** The best place to cut between a and b (samples of the mashup), and what offset to go on with. */
  const search = (a, b, g2) => {
    let best = null; const L = Math.max(8, Math.round(X / DEC)); const step = Math.max(1, Math.round(S(0.002)));
    for (let c = b; c >= a; c -= step) {
      const e = c + d - T(c); const room = Math.abs(e + g2 * far); const from = Math.floor((c + d) / DEC); if (from < 0 || from + L >= low.length) return { at: c, e: Math.round(T(c) - c) };
      const here = power(from, L); if (here < L * 9) return { at: c, e: Math.round(T(c) - c - g2 * far * 0.9) }; // silence: nobody will know
      const least2 = Math.max(1, Math.round(S(0.003) / DEC)); const most = Math.floor(room / DEC);
      for (let k = least2; k <= most; k++) {
        const to = from - g2 * k; if (to < 0 || to + L >= low.length) continue;
        let xy = 0; for (let i = 0; i < L; i++) xy += low[from + i] * low[to + i];
        const there = power(to, L); let score = xy / Math.sqrt(here * there + 1) - 0.12 * (1 - k / most) - 0.05 * ((b - c) / (b - a + 1));
        if (score > (best?.score ?? -9)) {
          // an attack between the two places would be heard twice, or not at all
          const lo = Math.min(from, to) * DEC; const hi = (Math.max(from, to) + L) * DEC; const sharpness = attack(lo, hi); if (sharpness > 1.3) score -= Math.min(0.9, (sharpness - 1.3) * 0.6);
          if (score > (best?.score ?? -9)) best = { score, at: c, k };
        }
      }
    }
    if (!best) return { at: b, e: Math.round(T(b) - b) };
    // sharpen on all the samples
    let top = -Infinity; let e = d - g2 * best.k * DEC;
    for (let q = -DEC; q <= DEC; q++) {
      const f = d - g2 * best.k * DEC + q; let xy = 0; let yy = 1;
      for (let k = 0; k < X; k++) { const i = (best.at + k + d) * 2; const j = (best.at + k + f) * 2; const u = (src[i] ?? 0) + (src[i + 1] ?? 0); const v = (src[j] ?? 0) + (src[j + 1] ?? 0); xy += u * v; yy += v * v; }
      const s = xy / Math.sqrt(yy); if (s > top) { top = s; e = f; }
    }
    return { at: best.at, e };
  };

  while (pos < size) {
    while (mark < marks.length && marks[mark] < pos + d + guard) mark++;
    const h = marks[mark]; let forced = null;
    if (h !== undefined) {
      const due = back(h); const comes = h - d; const late = comes - due;
      if (Math.abs(late) >= S(0.0008)) { const z = Math.min(due, comes) - guard; const x = Math.min(HX, Math.floor(z - pos)); if (x >= S(0.0012)) forced = { a: Math.floor(z - x), x, e: Math.round(h - due) }; else { mark++; continue; } }
      else forced = { a: Math.floor(Math.min(comes, size)), pass: true };
    }
    // how far the sound can go on before it is too far from its place
    const e0 = pos + d - T(pos); const ahead = Math.min(size, pos + S(0.5)); const e1 = ahead + d - T(ahead); const g2 = Math.sign(e1 - e0); const speed = Math.abs(e1 - e0) / Math.max(1, ahead - pos);
    const limit = speed < 1e-9 ? Infinity : pos + Math.max(0, (far - g2 * e0) / speed);
    const stop = forced ? forced.a : size;
    if (limit < stop - least) {
      const b = Math.floor(limit); const a = Math.min(b, Math.max(pos + least, b - S(0.036)));
      const c = search(Math.max(pos, a), Math.max(pos, b), g2 || 1); turn(Math.max(pos, c.at), X, c.e);
    } else if (!forced) copy(size);
    else if (forced.pass) { copy(Math.max(pos, Math.min(size, forced.a))); mark++; if (pos >= size) break; } else { turn(forced.a, forced.x, forced.e); mark++; }
  }
  return { pcm: out, start, spb, cuts };
}
