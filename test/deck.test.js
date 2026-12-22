import test from 'node:test';
import assert from 'node:assert/strict';
import { SHAPES, handPlan } from '../src/shared/mix.js';

// the audio thread's code, run block by block without any sound card
const RATE = 44100; let Processor = null; let out = [];
Object.assign(globalThis, { sampleRate: RATE, currentTime: 0, registerProcessor: (_n, c) => { Processor = c; }, AudioWorkletProcessor: class { constructor() { const l = out; this.port = { postMessage: (m) => l.push(m), onmessage: null }; } } });
await import('../src/renderer/dj-processor.js');
function machine() { out = []; const said = out; const p = new Processor(); return { p, said, send: (m) => p.port.onmessage({ data: m }) }; }
/** `sec` seconds: {mix, a, b} (left channel; a and b: each deck alone). at: [[frame, message], …]. */
function run(m, sec, at = []) {
  const n = Math.ceil((sec * RATE) / 128) * 128; const buf = [0, 1, 2].map(() => [new Float32Array(n), new Float32Array(n)]); const todo = [...at];
  for (let f = 0; f < n; f += 128) { while (todo.length && todo[0][0] <= f) m.send(todo.shift()[1]); m.p.process([], buf.map((c) => c.map((x) => x.subarray(f, f + 128)))); }
  return { mix: buf[0][0], a: buf[1][0], b: buf[2][0] };
}
/** A track of clicks: one per beat from `first` (s), a short noise each; `level` 0..1. Stereo, 16 bits. */
function clicks(bpm, sec, first = 0, level = 0.5) {
  const n = Math.round(sec * RATE); const d = new Int16Array(2 * n); let r = 99;
  for (let k = 0; ; k++) { const i0 = Math.round((first + (k * 60) / bpm) * RATE); if (i0 >= n) break; for (let i = 0; i < 300 && i0 + i < n; i++) { r = (r * 16807) % 2147483647; const v = ((r / 2147483647) * 2 - 1) * Math.exp(-i / 60) * level * 32767; d[2 * (i0 + i)] = v; d[2 * (i0 + i) + 1] = v; } }
  return { data: d.buffer, frames: n };
}
function tone(hz, sec, level = 0.5) { const n = Math.round(sec * RATE); const d = new Int16Array(2 * n); for (let i = 0; i < n; i++) d[2 * i] = d[2 * i + 1] = Math.sin((2 * Math.PI * hz * i) / RATE) * level * 32767; return { data: d.buffer, frames: n }; }
/** Where the clicks of a signal start (frames). */
function attacks(x, floor = 0.04) { const l = []; for (let i = 0; i < x.length; i++) if (Math.abs(x[i]) > floor && i - (l.at(-1) ?? -9999) > 4000) l.push(i); return l; }
const rms = (x, a, b) => { let s = 0; for (let i = Math.round(a * RATE); i < Math.round(b * RATE); i++) s += x[i] * x[i]; return Math.sqrt(s / Math.max(1, Math.round((b - a) * RATE))); };
const load = (m, deck, layers, o = {}) => m.send({ type: 'load', deck, id: deck + 1, layers, length: Object.values(layers)[0].frames, pos: 0, ...o });
/** The message of a transition: line at beat kA of A (bpm a, first beat fa) and kB of B. */
const mixOf = (shape, { a, b, fa = 0, fb = 0, kA, kB, id = 'm1', ...o }) => ({ type: 'mix', id, a: 0, b: 1, lineA: (fa + (kA * 60) / a) * RATE, lineB: (fb + (kB * 60) / b) * RATE, beatA: (60 / a) * RATE, beatB: (60 / b) * RATE, x0: -shape.pre, x1: Math.max(shape.post, 0.1), free: !!shape.free, soft: false, straight: null, pitch: 0, curves: { a: shape.a, b: shape.b }, ...o });
const FLAT = { a: { gain: [[0, 1]] }, b: { gain: [[0, 1]] }, pre: 8, post: 8 };

