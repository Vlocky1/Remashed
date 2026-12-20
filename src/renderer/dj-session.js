// A DJ session: what plays now, what comes next and how, in a loop. You ask, it plays; "Passer" mixes
// into the next track right away; a new request changes what comes after.
import { parseRequest, describeRequest, djPool, pickNext, pickFirst, planTransition, transitionMoves, entryPoint, plain, rateFor } from '../shared/dj.js';
import { introLine, nextLine, vibeLine, emptyLine, offlineLine } from '../shared/dj-lines.js';
import { toBeatgrid } from '../shared/beatgrid.js';

const QUEUE = 5;
const r3 = (x) => Math.round(x * 1000) / 1000;

export class DjSession extends EventTarget {
  /** @param app the Remashed page (tracks, details), player DjPlayer, voice DjVoice */
  constructor(app, player, voice) {
    super();
    this.app = app; this.player = player; this.voice = voice;
    this.state = 'idle'; // idle | starting | playing | paused
    this.req = null; this.pool = []; this.cur = null; this.next = null; this.queue = [];
    this.played = []; this.styles = []; this.related = new Set(); this.talk = 'often'; this.deezer = true;
    this.mixes = 0; this.gen = 0; this.plans = {}; this.mashPref = null;
    this.minPlay = 75; this.maxPlay = 200; this.margin = 12; this.minDur = 60; // seconds (the smoke plays short tracks)
    player.addEventListener('fired', (e) => this.onFired(e.detail));
    player.addEventListener('ended', (e) => this.onEnded(e.detail));
    player.addEventListener('pos', () => this.emit('pos'));
  }

  emit(what) { this.dispatchEvent(new CustomEvent('change', { detail: what })); }
  log(...a) { if (this.app.debug) console.log('[dj]', ...a); }

  genres() {
    const n = new Map();
    for (const t of this.app.tracks) if (t.genre && t.bpm && t.key) n.set(t.genre, (n.get(t.genre) ?? 0) + 1);
    return [...n.entries()].sort((a, b) => b[1] - a[1]).map(([g]) => g);
  }

  parse(text) {
    const r = parseRequest(text, { genres: this.genres(), artists: [...new Set(this.app.tracks.map((t) => t.artist).filter(Boolean))] });
    if (r.mashups == null && this.mashPref) r.mashups = this.mashPref;
    return r;
  }

  /** Stems and vocals of the pool's tracks with stems (read once). */
  async stemInfo() {
    const ids = this.pool.filter((t) => this.app.stemIds[t.id]).map((t) => t.id);
    await this.app.need(ids);
    const out = {};
    for (const id of ids) { const s = this.app.details.get(id)?.stems; if (s) out[id] = { playable: s.playable, vocals: s.vocals ?? [] }; }
    return out;
  }

  /** Start (or start again) with a request: the text typed, or a vibe chip. */
  async start(text = '') {
    this.stop(false);
    const gen = ++this.gen;
    this.state = 'starting'; this.emit('state');
    this.req = this.parse(text); this.vibe = describeRequest(this.req);
    this.pool = djPool(this.app.tracks, this.req, { minDur: this.minDur });
    if (this.pool.length < 2) {
      this.state = 'idle'; this.emit('state');
      const off = this.app.tracks.filter((x) => x.online === false);
      this.problem = off.length > this.app.tracks.length / 2 ? offlineLine(driveOf(off)) : emptyLine;
      this.voice.say(this.problem);
      return false;
    }
    this.problem = null;
    this.stems = await this.stemInfo();
    // the first track: another one if a file cannot be read
    let t = null; let from = 0; const tried = new Set();
    for (let k = 0; k < 5 && !t; k++) {
      const first = pickFirst(this.pool, this.req, { played: tried });
      if (!first) break;
      tried.add(first.id);
      const c = this.app.full(first.id);
      await this.app.need([c.id]);
      if (gen !== this.gen) return false;
      from = entryPoint(c, this.app.phrases(c.id));
      try { await this.player.load(0, c, { pos: from }); t = c; } catch (err) { this.log('cannot load', c.title, err.message); }
    }
    if (gen !== this.gen) return false;
    if (!t) { this.state = 'idle'; this.emit('state'); this.problem = 'Je n\'arrive pas à lire tes morceaux. Vérifie que le disque est branché, puis relis la collection.'; this.voice.say(this.problem); return false; }
    this.cur = { deck: 0, track: t, from, rate: 1, plan: null };
    this.played = [t.id]; this.styles = []; this.plans = {};
    this.player.play(0);
    this.state = 'playing'; this.emit('state');
    this.loadRelated(t);
    this.voice.say(introLine({ track: t, vibe: this.vibe, count: this.app.tracks.length }));
    this.prepareNext(gen).catch((err) => this.log('next', err)); // in the background: the music already plays
    return true;
  }

