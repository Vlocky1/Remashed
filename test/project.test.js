// The mashup as data: every operation, what it refuses, undo, and reading a file that cannot be trusted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { apply, applyAll, blockLines, checkProject, extent, findTracks, History, lanesOf, lengthOf, newProject, snap, together } from '../src/shared/project.js';
import { ACTIONS } from '../src/shared/actions.js';

const track = (o = {}) => ({ id: 'lib-a', path: 'C:\\Music\\a.mp3', title: 'Night Drive', artist: 'One', bpm: 150, key: '8A', duration: 201, grid: { bpm: 150, firstBeat: 0.4, beat: 1 }, blocks: [{ at: 0, beats: 32, what: 'groove' }], sung: [[64, 96]], ...o });
const two = () => { let p = newProject({ id: 'mash-1', name: 'Test' }); p = apply(p, { do: 'addTrack', track: track() }).project; return apply(p, { do: 'addTrack', track: track({ id: 'lib-b', path: 'C:\\Music\\b.mp3', title: 'Golden Hour', artist: 'Two', key: '10A', grid: { bpm: 152, firstBeat: 0.1, beat: 1 }, pitch: -2 }) }).project; };
const run = (p, ...ops) => ops.reduce((q, o) => apply(q, o).project, p);
const at = (p, lane) => p.clips.filter((c) => `${c.track}:${c.part}` === lane).map((c) => [c.at, c.len, c.from]);

test('the first track gives the tempo and the key; music = drums, bass and the rest, that move together', () => {
  let p = two(); assert.equal(p.bpm, 150); assert.equal(p.key, '8A'); assert.deepEqual(p.tracks.map((t) => t.ref), ['A', 'B']);
  const r = apply(p, { do: 'addClip', track: 'A', part: 'music', at: 0, len: 128, from: 0 }); p = r.project;
  assert.equal(r.made.length, 3); assert.deepEqual(p.clips.map((c) => c.part), ['drums', 'bass', 'other']); assert.equal(new Set(p.clips.map((c) => c.group)).size, 1);
  assert.deepEqual(together(p, [p.clips[0].id]).length, 3);
  p = apply(p, { do: 'addClip', track: 'B', part: 'vocals', at: 32, len: 32, from: 64 }).project;
  assert.equal(p.clips.at(-1).pitch, -2, 'the key shift of its track'); assert.equal(lengthOf(p), 128);
  assert.deepEqual(lanesOf(p).map((l) => [l.ref, l.parts]), [['A', ['drums', 'bass', 'other']], ['B', ['vocals']]]);
});

test('a project is never changed in place', () => {
  const p = two(); const frozen = JSON.stringify(p);
  for (const op of [{ do: 'addClip', track: 'A', part: 'music', at: 0, len: 8, from: 0 }, { do: 'setTempo', bpm: 140 }, { do: 'setKey', key: 'Am' }, { do: 'removeTrack', ref: 'B' }, { do: 'setLane', lane: 'A', gain: -3 }, { do: 'setMark', at: 4, name: 'x' }]) apply(p, op);
  assert.equal(JSON.stringify(p), frozen);
});

test('a lane plays one clip at a time: the new one takes the place', () => {
  let p = run(two(), { do: 'addClip', track: 'B', part: 'vocals', at: 0, len: 64, from: 0 }, { do: 'addClip', track: 'B', part: 'vocals', at: 16, len: 16, from: 100 });
  assert.deepEqual(at(p, 'B:vocals'), [[0, 16, 0], [16, 16, 100], [32, 32, 32]]); assert.equal(new Set(p.clips.map((c) => c.id)).size, 3);
  p = run(p, { do: 'moveClips', ids: ['c2'], by: 200 }); assert.deepEqual(at(p, 'B:vocals'), [[0, 16, 0], [32, 32, 32], [216, 16, 100]]);
});

