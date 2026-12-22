// Listening to a track, or to one phrase of a stem, before using it. One thing at a time; the same button
// stops it.
export class Preview extends EventTarget {
  constructor(player) { super(); this.player = player; this.key = null; player.addEventListener('alone', () => { if (!player.alone && !this.starting) this.key = null; this.tell(); }); }
  tell() { this.dispatchEvent(new Event('change')); }
  /** key: what the button stands for. part: a stem, or null for the whole track. from, last: seconds. */
  async toggle(key, id, part = null, from = 0, last = undefined) {
    if (this.key === key) { this.stop(); return; } this.key = key; this.tell();
    try { const b = await window.rm.lib.audio(id, part); if (this.key !== key) return; this.starting = true; await this.player.hear(b, from, last); } catch (err) { if (this.key === key) this.key = null; this.dispatchEvent(new CustomEvent('failed', { detail: err })); } finally { this.starting = false; this.tell(); }
  }
  stop() { this.key = null; this.player.quiet(); this.tell(); }
}
