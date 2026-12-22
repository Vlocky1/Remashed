// What is heard: stems brought to another tempo or key, clips that meet, rolls, reverse and vinyl stop.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hitsOf, resample, stretch } from '../src/shared/stretch.js';
import { Lane } from '../src/shared/lane.js';
import { apply, newProject } from '../src/shared/project.js';

const rate = 44100;
const sound = (sec, f) => { const n = Math.round(sec * rate); const o = new Int16Array(n * 2); for (let i = 0; i < n; i++) { const [l, r] = f(i / rate, i); o[i * 2] = l * 32767; o[i * 2 + 1] = r * 32767; } return o; };
let seed = 5; const noise = Float32Array.from({ length: rate }, () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1);
const kick = (t) => (t < 0 || t > 0.3 ? 0 : 0.8 * Math.sin(2 * Math.PI * (50 * t + 6 * (1 - Math.exp(-t * 60)))) * Math.exp(-t * 6)); const hat = (t) => (t < 0 || t > 0.05 ? 0 : 0.25 * noise[Math.floor(t * rate)] * Math.exp(-t * 90));
const FIRST = 0.2; const drums = (sec, beat = () => 0.4) => { const times = [FIRST]; while (times.at(-1) < sec) times.push(times.at(-1) + beat(times.length)); let k = 0; return { times, pcm: sound(sec, (t) => { while (times[k + 1] <= t) k++; const x = t - times[k]; const v = t < FIRST ? 0 : kick(x) + hat(x - (times[k + 1] - times[k]) / 2); return [v, v * 0.8]; }) }; };

/** Where a piece of `a` (from sample i) is in `b`, near sample j: {off (samples), like (1 = the same)}. */
function find(a, i, b, j, reach = 800, len = 700) {
  let best = { like: -1 };
  for (let q = -reach; q <= reach; q++) { let xy = 0; let xx = 1; let yy = 1; for (let k = 0; k < len; k += 2) { const u = a[(i + k) * 2]; const v = b[(j + q + k) * 2] ?? 0; xy += u * v; xx += u * u; yy += v * v; } const like = xy / Math.sqrt(xx * yy); if (like > best.like) best = { like, off: q }; }
  return best;
}

test('the same tempo and the same key: the samples of the source', () => {
  const { pcm } = drums(8); const r = stretch(pcm, { rate, grid: { bpm: 150, firstBeat: FIRST, beat: 1 }, bpm: 150, part: 'drums', hits: 'own' });
  assert.equal(r.cuts, 0); assert.equal(r.pcm, pcm, 'not even a copy'); assert.ok(Math.abs(-r.start * r.spb - FIRST * rate) < 1e-6);
});

test('drums at another tempo: each hit on its beat, and none altered', () => {
  const { pcm } = drums(12); const grid = { bpm: 150, firstBeat: FIRST, beat: 1 };
  assert.ok(hitsOf(pcm).every((h) => { const x = (h / rate - FIRST) / 0.2; const ms = (x - Math.round(x)) * 200; return ms <= 0 && ms > -4; }), 'hits are found at their start');
  for (const bpm of [158, 142.5]) {
    const r = stretch(pcm, { rate, grid, bpm, part: 'drums', hits: 'own' });
    for (let k = 2; k < 54; k += 3) { const f = find(pcm, Math.round((FIRST + k * 0.2) * rate), r.pcm, Math.round((k / 2 - r.start) * r.spb), 300); assert.ok(Math.abs(f.off) <= 9 && f.like > 0.995, `${bpm} BPM, hit ${k}: ${f.off} samples, ${f.like}`); }
  }
});

test('a tempo that moves is brought to a steady one', () => {
  const live = drums(14, (i) => 0.4 + 0.012 * Math.sin(i / 3)); const r = stretch(live.pcm, { rate, grid: { bpm: 150, firstBeat: FIRST, beat: 1, beats: live.times }, bpm: 150, part: 'drums', hits: 'own' });
  for (let k = 1; k < 30; k += 2) { const f = find(live.pcm, Math.round(live.times[k] * rate), r.pcm, Math.round((k - r.start) * r.spb), 300); assert.ok(Math.abs(f.off) <= 40 && f.like > 0.99, `beat ${k}: ${f.off} ${f.like}`); }
});

