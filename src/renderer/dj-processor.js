// The DJ's two decks, in the audio thread. Each deck plays layers of one track (the whole track, or its
// instrumental and its vocals from the stems), all on the same clock: tempo changed without touching the
// key (Master Tempo) and key shifted in semitones (KEY SYNC) with two overlapping grains placed where
// the sound lines up (WSOLA, as in Reboxed), a bass cut (bass swap) and a high-pass sweep (filter).
// A deck can start on the very sample where the other one reaches a point (its exit): beats line up.
// Messages (port): load, play, when (start of a transition), move (a gain moves), set, stop, drop.
const GRAIN = 2048;
const WSOLA_SEARCH = 512;
const WSOLA_STEP = 8;
const SCALE = 1 / 32768;

class Deck {
  constructor() { this.reset(); this.window = null; this.ref = new Float32Array(GRAIN / 2 / WSOLA_STEP); }
  reset() {
    this.layers = {}; // name -> {data: Int16Array (stereo interleaved), frames, offset, gain}
    this.length = 0; this.pos = 0; this.playing = false; this.startAt = 0;
    this.follow = null; // {deck, ratio}: during a blend, this deck keeps the other one's tempo
    this.rate = 1; this.pitch = 0; this.stretch = false;
    this.p = { gain: 1, bass: 1, hp: 0 };
    this.moves = []; // {param, from, to, start, end} in frames of the audio clock
    this.lowL = 0; this.lowR = 0; this.hpL = 0; this.hpR = 0; this.hp2L = 0; this.hp2R = 0;
    this.grains = [{ start: 0, n: 0 }, { start: 0, n: GRAIN / 2 }];
  }
  read(ch, x) {
    let s = 0;
    for (const k in this.layers) {
      const L = this.layers[k];
      if (L.gain < 1e-4) continue;
      const y = x + L.offset; const i = Math.floor(y);
      if (i < 0 || i + 1 >= L.frames) continue;
      const f = y - i; const d = L.data; const a = d[2 * i + ch];
      s += L.gain * (a + (d[2 * (i + 1) + ch] - a) * f);
    }
    return s * SCALE;
  }
  mono(x) { return this.read(0, x) + this.read(1, x); }
  resetGrains() { this.grains[0] = { start: this.pos, n: 0 }; this.grains[1] = { start: this.pos, n: GRAIN / 2 }; }
  alignedStart(other, target, speed) {
    const half = GRAIN / 2; const ref = this.ref;
    const base = other.start + other.n * speed;
    for (let k = 0, j = 0; k < half; k += WSOLA_STEP, j++) ref[j] = this.mono(base + k * speed);
    const score = (d) => {
      let c = 0; let e = 1e-9;
      for (let k = 0, j = 0; k < half; k += WSOLA_STEP, j++) { const v = this.mono(target + d + k * speed); c += ref[j] * v; e += v * v; }
      return c / Math.sqrt(e);
    };
    let best = 0; let bestScore = -Infinity;
    for (let d = -WSOLA_SEARCH; d <= WSOLA_SEARCH; d += 16) { const sc = score(d); if (sc > bestScore) { bestScore = sc; best = d; } }
    const coarse = best;
    for (let d = coarse - 15; d <= coarse + 15; d++) { const sc = score(d); if (sc > bestScore) { bestScore = sc; best = d; } }
    return Math.max(0, target + best);
  }
}

class DjProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.decks = [new Deck(), new Deck()];
    this.window = new Float32Array(GRAIN);
    for (let i = 0; i < GRAIN; i++) this.window[i] = Math.sin((Math.PI * i) / GRAIN) ** 2;
    this.watches = []; // {id, deck, pos, start: {deck, pos}, moves: [{deck, param, to, at, dur}]}
    this.frame = 0; this.sinceReport = 0;
    this.lowK = 1 - Math.exp((-2 * Math.PI * 220) / sampleRate);
    this.port.onmessage = (e) => this.onMessage(e.data);
  }

  onMessage(m) {
    const d = this.decks[m.deck];
    switch (m.type) {
      case 'load': {
        d.reset();
        for (const [k, L] of Object.entries(m.layers)) d.layers[k] = { data: new Int16Array(L.data), frames: L.frames, offset: L.offset ?? 0, gain: L.gain ?? 1 };
        d.length = m.length; d.pos = m.pos ?? 0; d.rate = m.rate ?? 1; d.pitch = m.pitch ?? 0;
        Object.assign(d.p, m.params ?? {});
        d.stretch = Math.abs(d.rate - 1) > 1e-4 || d.pitch !== 0; d.resetGrains();
        this.port.postMessage({ type: 'loaded', deck: m.deck, id: m.id });
        break;
      }
      case 'layers': // more layers on a deck (e.g. the stems of the track playing), same clock
        for (const [k, L] of Object.entries(m.layers)) d.layers[k] = { data: new Int16Array(L.data), frames: L.frames, offset: L.offset ?? 0, gain: L.gain ?? 0 };
        break;
      case 'drop': for (const k of m.names) delete d.layers[k]; break;
      case 'play': d.playing = true; if (m.pos != null) { d.pos = m.pos; d.resetGrains(); } break;
      case 'pause': d.playing = false; break;
      case 'stop': d.reset(); for (const o of this.decks) if (o.follow?.deck === m.deck) o.follow = null; break;
      case 'set':
        if (m.param === 'rate') { d.rate = m.value; if (Math.abs(m.value - 1) > 1e-4) d.stretch = true; } else if (m.param === 'pitch') { d.pitch = m.value; if (m.value) d.stretch = true; d.resetGrains(); } else this.setParam(d, m.param, m.value);
        break;
      case 'move': this.addMove(m.deck, m, this.frame); break;
      case 'when': this.watches.push(m); break;
      case 'cancel': this.watches = this.watches.filter((w) => w.id !== m.id); break;
      case 'seek': d.pos = m.pos; d.resetGrains(); break;
    }
  }

  getParam(d, k) { return k in d.p ? d.p[k] : (d.layers[k]?.gain ?? 0); }
  setParam(d, k, v) { if (k in d.p) d.p[k] = v; else if (d.layers[k]) d.layers[k].gain = v; }
  addMove(deck, m, base) {
    const d = this.decks[deck];
    const start = base + Math.round((m.at ?? 0) * sampleRate);
    const end = start + Math.max(1, Math.round((m.dur ?? 0) * sampleRate));
    d.moves = d.moves.filter((x) => x.param !== m.param || x.end <= start);
    d.moves.push({ param: m.param, from: null, to: m.to, start, end });
  }

  runMoves(d, frame) {
    if (!d.moves.length) return;
    for (const x of d.moves) {
      if (frame < x.start) continue;
      if (x.from == null) x.from = x.param === 'rate' ? d.rate : this.getParam(d, x.param);
      const k = Math.min(1, (frame - x.start) / (x.end - x.start));
      const v = x.from + (x.to - x.from) * k;
      if (x.param === 'rate') { d.rate = v; if (Math.abs(v - 1) > 1e-4) d.stretch = true; } else this.setParam(d, x.param, v);
    }
    d.moves = d.moves.filter((x) => frame < x.end);
  }

  /** A transition starts: the other deck starts, the moves are counted from this frame. */
  fire(w, frame, di = 0, n = 128) {
    if (w.start) {
      // start on that very sample: a deck already processed in this block catches up at the next one
      const b = this.decks[w.start.deck];
      // its tempo: the outgoing deck's tempo now (it may have moved since the plan) times the tempo ratio
      if (w.start.ratio) { b.follow = { deck: w.deck, ratio: w.start.ratio }; b.rate = this.decks[w.deck].rate * w.start.ratio; if (Math.abs(b.rate - 1) > 1e-4) b.stretch = true; }
      if (w.start.deck < di) { b.pos = w.start.pos + (this.frame + n - frame) * b.rate; b.startAt = 0; } else { b.pos = w.start.pos; b.startAt = frame; }
      b.resetGrains(); b.playing = true;
    }
    for (const m of w.moves ?? []) this.addMove(m.deck, m, frame);
    this.port.postMessage({ type: 'fired', id: w.id, t: currentTime, frame });
  }

  process(_in, outputs) {
    const out = outputs[0]; const L = out[0]; const R = out[1] ?? out[0];
    const n = L.length;
    L.fill(0); if (R !== L) R.fill(0);
    for (const d of this.decks) this.runMoves(d, this.frame);
    // a deck that came in keeps the outgoing deck's tempo (even while that one glides) until it stops
    for (const d of this.decks) if (d.follow) { const a = this.decks[d.follow.deck]; if (a.playing) { d.rate = a.rate * d.follow.ratio; if (Math.abs(d.rate - 1) > 1e-4) d.stretch = true; } }
    for (let di = 0; di < 2; di++) {
      const d = this.decks[di];
      if (!d.playing) continue;
      const pitch = 2 ** (d.pitch / 12);
      const hpOn = d.p.hp > 0.001;
      const hpK = hpOn ? 1 - Math.exp((-2 * Math.PI * (30 * 2 ** (d.p.hp * 9))) / sampleRate) : 0;
      for (let i = 0; i < n; i++) {
        if (this.frame + i < d.startAt) continue;
        let l = 0; let r = 0;
        if (d.stretch) {
          for (const g of d.grains) {
            const w = this.window[g.n]; const x = g.start + g.n * pitch;
            l += d.read(0, x) * w; r += d.read(1, x) * w;
            g.n++;
            if (g.n >= GRAIN) { g.n = 0; g.start = d.alignedStart(g === d.grains[0] ? d.grains[1] : d.grains[0], d.pos, pitch); }
          }
        } else { l = d.read(0, d.pos); r = d.read(1, d.pos); }
        // bass cut: take away the lows (one pole at 220 Hz)
        d.lowL += this.lowK * (l - d.lowL); d.lowR += this.lowK * (r - d.lowR);
        if (d.p.bass < 0.999) { l -= (1 - d.p.bass) * d.lowL; r -= (1 - d.p.bass) * d.lowR; }
        // high-pass sweep: two poles
        if (hpOn) {
          d.hpL += hpK * (l - d.hpL); d.hpR += hpK * (r - d.hpR); l -= d.hpL; r -= d.hpR;
          d.hp2L += hpK * (l - d.hp2L); d.hp2R += hpK * (r - d.hp2R); l -= d.hp2L; r -= d.hp2R;
        }
        L[i] += l * d.p.gain; if (R !== L) R[i] += r * d.p.gain;
        const before = d.pos;
        d.pos += d.rate;
        // a transition waiting for this deck to reach a point
        for (let k = 0; k < this.watches.length; k++) {
          const w = this.watches[k];
          if (w.deck === di && before < w.pos && d.pos >= w.pos) { this.watches.splice(k--, 1); this.fire(w, this.frame + i + 1, di, n); }
        }
        if (d.pos >= d.length - 1) { d.playing = false; this.port.postMessage({ type: 'ended', deck: di }); break; }
      }
    }
    this.frame += n;
    this.sinceReport += n;
    if (this.sinceReport >= 2048) {
      this.sinceReport = 0;
      this.port.postMessage({ type: 'pos', t: currentTime, decks: this.decks.map((d) => ({ pos: d.pos, playing: d.playing, rate: d.rate, gain: d.p.gain })) });
    }
    return true;
  }
}

registerProcessor('dj-processor', DjProcessor);
