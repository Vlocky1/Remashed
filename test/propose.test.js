import test from 'node:test';
import assert from 'node:assert/strict';
import { apply, endOf, lengthOf, newProject } from '../src/shared/project.js';
import { ideasFor, propose, roles, sectionsOf, sungIn } from '../src/shared/propose.js';

/** A made-up track: parts as 'b64 g32 d64' (break, groove, drop: beats), sung as beats. */
const WHAT = { b: 'break', g: 'groove', d: 'drop' };
function source(id, shape, sung, o = {}) {
  const blocks = []; let at = 0; for (const x of shape.split(' ')) { const n = Number(x.slice(1)); for (let k = 0; k < n; k += 32) { blocks.push({ at: at + k, beats: Math.min(32, n - k), what: WHAT[x[0]] }); } at += n; }
  return { id, path: `C:\\music\\${id}.mp3`, title: id, artist: 'x', key: '8A', duration: (at * 60) / 160, grid: { bpm: 160, firstBeat: 0, beat: 1 }, stems: true, trim: -2, voiceGain: 3, blocks, sung, ...o };
}
const BASE = source('base', 'b64 g32 b32 d64 b32 g32 d64 g32', [[4, 60], [130, 160], [200, 222]]);
const SONG = source('song', 'g32 b64 d64 g32 b64 d64 g32', [[2, 30], [33, 62], [65, 94], [130, 158], [194, 222], [226, 254], [290, 316]]);
const both = (a = BASE, b = SONG) => [a, b].reduce((p, track) => apply(p, { do: 'addTrack', track }).project, newProject({ id: 'x' }));
const made = (p, x) => x.ops.reduce((q, op) => apply(q, op).project, p);
const covered = (clips, end) => { let z = 0; for (const c of clips.sort((a, b) => a.at - b.at)) { if (c.at > z + 1e-6) return z; z = Math.max(z, endOf(c)); } return z >= end - 1e-6 ? true : z; };

test('parts of a track: a bar of silence inside a drop does not cut it in two', () => {
  assert.deepEqual(sectionsOf({ blocks: [{ at: 0, beats: 32, what: 'drop' }, { at: 32, beats: 8, what: 'break' }, { at: 40, beats: 32, what: 'drop' }, { at: 72, beats: 32, what: 'groove' }] }).map((s) => [s.what, s.at, s.end]), [['drop', 0, 72], ['groove', 72, 104]]);
});

test('every idea is a whole mashup: music from end to end, one voice at a time, on the lines of both tracks', () => {
  const p = both(); const ideas = ideasFor(p); assert.deepEqual(ideas, ['breaks', 'hook', 'short', 'switch', 'duet', 'swap']);
  for (const idea of ideas) for (const turn of [0, 1, 2]) {
    const x = propose(p, { idea, turn }); const q = made(p, x); const name = `${idea} ${turn}`; const end = lengthOf(q); const guest = x.base === 'A' ? 'B' : 'A'; assert.ok(end >= 128, name);
    assert.equal(covered(q.clips.filter((c) => c.part === 'drums').map((c) => ({ ...c })), end), true, `${name}: a hole in the music`);
    const voices = q.clips.filter((c) => c.part === 'vocals').sort((a, b) => a.at - b.at); for (let i = 1; i < voices.length; i++) assert.ok(voices[i].at >= endOf(voices[i - 1]) - 1e-6, `${name}: two voices at ${voices[i].at}`);
    const theirs = voices.filter((c) => c.track === guest); const sung = theirs.reduce((s, c) => s + sungIn(q.tracks.find((t) => t.ref === guest), c.from, c.from + c.len), 0); assert.ok(sung >= 32, `${name}: ${sung} beats sung`);
    for (const c of theirs) { assert.equal((((c.at - c.from) % 16) + 16) % 16, 0, `${name}: off the lines at ${c.at}`); assert.equal(c.gain, 3); }
    const drops = q.marks.filter((m) => m.name.startsWith('Drop')); assert.ok(drops.length, name);
    // the voice is out before the drop, and (but for the hook) nobody else sings on it
    for (const d of drops) for (const c of theirs) assert.ok(endOf(c) <= d.at - 1 + 1e-6 || c.at >= d.at || (idea === 'hook'), `${name}: a voice runs into the drop at ${d.at}`);
    if (idea !== 'hook' && idea !== 'switch') for (const d of drops) assert.ok(!theirs.some((c) => c.at < d.at + 32 && endOf(c) > d.at + 1), `${name}: someone sings on the drop at ${d.at}`);
    assert.ok(q.actions.length >= 2 && q.actions.length <= 24, `${name}: ${q.actions.length} actions`);
    assert.deepEqual(propose(p, { idea, turn }), x, 'the same question has the same answer');
  }
});

test('another try gives something else, and the voice that led to a drop leads to one again', () => {
  const p = both(); const first = propose(p, {}); const lead = made(p, first).clips.filter((c) => c.track === 'B' && endOf(c) > 96 && endOf(c) <= 128).at(-1); assert.ok(lead); const line = lead.from + 128 - lead.at; assert.ok([96, 256].includes(line), `it leads to beat ${line} of the song`);
  const seen = new Set(); for (let turn = 0; turn < 6; turn++) seen.add(JSON.stringify(propose(p, { turn }).ops)); assert.ok(seen.size >= 3, `${seen.size} different`);
});

test('its own voice keeps its level, and stays on the drops', () => {
  const p = both(); const q = made(p, propose(p, {})); const own = q.clips.filter((c) => c.track === 'A' && c.part === 'vocals'); assert.ok(own.some((c) => c.at < 160 && endOf(c) > 130)); assert.ok(own.every((c) => c.gain === 0));
});

test('nobody to sing, no stems, one track, no drop: no proposal or a plain one, never an error', () => {
  const quiet = { ...SONG, sung: [] }; assert.equal(propose(both(BASE, quiet)), null); assert.equal(roles(both(BASE, { ...SONG, stems: false })), null); assert.deepEqual(ideasFor(apply(newProject({}), { do: 'addTrack', track: BASE }).project), []); assert.equal(propose(newProject({})), null);
  const flat = source('flat', 'g32 g32 g32 g32 g32', []); const p = both(flat, SONG); for (const idea of ideasFor(p)) { const x = propose(p, { idea }); if (x) assert.ok(lengthOf(made(p, x)) >= 96, idea); }
  const calm = source('calm', 'b32 b32 b32 b32', []); const p2 = both(calm, SONG); for (const idea of ideasFor(p2)) { const x = propose(p2, { idea }); if (x) made(p2, x); }
  const tiny = source('tiny', 'g16', []); const p3 = both(tiny, SONG); for (const idea of ideasFor(p3)) { const x = propose(p3, { idea }); if (x) made(p3, x); }
});
