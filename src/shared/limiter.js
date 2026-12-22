// The last thing before the speakers and the file: nothing goes over the ceiling. The sound is read 5 ms
// ahead, so the level is already down when a peak comes and comes back slowly after it: no saturation.
export const CEILING = 10 ** (-1 / 20); // -1 dBFS: an MP3 goes a little over what it was given
export const LOOK = 221; // samples: what comes out is this late

export class Limiter {
  constructor(rate = 44100, ceiling = CEILING) {
    this.c = ceiling; this.up = 1 - Math.exp(-1 / (0.09 * rate)); const n = 2 * LOOK; this.n = n;
    this.l = new Float32Array(n); this.r = new Float32Array(n); this.i = 0;
    this.qv = new Float32Array(n); this.qi = new Float64Array(n); this.h = 0; this.t = 0; // the lowest gain asked for in the window
    this.now = 1; this.avg = new Float32Array(LOOK).fill(1); this.sum = LOOK; this.down = 1;
  }
  /** One block, in place or not: inputs and outputs are pairs of channels. Returns the lowest gain used. */
  process(inL, inR, outL, outR) {
    const { l, r, n, qv, qi, avg, c, up } = this; let low = 1;
    for (let k = 0; k < outL.length; k++) {
      const x = inL ? inL[k] : 0; const y = inR ? inR[k] : x; const i = this.i++; l[i % n] = x; r[i % n] = y;
      const p = Math.max(Math.abs(x), Math.abs(y)); const g = p > c ? c / p : 1;
      while (this.t > this.h && qv[(this.t - 1) % n] >= g) this.t--; qv[this.t % n] = g; qi[this.t % n] = i; this.t++;
      while (qi[this.h % n] <= i - LOOK) this.h++;
      const min = qv[this.h % n]; this.now = Math.min(min, this.now + (1 - this.now) * up);
      const a = i % LOOK; this.sum += this.now - avg[a]; avg[a] = this.now; if (a === 0) { let s = 0; for (let q = 0; q < LOOK; q++) s += avg[q]; this.sum = s; } // no rounding builds up
      const m = Math.min(1, this.sum / LOOK); if (m < low) low = m; const j = i - LOOK + 1; const d = j >= 0 ? j % n : -1; const u = d < 0 ? 0 : l[d] * m; const v = d < 0 ? 0 : r[d] * m;
      outL[k] = u > c ? c : u < -c ? -c : u; if (outR) outR[k] = v > c ? c : v < -c ? -c : v;
    }
    this.down = low; return low;
  }
}
/** What comes out is this many samples late. */
export const LATE = LOOK - 1;
