// A whole arrangement in one click, without any AI: the music of one track, the voice of another. The rule
// a DJ would follow: the voice leads to the drop. So the drop of the track that sings is laid on the drop
// of the one that plays: everything that was sung before the one now leads to the other, phrase after
// phrase, on the same lines of 32 beats. Then the drop is left alone (or given its hook), and a few
// actions make the turns. Several ideas from the same tracks; each is plain operations, checked like
// everything else. Pure.
import { extent, trackOf } from './project.js';

const r2 = (x) => Math.round(x * 100) / 100;
/** Beats sung between a and b. */
export const sungIn = (t, a, b) => t.sung.reduce((s, [x, y]) => s + Math.max(0, Math.min(b, y) - Math.max(a, x)), 0);

/** The parts of a track: [{what: 'groove'|'break'|'drop', at, end}]. A break of a bar or two inside a drop belongs to it. */
export function sectionsOf(t) {
  const out = [];
  for (const b of t.blocks) {
    const what = b.what === 'build' ? 'break' : b.what; const last = out.at(-1); const end = b.at + b.beats;
    if (last && Math.abs(last.end - b.at) < 0.01 && (last.what === what || b.beats < 16)) last.end = end; else out.push({ what, at: b.at, end });
  }
  // what follows a short piece may be the same thing again
  const l = []; for (const s of out) { const last = l.at(-1); if (last && last.what === s.what && Math.abs(last.end - s.at) < 0.01) last.end = s.end; else l.push({ ...s }); }
  return l;
}

/** Where the drops of a track start. A track without any (a song): where it is at its loudest, or its parts. */
function drops(t) { const s = sectionsOf(t); for (const what of ['drop', 'groove']) { const d = s.filter((x) => x.what === what); if (d.length) return d; } return s; }

/** Does a phrase go on through this beat? Then a cut there would break a word. */
const through = (t, b) => t.sung.some(([x, y]) => x < b - 0.6 && y > b + 0.4);

/**
 * Pieces of voice of `len` beats, best first: {from, score}. They start on lines of the track (its blocks,
 * or half of one), are sung most of the time and do not start in the middle of a phrase.
 */
export function takes(t, len) {
  const out = []; const [, last] = extent(t);
  for (const b of t.blocks) for (let k = 0; k < b.beats; k += 16) {
    const from = b.at + k; if (from + len > last) continue; const cov = sungIn(t, from, from + len) / len; if (cov < 0.35) continue;
    const start = t.sung.some(([x]) => x > from - 4.5 && x < from + 5); out.push({ from, score: r2(cov + (start ? 0.25 : 0) - (through(t, from) ? 0.2 : 0) - (k ? 0.1 : 0) + (b.what === 'drop' && cov > 0.6 ? 0.1 : 0)) });
  }
  return out.sort((a, b) => b.score - a.score || a.from - b.from);
}

/** The voice of `t` in [a, z) of the mashup, beat a being beat `from` of the voice: only where it sings, from the bar where it starts. */
function voiceClips(t, a, z, from) {
  const by = a - from; const l = []; const min = extent(t)[0];
  for (const [x, y] of t.sung) {
    const s = x + by; const e = y + by; if (e < a + 0.5 || s > z - 0.5) continue;
    const at = Math.max(a, Math.floor((s - 0.05) / 4) * 4); const end = Math.min(z, Math.ceil(e + 0.75)); const last = l.at(-1);
    if (last && at - last.end < 8) last.end = Math.max(last.end, end); else l.push({ at, end });
  }
  return l.filter((c) => c.end - c.at >= 2 && c.at - by >= min).map((c) => ({ track: t.ref, part: 'vocals', at: c.at, len: c.end - c.at, from: r2(c.at - by) }));
}
/** The last word before beat z: where it ends (null: nothing is sung in the 12 beats before). */
const lastWord = (clips, t, z) => { let e = null; for (const c of clips) if (c.track === t.ref && c.part === 'vocals') for (const [, y] of t.sung) { const q = Math.min(y - c.from + c.at, c.at + c.len); if (q <= z && q > z - 12 && q > c.at) e = Math.max(e ?? 0, q); } return e; };

