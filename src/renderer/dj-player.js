// The two decks seen from the page: tracks and stems decoded, listened to (pcm-worker.js) and handed to the
// audio thread (dj-processor.js), which plays the transitions on its own; the music turned down while the
// DJ talks.
import { heard, real } from '../shared/study.js';
import { holes } from '../shared/pcm.js';

export const RATE = 44100;
const STEMS = ['drums', 'bass', 'other', 'vocals'];

export class DjPlayer extends EventTarget {
  constructor(api) {
    super();
    this.api = api; // window.rm
    this.ctx = null; this.node = null; this.master = null; this.out = null; // master: the music, out: with the DJ's voice
    this.decks = [{ pos: 0, playing: false, rate: 1 }, { pos: 0, playing: false, rate: 1 }];
    this.seq = 0; this.waiting = new Map(); this.want = [0, 0]; this.reportedAt = 0;
    this.x = null; // beats from the line of the transition that waits or plays
  }

  async init() {
    if (this.node) { if (this.ctx.state === 'suspended' && !this.paused) await this.ctx.resume(); return; }
    this.starting ??= this.make();
    await this.starting;
  }

  async make() {
    this.ctx = new AudioContext({ sampleRate: RATE, latencyHint: 'playback' });
    await this.ctx.audioWorklet.addModule('dj-processor.js');
    const node = new AudioWorkletNode(this.ctx, 'dj-processor', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
    this.master = this.ctx.createGain(); this.out = this.ctx.createGain(); this.out.connect(this.ctx.destination);
    this.meter = this.ctx.createAnalyser(); this.meter.fftSize = 2048;
    node.connect(this.master).connect(this.out); // the audio thread already holds the peaks down
    this.master.connect(this.meter);
    node.port.onmessage = (e) => this.onMessage(e.data);
    this.worker = new Worker('pcm-worker.js', { type: 'module' });
    this.worker.onmessage = (e) => { const p = this.waiting.get(e.data.id); this.waiting.delete(e.data.id); if (e.data.error) p?.reject(new Error(e.data.error)); else p?.resolve(e.data); };
    this.worker.onerror = (e) => { for (const [k, p] of this.waiting) if (p.worker) { this.waiting.delete(k); p.reject(new Error(e.message || 'worker')); } };
    this.node = node;
  }

  onMessage(m) {
    if (m.type === 'pos') {
      m.decks.forEach((d, i) => Object.assign(this.decks[i], d, { sec: d.pos / RATE }));
      this.reportedAt = m.t; this.x = m.x; this.limit = m.limit;
      this.dispatchEvent(new CustomEvent('pos', { detail: this.decks }));
    } else if (m.type === 'loaded') { this.waiting.get(m.id)?.resolve(); this.waiting.delete(m.id); } else if (m.type === 'ended') this.dispatchEvent(new CustomEvent('ended', { detail: m.deck })); else this.dispatchEvent(new CustomEvent(m.type, { detail: m })); // fired, mixed
  }

  post(m, transfer = []) { this.node.port.postMessage(m, transfer); }
  wait(id, worker = false) { return new Promise((resolve, reject) => this.waiting.set(id, { resolve, reject, worker })); }

  async decode(id, stem = null) {
    const t0 = performance.now();
    const bytes = await this.api.lib.audio(id, stem);
    const t1 = performance.now();
    const buf = await this.ctx.decodeAudioData(bytes);
    if (this.timing) this.timing.push(`read ${stem ?? 'track'} ${Math.round(t1 - t0)} ms, decode ${Math.round(performance.now() - t1)} ms`);
    return buf;
  }

  /** Sum of AudioBuffers as one stereo 16-bit layer. about: the track, to listen to it (see pcm-worker.js). */
  async layer(buffers, offset = 0, about = null) {
    const t0 = performance.now();
    const chans = buffers.map((b) => [b.getChannelData(0).slice(), b.getChannelData(Math.min(1, b.numberOfChannels - 1)).slice()]);
    const id = ++this.seq; const done = this.wait(id, true);
    this.worker.postMessage({ id, chans, about, rate: RATE, from: Math.round(offset) }, chans.flat().map((a) => a.buffer));
    const r = await done;
    if (this.timing) this.timing.push(`pcm ${buffers.length}${about ? ' + listen' : ''} → ${Math.round(performance.now() - t0)} ms`);
    return { data: r.data, frames: r.frames, offset, heard: r.heard, power: r.power };
  }

  /** The stems of a track as two layers: instrumental (drums + bass + other) and vocals. */
  async stemLayers(id, stems) {
    const [d, b, o, v] = await Promise.all(STEMS.map((s) => this.decode(id, s)));
    const offset = ((stems?.mp3Delay ?? 0) / (stems?.rate ?? RATE)) * RATE;
    const [inst, vox] = await Promise.all([this.layer([d, b, o], offset), this.layer([v], offset)]);
    return { inst, vox };
  }

  /**
   * Put a track on a deck (not playing), decoded and listened to. o: {S (what is known of it on paper, see
   * study.js), about: {t, a} (the same, for the worker), pos (s), params}. Returns what is known of it now.
   */
  async load(deck, track, o = {}) {
    const my = ++this.want[deck]; // a later load of this deck, or a stop, wins
    await this.init();
    const full = await this.layer([await this.decode(track.id)], 0, o.about ?? null);
    if (my !== this.want[deck]) throw new Error('replaced');
    const S = o.S ? heard(o.S, full.heard) : null; const length = full.frames; const pos = o.pos ?? 0;
    const id = ++this.seq; const done = this.wait(id);
    this.post({ type: 'load', deck, id, layers: { full: { data: full.data, frames: full.frames } }, length, pos: pos * RATE, trim: S?.trim ?? 1, ...(S ? { beat: (60 / S.bpm) * RATE, line: real(S, S.blocks[0].at) * RATE } : {}), params: { gain: 1, ...(o.params ?? {}) } }, [full.data]);
    await done;
    Object.assign(this.decks[deck], { id: track.id, layers: ['full'], pos: pos * RATE, sec: pos, rate: 1, length, power: full.power });
    return S;
  }

  /**
   * The stems of the track on a deck, in place of the whole track (the same sound, taken apart). Stems that
   * are silent where the track is not are refused (the error has `gone`, in seconds): the track stays whole.
   */
  async addStems(deck, track, stems) {
    if (this.decks[deck].layers?.includes('vox')) return;
    const my = this.want[deck]; const l = await this.stemLayers(track.id, stems);
    if (my !== this.want[deck]) throw new Error('replaced');
    const gone = holes(this.decks[deck].power, [l.inst.power, l.vox.power]);
    if (gone >= 0.5) throw Object.assign(new Error(`les stems de « ${track.title} » ont des trous (${Math.round(gone) || 1} s de silence), refais-les en HQ dans Reboxed`), { gone });
    const layers = Object.fromEntries(Object.entries(l).map(([k, x]) => [k, { data: x.data, frames: x.frames, offset: x.offset }]));
    this.post({ type: 'layers', deck, layers }, [l.inst.data, l.vox.data]);
    this.decks[deck].layers = ['inst', 'vox'];
  }

  play(deck, pos = null) { this.post({ type: 'play', deck, ...(pos != null ? { pos: Math.max(0, pos) * RATE } : {}) }); }
  stopDeck(deck) { this.want[deck]++; this.post({ type: 'stop', deck }); Object.assign(this.decks[deck], { id: null, playing: false, layers: [] }); }
  set(deck, param, value) { this.post({ type: 'set', deck, param, value }); }
  /** So many seconds ahead (or back), done on the next beat. */
  jump(deck, s) { this.post({ type: 'jump', deck, by: s * RATE }); }

  /**
   * A transition (mix.js) from a deck to the other one: it waits for its place in the outgoing track, then
   * says 'fired' when the incoming track starts and 'mixed' when the outgoing one is out. Returns its id.
   */
  mix(a, plan) {
    const { A, B, line } = plan; const id = `m${++this.seq}`; const mash = plan.kind === 'mashup';
    this.post({
      type: 'mix', id, a, b: 1 - a, lineA: real(A, line.a) * RATE, lineB: real(B, line.b) * RATE, beatA: (60 / A.bpm) * RATE, beatB: (60 / B.bpm) * RATE,
      x0: -plan.pre, x1: Math.max(plan.post, 0.1), free: plan.free, soft: mash, straight: mash ? plan.straight ?? -0.05 : null, pitch: plan.shift || 0, curves: { a: plan.a, b: plan.b },
    });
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
    g.cancelScheduledValues(t); g.setValueAtTime(g.value, t); g.linearRampToValueAtTime(on ? 0.5 : 1, t + (on ? 0.25 : 0.6));
  }

  async pause() { this.paused = true; await this.ctx?.suspend(); }
  async resume() { this.paused = false; await this.ctx?.resume(); }
  stopAll() { for (const d of [0, 1]) if (this.node) this.stopDeck(d); }
}
