// Preview of a transition in the workshop, on the DJ's decks: a few bars of the outgoing track, the
// blend started on the very sample of its exit, then the incoming track. The incoming track plays at
// the outgoing tempo without changing its key (Master Tempo), and a mashup's vocals are shifted into
// the instrumental's key (KEY SYNC): what you hear is what Reboxed and the DJ play.
import { DjPlayer } from './dj-player.js';
import { transitionMoves, rateFor } from '../shared/dj.js';
import { keyShift } from '../shared/remash.js';

const LEAD = 6; // seconds of the outgoing track before the blend
const TAIL = 6; // seconds of the incoming track after it

export class Preview {
  constructor(api) {
    this.player = new DjPlayer(api);
    this.playing = null; // key of what plays
    this.onChange = () => {};
    this.loads = 0;
  }

  get ctx() { return this.player.ctx; }

  stop() {
    clearTimeout(this.endTimer);
    this.loads++;
    if (this.player.node) this.player.stopAll();
    if (this.playing) { this.playing = null; this.onChange(); }
  }

  /**
   * Play the transition a -> b (tracks), tr {outAt, inAt, beats, style}; da / db: their details
   * ({stems: {playable, mp3Delay, rate}}). Returns the length in seconds.
   */
  async play(key, a, b, tr, da, db) {
    this.stop();
    this.beforePlay?.();
    const load = this.loads;
    this.playing = key; this.onChange();
    const bpm = a.bpm || 120;
    const mashup = tr.style === 'mashup' && da?.stems?.playable && db?.stems?.playable;
    const beats = tr.beats ?? 16;
    const plan = {
      style: mashup ? 'mashup' : tr.style === 'mashup' ? 'fade' : (tr.style ?? 'fade'), beats, blend: (beats * 60) / bpm,
      shift: mashup ? (keyShift(b.key, a.key)?.shift ?? 0) : 0, rate: rateFor(b.bpm, bpm),
    };
    const outAt = tr.outAt ?? Math.max(0, (a.duration ?? 60) - plan.blend - 10);
    const inAt = tr.inAt ?? 0;
    await this.player.load(0, a, { stems: mashup ? da.stems : null, pos: Math.max(0, outAt - LEAD) });
    if (load !== this.loads) return 0;
    await this.player.load(1, b, { stems: mashup ? db.stems : null, pos: inAt, rate: plan.rate, pitch: plan.shift, gains: mashup ? { inst: 0, vox: 0 } : {}, params: { gain: mashup ? 1 : 0 } });
    if (load !== this.loads) return 0;
    this.player.when(0, outAt, { pos: inAt, ratio: plan.rate }, transitionMoves(plan));
    this.player.play(0);
    const total = Math.min(LEAD, outAt) + plan.blend + TAIL;
    this.endTimer = setTimeout(() => { if (this.playing === key) this.stop(); }, (total + 0.4) * 1000);
    return total;
  }
}
