import test from 'node:test';
import assert from 'node:assert/strict';
import { song, bands } from '../src/main/fake-reboxed.js';
import { study, listen, heard, real } from '../src/shared/study.js';
import { kickAt, IMPORTED, OWN } from '../src/shared/beats.js';
import { planMix, handPlan, jumpIn, startOf, linesOf } from '../src/shared/mix.js';

// synthetic tracks in blocks like real ones: the drops are 80 and 176 beats after the start
const FORM = [['INTRO', 12, 1, 0, 0.5, 0], ['UP', 8, 0, 0, 0.8, 0], ['CHORUS', 16, 1, 1, 1, 0], ['DOWN', 8, 0, 0, 1, 1], ['CHORUS', 16, 1, 1, 1, 0], ['OUTRO', 16, 1, 0, 0.4, 0]];
const make = (id, o = {}) => {
  const s = song({ bpm: 128, tonic: 9, form: FORM, ...o }, 7 + id.length);
  const t = { id, title: id, artist: id, genre: o.genre ?? 'House', bpm: s.grid.bpm, key: o.key ?? '8A', duration: s.dur, beatgrid: o.grid ?? s.grid };
  const a = { waveform: o.wave === false ? null : bands(s.mix), vocals: s.vocals, phrases: s.phrases };
  return { t, s, a, S: study(t, a) };
};
/** The sound as the DJ gets it: stereo, 16 bits, 44.1 kHz. */
const pcm = (x) => { const out = new Int16Array(x.length * 4); for (let i = 0; i < x.length; i++) { const v = x[i] * 32767; const w = ((x[i] + (x[i + 1] ?? x[i])) / 2) * 32767; out[4 * i] = out[4 * i + 1] = v; out[4 * i + 2] = out[4 * i + 3] = w; } return out; };
const beatOf = (S, t) => S.grid.indexAt(t);
const A = make('a'); const B = make('b', { bpm: 126, tonic: 4, key: '9A' });

test('the blocks of a track: 32 beats, counted again from each drop, build-up and break', () => {
  assert.deepEqual(A.S.blocks.map((b) => [b.k, b.what]), [[0, 'groove'], [16, 'groove'], [48, 'build'], [80, 'drop'], [112, 'drop'], [144, 'build'], [176, 'drop'], [208, 'drop'], [240, 'groove'], [272, 'groove']]);
  assert.ok(Math.abs(A.S.blocks[3].at - (80 * 60) / 128) < 1e-6);
  // the first beat of the bar wrongly placed in the grid: the music says where the bars are
  const off = make('off', { grid: { bpm: 128, firstBeat: 0, beat: 3 } });
  assert.equal(off.S.shift, 2); assert.ok(off.S.blocks.some((b) => b.what === 'drop' && Math.abs(b.at - (80 * 60) / 128) < 1e-6));
});

test('no waveform: blocks of 32 beats from the start of each phrase', () => {
  const { S } = make('plain', { wave: false });
  assert.ok(S.blocks.length >= 8 && !S.loose && S.wave === null); assert.ok(S.blocks.every((b) => b.beats <= 32));
  for (const p of make('plain2', { wave: false }).s.phrases) assert.ok(S.blocks.some((b) => Math.abs(b.at - p.start) < 0.02), `phrase at ${p.start}`);
  assert.equal(study({ duration: 200 }, null), null); // no tempo at all
  assert.equal(study({ duration: 200, bpm: 128 }, null).loose, true); // a tempo, but no grid
});

test('a transition leaves on a block line and lands on a drop, after enough of the track', () => {
  const p = planMix(A.t, B.t, A.S, B.S, { from: 0 });
  const lines = (S) => linesOf(S).map((l) => l.at);
  assert.ok(lines(p.A).includes(p.line.a) && lines(p.B).includes(p.line.b));
  assert.equal(p.into, 'drop'); assert.equal(Math.round(beatOf(B.S, p.line.b)), 80);
  assert.ok(p.line.a >= 60 && p.line.a <= 190, String(p.line.a));
  assert.ok(Math.abs(p.outAt - (p.line.a - (p.pre * 60) / 128)) < 0.002); assert.ok(Math.abs(p.rate - 128 / 126) < 1e-9);
  for (const c of [...Object.values(p.a), ...Object.values(p.b)]) for (let i = 1; i < c.length; i++) assert.ok(c[i][0] > c[i - 1][0], JSON.stringify(c)); // curves go forward
  // later in the track, the next line; late, still a transition
  assert.ok(planMix(A.t, B.t, A.S, B.S, { from: 0, now: 70 }).outAt >= 78);
  for (const now of [100, 125, 140]) { const q = planMix(A.t, B.t, A.S, B.S, { from: 0, now, margin: 2 }); assert.ok(q && q.outAt >= now + 1.4, `${now}: ${q?.outAt}`); }
});

test('as soon as possible (Passer): the next block', () => {
  const p = planMix(A.t, B.t, A.S, B.S, { from: 0, now: 40, soon: true, margin: 1.5 });
  assert.ok(p.line.a > 41 && p.line.a - 40 < 32 * (60 / 128) + 4, `${p.line.a}`); assert.equal(p.into, 'drop');
});

test('tempos: half time counted the same way, too far apart: an echo, each at its own speed', () => {
  const slow = make('slow', { bpm: 75, genre: 'Rap' }); const fast = make('fast', { bpm: 150, genre: 'Rap' });
  const p = planMix(fast.t, slow.t, fast.S, slow.S, {}); assert.notEqual(p.kind, 'echo'); assert.equal(p.rate, 1); assert.equal(p.B.bpm, 150);
  const far = planMix(A.t, fast.t, A.S, fast.S, {}); assert.equal(far.kind, 'echo'); assert.equal(far.free, true); assert.equal(far.rate, 1);
});

