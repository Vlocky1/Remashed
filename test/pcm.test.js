import test from 'node:test';
import assert from 'node:assert/strict';
import { noOffset, powers, holes } from '../src/shared/pcm.js';

const RATE = 44100; const LATE = 1105; let seed = 3; const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 2;
/** Stereo 16-bit: `s` seconds, late by so many frames; quiet(t) → gain. */
const sound = (s, gain, late = 0) => { const n = Math.round(s * RATE); const out = new Int16Array(2 * (n + late)); for (let i = 0; i < n; i++) { const v = noise() * gain(i / RATE) * 32767; out[2 * (i + late)] = v; out[2 * (i + late) + 1] = v; } return out; };
const track = powers(sound(12, (t) => (t < 2 ? 0.01 : 0.6)), RATE);
const stems = (inst, vox, s = 12) => holes(track, [powers(sound(s, inst, LATE), RATE, LATE), powers(sound(s, vox, LATE), RATE, LATE)]);

test('stems: silent where the track plays loud', () => {
  assert.equal(track.length, 48); assert.ok(Math.abs(Math.sqrt(track[20]) - 0.6 / Math.sqrt(3)) < 0.01);
  assert.equal(stems(() => 0.5, () => 0.3), 0);
  assert.equal(stems((t) => (t < 6 ? 0.5 : 0), () => 0.3), 0); // only a voice left: that is music
  assert.equal(stems((t) => (t > 5 && t < 8 ? 0 : 0.5), (t) => (t > 5 && t < 8 ? 0 : 0.3)), 3);
  assert.equal(stems((t) => (t < 2 ? 0 : 0.5), () => 0), 0); // the track is silent there too
  assert.equal(stems(() => 0.5, () => 0.3, 9), 3); // files that stop before the end
});

test('a steady offset: taken out without touching the music, nothing done when there is none', () => {
  const n = RATE * 4; const music = Float32Array.from({ length: n }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 55 * i) / RATE)); const off = noOffset(music.map((v) => v + 0.36), RATE);
  let mean = 0; let same = 0; let e = 0; for (let i = RATE; i < n; i++) { mean += off[i]; same += off[i] * music[i]; e += off[i] ** 2; } const m = n - RATE;
  assert.ok(Math.abs(mean / m) < 0.001); assert.ok(Math.abs(Math.sqrt(e / m) - 0.5 / Math.SQRT2) < 0.004); assert.ok(same / Math.sqrt(e * (m * 0.125)) > 0.994);
  assert.ok(Math.max(...off.subarray(0, 200).map(Math.abs)) < 0.55); // no thump where the file starts
  const kept = music.slice(); assert.deepEqual(noOffset(kept, RATE), music);
});
