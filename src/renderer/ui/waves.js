// What is drawn of a stem: its peaks, at any zoom without reading more than two values per pixel. First the
// envelope Reboxed keeps beside the stems (there at once), then the exact one once the sound is decoded.
import { base64ToU8 } from '../../shared/bytes.js';
import { PARTS } from '../../shared/project.js';

const FINE = 44100 / 64; // values a second in the exact peaks
/** Each level holds half as many values as the one before: the higher of two neighbours. */
function levels(data) { const l = [data]; while (l.at(-1).length > 256) { const a = l.at(-1); const b = new Uint8Array(Math.ceil(a.length / 2)); for (let i = 0; i < b.length; i++) b[i] = Math.max(a[2 * i], a[2 * i + 1] ?? 0); l.push(b); } return l; }

export class Waves extends EventTarget {
  constructor(bank) { super(); this.bank = bank; this.map = new Map(); this.asked = new Set(); this.v = 0; bank.addEventListener('peaks', () => { this.v++; this.dispatchEvent(new Event('change')); }); }

  /** {levels, pps} of a part of a track, or null when nothing is known yet. */
  of(id, part) {
    const key = `${id}|${part}`; const m = this.map.get(key); const p = this.bank.peaks(id, part); if (p) { if (m?.from === p) return m; const w = { from: p, levels: levels(p), pps: FINE }; this.map.set(key, w); return w; }
    if (m) return m; if (!this.asked.has(id)) { this.asked.add(id); this.bank.info(id).then((d) => { const env = d?.stems?.env; if (env?.data?.length !== 4 || !(env.pps > 0)) return; PARTS.forEach((x, i) => { const k = `${id}|${x}`; if (!this.map.has(k)) { const data = base64ToU8(env.data[i]); this.map.set(k, { from: data, levels: levels(data), pps: env.pps }); } }); this.v++; this.dispatchEvent(new Event('change')); }).catch(() => {}); }
    return null;
  }
}

/** The peak (0..1) between times a and b (s). */
export function peakIn(w, a, b) {
  let n = Math.max(0, Math.log2(Math.max(1, (b - a) * w.pps)) | 0); n = Math.min(n, w.levels.length - 1); const l = w.levels[n]; const k = w.pps / 2 ** n; const i0 = Math.floor(a * k); const i1 = Math.max(i0, Math.ceil(b * k) - 1); let m = 0;
  for (let i = Math.max(0, i0); i <= i1 && i < l.length; i++) if (l[i] > m) m = l[i]; return m / 255;
}