  /** A new request while playing: what comes next changes, the track playing goes on. */
  async changeVibe(text) {
    if (this.state !== 'playing' && this.state !== 'paused') return this.start(text);
    const gen = ++this.gen;
    this.req = this.parse(text); this.vibe = describeRequest(this.req);
    this.pool = djPool(this.app.tracks, this.req, { minDur: this.minDur });
    this.stems = await this.stemInfo();
    this.voice.say(vibeLine({ vibe: this.vibe }));
    if (this.next?.fired) return true; // mixing now: the track after it follows the new request
    this.dropNext();
    this.emit('queue');
    await this.prepareNext(gen);
    return true;
  }

  async loadRelated(t) {
    this.related = new Set();
    if (!this.deezer || !t.artist) return;
    try { const names = await Promise.race([this.app.api.dj.related(t.artist), new Promise((r) => setTimeout(() => r([]), 2500))]); if (this.cur?.track.id === t.id) this.related = new Set((names ?? []).map(plain)); } catch { /* offline: no matter */ }
  }

  bpmNow() { return (this.cur?.track.bpm ?? 120) * (this.player.decks[this.cur?.deck ?? 0].rate ?? 1); }

  /** Choose the next track and how to go there; load it on the free deck; the transition waits for the exit. */
  async prepareNext(gen = this.gen, { soon = false } = {}) {
    if (!this.cur || gen !== this.gen) return;
    const cur = this.cur;
    const recent = this.played.map((id) => this.app.byId.get(id)?.artist ?? '');
    const picks = pickNext(cur.track, this.pool, { played: new Set(this.played), recent, req: this.req, related: this.related, stems: this.stems, n: QUEUE });
    if (!picks.length) { this.queue = []; this.emit('queue'); return; }
    this.queue = picks.map((p) => ({ ...p, track: this.app.full(p.track.id) }));
    const b = this.queue[0].track;
    await this.app.need([b.id, cur.track.id]);
    if (gen !== this.gen) return;
    const A = { phrases: this.app.phrases(cur.track.id), stems: this.app.details.get(cur.track.id)?.stems };
    const B = { phrases: this.app.phrases(b.id), stems: this.app.details.get(b.id)?.stems };
    const now = this.player.now(cur.deck);
    let plan = planTransition(cur.track, { ...b }, A, B, { from: cur.from, bpm: this.bpmNow(), mashups: this.req.mashups, lastStyles: this.styles, minPlay: this.minPlay, maxPlay: this.maxPlay });
    // the exit must still be ahead (time to load the next track): else, soon, on a bar
    const margin = soon ? Math.min(3, this.margin) : this.margin;
    if (soon || !(plan.outAt > now + margin)) plan = { ...plan, outAt: this.barAfter(cur.track, now + margin) };
    if (soon) plan = quick(plan);
    this.queue[0].plan = plan;
    this.emit('queue');
    const deck = 1 - cur.deck;
    const mashup = plan.style === 'mashup';
    try {
      if (mashup) await this.player.addStems(cur.deck, cur.track, A.stems);
      await this.player.load(deck, b, { stems: mashup ? B.stems : null, pos: plan.inAt, rate: plan.rate, pitch: plan.shift, gains: mashup ? { inst: 0, vox: 0 } : {}, params: { gain: mashup ? 1 : 0 } });
    } catch (err) { this.log('load failed', err); this.played.push(b.id); return this.prepareNext(gen, { soon }); }
    if (gen !== this.gen || this.cur !== cur) return;
    // still ahead after loading?
    const now2 = this.player.now(cur.deck);
    if (!(plan.outAt > now2 + 0.5)) plan.outAt = this.barAfter(cur.track, now2 + 1.5);
    // b's speed is set when the transition starts: a's tempo may still be gliding now
    const watch = this.player.when(cur.deck, plan.outAt, { pos: plan.inAt, ratio: rateFor(b.bpm, cur.track.bpm) }, transitionMoves(plan));
    this.next = { deck, track: b, plan, watch, why: this.queue[0].why };
    this.log('next', b.title, plan.style, plan.outAt.toFixed(1), '→', plan.inAt.toFixed(1));
    this.emit('queue');
  }

