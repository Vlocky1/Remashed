// A mashup as plain data, and everything that can be done to it. Positions and lengths are in beats of the
// mashup; `from` is a beat of the source, counted from its bar 1.1. The editor, the AI and the MCP server
// all go through apply(): one operation, checked the same way for everybody, gives a new project (the old
// one is untouched, which is all undo needs). Pure: no DOM, no clock, no file.
import { ACTIONS, actionValue } from './actions.js';
import { toBeatgrid } from './beatgrid.js';
import { parseKey, toCamelot } from './keys.js';
import { keyShift } from './remash.js';

export const PARTS = ['drums', 'bass', 'other', 'vocals'];
/** What goes with someone else's voice: everything but the vocals. */
export const MUSIC = ['drums', 'bass', 'other'];
/** 'full': the whole track as it is, for one that has no stems. */
export const LANE_PARTS = [...PARTS, 'full'];
export const MASTER = 'master';
export const LIMITS = { tracks: 6, clips: 2000, actions: 600, marks: 100, beats: 6000, shortest: 0.125 };
const EPS = 1e-6;
const REFS = 'ABCDEFGH';

const r4 = (x) => Math.round(x * 1e4) / 1e4;
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const text = (v, n) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
const num = (v, name) => { const x = typeof v === 'string' && v.trim() ? Number(v) : v; if (typeof x !== 'number' || !Number.isFinite(x)) throw new Error(`${name} must be a number`); return x; };
const opt = (v, name, d) => (v === undefined || v === null || v === '' ? d : num(v, name));

export const laneOf = (c) => `${c.track}:${c.part}`;
export const endOf = (x) => x.at + x.len;
export const trackOf = (p, ref) => p.tracks.find((t) => t.ref === ref) ?? null;

/** A new, empty mashup. */
export function newProject({ id, name = 'Mashup', now = 0 } = {}) {
  return { app: 'Remashed', kind: 'project', v: 1, id: id ?? `mash-${now.toString(36)}`, name: text(name, 120) || 'Mashup', created: now, updated: now, bpm: 128, key: '', about: { title: '', artist: '', genre: '' }, tracks: [], clips: [], actions: [], marks: [], mix: {} };
}

/** The whole bars of a source that hold sound: [first beat, last beat]. A little silence at both ends keeps clips on the bars. */
export function extent(t) {
  const g = toBeatgrid(t.grid);
  return [Math.floor(g.indexAt(0) / 4 + 0.01) * 4, Math.ceil(g.indexAt(t.duration) / 4 - 0.01) * 4];
}

// ---------------------------------------------------------------- checks

/** A track of a project, checked: what the mashup must know of it to play the same way anywhere. */
export function checkTrack(t, ref) {
  if (!t || typeof t !== 'object') throw new Error('Not a track');
  const grid = t.grid; const bpm = num(grid?.bpm, 'grid.bpm'); const first = num(grid?.firstBeat, 'grid.firstBeat');
  if (bpm < 30 || bpm > 400 || Math.abs(first) > 3600) throw new Error('The beat grid of the track makes no sense');
  const beats = Array.isArray(grid.beats) && grid.beats.length > 1 ? grid.beats.map(Number) : null;
  if (beats && (beats.length > 20000 || beats.some((x, i) => !Number.isFinite(x) || (i && x <= beats[i - 1])))) throw new Error('The beat grid of the track makes no sense');
  const duration = num(t.duration, 'duration'); if (duration <= 0 || duration > 7200) throw new Error('The length of the track makes no sense');
  const k = parseKey(t.key);
  const pairs = (l, max) => (Array.isArray(l) ? l : []).slice(0, max).filter((x) => Array.isArray(x) && Number.isFinite(x[0]) && Number.isFinite(x[1]) && x[1] > x[0]).map(([a, b]) => [r4(a), r4(b)]);
  return {
    ref, id: text(t.id, 200), path: text(t.path, 1000), title: text(t.title, 300) || 'Untitled', artist: text(t.artist, 300), genre: text(t.genre, 100),
    bpm: r4(bpm), key: k ? toCamelot(k) : '', duration: r4(duration), grid: { bpm, firstBeat: first, beat: 1, ...(beats ? { beats } : {}) },
    stems: t.stems !== false, trim: r4(clamp(opt(t.trim, 'trim', 0), -24, 24)), pitch: r4(clamp(opt(t.pitch, 'pitch', 0), -12, 12)),
    blocks: (Array.isArray(t.blocks) ? t.blocks : []).slice(0, 500).filter((b) => Number.isFinite(b?.at) && b.beats > 0).map((b) => ({ at: r4(b.at), beats: r4(b.beats), what: ['drop', 'groove', 'break', 'build'].includes(b.what) ? b.what : 'groove' })),
    sung: pairs(t.sung, 500),
    ...(Number.isFinite(t.voiceGain) ? { voiceGain: r4(clamp(t.voiceGain, -18, 18)) } : {}),
  };
}