const rough = (n) => { const x = Math.sin(n * 12.9898) * 43758.5453; return x - Math.floor(x); }; // the same number gives the same chance

/**
 * The voice from the end of a drop to the next one, on lines of 32 beats counted back from the drop. Each
 * line gets the piece of voice that suits it best, or none: pieces that follow each other in the song stay
 * together, the last one is best when it led to a drop there too, and what was already used comes last.
 */
function fill(t, u, { used, turn, plan, first }) {
  const [min, max] = extent(t); const lines = []; for (const b of t.blocks) for (let k = 0; k < b.beats; k += 16) if (b.at + k >= min && b.at + k + 32 <= max + 1) lines.push(b.at + k);
  const falls = new Set(sectionsOf(t).filter((s) => s.what === 'drop').map((s) => Math.round(s.at))); const slots = []; for (let z = u.line; z - u.start >= 8; z -= 32) slots.unshift([Math.max(u.start, z - 32), z]);
  const was = used.get(t.ref) ?? []; const cand = lines.map((from) => {
    const cov = sungIn(t, from, from + 32) / 32; const again = was.reduce((s, x) => s + Math.max(0, Math.min(x[1], from + 32) - Math.max(x[0], from)), 0) / 32;
    return { from, cov, good: cov < 0.2 ? -1 : cov - 0.45 * Math.min(1.5, again) + (turn ? 0.5 * (rough(from * 7 + turn * 131 + u.n) - 0.5) : 0), start: t.sung.some(([x]) => x > from - 4.5 && x < from + 6) ? 0.2 : 0, cut: through(t, from) ? 0.3 : 0, leads: falls.has(Math.round(from + 32)) ? 0.45 : 0, breaks: through(t, from + 32) ? 0.2 : 0 };
  });
  cand.push(null); // nobody sings
  const rest = (i) => { const [a] = slots[i]; const s = plan.find((x) => a >= x.at - 0.01 && a < x.at + x.len); const what = s?.what ?? 'groove'; return 0.3 + (first && i === 0 && slots.length > 2 ? 0.8 : 0) + (what === 'groove' && (i === 0 || !u.drop) ? 0.45 : 0) - (what === 'break' ? 0.15 : 0); };
  // the best ways so far, longer by one line each time; a way knows what it already used and how long it has been singing
  const over = (way, c) => way.reduce((s, k) => s + (cand[k] ? Math.max(0, 32 - Math.abs(cand[k].from - c.from)) / 32 : 0), 0);
  const link = (p, c) => { if (!c) return p ? -p.breaks : 0; if (p && Math.abs(p.from + 32 - c.from) < 0.01) return 0.35; return c.start - c.cut - (p ? p.breaks : 0); }; // a sentence is not cut in two
  let ways = [{ v: 0, way: [], sings: 0 }]; slots.forEach((slot, i) => {
    const short = (slot[1] - slot[0]) / 32; const end = i === slots.length - 1; const next = [];
    for (const w of ways) { const p = w.way.length ? cand[w.way.at(-1)] : null; cand.forEach((c, k) => next.push({ way: [...w.way, k], sings: c ? w.sings + 1 : 0, v: w.v + link(p, c) + (c ? short * c.good - 0.5 * over(w.way, c) + (end ? (u.drop ? c.leads : 0) - c.breaks : 0) : short * rest(i) + 0.12 * Math.min(4, w.sings)) })); }
    ways = next.sort((x, y) => y.v - x.v).slice(0, 80);
  });
  const { way } = ways[0]; const out = []; const runs = [];
  way.forEach((k, i) => { const c = cand[k]; if (!c) return; const [a, z] = slots[i]; const from = c.from + 32 - (z - a); const r = runs.at(-1); if (r && Math.abs(r.z - a) < 0.01 && Math.abs(r.from + r.z - r.a - from) < 0.01) r.z = z; else runs.push({ a, z, from }); });
  runs.forEach((r, i) => { // the end of a sentence that goes on a little over the line, when there is room
    const next = runs[i + 1]?.a ?? (u.drop ? u.line - 1 : u.line); let z = Math.min(r.z, i === runs.length - 1 && u.drop ? u.line - 1 : r.z); const by = r.a - r.from; const over = t.sung.find(([x, y]) => x + by < z - 0.5 && y + by > z); if (over && over[1] + by <= Math.min(next, z + 5)) z = Math.min(next, Math.ceil(over[1] + by + 0.5));
    out.push(...voiceClips(t, r.a, z, r.from)); was.push([r.from, r.from + r.z - r.a]);
  });
  used.set(t.ref, was); return out;
}

