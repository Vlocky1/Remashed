// The updater only takes Remashed installers from the Reboxed/remashed releases.
import test from 'node:test';
import assert from 'node:assert/strict';
import { compareVersions, installerAsset, Updater, REPO } from '../src/main/updater.js';

test('versions compare numerically', () => {
  assert.equal(compareVersions('0.10.0', '0.9.9'), 1);
  assert.equal(compareVersions('v0.2.0', '0.2.0'), 0);
  assert.equal(compareVersions('0.1.0', '0.2.0'), -1);
});

test('the installer of a release is found by its name', () => {
  assert.equal(REPO, 'Reboxed/remashed');
  assert.equal(installerAsset({ assets: [{ name: 'latest.yml' }, { name: 'Remashed-Setup-0.2.0.exe' }] }).name, 'Remashed-Setup-0.2.0.exe');
  assert.equal(installerAsset({ assets: [{ name: 'Relighted-Setup-0.2.0.exe' }] }), null);
});

test('a newer release is offered, files from elsewhere are refused', async () => {
  const release = { tag_name: 'v0.3.0', body: 'notes', html_url: 'https://github.com/Reboxed/remashed/releases/tag/v0.3.0', assets: [{ name: 'Remashed-Setup-0.3.0.exe', size: 10, browser_download_url: 'https://github.com/Reboxed/remashed/releases/download/v0.3.0/Remashed-Setup-0.3.0.exe' }] };
  const u = new Updater({ version: '0.2.0', fetch: async () => ({ ok: true, status: 200, json: async () => release }), tempDir: '.', send: () => {}, quit: () => {} });
  const info = await u.check();
  assert.equal(info.newer, true);
  assert.equal(info.latest, '0.3.0');
  await assert.rejects(u.download({ name: 'Remashed-Setup-0.3.0.exe', url: 'https://evil.example/Remashed-Setup-0.3.0.exe' }), /not a Remashed release file/);
  assert.throws(() => u.install('C:/temp/other.exe'), /unexpected installer path/);
});
