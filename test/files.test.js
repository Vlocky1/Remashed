import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileName, writeSafe } from '../src/main/files.js';
import { Projects } from '../src/main/projects.js';
import { id3, Mashups } from '../src/main/mashups.js';
import { StemsInfo } from '../src/main/stems-info.js';
import { apply, newProject } from '../src/shared/project.js';

const box = async (fn) => { const dir = await mkdtemp(join(tmpdir(), 'remashed-test-')); try { await fn(dir); } finally { await rm(dir, { recursive: true, force: true }); } };
const TRACK = { id: 't1', path: 'C:\\m\\a.mp3', title: 'A', artist: 'x', key: '8A', duration: 60, grid: { bpm: 150, firstBeat: 0, beat: 1 }, stems: true, blocks: [], sung: [] };
const project = (id = 'mash-1', name = 'My mashup') => apply(apply(newProject({ id, name, now: 1 }), { do: 'addTrack', track: TRACK }).project, { do: 'addClip', track: 'A', part: 'music', at: 0, len: 64, from: 0 }).project;

test('names: readable, accepted by Windows', () => {
  assert.equal(fileName('A: "B" / C?  <x>'), 'A B C x'); assert.equal(fileName('  .. '), 'Mashup'); assert.equal(fileName('CON'), 'Mashup'); assert.equal(fileName('Été à 150.'), 'Été à 150'); assert.equal(fileName('x'.repeat(300)).length, 120);
});

test('a file is written in one go: nothing left beside it, the old one kept when it fails', () => box(async (dir) => {
  const f = join(dir, 'a.json'); await writeSafe(f, 'one'); await writeSafe(f, 'two'); assert.equal(await readFile(f, 'utf8'), 'two'); assert.deepEqual(await readdir(dir), ['a.json']);
  await mkdir(join(dir, 'busy', 'x'), { recursive: true }); await assert.rejects(writeSafe(join(dir, 'busy'), 'no')); assert.deepEqual((await readdir(dir)).sort(), ['a.json', 'busy']);
}));

test('projects: saved under their name, opened the same, only files that were chosen', () => box(async (dir) => {
  const P = new Projects({ dir: () => join(dir, 'projects'), appDir: dir }); const p = project();
  const a = await P.save(p); assert.equal(a.file, join(dir, 'projects', 'My mashup.rmshd')); const again = await P.save(p); assert.equal(again.file, a.file, 'the same project takes its own place');
  const b = await P.save(project('mash-2')); assert.equal(b.file, join(dir, 'projects', 'My mashup (2).rmshd'), 'another project of that name does not');
  const back = await P.open(a.file); assert.deepEqual(back.project.clips, p.clips); assert.equal(back.left, 0);
  const Q = new Projects({ dir: () => dir, appDir: dir }); await assert.rejects(Q.open(a.file), /not chosen/); assert.deepEqual((await Q.recents()).map((r) => r.name), ['My mashup', 'My mashup']); await Q.open(a.file); assert.throws(() => Q.allow(join(dir, 'x.exe')), /Not a \.rmshd/); await assert.rejects(Q.save(p, join(dir, 'elsewhere.rmshd')), /not chosen/);
  await writeFile(join(dir, 'broken.rmshd'), '{"app":"Remas'); await assert.rejects(Q.open(Q.allow(join(dir, 'broken.rmshd'))), /damaged/);
  await Q.forget(b.file); assert.equal((await Q.recents()).length, 1);
}));

test('after a crash the work is found again; a broken file gives nothing', () => box(async (dir) => {
  const P = new Projects({ dir: () => dir, appDir: dir }); assert.equal(await P.kept(), null); const p = project(); await P.keep({ project: p, file: null }); const k = await P.kept(); assert.deepEqual(k.project.clips, p.clips); assert.equal(k.file, null); await P.keep(null); assert.equal(await P.kept(), null);
  await writeFile(join(dir, 'recovery.json'), '{"at":1,"project":{"app":"other"}}'); assert.equal(await P.kept(), null);
}));

