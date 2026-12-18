// The two decks seen from the page: tracks and stems decoded and handed to the audio thread
// (dj-processor.js), transitions that start on the sample where the outgoing track reaches its exit, and
// the music turned down while the DJ talks.
export const RATE = 44100;
const STEMS = ['drums', 'bass', 'other', 'vocals'];

export class DjPlayer extends EventTarget {
  constructor(api) {
    super();
    this.api = api; // window.rm
    this.ctx = null; this.node = null; this.master = null;
    this.decks = [{ pos: 0, playing: false, rate: 1 }, { pos: 0, playing: false, rate: 1 }];
    this.seq = 0; this.waiting = new Map(); this.reportedAt = 0;
  }

  async init() {
    if (this.node) { if (this.ctx.state === 'suspended' && !this.paused) await this.ctx.resume(); return; }
    this.ctx = new AudioContext({ sampleRate: RATE, latencyHint: 'playback' });
    await this.ctx.audioWorklet.addModule('dj-processor.js');
    this.node = new AudioWorkletNode(this.ctx, 'dj-processor', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
    this.master = this.ctx.createGain();
    const limiter = this.ctx.createDynamicsCompressor();
    limiter.threshold.value = -3; limiter.ratio.value = 12; limiter.attack.value = 0.003; limiter.release.value = 0.15;
    this.meter = this.ctx.createAnalyser(); this.meter.fftSize = 2048;
    this.node.connect(this.master).connect(limiter).connect(this.ctx.destination);
    limiter.connect(this.meter);
    this.node.port.onmessage = (e) => this.onMessage(e.data);
    this.worker ??= new Worker('pcm-worker.js'); // ready before the first track
  }

  onMessage(m) {
    if (m.type === 'pos') {
      m.decks.forEach((d, i) => Object.assign(this.decks[i], d, { sec: d.pos / RATE }));
      this.reportedAt = m.t;
      this.dispatchEvent(new CustomEvent('pos', { detail: this.decks }));
    } else if (m.type === 'loaded') { this.waiting.get(m.id)?.(); this.waiting.delete(m.id); } else if (m.type === 'fired') this.dispatchEvent(new CustomEvent('fired', { detail: m })); else if (m.type === 'ended') this.dispatchEvent(new CustomEvent('ended', { detail: m.deck }));
  }

  post(m, transfer = []) { this.node.port.postMessage(m, transfer); }

  async decode(id, stem = null) {
    const t0 = performance.now();
    const bytes = await this.api.lib.audio(id, stem);
    const t1 = performance.now();
    const buf = await this.ctx.decodeAudioData(bytes);
    if (this.timing) this.timing.push(`read ${stem ?? 'track'} ${Math.round(t1 - t0)} ms, decode ${Math.round(performance.now() - t1)} ms`);
    return buf;
  }

  /**
   * Sum of AudioBuffers as one stereo 16-bit layer (half the memory of floats), made in a worker so the
   * screen never freezes while a track is prepared.
   */
  async layer(buffers, offset = 0) {
    const t0 = performance.now();
    const chans = buffers.map((b) => [b.getChannelData(0).slice(), b.getChannelData(Math.min(1, b.numberOfChannels - 1)).slice()]);
    this.worker ??= new Worker('pcm-worker.js');
    const id = ++this.seq;
    const r = await new Promise((resolve, reject) => {
      const on = (e) => { if (e.data.id !== id) return; this.worker.removeEventListener('message', on); if (e.data.error) reject(new Error(e.data.error)); else resolve(e.data); };
      this.worker.addEventListener('message', on);
      this.worker.postMessage({ id, chans }, chans.flat().map((a) => a.buffer));
    });
    if (this.timing) this.timing.push(`pcm ${buffers.length} → ${Math.round(performance.now() - t0)} ms`);
    return { data: r.data, frames: r.frames, offset };
  }

  /** The stems of a track as two layers: instrumental (drums + bass + other) and vocals. */
  async stemLayers(id, stems) {
    const [d, b, o, v] = await Promise.all(STEMS.map((s) => this.decode(id, s)));
    const offset = ((stems?.mp3Delay ?? 0) / (stems?.rate ?? RATE)) * RATE;
    const [inst, vox] = await Promise.all([this.layer([d, b, o], offset), this.layer([v], offset)]);
    return { inst, vox };
  }

  /**
   * Put a track on a deck (not playing): the whole track, or its stems (instrumental + vocals).
   * o: {stems: details.stems | null, pos (s), rate, pitch, params: {gain, bass, hp}, gains: {inst, vox, full}}
   */
  async load(deck, track, o = {}) {
    await this.init();
    const layers = o.stems ? await this.stemLayers(track.id, o.stems) : { full: await this.layer([await this.decode(track.id)]) };
    for (const [k, g] of Object.entries(o.gains ?? {})) if (layers[k]) layers[k].gain = g;
    const length = Math.max(...Object.values(layers).map((l) => l.frames - l.offset));
    const id = ++this.seq;
    const done = new Promise((r) => this.waiting.set(id, r));
    this.post({ type: 'load', deck, id, layers, length, pos: (o.pos ?? 0) * RATE, rate: o.rate ?? 1, pitch: o.pitch ?? 0, params: { gain: 1, bass: 1, hp: 0, ...(o.params ?? {}) } }, Object.values(layers).map((l) => l.data));
    await done;
    Object.assign(this.decks[deck], { id: track.id, layers: Object.keys(layers), pos: (o.pos ?? 0) * RATE, sec: o.pos ?? 0, rate: o.rate ?? 1, length });
    return length / RATE;
  }

  /** The stems of the track playing on a deck, added under it and swapped in (for a mashup). */
  async addStems(deck, track, stems) {
    if (this.decks[deck].layers?.includes('vox')) return;
    const l = await this.stemLayers(track.id, stems);
    l.inst.gain = 0; l.vox.gain = 0;
    this.post({ type: 'layers', deck, layers: l }, [l.inst.data, l.vox.data]);
    for (const [param, to] of [['full', 0], ['inst', 1], ['vox', 1]]) this.post({ type: 'move', deck, param, to, at: 0.01, dur: 0.06 });
    setTimeout(() => this.post({ type: 'drop', deck, names: ['full'] }), 300);
    this.decks[deck].layers = ['inst', 'vox'];
  }

  play(deck, pos = null) { this.post({ type: 'play', deck, ...(pos != null ? { pos: pos * RATE } : {}) }); }
  stopDeck(deck) { this.post({ type: 'stop', deck }); Object.assign(this.decks[deck], { id: null, playing: false, layers: [] }); }
  set(deck, param, value) { this.post({ type: 'set', deck, param, value }); }
  move(deck, param, to, at = 0, dur = 0) { this.post({ type: 'move', deck, param, to, at, dur }); }
  seek(deck, sec) { this.post({ type: 'seek', deck, pos: sec * RATE }); }

  /**
   * When `deck` reaches `at` (s): `start` {deck, pos (s)} starts and `moves` begin (seconds from then;
   * deck 'a' = the one reaching the point, 'b' = the other). Returns its id (for cancel).
   */
  when(deck, at, start, moves = []) {
    const id = `w${++this.seq}`;
    const other = 1 - deck;
    this.post({ type: 'when', id, deck, pos: at * RATE, start: start ? { deck: start.deck ?? other, pos: start.pos * RATE, ratio: start.ratio ?? null } : null, moves: moves.map((m) => ({ ...m, deck: m.deck === 'a' ? deck : m.deck === 'b' ? other : m.deck })) });
    return id;
  }
  cancel(id) { if (id) this.post({ type: 'cancel', id }); }

  /** Where a deck is now (s), from the last report and the time since. */
  now(deck) {
    const d = this.decks[deck];
    if (!d.playing || !this.ctx) return d.sec ?? 0;
    return d.sec + Math.max(0, this.ctx.currentTime - this.reportedAt) * d.rate;
  }

  /** Loudness of what comes out now (RMS, 0..1). */
  level() {
    if (!this.meter) return 0;
    const a = new Float32Array(this.meter.fftSize); this.meter.getFloatTimeDomainData(a);
    let s = 0; for (const v of a) s += v * v;
    return Math.sqrt(s / a.length);
  }

  /** The music under the DJ's voice. */
  duck(on) {
    if (!this.master) return;
    const g = this.master.gain; const t = this.ctx.currentTime;
    g.cancelScheduledValues(t); g.setValueAtTime(g.value, t); g.linearRampToValueAtTime(on ? 0.4 : 1, t + (on ? 0.25 : 0.6));
  }

  async pause() { this.paused = true; await this.ctx?.suspend(); }
  async resume() { this.paused = false; await this.ctx?.resume(); }
  stopAll() { for (const d of [0, 1]) if (this.node) this.stopDeck(d); }
}
