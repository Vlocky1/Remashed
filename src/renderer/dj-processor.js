// The DJ's two decks and its mixer, in the audio thread. Each deck plays layers of one track (the whole
// track, or some of its stems), all on the same clock. A transition is a set of curves (fader, 3-band EQ,
// high-pass, echo, stems) drawn over the beats around a line; it follows the outgoing track's own
// position, so both tracks stay locked and a jump in the track moves nothing.
// The tempo changes without touching the key: the track plays untouched and is cut once per beat, just
// before the kick, so every kick is whole and lands on time (small changes simply play faster or slower).
// Messages in: load, layers, play, stop, set, jump, mix, cancel. Out: loaded, fired, mixed, ended, pos.
const SCALE = 1 / 32768;
const CUT = 352; // samples of the crossfade of a cut (8 ms)
const CUT_SEARCH = 110; // where the cut is the least audible, +- 2.5 ms
const CUT_AT = [0.39, 0.89]; // in the beat: before the half beat, before the kick
const LOCK_FROM = 0.0116; // tempo changes under 1.2 % (a fifth of a semitone) move the key: no cut at all
const GRAIN = 2048; const WSOLA_SEARCH = 512; const WSOLA_STEP = 8; // a voice alone: its key and its speed in overlapping grains
const LOW_HZ = 190; const HIGH_HZ = 3200;
const CEILING = 0.97; const LOOK = 6; const SUB = 32; // limiter: looks 6 x 32 samples ahead

/** A second-order Butterworth section (two in a row: 24 dB per octave, both sides of a split add up flat). */
function butter(type, hz) {
  const w = (2 * Math.PI * hz) / sampleRate; const c = Math.cos(w); const a = Math.sin(w) / Math.SQRT2; const a0 = 1 + a;
  const b1 = type === 'low' ? 1 - c : -(1 + c); const b0 = type === 'low' ? b1 / 2 : (1 + c) / 2;
  return [b0 / a0, b1 / a0, b0 / a0, (-2 * c) / a0, (1 - a) / a0];
}
class Split { // one crossover, stereo: x -> {low, high}
  constructor(hz) { this.lo = butter('low', hz); this.hi = butter('high', hz); this.z = new Float64Array(16); }
  reset() { this.z.fill(0); }
}
function biquad(c, z, o, x) { const y = c[0] * x + z[o]; z[o] = c[1] * x - c[3] * y + z[o + 1]; z[o + 1] = c[2] * x - c[4] * y; return y; }

const FLAT = { gain: 1, low: 1, mid: 1, high: 1, hp: 0, echo: 0 };
const GLIDE = 64; // beats: how long a track takes to go back to its own tempo

class Deck {
  constructor() {
    this.s1 = new Split(LOW_HZ); this.s2 = new Split(HIGH_HZ); this.hpz = new Float64Array(8);
    this.L = new Float32Array(128); this.R = new Float32Array(128); this.ref = new Float32Array(GRAIN / 2 / WSOLA_STEP);
    this.ecL = null; this.ecR = null; this.ecW = 0; this.ecLive = 0; this.ecTime = 20000; this.ecHpL = 0; this.ecHpR = 0;
    this.reset();
  }
  reset() {
    this.layers = {}; this.length = 0; this.pos = 0; this.playing = false; this.rate = 1; this.pitch = 0; this.trim = 1; this.beat = 0; this.line = 0;
    this.x = 0; this.lock = false; this.soft = false; this.straight = false; this.fade = null; this.glide = null; this.jump = null;
    this.p = { ...FLAT }; this.was = { ...FLAT }; this.eqOn = 0; this.hpOn = false;
    this.grains = [{ start: 0, n: 0 }, { start: 0, n: GRAIN / 2 }];
    this.s1.reset(); this.s2.reset(); this.hpz.fill(0);
  }
  place(pos) { this.pos = pos; this.x = Math.round(pos); this.fade = null; this.grains[0] = { start: pos, n: 0 }; this.grains[1] = { start: pos - (GRAIN / 2) * 2 ** (this.pitch / 12), n: GRAIN / 2 }; }
  read(ch, x) {
    let s = 0;
    for (const k in this.layers) {
      const A = this.layers[k]; if (A.gain < 1e-4) continue;
      const y = x + A.offset; const i = Math.floor(y); if (i < 0 || i + 1 >= A.frames) continue;
      const f = y - i; const d = A.data; const a = d[2 * i + ch]; s += A.gain * (a + (d[2 * (i + 1) + ch] - a) * f);
    }
    return s * SCALE;
  }
  mono(x) { return this.read(0, x) + this.read(1, x); }