test('move, trim, split, copy, delete', () => {
  let p = run(two(), { do: 'addClip', track: 'A', part: 'music', at: 32, len: 64, from: 32 });
  const ids = p.clips.map((c) => c.id);
  p = run(p, { do: 'moveClips', ids, by: -100 }); assert.deepEqual(at(p, 'A:bass'), [[0, 64, 32]], 'never before the start');
  p = run(p, { do: 'trimClips', ids, edge: 'start', by: 8 }); assert.deepEqual(at(p, 'A:drums'), [[8, 56, 40]], 'the sound stays where it is');
  p = run(p, { do: 'trimClips', ids, edge: 'start', by: -100 }); assert.deepEqual(at(p, 'A:drums'), [[0, 64, 32]]);
  p = run(p, { do: 'trimClips', ids, edge: 'end', by: 10000 }); assert.ok(at(p, 'A:drums')[0][1] + 32 <= extent(p.tracks[0])[1] + 1e-3, 'never past the end of the track');
  p = run(p, { do: 'trimClips', ids, edge: 'end', by: 64 - at(p, 'A:drums')[0][1] });
  const r = apply(p, { do: 'splitClips', ids, at: 16 }); p = r.project; assert.equal(r.made.length, 3); assert.deepEqual(at(p, 'A:other'), [[0, 16, 32], [16, 48, 48]]);
  assert.equal(together(p, [r.made[0]]).length, 3, 'the right pieces go together, without the left ones');
  p = run(p, { do: 'duplicateClips', ids: r.made }); assert.deepEqual(at(p, 'A:other').at(-1), [64, 48, 48]);
  p = run(p, { do: 'deleteClips', ids: r.made }); assert.deepEqual(at(p, 'A:other'), [[0, 16, 32], [64, 48, 48]]);
  assert.throws(() => apply(p, { do: 'splitClips', ids, at: 500 }), /Nothing to split/); assert.throws(() => apply(p, { do: 'deleteClips', ids: ['c999'] }), /no clip c999/);
});

test('a clip never asks for sound its track does not have', () => {
  const p = run(two(), { do: 'addClip', track: 'A', part: 'drums', at: 0, len: 5000, from: -40 }); const [[a, len, from]] = at(p, 'A:drums'); const [b0, b1] = extent(p.tracks[0]);
  assert.ok(Math.abs(from - b0) < 1e-3 && Math.abs(from + len - b1) < 1e-3 && Math.abs(a - (b0 + 40)) < 1e-3);
  assert.throws(() => apply(p, { do: 'addClip', track: 'A', part: 'drums', at: 0, len: 8, from: 9000 }), /outside its track/);
  assert.throws(() => apply(p, { do: 'addClip', track: 'Z', part: 'drums', at: 0, len: 8, from: 0 }), /no track Z/);
  assert.throws(() => apply(p, { do: 'addClip', track: 'A', part: 'drums', at: 'soon', len: 8, from: 0 }), /at must be a number/);
  const q = apply(newProject({ id: 'x' }), { do: 'addTrack', track: track({ stems: false }) }).project;
  assert.deepEqual(apply(q, { do: 'addClip', track: 'A', part: 'music', at: 0, len: 32, from: 0 }).project.clips.map((c) => c.part), ['full']);
});

test('actions: usual length and value, checked, one at a time on a lane', () => {
  let p = run(two(), { do: 'addAction', type: 'lowcut', lane: 'A', at: 24 }, { do: 'addAction', type: 'stutter', lane: 'B:vocals', at: 60, len: 4, value: '0.25' }, { do: 'addAction', type: 'silence', at: 63 });
  assert.deepEqual(p.actions.map((a) => [a.lane, a.at, a.len, a.type, a.value]), [['A', 24, 8, 'lowcut', 220], ['B:vocals', 60, 4, 'stutter', 0.25], ['master', 63, 1, 'silence', undefined]]);
  p = run(p, { do: 'addAction', type: 'brake', lane: 'B:vocals', at: 62, len: 2 }); assert.deepEqual(p.actions.filter((a) => a.lane === 'B:vocals').map((a) => [a.type, a.at, a.len]), [['stutter', 60, 2], ['brake', 62, 2]]);
  p = run(p, { do: 'setAction', id: 'a1', by: 4, len: 4 }, { do: 'setAction', id: 'a3', type: 'filter' }); assert.deepEqual(p.actions.find((a) => a.id === 'a1').at, 28); assert.equal(p.actions.find((a) => a.id === 'a3').value, 'up');
  assert.throws(() => apply(p, { do: 'addAction', type: 'wobble', at: 0 }), /no action wobble/); assert.throws(() => apply(p, { do: 'addAction', type: 'stutter', at: 0, value: 3 }), /must be one of/); assert.throws(() => apply(p, { do: 'addAction', type: 'mute', lane: 'A:guitar', at: 0 }), /no part guitar/);
  for (const [type, a] of Object.entries(ACTIONS)) { const q = apply(p, { do: 'addAction', type, lane: 'A', at: 100 }).project.actions.at(-1); assert.equal(q.type, type); assert.equal(q.len, a.len); }
});