test('both tracks stay on the same beat through a transition, at other tempos and off their grids', () => {
  for (const [a, b] of [[128, 128], [128, 126.5], [150, 157], [174, 165]]) {
    const m = machine(); const [fa, fb] = [0.31, 0.137];
    load(m, 0, { full: clicks(a, 30, fa) }, { beat: (60 / a) * RATE, line: fa * RATE }); load(m, 1, { full: clicks(b, 30, fb) }, { beat: (60 / b) * RATE, line: fb * RATE });
    m.send(mixOf(FLAT, { a, b, fa, fb, kA: 24, kB: 16 })); m.send({ type: 'play', deck: 0 });
    const r = run(m, 16); const xa = attacks(r.a); const xb = attacks(r.b); const from = (fa + (16 * 60) / a) * RATE;
    assert.ok(Math.abs(xb[0] - from) < 60, `${a}/${b}: B's first kick ${xb[0]}, expected ${from}`); // on its very beat, 8 beats before the line
    const both = xb.filter((x) => x < (fa + (32 * 60) / a) * RATE - 2000); assert.ok(both.length >= 15, `${both.length} kicks`);
    for (const x of both) assert.ok(Math.min(...xa.map((y) => Math.abs(y - x))) < 0.0015 * RATE, `${a}/${b}: a kick ${Math.min(...xa.map((y) => Math.abs(y - x)))} frames apart at ${x}`);
    assert.deepEqual(m.said.filter((x) => x.type === 'fired' || x.type === 'mixed').map((x) => x.type), ['fired', 'mixed']);
  }
});

test('the drop: A empties on the last bar, B takes over on the line; the peaks are held', () => {
  const m = machine(); const s = SHAPES.drop(16);
  load(m, 0, { full: tone(60, 40, 0.95) }); load(m, 1, { full: tone(1000, 40, 0.95) }); m.send(mixOf(s, { a: 120, b: 120, kA: 32, kB: 16 })); m.send({ type: 'play', deck: 0 });
  const r = run(m, 24); // the line is at 16 s, B comes in at 8 s
  assert.ok(rms(r.b, 0, 7.9) === 0 && rms(r.b, 12, 13.9) > 0.3); assert.ok(rms(r.a, 9, 13.5) > 0.6 && rms(r.a, 15.8, 16) < 0.1 && rms(r.a, 18.5, 20) < 0.02);
  let top = 0; for (const v of r.mix) top = Math.max(top, Math.abs(v)); assert.ok(top < 0.98 && top > 0.9, `${top}`); // the ceiling is 0.97, and the gain comes back by 0.6 % at a time
});

test('a jump by hand: on the beat, and the transition waits at its own place', () => {
  const bpm = 140; const beat = (60 / bpm) * RATE; const m = machine();
  load(m, 0, { full: clicks(bpm, 60, 0.2) }, { beat, line: 0.2 * RATE }); load(m, 1, { full: clicks(bpm, 60, 0) }, { beat, line: 0 });
  m.send(mixOf(FLAT, { a: bpm, b: bpm, fa: 0.2, kA: 80, kB: 8 })); m.send({ type: 'play', deck: 0 });
  const r = run(m, 14, [[Math.round(3.3 * RATE), { type: 'jump', deck: 0, by: 48 * beat }]]); const x = attacks(r.a);
  for (let i = 1; i < x.length; i++) assert.ok(Math.abs(x[i] - x[i - 1] - beat) < 40, `kicks ${i - 1} and ${i}: ${x[i] - x[i - 1]} frames instead of ${Math.round(beat)}`);
  // the line is 80 beats after the first one: 48 of them were skipped, so B comes in 80 - 8 - 48 beats later
  const b0 = attacks(r.b)[0]; assert.ok(Math.abs(b0 - (0.2 * RATE + 24 * beat)) < 60, `B at ${(b0 / RATE).toFixed(3)} s`);
});

test('a transition cancelled never starts; one that plays is never replaced', () => {
  const m = machine(); const s = SHAPES.drop(8);
  load(m, 0, { full: tone(200, 30) }); load(m, 1, { full: tone(400, 30) }); m.send(mixOf(s, { a: 120, b: 120, kA: 16, kB: 8 })); m.send({ type: 'cancel', id: 'other' }); m.send({ type: 'cancel', id: 'm1' }); m.send({ type: 'play', deck: 0 });
  assert.equal(rms(run(m, 9).b, 0, 9), 0); assert.ok(!m.said.some((x) => x.type === 'fired'));
  m.send(mixOf(s, { a: 120, b: 120, kA: 40, kB: 8, id: 'm2' })); run(m, 8); m.send(mixOf(s, { a: 120, b: 120, kA: 44, kB: 8, id: 'm3' })); m.send({ type: 'cancel', id: 'm2' }); run(m, 6);
  assert.deepEqual(m.said.filter((x) => x.id && x.type !== 'loaded').map((x) => `${x.type} ${x.id}`), ['fired m2', 'mixed m2']);
});

