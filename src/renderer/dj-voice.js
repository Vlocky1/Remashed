// The DJ's voice: Windows' speech voices, made into sound by the main process (offline, free, French
// first) and played here under the music, which goes down while it talks.
export class DjVoice {
  constructor(player, api) {
    this.player = player; this.api = api;
    this.enabled = true; this.voiceName = null; this.rate = 0; // Windows speech rate, -10..10
    this.speaking = false; this.seq = 0; this.src = null; this.list = [];
    this.onLine = () => {};
  }

  /** The voices of this computer (asked once). */
  async load() {
    try { this.list = await this.api.voice.list(); } catch { this.list = []; }
    return this.list;
  }

  voices() { return this.list; }

  /** Says a line (shown on screen even when the voice is off). Resolves when it is said. */
  async say(text) {
    this.onLine(text);
    if (!this.enabled || !text) return;
    this.stop();
    const my = ++this.seq;
    let bytes;
    try { bytes = await this.api.voice.say(text, this.voiceName, this.rate); } catch { return; }
    if (my !== this.seq || !bytes) return;
    await this.player.init();
    const ctx = this.player.ctx;
    const buf = await ctx.decodeAudioData(bytes);
    if (my !== this.seq) return;
    const src = ctx.createBufferSource(); src.buffer = buf;
    const g = ctx.createGain(); g.gain.value = 1.15;
    src.connect(g).connect(ctx.destination);
    this.src = src; this.speaking = true; this.player.duck(true);
    src.start(ctx.currentTime + 0.15);
    await new Promise((r) => { src.onended = r; });
    if (this.src === src) { this.src = null; this.speaking = false; this.player.duck(false); }
  }

  stop() {
    this.seq++;
    try { this.src?.stop(); } catch { /* not started */ }
    this.src = null;
    if (this.speaking) { this.speaking = false; this.player.duck(false); }
  }
}
