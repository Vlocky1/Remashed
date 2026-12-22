// What is checked and repaired in a decoded sound before it goes on a deck.

/**
 * Takes a steady offset out of a channel (floats, in place): a high-pass at 5 Hz, only when there is one.
 * Nobody hears it, but it eats the headroom, and the stems of such a track may carry it whole, each of
 * them: put together, they would saturate from end to end.
 */
export function noOffset(ch, rate = 44100) {
  let s = 0; for (let i = 0; i < ch.length; i++) s += ch[i];
  if (Math.abs(s) < 0.01 * ch.length) return ch;
  const r = 1 - (2 * Math.PI * 5) / rate; let x0 = ch[0]; let y = 0;
  for (let i = 0; i < ch.length; i++) { const x = ch[i]; y = x - x0 + r * y; x0 = x; ch[i] = y; }
  return ch;
}

// Stems with holes. An engine can leave its four stems silent for seconds where the track is very loud
// (Reboxed's FAST one did): played in place of the track, they would stop the music.
const STEP = 0.25; // s
const LOUD = 0.05 ** 2; // the track plays: over -26 dBFS
const GONE = 0.01; // its stems put together: 20 dB under it, or less

/** Mean power of a sound (stereo 16-bit) every quarter of a second. from: the frame where it starts (stems kept in MP3 come a little late). */
export function powers(pcm, rate = 44100, from = 0) {
  const step = 2 * Math.round(STEP * rate); const out = new Float32Array(Math.max(0, Math.floor((pcm.length - 2 * from) / step)));
  for (let w = 0; w < out.length; w++) { let s = 0; const a = 2 * from + w * step; for (let i = a; i < a + step; i++) s += pcm[i] * pcm[i]; out[w] = s / (step * 32768 * 32768); }
  return out;
}

/** Seconds where a track plays loud while its stems say nothing (powers of the track, and of each layer of stems). */
export function holes(track, layers) {
  let n = 0;
  for (let w = 0; w < track.length; w++) if (track[w] > LOUD && layers.reduce((s, l) => s + (l[w] ?? 0), 0) < GONE * track[w]) n++;
  return n * STEP;
}
