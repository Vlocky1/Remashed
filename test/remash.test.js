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
  assert.ok(mashupFit(inst, good, [[0, 10]], v).score > 90);
  const list = suggestMashups(inst, [[0, 10]], [{ track: good, vocals: v }, { track: far, vocals: v }, { track: { id: 'd', bpm: 124, key: '8A' }, vocals: null }]);
  assert.deepEqual(list.map((x) => x.track.id), ['b']);
  const lines = promptExtra([inst, good], [[[0, 10]], v]);
  assert.ok(lines.join('\n').includes('1 over 0'));
});