  /** Add frames [i0, i1) of the source from x (step samples each), weights w0 + dw per frame. */
  add(x, step, i0, i1, w0, dw) {
    const { L, R } = this;
    for (const k in this.layers) {
      const A = this.layers[k]; const g0 = A.was; const g1 = A.gain; if (g0 < 1e-4 && g1 < 1e-4) continue;
      const d = A.data; const y0 = x + A.offset; const end = A.frames; const whole = step === 1 && Math.abs(y0 - Math.round(y0)) < 1e-6; const dg = (g1 - g0) / 128;
      if (whole) {
        let i = Math.round(y0);
        for (let n = i0; n < i1; n++, i++) { if (i < 0 || i >= end) continue; const g = (g0 + dg * n) * (w0 + dw * (n - i0)) * SCALE; L[n] += d[2 * i] * g; R[n] += d[2 * i + 1] * g; }
      } else {
        for (let n = i0; n < i1; n++) { // 4 points: linear would dull the highs
          const y = y0 + (n - i0) * step; const i = Math.floor(y); if (i < 1 || i + 2 >= end) continue; const f = y - i; const j = 2 * i;
          const g = (g0 + dg * n) * (w0 + dw * (n - i0)) * SCALE;
          const c = (a, b, c1, e) => b + 0.5 * f * (c1 - a + f * (2 * a - 5 * b + 4 * c1 - e + f * (3 * (b - c1) + e - a)));
          L[n] += c(d[j - 2], d[j], d[j + 2], d[j + 4]) * g; R[n] += c(d[j - 1], d[j + 1], d[j + 3], d[j + 5]) * g;
        }
      }
    }
  }

  /** The best place for a cut near `to`: where it looks like what would have come next at `x`. */
  seam(x, to) {
    let best = 0; let top = -Infinity;
    for (let d = -CUT_SEARCH; d <= CUT_SEARCH; d += 5) {
      let c = 0; let e = 1e-9; for (let k = 0; k < CUT; k += 11) { const a = this.mono(x + k); const b = this.mono(to + d + k); c += a * b; e += b * b; }
      const s = c / Math.sqrt(e) - Math.abs(d) * 1e-5; if (s > top) { top = s; best = d; }
    }
    return Math.round(to + best);
  }
  cutTo(x, step, len = CUT) { this.fade = { x: this.x, step: this.fade ? 1 : step, n: 0, len }; this.x = x; }

