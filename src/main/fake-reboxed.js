// Tests only: small Reboxed collections made of synthetic dance tracks (kicks, bass, chords, a sung line,
// in blocks like real ones), each with its stems, grid, phrases and stored waveform. The self-test makes a
// mashup of them without touching the user's collection; scripts/make-test-collection.mjs makes more.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { MP3_DELAY, mp3Stream } from '../shared/mp3.js';

const RATE = 22050;
const STEMS = ['drums', 'bass', 'other', 'vocals'];
const MINOR = [0, 2, 3, 5, 7, 8, 10];
const hz = (midi) => 440 * 2 ** ((midi - 69) / 12);

/** 16-bit mono WAV of samples (-1..1). */
export function wav(samples, rate = RATE) {
  const n = samples.length; const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32767))), 44 + i * 2);
  return b;
}

/** The waveform Reboxed stores: lows, mids and highs, 150 values a second, in base64. */
export function bands(x, rate = RATE, pps = 150) {
  const n = Math.floor((x.length / rate) * pps); const out = [0, 1, 2].map(() => new Float32Array(n));
  const kl = 1 - Math.exp((-2 * Math.PI * 160) / rate); const kh = 1 - Math.exp((-2 * Math.PI * 2500) / rate);
  let l1 = 0; let l2 = 0; let h1 = 0; let h2 = 0;
  for (let i = 0; i < n; i++) {
    for (let k = Math.round((i / pps) * rate); k < Math.round(((i + 1) / pps) * rate); k++) {
      const v = x[k] ?? 0; l1 += kl * (v - l1); l2 += kl * (l1 - l2); h1 += kh * (v - h1); h2 += kh * (h1 - h2);
      out[0][i] = Math.max(out[0][i], Math.abs(l2)); out[1][i] = Math.max(out[1][i], Math.abs(h2 - l2)); out[2][i] = Math.max(out[2][i], Math.abs(v - h2));
    }
  }
  const b64 = (e) => { const top = e.reduce((a, v) => Math.max(a, v), 1e-6); return Buffer.from(Uint8Array.from(e, (v) => Math.round((255 * v) / top))).toString('base64'); };
  return { pps, low: b64(out[0]), mid: b64(out[1]), high: b64(out[2]) };
}

/**
 * A track: t {bpm, tonic (0 = C), form: [[phrase name, bars, drums, bass, chords, voice (0..1 each)], …],
 * vocals ([[start, end] s] instead of the form's), first (s: where its grid says the first beat is; the
 * sound always starts at 0)}. Returns {st (stems), mix, dur, phrases, vocals, grid}.
 */
