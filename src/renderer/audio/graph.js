// The mashup as an audio graph: one lane per source and part, then its track, then the master. The same
// graph is built for the speakers and for the export, and played the same way: piece by piece, each piece
// at its exact sample. What is heard is what is written.
import { curvesOf } from '../../shared/curves.js';
import { Lane } from '../../shared/lane.js';
import { laneOf, MASTER } from '../../shared/project.js';

export const RATE = 44100;
/** The mix leaves the tracks some room (their loud parts are at -10 LUFS), and is brought back up at the very end. */
export const MAKEUP = 10 ** (2.5 / 20);
const db = (x) => 10 ** (x / 20);

/** A large room: noise that dies in two seconds, the highs first. The same one every time. */
const rooms = new WeakMap();
function room(ctx) {
  if (rooms.has(ctx)) return rooms.get(ctx); const n = Math.round(2.2 * RATE); const b = ctx.createBuffer(2, n, RATE); let seed = 7;
  for (let c = 0; c < 2; c++) {
    const d = b.getChannelData(c); let y = 0; let e = 0; const pre = Math.round(0.012 * RATE);
    for (let i = pre; i < n; i++) { seed = (seed * 16807) % 2147483647; const x = (seed / 2147483647) * 2 - 1; const t = (i - pre) / RATE; const k = 0.75 * Math.exp(-t * 2.4) + 0.06; y += k * (x - y); d[i] = y * Math.exp(-t * 3.1) * Math.min(1, t * 90); e += d[i] * d[i]; }
    const g = 0.9 / Math.sqrt(e); for (let i = 0; i < n; i++) d[i] *= g;
  }
  rooms.set(ctx, b); return b;
}

/** What the actions of one lane (or track, or the master) do, between `in` and `out`. */
class Channel {
  constructor(ctx, project, lane, out) {
    this.ctx = ctx; this.lane = lane; this.params = []; const c = curvesOf(project, lane); const gain = (v = 1) => { const g = ctx.createGain(); g.gain.value = v; return g; }; const on = (p, curve) => { this.params.push([p, curve]); };
    this.in = gain(); let node = this.in; const spb = 60 / project.bpm;
    for (const { type, freq, wet, q } of c.inserts) {
      const dry = gain(); const w = gain(0); const sum = gain(); node.connect(dry); dry.connect(sum); let f = node;
      for (const Q of q) { const b = ctx.createBiquadFilter(); b.type = type; b.Q.value = 20 * Math.log10(Q); on(b.frequency, freq); f.connect(b); f = b; }
      f.connect(w); w.connect(sum); on(w.gain, wet); on(dry.gain, { still: wet.still, steps: (a, z) => wet.steps(a, z).map(([b, v, j]) => [b, 1 - v, j]) }); node = sum;
    }
    for (const level of c.levels) { const g = gain(); on(g.gain, level); node.connect(g); node = g; }
    const last = gain(); node.connect(last);
    for (const { time, send, back } of c.echoes) { // each repeat a little thinner and quieter than the one before
      const s = gain(0); on(s.gain, send); const d = ctx.createDelay(4); d.delayTime.value = time * spb; const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 220; const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 5200; const fb = gain(0.6); const w = gain(); on(w.gain, back);
      node.connect(s); s.connect(d); d.connect(hp); hp.connect(lp); lp.connect(fb); fb.connect(d); const v = gain(0.75); lp.connect(v); v.connect(w); w.connect(last);
    }
    if (c.reverb) { const s = gain(0); on(s.gain, c.reverb.send); const v = ctx.createConvolver(); v.normalize = false; v.buffer = room(ctx); const w = gain(); on(w.gain, c.reverb.back); node.connect(s); s.connect(v); v.connect(w); w.connect(last); }
    this.level = gain(); last.connect(this.level); let end = this.level; if (c.gate) { const g = gain(); on(g.gain, c.gate); this.level.connect(g); end = g; } end.connect(out); this.end = end;
  }
  /** Writes the curves for beats [b0, b1) that start at time t. */
  write(t, b0, b1, spb) {
    for (const [p, curve] of this.params) {
      if (curve.still && this.written) continue; const at = (b) => t + (b - b0) * spb;
      for (const [b, v, jump] of curve.steps(b0, b1)) { if (jump) p.setValueAtTime(v, at(b)); else if (curve.exp) p.exponentialRampToValueAtTime(v, at(b)); else p.linearRampToValueAtTime(v, at(b)); }
    }
    this.written = true;
  }
}