  /** The next `n` frames of the track (before EQ and fader) into L, R. */
  fill(n) {
    this.L.fill(0); this.R.fill(0);
    if (this.soft || this.pitch) { this.fillGrains(n); if (this.straight) this.unbend(n); return; }
    const lock = this.lock && Math.abs(this.rate - 1) > 1e-5;
    if (!lock && !this.fade && Math.abs(this.x - this.pos) > 0.6) this.cutTo(this.pos, 1); // back from a locked tempo
    let i = 0;
    while (i < n) {
      let m = n - i; const step = lock ? 1 : this.rate;
      // where the next event falls: a cut before the kick, a jump asked by the listener, the end of a fade
      if (this.beat > 0) {
        const ph = (((this.pos - this.line) / this.beat) % 1 + 1) % 1;
        if (this.jump && !this.fade) { // on the next beat, faded in just before it
          const lead = (CUT * this.rate) / this.beat; const left = ((1 - lead - ph + 1) % 1) * this.beat / this.rate;
          if (left < 1) { const by = this.jump.by; this.jump = null; this.pos += by; this.cutTo(lock ? Math.round(this.x + by) : this.x + by, step); continue; }
          m = Math.min(m, Math.max(1, Math.floor(left)));
        } else if (lock && !this.fade) {
          let left = Infinity; let at = 0; for (const c of CUT_AT) { const w = ((c - ph + 1) % 1) * this.beat / this.rate; if (w < left) { left = w; at = c; } }
          if (left < 1) {
            const drift = Math.abs(this.x - this.pos);
            if (at > 0.5 || drift > 0.007 * sampleRate) { // on time for the kick that comes
              const wait = ((at > 0.5 ? 1 : 0.5) - at) * this.beat; if (drift > 8) this.cutTo(this.seam(this.x, this.pos + (wait * (this.rate - 1)) / this.rate), 1);
            }
            left = 2; // go past this point
          }
          m = Math.min(m, Math.max(1, Math.floor(left)));
        }
      } else if (this.jump && !this.fade) { const by = this.jump.by; this.jump = null; this.pos += by; this.cutTo(this.x + by, step); continue; }
      else if (lock && !this.fade && Math.abs(this.x - this.pos) > 0.01 * sampleRate) this.cutTo(this.seam(this.x, this.pos), 1);
      const f = this.fade; if (f) m = Math.min(m, f.len - f.n);
      if (f) { const w = f.n / f.len; const dw = 1 / f.len; this.add(this.x, step, i, i + m, w, dw); this.add(f.x, f.step, i, i + m, 1 - w, -dw); f.x += m * f.step; f.n += m; if (f.n >= f.len) this.fade = null; } else this.add(this.x, step, i, i + m, 1, 0);
      this.x += m * step; this.pos += m * this.rate; i += m;
      if (!lock && !this.fade) { if (this.rate === 1 && !Number.isInteger(this.x)) { const r = Math.round(this.x); this.cutTo(r, 1, 64); this.pos = r; } else if (Math.abs(this.x - this.pos) < 0.6) this.pos = this.x; }
    }
  }

  /** Back to the untouched track, over this block. */
  unbend(n) {
    const { L, R } = this; for (let i = 0; i < n; i++) { L[i] *= 1 - i / n; R[i] *= 1 - i / n; }
    const x = Math.round(this.pos - n * this.rate); const step = this.lock ? 1 : this.rate;
    this.add(x, step, 0, n, 0, 1 / n); this.x = x + n * step; this.soft = false; this.pitch = 0; this.straight = false;
  }

  /** Overlapping grains, each placed where the sound lines up (WSOLA): any key, any speed. */
  fillGrains(n) {
    const pitch = 2 ** (this.pitch / 12); const { L, R } = this;
    for (let i = 0; i < n; i++) {
      for (const g of this.grains) {
        const w = HANN[g.n]; const x = g.start + g.n * pitch; L[i] += this.read(0, x) * w; R[i] += this.read(1, x) * w;
        if (++g.n >= GRAIN) { g.n = 0; g.start = this.alignedStart(g === this.grains[0] ? this.grains[1] : this.grains[0], this.pos, pitch); }
      }
      this.pos += this.rate;
    }
    if (this.jump) { this.pos += this.jump.by; this.jump = null; }
    this.x = Math.round(this.pos);
  }
  alignedStart(other, target, speed) {
    const half = GRAIN / 2; const ref = this.ref; const base = other.start + other.n * speed;
    for (let k = 0, j = 0; k < half; k += WSOLA_STEP, j++) ref[j] = this.mono(base + k * speed);
    const score = (d) => { let c = 0; let e = 1e-9; for (let k = 0, j = 0; k < half; k += WSOLA_STEP, j++) { const v = this.mono(target + d + k * speed); c += ref[j] * v; e += v * v; } return c / Math.sqrt(e); };
    let best = 0; let top = -Infinity;
    for (let d = -WSOLA_SEARCH; d <= WSOLA_SEARCH; d += 16) { const s = score(d); if (s > top) { top = s; best = d; } }
    const c = best; for (let d = c - 15; d <= c + 15; d++) { const s = score(d); if (s > top) { top = s; best = d; } }
    return Math.max(0, target + best);
  }

