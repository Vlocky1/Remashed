// Plays the mashup while it is being made: from anywhere, in a loop or not. Changes are heard at once, from
// where it is: a new graph takes over from the old one in a few milliseconds.
import { endOf, lengthOf } from '../../shared/project.js';
import { LATE } from '../../shared/limiter.js';
import { masterOut, Mix, RATE } from './graph.js';

const AHEAD = 1.2; const PIECE = 11025; // s written in advance, samples written at a time
const PRE = 176; const TURN = 132; // a loop turns 4 ms before its line, over 3 ms
const TAIL = 2.6; // s: what still rings after the last clip

export class Player extends EventTarget {
  constructor(bank) {
    super(); this.bank = bank; this.project = null; this.playing = false; this.at = 0; this.loop = null; this.ctx = null; this.mix = null; this.pieces = []; this.reduced = 1; this.swapAt = 0;
    this.wanted = 0; this.preparing = false; this.failed = new Set(); // sounds that cannot be made: the rest plays without them
  }
  async open() {
    if (this.opening) return this.opening;
    this.opening = (async () => {
      const ctx = new AudioContext({ sampleRate: RATE, latencyHint: 'interactive' }); const m = await masterOut(ctx); this.volume = ctx.createGain(); this.volume.gain.value = this.loud ?? 1; this.meter = ctx.createAnalyser(); this.meter.fftSize = 2048; this.scope = new Float32Array(2048);
      m.out.connect(this.volume); this.volume.connect(ctx.destination); m.out.connect(this.meter); m.port.onmessage = ({ data }) => { this.reduced = data; }; this.master = m; this.ctx = ctx;
    })();
    return this.opening;
  }
  setVolume(v) { this.loud = v; this.volume?.gain.setTargetAtTime(v, this.ctx.currentTime, 0.02); }
  get spb() { return 60 / this.project.bpm; }
  get end() { return lengthOf(this.project); }

  /** All that this project needs, made; what cannot be made is left out. True when everything was already there. */
  async prepare(p) { try { await this.bank.ready(p); } catch { await Promise.allSettled([...this.bank.needs(p)].map(([key, c]) => this.bank.make(key, c, p))); } }

  /** The project changed (or was replaced). What plays goes on as it was until the new sounds are ready. */
  set(project) {
    const old = this.project; this.project = project; if (!this.playing || old === project) return;
    if (!project.clips.length) { this.stop(); return; }
    const same = old && old.clips === project.clips && old.actions === project.actions && old.bpm === project.bpm && old.tracks.length === project.tracks.length && old.tracks.every((t, i) => t.ref === project.tracks[i].ref && t.id === project.tracks[i].id && t.grid === project.tracks[i].grid);
    if (same && !this.late) { this.mix?.levels(project); return; }
    if (!this.bank.missing(project)) { this.late = false; this.renew(); return; }
    this.late = true; this.state(); this.prepare(project).then(() => { if (this.project === project && this.playing) { this.late = false; this.renew(); } this.state(); });
  }
  state() { this.dispatchEvent(new Event('state')); }

  async play(beat = this.at) {
    this.quiet(); await this.open(); if (this.ctx.state !== 'running') await this.ctx.resume(); if (!this.project?.clips.length) return false; const mine = ++this.wanted;
    if (this.bank.missing(this.project)) { this.preparing = true; this.at = beat; this.state(); let p; do { p = this.project; await this.prepare(p); if (mine !== this.wanted) return false; } while (p !== this.project); this.preparing = false; }
    if (beat >= this.end - 0.01) beat = 0; this.mix?.end(); this.mix = null; this.playing = true; this.late = false; this.at = beat; this.pieces = [];
    this.start(this.ctx.currentTime + 0.06, Math.round(beat * this.spb * RATE) - PRE); clearInterval(this.timer); this.timer = setInterval(() => this.pump(), 60); this.state(); return true;
  }
  start(t, n) {
    // on a sample of the clock: pieces then follow each other to the sample
    const at = Math.ceil(t * RATE) / RATE; this.mix = new Mix(this.ctx, this.project, (c) => this.bank.sound(c, this.project), this.master.in); const g = this.mix.out.gain; g.setValueAtTime(0, 0); g.setValueAtTime(0, at); g.linearRampToValueAtTime(1, at + 0.006);
    this.next = { f: Math.round(at * RATE), n, turn: false }; this.over = null; this.pump(); return at;
  }
  /** Writes what comes next, well before it is heard. */
  pump() {
    if (!this.playing) return; const now = this.ctx.currentTime; const last = Math.round((this.end * this.spb + TAIL) * RATE); const next = this.next;
    while (next.f / RATE < now + AHEAD) {
      const l = this.loop?.on ? [Math.round(this.loop.at * this.spb * RATE) - PRE, Math.round(endOf(this.loop) * this.spb * RATE) - PRE] : null; const inside = l && next.n < l[1] && l[1] - l[0] > 2000;
      if (!inside && next.n >= last) { this.over ??= next.f / RATE; break; }
      const n1 = Math.min(next.n + PIECE, inside ? l[1] : Infinity); const turns = inside && n1 === l[1]; if (next.f / RATE < now) next.f = Math.ceil(now * RATE) + 256; // the machine was held up: go on from here
      this.mix.play(next.f / RATE, next.n, n1, { in: next.turn ? TURN : 0, out: turns ? TURN : 0 }); this.pieces.push({ f: next.f, n0: next.n, n1, spb: this.mix.spb }); next.f += n1 - next.n; next.n = turns ? l[0] : n1; next.turn = turns;
    }
    while (this.pieces.length > 1 && this.pieces[1].f / RATE < now - 0.5) this.pieces.shift();
    if (this.over && now > this.over + 0.1) this.stop(0);
  }
  /** The beat heard at a time of the context. */
  beatAt(t) { const f = t * RATE; let p = this.pieces[0]; for (const x of this.pieces) if (x.f <= f) p = x; return p ? Math.min(p.n1, p.n0 + Math.max(0, f - p.f)) / RATE / p.spb : this.at; }