test('a mashup: the voice of one over the music of the other, then its drop', () => {
  const sung = make('sung', { form: FORM.map((f, i) => (i === 1 ? [...f.slice(0, 5), 1] : f)) });
  const p = planMix(A.t, sung.t, A.S, sung.S, { from: 0, mash: { score: 85, shift: -1, more: false } });
  assert.equal(p.kind, 'mashup'); assert.equal(p.shift, -1); assert.equal(p.style, 'mashup');
  assert.equal(Math.round(beatOf(sung.S, p.line.b)), 80); assert.deepEqual([p.b.inst[0][1], p.b.vox.at(-1)[1]], [0, 1]);
  assert.notEqual(planMix(A.t, sung.t, A.S, sung.S, { from: 0, mash: { score: 70, shift: 0 }, last: ['mashup'] }).kind, 'mashup'); // not twice in a row
});

test('"sung from end to end" is not a voice', () => {
  const v = (vocals) => study(A.t, { ...A.a, vocals }).vocals; const z = A.t.duration;
  assert.equal(v([[0, z - 0.2]]), null); assert.deepEqual(v([[4, z - 0.2]]), [[4, z - 0.2]]); assert.deepEqual(v([[0, 30], [40, z]]), [[0, 30], [40, z]]); assert.equal(study(A.t, { vocals: [[0, z]] }).vocals, null);
});

test('a part skipped by hand: whole beats, the same count, never past the transition', () => {
  const limit = 90; const beat = 60 / 128; const now = 21.3;
  const m = jumpIn(A.S, now, limit, 'mix'); assert.equal(m.beats, Math.round(m.beats)); assert.ok(m.at <= limit - 2 * beat && m.at > limit - 20 * beat, `${m.at}`); assert.ok(Math.abs(m.at - now - m.beats * beat) < 1e-9);
  const b = jumpIn(A.S, now, limit, 'block'); assert.ok(b.beats >= 24 && b.beats <= 48, `${b.beats}`);
  const count = (t) => { const k = beatOf(A.S, t); const x = A.S.blocks.findLast((y) => y.k <= k + 1e-6); return (k - x.k) % 16; };
  for (const j of [m, b, jumpIn(A.S, now, limit, 60)]) assert.ok(Math.abs(count(j.at) - count(now)) < 1e-6);
  assert.ok(Math.abs(jumpIn(A.S, now, limit, 60).at - 60) <= 8 * beat); assert.ok(jumpIn(A.S, 60, limit, 10).beats < 0); // back too
  assert.equal(jumpIn(A.S, limit - 1, limit, 'mix'), null);
  assert.ok(startOf(A.S) < 1);
});

test('listening: kicks off their grid, a track edited by hand, the same loudness for all', () => {
  const late = make('late', { first: 0.025 }); const h = heard(late.S, listen(late.S, pcm(late.s.mix)));
  assert.ok(Math.abs(h.kicks.offset + 0.025) < 0.003, `${h.kicks.offset}`); assert.ok(h.kicks.sure > 0.8); assert.equal(h.loose, false); assert.equal(h.bpm, 128);
  assert.ok(Math.abs(real(h, h.blocks[3].at) - (80 * 60) / 128) < 0.003); // the kick itself
  // the second half moved by 40 ms: each half keeps its own
  const cut = Math.round(60 * 22050); const gap = Math.round(0.04 * 22050); const x = A.s.mix.slice(); x.set(A.s.mix.subarray(cut, x.length - gap), cut + gap);
  const e = heard(A.S, listen(A.S, pcm(x))); assert.ok(Math.abs(kickAt(e.kicks, 45)) < 0.004, `${kickAt(e.kicks, 45)}`); assert.ok(Math.abs(kickAt(e.kicks, 95) - 0.04) < 0.004, `${kickAt(e.kicks, 95)}`);
  // nothing clear in the sound: where such a grid usually has its kicks, not on the grid itself
  const none = new Int16Array(A.s.mix.length * 4); const g = (t) => heard({ ...A.S, expect: study(t, { waveform: null }).expect }, listen({ ...A.S, expect: study(t, { waveform: null }).expect }, none));
  const from = (o) => kickAt(g({ ...A.t, ...o }).kicks, 45); assert.equal(from({ source: 'rekordbox', path: 'x.MP3' }), IMPORTED); assert.equal(from({ source: 'rekordbox', path: 'x.wav' }), OWN); assert.equal(from({ path: 'x.mp3' }), OWN);
  const quiet = heard(A.S, listen(A.S, pcm(A.s.mix.map((v) => v / 2)))); const loud = heard(A.S, listen(A.S, pcm(A.s.mix)));
  assert.ok(Math.abs(quiet.lufs - loud.lufs + 6.02) < 0.1); assert.ok(quiet.trim > loud.trim);
});

test('a transition set by hand in the workshop, on the DJ\'s decks', () => {
  const p = handPlan(A.S, { ...B.S, bpm: 63 }, { outAt: 80, inAt: 10, beats: 32, style: 'mashup' }, 2);
  assert.deepEqual([p.line, p.pre, p.post, p.shift, p.B.bpm, p.kind], [{ a: 80, b: 10 }, 0, 32, 2, 126, 'mashup']); assert.ok(p.b.vox && p.b.inst);
  assert.equal(handPlan(A.S, B.S, { outAt: 80, inAt: 0, beats: 16, style: 'nothing' }).kind, 'hand');
});