test('key: every track is brought to it, never the drums; tempo and levels', () => {
  let p = run(two(), { do: 'addClip', track: 'B', part: 'all', at: 0, len: 32, from: 0 }, { do: 'setKey', key: 'Bm' });
  assert.equal(p.key, '10A'); assert.deepEqual(p.tracks.map((t) => t.pitch), [2, 0]); assert.deepEqual(p.clips.map((c) => [c.part, c.pitch]), [['drums', 0], ['bass', 0], ['other', 0], ['vocals', 0]]);
  p = run(p, { do: 'setTrack', ref: 'B', pitch: 1 }); assert.deepEqual(p.clips.map((c) => c.pitch), [0, 1, 1, 1]);
  p = run(p, { do: 'setLane', lane: 'B:vocals', gain: -4 }, { do: 'setLane', lane: 'A', mute: true }); assert.deepEqual(p.mix, { 'B:vocals': { gain: -4 }, A: { mute: true } });
  p = run(p, { do: 'setLane', lane: 'A', mute: false }, { do: 'removeTrack', ref: 'B' }); assert.deepEqual(p.mix, {}); assert.equal(p.clips.length, 0);
  assert.throws(() => apply(p, { do: 'setTempo', bpm: 900 }), /between/); assert.throws(() => apply(p, { do: 'setKey', key: 'H9' }), /not a key/);
});

test('nudge moves the sound, bar moves the count', () => {
  const p = run(two(), { do: 'setTrack', ref: 'A', nudge: 12 }, { do: 'setTrack', ref: 'B', bar: 1 });
  assert.ok(Math.abs(p.tracks[0].grid.firstBeat - 0.388) < 1e-9); assert.ok(Math.abs(p.tracks[1].grid.firstBeat - (0.1 + 60 / 152)) < 1e-9); assert.deepEqual(p.tracks[1].sung, [[63, 95]]); assert.equal(p.tracks[1].blocks[0].at, -1);
  const beats = Array.from({ length: 40 }, (_, i) => 1 + i * 0.4); const q = run(newProject({ id: 'd' }), { do: 'addTrack', track: track({ grid: { bpm: 150, firstBeat: 1, beat: 1, beats } }) }, { do: 'setTrack', ref: 'A', bar: 2 }, { do: 'setTrack', ref: 'A', bar: -3 });
  assert.ok(Math.abs(q.tracks[0].grid.firstBeat - 0.6) < 1e-9); assert.equal(q.tracks[0].grid.beats.length, 41);
});

test('time put in and taken out: clips, actions and marks follow', () => {
  let p = run(two(), { do: 'addClip', track: 'A', part: 'drums', at: 0, len: 96, from: 0 }, { do: 'addAction', type: 'mute', at: 60, len: 8 }, { do: 'setMark', at: 64, name: 'Drop' }, { do: 'setMark', at: 32, name: 'Break' });
  p = run(p, { do: 'insertTime', at: 32, len: 16 }); assert.deepEqual(at(p, 'A:drums'), [[0, 32, 0], [48, 64, 32]]); assert.deepEqual(p.marks.map((m) => m.at), [48, 80]); assert.equal(p.actions[0].at, 76);
  p = run(p, { do: 'deleteTime', at: 32, len: 16 }); assert.deepEqual(at(p, 'A:drums'), [[0, 32, 0], [32, 64, 32]]); assert.deepEqual(p.marks.map((m) => m.at), [32, 64]);
  p = run(p, { do: 'deleteTime', at: 62, len: 4 }); assert.deepEqual(p.marks.map((m) => m.name), ['Break']); assert.deepEqual([p.actions[0].at, p.actions[0].len], [60, 4]); assert.equal(lengthOf(p), 92);
});

test('blocks of 32 beats are counted again from each mark', () => {
  const p = run(two(), { do: 'addClip', track: 'A', part: 'drums', at: 0, len: 176, from: 0 }, { do: 'setMark', at: 80, name: 'Drop' });
  assert.deepEqual(blockLines(p), [0, 32, 64, 80, 112, 144, 176]); assert.equal(snap(p, 90, 'block'), 80); assert.equal(snap(p, 90.3, 4), 92); assert.equal(snap(p, 90.3, 1), 90); assert.equal(snap(p, 90.37, 0), 90.37);
});

test('several operations from an AI: the wrong ones are told, the others done', () => {
  const r = applyAll(two(), [{ do: 'addClip', track: 'A', part: 'music', at: 0, len: 64, from: 0 }, { do: 'dance' }, { do: 'addAction', type: 'silence', at: 63 }, { do: 'moveClips', ids: ['c77'], by: 4 }, null]);
  assert.equal(r.done, 2); assert.equal(r.errors.length, 3); assert.match(r.errors[0], /^2\. dance: There is no operation/); assert.equal(r.project.actions.length, 1);
});

