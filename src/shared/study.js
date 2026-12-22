// Everything the DJ knows about a track. On paper first (Reboxed's analysis: grid, waveform, where someone
// sings), then from its sound once it is decoded: is the tempo right, where the kicks really fall, how loud
// its loud parts are.
import { BLOCK, doubled, openWave, trackBlocks } from './structure.js';
import { toBeatgrid } from './beatgrid.js';
import { IMPORTED, OWN, kickAt, kickMap, loudness, realTempo } from './beats.js';

export const TARGET = -10; // LUFS of the loud parts: every track plays at the same level
const SLOW = 100; // under this tempo, hard music is written at half its speed
const HARDER = /hard|raw|core|uptempo|gabber|terror|tek|techno|schranz|acid|trance|tribe|jump|psy|indus/i;

/**
 * On paper: {blocks, profile, grid, bpm, vocals, wave, loose, expect (where its kicks usually are on such a
 * grid)}. t: the track, a: Reboxed's analysis of it.
 * Without a waveform the blocks are counted on trust (see rough). null when nothing at all is known.
 */
export function study(t, a) {
  let grid = t?.beatgrid ?? a?.beatgrid ?? null; const wave = openWave(a?.waveform ?? null);
  if (grid && grid.bpm < SLOW && HARDER.test(t.genre ?? '')) grid = doubled(grid);
  const s = grid && wave ? trackBlocks(grid, wave) : null;
  if (!s) return rough(t, a, grid);
  return { ...s, bpm: s.grid.bpm, vocals: sung(t, a), wave, loose: false, expect: expected(t) };
}
/** Where someone sings. A single part from end to end says nothing: a fault in the file was taken for a voice. */
const sung = (t, a) => { const v = a?.vocals ?? null; return v?.length === 1 && v[0][0] < 0.3 && v[0][1] > (t?.duration ?? Infinity) - 1 ? null : v; };
const expected = (t) => (t?.source === 'rekordbox' && /\.mp3$/i.test(t.path ?? '') ? IMPORTED : OWN);
/** What listen() needs of a track, for the worker: study(about.t, about.a). */
export const aboutOf = (t, a) => ({ t: { beatgrid: t.beatgrid, genre: t.genre, bpm: t.bpm, duration: t.duration, source: t.source, path: t.path }, a });

const PART = { CHORUS: 'drop', UP: 'build', DOWN: 'break' };
const LEVELS = { drop: [1, 0.9, 0.9, 0.9], groove: [0.8, 0.6, 0.6, 0.8], build: [0.3, 0.7, 0.7, 0.2], break: [0.2, 0.5, 0.3, 0] }; // low, mid, high, kick
/** No waveform: blocks of 32 beats from the start of each phrase (or from the first bar), as loud as their name says. */
function rough(t, a, grid) {
  const g = toBeatgrid(grid ?? (t?.bpm > 0 ? { bpm: t.bpm, firstBeat: 0, beat: 1 } : null)); if (!g || !(t?.duration > 0)) return null;
  let i0 = Math.ceil(g.indexAt(0) - 0.02); while (g.barPos(i0) !== 0) i0++;
  const n = Math.floor(g.indexAt(t.duration) - i0); if (n < 16) return null;
  const parts = (a?.phrases?.phrases ?? a?.phrases ?? []).map((p) => ({ k: Math.max(0, Math.round(g.indexAt(p.start) - i0)), z: Math.min(n, Math.round(g.indexAt(p.end) - i0)), what: PART[p.label] ?? 'groove' })).filter((p) => p.z > p.k);
  if (!parts.length) parts.push({ k: 0, z: n, what: 'groove' });
  const profile = { n, i0, low: new Float32Array(n), mid: new Float32Array(n), high: new Float32Array(n), kick: new Float32Array(n) }; const blocks = [];
  for (const p of parts) for (let k = p.k; k < p.z; k += BLOCK) {
    const z = Math.min(p.z, k + BLOCK); const [low, mid, high, kick] = LEVELS[p.what];
    for (const [f, v] of [['low', low], ['mid', mid], ['high', high], ['kick', kick]]) profile[f].fill(v, k, z);
    blocks.push({ k, beats: z - k, at: g.timeOf(i0 + k), end: g.timeOf(i0 + z), change: k === p.k ? 1 : 0, low, mid, high, kick, level: 0.45 * low + 0.35 * mid + 0.2 * high, what: p.what });
  }
  return { blocks, profile, grid: g, shift: 0, bpm: g.bpm, vocals: sung(t, a), wave: null, loose: !grid, expect: expected(t) };
}

