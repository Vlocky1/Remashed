import test from 'node:test';
import assert from 'node:assert/strict';
import { song, bands } from '../src/main/fake-reboxed.js';
import { DjSession } from '../src/renderer/dj-session.js';

// The session on a player without sound: decks that only count time, and say what the real ones say.
const FORM = [['INTRO', 12, 1, 0, 0.5, 0], ['UP', 8, 0, 0, 0.8, 0], ['CHORUS', 16, 1, 1, 1, 0], ['DOWN', 8, 0, 0, 1, 0], ['CHORUS', 16, 1, 1, 1, 0], ['OUTRO', 16, 1, 0, 0.4, 0]];
const S0 = song({ bpm: 128, tonic: 9, form: FORM }); const WAVE = bands(S0.mix);
const KEYS = ['8A', '9A', '8A', '7A', '8B', '8A', '9A', '8A'];
let seed = 5; Math.random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;

class FakePlayer extends EventTarget {
  constructor() { super(); this.decks = [0, 1].map(() => ({ id: null, sec: 0, rate: 1, playing: false, layers: [] })); this.broken = new Set(); this.slow = 0; this.node = {}; this.seq = 0; this.x = null; this.waiting = null; this.loads = []; this.want = [0, 0]; }
  async load(deck, t, { S }) { const my = ++this.want[deck]; this.loads.push(t.id); for (let k = 0; k <= this.slow; k++) await new Promise(setImmediate); if (this.broken.has(t.id)) throw new Error('unreadable'); if (my !== this.want[deck]) throw new Error('replaced'); Object.assign(this.decks[deck], { id: t.id, sec: 0, rate: 1, playing: false, layers: ['full'], length: t.duration * 44100 }); return S; }
  async addStems(deck) { this.decks[deck].layers = ['inst', 'vox']; }
  play(deck, sec = null) { const d = this.decks[deck]; d.playing = true; if (sec != null) d.sec = Math.max(0, sec); }
  stopDeck(deck) { this.want[deck]++; Object.assign(this.decks[deck], { id: null, playing: false, layers: [] }); }
  stopAll() { this.waiting = null; for (const d of [0, 1]) this.stopDeck(d); }
  set() {} async pause() { this.paused = true; } async resume() { this.paused = false; }
  jump(deck, s) { this.decks[deck].sec += s; }
  mix(a, plan) { const id = `m${++this.seq}`; if (!this.waiting?.on) this.waiting = { id, a, plan }; return id; }
  cancel(id) { if (this.waiting?.id === id && !this.waiting.on) this.waiting = null; }
  now(deck) { return this.decks[deck].sec; }
  say(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }
  tick(dt) {
    if (this.paused) return;
    for (const [i, d] of this.decks.entries()) if (d.playing) { d.sec += dt; if (d.sec >= S0.dur && !(this.waiting?.a === i)) { d.playing = false; this.say('ended', i); } }
    const w = this.waiting; const beat = 60 / 128; this.x = w ? (this.decks[w.a].sec - w.plan.line.a) / beat : null;
    if (w && !w.on && this.x >= -w.plan.pre) { w.on = true; this.play(1 - w.a, w.plan.line.b + this.x * beat); this.say('fired', { id: w.id }); }
    if (w?.on && this.x >= Math.max(0.1, w.plan.post)) { this.waiting = null; this.decks[w.a].playing = false; this.say('mixed', { id: w.id }); }
    this.say('pos', this.decks);
  }
}
function setup(n = 8, o = {}) {
  const tracks = Array.from({ length: n }, (_, i) => ({ id: `t${i}`, title: `Track ${i}`, artist: `Artist ${i}`, genre: 'House', bpm: 128, key: KEYS[i % 8], duration: S0.dur, beatgrid: S0.grid, features: [...Array(12).fill(0.4), 0.8, 0.2 + i * 0.1, 0.5, 0.2, 0.2 + i * 0.1, 0.6], online: true }));
  const byId = new Map(tracks.map((t) => [t.id, t])); const player = new FakePlayer(); const said = [];
  const app = { tracks, byId, stemIds: {}, details: new Map(), need: async () => {}, full: (id) => byId.get(id), phrases: () => S0.phrases, api: { lib: { wave: async (ids) => Object.fromEntries(ids.map((id) => [id, { waveform: WAVE, vocals: [] }])) }, dj: { related: async () => [] } } };
  const s = new DjSession(app, player, { say: (text, within) => said.push({ text, within, x: player.x, at: s.cur && player.now(s.cur.deck) }), stop() {} }); Object.assign(s, o); return { s, player, said, tracks };
}
const settle = async (f, ms = 3000) => { const t0 = Date.now(); while (!f() && Date.now() - t0 < ms) await new Promise((r) => setTimeout(r, 1)); return !!f(); };
/** Time goes by until `f`: {s (seconds played)}. */
async function until(player, f, max = 400, dt = 0.05) { let t = 0; while (!f() && t < max) { player.tick(dt); t += dt; if (Math.round(t / dt) % 20 === 0) await new Promise(setImmediate); } return { s: t, ok: !!f() }; }
const onLine = (S, t) => S.blocks.some((b) => Math.abs(b.at - t) < 1e-6 || Math.abs(b.end - t) < 1e-6);

