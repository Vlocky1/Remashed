// Dev only: a Reboxed collection of synthetic dance tracks (kick on every beat, bass, chords, a sung
// melody in the verses), each with its stems, grid, phrases and where the vocals are, so the DJ can be
// tested on long tracks without anyone's music: node scripts/make-test-collection.mjs <folder>
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const RATE = 22050;
const dir = process.argv[2];
if (!dir) { console.error('usage: node scripts/make-test-collection.mjs <folder>'); process.exit(1); }

const CAMELOT_MINOR = { 9: '8A', 4: '9A', 11: '10A', 6: '11A', 1: '12A', 8: '1A', 3: '2A', 10: '3A', 5: '4A', 0: '5A', 7: '6A', 2: '7A' };
const TRACKS = [
  { title: 'Night Drive', artist: 'Lune Rouge', bpm: 126, tonic: 9, genre: 'House', e: 0.45 },
  { title: 'Golden Hour', artist: 'Kaia Moreno', bpm: 126, tonic: 4, genre: 'House', e: 0.55 },
  { title: 'Paper Satellites', artist: 'Orbit Theory', bpm: 128, tonic: 9, genre: 'House', e: 0.6 },
  { title: 'Glasshouse', artist: 'Static Bloom', bpm: 124, tonic: 11, genre: 'House', e: 0.4 },
  { title: 'Low Orbit', artist: 'Mira Vale', bpm: 128, tonic: 2, genre: 'Techno', e: 0.75 },
  { title: 'Overdrive', artist: 'Halcyon Grid', bpm: 130, tonic: 7, genre: 'Techno', e: 0.85 },
  { title: 'Coastline', artist: 'Nova Drift', bpm: 125, tonic: 6, genre: 'House', e: 0.5 },
  { title: 'Midnight Lanes', artist: 'Teo Static', bpm: 127, tonic: 4, genre: 'Techno', e: 0.7 },
];
// bars: [label, bars, drums, bass, other, vox]
const FORM = [['INTRO', 16, 1, 1, 1, 0], ['VERSE', 16, 1, 1, 1, 1], ['CHORUS', 16, 1, 1, 1, 1], ['BREAK', 8, 0, 0, 1, 1], ['CHORUS', 16, 1, 1, 1, 1], ['OUTRO', 16, 1, 1, 0, 0]];
const MINOR = [0, 2, 3, 5, 7, 8, 10];
const hz = (midi) => 440 * 2 ** ((midi - 69) / 12);

function wav(samples) {
  const n = samples.length; const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(RATE, 24); b.writeUInt32LE(RATE * 2, 28);
  b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32767))), 44 + i * 2);
  return b;
}

