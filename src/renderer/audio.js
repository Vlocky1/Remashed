// Preview of a transition: a few bars of the outgoing track, the blend, then the incoming track.
// A mashup plays from the stems: the outgoing instrumental with the incoming vocals over it. The
// incoming track is played at the outgoing tempo by changing its speed (its pitch moves a little):
// the exact key and tempo come in Reboxed (SYNC, KEY SYNC, Master Tempo).
const LEAD = 6; // seconds of the outgoing track before the blend
const TAIL = 6; // seconds of the incoming track after it

export class Preview {
  constructor(api) {
    this.api = api; // window.rm
    this.ctx = null;
    this.cache = new Map(); // "id|stem" -> Promise<AudioBuffer>
    this.nodes = [];
    this.playing = null; // key of what plays
    this.onChange = () => {};
  }

  context() {
    this.ctx ??= new AudioContext({ latencyHint: 'playback' });
    if (this.ctx.state === 'suspended') this.ctx.resume();
    return this.ctx;
  }

  buffer(id, stem = null) {
    const k = `${id}|${stem ?? ''}`;
    if (!this.cache.has(k)) {
      const p = this.api.lib.audio(id, stem).then((ab) => this.context().decodeAudioData(ab));
      p.catch(() => this.cache.delete(k));
      this.cache.set(k, p);
      while (this.cache.size > 12) this.cache.delete(this.cache.keys().next().value);
    }
    return this.cache.get(k);
  }

  stop() {
    for (const n of this.nodes) { try { n.stop(); } catch { /* already */ } }
    this.nodes = [];
    clearTimeout(this.endTimer);
    if (this.playing) { this.playing = null; this.onChange(); }
  }

  /** One source: buffer from `offset` (s of the track) at time `when` for `dur` s, speed `rate`, gain curve. */
  source(buf, when, offset, dur, rate, gainAt) {
    const ctx = this.ctx;
    const src = ctx.createBufferSource(); src.buffer = buf; src.playbackRate.value = rate;
    const g = ctx.createGain(); src.connect(g).connect(ctx.destination);
    g.gain.setValueAtTime(0, ctx.currentTime);
    for (const [t, v] of gainAt) g.gain.setValueAtTime(v, Math.max(ctx.currentTime, t));
    const off = Math.max(0, offset);
    src.start(Math.max(ctx.currentTime, when), Math.min(off, buf.duration - 0.05), Math.max(0.05, dur));
    this.nodes.push(src);
    return src;
  }

  /**
   * Play the transition a -> b (tracks), tr {outAt, inAt, beats, style}; da / db: their details
   * ({stems: {playable, mp3Delay, rate}}). Returns the length in seconds.
   */
  async play(key, a, b, tr, da, db) {
    this.stop();
    const ctx = this.context();
    this.playing = key; this.onChange();
    const pa = 60 / (a.bpm || 120);
    const blend = (tr.beats ?? 16) * pa;
    const rate = a.bpm && b.bpm ? clampRate(a.bpm / b.bpm) : 1;
    const outAt = tr.outAt ?? Math.max(0, (a.duration ?? 60) - blend - 10);
    const inAt = tr.inAt ?? 0;
    const delayA = (da?.stems?.mp3Delay ?? 0) / (da?.stems?.rate ?? 44100);
    const delayB = (db?.stems?.mp3Delay ?? 0) / (db?.stems?.rate ?? 44100);
    const mashup = tr.style === 'mashup' && da?.stems?.playable && db?.stems?.playable;
    const t0 = ctx.currentTime + 0.25;
    const start = t0; const blendAt = t0 + LEAD; const end = blendAt + blend;
    const fade = (from, to, x0, x1, steps = 24) => Array.from({ length: steps + 1 }, (_, i) => [x0 + ((x1 - x0) * i) / steps, from + ((to - from) * i) / steps]);
    if (mashup) {
      const [ad, ab, ao, av, bd, bb, bo, bv] = await Promise.all([
        ...['drums', 'bass', 'other', 'vocals'].map((s) => this.buffer(a.id, s)),
        ...['drums', 'bass', 'other', 'vocals'].map((s) => this.buffer(b.id, s)),
      ]);
      if (this.playing !== key) return 0;
      const aFrom = outAt - LEAD + delayA;
      for (const buf of [ad, ab, ao]) this.source(buf, start, aFrom, LEAD + blend, 1, [[start, 0.9], [end, 0]]);
      this.source(av, start, aFrom, LEAD, 1, [[start, 0.9], [blendAt - 0.05, 0.9], [blendAt, 0]]); // the outgoing vocals stop
      this.source(bv, blendAt, inAt + delayB, (blend + TAIL) * rate, rate, [[blendAt, 1]]);     // the incoming acapella
      for (const buf of [bd, bb, bo]) this.source(buf, end, inAt + delayB + blend * rate, TAIL * rate, rate, [[end, 0.9]]); // then the whole track
    } else {
      const [fa, fb] = await Promise.all([this.buffer(a.id), this.buffer(b.id)]);
      if (this.playing !== key) return 0;
      const style = tr.style ?? 'fade';
      const outCurve = style === 'cut' ? [[start, 0.9], [blendAt, 0]] : [[start, 0.9], ...fade(0.9, 0, blendAt, end)];
      const inCurve = style === 'cut' ? [[blendAt, 0.9]] : fade(0, 0.9, blendAt, end);
      this.source(fa, start, outAt - LEAD, LEAD + blend, 1, outCurve);
      this.source(fb, blendAt, inAt, (blend + TAIL) * rate, rate, inCurve);
    }
    const total = LEAD + blend + TAIL;
    this.endTimer = setTimeout(() => { if (this.playing === key) this.stop(); }, (total + 0.4) * 1000);
    return total;
  }
}

/** A speed change of at most ±12 % (half / double time counted). */
function clampRate(r) {
  while (r > 1.5) r /= 2;
  while (r < 0.75) r *= 2;
  return Math.max(0.88, Math.min(1.12, r));
}
