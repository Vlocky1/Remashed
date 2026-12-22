// Dev only: a Reboxed collection of eight synthetic tracks of about two and a half minutes, with their
// stems, so the DJ can be tested on long tracks without anyone's music:
// node scripts/make-test-collection.mjs <folder>
import { writeCollection } from '../src/main/fake-reboxed.js';

const dir = process.argv[2];
if (!dir) { console.error('usage: node scripts/make-test-collection.mjs <folder>'); process.exit(1); }

const CAMELOT_MINOR = { 9: '8A', 4: '9A', 11: '10A', 6: '11A', 1: '12A', 8: '1A', 3: '2A', 10: '3A', 5: '4A', 0: '5A', 7: '6A', 2: '7A' };
// a voice before each drop; the first drop after 80 beats, the second one after 176
const FORM = [['INTRO', 12, 1, 0, 0.5, 0], ['UP', 8, 0, 0, 0.8, 1], ['CHORUS', 16, 1, 1, 1, 0], ['DOWN', 8, 0, 0, 1, 1], ['CHORUS', 16, 1, 1, 1, 0], ['OUTRO', 16, 1, 0, 0.4, 0]];
const TRACKS = [
  { title: 'Night Drive', artist: 'Lune Rouge', bpm: 126, tonic: 9, genre: 'House', e: 0.45 },
  { title: 'Golden Hour', artist: 'Kaia Moreno', bpm: 126, tonic: 4, genre: 'House', e: 0.55, first: 0.025 },
  { title: 'Paper Satellites', artist: 'Orbit Theory', bpm: 128, tonic: 9, genre: 'House', e: 0.6 },
  { title: 'Glasshouse', artist: 'Static Bloom', bpm: 124, tonic: 11, genre: 'House', e: 0.4, first: 0.025 },
  { title: 'Low Orbit', artist: 'Mira Vale', bpm: 128, tonic: 2, genre: 'Techno', e: 0.75 },
  { title: 'Overdrive', artist: 'Halcyon Grid', bpm: 130, tonic: 7, genre: 'Techno', e: 0.85, first: 0.025 },
  { title: 'Coastline', artist: 'Nova Drift', bpm: 125, tonic: 6, genre: 'House', e: 0.5 },
  { title: 'Midnight Lanes', artist: 'Teo Static', bpm: 127, tonic: 4, genre: 'Techno', e: 0.7 },
];
const features = (e) => [...Array(12).fill(0.3), 0.9, e, 0.5, e * 0.3, e, 0.6];
await writeCollection(dir, TRACKS.map((t, i) => ({ ...t, id: `test-${i + 1}`, key: CAMELOT_MINOR[t.tonic], form: FORM, features: features(t.e) })));
console.log(`${TRACKS.length} tracks in ${dir}`);
