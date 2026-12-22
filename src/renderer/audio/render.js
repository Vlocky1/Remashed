// The export: the same graph as the one that is heard, rendered faster than real time, encoded, then
// decoded again and measured before it is given to anyone: where its beats are, whether anything is
// missing, whether anything is too loud.
import { lengthOf } from '../../shared/project.js';
import { LATE } from '../../shared/limiter.js';
import { masterOut, Mix, RATE } from './graph.js';

export const BEFORE = 882; // samples kept before beat 0: the hit on it is whole
const PIECE = 1 << 18; const TAIL = Math.round(3.2 * RATE);

/** The mashup rendered: {l, r (floats), beat0 (sample of beat 0)}. */
export async function renderMix(project, bank, { onPart = () => {}, signal = null } = {}) {
  await bank.ready(project, (n, all) => onPart('stems', all ? n / all : 1)); if (signal?.aborted) throw new Error('stopped');
  const n0 = -BEFORE; const body = Math.round((lengthOf(project) * 60 * RATE) / project.bpm) - n0; const frames = Math.ceil((body + TAIL + LATE) / 128) * 128; if (body < RATE / 2) throw new Error('There is nothing to export');
  const ctx = new OfflineAudioContext(2, frames, RATE); const m = await masterOut(ctx); m.out.connect(ctx.destination); const mix = new Mix(ctx, project, (c) => bank.sound(c, project), m.in); if (mix.missing) throw new Error('Some stems are not ready');
  const piece = (k) => { const a = k * PIECE; if (a < frames) mix.play(a / RATE, n0 + a, n0 + Math.min(frames, a + PIECE)); }; piece(0); piece(1);
  const stopped = new Promise((_ok, no) => { for (let k = 1; (k + 1) * PIECE < frames; k++) ctx.suspend((k * PIECE) / RATE).then(() => { if (signal?.aborted) return no(new Error('stopped')); piece(k + 1); onPart('mix', (k * PIECE) / frames); ctx.resume(); return null; }).catch(no); });
  const b = await Promise.race([ctx.startRendering(), stopped]); onPart('mix', 1); const l = b.getChannelData(0); const r = b.getChannelData(1);
  let end = frames; while (end > LATE + body + 2000 && Math.abs(l[end - 1]) < 0.0004 && Math.abs(r[end - 1]) < 0.0004) end--; return { l: l.subarray(LATE, end), r: r.subarray(LATE, end), beat0: BEFORE };
}

/** Where `b` (decoded) starts against `a` (rendered): samples, found at several places that must agree. */
export function delayOf(a, b, most = 3000) {
  const N = 4096; const found = []; const spots = 12;
  for (let q = 1; q <= spots; q++) {
    let at = Math.floor((q * (a.length - N - most)) / (spots + 1)); let e = 0; for (let i = 0; i < N; i++) e += a[at + i] ** 2; if (e < 1) continue; let best = -Infinity; let off = 0;
    for (let d = 0; d < most; d += 1) { let s = 0; for (let i = 0; i < N; i += 4) s += a[at + i] * (b[at + d + i] ?? 0); if (s > best) { best = s; off = d; } }
    found.push(off);
  }
  if (!found.length) return { delay: 0, sure: false }; const s = [...found].sort((x, y) => x - y); const mid = s[s.length >> 1]; return { delay: mid, sure: found.filter((x) => Math.abs(x - mid) <= 1).length >= found.length * 0.7 };
}
/** {peak (0..), holes (s): where the mix plays and the file does not, lost (dB): how far the file is from the mix}. */
export function compare(mix, file, delay) {
  let peak = 0; for (const c of file) for (const x of c) { const v = x < 0 ? -x : x; if (v > peak) peak = v; } const step = RATE / 10; let holes = 0; let a2 = 0; let d2 = 0; const [l] = file;
  for (let i = 0; i + step < mix.l.length; i += step) { let a = 0; let b = 0; for (let k = 0; k < step; k++) { const x = mix.l[i + k]; const y = l[i + k + delay] ?? 0; a += x * x; b += y * y; d2 += (x - y) ** 2; } a2 += a; if (a / step > 0.0004 && b < a * 0.25) holes += 0.1; }
  return { peak, holes: Math.round(holes * 10) / 10, lost: 10 * Math.log10((d2 + 1e-9) / (a2 + 1e-9)) };
}

/**
 * Renders, encodes and checks: {job, bytes, grid: {bpm, firstBeat, beat}, duration, at(beat) → s, check}. The caller
 * then puts it in its place (window.rm.mashup.commit) or elsewhere.
 */
export async function makeMp3(project, bank, { kbps = 320, tags = {}, onPart = () => {}, signal = null } = {}) {
  const api = window.rm.mashup; const mix = await renderMix(project, bank, { signal, onPart }); const job = await api.begin({ rate: RATE, kbps, tags });
  try {
    const n = mix.l.length; const size = RATE * 2; for (let i = 0; i < n; i += size) {
      if (signal?.aborted) throw new Error('stopped'); const m = Math.min(size, n - i); const pcm = new Int16Array(m * 2); for (let k = 0; k < m; k++) { const x = mix.l[i + k] * 32767; const y = mix.r[i + k] * 32767; pcm[2 * k] = Math.round(x > 32767 ? 32767 : x < -32768 ? -32768 : x); pcm[2 * k + 1] = Math.round(y > 32767 ? 32767 : y < -32768 ? -32768 : y); }
      await api.pcm(job, pcm); onPart('mp3', (i + m) / n);
    }
    const bytes = await api.end(job); const size2 = bytes.byteLength; onPart('check', 0); const b = await new OfflineAudioContext(2, 1, RATE).decodeAudioData(bytes); const file = [b.getChannelData(0), b.getChannelData(1)]; const { delay, sure } = delayOf(mix.l, file[0]); const check = { delay, sure, ...compare(mix, file, delay) };
    if (!sure) throw new Error('The exported file does not match the mashup'); if (check.holes > 0.3) throw new Error(`The exported file has holes (${check.holes} s)`); onPart('check', 1);
    const spb = 60 / project.bpm; const first = (mix.beat0 + delay) / RATE; return { job, size: size2, duration: b.duration, grid: { bpm: project.bpm, firstBeat: Math.round(first * 1e5) / 1e5, beat: 1 }, at: (beat) => Math.round((first + beat * spb) * 1000) / 1000, check };
  } catch (err) { await api.cancel(job); throw err; }
}
