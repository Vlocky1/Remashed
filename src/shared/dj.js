// The DJ, after Spotify's DJ: you say what you want ("du rawstyle qui monte", "surprends-moi") or tap a
// vibe, and it plays your Reboxed collection for you, track after track, mixed on the beat: what comes
// next (key, tempo, sound, genre, artists that go together, the energy you asked for) and how to go
// there (a mashup when a voice fits, else a bass swap, a filter or a cut). Pure functions: the page,
// the tests and the AI use the same rules.
import { compatibleKeys } from './keys.js';
import { toBeatgrid } from './beatgrid.js';
import { mixPoints, musicEnd, snapBar } from './automix-ai.js';
import { keyShift, tempoChange, mashupFit, mashupEntry, longestVocal, vibe } from './remash.js';

export const plain = (s) => String(s ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

/** Energy 0..1 from Reboxed's sound features (same formula as Reboxed's suggestions), null if unknown. */
export function energyOf(t) {
  const f = t?.features;
  if (!Array.isArray(f) || f.length < 18) return null;
  return clamp(0.5 * f[13] + 0.3 * f[16] + 0.2 * f[15], 0, 1);
}

// Words a listener may use, and what they mean here.
const UP = /\b(monte|monter|montee|energ\w*|enerve\w*|fort|forte|banger\w*|peak|pic|hard|vener|vnr|fou|folie|explos\w*|defonce|tabass\w*|bourrin\w*|rapide|vite|dance|danser)\b/;
const DOWN = /\b(calme|chill|doux|douce|tranquille|pose|posee|lent|lente|relax\w*|cool|detente|apero|warm ?up|echauffement|soft)\b/;
const NO_MASH = /\b(sans|pas de|aucun|zero)\s+mash ?ups?\b/;
const MASH = /\bmash ?ups?\b/;
const SURPRISE = /\b(surpren\w*|n importe|random|hasard|au pif|ce que tu veux|tout)\b/;
const GENRE_WORDS = {
  hardstyle: ['hardstyle', 'rawstyle', 'rawtempo', 'euphoric'],
  hardcore: ['hardcore', 'frenchcore', 'uptempo', 'frapcore', 'terror'],
  techno: ['techno', 'schranz', 'hard techno', 'acid'],
  house: ['house', 'tech house', 'deep house', 'disco'],
  rap: ['rap', 'hip hop', 'trap', 'drill'],
  pop: ['pop', 'variete', 'music'],
};

/**
 * What the listener asked for: {genres: [collection genres], bpm: [lo, hi] | null, energy: 'up' | 'down' | null,
 * mashups: 'more' | 'none' | null, artists: [names], surprise, text}. `genres` and `artists` are the
 * collection's own values (only those the request names).
 */
export function parseRequest(text, { genres = [], artists = [] } = {}) {
  const q = ` ${plain(text)} `;
  const out = { genres: [], bpm: null, energy: null, mashups: null, artists: [], surprise: false, text: String(text ?? '').trim() };
  if (!q.trim()) { out.surprise = true; return out; }
  if (UP.test(q)) out.energy = 'up'; else if (DOWN.test(q)) out.energy = 'down';
  if (NO_MASH.test(q)) out.mashups = 'none'; else if (MASH.test(q)) out.mashups = 'more';
  if (SURPRISE.test(q)) out.surprise = true;
  const m = /\b(\d{2,3})\s*(?:bpm)?\b/.exec(q);
  if (m && Number(m[1]) >= 60 && Number(m[1]) <= 220) out.bpm = [Number(m[1]) - 4, Number(m[1]) + 4];
  const wanted = new Set();
  for (const g of genres) { const p = plain(g); if (p.length >= 3 && q.includes(` ${p} `)) wanted.add(g); }
  for (const words of Object.values(GENRE_WORDS)) {
    if (!words.some((w) => q.includes(` ${w} `))) continue;
    for (const g of genres) { const p = plain(g); if (words.some((w) => p.includes(w))) wanted.add(g); }
  }
  out.genres = [...wanted];
  for (const a of artists) { const p = plain(a); if (p.length >= 4 && q.includes(` ${p} `)) out.artists.push(a); }
  return out;
}

/** A short French description of a request, for the DJ's voice and the screen. */
export function describeRequest(r) {
  const bits = [];
  if (r.artists?.length) bits.push(r.artists.slice(0, 2).join(' et '));
  if (r.genres?.length) bits.push(r.genres.slice(0, 3).join(', '));
  if (r.bpm) bits.push(`autour de ${Math.round((r.bpm[0] + r.bpm[1]) / 2)} BPM`);
  if (r.energy === 'up') bits.push('ça monte');
  if (r.energy === 'down') bits.push('tranquille');
  if (r.mashups === 'more') bits.push('plein de mashups');
  if (r.mashups === 'none') bits.push('sans mashup');
  return bits.length ? bits.join(' · ') : 'un peu de tout';
}

/** The tracks the DJ may play: known tempo, key and length, and what the request allows (if enough). */
export function djPool(tracks, req, { min = 6, minDur = 60 } = {}) {
  const ok = tracks.filter((t) => t.bpm > 0 && t.key && t.duration > minDur && !t.missing && t.online !== false);
  let pool = ok;
  if (req.genres?.length) { const g = new Set(req.genres); const f = pool.filter((t) => g.has(t.genre)); if (f.length >= min) pool = f; }
  if (req.artists?.length) {
    const a = new Set(req.artists.map(plain));
    const byArtist = pool.filter((t) => a.has(plain(t.artist)));
    if (byArtist.length && !req.genres?.length) {
      // the artist's genres around the artist's own tracks
      const g = new Set(byArtist.map((t) => t.genre).filter(Boolean));
      const f = ok.filter((t) => a.has(plain(t.artist)) || g.has(t.genre));
      if (f.length >= min) pool = f;
    }
  }
  if (req.bpm) { const f = pool.filter((t) => bpmNear(t.bpm, req.bpm)); if (f.length >= min) pool = f; }
  return pool;
}

const bpmNear = (bpm, [lo, hi]) => [bpm, bpm * 2, bpm / 2].some((b) => b >= lo && b <= hi);

/**
 * How good `b` is right after `cur` (0-100, or -1 = never): key, tempo, sound, genre, artists that go
 * together (Deezer), the energy asked for, a mashup within reach. ctx: {req, recentArtists: Set,
 * related: Set of plain artist names, stems: id -> {playable, vocals}, jitter: 0..1}.
 */
export function nextScore(cur, b, ctx) {
  if (!cur) return 50;
  const tc = tempoChange(b.bpm, cur.bpm);
  if (tc == null || Math.abs(tc) > 8) return -1;
  let s = 0; const why = [];
  const keys = compatibleKeys(cur.key);
  if (b.key === cur.key) { s += 30; why.push('même tonalité'); } else if (keys.includes(b.key)) { s += 26; why.push('tonalité voisine'); } else {
    const ks = keyShift(b.key, cur.key);
    if (ks && Math.abs(ks.shift) <= 1) { s += 14; why.push('tonalité calée'); }
  }
  s += Math.round(20 * (1 - Math.abs(tc) / 8) ** 1.3);
  if (Math.abs(tc) <= 1) why.push('même tempo');
  const v = vibe(cur, b);
  s += v == null ? 6 : Math.round(12 * v);
  const req = ctx.req ?? {};
  if (req.genres?.length) { if (req.genres.includes(b.genre)) s += 12; } else if (b.genre && b.genre === cur.genre) s += 8;
  if (ctx.related?.has(plain(b.artist))) { s += 10; why.push('artiste proche'); }
  if (ctx.recentArtists?.has(plain(b.artist))) s -= 25;
  const ea = energyOf(cur); const eb = energyOf(b);
  if (ea != null && eb != null) {
    const d = eb - ea;
    if (req.energy === 'up') { s += clamp(Math.round(d * 60) + 4, -8, 12); if (d > 0.04) why.push('ça monte'); } else if (req.energy === 'down') { s += clamp(Math.round(-d * 60) + 4, -8, 12); } else s += Math.round(6 * (1 - Math.min(1, Math.abs(d) * 4)));
  }
  if (req.bpm && bpmNear(b.bpm, req.bpm)) s += 6;
  const sa = ctx.stems?.[cur.id]; const sb = ctx.stems?.[b.id];
  if (req.mashups !== 'none' && sa?.playable && sb?.playable) {
    const f = mashupFit(cur, b, sa.vocals, sb.vocals);
    if (f.ok && f.score >= 60) { s += req.mashups === 'more' ? 18 : 6; why.push('mashup possible'); }
  }
  s += Math.round((ctx.jitter ?? 0) * 10);
  return { score: clamp(s, 0, 100), why };
}

/**
 * The next tracks after `cur` (n of them), never one already played or queued. rnd: () => 0..1.
 * Returns [{track, score, why}].
 */
export function pickNext(cur, pool, { played = new Set(), recent = [], req = {}, related = new Set(), stems = {}, n = 1, rnd = Math.random } = {}) {
  const out = [];
  const used = new Set(played);
  if (cur) used.add(cur.id); // the track playing is never next
  let a = cur;
  const recentArtists = recent.slice(-3).map(plain);
  for (let k = 0; k < n; k++) {
    const ra = new Set([...recentArtists, ...out.map((x) => plain(x.track.artist))].slice(-3));
    let best = null;
    for (const b of pool) {
      if (used.has(b.id) || (a && b.id === a.id)) continue;
      if (a && plain(b.title) === plain(a.title)) continue;
      const r = nextScore(a, b, { req, recentArtists: ra, related: k === 0 ? related : new Set(), stems, jitter: rnd() });
      if (r === -1) continue;
      const score = typeof r === 'number' ? r : r.score;
      if (!best || score > best.score) best = { track: b, score, why: r.why ?? [] };
    }
    if (!best) break;
    out.push(best); used.add(best.track.id); a = best.track;
  }
  return out;
}

/** The first track: what the request names first, else a track of the right energy to start with. */
export function pickFirst(pool, req, { rnd = Math.random, played = new Set() } = {}) {
  const list = pool.filter((t) => !played.has(t.id));
  if (!list.length) return null;
  if (req.artists?.length) { const a = new Set(req.artists.map(plain)); const f = list.filter((t) => a.has(plain(t.artist))); if (f.length) return f[Math.floor(rnd() * f.length)]; }
  const withE = list.map((t) => ({ t, e: energyOf(t) ?? 0.5 })).sort((x, y) => x.e - y.e);
  // going up: start low; going down: start high; else around the middle
  const at = req.energy === 'up' ? 0.2 : req.energy === 'down' ? 0.8 : 0.5;
  const i = clamp(Math.round(at * (withE.length - 1) + (rnd() - 0.5) * withE.length * 0.3), 0, withE.length - 1);
  return withE[i].t;
}

/** Tempo ratio to play a track at `bpm` (half / double time counted). */
export function rateFor(trackBpm, bpm) {
  if (!(trackBpm > 0) || !(bpm > 0)) return 1;
  let r = bpm / trackBpm;
  while (r > 1.5) r /= 2;
  while (r < 0.75) r *= 2;
  return r;
}

/**
 * When the outgoing track `a` (entered at `from` s) should leave: a phrase start, after at least
 * `minPlay` s of it, before `maxPlay` s, leaving `blend` s of music; the outro first.
 */
export function exitPoint(a, phrases, from, blend, { minPlay = 75, maxPlay = 200 } = {}) {
  const g = toBeatgrid(a.beatgrid);
  const end = musicEnd(a, phrases) - blend;
  const lo = from + minPlay; const hi = Math.min(end, from + maxPlay);
  const pts = mixPoints(a, phrases).out.map((p) => p.at);
  for (const p of phrases) pts.push(p.start);
  const ok = [...new Set(pts.map((x) => Math.round(x * 1000) / 1000))].filter((x) => x >= lo && x <= hi).sort((x, y) => x - y);
  const outro = phrases.find((p) => p.label === 'OUTRO' && p.start >= lo && p.start <= hi);
  if (outro) return g ? snapBar(g, outro.start) : outro.start;
  if (ok.length) { const target = from + (minPlay + maxPlay) / 2; return ok.reduce((x, y) => (Math.abs(y - target) < Math.abs(x - target) ? y : x)); }
  // no phrase in the window: a bar near the middle of the window, or as late as possible
  const t = clamp(from + (minPlay + maxPlay) / 2, Math.min(lo, end), Math.max(Math.min(hi, end), 0));
  return g ? snapBar(g, t) : t;
}

/** Where `b` comes in for a blend: its first bar (or an intro phrase start), on a bar. */
export function entryPoint(b, phrases) {
  const p = mixPoints(b, phrases).in;
  return p[0]?.at ?? 0;
}

/**
 * How to go from `a` to `b`. A, B: {phrases, stems: {playable, vocals}}. opts: {from (s, where a came in),
 * bpm (the tempo playing now), mashups: 'more' | 'none' | null, lastStyles: [..]}.
 * Returns {style, outAt, inAt, beats, blend (s at bpm), shift (semitones for b), rate (for b), why, fit}.
 */
export function planTransition(a, b, A, B, { from = 0, bpm = a.bpm, mashups = null, lastStyles = [], minPlay = 75, maxPlay = 200 } = {}) {
  const ga = toBeatgrid(a.beatgrid); const gb = toBeatgrid(b.beatgrid);
  const rate = rateFor(b.bpm, bpm);
  const beatSec = 60 / (bpm || a.bpm || 120);
  const pa = A?.phrases ?? []; const pb = B?.phrases ?? [];
  const tc = tempoChange(b.bpm, a.bpm);
  const why = [];
  // a mashup: b's vocals over a's instrumental, then b takes over
  const canMash = mashups !== 'none' && A?.stems?.playable && B?.stems?.playable && ga && gb;
  const recentMash = lastStyles.slice(-2).includes('mashup');
  if (canMash && !(recentMash && mashups !== 'more')) {
    const fit = mashupFit(a, b, A.stems.vocals, B.stems.vocals);
    const need = mashups === 'more' ? 55 : 68;
    if (fit.ok && fit.score >= need) {
      const entry = mashupEntry(b, B.stems.vocals);
      const sung = longestVocal(B.stems.vocals, b.bpm);
      const beats = sung && sung.bars >= 16 ? 64 : 32;
      const blend = beats * beatSec;
      const outAt = exitPoint(a, pa, from, blend, { minPlay, maxPlay });
      if (entry && outAt != null) {
        why.push(`la voix de « ${b.title} » sur l'instru de « ${a.title} »`);
        return { style: 'mashup', outAt, inAt: entry.at, beats, blend, shift: fit.shift ?? 0, rate, why, fit: fit.score };
      }
    }
  }
  // tempo or genre too far apart: a cut on the bar
  if (!ga || !gb || tc == null || Math.abs(tc) > 6) {
    const beats = 4; const blend = beats * beatSec;
    return { style: 'cut', outAt: exitPoint(a, pa, from, blend, { minPlay, maxPlay }), inAt: entryPoint(b, pb), beats, blend, shift: 0, rate: ga && gb ? rate : 1, why: ['coupure sur la mesure'] };
  }
  // a blend: the bass swaps half way; now and then a filter on the way out
  const ks = keyShift(b.key, a.key);
  const shift = ks && !compatibleKeys(a.key).includes(b.key) && Math.abs(ks.shift) <= 1 ? ks.shift : 0;
  const style = lastStyles.at(-1) !== 'filter' && (energyOf(b) ?? 0) > (energyOf(a) ?? 0) + 0.05 ? 'filter' : 'bass_swap';
  const beats = 32; const blend = beats * beatSec;
  const outAt = exitPoint(a, pa, from, blend, { minPlay, maxPlay });
  why.push(style === 'filter' ? 'filtre sur la sortie' : 'échange des basses');
  if (shift) why.push(`tonalité ${shift > 0 ? '+' : ''}${shift}`);
  return { style, outAt, inAt: entryPoint(b, pb), beats, blend, shift, rate, why };
}

/**
 * The gain moves of a transition, in seconds from its start (when `a` reaches outAt):
 * [{deck: 'a' | 'b', param, to, at, dur}]. param: gain, bass, hp, vox, inst, full.
 */
export function transitionMoves(plan) {
  const L = plan.blend; const beat = L / plan.beats;
  switch (plan.style) {
    case 'mashup': return [
      { deck: 'a', param: 'vox', to: 0, at: 0, dur: beat },        // a's own voice leaves
      { deck: 'b', param: 'inst', to: 0, at: 0, dur: 0 },          // b comes in: its voice only
      { deck: 'b', param: 'vox', to: 1, at: 0, dur: beat / 2 },
      { deck: 'b', param: 'inst', to: 1, at: L - 2 * beat, dur: 2 * beat }, // then its own music
      { deck: 'a', param: 'gain', to: 0, at: L - 2 * beat, dur: 2 * beat },
    ];
    case 'fade': return [
      { deck: 'b', param: 'gain', to: 0, at: 0, dur: 0 },
      { deck: 'b', param: 'gain', to: 1, at: 0, dur: L },
      { deck: 'a', param: 'gain', to: 0, at: 0, dur: L },
    ];
    case 'cut': return [
      { deck: 'a', param: 'gain', to: 0, at: 0, dur: beat },
    ];
    case 'filter': return [
      { deck: 'b', param: 'gain', to: 0, at: 0, dur: 0 },
      { deck: 'b', param: 'bass', to: 0, at: 0, dur: 0 },
      { deck: 'b', param: 'gain', to: 1, at: 0, dur: L / 2 },
      { deck: 'a', param: 'hp', to: 0.6, at: 0, dur: L - beat },
      { deck: 'a', param: 'bass', to: 0, at: L / 2, dur: beat },
      { deck: 'b', param: 'bass', to: 1, at: L / 2, dur: beat },
      { deck: 'a', param: 'gain', to: 0, at: L * 0.75, dur: L / 4 },
    ];
    default: return [ // bass swap
      { deck: 'b', param: 'gain', to: 0, at: 0, dur: 0 },
      { deck: 'b', param: 'bass', to: 0, at: 0, dur: 0 },
      { deck: 'b', param: 'gain', to: 1, at: 0, dur: L / 2 },
      { deck: 'a', param: 'bass', to: 0, at: L / 2, dur: beat / 2 },
      { deck: 'b', param: 'bass', to: 1, at: L / 2, dur: beat / 2 },
      { deck: 'a', param: 'gain', to: 0, at: L / 2, dur: L / 2 },
    ];
  }
}