const sound = (n = 44100) => { const p = new Int16Array(n * 2); for (let i = 0; i < n; i++) p[2 * i] = p[2 * i + 1] = Math.round(9000 * Math.sin(i / 20)); return p; };
async function exported(M, info, tags = {}) { const id = await M.begin({ kbps: 192, tags }); M.add(id, sound()); const bytes = M.end(id); return { bytes, ...await M.commit(id, info) }; }

test('exports: the MP3 then its description; the same mashup takes its own place, never the one of another', () => box(async (dir) => {
  const M = new Mashups({ dir: () => join(dir, 'remashed', 'mashups'), database: () => dir }); const info = { id: 'm1', title: 'Two in one', artist: 'A x B', genre: 'Hard', key: '8A', grid: { bpm: 150, firstBeat: 0.02, beat: 1 }, cues: [{ name: 'Drop', start: 12 }], project: join(dir, 'p.rmshd') };
  const a = await exported(M, info, { title: 'Two in one', cover: new Uint8Array([255, 216, 255, 1]).buffer }); assert.match(a.file, /A x B - Two in one\.mp3$/); assert.equal(a.bytes.toString('latin1', 0, 3), 'ID3'); assert.deepEqual(await readFile(a.file), a.bytes);
  const j = JSON.parse(await readFile(a.json, 'utf8')); assert.deepEqual([j.app, j.kind, j.v, j.id, j.file, j.grid.firstBeat, j.cues.length], ['Remashed', 'mashup', 1, 'm1', 'A x B - Two in one.mp3', 0.02, 1]);
  const again = await exported(M, info); assert.equal(again.file, a.file); assert.equal(again.renamed, false); const other = await exported(M, { ...info, id: 'm2' }); assert.match(other.file, /Two in one \(2\)\.mp3$/);
  const named = await exported(M, { ...info, title: 'New name' }); assert.match(named.file, /New name\.mp3$/); assert.deepEqual((await readdir(M.dir())).sort(), ['A x B - New name.mp3', 'A x B - Two in one (2).mp3', 'm1.json', 'm2.json'], 'the former file of the same mashup is gone');
  assert.deepEqual(Object.keys(await M.list()).sort(), ['m1', 'm2']); await assert.rejects(exported(M, { ...info, id: '../x' }), /needs an id/);
  const N = new Mashups({ dir: () => join(dir, 'gone', 'remashed'), database: () => join(dir, 'gone') }); assert.equal(await N.ready(), false); await assert.rejects(exported(N, info), /plug its drive in/); assert.equal(await stat(join(dir, 'gone')).catch(() => null), null, 'nothing is made in place of a missing drive');
}));

test('tags are read back as they were written', () => { const t = id3({ title: 'Été', artist: 'A', bpm: 150.4, key: '8A' }); assert.equal(t.readUInt8(3), 3); const n = (t[6] << 21) | (t[7] << 14) | (t[8] << 7) | t[9]; assert.equal(n, t.length - 10); const i = t.indexOf('TIT2'); const len = t.readUInt32BE(i + 4); assert.equal(t.subarray(i + 13, i + 10 + len).toString('utf16le'), 'Été'); assert.ok(t.indexOf(Buffer.from('150', 'utf16le')) > 0); });

test('what the stems say is read once, and again when they change', () => box(async (dir) => {
  const at = join(dir, 'a'); await mkdir(at); const meta = join(at, 'reboxed-stems.json'); await writeFile(meta, '{}'); let reads = 0; const vocals = [[1.234, 5]];
  const data = { track: (id) => id === 'a', wave: async () => null, stems: async (id) => (id === 'a' ? (reads++, { playable: true, dir: at, v: 2, quality: 'hq', vocals }) : null) };
  const S = new StemsInfo(data, join(dir, 'info.json')); const got = []; await S.all(['a', 'b'], (p) => got.push(p)); assert.deepEqual(got, [{ a: { vocals: [[1.2, 5]], quality: 'hq', fault: null } }]);
  const T = new StemsInfo(data, join(dir, 'info.json')); await T.load(); const one = await T.read('a'); vocals[0] = [2, 3]; assert.deepEqual((await T.read('a')).vocals, one.vocals); await utimes(meta, new Date(), new Date(Date.now() + 9000)); assert.deepEqual((await T.read('a')).vocals, [[2, 3]]); assert.ok(reads >= 3);
}));
