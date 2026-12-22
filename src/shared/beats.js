// What only the sound can say, from the decoded track (stereo, 16 bits): where the kicks really fall on
// the beat grid, whether the tempo of the grid is the real one, how loud a part is to the ear.
// Many beats are laid on top of each other: what comes back on every beat stands out, one odd beat does not.
const MS = 44; // samples in a millisecond at 44.1 kHz

/** Loudness of the lows and of the highs every `hop` samples, from a frame on. */
function envelopes(pcm, from, n, rate, hop = MS) {
  const kl = 1 - Math.exp((-2 * Math.PI * 150) / rate); const kh = 1 - Math.exp((-2 * Math.PI * 1800) / rate);
  let l1 = 0; let l2 = 0; let h1 = 0; const lo = new Float32Array(n); const hi = new Float32Array(n); const N = pcm.length / 2;
  for (let h = 0, i = from; h < n; h++) {
    let a = 0; let b = 0;
    for (let k = 0; k < hop; k++, i++) { const x = i >= 0 && i < N ? pcm[2 * i] + pcm[2 * i + 1] : 0; l1 += kl * (x - l1); l2 += kl * (l1 - l2); h1 += kh * (x - h1); const y = x - h1; a += l2 * l2; b += y * y; }
    lo[h] = Math.sqrt(a / hop); hi[h] = Math.sqrt(b / hop);
  }
  return [lo, hi];
}

/** A curve without its small bumps (r: ms each side). */
const smooth = (c, r) => Float32Array.from(c, (_, k) => { let s = 0; let w = 0; for (let q = -r; q <= r; q++) { const g = r + 1 - Math.abs(q); if (k + q >= 0 && k + q < c.length) { s += g * c[k + q]; w += g; } } return s / w; });

/**
 * The attacks around the beats at `times` (s), laid on top of each other: how much louder it gets at each
 * millisecond from -span to +span, the click of the kick before its body (basses wobble, clicks do not).
 * {curve (1 = as clear as it gets), m (index of the beat itself), hop (s), n} or null.
 */
export function attackShape(pcm, times, rate = 44100, span = 0.12) {
  if (times.length < 6) return null;
  const m = Math.round((span * rate) / MS); const w = 2 * m + 1; const pad = 24;
  const rows = times.map((t) => envelopes(pcm, Math.round(t * rate) - (m + pad) * MS, w + 2 * pad, rate));
  const tops = [0, 1].map((b) => { const v = rows.map((r) => Math.max(...r[b])).sort((x, y) => x - y); return v[Math.floor(v.length * 0.7)] || 1; });
  const bands = [new Float32Array(w), new Float32Array(w)]; let n = 0;
  for (const r of rows) {
    if (Math.max(...r[0]) < tops[0] * 0.3) continue; // no kick on this beat
    n++;
    for (let b = 0; b < 2; b++) {
      const l = Float32Array.from(r[b], (v) => Math.log2(Math.min(tops[b], v) + tops[b] * 0.05));
      // the rise over ~3 ms against the loudest of the 12 ms before
      for (let k = 0; k < w; k++) { const i = k + pad; const now = (l[i + 1] + l[i + 2] + l[i + 3]) / 3; let before = -99; for (let q = 2; q <= 12; q++) before = Math.max(before, l[i - q]); bands[b][k] += Math.max(0, now - before) / rows.length; }
    }
  }
  if (n < 6) return null;
  const [low, high] = bands.map((c) => Math.max((0.12 * n) / rows.length, ...smooth(c, 2)));
  return { curve: bands[0].map((v, k) => (0.2 * v) / low + (0.8 * bands[1][k]) / high), m, hop: MS / rate, n };
}

/** Peaks of a curve: [{x (s from the grid), v}], strongest first. */
function peaks(c, m, hop) {
  const out = [];
  for (let k = 2; k < c.length - 2; k++) {
    if (!(c[k] >= c[k - 1] && c[k] > c[k + 1] && c[k] >= c[k - 2] && c[k] > c[k + 2])) continue;
    let s = 0; let w = 0; for (let q = -4; q <= 4; q++) if (c[k + q] > c[k] * 0.4) { s += c[k + q] * (k + q); w += c[k + q]; }
    out.push({ x: (s / w - m) * hop, v: c[k] });
  }
  return out.sort((p, q) => q.v - p.v);
}