export function song(t, seed = 1234) {
  const beat = 60 / t.bpm; const bars = t.form.reduce((s, f) => s + f[1], 0); const dur = bars * 4 * beat + 1; const n = Math.ceil(dur * RATE);
  const st = Object.fromEntries(STEMS.map((s) => [s, new Float32Array(n)])); const root = 33 + t.tonic; const prog = [0, 5, 3, 4]; // i - VI - iv - v
  let rnd = seed; const rand = () => { rnd = (rnd * 16807) % 2147483647; return rnd / 2147483647; };
  const melody = Array.from({ length: 16 }, () => Math.floor(rand() * 5)); const phrases = []; const sung = []; let bar0 = 0;
  const put = (s, at, sec, f) => { const i0 = Math.round(at * RATE); for (let i = 0; i < sec * RATE && i0 + i < n; i++) st[s][i0 + i] += f(i / RATE); };
  for (const [label, nb, dr, ba, ot, vo] of t.form) {
    const start = bar0 * 4 * beat; const end = start + nb * 4 * beat;
    phrases.push({ start, end, startBar: bar0, bars: nb, label }); if (vo) sung.push([start, end]);
    for (let b = bar0; b < bar0 + nb; b++) {
      const deg = prog[b % 4]; const f = hz(root + MINOR[deg]);
      for (let k = 0; k < 4; k++) {
        const at = (b * 4 + k) * beat;
        if (dr) { // a kick and its click, a hat between two
          put('drums', at, 0.3, (x) => dr * (Math.sin(2 * Math.PI * (45 * x + (75 * (1 - Math.exp(-x * 30))) / 30)) * Math.exp(-x * 9) * 0.7 + (rand() * 2 - 1) * Math.exp(-x * 700) * 0.4));
          put('drums', at + beat / 2, 0.04, (x) => dr * (rand() * 2 - 1) * Math.exp(-x * 90) * 0.15);
        }
        if (ba) put('bass', at + beat / 2, beat * 0.45, (x) => ba * (Math.sin(2 * Math.PI * f * x) + 0.4 * Math.sin(4 * Math.PI * f * x)) * 0.28 * Math.min(1, x * 200) * Math.exp(-x * 4));
        if (t.vocals ? t.vocals.some(([a, z]) => at >= a - 0.01 && at < z - 0.01) : vo) { // a sung note per beat, with vibrato
          const note = hz(57 + t.tonic + MINOR[(melody[(b * 4 + k) % 16] + deg) % 7]); const len = beat * 0.92;
          put('vocals', at, len, (x) => { const ph = 2 * Math.PI * note * (1 + 0.006 * Math.sin(2 * Math.PI * 5.5 * x)) * x; return (Math.sin(ph) + 0.5 * Math.sin(2 * ph) + 0.25 * Math.sin(3 * ph)) * 0.16 * Math.min(1, x * 30) * Math.min(1, (len - x) * 30); });
        }
      }
      if (ot) { // a chord over the bar
        const chord = [0, 2, 4].map((d) => hz(57 + t.tonic + MINOR[(deg + d) % 7] + (deg + d >= 7 ? 12 : 0)));
        put('other', b * 4 * beat, 4 * beat, (x) => ot * (Math.sin(2 * Math.PI * chord[0] * x) + Math.sin(2 * Math.PI * chord[1] * x) + Math.sin(2 * Math.PI * chord[2] * x)) * 0.06 * Math.min(1, x * 8) * Math.min(1, (4 * beat - x) * 8));
      }
    }
    bar0 += nb;
  }
  const mix = new Float32Array(n); for (const s of STEMS) for (let i = 0; i < n; i++) mix[i] += st[s][i];
  return { st, mix, dur, phrases, vocals: t.vocals ?? sung, grid: { bpm: t.bpm, firstBeat: t.first ?? 0, beat: 1 } };
}

/** A stem as Reboxed keeps it: MP3, 44.1 kHz stereo, with the silence the encoder puts in front. */
async function stemMp3(x) {
  const n = x.length * 2; const pcm = new Int16Array(n * 2); const at = (i) => Math.max(-32768, Math.min(32767, Math.round((x[i] ?? 0) * 32767)));
  for (let i = 0; i < x.length; i++) { const a = at(i); const b = (a + at(i + 1)) >> 1; pcm.fill(a, i * 4, i * 4 + 2); pcm.fill(b, i * 4 + 2, i * 4 + 4); }
  const e = await mp3Stream(44100, 192); e.add(pcm, 0, n); return Buffer.from(e.end());
}

