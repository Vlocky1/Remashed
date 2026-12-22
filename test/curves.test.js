// Levels, tone and space along the timeline, and the limiter.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Curve, curvesOf } from '../src/shared/curves.js';
import { CEILING, LATE, Limiter } from '../src/shared/limiter.js';
import { apply, newProject } from '../src/shared/project.js';

const p = (...ops) => [{ do: 'addTrack', track: { id: 'a', title: 'a', bpm: 150, duration: 200, grid: { bpm: 150, firstBeat: 0, beat: 1 } } }, ...ops].reduce((q, o) => apply(q, o).project, newProject({ id: 'x' }));

test('a curve can be written piece by piece: the same line whatever the pieces', () => {
  const c = new Curve(1).to(4, 5, 0).to(8, 8, 1).to(10, 12, 0.5); assert.deepEqual([3, 4.5, 6, 8, 11, 20].map((b) => c.at(b)), [1, 0.5, 0, 1, 0.75, 0.5]);
  // played back like a parameter would
  const play = (cuts) => { const ev = cuts.slice(0, -1).flatMap((b, i) => c.steps(b, cuts[i + 1])); return (b) => { let v = 1; let from = [0, 1]; for (const [t, x, jump] of ev) { if (t > b) { if (!jump) v = from[1] + (x - from[1]) * (b - from[0]) / (t - from[0] || 1); return v; } from = [t, x]; v = x; } return v; }; };
  for (const cuts of [[0, 20], [0, 4.2, 4.9, 8, 9, 11, 20], [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 20]]) { const f = play(cuts); for (let b = 0.05; b < 20; b += 0.1) assert.ok(Math.abs(f(b) - c.at(b)) < 1e-9, `beat ${b} in ${cuts}`); }
});

test('actions change things a few milliseconds before their line, and give them back the same way', () => {
  const c = curvesOf(p({ do: 'addAction', lane: 'A', type: 'mute', at: 16, len: 8 }, { do: 'addAction', lane: 'A', type: 'lowcut', at: 0, len: 32, value: 200 }, { do: 'addAction', lane: 'A', type: 'filter', at: 40, len: 16, value: 'up' }, { do: 'addAction', lane: 'A:drums', type: 'mute', at: 0 }), 'A');
  assert.equal(c.levels.length, 1); const [m] = c.levels; assert.equal(m.at(15.9), 1); assert.equal(m.at(16), 0); assert.equal(m.at(23.9), 0); assert.equal(m.at(24), 1);
  assert.deepEqual(c.inserts.map((i) => i.type), ['highpass', 'highpass']); assert.equal(c.inserts[0].wet.at(0), 1); assert.equal(c.inserts[0].wet.at(32), 0); assert.equal(c.inserts[0].freq.at(10), 200);
  const f = c.inserts[1]; assert.equal(f.wet.at(39), 0); assert.ok(f.freq.at(41) < 40 && f.freq.at(48) > 150 && f.freq.at(48) < 250 && f.freq.at(55.9) > 1200); assert.equal(f.wet.at(56), 0);
  assert.equal(c.reverb, null); assert.equal(c.gate, null); assert.deepEqual(curvesOf(p(), 'A'), { inserts: [], levels: [], echoes: [], reverb: null, gate: null });
});

test('a silence cuts what rings too, and a fade goes to nothing', () => {
  const c = curvesOf(p({ do: 'addAction', type: 'echo', at: 30, len: 1, value: 0.5 }, { do: 'addAction', type: 'silence', at: 31, len: 1 }, { do: 'addAction', type: 'echo', at: 62, len: 1, value: 0.5 }, { do: 'addAction', type: 'fade', at: 64, len: 16 }), 'master');
  assert.equal(c.echoes.length, 1); const [e] = c.echoes; assert.equal(e.send.at(30.5), 1); assert.equal(e.back.at(30.9), 1); assert.equal(e.back.at(31.5), 0); assert.equal(e.back.at(33), 0, 'still cut after the silence'); assert.equal(e.back.at(62), 1);
  assert.equal(c.gate.at(31.5), 0); assert.equal(c.gate.at(32), 1); const f = c.levels[0]; assert.equal(f.at(64 - 0.1), 1); assert.ok(Math.abs(f.at(72) - Math.SQRT1_2) < 0.02); assert.ok(f.at(79.98) < 0.01);
});

test('nothing goes over the ceiling, and what is under it is left alone', () => {
  const n = 44100; const l = new Float32Array(n); const r = new Float32Array(n); for (let i = 0; i < n; i++) { const a = i > 14000 && i < 17000 ? 0.5 + 1.4 * Math.sin((Math.PI * (i - 14000)) / 3000) ** 2 : 0.5; l[i] = a * Math.sin(i * 0.05); if (i > 30000 && i < 30004) l[i] = 3; r[i] = -l[i] * 0.8; }
  const ol = new Float32Array(n); const or = new Float32Array(n); const lim = new Limiter(); for (let i = 0; i < n; i += 128) lim.process(l.subarray(i, i + 128), r.subarray(i, i + 128), ol.subarray(i, i + 128), or.subarray(i, i + 128));
  assert.ok(ol.every((x) => Math.abs(x) <= CEILING + 1e-6)); for (let i = 500; i < 14000; i += 11) assert.ok(Math.abs(ol[i + LATE] - l[i]) < 1e-6, `sample ${i}`);
  let jump = 0; for (let i = 1; i < 29000; i++) jump = Math.max(jump, Math.abs(ol[i] - ol[i - 1])); assert.ok(jump < 0.05, `no click: ${jump}`); assert.ok(Math.max(...ol.slice(15100, 15900)) > 0.8);
});
