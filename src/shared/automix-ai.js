// AI Automix: Gemini plans the set (order, where each track leaves and the next one enters, how long
// the blend lasts and which technique it uses); the Automix plays that plan on decks 1 and 2.
// Gemini is given what a DJ reads on the screen: BPM, key, energy, the beat grid (where bars start),
// the phrases (intro, verse, chorus, outro… with their bars) and the cues already set. Reboxed
// proposes exit and entry points that start on a bar at a phrase or cue, Gemini picks among them.
// Never the audio, never the file path.

import { toBeatgrid } from './beatgrid.js';

/** Transition techniques the Automix can play. */
export const STYLES = {
  fade: 'smooth crossfader blend (both tracks together for the whole length)',
  bass_swap: 'blend where the incoming track has no bass until halfway, then the basses change hands on a downbeat (the classic house/techno blend)',
  filter: 'the outgoing track is filtered out (high-pass sweep) while the incoming one opens from a low-pass',
  cut: 'instant switch on the downbeat (for drops, breaks, or tracks that do not blend)',
};
/**
 * Remashed adds a mashup: during the blend the incoming track's vocals alone (its stems) sing over the
 * outgoing track's instrumental, then the incoming track comes in whole on the downbeat. Needs stems
 * on both decks (without them the Automix plays a fade).
 */
export const MASHUP_STYLES = {
  ...STYLES,
  mashup: 'the incoming track\'s vocals alone (acapella, from its stems) sing over the outgoing track\'s instrumental (its vocals muted) for the whole blend, then the incoming track comes in whole on the downbeat; only when the keys fit (same or neighbouring Camelot) and the incoming vocals start at the entry',
};
const BEATS = [4, 8, 16, 32, 64];
const r1 = (x) => Math.round(x * 10) / 10;

/** The first downbeat at or after t. */
function downbeatAfter(g, t) {
  const b = g.floorBar(t);
  return b < t - 0.01 ? g.timeOf(Math.round(g.indexAt(b)) + 4) : b;
}
/** The downbeat nearest to t. */
export function snapBar(g, t) {
  if (!g) return t;
  const a = g.floorBar(t); const b = g.timeOf(Math.round(g.indexAt(a)) + 4);
  return t - a <= b - t ? a : b;
}
/** Bar number (1 = first bar of the track) at t. */
function barAt(g, t) {
  const first = downbeatAfter(g, 0);
  return Math.round((g.indexAt(t) - g.indexAt(first)) / 4) + 1;
}

/** Where the music ends: the end of the last phrase (a silent tail does not count), else the length. */
export function musicEnd(t, phrases = []) {
  const dur = t.duration ?? 0;
  const end = phrases.length ? phrases.at(-1).end : dur;
  return end > dur * 0.5 ? Math.min(dur, end) : dur;
}

/**
 * Exit points (in the last part of the track) and entry points (in its first part) on bars:
 * phrase starts, cues, and blocks of 16 / 32 beats before the end. Each is {id, at, bar, what}.
 */
