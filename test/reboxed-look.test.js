import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, utimes } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ReboxedLook, lookOf } from '../src/main/reboxed-look.js';

test('the appearance of Reboxed is read, and nothing else', async () => {
  const app = await mkdtemp(join(tmpdir(), 'look-')); const db = await mkdtemp(join(tmpdir(), 'look-db-')); const look = new ReboxedLook(app);
  assert.equal(await look.read(), null, 'Reboxed never used here');
  await writeFile(join(app, 'location.json'), JSON.stringify({ database: db, spotify: { token: 'secret' } }));
  const save = (settings) => writeFile(join(db, 'library.json'), JSON.stringify({ tracks: [], settings }));
  await save({ theme: 'neon', themeAccent: '#2fbf71', uiScale: 1.1, animations: 'off', geminiKey: 'secret' });
  assert.deepEqual(await look.read(), { theme: 'neon', themeAccent: '#2fbf71', uiScale: 1.1, topbarLabels: 'full', animations: 'off' });
  await save({ theme: 'oled' }); await utimes(join(db, 'library.json'), new Date(), new Date(Date.now() + 5000));
  assert.equal((await look.read()).theme, 'oled', 'changed in Reboxed: seen at the next look');
});

test('values that make no sense fall back', () => {
  assert.deepEqual(lookOf({ theme: '<x>', themeAccent: 'red', uiScale: 9, animations: 'max' }), { theme: 'dark', themeAccent: null, uiScale: 1, topbarLabels: 'full', animations: null });
  assert.equal(lookOf(undefined).theme, 'dark');
});
