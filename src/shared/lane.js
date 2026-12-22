// The sound of one lane of a mashup: its clips one after the other, and the actions that take the sound
// elsewhere in time (roll, reverse, vinyl stop), on the lane, on its track or on the master. Any stretch of
// the timeline can be asked for, in any order: the same samples come out, whatever the size of the pieces.
// What changes levels and tone is done by the audio graph afterwards. Pure: tested without a sound card.
import { ACTIONS } from './actions.js';
import { laneOf, MASTER } from './project.js';

const S = (ms) => Math.round(ms * 44.1);
/** Two clips meet a little before the line, so the hit that falls on it is whole and the next one of the clip that leaves is not heard. */
const LEAD = S(10); const TAIL = S(3);
/** Actions that move the sound start a little before their beat, for the same reason. */
const PRE = S(4); const CROSS = S(3);

const ease = (k, n) => 0.5 - 0.5 * Math.cos(Math.PI * (k + 0.5) / n);
const db = (x) => 10 ** (x / 20);

/** What a clip needs to be heard: the same stem at the same tempo and pitch is made once. */
export const soundKey = (c, bpm) => `${c.track}|${c.part}|${bpm}|${c.pitch}`;

export class Lane {
  /** sound(clip) → {pcm, start, spb}: its stem brought to the tempo and the key of the mashup (null: not ready). */
  constructor(project, lane, sound, rate = 44100) {
    const spb = (60 / project.bpm) * rate; const [ref] = lane.split(':'); this.lane = lane; this.missing = 0;
    const clips = project.clips.filter((c) => laneOf(c) === lane && !c.mute).sort((a, b) => a.at - b.at); this.clips = [];
    for (const c of clips) {
      const s = sound(c); if (!s) { this.missing++; continue; }
      const gain = db(c.gain) / 32768; const a = Math.round(c.at * spb); const z = Math.round((c.at + c.len) * spb);
      this.clips.push({ pcm: s.pcm, a, z, d: Math.round((c.from - c.at - s.start) * spb), gain, up: Math.round(c.fadeIn * spb), down: Math.round(c.fadeOut * spb), joinL: false, joinR: false });
    }
    // two pieces of the same sound that follow each other are one: nothing to hear between them
    for (let i = 1; i < this.clips.length; i++) { const p = this.clips[i - 1]; const c = this.clips[i]; if (p.pcm === c.pcm && Math.abs(p.z - c.a) <= 2 && Math.abs(p.d - c.d) <= 1 && p.gain === c.gain && !p.down && !c.up) { c.d = p.d; p.z = c.a; p.joinR = true; c.joinL = true; } }
    const moves = (l) => project.actions.filter((x) => x.lane === l && ACTIONS[x.type].kind === 'time').sort((x, y) => x.at - y.at)
      .map((x) => { const a = Math.round(x.at * spb) - PRE; return { type: x.type, a, len: Math.round((x.at + x.len) * spb) - PRE - a, step: (x.value ?? 0) * spb }; });
    // what the master does is done to the sound of the track, itself done to the sound of the lane
    this.stages = [null, moves(lane), moves(ref), moves(MASTER)];
  }
  get empty() { return !this.clips.length; }

  /** Samples [n0, n1) of the timeline: [left, right], or null when nothing plays there. */
  read(n0, n1, stage = this.stages.length - 1) {
    while (stage > 0 && !this.stages[stage].some((m) => m.a < n1 && m.a + m.len + CROSS > n0)) stage--;
    return stage ? this.moved(n0, n1, stage) : this.plain(n0, n1);
  }

  plain(n0, n1) {
    let out = null;
    for (const c of this.clips) {
      const from = c.joinL ? c.a : c.a - LEAD; const to = c.joinR ? c.z : c.z - TAIL; const a = Math.max(n0, from); const b = Math.min(n1, to); if (b <= a) continue;
      out ??= [new Float32Array(n1 - n0), new Float32Array(n1 - n0)]; const [L, R] = out; const { pcm, d } = c; const frames = pcm.length >> 1;
      const whole = Math.max(c.joinL ? c.a : c.a - TAIL, c.a + c.up); const leaves = Math.min(c.joinR ? c.z : c.z - LEAD, c.z - c.down);
      for (let n = Math.max(a, -d), end = Math.min(b, frames - d); n < end; n++) {
        let g = c.gain;
        if (n < whole) {
          if (!c.joinL && n < c.a - TAIL) g *= ease(n - (c.a - LEAD), LEAD - TAIL);
          if (c.up) g *= n <= c.a ? 0 : Math.sin(Math.PI / 2 * Math.min(1, (n - c.a) / c.up));
        }
        if (n >= leaves) {
          if (!c.joinR && n >= c.z - LEAD) g *= 1 - ease(n - (c.z - LEAD), LEAD - TAIL);
          if (c.down) g *= Math.sin(Math.PI / 2 * Math.max(0, Math.min(1, (c.z - LEAD - n) / Math.max(1, c.down - LEAD))));
        }
        const s = (n + d) * 2; L[n - n0] += pcm[s] * g; R[n - n0] += pcm[s + 1] * g;
      }
    }
    return out;
  }

