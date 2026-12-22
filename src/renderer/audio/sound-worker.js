// The heavy work on the sound, away from the interface: keeps the decoded stems, listens to a track, and
// brings a stem to the tempo and the key of the mashup.
import { hear, peaksOf } from '../../shared/listen.js';
import { noOffset } from '../../shared/pcm.js';
import { marksOf, stretch } from '../../shared/stretch.js';

const RATE = 44100; const sources = new Map(); // key -> Int16Array, stereo
const shared = self.crossOriginIsolated === true && typeof SharedArrayBuffer === 'function';
const alloc = (n) => (shared ? new Int16Array(new SharedArrayBuffer(n * 2)) : new Int16Array(n));
const marks = new Map(); // drums key + grid -> where drums and bass are cut
const get = (key) => { const p = sources.get(key); if (!p) throw new Error('This stem is not loaded'); return p; };

const DO = {
  /** A decoded stem (floats): kept as 16-bit stereo, without the silence the encoder put in front. */
  take({ key, l, r, skip = 0, frames = Infinity }) {
    const n = Math.max(0, Math.min(l.length - skip, frames)); const a = noOffset(skip ? l.subarray(skip) : l, RATE); const b = r ? noOffset(skip ? r.subarray(skip) : r, RATE) : a; const pcm = alloc(n * 2);
    for (let i = 0; i < n; i++) { const x = a[i] * 32767; const y = b[i] * 32767; pcm[2 * i] = x > 32767 ? 32767 : x < -32768 ? -32768 : Math.round(x); pcm[2 * i + 1] = y > 32767 ? 32767 : y < -32768 ? -32768 : Math.round(y); }
    sources.set(key, pcm); const peaks = peaksOf(pcm); return [{ peaks, frames: n, bytes: pcm.byteLength }, [peaks.buffer]];
  },
  hear({ track, analysis, vocals, keys }) { return [hear(track, analysis, vocals, Object.fromEntries(Object.entries(keys).map(([part, key]) => [part, get(key)])), RATE)]; },
  make({ key, drums, grid, bpm, pitch, part }) {
    const pcm = get(key); let hits = null;
    if ((part === 'drums' || (part === 'bass' && !pitch)) && sources.has(drums)) { const k = `${drums}|${grid.firstBeat}|${grid.bpm}`; let m = marks.get(k); if (!m) marks.set(k, m = marksOf(sources.get(drums), grid, RATE)); hits = part === 'drums' ? m.hits : m.kicks; }
    const r = stretch(pcm, { rate: RATE, grid, bpm, pitch, part, hits, alloc }); const out = !shared && r.pcm === pcm ? pcm.slice() : r.pcm;
    return [{ ...r, pcm: out, own: r.pcm === pcm }, shared ? [] : [out.buffer]];
  },
  drop({ keys }) { for (const k of keys) { sources.delete(k); for (const m of [...marks.keys()]) if (m.startsWith(`${k}|`)) marks.delete(m); } return [true]; },
};

self.onmessage = ({ data }) => {
  try { const [result, transfer] = DO[data.do](data); self.postMessage({ id: data.id, result }, transfer ?? []); } catch (err) { self.postMessage({ id: data.id, error: String(err?.message ?? err) }); }
};
