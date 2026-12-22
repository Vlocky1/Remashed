// Remashed main process: the window, Reboxed's collection (read only), the projects (.rmshd), the
// finished mashups (<database>/remashed/mashups/, where Reboxed finds them), the AI (Gemini with the
// user's key) and the local door for AI agents (MCP).
import { app, BrowserWindow, dialog, ipcMain, net, protocol, safeStorage, session, shell } from 'electron';
import { basename, join, normalize, sep, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { constants as osConstants, setPriority, tmpdir } from 'node:os';
import { externalOk, guardIpc, hardenContents, hardenSession } from './security.js';
import { RpcServer } from './rpc.js';
import { AiClient } from './ai.js';
import { ReboxedData } from './reboxed-data.js';
import { ReboxedLook } from './reboxed-look.js';
import { StemsInfo } from './stems-info.js';
import { EXT, Projects } from './projects.js';
import { Mashups } from './mashups.js';
import { fileName } from './files.js';
import { makeFakeReboxed } from './fake-reboxed.js';
import { Updater } from './updater.js';

const here = dirname(fileURLToPath(import.meta.url));
const srcRoot = normalize(join(here, '..'));
const smoke = process.argv.includes('--smoke');
// REMASHED_QUIET=1 (self-test only): no window at all, no graphics card, lowest priority. The test can run
// while the computer is used for something else; what it measures in time says nothing then.
const quiet = smoke && process.env.REMASHED_QUIET === '1';
if (quiet) { app.disableHardwareAcceleration(); try { setPriority(osConstants.priority.PRIORITY_LOW); } catch { /* not allowed */ } }
// from the source only: another profile and another collection, for tests by hand
const dev = (name) => (app.isPackaged ? null : process.env[name] || null);
const hidden = quiet || dev('REMASHED_HIDDEN') === '1'; // drawn, but shown nowhere
const appDir = dev('REMASHED_PROFILE') ?? join(app.getPath('appData'), smoke ? 'Remashed-smoke' : 'Remashed');
app.setPath('userData', appDir);
if (process.platform === 'win32') app.setAppUserModelId('com.remashed.app');

protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp' };
// the page is alone in its process: its worker and it may share the decoded sound instead of copying it
const HEADERS = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Resource-Policy': 'same-origin', 'Cache-Control': 'no-cache' };

async function serveApp(request) {
  const url = new URL(request.url); const file = normalize(join(srcRoot, decodeURIComponent(url.pathname)));
  if (url.host !== 'rm' || !file.startsWith(srcRoot + sep)) return new Response('Forbidden', { status: 403 });
  try { return new Response(await readFile(file), { headers: { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream', ...HEADERS } }); } catch { return new Response('Not found', { status: 404 }); }
}

let win = null; let rpc = null; let data = null; let projects = null; let mashups = null; let closing = false;
const pending = new Map(); let rpcSeq = 0;
const securityLog = (m) => console.warn('[security]', m);
const tell = (channel, ...args) => { if (win && !win.isDestroyed()) win.webContents.send(channel, ...args); };
/** The project Windows (a double click) or Reboxed asks for. */
const projectIn = (argv) => argv.slice(1).find((x) => !x.startsWith('-') && x.toLowerCase().endsWith(EXT)) ?? null;
let asked = projectIn(process.argv);

function createWindow() {
  win = new BrowserWindow({
    show: false, width: 1500, height: 920, minWidth: 1000, minHeight: 620, backgroundColor: '#0e0e0f', title: 'Remashed', icon: join(srcRoot, 'renderer', 'assets', 'icon.png'),
    webPreferences: { preload: join(here, 'preload.cjs'), contextIsolation: true, sandbox: true, backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required', offscreen: hidden },
  });
  win.removeMenu(); hardenContents(win.webContents, { log: securityLog });
  if (smoke || dev('REMASHED_PROFILE')) win.webContents.on('console-message', (e) => { if (e.level === 'error' || e.level === 'warning') process.stderr.write(`[page] ${e.message} (${String(e.sourceId).split('/').pop()}:${e.lineNumber})\n`); });
  if (!smoke && !hidden) win.once('ready-to-show', () => { win.maximize(); win.show(); }); // full screen in a window, like Reboxed
  // work that is not saved: the page asks what to do with it, then closes the window itself
  win.on('close', (e) => { if (closing || smoke) return; e.preventDefault(); tell('app:closing'); });
  win.webContents.on('render-process-gone', () => { closing = true; });
  win.on('closed', () => { win = null; });
  win.loadURL(`app://rm/renderer/index.html${smoke ? '?smoke=1' : ''}`);
}

const bytes = (b) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);

function registerIpc() {
  guardIpc(ipcMain, { log: securityLog });
  ipcMain.handle('app:info', () => ({ version: app.getVersion(), smoke, quiet, packaged: app.isPackaged, locale: app.getLocale() }));
  ipcMain.handle('app:asked', () => { const f = asked; asked = null; return f ? projects.allow(f) : null; });
  ipcMain.handle('app:close', () => { closing = true; win?.close(); });
  const updater = new Updater({ version: app.getVersion(), fetch: (url, opts) => net.fetch(url, opts), tempDir: app.getPath('temp'), send: tell, quit: () => { closing = true; app.quit(); } });
  ipcMain.handle('update:check', () => (smoke || !app.isPackaged ? { current: app.getVersion(), latest: null, newer: false, dev: true } : updater.check()));
  ipcMain.handle('update:download', (_e, asset) => updater.download(asset));
  ipcMain.handle('update:install', (_e, file) => { if (smoke) return false; updater.install(file); return true; });

  // Reboxed's collection
  const info = new StemsInfo(data, join(appDir, 'stems-info.json'));
  ipcMain.handle('lib:load', async () => { const r = await data.load(); return { ...r, stems: r.found ? await data.stemsIndex() : {}, stemsRoot: data.stemsRoot, stemsRootOk: await data.stemsRootOk() }; });
  ipcMain.handle('lib:stamp', () => data.stamp());
  ipcMain.handle('lib:stems', (_e, ids) => { info.all((Array.isArray(ids) ? ids : []).map(String), (part) => tell('lib:stems-part', part)).then(() => tell('lib:stems-part', null)); });
  ipcMain.handle('lib:details', async (_e, id) => {
    const t = data.track(String(id)); if (!t) return null; await info.load(); const [a, s, lead, i] = await Promise.all([data.wave(t.id), data.stems(t.id), data.lead(t.id), info.read(t.id).catch(() => null)]);
    return { track: { ...t, lead: lead ?? 0, leadUnknown: lead === null }, analysis: a, stems: s ? { vocals: s.vocals, playable: s.playable, quality: s.quality, v: s.v, mp3Delay: s.format === 'mp3' ? s.mp3Delay : 0, rate: s.rate, frames: s.frames, env: s.env, fault: i?.fault ?? null } : null };
  });
  ipcMain.handle('audio:read', async (_e, id, stem) => bytes(await data.audio(String(id), stem ? String(stem) : null)));
  ipcMain.handle('lib:artwork', async (_e, id) => { const b = await data.artwork(String(id)).catch(() => null); return b ? bytes(b) : null; });

  // projects
  const FILTER = [{ name: 'Remashed', extensions: [EXT.slice(1)] }];
  ipcMain.handle('proj:open', async (_e, file) => {
    let f = file;
    if (!f) { const r = await dialog.showOpenDialog(win, { defaultPath: projects.dir(), filters: FILTER, properties: ['openFile'] }); if (r.canceled) return null; f = projects.allow(r.filePaths[0]); }
    return projects.open(f);
  });
  ipcMain.handle('proj:save', async (_e, project, file, as) => {
    let f = file ?? null;
    if (as) { await mkdir(projects.dir(), { recursive: true }).catch(() => {}); const r = await dialog.showSaveDialog(win, { defaultPath: f ?? join(projects.dir(), `${fileName(project?.name)}${EXT}`), filters: FILTER }); if (r.canceled) return null; f = projects.allow(r.filePath.toLowerCase().endsWith(EXT) ? r.filePath : `${r.filePath}${EXT}`); }
    return projects.save(project, f);
  });
  ipcMain.handle('proj:recents', () => projects.recents());
  ipcMain.handle('proj:forget', (_e, file) => projects.forget(String(file)));
  ipcMain.handle('proj:keep', (_e, state) => projects.keep(state));
  ipcMain.handle('proj:kept', () => projects.kept());
  ipcMain.handle('proj:show', (_e, file) => shell.showItemInFolder(projects.check(file)));

  // finished mashups
  ipcMain.handle('mash:ready', async () => ({ ok: await mashups.ready(), dir: mashups.dir(), database: data.databaseDir }));
  ipcMain.handle('mash:begin', (_e, o) => mashups.begin(o));
  ipcMain.handle('mash:pcm', (_e, id, pcm) => mashups.add(id, pcm));
  ipcMain.handle('mash:end', (_e, id) => bytes(mashups.end(id)));
  ipcMain.handle('mash:cancel', (_e, id) => mashups.cancel(id));
  ipcMain.handle('mash:commit', (_e, id, o) => mashups.commit(id, o));
  ipcMain.handle('mash:list', () => mashups.list());
  let last = null; // where the last MP3 went: the only file "show in the folder" may show
  ipcMain.handle('mash:elsewhere', async (_e, id, name, mashup) => {
    const r = await dialog.showSaveDialog(win, { defaultPath: join(app.getPath('music'), `${fileName(name)}.mp3`), filters: [{ name: 'MP3', extensions: ['mp3'] }] }); if (r.canceled) return null;
    const to = r.filePath.toLowerCase().endsWith('.mp3') ? r.filePath : `${r.filePath}.mp3`; last = mashup ? await mashups.copy(String(mashup), to) : await mashups.saveAs(id, to); return last;
  });
  ipcMain.handle('mash:show', async (_e, id) => { const f = id ? (await mashups.list())[id]?.file : last; if (f) shell.showItemInFolder(f); return !!f; });

  // the appearance of Reboxed, to look the same
  const look = new ReboxedLook(data.appDir); ipcMain.handle('look:read', () => look.read());

  // AI (Gemini)
  const ai = new AiClient(join(appDir, 'ai.json'), (url, opts) => net.fetch(url, opts), {
    encrypt: (text) => (safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(text).toString('base64') : null),
    decrypt: (b64) => safeStorage.decryptString(Buffer.from(b64, 'base64')),
  });
  ipcMain.handle('ai:status', () => ai.status());
  ipcMain.handle('ai:configure', (_e, o) => ai.configure(o));
  ipcMain.handle('ai:ask', (_e, prompt) => (smoke ? Promise.reject(new Error('no AI in the self-test')) : ai.ask(prompt, { timeoutMs: 90000 })));
  // AI agents (MCP): the page answers the tool calls
  ipcMain.on('rpc:reply', (_e, { id, result, error }) => {
    const p = pending.get(id); if (!p) return;
    pending.delete(id); clearTimeout(p.timer); if (error) p.reject(new Error(error)); else p.resolve(result);
  });
  ipcMain.handle('mcp:info', () => mcpInfo());
  ipcMain.handle('open:external', (_e, url) => { const ok = externalOk(url); if (ok) shell.openExternal(String(url)); return ok; });

  // self-test only
  if (smoke) {
    ipcMain.on('smoke:done', (_e, report) => finishSmoke(report));
    ipcMain.handle('smoke:shot', async (_e, name) => { const dir = process.argv.find((x) => x.startsWith('--shots='))?.slice(8); if (!dir) return false; await mkdir(dir, { recursive: true }); await writeFile(join(dir, `${String(name).replace(/[^\w-]/g, '_')}.png`), (await win.webContents.capturePage()).toPNG()); return true; });
    ipcMain.handle('smoke:read', (_e, which, name) => readFile(join(which === 'mashups' ? mashups.dir() : projects.dir(), basename(String(name)))).then(bytes));
    ipcMain.handle('smoke:project', async (_e, name) => { const f = join(projects.dir(), basename(String(name))); return projects.open(projects.allow(f)); });
  }
}

/** The command that adds Remashed to Claude Code (or any MCP client). */
function mcpInfo() {
  const script = join(srcRoot, 'mcp', 'server.mjs').replace(`app.asar${sep}`, `app.asar.unpacked${sep}`);
  const exe = process.execPath;
  return { exe, script, command: `claude mcp add remashed -s user -e ELECTRON_RUN_AS_NODE=1 -- "${exe}" "${script}"${app.isPackaged ? '' : ` "${srcRoot}"`}`, port: rpc?.port ?? null };
}

function callPage(method, params) {
  if (!win) return Promise.reject(new Error('Remashed has no window'));
  const id = ++rpcSeq; const wait = method === 'export_mp3' ? 600000 : 120000;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Remashed did not answer in ${wait / 1000} s`)); }, wait);
    pending.set(id, { resolve, reject, timer }); tell('rpc:call', { id, method, params });
  });
}

// ---- self-test: the page runs its checks on a made-up collection, then the MCP server is started like Claude Code would
let smokeTimer = null; let smokeDir = null;
async function finishSmoke(report) {
  clearTimeout(smokeTimer);
  try { report.steps.push(await mcpSmoke()); } catch (err) { report.steps.push({ name: 'MCP server answers like for Claude Code', ok: false, info: String(err.message ?? err) }); }
  report.ok = report.steps.every((s) => s.ok);
  const keep = process.argv.find((x) => x.startsWith('--keep='))?.slice(7); // the exported mashup, to look at it afterwards
  if (keep) { await mkdir(keep, { recursive: true }); for (const { file } of Object.values(await mashups.list())) await copyFile(file, join(keep, basename(file))).catch(() => {}); }
  process.stdout.write(`${JSON.stringify(report)}\n`);
  if (smokeDir) await rm(smokeDir, { recursive: true, force: true }).catch(() => {});
  app.exit(report.ok ? 0 : 1);
}

function mcpSmoke() {
  const { exe, script } = mcpInfo(); const name = 'MCP server answers like for Claude Code (tools, the project, an edit, undo)';
  return new Promise((resolve) => {
    const p = spawn(exe, [script, ...(app.isPackaged ? [] : [srcRoot])], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', REMASHED_DIR: appDir }, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = ''; let err = ''; const got = new Map(); const waits = new Map(); let seq = 0;
    const done = (ok, info) => { try { p.kill(); } catch { /* gone */ } clearTimeout(t); resolve({ name, ok, info }); };
    const t = setTimeout(() => done(false, `timeout · ${err.slice(0, 200)} · ${out.slice(0, 200)}`), 60000);
    p.stdout.setEncoding('utf8'); p.stderr.on('data', (d) => { err += String(d); });
    p.stdout.on('data', (d) => { out += d; let i; while ((i = out.indexOf('\n')) >= 0) { const line = out.slice(0, i); out = out.slice(i + 1); try { const m = JSON.parse(line); got.set(m.id, m); waits.get(m.id)?.(m); } catch { /* not ours */ } } });
    const ask = (method, params) => { const id = ++seq; p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`); return new Promise((r) => waits.set(id, r)); };
    const tool = async (n, args = {}) => { const r = await ask('tools/call', { name: n, arguments: args }); const text = r.result?.content?.[0]?.text ?? ''; if (r.result?.isError) throw new Error(`${n}: ${text}`); return text; };
    (async () => {
      const hello = await ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke', version: '1' } });
      const tools = (await ask('tools/list')).result.tools.map((x) => x.name);
      const before = JSON.parse(await tool('get_project')); const r = JSON.parse(await tool('edit', { ops: [{ do: 'addAction', type: 'mute', lane: 'master', at: 4, len: 4 }, { do: 'nonsense' }] }));
      const after = JSON.parse(await tool('get_project')); await tool('undo'); const again = JSON.parse(await tool('get_project')); const found = await tool('search_tracks', { query: 'night' });
      const ok = hello.result?.serverInfo?.name === 'remashed' && ['get_project', 'search_tracks', 'propose', 'edit', 'export_mp3'].every((n) => tools.includes(n)) && after.actions.length === before.actions.length + 1 && r.errors.length === 1 && again.actions.length === before.actions.length && /Night Drive/.test(found);
      done(ok, `${tools.length} tools · ${before.tracks.length} tracks, ${before.clips.length} clips · 1 edit done, 1 refused, undone`);
    })().catch((e) => done(false, e.message));
  });
}

if (!smoke && !app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', (_e, argv) => {
  if (!win) return; if (win.isMinimized()) win.restore(); win.focus();
  const f = projectIn(argv); if (f) { try { tell('proj:asked', projects.allow(f)); } catch { /* not a project */ } }
});