  moved(n0, n1, stage) {
    const L = new Float32Array(n1 - n0); const R = new Float32Array(n1 - n0); const list = this.stages[stage]; let heard = false;
    const put = (at, src, from = 0, len = src ? src[0].length : 0) => { if (!src) return; heard = true; L.set(src[0].subarray(from, from + len), at - n0); R.set(src[1].subarray(from, from + len), at - n0); };
    const blend = (at, len, src, fresh) => { // src leaves while what is there comes in (or the other way round)
      for (let k = 0; k < len; k++) { const n = at + k; if (n < n0 || n >= n1) continue; const w = ease(k, len); const i = n - n0; const l = src ? src[0][k] : 0; const r = src ? src[1][k] : 0; L[i] = fresh ? L[i] * (1 - w) + l * w : L[i] * w + l * (1 - w); R[i] = fresh ? R[i] * (1 - w) + r * w : R[i] * w + r * (1 - w); }
      if (src) heard = true;
    };
    let n = n0;
    for (const m of list) {
      const end = m.a + m.len; if (end <= n0) continue; if (m.a >= n1) break;
      if (m.a > n) put(n, this.read(n, Math.min(n1, m.a), stage - 1));
      const a = Math.max(n0, m.a); const b = Math.min(n1, end); put(a, this.alt(m, a - m.a, b - m.a, stage)); n = b;
    }
    if (n < n1) put(n, this.read(n, n1, stage - 1));
    for (const m of list) {
      const end = m.a + m.len;
      if (m.type === 'reverse' && m.a < n1 && m.a + CROSS > n0) blend(m.a, CROSS, this.read(m.a, m.a + CROSS, stage - 1));
      if (end < n1 && end + CROSS > n0) blend(end, CROSS, this.alt(m, m.len, m.len + CROSS, stage));
    }
    return heard ? [L, R] : null;
  }

  /** What an action plays from x0 to x1 (samples from its start). */
  alt(m, x0, x1, stage) {
    const len = x1 - x0; if (len <= 0) return null; const below = (a, b) => this.read(a, b, stage - 1);
    if (m.type === 'reverse') {
      const src = below(m.a + m.len - x1, m.a + m.len - x0); if (!src) return null; src[0].reverse(); src[1].reverse(); return src;
    }
    if (m.type === 'brake') { // the speed goes down to nothing, and so does the level at the very end
      const pos = (x) => (x >= m.len ? m.len / 2 : x - (x * x) / (2 * m.len)); const from = Math.floor(pos(x0)) - 1; const src = below(m.a + from, m.a + Math.ceil(pos(x1)) + 3); if (!src) return null;
      const out = [new Float32Array(len), new Float32Array(len)]; const soft = m.len * 0.8;
      for (let i = 0; i < len; i++) {
        const x = x0 + i; if (x >= m.len) break; const p = pos(x) - from; const k = Math.floor(p); const f = p - k; const g = x < soft ? 1 : Math.cos(Math.PI / 2 * (x - soft) / (m.len - soft));
        for (let c = 0; c < 2; c++) { const s = src[c]; const y0 = s[k - 1] ?? 0; const y1 = s[k] ?? 0; const y2 = s[k + 1] ?? 0; const y3 = s[k + 2] ?? 0; out[c][i] = g * (y1 + 0.5 * f * (y2 - y0 + f * (2 * y0 - 5 * y1 + 4 * y2 - y3 + f * (3 * (y1 - y2) + y3 - y0)))); }
      }
      return out;
    }
    // roll: the first piece again and again
    const k0 = Math.floor(x0 / m.step + 1e-9); const k1 = Math.floor((x1 - 1) / m.step + 1e-9); const size = Math.ceil(m.step) + 1; const src = below(m.a, m.a + size + CROSS); if (!src) return null;
    const out = [new Float32Array(len), new Float32Array(len)];
    for (let k = k0; k <= k1; k++) {
      const at = Math.round(k * m.step); const next = Math.round((k + 1) * m.step); const last = at - Math.round((k - 1) * m.step);
      for (let x = Math.max(x0, at); x < Math.min(x1, next); x++) {
        const i = x - at; const w = k > 0 && i < CROSS ? ease(i, CROSS) : 1;
        for (let c = 0; c < 2; c++) out[c][x - x0] = src[c][i] * w + (w < 1 ? src[c][last + i] * (1 - w) : 0);
      }
    }
    return out;
  }
}