function make(t, seed) {
  const beat = 60 / t.bpm; const bars = FORM.reduce((s, f) => s + f[1], 0);
  const dur = bars * 4 * beat + 1; const n = Math.ceil(dur * RATE);
  const st = { drums: new Float32Array(n), bass: new Float32Array(n), other: new Float32Array(n), vocals: new Float32Array(n) };
  const root = 33 + t.tonic; // bass octave
  const prog = [0, 5, 3, 4]; // i - VI - iv - v (scale degrees)
  let bar0 = 0; const phrases = []; const vocals = [];
  let rnd = seed;
  const rand = () => { rnd = (rnd * 16807) % 2147483647; return rnd / 2147483647; };
  const melody = Array.from({ length: 16 }, () => Math.floor(rand() * 5));
  for (const [label, nb, dr, ba, ot, vo] of FORM) {
    const start = bar0 * 4 * beat;
    phrases.push({ start, end: start + nb * 4 * beat, startBar: bar0, bars: nb, label });
    if (vo) vocals.push([start, start + nb * 4 * beat]);
    for (let b = 0; b < nb; b++) {
      const deg = prog[(bar0 + b) % 4];
      for (let k = 0; k < 4; k++) {
        const t0 = ((bar0 + b) * 4 + k) * beat; const i0 = Math.round(t0 * RATE);
        if (dr) { // kick + offbeat hat
          for (let i = 0; i < 0.3 * RATE && i0 + i < n; i++) { const x = i / RATE; st.drums[i0 + i] += Math.sin(2 * Math.PI * (45 * x + 75 * (1 - Math.exp(-x * 30)) / 30)) * Math.exp(-x * 9) * 0.8; }
          const h0 = i0 + Math.round((beat / 2) * RATE);
          for (let i = 0; i < 0.04 * RATE && h0 + i < n; i++) st.drums[h0 + i] += (rand() * 2 - 1) * Math.exp(-i / RATE * 90) * 0.18;
        }
        if (ba) { // offbeat bass
          const f = hz(root + MINOR[deg]); const b0 = i0 + Math.round((beat / 2) * RATE);
          for (let i = 0; i < (beat / 2) * RATE * 0.9 && b0 + i < n; i++) { const x = i / RATE; st.bass[b0 + i] += (Math.sin(2 * Math.PI * f * x) + 0.4 * Math.sin(4 * Math.PI * f * x)) * 0.28 * Math.min(1, x * 200) * Math.exp(-x * 4); }
        }
        if (vo) { // a sung note per beat, with vibrato
          const note = 69 - 12 + t.tonic + MINOR[(melody[((bar0 + b) * 4 + k) % 16] + deg) % 7];
          const f = hz(note);
          for (let i = 0; i < beat * RATE * 0.92 && i0 + i < n; i++) { const x = i / RATE; const v = 1 + 0.006 * Math.sin(2 * Math.PI * 5.5 * x); const ph = 2 * Math.PI * f * v * x; st.vocals[i0 + i] += (Math.sin(ph) + 0.5 * Math.sin(2 * ph) + 0.25 * Math.sin(3 * ph)) * 0.16 * Math.min(1, x * 30) * Math.min(1, (beat * 0.92 - x) * 30); }
        }
      }
      if (ot) { // chord pad over the bar
        const i0 = Math.round((bar0 + b) * 4 * beat * RATE); const len = Math.round(4 * beat * RATE);
        const notes = [0, 2, 4].map((d) => hz(57 + t.tonic + MINOR[(deg + d) % 7] + ((deg + d) >= 7 ? 12 : 0)));
        for (let i = 0; i < len && i0 + i < n; i++) { const x = i / RATE; let s = 0; for (const f of notes) s += Math.sin(2 * Math.PI * f * x); st.other[i0 + i] += s * 0.06 * Math.min(1, x * 8) * Math.min(1, (4 * beat - x) * 8); }
      }
    }
    bar0 += nb;
  }
  const mix = new Float32Array(n);
  for (const s of Object.values(st)) for (let i = 0; i < n; i++) mix[i] += s[i];
  return { st, mix, dur, phrases, vocals };
}

const music = join(dir, 'music'); await mkdir(music, { recursive: true }); await mkdir(join(dir, 'analysis'), { recursive: true });
const lib = { version: 1, dbDir: dir, settings: {}, tracks: [], playlists: [] };
for (const [k, t] of TRACKS.entries()) {
  const id = `test-${k + 1}`;
  const { st, mix, dur, phrases, vocals } = make(t, 1234 + k * 77);
  const path = join(music, `${t.artist} - ${t.title}.wav`);
  await writeFile(path, wav(mix));
  const key = CAMELOT_MINOR[t.tonic];
  const grid = { bpm: t.bpm, firstBeat: 0, beat: 1 };
  const features = [...Array(12).fill(0.3), 0.9, t.e, 0.5, t.e * 0.3, t.e, 0.6];
  lib.tracks.push({ id, title: t.title, artist: t.artist, genre: t.genre, bpm: t.bpm, key, duration: dur, beatgrid: grid, cues: [], features, path, analyzed: true });
  await writeFile(join(dir, 'analysis', `${id}.json`), JSON.stringify({ beatgrid: grid, phrases: { mood: 'mid', phrases } }));
  const sd = join(dir, 'stems', `${t.artist} - ${t.title}`); await mkdir(sd, { recursive: true });
  for (const s of ['drums', 'bass', 'other', 'vocals']) await writeFile(join(sd, `${s}.wav`), wav(st[s]));
  await writeFile(join(sd, 'reboxed-stems.json'), JSON.stringify({ rate: RATE, frames: mix.length, stems: ['drums', 'bass', 'other', 'vocals'], quality: 'hq', format: 'wav', track: path, vocals }));
  console.log(id, t.title, t.bpm, key, `${Math.round(dur)} s`);
}
await writeFile(join(dir, 'library.json'), JSON.stringify(lib));
await writeFile(join(dir, 'location.json'), JSON.stringify({ database: null, stemsMode: 'database', stemsDir: null }));
