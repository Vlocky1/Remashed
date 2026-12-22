import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ACTION_TYPES } from '../src/shared/actions.js';
import { assistPrompt, IDEAS, OPS_TEXT, readAnswer, runOps, timelineText } from '../src/shared/assist.js';
import { apply, newProject, OP_NAMES, sameCount } from '../src/shared/project.js';

const track = (id, o = {}) => ({ id, path: `C:\\m\\${id}.mp3`, title: id, artist: 'x', key: '8A', duration: 144, grid: { bpm: 160, firstBeat: 0, beat: 1 }, stems: true, trim: 0, voiceGain: 2, blocks: [[0, 'break'], [32, 'break'], [64, 'drop'], [96, 'drop'], [128, 'groove'], [160, 'break'], [192, 'drop'], [224, 'drop'], [256, 'groove'], [288, 'groove'], [320, 'groove'], [352, 'groove']].map(([at, what]) => ({ at, beats: 32, what })), sung: [[2, 30], [34, 62], [162, 190]], ...o });

test('every operation and every action is explained, to Gemini and to agents alike', () => {
  const server = readFileSync(new URL('../src/mcp/server.mjs', import.meta.url), 'utf8');
  for (const name of OP_NAMES) { if (name !== 'relink') assert.match(OPS_TEXT, new RegExp(`\\b${name} \\{`), name); assert.match(server, new RegExp(`\\b${name}\\b`), name); }
  for (const type of ACTION_TYPES) assert.match(OPS_TEXT, new RegExp(`\\b${type} \\(`), type);
  for (const idea of Object.keys(IDEAS)) assert.match(server, new RegExp(`'${idea}'`), idea);
});

test('what an AI answers is done in one go: tracks listened to, a proposal, then its changes', async () => {
  const heard = []; const listen = async (id) => { heard.push(id); if (id === 'none') throw new Error('This track is not in the collection any more'); return track(id); };
  const r = await runOps(newProject({ id: 'x' }), [{ do: 'addTrack', id: 'one' }, { do: 'addTrack', id: 'two' }, { do: 'addTrack', id: 'two' }, { do: 'addTrack', id: 'none' }, { do: 'propose', idea: 'hook' }, { do: 'addAction', type: 'brake', lane: 'master', at: 250 }, { do: 'fly' }, null], { listen });
  assert.deepEqual(heard, ['one', 'two', 'none']); assert.equal(r.project.tracks.length, 2); assert.equal(r.done, 4); assert.equal(r.errors.length, 4); assert.ok(r.project.clips.some((c) => c.track === 'B' && c.part === 'vocals')); assert.ok(r.project.actions.some((a) => a.type === 'brake'));
  const text = assistPrompt(r.project, 'mets la voix plus fort', { fits: [{ id: 'q', title: 'Q', artist: 'z', bpm: 160, key: '8A', why: 'same key' }] }); assert.ok(text.length < 12000, `${text.length}`); for (const x of ['mets la voix plus fort', 'A = "one"', 'drop 64+32', 'sung: 2-30', 'q: "Q"', 'B:vocals', '"ops"']) assert.ok(text.includes(x), x);
  assert.match(timelineText(r.project), /c1\+c2\+c3: A:music at 0/);
});

test('an answer is read even wrapped in something else, and nonsense is refused', () => {
  assert.deepEqual(readAnswer('```json\n{"say":"ok","ops":[{"do":"clear"},3]}\n```'), { say: 'ok', ops: [{ do: 'clear' }] }); assert.deepEqual(readAnswer('Here: {"ops":[]} there'), { say: '', ops: [] }); assert.deepEqual(readAnswer('[{"do":"clear"}]').ops, [{ do: 'clear' }]); assert.throws(() => readAnswer('sorry'), /expected form/);
});

test('a track at half the tempo is counted twice as fast, one that is off is brought to the key', () => {
  const half = track('h', { grid: { bpm: 80, firstBeat: 0.1, beat: 1 }, blocks: [{ at: 0, beats: 32, what: 'drop' }], sung: [[4, 8]], key: '10A' }); const p = [track('a'), half].reduce((q, t) => apply(q, { do: 'addTrack', track: t }).project, newProject({})); const b = p.tracks[1];
  assert.equal(b.grid.bpm, 160); assert.deepEqual(b.blocks.map((x) => [x.at, x.beats]), [[0, 32], [32, 32]]); assert.deepEqual(b.sung, [[8, 16]]); assert.equal(b.pitch, -2); assert.equal(p.tracks[0].pitch, 0);
  assert.deepEqual(sameCount({ grid: { bpm: 200, firstBeat: 0, beats: [0, 1, 2, 3, 4] }, blocks: [], sung: [[8, 16]] }, 100).grid.beats, [0, 2, 4]);
});
