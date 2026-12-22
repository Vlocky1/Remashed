// The clock of an imported track. MP3 encoders put a short silence in front of the music and note its
// length in the file's first frame. The sound decoded here is without it; the other DJ software (and
// its players) keeps it, so its beat grids and cues come later than the music here: 25 ms at 44.1 kHz,
// 23 ms at 48 kHz. Files that note nothing (and WAV, AIFF, FLAC, M4A) are on the same clock.
import { shiftGrid, toBeatgrid } from './beatgrid.js';

const RATES = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };
const DECODER = 529;  // samples a decoder adds to the encoder's own silence
const FRAME = 1152;

const text = (b, at, n) => String.fromCharCode(...b.subarray(at, at + n));

/** Size of the ID3v2 tag that starts at `b` (0 when there is none): the sound comes after it. */
export function id3Size(b) {
  if (b.length < 10 || text(b, 0, 3) !== 'ID3') return 0;
  return 10 + ((b[6] & 127) << 21) + ((b[7] & 127) << 14) + ((b[8] & 127) << 7) + (b[9] & 127) + (b[5] & 16 ? 10 : 0);
}

/** First MPEG layer III frame header of `b`: its position, or -1. */
function firstFrame(b) {
  for (let i = 0; i + 4 <= b.length; i++) {
    if (b[i] !== 0xff || (b[i + 1] & 0xe6) !== 0xe2) continue; // sync, layer III
    const bitrate = b[i + 2] >> 4;
    if (((b[i + 1] >> 3) & 3) !== 1 && bitrate !== 0 && bitrate !== 15 && ((b[i + 2] >> 2) & 3) !== 3) return i;
  }
  return -1;
}

/**
 * Seconds by which the other DJ software's times are later than the music here.
 * @param {Uint8Array} b start of the sound of an MP3 file (after its ID3 tag), 1 KB is enough
 */
export function mp3Lead(b) {
  const i = firstFrame(b);
  if (i < 0) return 0;
  const version = (b[i + 1] >> 3) & 3;
  const rate = RATES[version][(b[i + 2] >> 2) & 3];
  const mono = b[i + 3] >> 6 === 3;
  const at = i + 4 + (version === 3 ? (mono ? 17 : 32) : mono ? 9 : 17);
  const tag = text(b, at, 4);
  if ((tag !== 'Xing' && tag !== 'Info') || at + 8 > b.length) return 0;
  const flags = b[at + 7];
  const enc = at + 8 + (flags & 1 ? 4 : 0) + (flags & 2 ? 4 : 0) + (flags & 4 ? 100 : 0) + (flags & 8 ? 4 : 0);
  if (enc + 24 > b.length) return 0;
  const name = text(b, enc, 4);
  // the encoders whose note the decoder follows (the others: nothing is taken out, same clock)
  if (name !== 'LAME' && name !== 'Lavf' && name !== 'Lavc') return 0;
  const silence = ((b[enc + 21] << 4) | (b[enc + 22] >> 4)) + DECODER;
  // Measured on the kicks of 214 imported tracks: files written by LAME itself at 44.1 kHz are one
  // frame later still (the frame that holds the note is counted as sound there).
  return (silence + (name === 'LAME' && rate === 44100 ? FRAME : 0)) / rate;
}

const r3 = (x) => Math.round(x * 1000) / 1000;
/** Written to the millisecond: what an import gives (a cue set here falls between two). */
const toMs = (x) => Math.abs(x * 1000 - Math.round(x * 1000)) < 1e-6;

/** A cue moved by dt seconds (never before the start of the file). */
export const shiftCue = (c, dt) => ({ ...c, start: Math.max(0, r3(c.start + dt)), ...(c.end !== undefined ? { end: Math.max(0, r3(c.end + dt)) } : {}) });

/** Grid and cues as the other software gives them, put on the clock of the sound here. */
export function fromTheirClock({ beatgrid, cues }, lead) {
  if (!lead) return { beatgrid, cues };
  return { beatgrid: beatgrid ? shiftGrid(beatgrid, -lead) : beatgrid, cues: cues?.map((c) => shiftCue(c, -lead)) };
}

/** The other way round, for what goes to the other software or to its players. */
export function toTheirClock(track, lead) {
  if (!lead) return track;
  return { ...track, ...(track.beatgrid ? { beatgrid: shiftGrid(track.beatgrid, lead) } : {}), ...(track.cues ? { cues: track.cues.map((c) => shiftCue(c, lead)) } : {}) };
}

/** Imported before 1.58.2 (or while its file was away): its grid and cues still have the other clock. */
export const onTheirClock = (t) => t.source === 'rekordbox' && t.rbLead === undefined && !!(t.beatgrid || t.cues?.length);

/** Seconds to add to a track's times on their way out. lead: read from its file now (null: file away). */
export const exportLead = (t, lead) => (onTheirClock(t) ? 0 : lead ?? t.rbLead ?? 0);

/**
 * Was this grid made here, or moved here by ear? The track's analysis tells: it keeps the grid it was
 * given (confidence 1) or the one it made. ×2 and ÷2 do not count, the beats stay where they were.
 */
export function gridMadeHere(grid, stored) {
  if (!stored) return false;
  if (stored.bpmConfidence < 1) return true;
  const now = toBeatgrid(grid); const then = toBeatgrid(stored.beatgrid);
  if (!now || !then) return false;
  const times = [1, 2, 0.5].find((k) => Math.abs(now.bpm / then.bpm / k - 1) < 0.0005);
  if (!times) return true;
  const [coarse, fine] = times > 1 ? [then, now] : [now, then];
  const end = (coarse.beats ?? fine.beats)?.at(-1) ?? 180;
  const gaps = Array.from({ length: 9 }, (_, i) => { const t = coarse.snap((end * (i + 1)) / 10); return t - fine.snap(t); }).sort((a, b) => a - b);
  return Math.abs(gaps[4]) > 0.002;
}

/**
 * Such a track put right: a patch for the library. The cues that move are the imported ones and those
 * set here on a line of the grid; the ones placed by ear stay where they are.
 * @param {number} lead mp3Lead of its file
 * @param {{ownGrid?: boolean}} [o] gridMadeHere: the grid is already right
 */
export function clockPatch(t, lead, { ownGrid = false } = {}) {
  const patch = { rbLead: lead };
  if (!lead) return patch;
  const bg = toBeatgrid(t.beatgrid);
  if (bg && !ownGrid) patch.beatgrid = shiftGrid(t.beatgrid, -lead);
  const onLine = (x) => !ownGrid && bg && Math.abs(bg.snap(x, 0.25) - x) < 0.001;
  const moves = (x) => toMs(x) || onLine(x);
  if (t.cues?.length) patch.cues = t.cues.map((c) => (moves(c.start) ? shiftCue(c, -lead) : c));
  if (typeof t.bar1 === 'number' && onLine(t.bar1)) patch.bar1 = r3(t.bar1 - lead);
  return patch;
}