test('a mashup: only the voice before the line, in its new key and on the beat, then the untouched music', () => {
  const m = machine(); const s = SHAPES.mashup(16); const bpm = 120;
  load(m, 0, { full: tone(80, 60, 0.4) }); load(m, 1, { full: tone(440, 60, 0.4) });
  m.send({ type: 'layers', deck: 1, layers: { inst: tone(150, 60, 0.4), vox: tone(440, 60, 0.4) } }); m.send({ type: 'layers', deck: 0, layers: { inst: tone(80, 60, 0.4), vox: tone(3000, 60, 0.4) } });
  m.send(mixOf(s, { a: bpm, b: 122, kA: 32, kB: 16, soft: true, straight: -0.05, pitch: 2 })); m.send({ type: 'play', deck: 0 });
  const r = run(m, 22); // the voice comes in at 8 s, B's own music at 16 s
  const power = (x, hz, a, b) => { let c = 0; let q = 0; const n = Math.round((b - a) * RATE); for (let i = 0; i < n; i++) { const v = x[Math.round(a * RATE) + i]; c += v * Math.cos((2 * Math.PI * hz * i) / RATE); q += v * Math.sin((2 * Math.PI * hz * i) / RATE); } return (2 * Math.hypot(c, q)) / n; };
  const near = (x, hz, a, b) => { let top = 0; for (let f = hz * 0.99; f <= hz * 1.01; f += 0.25) top = Math.max(top, power(x, f, a, b)); return top; };
  assert.ok(near(r.b, 440 * 2 ** (2 / 12), 10, 12) > 0.2, 'the voice is two semitones up'); assert.ok(near(r.b, 440, 10, 12) < 0.03 && near(r.b, 150, 10, 12) < 0.01);
  assert.ok(power(r.a, 3000, 10, 12) < 0.005 && power(r.a, 80, 10, 12) > 0.3, 'A keeps its music, not its voice');
  assert.ok(near(r.b, 440, 17, 19) > 0.3 && near(r.b, 150, 17, 19) > 0.3, 'then all of B, in its own key'); assert.ok(near(r.b, 440 * 2 ** (2 / 12), 17, 19) < 0.02);
});

test('stems in place of the whole track: nothing is heard; a track started or stopped does not click', () => {
  const m = machine(); const full = tone(220, 20, 0.5); load(m, 0, { full }); m.send({ type: 'play', deck: 0 });
  const half = (() => { const d = new Int16Array(full.data.slice(0)); for (let i = 0; i < d.length; i++) d[i] = Math.trunc(d[i] / 2); return { data: d.buffer, frames: full.frames }; })();
  const r = run(m, 4, [[2 * RATE, { type: 'layers', deck: 0, layers: { inst: half, vox: { data: half.data.slice(0), frames: half.frames } } }]]);
  let step = 0; for (let i = RATE; i < 3 * RATE; i++) step = Math.max(step, Math.abs(r.mix[i] - r.mix[i - 1])); const usual = 0.5 * 2 * Math.PI * (220 / RATE);
  assert.ok(step < usual * 1.05, `${step} / ${usual}`); assert.ok(Math.abs(rms(r.mix, 1, 1.9) - rms(r.mix, 2.1, 3)) < 0.002);
  let first = 0; for (let i = 1; i < 400; i++) first = Math.max(first, Math.abs(r.mix[i] - r.mix[i - 1])); assert.ok(first <= usual * 1.05);
});

test('tempos too far apart: each track at its own speed', () => {
  const m = machine(); const s = SHAPES.echo(); load(m, 0, { full: clicks(128, 40) }, { beat: (60 / 128) * RATE, line: 0 }); load(m, 1, { full: clicks(174, 40) }, { beat: (60 / 174) * RATE, line: 0 });
  m.send(mixOf(s, { a: 128, b: 174, kA: 16, kB: 32 })); m.send({ type: 'play', deck: 0 }); const r = run(m, 14); const x = attacks(r.b, 0.1);
  assert.ok(Math.abs(x[0] - (16 * 60 * RATE) / 128) < 60); for (let i = 1; i < 12; i++) assert.ok(Math.abs(x[i] - x[i - 1] - (60 / 174) * RATE) < 3);
});

test('the workshop\'s transitions play on the same decks', () => {
  const S = { bpm: 120 }; for (const style of ['fade', 'bass_swap', 'filter', 'cut']) {
    const p = handPlan(S, S, { outAt: 4, inAt: 1, beats: 8, style }); const m = machine(); load(m, 0, { full: tone(300, 20) }); load(m, 1, { full: tone(500, 20) }, { params: { gain: 0 } });
    m.send(mixOf({ ...p }, { a: 120, b: 120, kA: 8, kB: 2 })); m.send({ type: 'play', deck: 0 }); const r = run(m, 10);
    assert.ok(rms(r.b, 0, 3.9) === 0 && rms(r.a, 1, 3.9) > 0.3 && rms(r.a, 8.2, 9) < 0.01 && rms(r.b, 8.2, 9.5) > 0.3, style);
  }
});