// Where a kick starts against its grid (s), measured where the attack is clear (196 tracks). OWN: a grid made from
// this very sound. IMPORTED: one that came with an MP3 from rekordbox: it counts the silence the encoder adds,
// which the decoder takes out.
export const OWN = -0.006; export const IMPORTED = -0.0244;
const near = (x, c) => Math.exp(-(((x - c) / 0.009) ** 2));
const usual = (x, c) => (Math.abs(x) > 0.075 ? 0.45 : 0.55) + 0.45 * Math.max(near(x, c), 0.7 * near(x, c === OWN ? IMPORTED : OWN));

/**
 * Where the kicks are on the grid of a track, all along it. places: [[beat times (s)], …], one list per
 * loud block; expect: OWN or IMPORTED. Kicks have several attacks (a click, a body, a rumble before), and
 * some are one long distorted note that fills the beat: the attack that comes back from block to block
 * and falls where such grids usually put the beat wins. It may drift (a tempo a little off) or jump (a
 * track edited by hand) when the sound clearly says so; a block that says nothing leaves it where it was.
 * Returns {at: [[s, offset (s)], …], offset (s, the usual one), sure (0..1: how well the blocks agree), expect}.
 */
export function kickMap(pcm, places, rate = 44100, expect = OWN) {
  const l = []; const seen = [];
  for (const times of places) {
    const s = attackShape(pcm, times, rate); if (!s) continue; const all = peaks(smooth(s.curve, 2), s.m, s.hop).slice(0, 8); if (!all.length) continue;
    l.push({ t: times[times.length >> 1], all: all.map((p) => ({ x: p.x, v: p.v * usual(p.x, expect), way: 0, from: null })) });
    for (const p of all) if (!seen.some((x) => Math.abs(x - p.x) < 0.0005)) seen.push(p.x);
  }
  if (!l.length) return { at: [], offset: expect, sure: 0, expect };
  for (const p of l) { const own = p.all.slice(); for (const x of seen) if (!own.some((q) => Math.abs(q.x - x) < 0.0005)) p.all.push({ x, v: 0, way: 0, from: null }); } // to stay in place
  const move = (dx) => 0.8 * Math.min(1, (dx / 0.005) ** 2);
  l.forEach((p, i) => { for (const q of p.all) { q.way = q.v; if (!i) continue; let best = -9; for (const o of l[i - 1].all) { const w = o.way - move(q.x - o.x); if (w > best) { best = w; q.from = o; } } q.way += best; } });
  let q = l.at(-1).all.reduce((x, y) => (y.way > x.way ? y : x)); const at = []; let sum = 0;
  for (let i = l.length - 1; i >= 0; i--) { at.unshift([l[i].t, q.x]); sum += Math.min(1, q.v / 0.45); q = q.from; }
  const off = at.map((x) => x[1]).sort((x, y) => x - y);
  return { at, offset: off[off.length >> 1], sure: sum / Math.max(2, l.length), expect };
}

/** The offset of the kicks at a time (s): between two blocks measured, a line, or the closest one when they jump. Unclear: the usual one. */
export function kickAt(map, t) {
  if (!map) return 0;
  if (map.sure < 0.5 || !map.at.length) return map.expect ?? 0;
  const l = map.at; if (t <= l[0][0]) return l[0][1]; if (t >= l.at(-1)[0]) return l.at(-1)[1];
  const i = l.findIndex((x) => x[0] > t); const [a, u] = l[i - 1]; const [b, v] = l[i]; const k = (t - a) / (b - a);
  return Math.abs(v - u) > 0.012 ? (k < 0.5 ? u : v) : u + (v - u) * k;
}

/**
 * The tempo that lays the attacks of a passage [from, to] (s) on top of each other best, within 2 % of
 * `bpm`: {bpm, gain (how much better than bpm itself, 1 = the grid is right), phase (s of a beat after from)}.
 */
