import test from 'node:test';
import assert from 'node:assert/strict';
import { evenOut } from '../src/renderer/dj-voice.js';

test('the voice evened out: quiet syllables come up, no peak over the ceiling, silence stays silent', () => {
  const rate = 22050; const x = Float32Array.from({ length: rate * 2 }, (_, i) => { const t = i / rate; const loud = t < 0.5 ? 0.05 : t < 1 ? 0.4 : t < 1.5 ? 0 : 0.2; return loud * Math.sin(2 * Math.PI * 180 * t) + (Math.abs(t - 0.75) < 0.001 ? 0.55 : 0); });
  const y = evenOut(x, rate); const rms = (a, s, e) => Math.sqrt(a.subarray(s * rate, e * rate).reduce((q, v) => q + v * v, 0) / ((e - s) * rate)); const peak = (a) => a.reduce((q, v) => Math.max(q, Math.abs(v)), 0);
  assert.equal(y.length, x.length); assert.ok(peak(x) > 0.9 && peak(y) <= 0.5001, `${peak(y)}`); assert.equal(rms(y, 1.1, 1.4), 0);
  assert.ok(rms(x, 0.55, 0.7) / rms(x, 0.1, 0.4) > 7.9 && rms(y, 0.55, 0.7) / rms(y, 0.1, 0.4) < 3.5, 'closer to each other'); // 18 dB apart, then under 11
  assert.ok(evenOut(new Float32Array(0), rate).length === 0);
});