/** Half or double time: a track counted at 100 BPM goes with one at 200, its beats are then counted twice as fast. */
export function sameCount(t, bpm) {
  const own = Number(t?.grid?.bpm); if (!(own > 0) || !(bpm > 0)) return t; const k = bpm / own > 1.45 ? 2 : bpm / own < 0.69 ? 0.5 : 1; if (k === 1) return t;
  const old = Array.isArray(t.grid.beats) ? t.grid.beats : null; const beats = old && (k === 2 ? old.flatMap((x, i) => (i + 1 < old.length ? [x, (x + old[i + 1]) / 2] : [x])) : old.filter((_, i) => i % 2 === 0));
  const blocks = (t.blocks ?? []).flatMap((b) => { const at = b.at * k; const n = b.beats * k; return Array.from({ length: Math.max(1, Math.ceil(n / 32 - 1e-6)) }, (_, i) => ({ ...b, at: at + i * 32, beats: Math.min(32, n - i * 32) })); });
  return { ...t, grid: { ...t.grid, bpm: own * k, ...(beats ? { beats } : {}) }, blocks, sung: (t.sung ?? []).map(([a, b]) => [a * k, b * k]) };
}

function checkLane(p, lane, whole = false) {
  const s = String(lane ?? '');
  if (whole && s === MASTER) return s;
  const [ref, part, more] = s.split(':');
  const t = trackOf(p, ref); if (!t || more !== undefined) throw new Error(`There is no lane ${s}`);
  if (part === undefined) { if (whole) return s; throw new Error(`Which part of ${s}? ${partsOf(t).map((x) => `${ref}:${x}`).join(', ')}`); }
  if (!partsOf(t).includes(part)) throw new Error(t.stems ? `There is no part ${part}: ${partsOf(t).join(', ')}` : `${t.title} has no stems: only ${ref}:full`);
  return s;
}
/** The parts of a track that can be on a lane. */
export const partsOf = (t) => (t.stems ? LANE_PARTS : ['full']);

/** A clip, checked against its source: it never asks for sound before its start or after its end. */
function checkClip(p, c, id) {
  const t = trackOf(p, String(c.track)); if (!t) throw new Error(`There is no track ${c.track}`);
  checkLane(p, `${c.track}:${c.part}`);
  let at = num(c.at, 'at'); let len = num(c.len, 'len'); let from = num(c.from, 'from');
  const [b0, b1] = extent(t);
  if (at < 0) { len += at; from -= at; at = 0; }
  if (from < b0) { const d = b0 - from; at += d; len -= d; from = b0; }
  len = Math.min(len, b1 - from, LIMITS.beats - at);
  if (!(len >= LIMITS.shortest - EPS)) throw new Error('The clip is outside its track');
  return {
    id, track: t.ref, part: c.part, at: r4(at), len: r4(len), from: r4(from),
    gain: r4(clamp(opt(c.gain, 'gain', 0), -36, 12)), pitch: r4(clamp(opt(c.pitch, 'pitch', c.part === 'drums' ? 0 : t.pitch), -12, 12)),
    fadeIn: r4(clamp(opt(c.fadeIn, 'fadeIn', 0), 0, len)), fadeOut: r4(clamp(opt(c.fadeOut, 'fadeOut', 0), 0, len)),
    ...(c.mute ? { mute: true } : {}), ...(c.group ? { group: text(c.group, 20) } : {}),
  };
}

function checkAction(p, a, id) {
  const type = String(a.type ?? ''); if (!Object.hasOwn(ACTIONS, type)) throw new Error(`There is no action ${type}: ${Object.keys(ACTIONS).join(', ')}`);
  const at = num(a.at, 'at'); let len = opt(a.len, 'len', ACTIONS[type].len);
  if (at < 0 || at >= LIMITS.beats) throw new Error('The action is outside the mashup');
  len = clamp(len, LIMITS.shortest, LIMITS.beats - at);
  const value = actionValue(type, a.value);
  return { id, lane: checkLane(p, a.lane, true), at: r4(at), len: r4(len), type, ...(value === null ? {} : { value }) };
}

const MARK = (m, id) => ({ id, at: r4(clamp(num(m.at, 'at'), 0, LIMITS.beats)), name: text(m.name, 40) || 'Mark' });

/** Gives ids that are free: c1, c2… for clips, a1… for actions, m1… for marks, g1… for clips that go together. */
function numbers(p) {
  const top = { c: 0, a: 0, m: 0, g: 0 };
  const see = (id) => { const m = /^([camg])(\d{1,9})$/.exec(String(id ?? '')); if (m) top[m[1]] = Math.max(top[m[1]], Number(m[2])); };
  for (const l of [p.clips, p.actions, p.marks]) for (const x of l) { see(x?.id); see(x?.group); }
  return (k) => `${k}${++top[k]}`;
}