/** The same track counted at twice its tempo (a 75 BPM track next to a 150 BPM one). */
export function twice(S) {
  if (S.two === undefined) { const s = S.wave ? trackBlocks(doubled(S.grid.toJSON()), S.wave) : null; S.two = s ? { ...S, ...s, bpm: s.grid.bpm, two: null } : null; }
  return S.two;
}

/** Up to `n` loud blocks spread over the track. */
export function loudBlocks(S, n = 6) {
  let l = S.blocks.filter((b) => b.what === 'drop' && b.beats >= 16);
  if (l.length < 2) l = S.blocks.filter((b) => b.what !== 'break' && b.beats >= 16);
  if (!l.length) l = S.blocks.filter((b) => b.beats >= 16);
  return l.length <= n ? l : Array.from({ length: n }, (_, i) => l[Math.round((i * (l.length - 1)) / (n - 1))]);
}

/**
 * From the sound (stereo 16-bit): {grid (a corrected one, or null), loose (its tempo moves: nothing can be
 * laid on it beat by beat), kicks (kickMap), lufs, trim (gain)}. Plain data: made in a worker.
 */
export function listen(S, pcm, rate = 44100) {
  let grid = null; let loose = S.loose; let on = S; let blocks = loudBlocks(S); let g = S.grid; let i0 = S.profile.i0;
  const tempos = loose ? [] : blocks.slice(0, 5).map((b) => ({ b, r: realTempo(pcm, Math.max(0, b.at - 0.2), b.end, g.bpm, rate) })).filter((x) => x.r);
  const mid = (l) => [...l].sort((x, y) => x - y)[l.length >> 1];
  if (tempos.length && mid(tempos.map((x) => x.r.gain)) > 1.25) {
    const sure = tempos.filter((x) => x.r.gain > 1.1); const bpm = mid(sure.map((x) => x.r.bpm));
    if (sure.length >= 2 && sure.filter((x) => Math.abs(x.r.bpm / bpm - 1) < 0.0005).length >= sure.length * 0.75) { // one tempo, just not the one written
      const { b, r } = sure[0]; const beat = Math.max(0, b.at - 0.2) + r.phase; const period = 60 / bpm; const first = beat - Math.floor(beat / period) * period;
      const old = Math.round((b.at - first) / period); // the beat that starts this block stays the first of a bar
      grid = { bpm: Math.round(bpm * 1000) / 1000, firstBeat: Math.round(first * 10000) / 10000, beat: (((-old % 4) + 4) % 4) + 1 };
    } else loose = true;
  }
  if (grid) { const s = trackBlocks(grid, S.wave); if (s) { on = s; g = s.grid; i0 = s.profile.i0; blocks = loudBlocks(s); } else { grid = null; loose = true; } }
  const kicks = loose ? null : kickMap(pcm, loudBlocks(on, 12).map((b) => Array.from({ length: b.beats }, (_, k) => g.timeOf(i0 + b.k + k))), rate, grid ? OWN : S.expect);
  const lufs = loudness(pcm, blocks.slice(0, 4).map((b) => [b.at, b.end]), rate);
  return { grid, loose, kicks, lufs, trim: lufs == null ? 1 : 10 ** (Math.max(-12, Math.min(6, TARGET - lufs)) / 20) };
}
/** What was heard, put back on what was known. */
export function heard(S, h) {
  if (!h) return S;
  const s = h.grid ? trackBlocks(h.grid, S.wave) : null;
  return { ...S, ...(s ? { ...s, bpm: s.grid.bpm } : {}), two: undefined, loose: h.loose, kicks: h.kicks, lufs: h.lufs, trim: h.trim };
}
/** A time of the grid, where the kick really is. */
export const real = (S, t) => t + kickAt(S.kicks, t);
