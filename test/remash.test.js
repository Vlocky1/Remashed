import test from 'node:test';
import assert from 'node:assert/strict';
import { keyShift, tempoChange, vocalsIn, vocalEntries, mashupFit, suggestMashups, vocalClash, promptExtra } from '../src/shared/remash.js';

test('key shift: smallest move onto the same key, its relative or a neighbour', () => {
  assert.equal(keyShift('8A', '8A').shift, 0);
  assert.equal(keyShift('9A', '8A').shift, 0); // neighbour on the wheel
  assert.equal(keyShift('8B', '8A').shift, 0); // relative
  const s = keyShift('3A', '8A');
  assert.ok(Math.abs(s.shift) <= 2 && ['8A', '7A', '9A'].includes(s.result), JSON.stringify(s));
  assert.equal(keyShift('', '8A'), null);
});

test('tempo change counts half and double time', () => {
  assert.equal(tempoChange(120, 126), 5);
  assert.equal(tempoChange(87, 174), 0);
  assert.equal(tempoChange(0, 120), null);
});

test('vocals: seconds, entries on bars, clash during a blend', () => {
  const v = [[10, 40], [60, 62], [80, 120]];
  assert.equal(vocalsIn(v, 0, 30), 20);
  const t = { beatgrid: { bpm: 120, firstBeat: 0, beat: 1 } };
  const e = vocalEntries(t, v);
  assert.deepEqual(e.map((p) => [p.id, p.at]), [['v1', 10], ['v2', 80]]); // 2 s of words is not a verse
  const a = { bpm: 120 }; const b = { bpm: 120 };
  // both singing for the whole 16 beats (8 s)
  assert.equal(vocalClash({ outAt: 82, inAt: 12, beats: 16, style: 'fade' }, a, b, v, v), 8);
  assert.equal(vocalClash({ outAt: 82, inAt: 12, beats: 16, style: 'mashup' }, a, b, v, v), 0);
  assert.equal(vocalClash({ outAt: 0, inAt: 41, beats: 16, style: 'fade' }, a, b, v, v), 0);
});

test('mashup fit ranks vocals that fit the instrumental', () => {
  const inst = { id: 'a', bpm: 124, key: '8A', duration: 200 };
  const good = { id: 'b', bpm: 124, key: '8A' }; const far = { id: 'c', bpm: 90, key: '2B' };
  const v = [[20, 90]];
  const f = mashupFit(inst, good, [[0, 10]], v);
  assert.ok(f.ok && f.score >= 80 && f.vocal.bars === 36, JSON.stringify(f));
  assert.equal(mashupFit(inst, { id: 'x', bpm: 124, key: '2A' }, null, v).ok, false); // 6 semitones away
  assert.equal(mashupFit(inst, { id: 'x', bpm: 135, key: '8A' }, null, v).ok, false); // tempo +8.9 %
  assert.equal(mashupFit(inst, { id: 'x', bpm: 124, key: '8A' }, null, [[20, 30]]).ok, false); // 5 bars sung
  assert.equal(mashupFit(inst, good, [[0, 200]], v).score, f.score); // the instrumental's own vocals are muted: they do not count
  const list = suggestMashups(inst, [[0, 10]], [{ track: good, vocals: v }, { track: far, vocals: v }, { track: { id: 'd', bpm: 124, key: '8A' }, vocals: null }]);
  assert.deepEqual(list.map((x) => x.track.id), ['b']);
  const lines = promptExtra([inst, good], [[[0, 10]], v]);
  assert.ok(lines.join('\n').includes('1 over 0'));
});

test('no other version of the same title, 2 tracks per artist at most, genre counts', () => {
  const a = { id: 'a', title: 'Sur ma route', artist: 'X', bpm: 125, key: '6A', genre: 'Rap FR' };
  const v = [[10, 80]];
  const c = (id, title, artist, genre = '') => ({ track: { id, title, artist, bpm: 125, key: '6A', genre }, vocals: v });
  const list = suggestMashups(a, null, [c('b', 'Sur ma route (Remix)', 'Y'), c('c', 'One', 'Z'), c('d', 'Two', 'Z'), c('e', 'Three', 'Z'), c('f', 'Four', 'W', 'rap fr')]);
  assert.ok(!list.some((x) => x.track.id === 'b'));
  assert.equal(list.filter((x) => x.track.artist === 'Z').length, 2);
  assert.equal(list[0].track.id, 'f');
});