  /** The start of the bar at or after t (s) in a track. */
  barAfter(t, at) {
    const g = toBeatgrid(t.beatgrid);
    if (!g) return at;
    let x = g.floorBar(at);
    while (x < at) x = g.timeOf(Math.round(g.indexAt(x)) + 4);
    return x;
  }

  dropNext() {
    if (!this.next) { this.queue = []; return; }
    this.player.cancel(this.next.watch);
    if (!this.next.fired) this.player.stopDeck(this.next.deck);
    this.next = null; this.queue = [];
  }

  /** "Passer": mix into the next track now (on the next bars). */
  async skip() {
    if (this.state !== 'playing' || !this.cur) return;
    if (this.next?.fired) return; // already mixing
    const gen = ++this.gen;
    this.dropNext();
    await this.prepareNext(gen, { soon: true });
  }

  onFired({ id }) {
    const n = this.next;
    if (!n || n.watch !== id) return;
    n.fired = true;
    const old = this.cur;
    const plan = n.plan;
    this.mixes++;
    this.styles.push(plan.style);
    this.plans[`${old.track.id}>${n.track.id}`] = { outAt: r3(plan.outAt), inAt: r3(plan.inAt), beats: plan.beats, style: plan.style, why: (plan.why ?? []).join(' · ').slice(0, 160) };
    const talk = this.talk === 'often' || (this.talk === 'sometimes' && (plan.style === 'mashup' || this.mixes % 3 === 1));
    if (talk) setTimeout(() => this.voice.say(nextLine({ a: old.track, b: n.track, plan })), plan.style === 'mashup' ? 200 : Math.min(8000, plan.blend * 300));
    this.emit('mix');
    setTimeout(() => {
      if (this.state === 'idle' || this.cur !== old) return;
      this.player.stopDeck(old.deck);
      this.cur = { deck: n.deck, track: n.track, from: plan.inAt, plan, rate: plan.rate };
      this.played.push(n.track.id);
      this.next = null;
      // back to its own tempo, slowly, when it is close
      if (Math.abs(plan.rate - 1) > 0.002 && Math.abs(plan.rate - 1) <= 0.08) this.player.move(n.deck, 'rate', 1, 0, (32 * 60) / (n.track.bpm || 120));
      this.loadRelated(n.track);
      this.emit('track');
      this.prepareNext(this.gen);
    }, (plan.blend + 0.3) * 1000);
  }

  onEnded(deck) {
    // the track playing ended before a transition (nothing ready): start the next one at once
    if (this.cur?.deck !== deck || this.state !== 'playing') return;
    if (this.next && !this.next.fired) { this.player.cancel(this.next.watch); this.player.play(this.next.deck, this.next.plan.inAt); this.player.set(this.next.deck, 'gain', 1); this.onFired({ id: this.next.watch }); }
  }

  async pause() { if (this.state !== 'playing') return; this.state = 'paused'; this.voice.stop(); await this.player.pause(); this.emit('state'); }
  async resume() { if (this.state !== 'paused') return; this.state = 'playing'; await this.player.resume(); this.emit('state'); }

  stop(emit = true) {
    this.gen++;
    this.voice.stop();
    if (this.player.node) this.player.stopAll();
    this.cur = null; this.next = null; this.queue = [];
    this.state = 'idle';
    if (emit) this.emit('state');
  }

  /** The session as a Remashed set (played + what comes), for Reboxed. */
  asSet() {
    const ids = [...this.played, ...this.queue.map((q) => q.track.id).filter((id) => !this.played.includes(id))];
    return ids;
  }
}

/** The drive most of these tracks are on ("J:"). */
function driveOf(tracks) {
  const n = new Map();
  for (const t of tracks) { const d = /^([a-z]:)/i.exec(t.path ?? '')?.[1]?.toUpperCase() ?? 'externe'; n.set(d, (n.get(d) ?? 0) + 1); }
  return [...n.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'externe';
}

/** A quicker version of a transition (for "Passer"). */
function quick(plan) {
  const beats = plan.style === 'mashup' ? 16 : 8;
  const blend = (plan.blend / plan.beats) * beats;
  return { ...plan, beats, blend, style: plan.style === 'filter' ? 'bass_swap' : plan.style };
}