/** A track as it is, from its first bar: its music, its voice, its parts named. What the first track of a mashup gets. */
export function alone(t) {
  const first = t.blocks[0]?.at ?? 0; const last = t.blocks.length ? t.blocks.at(-1).at + t.blocks.at(-1).beats : extent(t)[1]; const marks = []; const n = { drop: 0, break: 0 };
  sectionsOf(t).forEach((s, i) => { if (s.what === 'groove') { if (!i) marks.push({ at: 0, name: 'Intro' }); return; } n[s.what]++; marks.push({ at: s.at - first, name: `${s.what === 'drop' ? 'Drop' : 'Break'}${n[s.what] > 1 ? ` ${n[s.what]}` : ''}` }); });
  return [{ do: 'arrange', clips: [{ track: t.ref, part: t.stems ? 'music' : 'full', at: 0, len: last - first, from: first }, ...(t.stems && t.sung.length ? [{ track: t.ref, part: 'vocals', at: 0, len: last - first, from: first }] : [])], actions: [], marks }];
}

/** What can be made of these tracks: ideas in the order they are offered. */
export function ideasFor(p) {
  const l = roles(p); if (!l) return []; const [base, voices] = l; const v = voices[0]; const out = ['breaks', 'hook', 'short'];
  if (voices.some((x) => sectionsOf(x).some((s) => s.what === 'drop' && s.end - s.at >= 32) && Math.abs(x.pitch) <= 3)) out.push('switch');
  if (base.sung.length && sungIn(base, ...extent(base)) > 48) { out.push('duet'); if (drops(v).length && v.blocks.length > 4) out.push('swap'); }
  return out;
}
/** Who plays, who sings: [base, voices] or null when nobody can sing over anybody. */
export function roles(p, base = null) {
  const can = p.tracks.filter((t) => t.stems && t.blocks.length); const b = base ? trackOf(p, base) : can[0]; if (!b || !can.includes(b)) return null;
  const voices = can.filter((t) => t !== b && sungIn(t, ...extent(t)) >= 16); return voices.length ? [b, voices] : null;
}

/**
 * An arrangement: {idea, base, ops: [arrange]} or null. o: {idea, turn (0, 1, 2…: other choices for the
 * same idea), base (the track that plays; the first one)}.
 */