// ---------------------------------------------------------------- pieces

const LANE_ORDER = Object.fromEntries(LANE_PARTS.map((x, i) => [x, i]));
const order = (a, b) => (a.track < b.track ? -1 : a.track > b.track ? 1 : LANE_ORDER[a.part] - LANE_ORDER[b.part] || a.at - b.at);

/** A piece [a, z) of a clip: the same sound at the same place. */
function piece(c, a, z) {
  const end = endOf(c); const len = z - a;
  return { ...c, at: r4(a), len: r4(len), from: r4(c.from + a - c.at), fadeIn: a > c.at + EPS ? 0 : Math.min(c.fadeIn, len), fadeOut: z < end - EPS ? 0 : Math.min(c.fadeOut, len) };
}

/** Clips with [a, b) of a lane left empty: a lane plays one clip at a time, the new one wins. */
function carve(clips, lane, a, b, keep, id) {
  const out = [];
  for (const c of clips) {
    const z = endOf(c);
    if (keep.has(c.id) || laneOf(c) !== lane || z <= a + EPS || c.at >= b - EPS) { out.push(c); continue; }
    const left = a - c.at >= LIMITS.shortest - EPS; if (left) out.push(piece(c, c.at, a));
    if (z - b >= LIMITS.shortest - EPS) out.push({ ...piece(c, b, z), ...(left ? { id: id('c') } : {}) });
  }
  return out;
}

/** Put clips in place: what was under them goes. */
function lay(p, fresh, id) {
  const keep = new Set(fresh.map((c) => c.id)); let rest = p.clips.filter((c) => !keep.has(c.id));
  for (const c of fresh) rest = carve(rest, laneOf(c), c.at, endOf(c), keep, id);
  // among themselves too: the last one asked for wins
  let mine = [];
  for (const c of fresh) { mine = carve(mine, laneOf(c), c.at, endOf(c), new Set([c.id]), id); mine.push(c); }
  p.clips = [...rest, ...mine].sort(order);
  if (p.clips.length > LIMITS.clips) throw new Error(`No more than ${LIMITS.clips} clips`);
  return p;
}

const KIND = (type) => (ACTIONS[type].kind === 'time' ? 'time' : type);
/** Put actions in place: two of the same type (or two that move the sound in time) never overlap on a lane. */
function layActions(p, fresh, id) {
  const keep = new Set(fresh.map((x) => x.id)); let rest = p.actions.filter((x) => !keep.has(x.id));
  for (const n of fresh) {
    rest = rest.flatMap((x) => {
      const z = endOf(x); const a = n.at; const b = endOf(n);
      if (x.lane !== n.lane || KIND(x.type) !== KIND(n.type) || z <= a + EPS || x.at >= b - EPS) return [x];
      const out = [];
      if (a - x.at >= LIMITS.shortest - EPS) out.push({ ...x, len: r4(a - x.at) });
      if (z - b >= LIMITS.shortest - EPS) out.push({ ...x, id: out.length ? id('a') : x.id, at: r4(b), len: r4(z - b) });
      return out;
    });
    rest.push(n);
  }
  p.actions = rest.sort((x, y) => x.at - y.at || (x.lane < y.lane ? -1 : 1));
  if (p.actions.length > LIMITS.actions) throw new Error(`No more than ${LIMITS.actions} actions`);
  return p;
}

const list = (v) => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]).map(String);
function clipsOf(p, op) {
  const ids = new Set(list(op.ids ?? op.id)); const l = p.clips.filter((c) => ids.has(c.id));
  if (!l.length) throw new Error(ids.size ? `There is no clip ${[...ids].join(', ')}` : 'Which clip? (id or ids)');
  return l;
}
function actionsOf(p, op) {
  const ids = new Set(list(op.ids ?? op.id)); const l = p.actions.filter((a) => ids.has(a.id));
  if (!l.length) throw new Error(ids.size ? `There is no action ${[...ids].join(', ')}` : 'Which action? (id or ids)');
  return l;
}
/** 'music' = drums, bass and the rest; 'all' = the four stems: a clip each, that move together. */
const partsAsked = (t, part) => (!t.stems ? ['full'] : part === 'music' ? MUSIC : part === 'all' ? PARTS : [String(part ?? 'vocals')]);

/** Clips that take the place of copies: new ids, and new groups for those that go together. */
function copies(clips, by, id) {
  const groups = new Map();
  return clips.map((c) => ({ ...c, id: id('c'), at: r4(c.at + by), ...(c.group ? { group: groups.get(c.group) ?? groups.set(c.group, id('g')).get(c.group) } : {}) }));
}

// ---------------------------------------------------------------- operations

