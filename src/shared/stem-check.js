// Stems made before 1.58.2 can have one of two faults. FAST: four silent stems for seconds on very loud
// tracks. HQ: a track with a steady offset gave it whole to each stem, and together they saturate.
// Both show in the peaks kept with the stems, so they are found without decoding anything.
import { base64ToU8 } from './bytes.js';

/** Written with every separation from 1.58.2 on. */
export const STEMS_VERSION = 2;

const LOUD = 40;       // of 255: the track plays (bands of its stored waveform)
const HOLE_SEC = 0.5;
const OFFSET = 6;      // of 255: a stem that never goes under this carries an offset

/**
 * What is wrong with stems: 'holes', 'offset', or null.
 * @param {{v?: number, quality?: string, env?: {pps: number, data: (string|Uint8Array)[]}}} meta
 * @param {{pps: number, low: Uint8Array, mid: Uint8Array, high: Uint8Array}|null} wave the track's waveform
 */
export function stemsFault(meta, wave) {
  if (!meta || meta.v >= STEMS_VERSION || !meta.env?.data?.length) return null;
  const env = meta.env.data.map((d) => (typeof d === 'string' ? base64ToU8(d) : d));
  const { pps } = meta.env;
  const n = Math.min(...env.map((e) => e.length));
  if (n < 10 * pps) return null;
  if (meta.quality === 'hq') {
    // the edges are left out: a second of silence there says nothing
    const floors = env.map((e) => { let m = 255; for (let i = pps; i < n - pps; i++) if (e[i] < m) m = e[i]; return m; });
    return Math.min(...floors) >= OFFSET ? 'offset' : null;
  }
  if (!wave) return null;
  let run = 0;
  for (let i = 0; i < n; i++) {
    const k = Math.floor((i * wave.pps) / pps);
    const plays = Math.max(wave.low[k] ?? 0, wave.mid[k] ?? 0, wave.high[k] ?? 0) >= LOUD;
    run = plays && env.every((e) => e[i] === 0) ? run + 1 : 0;
    if (run >= HOLE_SEC * pps) return 'holes';
  }
  return null;
}