app.whenReady().then(async () => {
  await mkdir(appDir, { recursive: true });
  let reboxedDir = dev('REMASHED_REBOXED_DIR') ?? join(app.getPath('appData'), 'Reboxed');
  if (smoke) { smokeDir = join(tmpdir(), `remashed-smoke-${process.pid}`); reboxedDir = await makeFakeReboxed(smokeDir); await rm(join(appDir, 'recovery.json'), { force: true }); await rm(join(appDir, 'recent.json'), { force: true }); }
  data = new ReboxedData(reboxedDir); await data.load();
  projects = new Projects({ dir: () => join(data.ownDir, 'projects'), appDir }); mashups = new Mashups({ dir: () => join(data.ownDir, 'mashups'), database: () => data.databaseDir }); await projects.recents();
  protocol.handle('app', serveApp); hardenSession(session.defaultSession); registerIpc();
  rpc = new RpcServer({ file: join(appDir, 'mcp.json'), call: callPage }); await rpc.start().catch((err) => console.warn('rpc', err.message));
  createWindow();
  if (smoke) smokeTimer = setTimeout(() => { process.stdout.write(`${JSON.stringify({ ok: false, error: 'smoke timeout' })}\n`); app.exit(1); }, 240000);
});

app.on('window-all-closed', () => { rpc?.stop(); app.quit(); });