export class Mix {
  /** sound(clip) → its stem at the tempo and key of the project, or null. Connects to `out`. */
  constructor(ctx, project, sound, out) {
    this.ctx = ctx; this.project = project; this.spb = 60 / project.bpm; this.out = ctx.createGain(); this.out.connect(out); this.channels = new Map(); this.playing = new Set();
    const lanes = [...new Set(project.clips.map(laneOf))].map((l) => new Lane(project, l, sound)).filter((l) => !l.empty || l.missing); this.missing = lanes.reduce((n, l) => n + l.missing, 0);
    const channel = (lane, to) => { let c = this.channels.get(lane); if (!c) this.channels.set(lane, c = new Channel(ctx, project, lane, to)); return c; };
    const master = channel(MASTER, this.out); this.lanes = lanes.map((l) => { const [ref] = l.lane.split(':'); return { lane: l, to: channel(l.lane, channel(ref, master.in).in).in }; });
    this.levels(project, true);
  }
  /** Levels and mutes of lanes, tracks and master: moved at once, without starting again. */
  levels(project, now = false) {
    this.project = project;
    for (const [lane, c] of this.channels) { const m = project.mix[lane] ?? {}; const track = lane.length === 1 ? project.tracks.find((t) => t.ref === lane) : null; const v = m.mute ? 0 : db((m.gain ?? 0) + (track?.trim ?? 0)); if (now) c.level.gain.value = v; else if (Math.abs((c.wanted ?? v) - v) > 1e-6) c.level.gain.setTargetAtTime(v, this.ctx.currentTime, 0.012); c.wanted = v; }
  }
  /**
   * Plays samples [n0, n1) of the timeline from time t on. smooth: {in, out}: samples over which the piece
   * comes in or goes out (where a loop meets itself); it then goes on that long after n1.
   */
  play(t, n0, n1, smooth = {}) {
    const more = smooth.out ?? 0; const b0 = n0 / RATE / this.spb; const b1 = n1 / RATE / this.spb; for (const c of this.channels.values()) c.write(t, b0, b1, this.spb);
    for (const { lane, to } of this.lanes) {
      const pcm = lane.read(n0, n1 + more); if (!pcm) continue;
      for (const x of pcm) { for (let i = 0; i < (smooth.in ?? 0); i++) x[i] *= 0.5 - 0.5 * Math.cos((Math.PI * (i + 0.5)) / smooth.in); for (let i = 0; i < more; i++) x[x.length - more + i] *= 0.5 + 0.5 * Math.cos((Math.PI * (i + 0.5)) / more); }
      const b = this.ctx.createBuffer(2, pcm[0].length, RATE); b.copyToChannel(pcm[0], 0); b.copyToChannel(pcm[1], 1);
      const s = this.ctx.createBufferSource(); s.buffer = b; s.connect(to); s.start(t); this.playing.add(s); s.onended = () => { this.playing.delete(s); s.disconnect(); };
    }
  }
  /** Stops at time t over a few milliseconds, then lets everything go. */
  end(t = this.ctx.currentTime, over = 0.012) {
    const g = this.out.gain; g.setValueAtTime(1, t); g.linearRampToValueAtTime(0, t + over); for (const s of this.playing) try { s.stop(t + over + 0.02); } catch { /* never started */ }
    setTimeout(() => { this.out.disconnect(); for (const c of this.channels.values()) { c.in.disconnect(); c.end.disconnect(); } this.channels.clear(); this.lanes = []; }, Math.max(0, (t - this.ctx.currentTime + over) * 1000) + 120);
  }
}

/** The end of the line: the level brought back up, and nothing over the ceiling. */
export async function masterOut(ctx) {
  await ctx.audioWorklet.addModule(new URL('./limiter-worklet.js', import.meta.url)); const g = ctx.createGain(); g.gain.value = MAKEUP;
  const lim = new AudioWorkletNode(ctx, 'rm-limiter', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], channelCount: 2, channelCountMode: 'explicit' }); g.connect(lim); return { in: g, out: lim, port: lim.port };
}