const OPS = {
  setName(p, { name }) { p.name = text(name, 120); if (!p.name) throw new Error('A name is needed'); },
  setAbout(p, o) { p.about = { title: text(o.title ?? p.about.title, 200), artist: text(o.artist ?? p.about.artist, 200), genre: text(o.genre ?? p.about.genre, 80) }; },
  setTempo(p, { bpm }) { const x = num(bpm, 'bpm'); if (x < 40 || x > 300) throw new Error('The tempo must be between 40 and 300 BPM'); p.bpm = r4(x); },
  /** The key of the mashup: every track is brought to it by the smallest shift (never the drums). */
  setKey(p, { key }) {
    const k = parseKey(key); if (!k) throw new Error(`${key} is not a key`);
    p.key = toCamelot(k);
    p.tracks = p.tracks.map((t) => ({ ...t, pitch: keyShift(t.key, p.key)?.shift ?? 0 }));
    const pitch = Object.fromEntries(p.tracks.map((t) => [t.ref, t.pitch]));
    p.clips = p.clips.map((c) => (c.part === 'drums' || c.pitch === pitch[c.track] ? c : { ...c, pitch: pitch[c.track] }));
  },

  /** The first one gives its tempo and its key to the mashup; the others are counted at the same speed and brought to its key. */
  addTrack(p, { track, ref }, id, made) {
    if (p.tracks.length >= LIMITS.tracks) throw new Error(`No more than ${LIMITS.tracks} tracks in a mashup`);
    const free = [...REFS].find((x) => !trackOf(p, x)); const name = ref && REFS.includes(ref) && !trackOf(p, ref) ? ref : free;
    const first = !p.tracks.length; const raw = first ? track : sameCount(track, p.bpm);
    const t = checkTrack({ ...raw, pitch: raw?.pitch ?? (first ? 0 : keyShift(raw?.key, p.key)?.shift ?? 0) }, name);
    if (first) { p.bpm = r4(t.grid.bpm); p.key = t.key; }
    p.tracks = [...p.tracks, t].sort((a, b) => (a.ref < b.ref ? -1 : 1)); made.push(t.ref);
  },
  removeTrack(p, { ref }) {
    if (!trackOf(p, ref)) throw new Error(`There is no track ${ref}`);
    const mine = (lane) => lane === ref || lane.startsWith(`${ref}:`);
    p.tracks = p.tracks.filter((t) => t.ref !== ref); p.clips = p.clips.filter((c) => c.track !== ref); p.actions = p.actions.filter((a) => !mine(a.lane));
    p.mix = Object.fromEntries(Object.entries(p.mix).filter(([l]) => !mine(l)));
  },
  /** trim (dB), pitch (semitones, for all its clips but the drums), nudge (ms: later when positive), bar (its bars start this many beats later). */
  setTrack(p, { ref, trim, pitch, nudge, bar, key }) {
    const t = trackOf(p, ref); if (!t) throw new Error(`There is no track ${ref}`);
    const next = { ...t };
    if (trim !== undefined) next.trim = r4(clamp(num(trim, 'trim'), -24, 24));
    if (key !== undefined) { const k = parseKey(key); if (!k) throw new Error(`${key} is not a key`); next.key = toCamelot(k); }
    if (pitch !== undefined) {
      next.pitch = r4(clamp(num(pitch, 'pitch'), -12, 12));
      p.clips = p.clips.map((c) => (c.track === ref && c.part !== 'drums' ? { ...c, pitch: next.pitch } : c));
    }
    if (nudge !== undefined) { // the sound comes later: its beats are found earlier in the file
      const s = clamp(num(nudge, 'nudge'), -500, 500) / 1000; const g = next.grid;
      next.grid = { ...g, firstBeat: g.firstBeat - s, ...(g.beats ? { beats: g.beats.map((x) => x - s) } : {}) };
    }
    if (bar !== undefined) { // beat 0 becomes another beat: everything that counts from it follows
      const n = Math.round(clamp(num(bar, 'bar'), -64, 64)); const g = toBeatgrid(next.grid); const beats = next.grid.beats;
      next.grid = beats && n > 0 && n < beats.length - 2 ? { ...next.grid, firstBeat: beats[n], beats: beats.slice(n) }
        : beats && n < 0 ? { ...next.grid, firstBeat: g.timeOf(n), beats: [...Array.from({ length: -n }, (_, i) => g.timeOf(n + i)), ...beats] }
          : { ...next.grid, firstBeat: g.timeOf(n) };
      next.blocks = next.blocks.map((b) => ({ ...b, at: r4(b.at - n) })); next.sung = next.sung.map(([a, b]) => [r4(a - n), r4(b - n)]);
    }
    p.tracks = p.tracks.map((x) => (x === t ? next : x));
  },
  /** Another copy of the same track (its file moved, the collection was imported again). */
  relink(p, { ref, id, path }) {
    const t = trackOf(p, ref); if (!t) throw new Error(`There is no track ${ref}`);
    p.tracks = p.tracks.map((x) => (x === t ? { ...t, id: text(id, 200), path: text(path, 1000) } : x));
  },

  /** part: drums, bass, other, vocals, full; music (all but the vocals) or all (the four stems) give clips that move together. */
  addClip(p, op, id, made) {
    const t = trackOf(p, String(op.track)); if (!t) throw new Error(`There is no track ${op.track}`);
    const parts = partsAsked(t, op.part); const group = parts.length > 1 ? id('g') : undefined; const fresh = [];
    // a voice over someone else's music is brought to the level where it sits well; over its own it is right as it is
    const over = parts.length === 1 && parts[0] === 'vocals' && op.gain === undefined && t.voiceGain && !p.clips.some((c) => c.track === t.ref && c.part === 'other' && c.at < num(op.at, 'at') + num(op.len, 'len') && endOf(c) > op.at) ? { gain: t.voiceGain } : {};
    for (const part of parts) fresh.push(checkClip(p, { ...op, ...over, part, group: group ?? op.group, ...(part === 'drums' ? { pitch: op.pitch && parts.length === 1 ? op.pitch : 0 } : {}) }, id('c')));
    lay(p, fresh, id); made.push(...fresh.map((c) => c.id));
  },
  /** by: beats to the right (left when negative), or at: where the first one goes. */
  moveClips(p, op, id, made) {
    const l = clipsOf(p, op); const first = Math.min(...l.map((c) => c.at));
    let by = op.at !== undefined ? num(op.at, 'at') - first : num(op.by, 'by');
    by = clamp(by, -first, LIMITS.beats - Math.max(...l.map(endOf)));
    lay(p, l.map((c) => ({ ...c, at: r4(c.at + by) })), id); made.push(...l.map((c) => c.id));
  },
  /** edge: 'start' or 'end', moved by that many beats; the sound stays where it is. */
  trimClips(p, op, id, made) {
    const l = clipsOf(p, op); const start = op.edge === 'start'; if (!start && op.edge !== 'end') throw new Error("edge must be 'start' or 'end'");
    let by = num(op.by, 'by');
    for (const c of l) {
      const [b0, b1] = extent(trackOf(p, c.track)); const slack = c.len - LIMITS.shortest;
      by = start ? clamp(by, -Math.min(c.at, c.from - b0), slack) : clamp(by, -slack, Math.min(b1 - c.from - c.len, LIMITS.beats - endOf(c)));
    }
    const fresh = l.map((c) => { const n = start ? { ...c, at: r4(c.at + by), from: r4(c.from + by), len: r4(c.len - by) } : { ...c, len: r4(c.len + by) }; n.fadeIn = Math.min(n.fadeIn, n.len); n.fadeOut = Math.min(n.fadeOut, n.len); return n; });
    lay(p, fresh, id); made.push(...l.map((c) => c.id));
  },
  splitClips(p, op, id, made) {
    const at = num(op.at, 'at'); const l = clipsOf(p, op).filter((c) => at - c.at >= LIMITS.shortest - EPS && endOf(c) - at >= LIMITS.shortest - EPS);
    if (!l.length) throw new Error('Nothing to split there');
    const groups = new Map(); const ids = new Set(l.map((c) => c.id));
    p.clips = p.clips.flatMap((c) => {
      if (!ids.has(c.id)) return [c];
      const right = { ...piece(c, at, endOf(c)), id: id('c') };
      if (c.group) right.group = groups.get(c.group) ?? groups.set(c.group, id('g')).get(c.group);
      made.push(right.id); return [piece(c, c.at, at), right];
    }).sort(order);
  },
  /** at: where the copy goes (right after the last one by default); times: how many copies. */
  duplicateClips(p, op, id, made) {
    const l = clipsOf(p, op); const a = Math.min(...l.map((c) => c.at)); const z = Math.max(...l.map(endOf));
    const n = Math.round(clamp(opt(op.times, 'times', 1), 1, 64)); const to = op.at !== undefined ? num(op.at, 'at') : z;
    if (to < 0) throw new Error('at must be 0 or more');
    const fresh = []; for (let k = 0; k < n; k++) fresh.push(...copies(l, to - a + k * (z - a), id));
    lay(p, fresh.filter((c) => endOf(c) <= LIMITS.beats), id); made.push(...fresh.map((c) => c.id));
  },
  deleteClips(p, op) { const l = new Set(clipsOf(p, op)); p.clips = p.clips.filter((c) => !l.has(c)); },
  /** gain (dB), pitch (semitones), fadeIn, fadeOut (beats), mute, from (beat of the source it starts on). */
  setClips(p, op, id, made) {
    const l = clipsOf(p, op); const o = {};
    for (const k of ['gain', 'pitch', 'fadeIn', 'fadeOut', 'from']) if (op[k] !== undefined) o[k] = num(op[k], k);
    if (op.mute !== undefined) o.mute = !!op.mute;
    if (op.together !== undefined) o.group = op.together ? id('g') : undefined;
    const fresh = new Map(l.map((c) => { const n = checkClip(p, { ...c, ...o }, c.id); if (o.group === undefined && 'group' in o) delete n.group; if (o.mute === false) delete n.mute; return [c.id, { ...n, at: c.at, len: r4(Math.min(n.len, c.len)) }]; }));
    p.clips = p.clips.map((c) => fresh.get(c.id) ?? c); made.push(...fresh.keys());
  },

  /** type, at, len and value: see ACTIONS. lane: 'A:vocals', 'A' (the whole track) or 'master'. */
  addAction(p, op, id, made) { const a = checkAction(p, { ...op, lane: op.lane ?? MASTER }, id('a')); layActions(p, [a], id); made.push(a.id); },
  setAction(p, op, id, made) {
    const l = actionsOf(p, op); const o = {}; for (const k of ['lane', 'at', 'len', 'type', 'value']) if (op[k] !== undefined) o[k] = op[k];
    if (o.type !== undefined && o.value === undefined) o.value = null; // another type: its own usual value
    if (op.by !== undefined) { const by = Math.max(num(op.by, 'by'), -Math.min(...l.map((a) => a.at))); layActions(p, l.map((a) => checkAction(p, { ...a, ...o, at: a.at + by }, a.id)), id); } else layActions(p, l.map((a) => checkAction(p, { ...a, ...o }, a.id)), id);
    made.push(...l.map((a) => a.id));
  },
  deleteActions(p, op) { const l = new Set(actionsOf(p, op)); p.actions = p.actions.filter((a) => !l.has(a)); },

  /** The level of a lane, of a whole track or of the master (dB), or its mute. */
  setLane(p, { lane, gain, mute }) {
    const l = checkLane(p, lane, true); const m = { ...(p.mix[l] ?? {}) };
    if (gain !== undefined) m.gain = r4(clamp(num(gain, 'gain'), -60, 12)); if (mute !== undefined) m.mute = !!mute;
    if (!m.gain) delete m.gain; if (!m.mute) delete m.mute;
    p.mix = { ...p.mix, [l]: m }; if (!Object.keys(m).length) delete p.mix[l];
  },

  /** Opens a hole of `len` beats at `at`: everything after it moves right. */
  insertTime(p, op, id) {
    const at = num(op.at, 'at'); const len = num(op.len, 'len'); if (at < 0 || !(len > 0)) throw new Error('Where, and how long?');
    if (Math.max(0, ...p.clips.map(endOf)) + len > LIMITS.beats) throw new Error('The mashup would be too long');
    p.clips = p.clips.flatMap((c) => (endOf(c) <= at + EPS ? [c] : c.at >= at - EPS ? [{ ...c, at: r4(c.at + len) }]
      : [at - c.at, endOf(c) - at].some((x) => x < LIMITS.shortest - EPS) ? [c] : [piece(c, c.at, at), { ...piece(c, at, endOf(c)), id: id('c'), at: r4(at + len) }])).sort(order);
    const move = (x) => (x.at >= at - EPS ? { ...x, at: r4(x.at + len) } : x); p.actions = p.actions.map(move); p.marks = p.marks.map(move);
  },
  /** Takes [at, at + len) out: everything after it moves left. */
  deleteTime(p, op, id) {
    const at = num(op.at, 'at'); const len = num(op.len, 'len'); if (at < 0 || !(len > 0)) throw new Error('Where, and how long?');
    const z = at + len; let clips = p.clips;
    for (const lane of new Set(clips.map(laneOf))) clips = carve(clips, lane, at, z, new Set(), id);
    p.clips = clips.map((c) => (c.at >= z - EPS ? { ...c, at: r4(c.at - len) } : c)).sort(order);
    p.actions = p.actions.flatMap((x) => {
      if (endOf(x) <= at + EPS) return [x]; if (x.at >= z - EPS) return [{ ...x, at: r4(x.at - len) }];
      const keep = Math.max(0, at - x.at) + Math.max(0, endOf(x) - z); return keep >= LIMITS.shortest ? [{ ...x, at: r4(Math.min(x.at, at)), len: r4(keep) }] : [];
    });
    p.marks = p.marks.flatMap((m) => (m.at < at + EPS ? [m] : m.at >= z - EPS ? [{ ...m, at: r4(m.at - len) }] : []));
  },

  setMark(p, op, id, made) {
    const old = op.id ? p.marks.find((m) => m.id === String(op.id)) : null; if (op.id && !old) throw new Error(`There is no mark ${op.id}`);
    const m = MARK({ ...old, ...op }, old?.id ?? id('m')); if (!old && p.marks.length >= LIMITS.marks) throw new Error(`No more than ${LIMITS.marks} marks`);
    p.marks = [...p.marks.filter((x) => x !== old && Math.abs(x.at - m.at) > 0.01), m].sort((a, b) => a.at - b.at); made.push(m.id);
  },
  deleteMark(p, op) { const n = p.marks.length; p.marks = p.marks.filter((m) => m.id !== String(op.id)); if (p.marks.length === n) throw new Error(`There is no mark ${op.id}`); },

  /** A whole arrangement in one go, in place of the one there is: {clips, actions, marks}. */
  arrange(p, { clips = [], actions = [], marks = [] }, id, made) {
    if (!Array.isArray(clips) || !Array.isArray(actions) || !Array.isArray(marks)) throw new Error('clips, actions and marks are lists');
    p.clips = []; p.actions = []; p.marks = [];
    for (const c of clips) OPS.addClip(p, c, id, made);
    for (const a of actions) OPS.addAction(p, a, id, []);
    for (const m of marks) OPS.setMark(p, { at: m.at, name: m.name }, id, []);
  },
  /** Nothing left on the timeline (the tracks stay). */
  clear(p) { p.clips = []; p.actions = []; p.marks = []; },
};
export const OP_NAMES = Object.keys(OPS);