export function propose(p, { idea = 'breaks', turn = 0, base: wanted = null } = {}) {
  if (idea === 'swap') { const r = roles(p, wanted); if (!r) return null; const x = propose(p, { idea: 'breaks', turn, base: r[1][0].ref }); return x && { ...x, idea: 'swap' }; }
  const r = roles(p, wanted); if (!r) return null; const [base, voices] = r; const used = new Map(); const clips = []; const actions = []; const marks = [];

  // ---- the music: the whole track, or its best parts put together
  const S = sectionsOf(base); const D = drops(base); const first = base.blocks[0].at; const last = S.at(-1).end; let plan = [];
  if (idea === 'short') {
    const d1 = D[0]; const d2 = D.length > 1 ? D[Math.min(D.length - 1, 1 + (turn % Math.max(1, D.length - 1)))] : null; const before = (d, n) => { const s = S.findIndex((x) => x.at === d.at); const b = S[s - 1]; return b ? Math.min(n, b.end - b.at) : 0; };
    const lead = before(d1, 64); const intro = Math.min(32, d1.at - lead - first); if (intro >= 16) plan.push({ what: 'groove', from: d1.at - lead - intro, len: intro }); if (lead) plan.push({ what: 'break', from: d1.at - lead, len: lead });
    plan.push({ what: 'drop', from: d1.at, len: Math.min(64, d1.end - d1.at) });
    if (d2) { const l2 = before(d2, 64) || 32; plan.push({ what: 'break', from: d2.at - l2, len: l2 }, { what: 'drop', from: d2.at, len: Math.min(64, d2.end - d2.at) }); }
    const out = S.at(-1); if (out.what === 'groove' && out.end - out.at >= 16) plan.push({ what: 'groove', from: out.at, len: Math.min(32, out.end - out.at) });
  } else plan = S.map((s) => ({ what: s.what, from: s.at, len: s.end - s.at }));
  let at = 0; for (const s of plan) { s.at = at; at += s.len; } const end = at;
  // pieces that follow each other in the track stay one clip
  for (const s of plan) { const c = clips.at(-1); if (c && Math.abs(c.from + c.len - s.from) < 0.01) c.len += s.len; else clips.push({ track: base.ref, part: 'music', at: s.at, len: s.len, from: s.from }); }

  // ---- the voices: everything between two drops leads to the next one
  const turns = []; const hasDrop = plan.some((x) => x.what === 'drop'); let from = 0;
  plan.forEach((s, i) => { if (s.what === 'drop' || (!hasDrop && s.what === 'groove' && i)) { turns.push({ line: s.at, start: from, drop: s, n: turns.length }); from = s.at + s.len; } });
  if (!turns.length || from < end - 47) turns.push({ line: end, start: from, drop: null, n: turns.length }); // what comes after the last drop
  const guests = turns.filter((u) => u.line - u.start >= 16);
  guests.forEach((u, i) => { u.voice = voices[i % voices.length]; u.sung = fill(u.voice, u, { used, turn, plan, first: i === 0 }); clips.push(...u.sung); });
  if (idea === 'duet') { // the voice of the track that plays answers where the other one is silent
    for (const [x, y] of base.sung) for (const c of clips.filter((q) => q.track === base.ref && q.part === 'music')) {
      let a = Math.max(c.at, Math.floor(x - 0.05) - c.from + c.at); const z = Math.min(c.at + c.len, Math.ceil(y + 0.75) - c.from + c.at); const mine = clips.filter((q) => q.part === 'vocals' && q.track !== base.ref && q.at < z + 1 && q.at + q.len > a - 1).sort((q, w) => q.at - w.at);
      for (const q of [...mine, { at: Infinity, len: 0 }]) { const stop = Math.min(z, q.at - 1); if (stop - a >= 7) clips.push({ track: base.ref, part: 'vocals', at: a, len: stop - a, from: r2(a - c.at + c.from) }); a = Math.max(a, q.at + q.len + 1); if (a >= z) break; }
    }
  }
  const bare = []; // drops nobody sings on: the track's own shouts stay in
  for (const u of turns) {
    if (!u.drop) continue; const len = u.drop.len; const t = voices[(u.n + (idea === 'hook' ? 0 : 1)) % voices.length];
    if (idea === 'hook' && len >= 32) { const l = takes(t, 32); const h = l[turn % Math.max(1, Math.min(3, l.length))]; if (h) { for (let k = turn % 2 && len >= 64 ? 32 : 0; k + 32 <= len; k += 64) clips.push(...voiceClips(t, u.drop.at + k, u.drop.at + k + 32, h.from)); continue; } }
    if (idea !== 'duet' && idea !== 'switch') bare.push(u.drop);
  }
  if (idea === 'switch') { // the last drop starts with one track and goes on with the other
    const u = turns.filter((x) => x.drop).at(-1); const t = voices.find((x) => sectionsOf(x).some((s) => s.what === 'drop' && s.end - s.at >= 32)); if (!u || !t) return null; const theirs = sectionsOf(t).filter((s) => s.what === 'drop' && s.end - s.at >= 32); const d = theirs[turn % theirs.length];
    const a = u.drop.len >= 96 ? 32 : u.drop.len >= 64 ? 32 : 0; const n = Math.min(d.end - d.at, 64, Math.max(32, u.drop.len - a)); const at0 = u.drop.at + a;
    for (const c of [...clips]) if (c.track === base.ref && c.part === 'music' && c.at < at0 + n && c.at + c.len > at0) { clips.splice(clips.indexOf(c), 1); if (at0 - c.at >= 1) clips.push({ ...c, len: at0 - c.at }); if (c.at + c.len - at0 - n >= 1) clips.push({ ...c, at: at0 + n, len: c.at + c.len - at0 - n, from: c.from + at0 + n - c.at }); }
    clips.push({ track: t.ref, part: 'music', at: at0, len: n, from: d.at }); marks.push({ at: at0, name: 'Switch' }); for (const x of turns) if (x.drop && x !== u) bare.push(x.drop);
  }
  for (const s of bare) for (const [x, y] of base.sung) { const a = Math.max(s.at, Math.floor(x - 0.05) - s.from + s.at); const z = Math.min(s.at + s.len, Math.ceil(y + 0.75) - s.from + s.at); if (z - a >= 2) clips.push({ track: base.ref, part: 'vocals', at: a, len: z - a, from: r2(a - s.at + s.from) }); }

  // ---- the turns
  const guest = (ref) => voices.find((v) => v.ref === ref);
  const falls = turns.filter((x) => x.drop);
  falls.forEach((u, i) => {
    const line = u.line; const v = clips.filter((c) => c.part === 'vocals' && guest(c.track) && c.at < line && c.at + c.len > line - 12).at(-1); const big = i === 0 || i === falls.length - 1;
    if (v) { const word = lastWord([v], guest(v.track), line); if (word !== null) { const b = Math.max(v.at, Math.ceil(word) - 1); if (line - Math.ceil(word) >= 2 || !big) actions.push({ type: 'echo', lane: `${v.track}:vocals`, at: b, len: 1, value: 0.75 }); else if (i % 2 && line - b <= 2.01) actions.push({ type: 'stutter', lane: `${v.track}:vocals`, at: line - 2, len: 1, value: 0.5 }); } }
    if (big && line >= 16) actions.push({ type: 'silence', lane: 'master', at: line - 1, len: 1 });
    const before = plan[plan.indexOf(u.drop) - 1]; if (before?.what === 'groove' && line >= 16) actions.push({ type: 'lowcut', lane: base.ref, at: line - 8, len: 8 });
  });
  if (idea === 'short') plan.forEach((s, i) => { const n = plan[i + 1]; if (n && s.what === 'drop' && Math.abs(s.from + s.len - n.from) > 0.01) actions.push({ type: 'filter', lane: base.ref, at: s.at + s.len - 8, len: 8, value: 'up' }); });
  const tail = plan.at(-1); if (tail.what === 'drop' || tail.from + tail.len < last - 0.5) actions.push({ type: 'fade', lane: 'master', at: end - Math.min(16, tail.len), len: Math.min(16, tail.len), value: 'out' });

  // ---- the names of the parts (they are the cue points in Reboxed)
  let nb = 0; let nd = 0; plan.forEach((s, i) => { const name = s.what === 'drop' ? (++nd > 1 ? `Drop ${nd}` : 'Drop') : s.what === 'break' ? (++nb > 1 ? `Break ${nb}` : 'Break') : i === 0 ? 'Intro' : i === plan.length - 1 ? 'Outro' : null; if (name) marks.push({ at: s.at, name }); });
  return { idea, base: base.ref, voices: [...new Set(clips.filter((c) => c.part === 'vocals' && c.track !== base.ref).map((c) => c.track))], ops: [{ do: 'arrange', clips, actions, marks }] };
}
