// The limiter, in the audio thread (live) or in the offline render: the same code.
import { Limiter } from '../../shared/limiter.js';

registerProcessor('rm-limiter', class extends AudioWorkletProcessor {
  constructor() { super(); this.lim = new Limiter(sampleRate); this.low = 1; this.n = 0; }
  process([input], [output]) {
    this.low = Math.min(this.low, this.lim.process(input[0], input[1] ?? input[0], output[0], output[1]));
    if (++this.n % 24 === 0) { this.port.postMessage(this.low); this.low = 1; } // 14 times a second: what the meter shows
    return true;
  }
});
