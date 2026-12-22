// What a mashup must know of a track before it can use it. On paper first (what Reboxed knows: grid,
// waveform, where someone sings), then from its sound: where the kicks really fall, how loud the music
// and the voice are. Out of it comes a source of the project: a grid whose beat 0 is the first beat of a
// bar and falls on the attack of the kick, blocks of 32 beats, sung parts, levels. Pure: made in a worker.
import { BLOCK, doubled, openWave, trackBlocks } from './structure.js';
import { toBeatgrid } from './beatgrid.js';
import { IMPORTED, kickLine, loudness } from './beats.js';

/** Loud parts of every track are brought to this level (LUFS), and a voice sits this much under them (dB). */
export const TARGET = -10; export const VOICE_UNDER = 4.5;
const SLOW = 100; // under this tempo, hard music is written at half its speed
const HARDER = /hard|raw|core|uptempo|gabber|terror|tek|techno|schranz|acid|trance|tribe|jump|psy|indus/i;
/** Where kicks are against their grid (s): a few milliseconds before it when Reboxed made it, right on it when it put it on time. */
const HERE = -0.003;

/** Where someone sings (s). A single part from end to end says nothing: a fault in the file was taken for a voice. */
export function sungOf(ranges, duration) {
  const l = (ranges ?? []).filter((r) => Array.isArray(r) && r[1] > r[0]);
  return l.length === 1 && l[0][0] < 1.5 && l[0][1] > duration - 1 ? [] : l;
}

/**
 * On paper: {grid, i0 (index of the first bar line), blocks: [{k, beats, what, level…}], loose (no grid at
 * all: counted on trust), expect}. t: the track in the collection, a: Reboxed's analysis of it.
 */
export function study(t, a) {
  let grid = t?.beatgrid ?? a?.beatgrid ?? null; const wave = openWave(a?.waveform ?? null);
  if (grid && grid.bpm < SLOW && HARDER.test(t.genre ?? '')) grid = doubled(grid);
  const expect = t?.source === 'rekordbox' && t.rbLead === undefined && !t.lead && /\.mp3$/i.test(t.path ?? '') ? IMPORTED : HERE;
  const s = grid && wave ? trackBlocks(grid, wave) : null;
  if (s) return { grid: s.grid, i0: s.profile.i0, blocks: s.blocks, loose: false, expect };
  // no waveform: blocks of 32 beats from the start of each phrase (or from the first bar), called what the phrase says
  const g = toBeatgrid(grid ?? (t?.bpm > 0 ? { bpm: t.bpm, firstBeat: 0, beat: 1 } : null)); if (!g || !(t?.duration > 0)) return null;
  let i0 = Math.ceil(g.indexAt(0) - 0.02); while (g.barPos(i0) !== 0) i0++;
  const n = Math.floor(g.indexAt(t.duration) - i0); if (n < 16) return null;
  const NAME = { CHORUS: 'drop', UP: 'build', DOWN: 'break' }; const parts = (a?.phrases?.phrases ?? a?.phrases ?? []).map((p) => ({ k: Math.max(0, Math.round(g.indexAt(p.start) - i0)), z: Math.min(n, Math.round(g.indexAt(p.end) - i0)), what: NAME[p.label] ?? 'groove' })).filter((p) => p.z > p.k);
  if (!parts.length) parts.push({ k: 0, z: n, what: 'groove' });
  const blocks = []; for (const p of parts) for (let k = p.k; k < p.z; k += BLOCK) blocks.push({ k, beats: Math.min(p.z, k + BLOCK) - k, what: p.what, at: g.timeOf(i0 + k), end: g.timeOf(i0 + Math.min(p.z, k + BLOCK)) });
  return { grid: g, i0, blocks, loose: !grid, expect };
}

/** Up to `n` blocks where it plays loud, spread over the track. */
function loudBlocks(blocks, n) {
  let l = blocks.filter((b) => b.what === 'drop' && b.beats >= 16);
  if (l.length < 2) l = blocks.filter((b) => b.what !== 'break' && b.beats >= 16);
  if (!l.length) l = blocks.filter((b) => b.beats >= 16);
  if (!l.length) l = blocks;
  return l.length <= n ? l : Array.from({ length: n }, (_, i) => l[Math.round((i * (l.length - 1)) / (n - 1))]);
}

/**
 * The grid with its lines on the attacks: beat 0 is the first bar line. line: kickLine (null or unclear:
 * where such grids usually are). A tempo that comes within 3 ms of a whole one over the whole track is it.
 */
