import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRequest, describeRequest, djPool, pickNext, pickFirst, rankNext, nextScore, energyOf } from '../src/shared/dj.js';
import { sayTitle, introLine, nextLine } from '../src/shared/dj-lines.js';

const genres = ['Rawstyle', 'Frenchcore', 'Pop', 'Schranz', 'Techno'];
const grid = (bpm) => ({ bpm, firstBeat: 0, beat: 1 });
const feat = (e) => [...Array(13).fill(0.5), e, 0.5, e * 0.3, e, 0.6];
const T = (id, o) => ({ id, title: `Song ${id}`, artist: `Artist ${id}`, duration: 240, beatgrid: grid(o.bpm), features: feat(o.e ?? 0.5), ...o });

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

test('next track: never past 6 % of tempo, never twice, keys that fit first, the energy asked for', () => {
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

test('ranking: everything that may follow, best first; tempos too far apart only when asked', () => {
  const cur = T('a', { bpm: 150, key: '8A', genre: 'Rawstyle' });
  const pool = [cur, T('same', { bpm: 150, key: '8A', genre: 'Rawstyle' }), T('near', { bpm: 152, key: '9A', genre: 'Rawstyle' }), T('other', { bpm: 145, key: '3B', genre: 'Pop' }), T('half', { bpm: 75, key: '8A', genre: 'Rap' }), T('far', { bpm: 128, key: '8A' })];
  const l = rankNext(cur, pool, { rnd: () => 0, not: new Set(['near']) }).map((x) => x.track.id);
  assert.equal(l[0], 'same'); assert.deepEqual(new Set(l), new Set(['same', 'other', 'half']));
  assert.ok(rankNext(cur, pool, { rnd: () => 0, anyTempo: true }).some((x) => x.track.id === 'far'));
  // another version of a song played a moment ago goes to the end of the list, whatever its name says after the song
  const versions = ['Popopop (Someone Remix)', 'Popopop - Extended Mix', 'Pop', '(No) Way'].map((title, i) => T('wxyz'[i], { title, bpm: 150, key: '8A' })); const order = (titles) => rankNext(cur, versions, { rnd: () => 0, titles }).map((x) => x.track.id);
  assert.equal(order([]).join(), 'w,x,y,z'); assert.equal(order(['Popopop']).join(), 'y,z,w,x'); assert.equal(order(['Pop', '']).join(), 'w,x,z,y');
  assert.equal(nextScore(cur, pool[5], {}), null); assert.ok(nextScore(cur, pool[1], {}).score > nextScore(cur, pool[3], {}).score);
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