export function mixPoints(t, phrases = []) {
  const g = toBeatgrid(t.beatgrid);
  const dur = t.duration ?? 0;
  const out = []; const inn = [];
  const add = (list, prefix, at, what, max) => {
    if (!(at >= 0) || at > dur) return;
    const s = g ? snapBar(g, at) : at;
    if (list.some((p) => Math.abs(p.at - s) < (g ? g.period * 3 : 2))) return;
    if (list.length < max) list.push({ at: Math.round(s * 1000) / 1000, what, ...(g ? { bar: barAt(g, s) } : {}) });
  };
  const cues = (t.cues ?? []).filter((c) => ['hot', 'memory', 'mixin', 'mixout'].includes(c.kind));
  const cueName = (c) => (c.kind === 'hot' ? `hot cue ${String.fromCharCode(65 + c.slot)}` : c.kind === 'memory' ? 'memory cue' : `${c.kind} cue`) + (c.name ? ` "${c.name}"` : '');
  // exits: the DJ's own mix-out cue first, then the outro and the phrases of the last part
  for (const c of cues.filter((c) => c.kind === 'mixout')) add(out, 'o', c.start, cueName(c), 7);
  for (const p of phrases.filter((p) => p.start >= dur * (p.label === 'OUTRO' ? 0.4 : 0.6)).reverse()) add(out, 'o', p.start, `${p.label} starts (${p.bars} bars)`, 7);
  for (const c of cues.filter((c) => c.kind !== 'mixout' && c.start >= dur * 0.6)) add(out, 'o', c.start, cueName(c), 7);
  // the last whole 32-beat phrases (8-bar blocks of the grid) before the music ends: the blend
  // covers one phrase of each track, both phrases start and end together
  if (g) {
    const last = musicEnd(t, phrases);
    const block = g.floorBar(last - 32 * g.period + 0.05, 8);
    for (const k of [0, 1, 2]) add(out, 'o', g.timeOf(Math.round(g.indexAt(block)) - 32 * k), k ? `start of the 32-beat phrase ${k + 1}th from the end` : 'start of the last 32-beat phrase', 7);
  }
  // entries: the start, the mix-in cue, the intro phrases and cues of the first part
  for (const c of cues.filter((c) => c.kind === 'mixin')) add(inn, 'i', c.start, cueName(c), 6);
  add(inn, 'i', g ? downbeatAfter(g, 0) : 0, 'first bar', 6);
  for (const p of phrases.filter((p) => p.start > 0 && p.start <= dur * 0.4)) add(inn, 'i', p.start, `${p.label} starts (${p.bars} bars)`, 6);
  for (const c of cues.filter((c) => c.kind !== 'mixin' && c.start <= dur * 0.4)) add(inn, 'i', c.start, cueName(c), 6);
  out.sort((a, b) => a.at - b.at); inn.sort((a, b) => a.at - b.at);
  out.forEach((p, k) => { p.id = `o${k + 1}`; }); inn.forEach((p, k) => { p.id = `i${k + 1}`; });
  return { out, in: inn };
}

/** What is sent for a track. analysis: {phrases} from the track's analysis, when there is one. */
export function trackSummary(t, i, analysis = {}) {
  const g = toBeatgrid(t.beatgrid);
  const phrases = analysis.phrases ?? [];
  const pts = mixPoints(t, phrases);
  const s = {
    i, title: t.title ?? '', artist: t.artist ?? '', genre: t.genre ?? '', bpm: t.bpm ? r1(t.bpm) : null,
    key: t.key ?? '', seconds: Math.round(t.duration ?? 0),
  };
  if (Array.isArray(t.features) && t.features.length > 13) s.energy = Math.round(t.features[13] * 100) / 100;
  if (g) s.grid = { firstBar: r1(downbeatAfter(g, 0)), barSeconds: Math.round(g.period * 4 * 1000) / 1000, ...(g.dynamic ? { tempo: 'variable' } : {}) };
  if (phrases.length) s.structure = phrases.slice(0, 28).map((p) => `${p.label}@${r1(p.start)}s${g ? `/bar ${barAt(g, p.start)}` : ''} ${p.bars} bars`);
  const cues = (t.cues ?? []).filter((c) => ['hot', 'memory', 'mixin', 'mixout'].includes(c.kind)).slice(0, 12);
  if (cues.length) s.cues = cues.map((c) => `${c.kind === 'hot' ? String.fromCharCode(65 + c.slot) : c.kind}${c.name ? ` "${c.name}"` : ''}@${r1(c.start)}s${g ? `/bar ${barAt(g, c.start)}` : ''}`);
  s.exits = pts.out.map((p) => `${p.id}: ${r1(p.at)}s${p.bar ? ` bar ${p.bar}` : ''}, ${p.what}`);
  s.entries = pts.in.map((p) => `${p.id}: ${r1(p.at)}s${p.bar ? ` bar ${p.bar}` : ''}, ${p.what}`);
  return s;
}

