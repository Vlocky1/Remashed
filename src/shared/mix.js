// How to go from one track to the next, the way a DJ does it: on the blocks of 32 beats. One line of
// the outgoing track (where a part ends) meets one line of the incoming track (where a part starts, its
// drop most of the time): the bass changes hands there. Every pair of lines and every kind of transition
// is tried on paper, beat by beat (how loud, two kicks or two voices at once, a hole), and the best one
// is played. A transition is only data: curves over the beats around the line, which the audio thread
// follows on the outgoing track's own position (so a jump in the track moves nothing).
import { compatibleKeys } from './keys.js';
import { singing } from './remash.js';
import { twice } from './study.js';

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const r3 = (x) => Math.round(x * 1000) / 1000;
const plain = (s) => String(s ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

// ---- kinds of music: how long two tracks may play together, how much of a kick is above the bass ------
const HARD = /hardstyle|raw|hardcore|frenchcore|uptempo|gabber|terror|frapcore|speedcore|happy ?core|krach|hard ?dance|jump/;
const TECHNO = /techno|schranz|tech ?trance|hardtech|hard ?te[ck]|te[kc]no|tribe|acid|trance|psy|industrial|drum ?(and|&|n) ?bass|dnb/;
const HOUSE = /house|disco|garage|edm|dance|electro|bounce|club/;
const SONG = /rap|hip ?hop|pop|vari[e]te|rock|chanson|r ?(n|&) ?b|soul|funk|reggae|drill|trap|metal|latin|jazz|folk/;
/** hard | techno | house | song: from the genre, else from the sound (a kick on every beat, the tempo). */
export function family(t, s) {
  const g = plain(t?.genre);
  if (HARD.test(g)) return 'hard';
  if (TECHNO.test(g)) return 'techno';
  if (HOUSE.test(g)) return 'house';
  if (SONG.test(g)) return 'song';
  if (s && steadyKick(s) < 0.6) return 'song';
  const bpm = s?.bpm ?? t?.bpm; return bpm >= 165 ? 'hard' : bpm >= 134 ? 'techno' : 'house';
}
/** Share of the beats of the loud parts that have a kick. */
export function steadyKick(s) { let n = 0; let k = 0; for (const b of s.blocks) if (b.what === 'drop') for (let i = b.k; i < b.k + b.beats; i++) { n++; if (s.profile.kick[i] > 0.45) k++; } return n ? k / n : 0; }
const KICK_MID = { hard: 0.5, techno: 0.28, house: 0.15, song: 0.2 }; // what is left of a kick once its bass is cut

// ---- the transitions: curves [[beat from the line, value], …], straight between points -----------------
// gain: the fader (equal power), low / mid / high: the EQ, hp: a high-pass that opens, echo: a tail in time,
// vox / inst: the stems. free: each track at its own speed.
export const SHAPES = {
  // B's build-up under A's last block; A empties on the last bar, B drops on the line
  drop: (n) => ({ pre: n, post: 0,
    a: { gain: [[-4, 1], [-0.5, 0.35], [0, 0]], low: [[-4.02, 1], [-3.9, 0]], mid: [[-n * 0.6, 1], [-4, 0.75]], hp: [[-4, 0], [0, 0.45]], echo: [[-1.05, 0], [-1, 0.5], [0, 0.5], [0.05, 0]] },
    b: { gain: [[-n, 0], [-n * 0.45, 0.85], [-4, 1]], low: [[-0.06, 0], [0, 1]], mid: [[-n, 0.7], [-4, 1]], high: [[-n, 0.45], [-n * 0.4, 0.8], [-1, 1]] } }),
  // the voice of B alone over A's music, then B's own music takes over on the line
  mashup: (n) => ({ pre: n, post: 0,
    a: { vox: [[-n, 1], [-n + 1, 0]], gain: [[-4, 1], [-0.5, 0.35], [0, 0]], low: [[-4.02, 1], [-3.9, 0]], hp: [[-4, 0], [0, 0.45]], echo: [[-1.05, 0], [-1, 0.5], [0, 0.5], [0.05, 0]] },
    b: { gain: [[-n, 1]], vox: [[-n, 0], [-n + 0.5, 1]], inst: [[-0.04, 0], [0, 1]] } }),
  // A's build-up, but the drop is B's
  swap: () => ({ pre: 0, post: 0,
    a: { gain: [[-0.08, 1], [0, 0]], echo: [[-1.05, 0], [-1, 0.45], [0, 0.45], [0.05, 0]] },
    b: { gain: [[0, 1]] } }),
  // kick over kick: B comes in without bass, the basses change hands on the line, A leaves
  blend: (n, m) => ({ pre: n, post: m,
    a: { gain: [[0, 1], [m * 0.5, 0.75], [m, 0]], low: [[-0.06, 1], [0.06, 0]], mid: [[-n * 0.25, 1], [m * 0.5, 0.55], [m, 0.3]], high: [[-n * 0.25, 1], [0, 0.7], [m * 0.6, 0.3]] },
    b: { gain: [[-n, 0], [-n * 0.4, 0.85], [-1, 1]], low: [[-0.06, 0], [0.06, 1]], mid: [[-n, 0.6], [-n * 0.25, 0.85], [0, 1]], high: [[-n, 0.3], [-n * 0.4, 0.6], [0, 1]] } }),
  // A's part is over: its tail goes away over the start of B's break
  break: (n, m) => ({ pre: n, post: m,
    a: { gain: [[-0.1, 1], [0.1, 0.7], [m, 0]], low: [[-0.1, 1], [0, 0]], hp: [[-0.5, 0], [m, 0.6]], echo: [[-1.05, 0], [-1, 0.55], [0, 0.55], [0.05, 0]] },
    b: { gain: n ? [[-n, 0], [0, 1]] : [[0, 1]], low: n ? [[-0.1, 0], [0, 1]] : [] } }),
  // tempos too far apart: A stops on its line in an echo, B starts at its own speed
  echo: () => ({ pre: 0, post: 0, free: true,
    a: { gain: [[-0.05, 1], [0, 0]], echo: [[-2.05, 0], [-2, 0.6], [0, 0.7], [0.05, 0]] },
    b: { gain: [[0, 1]] } }),
};
/** A curve's value at beat x (`rest` where the curve says nothing). */
export function at(curve, x, rest = 1) {
  if (!curve?.length) return rest;
  if (x <= curve[0][0]) return curve[0][1];
  for (let i = 1; i < curve.length; i++) if (x < curve[i][0]) { const [x0, v0] = curve[i - 1]; const [x1, v1] = curve[i]; return v0 + ((v1 - v0) * (x - x0)) / (x1 - x0); }
  return curve.at(-1)[1];
}
export const fader = (v) => Math.sin((clamp(v, 0, 1) * Math.PI) / 2);

const KINDS = [['drop', 32], ['drop', 16], ['drop', 8], ['swap'], ['blend', 64, 32], ['blend', 32, 32], ['blend', 32, 16], ['blend', 16, 16], ['break', 0, 16], ['break', 0, 8]];
const MASHUPS = [['mashup', 64], ['mashup', 32]];
const TASTE = { // what suits each kind of music
  hard: { drop: 0.42, swap: 0.36, blend: -0.1, break: 0.02, mashup: 0.2 },
  techno: { drop: 0.3, swap: 0.18, blend: 0.34, break: -0.05, mashup: 0.2 },
  house: { drop: 0.26, swap: 0.05, blend: 0.4, break: -0.05, mashup: 0.35 },
  song: { drop: 0.22, swap: 0.1, blend: 0.0, break: 0.2, mashup: 0.4 },
};
// a longer way in is more of a mix, when nothing clashes
const LONG = { hard: { 32: 0.26, 16: 0.18, 8: 0 }, techno: { 64: 0.2, 32: 0.3, 16: 0.16, 8: 0 }, house: { 64: 0.22, 32: 0.3, 16: 0.14, 8: 0 }, song: { 32: 0.12, 16: 0.14, 8: 0.04 } };
const WHY = {
  drop: ['montée sous le dernier bloc, drop sur la ligne', 'Drop sur le bloc'],
  mashup: ['sa voix sur l\'instru, puis sa musique sur la ligne', '✦ Mashup'],
  swap: ['la montée de l\'un, le drop de l\'autre', 'Échange de drop'],
  blend: ['kick sur kick, les basses changent de main sur la ligne', 'Long mix'],
  break: ['fin du bloc, puis le break du suivant', 'Fin de bloc'],
  echo: ['tempos trop éloignés : sortie en écho sur la ligne', 'Écho'],
};
export const kindName = (kind) => WHY[kind]?.[1] ?? null;
/** The closest thing Reboxed's Automix knows, for a set kept in Reboxed. */
export const REBOXED_STYLE = { drop: 'bass_swap', blend: 'bass_swap', swap: 'cut', break: 'filter', echo: 'cut', mashup: 'mashup' };

// ---- the lines --------------------------------------------------------------------------------------
/** Block lines of a track: [{k, at, before, after, i}], `after` null at the end of the music. */
export function linesOf(s) {
  const out = s.blocks.map((b, i) => ({ i, k: b.k, at: b.at, before: s.blocks[i - 1] ?? null, after: b }));
  const z = s.blocks.at(-1); if (z) out.push({ i: s.blocks.length, k: z.k + z.beats, at: z.end, before: z, after: null });
  return out;
}
const isLoud = (b) => b?.what === 'drop';
const hasKick = (b) => b?.what === 'drop' || b?.what === 'groove';
const mean = (a, i, j) => { let x = 0; let n = 0; for (let k = Math.max(0, i); k < Math.min(a.length, j); k++) { x += a[k]; n++; } return n ? x / n : 0; };
/** Beats from k until the lows of what starts there are really in (24 at most): a drop that comes late leaves a hole. */
function lateBy({ low }, k) {
  const ref = 0.75 * ([...low.subarray(k, k + 32)].sort((x, y) => x - y)[Math.floor(Math.min(32, low.length - k) * 0.6)] ?? 0);
  for (let q = 0; q < 24; q++) if (mean(low, k + q, k + q + 4) >= ref) return q;
  return 24;
}
const drops = new WeakMap(); // profile -> the bars where the lows come back at once after a part without: the real drops
function dropBars(p) {
  if (!drops.has(p)) {
    const { low, n } = p; const out = []; const jump = (k) => mean(low, k, k + 4) - mean(low, k - 4, k);
    for (let k = 4; k + 16 <= n; k++) {
      const j = jump(k); if (j < 0.4 || mean(low, k, k + 16) < 0.7 || mean(low, k - 8, k) > 0.5 * mean(low, k, k + 8)) continue;
      if ([-3, -2, -1].some((q) => jump(k + q) >= j) || [1, 2, 3].some((q) => jump(k + q) > j)) continue;
      out.push(4 * Math.round((k + 0.4) / 4)); // a kick or two may come just before the bar
    }
    drops.set(p, out);
  }
  return drops.get(p);
}
/** Where a track may come in: its block lines, and its real drops when the lows come back a bar or two into a block. */
function entriesOf(S) {
  const out = linesOf(S); const on = new Set(out.map((l) => l.k));
  for (const k of dropBars(S.profile)) {
    const i = S.blocks.findIndex((b) => b.k < k && k < b.k + b.beats); if (i < 0 || on.has(k)) continue;
    const b = S.blocks[i]; const loud = b.what === 'drop' || (b.what !== 'groove' && S.blocks[i + 1]?.what === 'drop'); on.add(k);
    out.push({ i, k, at: S.grid.timeOf(S.profile.i0 + k), before: { ...b, what: 'build' }, after: { ...b, k, beats: b.k + b.beats - k, what: loud ? 'drop' : b.what }, late: true });
  }
  return out.sort((x, y) => x.k - y.k);
}

/** Is this a good place to leave A? Beats of its loud parts already played count (a track must have dropped). */
function exitScore(l, played) {
  let s = 0; const [b, a] = [l.before, l.after];
  if (isLoud(b) && !isLoud(a)) s += 0.55; // its part ends here by itself
  else if (isLoud(b) && isLoud(a)) s += (b.level - a.level > 0.08 ? 0.35 : 0.2);
  else if (b?.what === 'groove') s += hasKick(a) ? 0.2 : 0.35;
  else if (b?.what === 'build') s += 0.1; // only for the swap (see below)
  else s -= 0.35;
  s += played >= 64 ? 0.3 : played >= 32 ? 0.15 : -0.5;
  return s;
}
/** Is this a good place for B to take over? */
function entryScore(l, lines, p) {
  const [b, a] = [l.before, l.after]; if (!a) return -9;
  let s = 0; const firstDrop = lines.find((x) => isLoud(x.after) && x.k >= 8 && lateBy(p, x.k) < 2) ?? lines.find((x) => isLoud(x.after) && x.k >= 8);
  if (isLoud(a)) s += b?.what === 'build' ? 0.7 : b?.what === 'break' ? 0.6 : b ? 0.3 : 0.15; else if (a.what === 'groove') s += 0.1; else s -= 0.15;
  if (firstDrop && l.k === firstDrop.k) s += 0.15; else if (firstDrop && l.k > firstDrop.k) s -= 0.25 + Math.min(0.5, (l.k - firstDrop.k) / 256); // its first drop would be lost
  s -= Math.min(0.35, Math.max(0, l.at - 50) / 240); // a long intro skipped is a pity, not a problem
  return s;
}
/** B's break taken from its start: good when its drop comes 32 or 64 beats later. */
function rise(l, lines) { const d = lines.find((x) => x.k > l.k && isLoud(x.after)); const n = d ? d.k - l.k : 999; return n <= 32 ? 0.3 : n <= 64 ? 0.12 : -0.35; }
const sungAt = (S, k) => (S.vocals && k >= 0 ? singing(S.vocals, S.grid.timeOf(S.profile.i0 + k) + 0.05) : false);
/** Share of the beats [k, z) of a track where someone sings. */
export function sungShare(S, k, z) { let n = 0; for (let i = k; i < z; i++) if (sungAt(S, i)) n++; return n / Math.max(1, z - k); }

/** The transition on paper: how it sounds over the beats around the line. Returns {score, parts, voices, after}. */
export function simulate(shape, A, kA, B, kB, o) {
  const pa = A.profile; const pb = B.profile; const res = KICK_MID[o.famA]; const resB = KICK_MID[o.famB];
  let kicks = 0; let mel = 0; let voices = 0; let both = 0; let hole = 0; let after = 0; let cut = 0;
  for (let x = -shape.pre; x < 48; x++) {
    const i = kA + x; const j = kB + x; const inA = i >= 0 && i < pa.n && x < shape.post; const inB = j >= 0 && j < pb.n && x >= -shape.pre;
    const c = x + 0.5; const ga = inA ? fader(at(shape.a.gain, c)) : 0; const gb = inB ? fader(at(shape.b.gain, c)) : 0;
    const alone = shape.b.inst ? at(shape.b.inst, c) : 1; const sB = inB && sungAt(B, j); // a mashup: only its voice before the line
    const la = ga * at(shape.a.low, c) * (1 - clamp(at(shape.a.hp, c, 0) * 3, 0, 1)); const ma = ga * at(shape.a.mid, c) * (1 - at(shape.a.hp, c, 0) * 0.6); const ha = ga * at(shape.a.high, c);
    const lb = gb * at(shape.b.low, c) * alone; const mb = gb * at(shape.b.mid, c) * Math.max(alone, sB ? 0.6 : 0.05); const hb = gb * at(shape.b.high, c) * Math.max(alone, sB ? 0.4 : 0);
    const L = Math.hypot(inA ? la * pa.low[i] : 0, inB ? lb * pb.low[j] : 0); const M = Math.hypot(inA ? ma * pa.mid[i] : 0, inB ? mb * pb.mid[j] : 0); const H = Math.hypot(inA ? ha * pa.high[i] : 0, inB ? hb * pb.high[j] : 0);
    const level = 0.45 * L + 0.35 * M + 0.2 * H;
    if (x >= 0 && x < 32) after += level / 32;
    if (!(shape.pre && x >= -4 && x < 0)) hole += Math.max(0, 0.5 - level) * (x < 0 ? 1 : x < 16 ? 1.2 : 0.6);
    if (inA && inB) {
      both++;
      kicks += Math.min(pa.kick[i] * (la * (1 - res) + ma * res), pb.kick[j] * (lb * (1 - resB) + mb * alone * resB));
      mel += Math.min(ma * pa.mid[i], mb * pb.mid[j]);
      if (sB && ga > 0.4 && gb > 0.4 && ma > 0.3 && mb > 0.3 && at(shape.a.vox, c) > 0.3 && sungAt(A, i)) voices++;
    }
    if (x >= 0 && x < 4 && !inA && sungAt(A, i) && sungAt(A, i - 2)) cut++; // A's singer cut in the middle of a line
  }
  const n = Math.max(1, both);
  const parts = { kicks: -1.6 * (kicks / n) * Math.min(1, both / 16), mel: -(o.inKey ? 0.35 : 1.1) * (mel / n) * Math.min(1, both / 16), voices: -0.045 * voices, hole: -0.055 * hole, after: 0.9 * (clamp(after, 0, 0.95) - 0.55), cut: -0.05 * cut };
  return { score: Object.values(parts).reduce((x, y) => x + y, 0), parts, voices, after };
}

/**
 * How to go from a to b (tracks). A, B: what is known of them (study.js).
 * o: {from (s, where a came in), now (s, where a is), bpm (the tempo now), minPlay, maxPlay, target (s of a
 * track), energy: 'up' | 'down' | null, last: [kinds played before], soon (leave as early as possible),
 * margin (s, the earliest it may start), mash: {score, shift, more} | null (b's voice fits a's music),
 * mute (a has stems: its voice can be taken away)}.
 * Returns {kind, line: {a, b} (s, on the grids), pre, post (beats), rate, shift, a, b (curves), free, outAt,
 * inAt (s, where it starts), beats, blend (s), style (for Reboxed), why, score, voices, A, B} or null. A and
 * B may come back counted at twice their tempo.
 */
export function planMix(a, b, A, B, o = {}) {
  if (!A?.blocks?.length || !B?.blocks?.length) return null;
  const { minPlay = 60 } = o; const r = B.bpm / (o.bpm ?? A.bpm); // one written at half the other's tempo: counted the same way
  if (r > 0.47 && r < 0.53) B = twice(B) ?? B; else if (r > 1.88 && r < 2.13 && twice(A)) { A = twice(A); if (o.bpm) o = { ...o, bpm: o.bpm * 2 }; }
  const p = search(a, b, A, B, o) ?? search(a, b, A, B, { ...o, minPlay: minPlay / 2 }) ?? search(a, b, A, B, { ...o, soon: true }) ?? lastWay(a, b, A, B, o);
  return p && { ...p, A, B };
}
function search(a, b, A, B, o) {
  const { from = 0, now = from, minPlay = 60, maxPlay = 190, target = 115, energy = null, last = [], soon = false, margin = 8, mash = null } = o;
  const bpm = o.bpm ?? A.bpm; const rate = bpm / B.bpm;
  const matched = Math.abs(rate - 1) <= 0.06 && !A.loose && !B.loose;
  const famA = family(a, A); const famB = family(b, B); const inKey = compatibleKeys(a.key).includes(b.key);
  const sim = { famA, famB, inKey };
  const linesA = linesOf(A); const linesB = entriesOf(B); const durB = B.blocks.at(-1).end;
  const beatA = 60 / A.bpm; const lead = soon ? Math.min(margin, 1.5) : margin;
  const topA = Math.max(...A.blocks.map((x) => x.level));
  const loudBeats = (t) => A.blocks.reduce((s, x) => s + (isLoud(x) ? Math.max(0, Math.min(x.end, t) - Math.max(x.at, from)) / beatA : 0), 0);
  let rush = 0; for (let i = last.length - 1; i >= 0 && last[i] !== 'break'; i--) rush++;
  let best = null; const seen = [];
  const pool = linesB.filter((l) => l.after && l.at <= Math.max(100, durB * 0.4)).map((l) => ({ ...l, wait: lateBy(B.profile, l.k), good: entryScore(l, linesB, B.profile) }));
  const pairs = matched ? [...KINDS, ...(mash ? MASHUPS : [])] : [['echo']];
  for (const la of linesA) {
    const heard = la.at - from;
    if (la.at < now + lead) continue;
    if (!soon && (heard < minPlay || heard > maxPlay)) continue;
    const played = loudBeats(la.at);
    for (const [kind, n = 0, m = 0] of pairs) {
      if (la.at - n * beatA < now + lead) continue;
      // A's build-up is what makes a swap: loud enough, or B's drop would come out of nowhere
      if (kind === 'swap' && !(la.before?.what === 'build' && la.before.level >= 0.42 * topA)) continue;
      if (kind !== 'swap' && la.before?.what === 'build') continue; // never take A's drop away without giving one
      if (kind === 'break' && isLoud(la.after)) continue;
      if (kind === 'blend' && !la.after && m > 8) continue;
      if (kind === 'blend' && isLoud(la.after) && famA === 'hard') continue;
      if (kind === 'mashup' && !bed(A, la.k - n, la.k)) continue;
      const shape = SHAPES[kind](n, m);
      for (const lb of pool) {
        if (lb.k < n) continue;
        if ((kind === 'drop' || kind === 'swap') && !isLoud(lb.after)) continue;
        if (kind === 'break' && (isLoud(lb.after) || lb.late)) continue;
        if (kind === 'blend' && !(hasKick(lb.after) && hasKick(lb.before))) continue;
        let extra = isLoud(lb.after) && kind !== 'blend' ? -0.05 * Math.max(0, lb.wait - 1) : 0; // its drop comes late: a hole
        if (kind === 'mashup') { // a voice for at least half of it, then a part with a kick
          const sung = sungShare(B, lb.k - n, lb.k); if (sung < 0.5 || !hasKick(lb.after)) continue;
          extra += 0.5 * sung + 0.6 * (mash.score / 100 - 0.6) + (mash.more ? 0.7 : last.slice(-2).includes('mashup') ? -0.9 : 0);
        }
        const s = simulate(shape, A, la.k, B, lb.k, sim);
        if (o.mute && s.voices > 2 && kind !== 'mashup') extra += 0.045 * s.voices - 0.06; // A's voice taken away: nothing clashes
        const taste = (TASTE[famA][kind] ?? 0) * 0.5 + (TASTE[famB][kind] ?? 0) * 0.5;
        const time = soon ? -(la.at - now) / 14 : -Math.abs(heard - target) / (heard > target ? 150 : 130);
        const mood = energy === 'down' ? (kind === 'break' ? 0.4 : -0.1) : 0;
        const again = kind === 'break' ? 0.17 * Math.min(4, rush) + rise(lb, linesB) : last.at(-1) === kind ? -0.12 : 0; const long = LONG[famB][n] ?? 0;
        const score = s.score + exitScore(la, played) + (kind === 'swap' ? 0.35 : 0) + lb.good + taste + long + time + mood + again + extra;
        if (o.all) seen.push({ kind, n, m, la: la.at, lb: lb.at, score, parts: s.parts });
        if (!best || score > best.score) best = { kind, n, m, la, lb, shape, score, sim: s };
      }
    }
  }
  if (!best) return null;
  return { ...finish(best, A, B, matched ? rate : 1, bpm, o), ...(o.all ? { seen } : {}) };
}
/** Does A keep a kick over these beats (music to sing over)? */
const bed = (A, k, z) => k >= 0 && A.blocks.every((b) => b.k + b.beats <= k || b.k >= z || hasKick(b));

/** Nothing fits (the end of A is near, or nothing is known of it): B starts on A's next line, or bar, in an echo. */
function lastWay(a, b, A, B, o) {
  const now = o.now ?? o.from ?? 0; const lead = Math.min(o.margin ?? 8, 1.5); const t = now + lead;
  let la = linesOf(A).find((l) => l.at >= t);
  if (!la) { const k = Math.ceil((A.grid.indexAt(t) - A.profile.i0) / 4) * 4; la = { k, at: A.grid.timeOf(A.profile.i0 + k), before: null, after: null }; }
  const lb = linesOf(B).find((l) => l.after && hasKick(l.after)) ?? linesOf(B)[0];
  return finish({ kind: 'echo', la, lb, shape: SHAPES.echo(), score: 0, sim: { parts: {}, voices: 0 } }, A, B, 1, o.bpm ?? A.bpm, o);
}
function finish({ kind, la, lb, shape, score, sim }, A, B, rate, bpm, o) {
  const mute = !!o.mute && sim.voices > 2 && kind !== 'mashup';
  const far = kind === 'echo' && Math.abs(bpm / B.bpm - 1) <= 0.06;
  return {
    kind, line: { a: la.at, b: lb.at }, pre: shape.pre, post: shape.post, rate, shift: kind === 'mashup' ? o.mash?.shift ?? 0 : 0, free: !!shape.free,
    a: mute ? { ...shape.a, vox: [[-shape.pre, 1], [-shape.pre + 1, 0]] } : shape.a, b: shape.b, mute,
    outAt: r3(la.at - (shape.pre * 60) / A.bpm), inAt: r3(lb.at - (shape.pre * 60) / B.bpm), beats: Math.max(4, shape.pre + shape.post), blend: ((shape.pre + shape.post) * 60) / bpm,
    style: REBOXED_STYLE[kind], why: [far ? 'sortie en écho sur la ligne' : WHY[kind][0], ...(mute ? ['la voix qui part s\'efface'] : [])], score: Math.round(score * 100) / 100, parts: sim.parts, voices: sim.voices,
    from: la.before?.what ?? null, into: lb.after?.what ?? null,
  };
}

// ---- by hand, in the workshop -----------------------------------------------------------------------
const HAND = { // what Reboxed's Automix does over the n beats of a transition, from its exit
  fade: (n) => [{ gain: [[0, 1], [n, 0]] }, { gain: [[0, 0], [n, 1]] }],
  bass_swap: (n) => [{ gain: [[n / 2, 1], [n, 0]], low: [[n / 2 - 0.1, 1], [n / 2, 0]] }, { gain: [[0, 0], [n / 2, 1]], low: [[n / 2 - 0.1, 0], [n / 2, 1]] }],
  filter: (n) => [{ gain: [[n * 0.75, 1], [n, 0]], low: [[n / 2 - 0.1, 1], [n / 2, 0]], hp: [[0, 0], [n - 1, 0.6]] }, { gain: [[0, 0], [n / 2, 1]], low: [[n / 2 - 0.1, 0], [n / 2, 1]] }],
  cut: () => [{ gain: [[0, 1], [1, 0]] }, { gain: [[0, 1]] }],
  mashup: (n) => [{ gain: [[n - 2, 1], [n, 0]], vox: [[0, 1], [1, 0]] }, { gain: [[0, 1]], vox: [[0, 0], [0.5, 1]], inst: [[n - 2, 0], [n, 1]] }],
};
/**
 * A transition set by hand, in the same words as planMix: tr {outAt, inAt (s), beats, style}. shift:
 * semitones for the voice of a mashup (it keeps them, as KEY SYNC does in Reboxed).
 */
export function handPlan(A, B, tr, shift = 0) {
  const n = tr.style === 'cut' ? Math.min(4, tr.beats ?? 4) : tr.beats ?? 16; const [a, b] = (HAND[tr.style] ?? HAND.fade)(n);
  let bpm = B.bpm; while (A.bpm / bpm > 1.5) bpm *= 2; while (A.bpm / bpm < 0.75) bpm /= 2; // half / double time counted the same way
  return { kind: tr.style === 'mashup' ? 'mashup' : 'hand', line: { a: tr.outAt, b: tr.inAt }, pre: 0, post: n, free: false, shift, straight: Infinity, a, b, blend: (n * 60) / A.bpm, A, B: { ...B, bpm } };
}

// ---- moving in a track ------------------------------------------------------------------------------
/** Where the first track of a session starts: 32 beats before its first kick at most. */
export function startOf(S) {
  const b = S.blocks.find(hasKick) ?? S.blocks[0]; const k = Math.max(S.blocks[0].k, b.k - 32);
  return S.grid.timeOf(S.profile.i0 + k);
}

/**
 * A jump by hand in the track playing: whole beats, landing on the same count of 16 as now in one of its
 * blocks, so the music goes on as if nothing had been cut. now, limit: s (it never lands past the limit).
 * want: 'mix' (as close to the limit as possible), 'block' (32 beats ahead), or a time in s (a click).
 * Returns {beats, at (s)}, null when there is nothing to skip.
 */
export function jumpIn(S, now, limit, want) {
  const beat = 60 / S.bpm; const p = S.grid.indexAt(now) - S.profile.i0;
  const here = S.blocks.findLast((b) => b.k <= p + 1e-6) ?? S.blocks[0]; const count = (((p - here.k) % 16) + 16) % 16;
  const list = [];
  for (const b of S.blocks) for (let k = b.k + count; k < b.k + b.beats; k += 16) { const beats = Math.round(k - p); const at = now + beats * beat; if (Math.abs(beats) >= 4 && at >= 0 && at <= limit - 2 * beat) list.push({ beats, at }); }
  if (typeof want === 'number') return list.reduce((x, y) => (!x || Math.abs(y.at - want) < Math.abs(x.at - want) ? y : x), null);
  const ahead = list.filter((x) => x.beats > 0).sort((x, y) => x.beats - y.beats);
  return (want === 'block' ? ahead.find((x) => x.beats >= 24) : null) ?? ahead.at(-1) ?? null;
}