/**
 * One operation {do: 'addClip', …} on a project: {project (a new one), made (ids of what was made or changed)}.
 * An error says what is wrong; the project is then unchanged.
 */
export function apply(project, op) {
  const fn = op && Object.hasOwn(OPS, op.do) ? OPS[op.do] : null;
  if (!fn) throw new Error(`There is no operation ${op?.do}: ${OP_NAMES.join(', ')}`);
  const p = { ...project }; const made = [];
  fn(p, op, numbers(project), made);
  return { project: p, made };
}

/** Several operations in a row (from an AI): those that make no sense are left out and told. */
export function applyAll(project, ops) {
  const errors = []; const made = []; let done = 0;
  for (const [i, op] of (Array.isArray(ops) ? ops : []).slice(0, 500).entries()) {
    try { const r = apply(project, op); project = r.project; made.push(...r.made); done++; } catch (err) { errors.push(`${i + 1}. ${op?.do ?? '?'}: ${err.message}`); }
  }
  return { project, made, done, errors };
}

// ---------------------------------------------------------------- reading

/**
 * A project read from a file, checked piece by piece: never trusted. {project, left} (left: how many
 * things made no sense and were left out). Throws when it is not a Remashed project at all.
 */
export function checkProject(data) {
  if (!data || data.app !== 'Remashed' || data.kind !== 'project') throw new Error('This is not a Remashed project');
  if (Number(data.v) > 1) throw new Error('This project was made with a newer Remashed: update it first');
  const when = (x) => (Number.isFinite(x) && x > 0 ? x : 0);
  const p = newProject({ id: /^[\w-]{1,64}$/.test(data.id ?? '') ? data.id : undefined, name: data.name, now: when(data.created) });
  p.updated = when(data.updated); p.about = { title: text(data.about?.title, 200), artist: text(data.about?.artist, 200), genre: text(data.about?.genre, 80) };
  let left = 0; const some = (l, max) => { const a = Array.isArray(l) ? l : []; if (a.length > max) left += a.length - max; return a.slice(0, max); };
  const attempt = (fn) => { try { fn(); } catch { left++; } };
  for (const t of some(data.tracks, LIMITS.tracks)) attempt(() => { const ref = String(t?.ref ?? ''); if (ref.length !== 1 || !REFS.includes(ref) || trackOf(p, ref)) throw new Error('ref'); p.tracks.push(checkTrack(t, ref)); });
  if (Number.isFinite(data.bpm) && data.bpm >= 40 && data.bpm <= 300) p.bpm = r4(data.bpm); else if (p.tracks.length) { p.bpm = r4(p.tracks[0].grid.bpm); left++; }
  const k = parseKey(data.key); p.key = k ? toCamelot(k) : '';
  const seen = new Set(); const free = numbers({ clips: some(data.clips, LIMITS.clips), actions: some(data.actions, LIMITS.actions), marks: some(data.marks, LIMITS.marks) });
  const own = (id, letter) => { const ok = typeof id === 'string' && new RegExp(`^${letter}\\d{1,9}$`).test(id) && !seen.has(id); const n = ok ? id : free(letter); seen.add(n); return n; };
  const clips = []; for (const c of some(data.clips, LIMITS.clips)) attempt(() => clips.push(checkClip(p, c, own(c?.id, 'c'))));
  lay(p, clips, free);
  const actions = []; for (const a of some(data.actions, LIMITS.actions)) attempt(() => actions.push(checkAction(p, a, own(a?.id, 'a'))));
  layActions(p, actions, free);
  for (const m of some(data.marks, LIMITS.marks)) attempt(() => p.marks.push(MARK(m, own(m?.id, 'm'))));
  p.marks.sort((a, b) => a.at - b.at);
  for (const [lane, m] of Object.entries(data.mix && typeof data.mix === 'object' ? data.mix : {}).slice(0, 60)) attempt(() => OPS.setLane(p, { lane, gain: m?.gain ?? 0, mute: !!m?.mute }));
  return { project: p, left };
}