export function realTempo(pcm, from, to, bpm, rate = 44100, span = 0.02) {
  const hop = 2 * MS; const n = Math.floor(((to - from) * rate) / hop); if (n < 400) return null;
  const [lo, hi] = envelopes(pcm, Math.floor(from * rate), n, rate, hop); const on = new Float32Array(n);
  for (const [e, w] of [[lo, 0.4], [hi, 0.6]]) {
    const top = Float32Array.from(e).sort()[Math.floor(n * 0.98)] || 1; const l = Float32Array.from(e, (v) => Math.log2(Math.min(top, v) + 0.05 * top));
    for (let i = 7; i < n - 2; i++) { let b = -99; for (let q = 1; q <= 6; q++) b = Math.max(b, l[i - q]); on[i] += w * Math.max(0, (l[i + 1] + l[i + 2]) / 2 - b); }
  }
  const list = []; for (let i = 0; i < n; i++) if (on[i] > 0.05) list.push(i);
  const fold = (x) => {
    const p = ((60 / x) * rate) / hop; const bins = Math.round(p); const f = new Float32Array(bins); for (const i of list) f[Math.floor(((i / p) % 1) * bins) % bins] += on[i];
    let best = 0; let v = 0; for (let k = 0; k < bins; k++) { const s = f[k] + f[(k + 1) % bins] + f[(k + bins - 1) % bins]; if (s > v) { v = s; best = k; } }
    return { v, bpm: x, phase: (best / bins) * (60 / x) };
  };
  const at = fold(bpm); let top = at; const step = 0.0002; const steps = Math.round(span / step);
  for (let k = -steps; k <= steps; k++) { const r = fold(bpm * (1 + k * step)); if (r.v > top.v * 1.02) top = r; }
  return { bpm: top.bpm, gain: top.v / (at.v || 1), phase: top.phase };
}

/** Loudness to the ear (ITU-R BS.1770) of parts [[from, to] s, …], in LUFS; null when there is nothing to hear. */
export function loudness(pcm, parts, rate = 44100) {
  // the standard's two filters (a shelf, then a high-pass), computed for this rate
  const K1 = Math.tan((Math.PI * 1681.974450955533) / rate); const Vh = 10 ** (3.999843853973347 / 20); const Vb = Vh ** 0.4996667741545416; const Q1 = 0.7071752369554196; const d1 = 1 + K1 / Q1 + K1 * K1;
  const A = [(Vh + (Vb * K1) / Q1 + K1 * K1) / d1, (2 * (K1 * K1 - Vh)) / d1, (Vh - (Vb * K1) / Q1 + K1 * K1) / d1, (2 * (K1 * K1 - 1)) / d1, (1 - K1 / Q1 + K1 * K1) / d1];
  const K2 = Math.tan((Math.PI * 38.13547087602444) / rate); const Q2 = 0.5003270373238773; const d2 = 1 + K2 / Q2 + K2 * K2; const B = [1, -2, 1, (2 * (K2 * K2 - 1)) / d2, (1 - K2 / Q2 + K2 * K2) / d2];
  const blocks = []; const N = pcm.length / 2; const step = Math.round(rate * 0.4);
  for (const [from, to] of parts) {
    const z = new Float64Array(8); let i = Math.max(0, Math.round(from * rate)); const end = Math.min(N, Math.round(to * rate));
    while (i + step <= end) {
      let e = 0;
      for (const last = i + step; i < last; i++) for (let c = 0; c < 2; c++) {
        const x = pcm[2 * i + c] / 32768; const o = c * 4; const y = A[0] * x + z[o]; z[o] = A[1] * x - A[3] * y + z[o + 1]; z[o + 1] = A[2] * x - A[4] * y;
        const v = B[0] * y + z[o + 2]; z[o + 2] = B[1] * y - B[3] * v + z[o + 3]; z[o + 3] = B[2] * y - B[4] * v; e += v * v;
      }
      blocks.push(e / step);
    }
  }
  const db = (e) => -0.691 + 10 * Math.log10(e + 1e-12); const avg = (l) => l.reduce((s, x) => s + x, 0) / Math.max(1, l.length);
  const loud = blocks.filter((e) => db(e) > -70); if (!loud.length) return null;
  const gate = db(avg(loud)) - 10; return db(avg(loud.filter((e) => db(e) > gate)));
}