export function onKicks(g, i0, duration, line, expect = 0) {
  const clear = line && line.like >= 0.22 && line.n >= 3; const off = clear ? line.off : expect; const drift = clear ? line.drift : 0; const n = Math.ceil(g.indexAt(duration)) - i0;
  if (g.beats) { const beats = Array.from({ length: n + 1 }, (_, k) => g.timeOf(i0 + k) + off + drift * k); return { bpm: (60 * n) / (beats[n] - beats[0]), firstBeat: beats[0], beat: 1, beats }; }
  const period = g.period + drift; const start = g.timeOf(i0) + off; const mid = line?.left?.length ? (line.left[0][0] + line.left.at(-1)[0]) / 2 : n / 2; const span = Math.max(mid, n - mid);
  for (const step of [1, 0.5, 0.1, 0.01]) { const bpm = Math.round(60 / period / step) * step; const p = 60 / bpm; if (Math.abs(p - period) * span < 0.003) return { bpm: Math.round(bpm * 100) / 100, firstBeat: start + (period - p) * mid, beat: 1 }; }
  return { bpm: 60 / period, firstBeat: start, beat: 1 };
}

const sum = (l) => (l.some((x) => x !== null) ? 10 * Math.log10(l.reduce((s, x) => s + (x === null ? 0 : 10 ** (x / 10)), 0)) : null);

/**
 * The source of a project, from the track on paper and its decoded stems.
 * t: {id, path, title, artist, genre, key, bpm, duration, beatgrid, source, rbLead, lead}, a: its analysis,
 * vocals: sung ranges (s), pcm: {drums, bass, other, vocals} or {full} (stereo 16-bit).
 * → what addTrack takes, and `sure` (0..1: how clear the kicks are).
 */
export function hear(t, a, vocals, pcm, rate = 44100) {
  const S = study(t.lead ? { ...t, beatgrid: moved(t.beatgrid, -t.lead) } : t, a); if (!S) throw new Error('This track has no beat grid');
  const beat = pcm.drums ?? pcm.full; const frames = beat.length >> 1; const duration = frames / rate; const g = S.grid;
  let kicked = S.blocks.filter((b) => b.what === 'drop' || b.what === 'groove'); if (kicked.length < 3) kicked = S.blocks;
  if (kicked.length > 24) kicked = Array.from({ length: 24 }, (_, i) => kicked[Math.round((i * (kicked.length - 1)) / 23)]);
  const line = S.loose ? null : kickLine(beat, kicked.map((b) => ({ k: b.k + b.beats / 2, times: Array.from({ length: b.beats }, (_, k) => g.timeOf(S.i0 + b.k + k)).filter((x) => x > 0.2 && x < duration - 0.3) })), rate, S.expect);
  const grid = onKicks(g, S.i0, duration, line, S.loose ? 0 : S.expect); const G = toBeatgrid(grid);
  const loud = loudBlocks(S.blocks, 4).map((b) => [b.at, b.end]); const sung = sungOf(vocals, duration);
  const music = pcm.full ? loudness(pcm.full, loud, rate) : sum(['drums', 'bass', 'other'].map((p) => (pcm[p] ? loudness(pcm[p], loud, rate) : null)));
  // the voice is measured where it is sung the longest
  const phrases = [...sung].sort((x, y) => y[1] - y[0] - (x[1] - x[0])).slice(0, 4); const voice = pcm.vocals && phrases.length ? loudness(pcm.vocals, phrases, rate) : null;
  const trim = music === null ? 0 : Math.max(-12, Math.min(9, TARGET - music));
  return {
    id: t.id, path: t.path, title: t.title, artist: t.artist, genre: t.genre, key: t.key ?? '', duration, grid, stems: !pcm.full, trim: Math.round(trim * 10) / 10,
    ...(voice === null ? {} : { voiceGain: Math.round(Math.max(-6, Math.min(6, TARGET - VOICE_UNDER - (voice + trim))) * 10) / 10 }),
    blocks: S.blocks.map((b) => ({ at: b.k, beats: b.beats, what: b.what })), sung: sung.map(([x, y]) => [G.indexAt(x), G.indexAt(y)]),
    sure: line ? Math.min(1, line.like / 0.4) : 0, music, voice,
  };
}
const moved = (g, dt) => (g ? { ...g, firstBeat: g.firstBeat + dt, ...(g.beats ? { beats: g.beats.map((x) => x + dt) } : {}) } : g);

/** What is drawn: the peak of every 64 samples, 0..255. */
export function peaksOf(pcm, hop = 64) {
  const n = Math.ceil((pcm.length >> 1) / hop); const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) { let m = 0; for (let k = i * hop * 2, z = Math.min(pcm.length, k + hop * 2); k < z; k++) { const x = pcm[k] < 0 ? -pcm[k] : pcm[k]; if (x > m) m = x; } out[i] = Math.min(255, Math.ceil(m / 128.5)); }
  return out;
}