test('six tracks in a row: every exit on a block, after a minute at least, nobody twice, one line each', async () => {
  const { s, player, said } = setup(); assert.equal(await s.start(''), true); assert.equal(s.state, 'playing');
  for (let k = 0; k < 5; k++) {
    assert.ok(await settle(() => s.next?.id), `track ${k}: the next one is ready`); const { plan, track } = s.next; const from = s.cur.from;
    assert.ok(onLine(plan.A, plan.line.a) && onLine(plan.B, plan.line.b)); assert.ok(plan.line.a - from >= 60 && plan.line.a - from <= 190); assert.equal(s.queue[0].track.id, track.id); assert.equal(new Set(s.queue.map((q) => q.track.id)).size, s.queue.length);
    assert.ok(!s.queue.some((q) => q.track.id === s.cur.track.id)); const r = await until(player, () => s.cur.track.id === track.id); assert.ok(r.ok, 'mixed'); assert.equal(s.played.at(-1), track.id);
  }
  assert.equal(new Set(s.played).size, 6); assert.equal(Object.keys(s.plans).length, 5); assert.equal(said.length, 6);
  // over a part without a kick, or as the next one comes in; never on its drop
  for (const l of said.slice(1)) { const b = s.cur.S.blocks.find((x) => x.at <= l.at && l.at < x.end); assert.ok(l.x < -8 && (b.what === 'build' || b.what === 'break' || l.x >= -32), `${l.x} ${b.what}`); assert.ok(l.within > 1); }
  s.stop(); assert.equal(s.state, 'idle'); assert.ok(player.decks.every((d) => !d.playing));
});

test('files that cannot be read: another track, at the start and later', async () => {
  const { s, player, tracks } = setup(6); for (const t of tracks.slice(0, 3)) player.broken.add(t.id);
  assert.equal(await s.start(''), true); assert.ok(!player.broken.has(s.cur.track.id)); assert.ok(await settle(() => s.next?.id)); assert.ok(!player.broken.has(s.next.track.id));
  const all = setup(3); for (const t of all.tracks) all.player.broken.add(t.id); assert.equal(await all.s.start(''), false); assert.equal(all.s.state, 'idle'); assert.match(all.s.problem, /disque/);
});

test('a jump by hand: the transition does not move, and comes sooner', async () => {
  const { s, player } = setup(); await s.start(''); await settle(() => s.next?.id); await until(player, () => player.now(s.cur.deck) > 5);
  const { id, plan } = s.next; const at = player.now(s.cur.deck); const l = s.landing('mix'); const j = s.jump('mix'); assert.deepEqual(j, l); assert.ok(Math.abs(player.now(s.cur.deck) - at - j.beats * (60 / 128)) < 1e-6);
  assert.equal(s.next.id, id); assert.equal(s.next.plan, plan); const r = await until(player, () => s.next?.fired); assert.ok(r.s < 18 * (60 / 128) + 0.2, `${r.s} s`); assert.equal(s.jump('block'), null); // not while it mixes
  await until(player, () => !s.next?.fired); await s.pause(); assert.equal(s.jump('block'), null); await s.resume(); assert.equal(s.state, 'playing');
});

test('Passer: the next block, even before the next track is ready', async () => {
  const { s, player } = setup(); await s.start(''); await settle(() => s.next?.id); await until(player, () => player.now(s.cur.deck) > 30); const first = s.next.track.id;
  await s.skip(); assert.equal(s.next.track.id, first); assert.ok(s.next.plan.outAt - player.now(s.cur.deck) < 17); let r = await until(player, () => s.cur.track.id === first, 60); assert.ok(r.ok && r.s < 40, `${r.s} s`);
  player.slow = 3; await until(player, () => player.now(s.cur.deck) > s.cur.from + 12, 60); s.dropNext(); const wait = s.prepareNext(); await s.skip(); assert.equal(s.hurry, true); await wait; assert.ok(s.next?.id); assert.ok(s.next.plan.outAt - player.now(s.cur.deck) < 17, `${s.next.plan.outAt - player.now(s.cur.deck)}`);
});

