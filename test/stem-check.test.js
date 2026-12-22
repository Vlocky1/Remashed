// Stems made by a version of Reboxed that left holes in them, or an offset, are told apart from good ones.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { STEMS_VERSION, stemsFault } from '../src/shared/stem-check.js';

const n = 150 * 20; const env = (f) => Uint8Array.from({ length: n }, (_, i) => f(i / 150));
const wave = { pps: 150, low: env(() => 200), mid: env(() => 90), high: env(() => 60) };
const plays = (t) => 60 + 40 * Math.abs(Math.sin(t * 7));

test('holes: four silent stems while the track plays', () => {
  const holed = [0, 1, 2, 3].map(() => env((t) => (t > 8 && t < 9.2 ? 0 : plays(t))));
  assert.equal(stemsFault({ quality: 'fast', env: { pps: 150, data: holed } }, wave), 'holes');
  assert.equal(stemsFault({ quality: 'fast', v: STEMS_VERSION, env: { pps: 150, data: holed } }, wave), null, 'made by a version that is right');
  assert.equal(stemsFault({ quality: 'fast', env: { pps: 150, data: [0, 1, 2, 3].map(() => env(plays)) } }, wave), null);
});

test('offset: stems that never go down to silence, in base64 like on the disk', () => {
  const b64 = (e) => Buffer.from(e).toString('base64');
  assert.equal(stemsFault({ quality: 'hq', env: { pps: 150, data: [0, 1, 2, 3].map(() => b64(env((t) => 9 + plays(t)))) } }, wave), 'offset');
  assert.equal(stemsFault({ quality: 'hq', env: { pps: 150, data: [0, 1, 2, 3].map(() => b64(env((t) => (t % 1 < 0.1 ? 0 : plays(t))))) } }, wave), null);
  assert.equal(stemsFault(null, wave), null);
});