/** The request. analyses[i]: {phrases} of tracks[i]. keepOrder: play them in the list order. */
export function automixPrompt(tracks, { keepOrder = false, analyses = [], styles = STYLES, extra = [] } = {}) {
  return [
    'You are an experienced club DJ. Plan a continuous mix of these tracks on two decks. Tempos are matched automatically and the incoming track starts exactly on a bar, in phase with the outgoing one.',
    keepOrder ? 'Keep the order of the list.' : 'Choose the order for a good flow: harmonic keys (same or neighbouring Camelot numbers, or the same number A/B), tempo steps of a few BPM, energy that builds then breathes (energy 0..1 is given).',
    'Every track lists its beat grid, its structure (phrases with their bars), its cues, and the exit points ("exits", ids o1, o2…) and entry points ("entries", ids i1, i2…) Reboxed found on bars.',
    'For every transition:',
    'Mix phrase on phrase, as 95% of club transitions do: the exit is the start of a phrase of the outgoing track (its outro, or the phrase before it), the entry is the start of a phrase of the incoming track (its first bar or its intro), and the blend lasts exactly one phrase (32 beats in most cases). The two phrases then run together, start together and end together; the outgoing track is gone at the end of its phrase and the incoming one goes on into its next phrase (its drop/chorus).',
    'Do NOT start so late that the blend ends with the very end of the outgoing file: its last seconds are often a fade or silence. Prefer the outro start or "the last 32-beat phrase" over later points.',
    '- out: the exit id of the outgoing track; never in the middle of a chorus or a drop;',
    '- in: the entry id of the incoming track, so that its intro plays during the blend;',
    `- beats: blend length, one of ${BEATS.join(', ')}: the length of the phrase (32 normally, 16 for short intros/outros, 64 for long ones); it must fit in what remains of the outgoing music after the exit;`,
    ...extra,
    `- style: one of ${Object.entries(styles).map(([k, v]) => `"${k}" (${v})`).join(', ')}.`,
    'Answer with JSON only: {"order":[track indexes], "transitions":[{"from":i,"to":j,"out":"o2","in":"i1","beats":n,"style":"...","why":"a few words"}]}, one transition per pair of consecutive tracks of the order.',
    `Tracks: ${JSON.stringify(tracks.map((t, i) => trackSummary(t, i, analyses[i])))}`,
  ].join('\n');
}

/**
 * The plan from the answer, checked: an order holding every track once (missing ones appended), and for
 * each consecutive pair a transition whose exit / entry are points Reboxed proposed (or a time given,
 * put on the nearest bar), a length that fits before the end, a known style. Returns
 * {order, transitions: Map "from>to" -> {outAt, inAt, beats, style, why}, understood}.
 */
