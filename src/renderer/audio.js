// Preview of a transition in the workshop, on the DJ's decks: a few bars of the outgoing track, the
// blend started on the very sample of its exit, then the incoming track. The incoming track plays at
// the outgoing tempo without changing its key (Master Tempo), and a mashup's vocals are shifted into
// the instrumental's key (KEY SYNC): what you hear is what Reboxed plays.
import { DjPlayer } from './dj-player.js';
import { handPlan } from '../shared/mix.js';
import { study, aboutOf } from '../shared/study.js';
import { keyShift } from '../shared/remash.js';

const LEAD = 6; // seconds of the outgoing track before the blend
const TAIL = 6; // seconds of the incoming track after it

export class Preview {
  constructor(api) {
    this.api = api; this.player = new DjPlayer(api);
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

  /** A track on a deck, and what is known of it (at least its tempo). */
  async load(deck, t, d, wave, stems, params) {
    const a = { waveform: wave?.waveform ?? null, vocals: d?.stems?.vocals ?? wave?.vocals ?? null, phrases: d?.analysis?.phrases ?? [] };
    const S = await this.player.load(deck, t, { S: study(t, a), about: aboutOf(t, a), params });
    if (stems) await this.player.addStems(deck, t, stems);
    return S ?? { bpm: t.bpm || 120 };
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
    const mashup = tr.style === 'mashup' && da?.stems?.playable && db?.stems?.playable;
    const style = tr.style === 'mashup' && !mashup ? 'fade' : tr.style ?? 'fade';
    const waves = await this.api.lib.wave([a.id, b.id]); if (load !== this.loads) return 0;
    let known;
    try { known = await Promise.all([this.load(0, a, da, waves[a.id], mashup ? da.stems : null), this.load(1, b, db, waves[b.id], mashup ? db.stems : null, { gain: 0 })]); } catch (err) { if (load !== this.loads) return 0; throw err; }
    if (load !== this.loads) return 0;
    const [A, B] = known; const outAt = tr.outAt ?? Math.max(0, (a.duration ?? 60) - ((tr.beats ?? 16) * 60) / A.bpm - 10);
    const plan = handPlan(A, B, { ...tr, style, outAt, inAt: tr.inAt ?? 0 }, mashup ? keyShift(b.key, a.key)?.shift ?? 0 : 0);
    this.player.mix(0, plan);
    this.player.play(0, outAt - LEAD);
    const total = Math.min(LEAD, outAt) + plan.blend + TAIL;
    this.endTimer = setTimeout(() => { if (this.playing === key) this.stop(); }, (total + 0.4) * 1000);
    return total;
  }
}
