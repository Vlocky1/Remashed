// Remashed's music logic: how well a track's vocals fit over another track's instrumental (key, tempo,
// where the vocals are), where vocals overlap during a transition, and what the AI is told about them.
// Pure functions: the page, the tests and the AI prompt use the same rules.
import { parseKey, compatibleKeys, transposeKey } from './keys.js';
import { toBeatgrid } from './beatgrid.js';
import { snapBar } from './automix-ai.js';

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

/** Seconds of vocals between a and b. */
export function vocalsIn(ranges, a, b) {
  let s = 0;
  for (const [x, y] of ranges ?? []) s += Math.max(0, Math.min(b, y) - Math.max(a, x));
  return s;
}

/** Is someone singing at t? */
export const singing = (ranges, t) => (ranges ?? []).some(([x, y]) => t >= x && t < y);

/** Where the vocals come in, on bars: entry points {id: v1…, at, bar?, what} (at most 6). */
export function vocalEntries(t, ranges) {
  const g = toBeatgrid(t.beatgrid);
  const out = [];
  for (const [x, y] of ranges ?? []) {
    if (y - x < 6) continue; // a word or two: not a verse
    const at = g ? Math.max(0, snapBar(g, x)) : x;
    if (out.some((p) => Math.abs(p.at - at) < 8)) continue;
    out.push({ at: Math.round(at * 1000) / 1000, what: `vocals start (${Math.round(y - x)} s of singing)` });
    if (out.length >= 6) break;
  }
  return out.map((p, i) => ({ ...p, id: `v${i + 1}` }));
}

/** Where a mashup should start in b: the start of its longest sung part, on a bar. */
export function mashupEntry(t, ranges) {
  const best = longestVocal(ranges, t.bpm);
  if (!best) return null;
  const g = toBeatgrid(t.beatgrid);
  return { at: Math.round((g ? Math.max(0, snapBar(g, best.start)) : best.start) * 1000) / 1000, bars: best.bars };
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
 * Returns {ok, score, shift, tempo, vocal, reasons}; ok false = not a mashup (reasons say why).
 */
export function mashupFit(a, b, va, vb) {
  const reasons = [];
  if (!vb) return { ok: false, score: 0, reasons: ['no stems'] };
  const ks = keyShift(b.key, a.key);
  const tc = tempoChange(b.bpm, a.bpm);
  const vocal = longestVocal(vb, b.bpm);
  if (!ks) return { ok: false, score: 0, reasons: ['key unknown'] };
  if (Math.abs(ks.shift) > 2) return { ok: false, score: 0, reasons: [`vocals ${ks.shift > 0 ? '+' : ''}${ks.shift} semitones`] };
  if (tc == null || Math.abs(tc) > 6) return { ok: false, score: 0, reasons: [tc == null ? 'tempo unknown' : `tempo ${tc > 0 ? '+' : ''}${tc} %`] };
  if (!vocal || vocal.bars < 8) return { ok: false, score: 0, reasons: ['almost no vocals'] };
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

/**
 * Vocals heard at the same time during a transition (seconds), from the vocal ranges of both tracks:
 * the outgoing one from outAt, the incoming one from inAt, both for `beats` beats. A mashup mutes the
 * outgoing vocals: only its incoming vocals count, so no clash.
 */
export function vocalClash(tr, a, b, va, vb) {
  if (!va || !vb || tr?.outAt == null || tr?.inAt == null) return null;
  if (tr.style === 'mashup') return 0;
  const pa = 60 / (a.bpm || 120); const pb = 60 / (b.bpm || 120);
  const beats = tr.beats ?? 16; const len = beats * pa; // heard length, at the outgoing tempo
  let n = 0; const steps = 64;
  for (let i = 0; i < steps; i++) {
    const k = (i + 0.5) / steps;
    if (singing(va, tr.outAt + k * beats * pa) && singing(vb, tr.inAt + k * beats * pb)) n++;
  }
  return r1((n / steps) * len);
}

/** What the AI is told on top of Reboxed's Automix prompt: vocals, mashup entries, the best fits. */
export function promptExtra(tracks, vocals) {
  const info = tracks.map((t, i) => {
    const v = vocals[i];
    if (!v) return { i, stems: false };
    const sung = v.filter(([x, y]) => y - x >= 4).slice(0, 16).map(([x, y]) => `${r1(x)}-${r1(y)}s`);
    return { i, stems: true, vocals: sung, vocalEntries: vocalEntries(t, v).map((p) => `${p.id}: ${r1(p.at)}s, ${p.what}`) };
  });
  const fits = [];
  tracks.forEach((a, i) => tracks.forEach((b, j) => {
    if (i === j || !vocals[i] || !vocals[j]) return;
    const f = mashupFit(a, b, vocals[i], vocals[j]);
    if (f.ok && f.score >= 55) fits.push(`${j} over ${i}: ${f.score}/100 (${f.reasons.join(', ')})`);
  }));
  return [
    'Remashed also plays MASHUPS: the incoming track\'s vocals alone (from its stems) over the outgoing track\'s instrumental, its key shifted to fit by KEY SYNC. Propose a mashup (style "mashup") where it sounds great: both tracks have stems, the fit below is good, the incoming vocals start at the entry (use a vocal entry id v1, v2… as "in"), and the outgoing instrumental runs for the whole blend (its exit before its own outro ends). Use 32 or 64 beats for a mashup. Do not make every transition a mashup: 1 in 3 at most, the others are classic blends.',
    'Avoid two vocals at once in a classic blend: blend where at least one of the two tracks is instrumental (vocals of each track are given in seconds).',
    `Vocals of each track: ${JSON.stringify(info)}`,
    fits.length ? `Good mashup fits (vocals of j over instrumental of i): ${fits.slice(0, 40).join('; ')}` : 'No good mashup fit among these tracks: classic blends only.',
  ];
}