test('the track ends before anything is ready: the next one starts as soon as it is', async () => {
  const { s, player } = setup(); await s.start(''); await settle(() => s.next?.id); s.dropNext(); const last = s.cur.track.id; player.decks[s.cur.deck].sec = S0.dur - 0.5;
  await until(player, () => s.cur.ended, 5); assert.equal(s.cur.ended, true); await s.prepareNext(); assert.notEqual(s.cur.track.id, last); assert.ok(player.decks[s.cur.deck].playing); assert.ok(onLine(s.cur.S, s.cur.from)); assert.equal(s.plans[`${last}>${s.cur.track.id}`].beats, 4);
  assert.ok(await settle(() => s.next?.id));
});

test('a new request while playing: what comes next changes, never a transition that already plays', async () => {
  const { s, player } = setup(); await s.start(''); await settle(() => s.next?.id); const cur = s.cur.track.id; await s.changeVibe('ça monte'); assert.equal(s.cur.track.id, cur); assert.ok(await settle(() => s.next?.id)); assert.equal(s.req.energy, 'up');
  s.jump('mix'); await until(player, () => s.next?.fired); const n = s.next.track.id; await s.changeVibe('tranquille'); assert.equal(s.next.track.id, n); assert.equal(s.next.fired, true); await until(player, () => s.cur.track.id === n); assert.ok(await settle(() => s.next?.id));
  player.slow = 5; const p = s.changeVibe('surprends-moi'); s.stop(); await p; await new Promise((r) => setTimeout(r, 30)); assert.equal(s.state, 'idle'); assert.equal(s.next, null); assert.ok(player.decks.every((d) => !d.playing)); // stopped while it was choosing
});

test('two tracks only: they take turns', async () => {
  const { s, player } = setup(2); await s.start(''); const ids = [s.cur.track.id];
  for (let k = 0; k < 3; k++) { assert.ok(await settle(() => s.next?.id), `turn ${k}`); s.jump('mix'); await until(player, () => s.cur.track.id !== ids.at(-1)); ids.push(s.cur.track.id); }
  assert.equal(ids[0], ids[2]); assert.equal(ids[1], ids[3]); assert.notEqual(ids[0], ids[1]);
  const none = setup(0); assert.equal(await none.s.start(''), false); assert.equal(none.s.state, 'idle');
});

test('stems with holes: the track plays whole, the user is told once, and they are never tried again', async () => {
  const { s, player, tracks } = setup(8); const SUNG = song({ bpm: 128, tonic: 9, form: FORM.map((f, i) => (i === 1 ? [...f.slice(0, 5), 1] : f)) });
  for (const t of tracks) { s.app.stemIds[t.id] = true; s.app.details.set(t.id, { stems: { playable: true, vocals: SUNG.vocals } }); }
  const holed = new Set(['t1', 't2', 't3', 't4']); const asked = []; const told = []; const kinds = []; s.addEventListener('notice', (e) => told.push(e.detail));
  player.addStems = async (deck, t) => { if (player.decks[deck].layers.includes('vox')) return; asked.push(t.id); if (holed.has(t.id)) throw Object.assign(new Error(`les stems de ${t.id}`), { gone: 3 }); player.decks[deck].layers = ['inst', 'vox']; };
  assert.equal(await s.start('plein de mashups'), true);
  for (let k = 0; k < 7; k++) {
    assert.ok(await settle(() => s.next?.id), `track ${k}`); const { plan, track } = s.next; kinds.push(plan.kind); const both = [s.cur.track.id, track.id];
    if (plan.kind === 'mashup') { assert.ok(!both.some((id) => holed.has(id)), both.join()); assert.ok(player.decks.every((d) => d.layers.includes('vox'))); }
    if (plan.mute) assert.ok(player.decks[s.cur.deck].layers.includes('vox'));
    assert.ok((await until(player, () => s.cur.track.id === track.id)).ok);
  }
  assert.ok(kinds.includes('mashup') && asked.some((id) => holed.has(id)), `${kinds} ${asked}`);
  const bad = asked.filter((id) => holed.has(id)); assert.equal(new Set(bad).size, bad.length); assert.equal(told.length, 1); assert.ok(told[0].startsWith('Les stems') && bad.includes(told[0].slice(-2)), told[0]);
  assert.equal(s.stemsOf(bad[0]).playable, false); s.stop();
});