export function parseAutomixPlan(text, tracks, { keepOrder = false, beats = 16, analyses = [], styles = STYLES, extraIn = [] } = {}) {
  let data = null;
  try { data = JSON.parse(String(text).replace(/^```(json)?|```$/gm, '').trim()); } catch { data = null; }
  const n = tracks.length;
  const order = [];
  if (!keepOrder) for (const x of Array.isArray(data?.order) ? data.order : []) { const i = Number(x); if (Number.isInteger(i) && i >= 0 && i < n && !order.includes(i)) order.push(i); }
  for (let i = 0; i < n; i++) if (!order.includes(i)) order.push(i);
  const given = new Map();
  for (const t of Array.isArray(data?.transitions) ? data.transitions : []) { given.set(`${Number(t?.from)}>${Number(t?.to)}`, t); if (!given.has(`${Number(t?.from)}>`)) given.set(`${Number(t?.from)}>`, t); }
  const points = tracks.map((t, i) => mixPoints(t, analyses[i]?.phrases ?? []));
  const num = (v) => (v != null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
  const transitions = new Map();
  for (let k = 0; k + 1 < order.length; k++) {
    const ia = order[k]; const ib = order[k + 1];
    const a = tracks[ia]; const b = tracks[ib];
    const ga = toBeatgrid(a.beatgrid); const gb = toBeatgrid(b.beatgrid);
    // the transition for this pair, else the one given for the same outgoing track (its exit still holds)
    const exact = given.get(`${ia}>${ib}`);
    const g = exact ?? (given.get(`${ia}>`) ? { ...given.get(`${ia}>`), in: null, inAt: null } : {});
    const da = a.duration ?? 0; const db = b.duration ?? 0;
    const beat = ga ? ga.period : 60 / (a.bpm || 120);
    let outAt = points[ia].out.find((p) => p.id === g.out)?.at ?? null;
    if (outAt == null && num(g.outAt) != null) outAt = ga ? snapBar(ga, num(g.outAt)) : num(g.outAt);
    const end = musicEnd(a, analyses[ia]?.phrases ?? []);
    if (outAt != null && (outAt < da * 0.3 || outAt > end - 4 * beat)) outAt = null; // null: the Automix's own point
    const style = Object.hasOwn(styles, g.style) ? g.style : 'fade';
    // extraIn[i]: more entry points of track i (Remashed: where its vocals start)
    let inAt = [...points[ib].in, ...(extraIn[ib] ?? [])].find((p) => p.id === g.in)?.at ?? null;
    if (inAt == null && num(g.inAt) != null) inAt = gb ? snapBar(gb, num(g.inAt)) : num(g.inAt);
    if (inAt != null && (inAt < 0 || inAt > db * (style === 'mashup' ? 0.9 : 0.5))) inAt = null;
    // one phrase on one phrase: a 32-beat phrase of each track together (64 when asked), except for a cut
    const asked = BEATS.includes(Number(g.beats)) ? Number(g.beats) : beats;
    let len = g.style === 'cut' ? Math.min(asked, 8) : Math.max(asked, beats >= 32 ? 32 : 16);
    // the blend has to end with the outgoing music: too late, the exit moves back one 32-beat phrase
    // (the phrases stay together) rather than the blend getting shorter
    if (outAt != null) {
      const back = (t) => (ga ? ga.timeOf(Math.round(ga.indexAt(t)) - 32) : t - 32 * beat);
      while (outAt + len * beat > end + 0.2 && back(outAt) >= da * 0.4) outAt = back(outAt);
      while (len > 4 && outAt + len * beat > end + 0.2) len = BEATS[BEATS.indexOf(len) - 1];
    }
    transitions.set(`${ia}>${ib}`, { outAt, inAt, beats: len, style, why: String(g.why ?? '').slice(0, 120) });
  }
  return { order, transitions, understood: !!data };
}

// ---- saved AI sets: a playlist keeps Gemini's transitions to replay them later ----------------------

/** Plain object of a plan (Map "fromId>toId" -> transition), for a playlist saved with the library. */
export function mixToJson(plan) {
  const out = {};
  for (const [k, v] of plan ?? []) {
    if (!v) continue;
    out[k] = { outAt: v.outAt ?? null, inAt: v.inAt ?? null, beats: v.beats ?? null, style: v.style ?? null, ...(v.why ? { why: String(v.why).slice(0, 200) } : {}) };
  }
  return out;
}

/** The plan back from a playlist's saved mix (null when there is none). */
export function mixFromJson(mix) {
  const t = mix?.transitions;
  if (!t || typeof t !== 'object') return null;
  const m = new Map(Object.entries(t).filter(([k, v]) => /^[^>]+>[^>]+$/.test(k) && v && typeof v === 'object'));
  return m.size ? m : null;
}

/** How many consecutive pairs of the list still have their saved transition (the list may have been reordered). */
export function mixCoverage(ids, plan) {
  let n = 0;
  for (let i = 0; i + 1 < ids.length; i++) if (plan?.has(`${ids[i]}>${ids[i + 1]}`)) n++;
  return { kept: n, pairs: Math.max(0, ids.length - 1) };
}
