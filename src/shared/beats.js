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
 * The straight line through the attacks that come back from block to block: {off (s, at beat 0), drift (s
 * per beat), like (0..1: how much of the track it explains), n (blocks heard), left: [[beat, distance (s),
 * weight]]}. A grid written with two decimals is some milliseconds off at the end of a track; one that was
 * put by ear is off by the same time all along: both are lines, and the attacks of the breaks, that fall
 * anywhere, do not agree on one. places: [{k (beat number of its middle), times: [s]}].
 */
export function kickLine(pcm, places, rate = 44100, expect = OWN) {
  const l = []; let sum = 0;
  for (const { k, times } of places) {
    const s = attackShape(pcm, times, rate, 0.09); if (!s) continue; const all = peaks(smooth(s.curve, 2), s.m, s.hop).slice(0, 8).filter((p) => p.v > 0.12); if (!all.length) continue;
    const w = Math.min(1, s.n / 16); l.push({ k, w, all }); sum += w;
  }
  if (!l.length) return null;
  const NEAR = 0.0035; const score = (off, drift) => { let v = 0; for (const p of l) { const x0 = off + drift * p.k; let b = 0; for (const q of p.all) { const d = Math.abs(q.x - x0); if (d < NEAR) b = Math.max(b, q.v * (1 - d / NEAR)); } v += b * p.w; } return v; };
  const far = Math.max(...l.map((p) => Math.abs(p.k)), 1); const steep = Math.min(0.0002, 0.05 / far); const dStep = 0.0012 / far; let best = { v: -1, off: expect, drift: 0 };
  const mid = (l[0].k + l.at(-1).k) / 2; // the usual place counts where the track is, not at its beat 0
  for (let drift = 0; drift <= steep; drift += dStep) for (const d of drift ? [drift, -drift] : [0]) for (let at = -0.06; at <= 0.06; at += 0.0008) {
    const v = score(at - d * mid, d) * usual(at, expect) * (1 - 0.1 * Math.abs(d) / steep); if (v > best.v) best = { v, off: at - d * mid, drift: d };
  }
  // sharpen: least squares on the attacks that are on it
  for (let turn = 0; turn < 3; turn++) {
    let w = 0; let x = 0; let y = 0; let xx = 0; let xy = 0;
    for (const p of l) { const x0 = best.off + best.drift * p.k; let q = null; for (const c of p.all) if (Math.abs(c.x - x0) < NEAR && (!q || c.v * (1 - Math.abs(c.x - x0) / NEAR) > q.g)) q = { ...c, g: c.v * (1 - Math.abs(c.x - x0) / NEAR) }; if (!q) continue; const g = q.v * p.w; w += g; x += g * p.k; y += g * q.x; xx += g * p.k * p.k; xy += g * p.k * q.x; }
    const den = w * xx - x * x; if (!(w > 0)) break; if (den > 1e-6 * w * w) { const drift = (w * xy - x * y) / den; if (Math.abs(drift) <= steep * 1.5) best.drift = drift; } best.off = (y - best.drift * x) / w;
  }
  const left = l.map((p) => { const x0 = best.off + best.drift * p.k; const q = p.all.reduce((a, b) => (Math.abs(b.x - x0) - 0.01 * b.v < Math.abs(a.x - x0) - 0.01 * a.v ? b : a)); return [p.k, q.x - x0, q.v * p.w]; });
  return { off: best.off, drift: best.drift, like: score(best.off, best.drift) / sum, n: l.length, left };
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