test('key: the notes move, the tempo does not', () => {
  const note = (pcm, from, f) => { let a = 0; let b = 0; const n = rate / 2; for (let i = 0; i < n; i++) { const x = pcm[(from + i) * 2]; a += x * Math.sin(2 * Math.PI * f * i / rate); b += x * Math.cos(2 * Math.PI * f * i / rate); } return Math.hypot(a, b) / n; };
  const pcm = sound(8, (t) => { const v = 0.4 * Math.sin(2 * Math.PI * 440 * t); return [v, v]; }); const grid = { bpm: 120, firstBeat: 0, beat: 1 };
  const r = stretch(pcm, { rate, grid, bpm: 126, pitch: 2, part: 'vocals' }); const up = 440 * 2 ** (2 / 12); assert.ok(Math.abs(r.pcm.length / 2 / r.spb - 16) < 0.01);
  assert.ok(note(r.pcm, 60000, up) > 20 * note(r.pcm, 60000, 440)); let peak = 0; let low = 32767; for (let n = 60000; n < 200000; n += 100) { let m = 0; for (let k = 0; k < 100; k++) m = Math.max(m, Math.abs(r.pcm[(n + k) * 2])); peak = Math.max(peak, m); low = Math.min(low, m); }
  assert.ok(low > 0.9 * 0.4 * 32767 && peak < 1.08 * 0.4 * 32767, `the level holds through the cuts: ${low} ${peak}`);
  assert.ok(Math.abs(resample(pcm, 2).length / pcm.length - 0.5) < 1e-3);
});

// ---------------------------------------------------------------- a lane

const base = () => apply(newProject({ id: 'p' }), { do: 'addTrack', track: { id: 'a', title: 'a', bpm: 150, key: '8A', duration: 20, grid: { bpm: 150, firstBeat: FIRST, beat: 1 } } }).project;
const { pcm: beat } = drums(20); const made = stretch(beat, { rate, grid: { bpm: 150, firstBeat: FIRST, beat: 1 }, bpm: 150, part: 'drums' }); const SPB = 17640;
const lane = (...ops) => new Lane(ops.reduce((p, op) => apply(p, op).project, base()), 'A:drums', () => made);
const clip = (at, len, from, more = {}) => ({ do: 'addClip', track: 'A', part: 'drums', at, len, from, ...more });
const src = (b) => Math.round((b - made.start) * SPB); const same = (l, n, s, len = 2000) => { const [L, R] = l.read(n, n + len); for (let i = 0; i < len; i++) if (Math.abs(L[i] * 32768 - made.pcm[(s + i) * 2]) > 0.51 || Math.abs(R[i] * 32768 - made.pcm[(s + i) * 2 + 1]) > 0.51) return i; return -1; };

test('clips: silence around them, whole hits at their start, nothing to hear in a split', () => {
  const l = lane(clip(4, 8, 8), { do: 'splitClips', ids: ['c1'], at: 6.3 });
  assert.equal(l.read(0, 3 * SPB), null); assert.equal(same(l, 4 * SPB - 100, src(8) - 100), -1, 'the hit on the line is whole'); assert.equal(same(l, 5 * SPB, src(9), 4 * SPB), -1, 'a split is not heard');
  const [L] = l.read(12 * SPB - 600, 12 * SPB + 600); assert.ok(L.slice(480).every((x) => x === 0), 'the hit after the end is not heard');
});

test('any piece of the timeline gives the same samples', () => {
  const l = lane(clip(0, 16, 0), clip(6, 4, 20, { fadeIn: 1, fadeOut: 1, gain: -3 }), { do: 'addAction', lane: 'A:drums', type: 'stutter', at: 2, len: 2, value: 0.25 }, { do: 'addAction', lane: 'A', type: 'reverse', at: 8, len: 2 }, { do: 'addAction', lane: 'master', type: 'brake', at: 12, len: 2 }, { do: 'addAction', lane: 'master', type: 'stutter', at: 3, len: 2, value: 0.5 });
  const all = l.read(-500, 17 * SPB); for (const size of [128, 4410, 30011]) for (let n = -500; n < 17 * SPB; n += size) { const end = Math.min(17 * SPB, n + size); const x = l.read(n, end); for (let i = 0; i < end - n; i += 13) assert.ok(Math.abs((x ? x[0][i] : 0) - all[0][n + 500 + i]) < 1e-6, `sample ${n + i} in pieces of ${size}`); }
});

test('roll, reverse, vinyl stop', () => {
  const roll = lane(clip(0, 16, 0), { do: 'addAction', lane: 'A:drums', type: 'stutter', at: 4, len: 2, value: 0.5 });
  for (const k of [4, 4.5, 5, 5.5]) assert.equal(same(roll, k * SPB, src(4), 5000), -1, `the hit of beat 4 is played at ${k}`); assert.equal(same(roll, 6 * SPB, src(6)), -1, 'then the track goes on');
  const back = lane(clip(0, 16, 0), { do: 'addAction', lane: 'A', type: 'reverse', at: 4, len: 2 }); const [b] = back.read(5 * SPB, 5 * SPB + 500); const [f] = lane(clip(0, 16, 0)).read(5 * SPB - 352 - 500, 5 * SPB - 352); for (let i = 0; i < 500; i++) assert.ok(Math.abs(b[i] - f[499 - i]) < 1e-6);
  const stop = lane(clip(0, 16, 0), { do: 'addAction', lane: 'master', type: 'brake', at: 4, len: 4 }); const [e] = stop.read(Math.round(7.97 * SPB), Math.round(7.98 * SPB)); assert.ok(e.every((x) => Math.abs(x) < 0.02), 'it has stopped'); assert.equal(same(stop, 8 * SPB, src(8)), -1, 'and starts again on its beat');
});