test('undo, redo, what is saved, and a slider that gives one step', () => {
  const h = new History(two()); const step = (op, label, merge) => h.push(apply(h.project, op).project, label, merge);
  step({ do: 'setTempo', bpm: 140 }, 'tempo'); step({ do: 'setLane', lane: 'A', gain: -1 }, 'level', 'lvl'); step({ do: 'setLane', lane: 'A', gain: -2 }, 'level', 'lvl'); step({ do: 'setLane', lane: 'A', gain: -3 }, 'level', 'lvl');
  assert.equal(h.list.length, 3); assert.ok(h.dirty); assert.equal(h.undoLabel, 'level'); assert.equal(h.undo().bpm, 140); assert.deepEqual(h.project.mix, {}); assert.equal(h.redoLabel, 'level'); assert.equal(h.undo().bpm, 150); assert.ok(!h.canUndo && !h.dirty);
  assert.deepEqual(h.redo().mix, {}); h.redo(); assert.deepEqual(h.project.mix, { A: { gain: -3 } }); h.saved = h.project; assert.ok(!h.dirty); h.undo(); assert.ok(h.dirty); step({ do: 'setTempo', bpm: 141 }, 'tempo'); assert.ok(!h.canRedo);
});

test('a file comes back the same, and a broken one does no harm', () => {
  const p = run(two(), { do: 'addClip', track: 'A', part: 'music', at: 0, len: 128, from: 0 }, { do: 'addClip', track: 'B', part: 'vocals', at: 32, len: 32, from: 64, fadeIn: 2, gain: -3 }, { do: 'addAction', type: 'echo', lane: 'B:vocals', at: 63 }, { do: 'setMark', at: 64, name: 'Drop' }, { do: 'setLane', lane: 'A:bass', gain: -2 }, { do: 'setAbout', title: 'T', artist: 'X' });
  const r = checkProject(JSON.parse(JSON.stringify(p))); assert.equal(r.left, 0); assert.deepEqual(r.project, p);
  for (const bad of [null, 5, {}, { app: 'Other', kind: 'project' }, { app: 'Remashed', kind: 'mashup' }]) assert.throws(() => checkProject(bad), /not a Remashed project/);
  assert.throws(() => checkProject({ ...p, v: 2 }), /newer Remashed/);
  const wrong = JSON.parse(JSON.stringify(p));
  wrong.bpm = 1e9; wrong.id = '../../x'; wrong.name = 'a\u0000b'.repeat(200); wrong.clips.push({ id: 'c1', track: 'A', part: 'drums', at: 1e12, len: 4, from: 0 }, { id: '<img>', track: '__proto__', part: 'drums', at: 0, len: 4, from: 0 }, 'x', null, { track: 'B', part: 'vocals', at: 200, len: 8, from: 64 }); wrong.actions.push({ type: 'constructor', lane: 'A', at: 0 }, { type: 'mute', lane: 'C:drums', at: 0 }); wrong.tracks.push({ ref: 'constructor' }, { ref: 'C', grid: { bpm: -1 } }); wrong.mix = JSON.parse('{"__proto__": {"gain": 3}, "A": {"gain": "loud"}}');
  const w = checkProject(wrong); assert.equal(w.project.bpm, 150); assert.equal(w.project.tracks.length, 2); assert.equal(w.project.clips.length, 5); assert.equal(w.project.actions.length, 1); assert.ok(w.left >= 8); assert.match(w.project.id, /^[\w-]+$/); assert.ok(w.project.name.length <= 120); assert.deepEqual(w.project.mix, {}); assert.equal(new Set(w.project.clips.map((c) => c.id)).size, 5);
});

test('the tracks of a project are found again by id, then file, then title and artist', () => {
  const p = two(); const lib = [{ id: 'lib-a', path: 'C:\\Music\\a.mp3', title: 'Night Drive', artist: 'One', duration: 201 }, { id: 'new-b', path: 'D:\\x\\gh.mp3', title: 'GOLDEN hour!', artist: 'two', duration: 201.4 }];
  const r = findTracks(p, lib); assert.deepEqual(r.missing, []); assert.deepEqual(r.project.tracks.map((t) => [t.id, t.path]), [['lib-a', 'C:\\Music\\a.mp3'], ['new-b', 'D:\\x\\gh.mp3']]);
  const moved = findTracks(p, [{ id: 'z', path: 'c:/music/A.mp3', title: 'other', artist: '', duration: 201 }]); assert.equal(moved.project.tracks[0].id, 'z'); assert.deepEqual(moved.missing.map((t) => t.ref), ['B']);
  assert.deepEqual(findTracks(p, [{ id: 'n', path: 'x', title: 'Golden Hour', artist: 'Two', duration: 90 }]).missing.length, 2, 'another version of it does not count');
});
