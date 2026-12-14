// Smoke only: a small Reboxed collection on disk (3 tracks, stems for 2 of them, analyses), so the
// smoke runs the real reading code without touching the user's own collection.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/** 16-bit mono WAV of `sec` seconds: a tone (freq 0 = silence) with soft beats. */
function wav(sec, freq, rate = 22050) {
  const n = Math.round(sec * rate); const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    const t = i / rate; const env = 0.5 + 0.5 * Math.exp(-((t * 2) % 1) * 8);
    b.writeInt16LE(freq ? Math.round(Math.sin(2 * Math.PI * freq * t) * 9000 * env) : 0, 44 + i * 2);
  }
  return b;
}

export async function makeFakeReboxed(dir) {
  const music = join(dir, 'music'); await mkdir(music, { recursive: true });
  const grid = (bpm) => ({ bpm, firstBeat: 0, beat: 1 });
  const tracks = [
    { id: 'trk-a', title: 'Night Drive', artist: 'Smoke One', bpm: 120, key: '8A', vocals: [[2, 9], [16, 23]] },
    { id: 'trk-b', title: 'Golden Hour', artist: 'Smoke Two', bpm: 122, key: '9A', vocals: [[4, 20]] },
    { id: 'trk-c', title: 'No Stems Here', artist: 'Smoke Three', bpm: 128, key: '3B', vocals: null },
  ];
  const lib = { version: 1, dbDir: dir, settings: {}, tracks: [], playlists: [] };
  for (const [i, t] of tracks.entries()) {
    const path = join(music, `${t.artist} - ${t.title}.wav`);
    await writeFile(path, wav(24, 220 + 60 * i));
    lib.tracks.push({ id: t.id, title: t.title, artist: t.artist, bpm: t.bpm, key: t.key, duration: 24, beatgrid: grid(t.bpm), cues: [], features: [], path, analyzed: true });
    await mkdir(join(dir, 'analysis'), { recursive: true });
    await writeFile(join(dir, 'analysis', `${t.id}.json`), JSON.stringify({ beatgrid: grid(t.bpm), phrases: { mood: 'mid', phrases: [{ start: 0, end: 8, startBar: 0, bars: 4, label: 'INTRO' }, { start: 8, end: 16, startBar: 4, bars: 4, label: 'VERSE' }, { start: 16, end: 24, startBar: 8, bars: 4, label: 'OUTRO' }] } }));
    if (!t.vocals) continue;
    const sd = join(dir, 'stems', `${t.artist} - ${t.title}`); await mkdir(sd, { recursive: true });
    for (const [k, s] of ['drums', 'bass', 'other', 'vocals'].entries()) await writeFile(join(sd, `${s}.wav`), wav(24, s === 'vocals' ? 440 + 40 * i : 110 * (k + 1)));
    await writeFile(join(sd, 'reboxed-stems.json'), JSON.stringify({ rate: 22050, frames: 24 * 22050, stems: ['drums', 'bass', 'other', 'vocals'], quality: 'hq', format: 'wav', track: path, vocals: t.vocals }));
  }
  lib.playlists.push({ id: 'pl-1', type: 'folder', name: 'Smoke folder', children: [{ id: 'pl-2', type: 'playlist', name: 'Smoke list', trackIds: tracks.map((t) => t.id) }] });
  await writeFile(join(dir, 'library.json'), JSON.stringify(lib));
  await writeFile(join(dir, 'location.json'), JSON.stringify({ database: null, stemsMode: 'database', stemsDir: null }));
  return dir;
}