  /** EQ, high-pass, echo and fader on L, R; the values glide from the last block's to this one's. */
  shape(n) {
    const { L, R, p, was } = this;
    const flat = p.low > 0.999 && p.mid > 0.999 && p.high > 0.999 && was.low > 0.999 && was.mid > 0.999 && was.high > 0.999;
    if (!flat || this.eqOn > 0) {
      const { s1, s2 } = this; const mix1 = flat ? Math.max(0, this.eqOn - n / 512) : Math.min(1, this.eqOn + n / 512); const mix0 = this.eqOn;
      for (let i = 0; i < n; i++) {
        const k = i / n; const gl = was.low + (p.low - was.low) * k; const gm = was.mid + (p.mid - was.mid) * k; const gh = was.high + (p.high - was.high) * k; const w = mix0 + (mix1 - mix0) * k;
        for (let c = 0; c < 2; c++) {
          const x = c ? R[i] : L[i]; const o = c * 8;
          const lo = biquad(s1.lo, s1.z, o + 2, biquad(s1.lo, s1.z, o, x)); const up = biquad(s1.hi, s1.z, o + 6, biquad(s1.hi, s1.z, o + 4, x));
          const mi = biquad(s2.lo, s2.z, o + 2, biquad(s2.lo, s2.z, o, up)); const hi = biquad(s2.hi, s2.z, o + 6, biquad(s2.hi, s2.z, o + 4, up));
          const y = lo * gl + mi * gm + hi * gh; const v = x + (y - x) * w; if (c) R[i] = v; else L[i] = v;
        }
      }
      this.eqOn = mix1; if (!mix1) { s1.reset(); s2.reset(); }
    }
    if (p.hp > 0.001 || was.hp > 0.001) { // from 30 Hz (nothing) up to 6 kHz
      const c = butter('high', 30 * 2 ** (p.hp * 7.6)); const z = this.hpz; if (!this.hpOn) { z.fill(0); this.hpOn = true; }
      for (let i = 0; i < n; i++) { L[i] = biquad(c, z, 0, L[i]); R[i] = biquad(c, z, 2, R[i]); }
    } else this.hpOn = false;
    if (p.echo > 0.001 || was.echo > 0.001) { this.ecL ??= new Float32Array(131072); this.ecR ??= new Float32Array(131072); this.ecLive = sampleRate * 6; }
    const g0 = Math.sin((Math.max(0, Math.min(1, was.gain)) * Math.PI) / 2) * this.trim; const g1 = Math.sin((Math.max(0, Math.min(1, p.gain)) * Math.PI) / 2) * this.trim;
    if (this.ecLive > 0) {
      const { ecL, ecR } = this; const M = ecL.length - 1; const T = Math.min(M - 1, Math.max(64, Math.round(this.ecTime)));
      for (let i = 0; i < n; i++) {
        const k = i / n; const s = (was.echo + (p.echo - was.echo) * k) * this.trim; const a = this.ecW & M; const b = (this.ecW - T) & M; const el = ecL[b]; const er = ecR[b]; const g = g0 + (g1 - g0) * k;
        const l = L[i] * s + er * 0.58; const r = R[i] * s + el * 0.58; // each repeat changes side, without its bass
        this.ecHpL += 0.045 * (l - this.ecHpL); this.ecHpR += 0.045 * (r - this.ecHpR); ecL[a] = l - this.ecHpL; ecR[a] = r - this.ecHpR; this.ecW++;
        L[i] = L[i] * g + el * 0.8; R[i] = R[i] * g + er * 0.8;
      }
      this.ecLive -= n; if (this.ecLive <= 0) { ecL.fill(0); ecR.fill(0); }
    } else for (let i = 0; i < n; i++) { const g = g0 + ((g1 - g0) * i) / n; L[i] *= g; R[i] *= g; }
    Object.assign(was, p); for (const k in this.layers) { const A = this.layers[k]; if (A.out) delete this.layers[k]; else A.was = A.gain; }
  }
}

const HANN = new Float32Array(GRAIN); for (let i = 0; i < GRAIN; i++) HANN[i] = Math.sin((Math.PI * i) / GRAIN) ** 2;

/** A curve [[beat, value], …] at beat x. */
function curveAt(c, x) {
  if (x <= c[0][0]) return c[0][1];
  for (let i = 1; i < c.length; i++) if (x < c[i][0]) { const [a, u] = c[i - 1]; const [b, v] = c[i]; return u + ((v - u) * (x - a)) / (b - a); }
  return c[c.length - 1][1];
}

class DjProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.decks = [new Deck(), new Deck()];
    // the transition: {id, a, b (decks), lineA, lineB, beatA, beatB (frames), x0, x1 (beats from the line), curves: {a, b},
    // free (each at its own speed), soft (B's voice alone, in grains), pitch (semitones for it), straight (beat where it ends)}
    this.mix = null;
    this.frame = 0; this.sinceReport = 0;
    this.dl = new Float32Array(LOOK * SUB + 128); this.dr = new Float32Array(LOOK * SUB + 128); this.dw = 0; this.peaks = new Float32Array(LOOK).fill(1); this.lim = 1; this.low = 1;
    this.port.onmessage = (e) => this.onMessage(e.data);
  }

  onMessage(m) {
    const d = this.decks[m.deck];
    const layer = (L, was) => ({ data: new Int16Array(L.data), frames: L.frames, offset: L.offset ?? 0, gain: L.gain ?? 1, was: was ?? L.gain ?? 1 });
    const inMix = this.mix && (this.mix.a === m.deck || this.mix.b === m.deck);
    switch (m.type) {
      case 'load':
        if (inMix) this.mix = null;
        d.reset(); for (const [k, L] of Object.entries(m.layers)) d.layers[k] = layer(L);
        d.length = m.length; d.rate = m.rate ?? 1; d.pitch = m.pitch ?? 0; d.trim = m.trim ?? 1; d.beat = m.beat ?? 0; d.line = m.line ?? 0; Object.assign(d.p, m.params ?? {}); Object.assign(d.was, d.p); d.place(m.pos ?? 0);
        this.port.postMessage({ type: 'loaded', deck: m.deck, id: m.id }); break;
      case 'layers': // the stems in place of the whole track (the same sound: nothing is heard)
        for (const k in d.layers) if (!m.layers[k]) { d.layers[k].gain = 0; d.layers[k].out = true; }
        for (const [k, L] of Object.entries(m.layers)) d.layers[k] = layer(L, 0);
        if (!d.playing) for (const k in d.layers) if (d.layers[k].out) delete d.layers[k]; else d.layers[k].was = d.layers[k].gain;
        break;
      case 'play': if (m.pos != null) d.place(m.pos); d.was.gain = 0; d.playing = true; break;
      case 'stop': if (inMix) this.mix = null; d.reset(); break;
      case 'set': if (m.param in d.p) d.p[m.param] = m.value; else if (d.layers[m.param]) d.layers[m.param].gain = m.value; break;
      case 'jump': d.jump = { by: Math.round(m.by) }; break; // whole beats (in frames), on the next beat
      case 'mix': if (!this.mix?.started) this.mix = { ...m, started: false }; break; // one that plays is never cut short
      case 'cancel': if (this.mix?.id === m.id && !this.mix.started) this.mix = null; break;
    }
  }

  /** The transition over this block: B starts on its very sample, the curves move, both tracks stay locked. */
  runMix(n) {
    const m = this.mix; const A = this.decks[m.a]; const B = this.decks[m.b];
    if (!A.playing) return 0;
    const x = (A.pos - m.lineA) / m.beatA; const x1 = x + (n * A.rate) / m.beatA; let startAt = 0;
    if (!m.started) {
      if (x1 < m.x0) return 0;
      m.started = true; startAt = Math.max(0, Math.min(n - 1, Math.round(((m.x0 - x) * m.beatA) / A.rate)));
      B.rate = m.free ? 1 : (A.rate * m.beatB) / m.beatA; B.lock = Math.abs(B.rate - 1) > LOCK_FROM; B.beat = m.beatB; B.line = m.lineB; B.glide = null;
      B.pitch = m.pitch ?? B.pitch; B.soft = !!m.soft; B.straight = false;
      B.place(m.lineB + (m.free ? m.x0 : x + (startAt * A.rate) / m.beatA) * m.beatB);
      for (const k in m.curves.b) { if (!m.curves.b[k].length) continue; const v = curveAt(m.curves.b[k], x); if (k in B.p) { B.p[k] = v; B.was[k] = v; } else if (B.layers[k]) { B.layers[k].gain = v; B.layers[k].was = v; } }
      B.playing = true; A.ecTime = (0.75 * m.beatA) / A.rate; this.port.postMessage({ type: 'fired', id: m.id, t: currentTime });
    } else if (!m.free) B.rate = (A.rate * m.beatB) / m.beatA;
    for (const [d, c] of [[A, m.curves.a], [B, m.curves.b]]) for (const k in c) { if (!c[k].length) continue; const v = curveAt(c[k], x1); if (k in d.p) d.p[k] = v; else if (d.layers[k] && !d.layers[k].out) d.layers[k].gain = v; }
    if (m.straight != null && x1 >= m.straight && (B.soft || B.pitch)) B.straight = true; // its own music comes in: untouched from here
    if (x1 >= m.x1) { // over: A is out, B goes back to its own tempo little by little
      A.playing = false; this.mix = null; if (!m.free && Math.abs(B.rate - 1) > 1e-5) B.glide = { to: 1, step: (1 - B.rate) / ((GLIDE * m.beatB) / 128) };
      this.port.postMessage({ type: 'mixed', id: m.id, t: currentTime });
    }
    return startAt;
  }

  process(_in, outputs) {
    const out = outputs[0]; const L = out[0]; const R = out[1] ?? out[0]; const n = L.length;
    for (const d of this.decks) if (d.glide && d.playing) { const g = d.glide; d.rate += g.step; if ((g.step >= 0 && d.rate >= g.to) || (g.step < 0 && d.rate <= g.to)) { d.rate = g.to; d.glide = null; } }
    const mixing = this.mix; const from = mixing ? this.runMix(n) : 0; L.fill(0); if (R !== L) R.fill(0);
    for (let i = 0; i < 2; i++) {
      const d = this.decks[i]; const late = mixing && mixing.b === i ? from : 0; const live = d.playing || (mixing && mixing.a === i && !this.mix);
      if (live) {
        d.fill(n - late); if (late) { d.L.copyWithin(late, 0, n - late); d.R.copyWithin(late, 0, n - late); d.L.fill(0, 0, late); d.R.fill(0, 0, late); }
        if (d.playing && d.pos >= d.length && !(this.mix && this.mix.a === i)) { d.playing = false; this.port.postMessage({ type: 'ended', deck: i }); }
      } else if (d.ecLive > 0) { d.L.fill(0); d.R.fill(0); } else continue;
      d.shape(n);
      for (let k = 0; k < n; k++) { L[k] += d.L[k]; if (R !== L) R[k] += d.R[k]; }
      const tap = outputs[i + 1]; if (tap?.length) { tap[0].set(d.L); tap[1].set(d.R); } // tests only: each deck alone
    }
    this.limit(L, R, n);
    this.frame += n; this.sinceReport += n;
    if (this.sinceReport >= 2048) {
      this.sinceReport = 0; const m = this.mix; const A = m && this.decks[m.a];
      this.port.postMessage({ type: 'pos', t: currentTime, x: m && A ? (A.pos - m.lineA) / m.beatA : null, limit: this.low, decks: this.decks.map((d) => ({ pos: d.pos, playing: d.playing, rate: d.rate, gain: d.p.gain })) }); this.low = 1;
    }
    return true;
  }

  /** Never over the ceiling: the gain is already down when a peak arrives, and comes back slowly. */
  limit(L, R, n) {
    const size = this.dl.length;
    for (let s = 0; s < n; s += SUB) {
      let p = 0; for (let i = s; i < s + SUB; i++) p = Math.max(p, Math.abs(L[i]), Math.abs(R[i]));
      this.peaks.copyWithin(0, 1); this.peaks[LOOK - 1] = p > CEILING ? CEILING / p : 1;
      const g0 = this.lim; let g1 = g0 + (1 - g0) * 0.006; for (let j = 0; j < LOOK; j++) if (this.peaks[j] < 1) g1 = Math.min(g1, g0 + (this.peaks[j] - g0) / (j + 1), j === 0 ? this.peaks[0] : 1);
      for (let i = 0; i < SUB; i++) {
        const w = this.dw; const r = (w + size - LOOK * SUB) % size; const g = g0 + ((g1 - g0) * i) / SUB; const l = L[s + i]; const q = R[s + i];
        L[s + i] = this.dl[r] * g; if (R !== L) R[s + i] = this.dr[r] * g; this.dl[w] = l; this.dr[w] = q; this.dw = (w + 1) % size;
      }
      this.lim = g1; this.low = Math.min(this.low, g1);
    }
  }
}

registerProcessor('dj-processor', DjProcessor);
