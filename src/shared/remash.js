// How well a track's vocals fit over another track's instrumental: key, tempo, how much is sung, sound.
// Pure functions: the page, the proposals and what the AI is told use the same rules.
import { parseKey, compatibleKeys, transposeKey } from './keys.js';

const r1 = (x) => Math.round(x * 10) / 10;
const pc = (x) => ((x % 12) + 12) % 12;

/**
 * Semitones to shift `key` (the vocals) so it sits harmonically on `target` (the instrumental):
 * none when it is already a neighbour on the Camelot wheel, else the smallest shift onto the same key
 * or its relative.
 * {shift, result, exact} or null when a key is unknown.
 */
export function keyShift(key, target) {
  const k = parseKey(key); const t = parseKey(target);
  if (!k || !t) return null;
  let best = null;
  for (const goal of compatibleKeys(target)) {
    const g = parseKey(goal);
    if (!g || g.mode !== k.mode) continue; // a shift keeps the mode
    let s = pc(g.tonic - k.tonic); if (s > 6) s -= 12;
    const exact = goal === target || goal.slice(0, -1) === target.slice(0, -1);
    if (!exact && s !== 0) continue; // shifted, the vocals land on the key itself (or its relative), not a neighbour
    if (!best || Math.abs(s) < Math.abs(best.shift) || (Math.abs(s) === Math.abs(best.shift) && exact && !best.exact)) best = { shift: s, result: transposeKey(key, s), exact };
  }
  return best;
}

/** Tempo change (%) to play a track at another's tempo, half / double time counted. */
export function tempoChange(bpm, targetBpm) {
  if (!(bpm > 0) || !(targetBpm > 0)) return null;
  let r = targetBpm / bpm;
  while (r > 1.5) r /= 2;
  while (r < 0.75) r *= 2;
  return r1((r - 1) * 100);
}

/** Vocal ranges merged into sections (a breath of less than `gap` s does not split a verse). */
export function vocalSections(ranges, gap = 1.5) {
  const out = [];
  for (const [x, y] of [...(ranges ?? [])].sort((p, q) => p[0] - q[0])) {
    const last = out.at(-1);
    if (last && x - last[1] < gap) last[1] = Math.max(last[1], y); else out.push([x, y]);
  }
  return out;
}

/** The longest sung section: {start, end, bars} (bars at the track's tempo). */
export function longestVocal(ranges, bpm) {
  let best = null;
  for (const [x, y] of vocalSections(ranges)) if (!best || y - x > best.end - best.start) best = { start: x, end: y };
  if (!best) return null;
  return { ...best, bars: Math.round(((best.end - best.start) * (bpm || 120)) / 240) };
}

/** Sound and energy alike (Reboxed's analysis features, timbre part): 0..1, null when unknown. */
export function vibe(a, b) {
  const fa = Array.isArray(a.features) ? a.features : []; const fb = Array.isArray(b.features) ? b.features : [];
  if (fa.length < 16 || fb.length < 16) return null;
  const ta = fa.slice(12); const tb = fb.slice(12);
  let d = 0; let na = 0; let nb = 0;
  for (let i = 0; i < Math.min(ta.length, tb.length); i++) { d += ta[i] * tb[i]; na += ta[i] ** 2; nb += tb[i] ** 2; }
  const cos = na && nb ? d / Math.sqrt(na * nb) : 0;
  const energy = 1 - Math.min(1, Math.abs((fa[13] ?? 0) - (fb[13] ?? 0)) * 2.5);
  return Math.max(0, Math.min(1, ((cos - 0.85) / 0.15) * 0.6 + energy * 0.4));
}

const plain = (s) => String(s ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\(.*?\)|\[.*?\]|feat\.?.*$|ft\..*$/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * How well track B's vocals go over track A's instrumental (A's own vocals are muted, so any part of
 * A works). Hard limits first, as a DJ would: key at most 2 semitones away (KEY SYNC beyond that
 * sounds wrong), tempo at most 6 % away, a real sung part of 8 bars or more. Then the score (0-100):
 * key 30, tempo 25, length of the sung part 20, same sound / energy 15, same genre 10.
 * Returns {ok, score, shift, tempo, vocal, reasons}; ok false = not a mashup (reasons say why, `why` in one word).
 */
export function mashupFit(a, b, va, vb) {
  const reasons = [];
  if (!vb) return { ok: false, score: 0, why: 'stems', reasons: ['no stems'] };
  const ks = keyShift(b.key, a.key);
  const tc = tempoChange(b.bpm, a.bpm);
  const vocal = longestVocal(vb, b.bpm);
  if (!ks) return { ok: false, score: 0, why: 'key', reasons: ['key unknown'] };
  if (Math.abs(ks.shift) > 2) return { ok: false, score: 0, why: 'shift', shift: ks.shift, reasons: [`vocals ${ks.shift > 0 ? '+' : ''}${ks.shift} semitones`] };
  if (tc == null || Math.abs(tc) > 6) return { ok: false, score: 0, why: 'tempo', tempo: tc, reasons: [tc == null ? 'tempo unknown' : `tempo ${tc > 0 ? '+' : ''}${tc} %`] };
  if (!vocal || vocal.bars < 8) return { ok: false, score: 0, why: 'voice', reasons: ['almost no vocals'] };
  let score = 0;
  score += ks.shift === 0 ? (ks.exact ? 30 : 25) : Math.abs(ks.shift) === 1 ? 18 : 10;
  reasons.push(ks.shift === 0 ? (ks.exact ? 'same key' : 'neighbouring key') : `vocals ${ks.shift > 0 ? '+' : ''}${ks.shift} semitone${Math.abs(ks.shift) > 1 ? 's' : ''}`);
  score += Math.round(25 * (1 - Math.abs(tc) / 6) ** 1.5);
  reasons.push(tc === 0 ? 'same tempo' : `tempo ${tc > 0 ? '+' : ''}${tc} %`);
  score += Math.round(20 * Math.min(1, vocal.bars / 32));
  reasons.push(`sung part ${vocal.bars} bars`);
  const v = vibe(a, b);
  score += v == null ? 7 : Math.round(15 * v);
  if (v != null) reasons.push(v >= 0.66 ? 'same sound' : v >= 0.33 ? 'close sound' : 'different sound');
  const ga = plain(a.genre); const gb = plain(b.genre);
  if (ga && gb && (ga === gb || ga.includes(gb) || gb.includes(ga))) { score += 10; reasons.push('same genre'); } else if (!ga || !gb) score += 4;
  return { ok: true, score: Math.min(100, score), shift: ks.shift, tempo: tc, vocal, reasons };
}

/**
 * The best vocals to put over `a`, among `candidates` (each {track, vocals}): only real mashups, never
 * another version of the same title, at most 2 tracks of the same artist.
 */
export function suggestMashups(a, va, candidates, n = 8) {
  const title = plain(a.title);
  const list = candidates.filter((c) => c.track.id !== a.id && c.vocals && !(title && plain(c.track.title) === title))
    .map((c) => ({ track: c.track, ...mashupFit(a, c.track, va, c.vocals) }))
    .filter((x) => x.ok)
    .sort((x, y) => y.score - x.score);
  const perArtist = new Map(); const out = [];
  for (const x of list) {
    const k = plain(x.track.artist);
    if ((perArtist.get(k) ?? 0) >= 2) continue;
    perArtist.set(k, (perArtist.get(k) ?? 0) + 1);
    out.push(x);
    if (out.length >= n) break;
  }
  return out;
}
