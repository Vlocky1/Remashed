import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRequest, describeRequest, djPool, pickNext, pickFirst, planTransition, transitionMoves, exitPoint, rateFor, energyOf } from '../src/shared/dj.js';
import { sayTitle, introLine, nextLine } from '../src/shared/dj-lines.js';

const genres = ['Rawstyle', 'Frenchcore', 'Pop', 'Schranz', 'Techno'];
const grid = (bpm) => ({ bpm, firstBeat: 0, beat: 1 });
const feat = (e) => [...Array(13).fill(0.5), e, 0.5, e * 0.3, e, 0.6];
const T = (id, o) => ({ id, title: `Song ${id}`, artist: `Artist ${id}`, duration: 240, beatgrid: grid(o.bpm), features: feat(o.e ?? 0.5), ...o });
const phrases = (dur, bpm) => { const bar = 240 / bpm; const out = []; let t = 0; let n = 0; while (t + 16 * bar <= dur) { out.push({ start: t, end: t + 16 * bar, bars: 16, label: n === 0 ? 'INTRO' : t + 32 * bar > dur ? 'OUTRO' : 'VERSE' }); t += 16 * bar; n++; } return out; };

test('a request in plain French: genres of the collection, energy, tempo, mashups', () => {
  const r = parseRequest('du rawstyle qui monte, plein de mashups vers 150 bpm', { genres });
  assert.deepEqual(r.genres, ['Rawstyle']);
  assert.equal(r.energy, 'up'); assert.equal(r.mashups, 'more'); assert.deepEqual(r.bpm, [146, 154]);
  assert.deepEqual(parseRequest('un truc hardcore', { genres }).genres, ['Frenchcore']);
  assert.equal(parseRequest('tranquille, sans mashup', { genres }).energy, 'down');
  assert.equal(parseRequest('tranquille, sans mashup', { genres }).mashups, 'none');
  assert.equal(parseRequest('', { genres }).surprise, true);
  assert.match(describeRequest(r), /Rawstyle/);
});

test('the pool keeps what the request names when there is enough of it', () => {
  const tracks = [...Array(10)].map((_, i) => T(`r${i}`, { bpm: 150, key: '8A', genre: i < 7 ? 'Rawstyle' : 'Pop' }));
  tracks.push({ id: 'x', title: 'no key', bpm: 150, duration: 200 });
  assert.equal(djPool(tracks, { genres: ['Rawstyle'] }).length, 7);
  assert.equal(djPool(tracks, { genres: [] }).length, 10); // the track without a key is never played
});

test('next track: never past 8 % of tempo, never twice, keys that fit first, the energy asked for', () => {
  const cur = T('a', { bpm: 128, key: '8A', e: 0.4 });
  const pool = [cur, T('far', { bpm: 150, key: '8A' }), T('clash', { bpm: 128, key: '2B', e: 0.4 }), T('fit', { bpm: 127, key: '9A', e: 0.45 }), T('up', { bpm: 129, key: '8A', e: 0.9 })];
  const up = pickNext(cur, pool, { req: { energy: 'up' }, rnd: () => 0, n: 3 });
  assert.equal(up[0].track.id, 'up');
  assert.ok(!up.some((x) => x.track.id === 'far' || x.track.id === 'a'));
  assert.deepEqual(new Set(up.map((x) => x.track.id)).size, up.length);
  const calm = pickNext(cur, pool, { req: { energy: 'down' }, rnd: () => 0 });
  assert.equal(calm[0].track.id, 'fit');
  assert.ok(pickFirst(pool, { energy: 'up' }, { rnd: () => 0.5 }));
});

test('transition: a mashup when the voice fits, a blend otherwise, a cut when tempos are far apart', () => {
  const a = T('a', { bpm: 128, key: '8A' }); const b = T('b', { bpm: 128, key: '8A' }); const c = T('c', { bpm: 145, key: '8A' });
  const ph = phrases(240, 128);
  const stems = (v) => ({ playable: true, vocals: v });
  const A = { phrases: ph, stems: stems([[20, 30]]) }; const B = { phrases: ph, stems: stems([[60, 120]]) };
  const m = planTransition(a, b, A, B, { from: 0 });
  assert.equal(m.style, 'mashup');
  assert.ok(m.inAt >= 59 && m.inAt <= 61, String(m.inAt));
  assert.ok(m.outAt >= 75 && m.outAt <= 240 - m.blend, String(m.outAt));
  const noMash = planTransition(a, b, A, B, { from: 0, mashups: 'none' });
  assert.ok(['bass_swap', 'filter'].includes(noMash.style));
  assert.equal(planTransition(a, c, A, { phrases: ph }, { from: 0 }).style, 'cut');
  // after two mashups, a breather
  assert.notEqual(planTransition(a, b, A, B, { from: 0, lastStyles: ['mashup', 'fade'] }).style, 'mashup');
});

test('moves stay inside the blend; the exit leaves room for it', () => {
  for (const style of ['mashup', 'bass_swap', 'filter', 'cut', 'fade']) {
    const plan = { style, beats: 32, blend: 15 };
    for (const m of transitionMoves(plan)) assert.ok(m.at >= 0 && m.at + m.dur <= 15 + 1e-9 && ['a', 'b'].includes(m.deck), `${style} ${JSON.stringify(m)}`);
  }
  const a = T('a', { bpm: 128, key: '8A' });
  const x = exitPoint(a, phrases(240, 128), 0, 15);
  assert.ok(x >= 75 && x <= 225, String(x));
  assert.equal(Math.round(rateFor(87, 174) * 1000), 1000);
  assert.ok(Math.abs(rateFor(124, 128) - 128 / 124) < 1e-9);
  assert.equal(energyOf({ features: [] }), null);
});

test('what the DJ says', () => {
  assert.equal(sayTitle('Golden Hour (Extended Mix)'), 'Golden Hour');
  assert.equal(sayTitle('Night [Radio Edit] Drive'), 'Night Drive');
  const a = T('a', { bpm: 128, key: '8A', title: 'Night Drive' }); const b = T('b', { bpm: 128, key: '8A', title: 'Golden Hour (Original Mix)', artist: 'Kaia & Teo' });
  assert.match(introLine({ track: a, vibe: 'Rawstyle', count: 300, hour: 21, rnd: () => 0 }), /^Bonsoir ! C'est ton DJ Remashed\. 300 morceaux.*Rawstyle.*Night Drive/);
  const line = nextLine({ a, b, plan: { style: 'mashup', shift: -1 }, rnd: () => 0 });
  assert.match(line, /Golden Hour/); assert.match(line, /descends sa voix d'un demi-ton/); assert.doesNotMatch(line, /Original Mix/);
});
