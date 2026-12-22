// The DJ's voice: Windows' speech voices, made into sound by the main process (offline, free, French
// first) and played here under the music, which goes down while it talks.
const TOP = 0.5; // peak of the voice: with the music turned down by half, the two never go over full scale

/**
 * Speech evened out (a Float32Array): quiet syllables come up, and the gain is already down when a peak
 * arrives. It stays clear over the music without turning the music down much.
 */
export function evenOut(x, rate, { top = TOP, aim = 0.3 } = {}) {
  const n = x.length; const step = Math.max(1, Math.round(rate * 0.004)); const m = Math.ceil(n / step); const gain = new Float32Array(m);
  for (let i = 0; i < m; i++) { // the 28 ms around each step
    let sum = 0; let peak = 1e-6; const a = Math.max(0, (i - 3) * step); const z = Math.min(n, (i + 4) * step);
    for (let j = a; j < z; j++) { const v = Math.abs(x[j]); sum += v * v; if (v > peak) peak = v; }
    gain[i] = Math.min(6, (aim / Math.max(1e-3, Math.sqrt(sum / (z - a)))) ** 0.6, top / peak);
  }
  for (let i = m - 2; i >= 0; i--) gain[i] = Math.min(gain[i], gain[i + 1] * 1.12); // down fast, before the peak
  for (let i = 1; i < m; i++) gain[i] = Math.min(gain[i], gain[i - 1] * 1.04); // back up slowly
  return x.map((v, i) => { const q = i / step; const a = Math.min(m - 1, Math.floor(q)); const b = Math.min(m - 1, a + 1); return v * (gain[a] + (gain[b] - gain[a]) * (q - a)); });
}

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

  /**
   * Says a line (shown on screen even when the voice is off). Resolves when it is said. within: seconds
   * it may take, counted from now: a longer line is only shown (it would cover a drop).
   */
  async say(text, within = Infinity) {
    const t0 = performance.now();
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
    if (my !== this.seq || buf.duration + 0.3 > within - (performance.now() - t0) / 1000) return;
    for (let c = 0; c < buf.numberOfChannels; c++) buf.copyToChannel(evenOut(buf.getChannelData(c), buf.sampleRate), c);
    const src = ctx.createBufferSource(); src.buffer = buf;
    src.connect(this.player.out);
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