const plain = (s) => String(s ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const place = (s) => String(s ?? '').replace(/\//g, '\\').toLowerCase();

/**
 * The tracks of a project in the collection of today: by id, else by file, else by title and artist (about
 * the same length). {project, missing: [tracks that are nowhere]}.
 */
export function findTracks(project, library) {
  const byId = new Map(library.map((t) => [t.id, t])); let byPath = null; let byName = null; const missing = []; let p = project;
  const near = (a, t) => !(a.duration > 0) || Math.abs(a.duration - t.duration) < 2;
  for (const t of project.tracks) {
    const same = byId.get(t.id);
    if (same && (place(same.path) === place(t.path) || near(same, t))) { if (same.path !== t.path) p = apply(p, { do: 'relink', ref: t.ref, id: t.id, path: same.path }).project; continue; }
    byPath ??= new Map(library.map((x) => [place(x.path), x])); byName ??= new Map(library.map((x) => [`${plain(x.title)}|${plain(x.artist)}`, x]));
    const named = byName.get(`${plain(t.title)}|${plain(t.artist)}`);
    const other = (t.path && byPath.get(place(t.path))) || (named && near(named, t) ? named : null);
    if (other) p = apply(p, { do: 'relink', ref: t.ref, id: other.id, path: other.path }).project; else missing.push(t);
  }
  return { project: p, missing };
}

// ---------------------------------------------------------------- what the others ask of a project

/** Beats from 0 to the end of the last clip. */
export const lengthOf = (p) => p.clips.reduce((m, c) => (c.mute ? m : Math.max(m, endOf(c))), 0);
export const secondsPerBeat = (p) => 60 / p.bpm;

/** The lanes to show, track by track: {ref, track, parts}. A part is shown when it has a clip, an action or a level. */
export function lanesOf(p, shown = {}) {
  return p.tracks.map((track) => {
    const used = new Set(p.clips.filter((c) => c.track === track.ref).map((c) => c.part));
    for (const l of [...p.actions.map((a) => a.lane), ...Object.keys(p.mix)]) if (l.startsWith(`${track.ref}:`)) used.add(l.slice(2));
    for (const x of shown[track.ref] ?? []) used.add(x);
    return { ref: track.ref, track, parts: partsOf(track).filter((x) => used.has(x)) };
  });
}

/** Where blocks of 32 beats start: they are counted again from each mark, as a DJ counts from the drop. */
export function blockLines(p, end = lengthOf(p), size = 32) {
  const starts = [...new Set([0, ...p.marks.map((m) => m.at)])].filter((x) => x <= end).sort((a, b) => a - b); const out = [];
  starts.forEach((s, i) => { const z = starts[i + 1] ?? end + 0.01; for (let x = s; x < z - 1e-3; x += size) out.push(r4(x)); });
  return out;
}

/** The nearest place to put something: unit in beats, or 'block' for the lines above. */
export function snap(p, at, unit) {
  if (unit === 'block') { const l = blockLines(p, Math.max(lengthOf(p), at) + 32); return l.reduce((b, x) => (Math.abs(x - at) < Math.abs(b - at) ? x : b), l[0] ?? 0); }
  return unit > 0 ? Math.max(0, r4(Math.round(at / unit) * unit)) : Math.max(0, r4(at));
}

/** The clips that move with these: the ones of the same groups. */
export function together(p, ids) {
  const want = new Set(ids); const groups = new Set(p.clips.filter((c) => want.has(c.id) && c.group).map((c) => c.group));
  return p.clips.filter((c) => want.has(c.id) || groups.has(c.group)).map((c) => c.id);
}

/** Undo and redo: the projects as they were, with what was done to each. */
export class History {
  constructor(project, max = 300) { this.max = max; this.reset(project); }
  reset(project) { this.list = [{ project, label: '', merge: null }]; this.at = 0; this.saved = project; }
  get project() { return this.list[this.at].project; }
  get canUndo() { return this.at > 0; }
  get canRedo() { return this.at < this.list.length - 1; }
  /** What undo / redo would take back or do again. */
  get undoLabel() { return this.canUndo ? this.list[this.at].label : ''; }
  get redoLabel() { return this.canRedo ? this.list[this.at + 1].label : ''; }
  get dirty() { return this.project !== this.saved; }
  /** merge: a slider or a name being typed gives one step, not fifty. */
  push(project, label = '', merge = null) {
    if (project === this.project) return;
    const top = this.list[this.at]; const same = merge && top.merge === merge && this.at === this.list.length - 1 && this.at > 0 && top.project !== this.saved;
    this.list.length = this.at + 1;
    if (same) this.list[this.at] = { project, label, merge }; else { this.list.push({ project, label, merge }); this.at++; }
    if (this.list.length > this.max) { this.list.shift(); this.at--; }
  }
  undo() { if (this.canUndo) this.at--; return this.project; }
  redo() { if (this.canRedo) this.at++; return this.project; }
}