  /** The same place, with the project as it is now. A few changes in a row make one. */
  renew() {
    if (this.waiting) return; const wait = Math.max(0, this.swapAt + 90 - performance.now());
    this.waiting = setTimeout(() => {
      this.waiting = null; if (!this.playing) return; this.swapAt = performance.now(); const t = this.ctx.currentTime + 0.05; const old = this.mix; const n = Math.round(this.beatAt(t) * this.spb * RATE);
      this.pieces = this.pieces.filter((p) => p.f / RATE < t); const at = this.start(t, n); old.end(at, 0.012);
    }, wait);
  }

  stop(beat = this.beat) {
    this.wanted++; this.preparing = false; if (!this.playing) { this.at = beat; this.state(); return; }
    this.playing = false; this.late = false; clearInterval(this.timer); clearTimeout(this.waiting); this.waiting = null; this.mix?.end(); this.mix = null; this.pieces = []; this.at = Math.max(0, beat); this.state();
  }
  seek(beat) { const b = Math.max(0, beat); if (this.playing || this.preparing) this.play(b); else { this.at = b; this.state(); } }
  setLoop(loop) { const was = this.loop; this.loop = loop; if (this.playing && JSON.stringify(was) !== JSON.stringify(loop)) this.renew(); this.state(); }

  /** Where it is, as heard now. */
  get beat() {
    if (!this.playing) return this.at; const s = this.ctx.getOutputTimestamp?.(); let t = s?.performanceTime > 0 ? s.contextTime + (performance.now() - s.performanceTime) / 1000 : this.ctx.currentTime - (this.ctx.outputLatency || this.ctx.baseLatency || 0);
    if (Math.abs(t - this.ctx.currentTime) > 0.5) t = this.ctx.currentTime; return Math.max(0, this.beatAt(t - LATE / RATE));
  }
  /** {peak, rms} of what is heard now (0..1), and how much the limiter holds back (dB). */
  level() {
    if (!this.playing || !this.meter) return { peak: 0, rms: 0, held: 0 }; this.meter.getFloatTimeDomainData(this.scope); let p = 0; let s = 0; for (const x of this.scope) { p = Math.max(p, Math.abs(x)); s += x * x; }
    return { peak: p, rms: Math.sqrt(s / this.scope.length), held: -20 * Math.log10(Math.max(0.01, this.reduced)) };
  }

  /** Listens to a track of the collection on its own (nothing else plays meanwhile). from, last: seconds. */
  async hear(bytes, from = 0, last = undefined) {
    await this.open(); this.quiet(); if (this.playing) this.stop(); const b = await this.ctx.decodeAudioData(bytes); if (this.ctx.state !== 'running') await this.ctx.resume(); const s = this.ctx.createBufferSource(); s.buffer = b; const g = this.ctx.createGain(); g.gain.value = 0.7; s.connect(g); g.connect(this.volume); s.start(0, Math.max(0, Math.min(from, b.duration - 1)), last);
    this.alone = s; s.onended = () => { if (this.alone === s) { this.alone = null; this.dispatchEvent(new Event('alone')); } }; this.dispatchEvent(new Event('alone')); return b.duration;
  }
  quiet() { const s = this.alone; this.alone = null; if (s) { try { s.stop(); } catch { /* over */ } this.dispatchEvent(new Event('alone')); } }
}
