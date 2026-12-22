// A DJ session: what plays now, what comes next and how, in a loop. You ask, it plays. The next track is
// the one that mixes best with the one playing (mix.js); it is decoded, listened to, and its transition
// waits in the audio thread for its place in the track playing. "Passer" takes the next block; a jump by
// hand brings the transition closer without moving it.
import { parseRequest, describeRequest, djPool, rankNext, pickNext, pickFirst, plain } from '../shared/dj.js';
import { planMix, jumpIn, startOf, sungShare } from '../shared/mix.js';
import { study, aboutOf, real } from '../shared/study.js';
import { kickAt } from '../shared/beats.js';
import { mashupFit } from '../shared/remash.js';
import { introLine, nextLine, vibeLine, emptyLine, offlineLine, unreadableLine } from '../shared/dj-lines.js';

const QUEUE = 5; // tracks shown as coming
const TRY = 8; // candidates mixed on paper before one is chosen
const KNOWN = 80; // tracks whose study is kept
const LEAD = 0.02; // s: a track starts just before its kick, never on it
const r3 = (x) => Math.round(x * 1000) / 1000;
const breathe = () => new Promise((r) => setTimeout(r)); // long work in small pieces: the screen stays smooth

export class DjSession extends EventTarget {
  /** @param app the Remashed page (tracks, details), player DjPlayer, voice DjVoice */
  constructor(app, player, voice) {
    super();
    this.app = app; this.player = player; this.voice = voice;
    this.state = 'idle'; // idle | starting | playing | paused
    this.req = null; this.pool = []; this.queue = []; this.announced = null;
    this.cur = null; // {deck, track, S (what is known of it), from (s, where it came in), ended}
    this.next = null; // {deck, track, S, why, plan, id, plans (id -> plan), fired, said}
    this.played = []; this.kinds = []; this.related = new Set(); this.talk = 'often'; this.deezer = true;
    this.mixes = 0; this.gen = 0; this.plans = {}; this.mashPref = null; this.known = new Map(); this.bad = new Set(); this.noStems = new Set(); this.hurry = false; // bad: files that cannot be read, noStems: tracks whose stems have holes
    this.minPlay = 60; this.maxPlay = 190; this.target = 115; this.margin = 8; this.minDur = 60; // seconds (the smoke plays short tracks)
    player.addEventListener('fired', (e) => this.onFired(e.detail));
    player.addEventListener('mixed', (e) => this.onMixed(e.detail));
    player.addEventListener('ended', (e) => this.onEnded(e.detail));
    player.addEventListener('pos', () => { this.speakInTime(); this.emit('pos'); });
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

  // ---------------------------------------------------------------- what is known of the tracks
  stemsOf(id) { const s = this.app.details.get(id)?.stems ?? null; return s && this.noStems.has(id) ? { ...s, playable: false } : s; }

  /** Stems and vocals of the pool's tracks with stems (read once). */
  async stemInfo() {
    const ids = this.pool.filter((t) => this.app.stemIds[t.id]).map((t) => t.id);
    await this.app.need(ids);
    const out = {};
    for (const id of ids) { const s = this.stemsOf(id); if (s) out[id] = { playable: s.playable, vocals: s.vocals ?? [] }; }
    return out;
  }

  /** What is known of these tracks, on paper until they are loaded: [S | null]. */
  async study(ids) {
    const missing = ids.filter((id) => !this.known.has(id));
    if (missing.length) {
      await this.app.need(missing);
      const waves = await this.app.api.lib.wave(missing);
      for (const id of missing) {
        const a = { waveform: waves[id]?.waveform ?? null, vocals: this.stemsOf(id)?.vocals ?? waves[id]?.vocals ?? null, phrases: this.app.phrases(id) };
        this.known.set(id, study(this.app.full(id), a));
        await breathe();
      }
      for (const id of [...this.known.keys()].slice(0, Math.max(0, this.known.size - KNOWN))) this.known.delete(id);
    }
    return ids.map((id) => this.known.get(id) ?? null);
  }

  /** Decode a track onto a deck and listen to it: what is known of it now. */
  async load(deck, track, S, params) {
    const about = aboutOf(track, { waveform: S.wave, vocals: S.vocals, phrases: this.app.phrases(track.id) });
    const H = await this.player.load(deck, track, { S, about, params });
    this.known.set(track.id, H);
    return H;
  }

  // ---------------------------------------------------------------- start, change, stop
  /** Start (or start again) with a request: the text typed, or a vibe chip. */
  async start(text = '') {
    this.stop(false);
    const gen = ++this.gen;
    this.state = 'starting'; this.emit('state');
    this.req = this.parse(text); this.vibe = describeRequest(this.req);
    this.pool = djPool(this.app.tracks, this.req, { minDur: this.minDur });
    if (this.pool.length < 2) {
      const off = this.app.tracks.filter((x) => x.online === false);
      return this.giveUp(off.length > this.app.tracks.length / 2 ? offlineLine(driveOf(off)) : emptyLine);
    }
    this.problem = null; this.bad.clear(); this.noStems.clear();
    this.stems = await this.stemInfo();
    // the first track: another one if a file cannot be read
    let t = null; let S = null; const tried = new Set();
    for (let k = 0; k < 5 && !S; k++) {
      const first = pickFirst(this.pool, this.req, { played: tried });
      if (!first) break;
      tried.add(first.id);
      try {
        const [paper] = await this.study([first.id]); if (gen !== this.gen) return false;
        t = this.app.full(first.id); if (paper) S = await this.load(0, t, paper);
      } catch (err) { this.log('cannot load', first.title, err.message); this.bad.add(first.id); }
      if (gen !== this.gen) return false;
    }
    if (!S) return this.giveUp(unreadableLine);
    const from = startOf(S);
    this.cur = { deck: 0, track: t, S, from };
    this.played = [t.id]; this.kinds = []; this.plans = {};
    this.player.play(0, real(S, from) - LEAD);
    this.state = 'playing'; this.emit('state');
    this.loadRelated(t);
    this.voice.say(introLine({ track: t, vibe: this.vibe, count: this.app.tracks.length }));
    this.prepareNext(gen).catch((err) => this.log('next', err)); // in the background: the music already plays
    return true;
  }

  giveUp(line) { this.stop(false); this.problem = line; this.emit('state'); this.voice.say(line); return false; }

  /** A new request while playing: what comes next changes, the track playing goes on. */
  async changeVibe(text) {
    if (this.state !== 'playing' && this.state !== 'paused') return this.start(text);
    const gen = ++this.gen;
    this.req = this.parse(text); this.vibe = describeRequest(this.req);
    this.pool = djPool(this.app.tracks, this.req, { minDur: this.minDur });
    this.voice.say(vibeLine({ vibe: this.vibe }));
    this.stems = await this.stemInfo();
    if (gen !== this.gen || this.next?.fired) return true; // mixing now: the track after it follows the new request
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

  bpmNow() { return (this.cur?.S?.bpm ?? 120) * (this.player.decks[this.cur?.deck ?? 0].rate ?? 1); }

  // ---------------------------------------------------------------- the next track
  /** Does the voice of b fit a's music? Only when they really go together (or when mashups were asked for). */
  mash(a, b) {
    const want = this.req?.mashups; const sa = this.stemsOf(a.id); const sb = this.stemsOf(b.id);
    if (want === 'none' || !sa?.playable || !sb?.playable) return null;
    const f = mashupFit(a, b, sa.vocals, sb.vocals);
    return f.ok && f.score >= (want === 'more' ? 55 : 68) ? { score: f.score, shift: f.shift, more: want === 'more' } : null;
  }

  plan(cur, b, S, o = {}) {
    return planMix(cur.track, b, cur.S, S, {
      from: cur.from, now: this.player.now(cur.deck), bpm: this.bpmNow(), minPlay: this.minPlay, maxPlay: this.maxPlay, target: this.target, margin: this.margin,
      energy: this.req?.energy, last: this.kinds, mash: this.mash(cur.track, b), mute: !!this.stemsOf(cur.track.id)?.playable, ...o,
    });
  }

  /** The track that mixes best with the one playing, among those that fit it: {track, S, plan, why} or null. */
  async choose(cur, tried) {
    const recentArtists = new Set(this.played.slice(-3).map((id) => plain(this.app.byId.get(id)?.artist)));
    const rank = (played, anyTempo) => rankNext(cur.track, this.pool, { not: new Set([...played, ...tried, ...this.bad]), titles: this.titles(), recentArtists, req: this.req, related: this.related, stems: this.stems, anyTempo });
    let list = rank(this.played, false);
    if (!list.length) list = rank(this.played, true); // nothing at a tempo that can be mixed
    if (!list.length) list = rank(this.played.slice(-Math.max(1, Math.min(30, this.pool.length >> 1))), true); // all played: the oldest ones again
    const said = list.find((c) => c.track.id === this.announced); list = list.slice(0, TRY); if (said && !list.includes(said)) list.push(said);
    const known = await this.study(list.map((c) => c.track.id)); let best = null;
    for (const [i, c] of list.entries()) {
      if (!known[i] || this.cur !== cur) continue;
      const track = this.app.full(c.track.id); const plan = this.plan(cur, track, known[i]); if (!plan) continue;
      // the one already announced stays, unless another one is clearly better
      const score = plan.score + c.score / 50 + (c === said ? 0.35 : 0) - (plan.kind === 'echo' ? 1 : 0);
      if (!best || score > best.score) best = { track, S: known[i], plan, why: c.why, score };
      await breathe();
    }
    return best;
  }

  /** The last titles played: two versions of a song stay far apart. */
  titles() { return this.played.slice(-12).map((id) => this.app.byId.get(id)?.title ?? ''); }

  /** What may come after `b` (shown; chosen for good when its turn comes). */
  forecast(b) {
    const recent = [...this.played.map((id) => this.app.byId.get(id)?.artist ?? ''), b.artist ?? ''];
    return pickNext(b, this.pool, { played: new Set([...this.played, ...this.bad, b.id]), recent, titles: [...this.titles(), b.title ?? ''], req: this.req, stems: this.stems, n: QUEUE - 1 }).map((p) => ({ ...p, track: this.app.full(p.track.id) }));
  }

  /** Choose the next track, load it on the free deck, and leave its transition waiting for its place. */
  async prepareNext(gen = this.gen) {
    const cur = this.cur; const live = () => gen === this.gen && this.cur === cur;
    if (!cur || !live()) return;
    const tried = new Set(); this.hurry = false;
    for (let k = 0; k < 8; k++) {
      const c = await this.choose(cur, tried); if (!live()) return;
      if (!c) break;
      tried.add(c.track.id);
      this.queue = [c, ...this.forecast(c.track)]; this.emit('queue');
      let S;
      try { S = await this.load(1 - cur.deck, c.track, c.S, { gain: 0 }); } catch (err) { if (!live()) return; this.log('cannot load', c.track.title, err.message); this.bad.add(c.track.id); continue; }
      if (!live()) return;
      // its tempo moves: nothing can be laid on it beat by beat. Another one, when there is time
      const left = cur.S.blocks.at(-1).end - this.player.now(cur.deck);
      if (S.loose && !cur.S.loose && k < 3 && left > 45 && !this.hurry && !cur.ended) { this.log('loose', c.track.title); continue; }
      await this.arm(gen, cur, { deck: 1 - cur.deck, track: c.track, S, why: c.why });
      return;
    }
    this.queue = []; this.emit('queue');
    if (cur.ended) this.giveUp(emptyLine);
  }

  /** The transition, now that both tracks were listened to; their stems first when it needs them. */
  async arm(gen, cur, n) {
    const live = () => gen === this.gen && this.cur === cur && !this.next?.fired;
    const apart = this.player.decks[cur.deck].layers?.includes('vox'); // its stems are already there
    const o = this.hurry ? { margin: 1.5, soon: true, mash: null, mute: apart } : { margin: 2 };
    let plan = this.plan(cur, n.track, n.S, o);
    if (plan.kind === 'mashup' || (plan.mute && !apart)) {
      this.show(n, plan); const oks = await Promise.all([this.takeApart(cur), plan.kind === 'mashup' ? this.takeApart(n) : true]);
      if (!live()) return;
      if (oks.includes(false) || this.hurry || plan.outAt < this.player.now(cur.deck) + 1) plan = this.plan(cur, n.track, n.S, { margin: 1.5, soon: this.hurry, mash: null, mute: oks[0] });
    }
    if (cur.ended) { this.next = { ...n, plan, id: null, plans: new Map() }; this.takeOver(this.next); return; }
    const id = this.player.mix(cur.deck, plan);
    this.next = { ...n, plan, id, plans: new Map([...(n.plans ?? []), [id, plan]]) };
    this.log('next', n.track.title, plan.kind, `${plan.line.a.toFixed(1)} → ${plan.line.b.toFixed(1)}`, plan.score);
    this.show(n, plan);
  }
  /** The stems of a track on its deck: false when they cannot be used (it plays whole; stems with holes are not tried again). */
  async takeApart({ deck, track }) {
    try { await this.player.addStems(deck, track, this.stemsOf(track.id)); return true; } catch (err) {
      this.log('stems', track.title, err.message);
      if (err.gone && !this.noStems.has(track.id)) { // said once in a session
        if (!this.noStems.size) this.dispatchEvent(new CustomEvent('notice', { detail: err.message[0].toUpperCase() + err.message.slice(1) }));
        this.noStems.add(track.id); if (this.stems?.[track.id]) this.stems[track.id].playable = false;
      }
      return false;
    }
  }
  show(n, plan) { if (this.queue[0]?.track.id === n.track.id) this.queue[0].plan = plan; this.emit('queue'); }

  dropNext() {
    const n = this.next;
    if (n && !n.fired) { this.player.cancel(n.id); this.player.stopDeck(n.deck); }
    this.next = null; this.queue = []; this.announced = null;
  }

  // ---------------------------------------------------------------- by hand
  /** "Passer": the next track on the next block, as short as the music allows. */
  async skip() {
    if (this.state !== 'playing' || !this.cur || this.next?.fired) return;
    this.hurry = true;
    if (this.next) await this.arm(this.gen, this.cur, this.next); // else: as soon as it is ready
  }

  /**
   * Skip a part of the track playing. want: 'mix' (to just before the transition), 'block' (32 beats
   * ahead) or a time (s). Whole beats, the count of the blocks goes on, and the transition stays exactly
   * where it was planned. Returns {beats, at} or null when there is nothing to skip.
   */
  jump(want) {
    const j = this.landing(want); if (!j) return null;
    const { deck, S } = this.cur; const kick = kickAt(S.kicks, j.at) - kickAt(S.kicks, this.player.now(deck)); // from kick to kick
    this.player.jump(deck, (j.beats * 60) / S.bpm + kick); this.emit('jump');
    return j;
  }
  /** Where that jump would land. */
  landing(want) {
    const { cur, next: n } = this;
    if (this.state !== 'playing' || !cur?.S || n?.fired || (!n && want === 'mix')) return null;
    const limit = n ? n.plan.outAt : cur.S.blocks.at(-1).end - 60; // not chosen yet: some music left to choose
    return jumpIn(cur.S, this.player.now(cur.deck), limit, want);
  }

  // ---------------------------------------------------------------- what the audio thread says
  /** The transition starts: the next track is on. */
  onFired({ id }) {
    const n = this.next; if (!n || n.fired || !n.plans.has(id)) return;
    n.plan = n.plans.get(id); n.fired = true; // planned again just as it started: the one that plays is the true one
    const { plan } = n; this.mixes++;
    this.plans[`${this.cur.track.id}>${n.track.id}`] = { outAt: r3(Math.max(0, plan.outAt)), inAt: r3(Math.max(0, plan.inAt)), beats: plan.beats, style: plan.style, why: (plan.why ?? []).join(' · ').slice(0, 160) };
    this.emit('mix');
  }

  /** The old track is out: the next one is the one playing. */
  onMixed({ id }) {
    const n = this.next; if (!n?.fired || !n.plans.has(id)) return;
    if (n.plan.kind === 'echo') this.speak(n);
    this.player.stopDeck(this.cur.deck);
    this.kinds.push(n.plan.kind); this.played.push(n.track.id);
    this.cur = { deck: n.deck, track: n.track, S: n.S, from: n.plan.line.b };
    this.next = null; this.queue = this.queue.slice(1); this.announced = this.queue[0]?.track.id ?? null;
    this.loadRelated(n.track);
    this.emit('track');
    this.prepareNext(this.gen).catch((err) => this.log('next', err));
  }

  /** The track playing ended before a transition (nothing was ready in time). */
  onEnded(deck) {
    if (this.cur?.deck !== deck || this.state !== 'playing' || this.next?.fired) return;
    this.cur.ended = true;
    if (this.next) this.takeOver(this.next); // else: as soon as it is ready
  }
  takeOver(n) {
    if (n.id) this.player.cancel(n.id);
    this.player.set(n.deck, 'gain', 1); this.player.play(n.deck, real(n.S, n.plan.line.b) - LEAD);
    n.plans.set('now', n.plan); this.onFired({ id: 'now' }); this.onMixed({ id: 'now' });
  }

  // ---------------------------------------------------------------- the voice
  /**
   * What the DJ says of the next track: over the last quiet part before the transition (the music goes
   * down while it talks: better there than on a drop), else as the next track comes in. Never on its drop.
   */
  speakInTime() {
    const n = this.next; const x = this.player.x; if (!n?.plan || n.said || x == null || this.state !== 'playing') return;
    const { kind, pre } = n.plan; if (kind === 'echo') return; // once it plays: see onMixed
    n.plan.quiet ??= quietPart(n.plan) ?? false; const [from, until] = [n.plan.quiet, kind === 'break' ? [1, 28] : kind === 'mashup' ? [-pre - 14, -pre] : [-Math.max(24, pre), -4]].find((w) => w && x >= w[0] && x < w[1] - 8) ?? [];
    if (from != null) this.speak(n, ((until - x) * 60) / this.bpmNow());
  }
  /** within: seconds it may take (only shown on screen when it is longer). */
  speak(n, within = 12) {
    if (n.said) return; n.said = true;
    if (this.talk === 'often' || (this.talk === 'sometimes' && (n.plan.kind === 'mashup' || this.mixes % 3 === 1))) this.voice.say(nextLine({ a: this.cur.track, b: n.track, plan: n.plan }), within);
  }

  async pause() { if (this.state !== 'playing') return; this.state = 'paused'; this.voice.stop(); await this.player.pause(); this.emit('state'); }
  async resume() { if (this.state !== 'paused') return; this.state = 'playing'; await this.player.resume(); this.emit('state'); }

  stop(emit = true) {
    this.gen++;
    this.voice.stop();
    if (this.player.node) { this.player.stopAll(); if (this.player.paused) this.player.resume(); }
    this.cur = null; this.next = null; this.queue = []; this.announced = null; this.hurry = false;
    this.state = 'idle';
    if (emit) this.emit('state');
  }

  /** The session as a Remashed set (played + what comes), for Reboxed. */
  asSet() { return [...new Set([...this.played, ...this.queue.map((q) => q.track.id)])]; }
}

/** The last part without a kick nor a singer in the 112 beats before a transition: [from, to] (beats from its line), or null. */
function quietPart({ A, line, pre, kind }) {
  const at = Math.round(A.grid.indexAt(line.a) - A.profile.i0); const end = kind === 'swap' ? at : at - pre;
  const b = A.blocks.findLast((x) => (x.what === 'break' || x.what === 'build') && x.beats >= 16 && x.k >= at - 112 && x.k + x.beats <= end && sungShare(A, x.k, x.k + x.beats) < 0.25);
  return b ? [b.k - at + 1, b.k + b.beats - at - 4] : null;
}

/** The drive most of these tracks are on ("J:"). */
function driveOf(tracks) {
  const n = new Map();
  for (const t of tracks) { const d = /^([a-z]:)/i.exec(t.path ?? '')?.[1]?.toUpperCase() ?? 'externe'; n.set(d, (n.get(d) ?? 0) + 1); }
  return [...n.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'externe';
}