/** Writes a collection where Reboxed keeps its own. tracks: what song() needs, with {id, title, artist, genre, key, stems, wave, mp3 (its stems)}. */
export async function writeCollection(dir, tracks, playlists = []) {
  const music = join(dir, 'music'); await mkdir(music, { recursive: true }); await mkdir(join(dir, 'analysis'), { recursive: true });
  const lib = { version: 1, dbDir: dir, settings: {}, tracks: [], playlists };
  for (const [i, t] of tracks.entries()) {
    const s = song(t, 1234 + i * 77); const path = join(music, `${t.artist} - ${t.title}.wav`); await writeFile(path, wav(s.mix));
    lib.tracks.push({ id: t.id, title: t.title, artist: t.artist, ...(t.genre ? { genre: t.genre } : {}), bpm: t.bpm, key: t.key, duration: s.dur, beatgrid: s.grid, cues: [], features: t.features ?? [], path, analyzed: true });
    await writeFile(join(dir, 'analysis', `${t.id}.json`), JSON.stringify({ beatgrid: s.grid, phrases: { mood: 'mid', phrases: s.phrases }, ...(t.wave === false ? {} : { waveform: bands(s.mix) }), vocals: s.vocals }));
    if (t.stems === false) continue;
    const sd = join(dir, 'stems', `${t.artist} - ${t.title}`); await mkdir(sd, { recursive: true });
    for (const k of STEMS) await writeFile(join(sd, `${k}.${t.mp3 ? 'mp3' : 'wav'}`), t.mp3 ? await stemMp3(s.st[k]) : wav(s.st[k]));
    const env = { pps: 150, data: STEMS.map((k) => { const n = Math.floor(s.dur * 150); const e = new Uint8Array(n); for (let i = 0; i < n; i++) { let m = 0; for (let q = Math.round((i * RATE) / 150); q < Math.round(((i + 1) * RATE) / 150); q++) m = Math.max(m, Math.abs(s.st[k][q] ?? 0)); e[i] = Math.min(255, Math.round(m * 255)); } return Buffer.from(e).toString('base64'); }) };
    await writeFile(join(sd, 'reboxed-stems.json'), JSON.stringify({ v: 2, rate: t.mp3 ? 44100 : RATE, frames: s.mix.length * (t.mp3 ? 2 : 1), stems: STEMS, quality: 'hq', format: t.mp3 ? 'mp3' : 'wav', ...(t.mp3 ? { mp3Delay: MP3_DELAY } : {}), track: path, vocals: s.vocals, env }));
  }
  await writeFile(join(dir, 'library.json'), JSON.stringify(lib));
  await writeFile(join(dir, 'location.json'), JSON.stringify({ database: null, stemsMode: 'database', stemsDir: null }));
  return dir;
}

/**
 * The three tracks of the self-test: one that plays, one that sings (its stems in MP3, at another tempo and
 * in another key), one without stems. Blocks of 32 beats, two drops each.
 */
export function makeFakeReboxed(dir) {
  const plays = [['INTRO', 8, 1, 0, 0.5, 0], ['DOWN', 8, 0, 0, 1, 0], ['UP', 8, 0, 0, 1, 0], ['CHORUS', 16, 1, 1, 1, 0], ['DOWN', 8, 0, 0, 1, 1], ['CHORUS', 16, 1, 1, 1, 0], ['OUTRO', 8, 1, 0, 0.4, 0]];
  const sings = [['INTRO', 8, 1, 0, 0.5, 1], ['DOWN', 8, 0, 0, 1, 1], ['CHORUS', 16, 1, 1, 1, 0], ['VERSE', 8, 1, 0.6, 1, 1], ['DOWN', 8, 0, 0, 1, 1], ['CHORUS', 16, 1, 1, 1, 0]];
  const tracks = [
    { id: 'trk-a', title: 'Night Drive', artist: 'Smoke One', genre: 'Techno', bpm: 150, key: '8A', tonic: 9, form: plays, first: 0.025 },
    { id: 'trk-b', title: 'Golden Hour', artist: 'Smoke Two', genre: 'Techno', bpm: 154, key: '3A', tonic: 10, form: sings, mp3: true },
    { id: 'trk-c', title: 'No Stems Here', artist: 'Smoke Three', bpm: 155, key: '8A', tonic: 9, form: plays.slice(0, 4), stems: false, wave: false },
  ];
  return writeCollection(dir, tracks, [{ id: 'pl-1', type: 'folder', name: 'Smoke folder', children: [{ id: 'pl-2', type: 'playlist', name: 'Smoke list', trackIds: tracks.map((t) => t.id) }] }]);
}
