// Remashed main process: the window, Reboxed's collection (read only), the sets (<database>/remashed/),
// the AI (Gemini with the user's key) and the local door for AI agents (MCP).
import { app, BrowserWindow, ipcMain, net, protocol, safeStorage, session, shell } from 'electron';
import { join, normalize, sep, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { externalOk, guardIpc, hardenContents, hardenSession } from './security.js';
import { Deezer } from './deezer.js';
import { Voice } from './voice.js';
import { RpcServer } from './rpc.js';
import { AiClient } from './ai.js';
import { ReboxedData } from './reboxed-data.js';
import { SetStore } from './sets.js';
import { makeFakeReboxed } from './fake-reboxed.js';
import { Updater } from './updater.js';

const here = dirname(fileURLToPath(import.meta.url));
const srcRoot = normalize(join(here, '..'));
const smoke = process.argv.includes('--smoke');
const djtest = !smoke && process.argv.includes('--djtest') && !!process.env.REMASHED_DJTEST_OUT; // dev only: see app.djTest()
const appDir = djtest ? join(process.env.REMASHED_DJTEST_OUT, 'profile') : join(app.getPath('appData'), smoke ? 'Remashed-smoke' : 'Remashed');
app.setPath('userData', appDir);
if (process.platform === 'win32') app.setAppUserModelId('com.remashed.app');

protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp' };

async function serveApp(request) {
  const url = new URL(request.url);
  const file = normalize(join(srcRoot, decodeURIComponent(url.pathname)));
  if (!file.startsWith(srcRoot + sep)) return new Response('Forbidden', { status: 403 });
  try { return new Response(await readFile(file), { headers: { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream' } }); } catch { return new Response('Not found', { status: 404 }); }
}

let win = null; let rpc = null; let data = null; let sets = null;
const pending = new Map(); let rpcSeq = 0;
const securityLog = (m) => console.warn('[security]', m);

function createWindow() {
  win = new BrowserWindow({
    show: !smoke && !djtest, // tests run in a hidden window, out of the way
    width: 1500, height: 920, minWidth: 1100, minHeight: 680, backgroundColor: '#0e0e0f', title: 'Remashed', icon: join(srcRoot, 'renderer', 'assets', 'icon.png'),
    webPreferences: { preload: join(here, 'preload.cjs'), contextIsolation: true, sandbox: true, backgroundThrottling: false },
  });
  win.removeMenu();
  if (djtest) win.webContents.on('console-message', (e) => process.stderr.write(`[page] ${e.message}\n`));
  if (!smoke && !djtest) win.maximize(); // full screen in a window, like Reboxed
  hardenContents(win.webContents, { log: securityLog });
  win.on('closed', () => { win = null; });
  win.loadURL(`app://rm/renderer/index.html${smoke ? '?smoke=1' : djtest && !app.isPackaged ? '?djtest=1' : ''}`);
}

function registerIpc() {
  guardIpc(ipcMain, { log: securityLog });
  ipcMain.handle('app:info', () => ({ version: app.getVersion(), smoke, packaged: app.isPackaged, djtestSeconds: djtest ? Number(process.env.REMASHED_DJTEST_SECONDS || 200) : 0, djtestVoice: djtest && process.env.REMASHED_DJTEST_VOICE === '1', djtestAsk: (djtest && process.env.REMASHED_DJTEST_ASK) || '' }));
  const updater = new Updater({
    version: app.getVersion(), fetch: (url, opts) => net.fetch(url, opts), tempDir: app.getPath('temp'),
    send: (ch, ...args) => { if (win && !win.isDestroyed()) win.webContents.send(ch, ...args); },
    quit: () => app.quit(),
  });
  ipcMain.handle('update:check', () => (smoke || !app.isPackaged ? { current: app.getVersion(), latest: null, newer: false, dev: true } : updater.check()));
  ipcMain.handle('update:download', (_e, asset) => updater.download(asset));
  ipcMain.handle('update:install', (_e, file) => { if (smoke) return false; updater.install(file); return true; });
  // Reboxed's collection
  ipcMain.handle('lib:load', async () => { const r = await data.load(); return { ...r, stems: r.found ? await data.stemsIndex() : {}, stemsRoot: data.stemsRoot, stemsRootOk: await data.stemsRootOk() }; });
  ipcMain.handle('lib:details', async (_e, ids) => {
    const out = {};
    for (const id of (Array.isArray(ids) ? ids : []).slice(0, 300)) {
      if (!data.track(id)) continue;
      const [a, s] = await Promise.all([data.analysis(id), data.stems(id)]);
      out[id] = { analysis: a, stems: s ? { vocals: s.vocals, playable: s.playable, quality: s.quality, format: s.format, mp3Delay: s.mp3Delay, rate: s.rate } : null };
    }
    return out;
  });
  ipcMain.handle('lib:wave', async (_e, ids) => {
    const out = {};
    await Promise.all((Array.isArray(ids) ? ids : []).slice(0, 20).map(async (id) => { if (data.track(id)) out[id] = await data.wave(id); }));
    return out;
  });
  ipcMain.handle('audio:read', async (_e, id, stem) => {
    const b = await data.audio(String(id), stem ? String(stem) : null);
    return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
  });
  ipcMain.handle('lib:artwork', async (_e, id) => { const b = await data.artwork(String(id)).catch(() => null); return b ? `data:image/jpeg;base64,${b.toString('base64')}` : null; });
  // the DJ: artists that go together (Deezer's public API, artist names only)
  const deezer = new Deezer(join(appDir, 'deezer.json'), (url, opts) => net.fetch(url, opts));
  // the DJ's voice (Windows voices, offline): one PowerShell kept open, started on first use
  const voice = new Voice(appDir);
  app.on('will-quit', () => voice.stop());
  ipcMain.handle('voice:list', () => voice.list().catch(() => []));
  ipcMain.handle('voice:say', async (_e, text, name, rate) => { const b = await voice.say(String(text ?? ''), name ? String(name) : null, Number(rate) || 0); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); });
  ipcMain.handle('dj:related', (_e, name) => (smoke ? [] : deezer.related(String(name ?? '').slice(0, 120)).catch(() => [])));
  // sets
  ipcMain.handle('sets:list', () => sets.list());
  ipcMain.handle('sets:save', (_e, set) => sets.save(set));
  ipcMain.handle('sets:remove', (_e, id) => sets.remove(id));
  ipcMain.handle('sets:dir', () => sets.dir);
  // AI (Gemini)
  const ai = new AiClient(join(appDir, 'ai.json'), (url, opts) => net.fetch(url, opts), {
    encrypt: (text) => (safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(text).toString('base64') : null),
    decrypt: (b64) => safeStorage.decryptString(Buffer.from(b64, 'base64')),
  });
  ipcMain.handle('ai:status', () => ai.status());
  ipcMain.handle('ai:configure', (_e, o) => ai.configure(o));
  ipcMain.handle('ai:ask', (_e, prompt) => ai.ask(prompt, { timeoutMs: 90000 }));
  // AI agents (MCP): the page answers the tool calls
  ipcMain.on('rpc:reply', (_e, { id, result, error }) => {
    const p = pending.get(id); if (!p) return;
    pending.delete(id); clearTimeout(p.timer);
    if (error) p.reject(new Error(error)); else p.resolve(result);
  });
  ipcMain.handle('mcp:info', () => mcpInfo());
  ipcMain.handle('open:external', (_e, url) => { const ok = externalOk(url); if (ok) shell.openExternal(String(url)); return ok; });
  ipcMain.handle('open:folder', (_e, which) => { if (which === 'sets') shell.openPath(sets.dir); });
  ipcMain.on('smoke:done', (_e, report) => finishSmoke(report));
  // dev only (--djtest): the DJ on the real collection, its sound written to REMASHED_DJTEST_OUT
  if (djtest) ipcMain.handle('dev:shot', async (_e, name) => writeFile(join(process.env.REMASHED_DJTEST_OUT, String(name).replace(/[^\w.-]/g, '_')), (await win.webContents.capturePage()).toPNG()));
  if (djtest) ipcMain.handle('dev:write', (_e, name, bytes) => writeFile(join(process.env.REMASHED_DJTEST_OUT, String(name).replace(/[^\w.-]/g, '_')), Buffer.from(bytes)));
}

/** The command that adds Remashed to Claude Code (or any MCP client). */
function mcpInfo() {
  const script = join(srcRoot, 'mcp', 'server.mjs').replace(`app.asar${sep}`, `app.asar.unpacked${sep}`);
  const exe = process.execPath;
  return { exe, script, command: `claude mcp add remashed -s user -e ELECTRON_RUN_AS_NODE=1 -- "${exe}" "${script}"${app.isPackaged ? '' : ` "${srcRoot}"`}`, port: rpc?.port ?? null };
}

function callPage(method, params) {
  if (!win) return Promise.reject(new Error('Remashed has no window'));
  const id = ++rpcSeq;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('Remashed did not answer in 60 s')); }, 60000);
    pending.set(id, { resolve, reject, timer });
    win.webContents.send('rpc:call', { id, method, params });
  });
}

// ---- smoke: the page runs its checks on a fake collection, then the MCP server is started like Claude Code would
let smokeTimer = null; let smokeDir = null;
async function finishSmoke(report) {
  clearTimeout(smokeTimer);
  try { report.steps.push(await mcpSmoke()); } catch (err) { report.steps.push({ name: 'MCP server answers like for Claude Code', ok: false, info: String(err.message ?? err) }); }
  report.ok = report.steps.every((s) => s.ok);
  const shot = process.argv.find((x) => x.startsWith('--shot='))?.slice(7);
  if (shot && win) { await new Promise((r) => setTimeout(r, 500)); await writeFile(shot, (await win.webContents.capturePage()).toPNG()); }
  process.stdout.write(`${JSON.stringify(report)}\n`);
  if (smokeDir) await rm(smokeDir, { recursive: true, force: true }).catch(() => {});
  app.exit(report.ok ? 0 : 1);
}

function mcpSmoke() {
  const { exe, script } = mcpInfo();
  return new Promise((resolve) => {
    const p = spawn(exe, [script, ...(app.isPackaged ? [] : [srcRoot])], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', REMASHED_DIR: appDir }, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = ''; const got = [];
    const done = (ok, info) => { try { p.kill(); } catch { /* gone */ } resolve({ name: 'MCP server answers like for Claude Code (initialize, tools, the set, the AI request)', ok, info }); };
    const t = setTimeout(() => done(false, `timeout · ${out.slice(0, 300)}`), 20000);
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (d) => {
      out += d; let i;
      while ((i = out.indexOf('\n')) >= 0) {
        const line = out.slice(0, i); out = out.slice(i + 1);
        try { got.push(JSON.parse(line)); } catch { continue; }
        if (got.length === 4) {
          clearTimeout(t);
          const tools = got[1]?.result?.tools?.map((x) => x.name) ?? [];
          const setText = got[2]?.result?.content?.[0]?.text ?? '';
          const prompt = got[3]?.result?.content?.[0]?.text ?? '';
          done(got[0]?.result?.serverInfo?.name === 'remashed' && tools.includes('apply_plan') && /Night Drive/.test(setText) && /mashup/i.test(prompt), `${tools.length} tools · set ${setText.length} chars · prompt ${prompt.length} chars`);
        }
      }
    });
    p.stderr.on('data', (d) => { out += String(d); });
    const send = (o) => p.stdin.write(`${JSON.stringify(o)}\n`);
    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke', version: '1' } } });
    send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_set', arguments: {} } });
    send({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'plan_request', arguments: {} } });
  });
}

if (!smoke && !app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });

app.whenReady().then(async () => {
  await mkdir(appDir, { recursive: true });
  let reboxedDir = process.env.REMASHED_REBOXED_DIR || join(app.getPath('appData'), 'Reboxed');
  if (smoke) { smokeDir = join(tmpdir(), `remashed-smoke-${process.pid}`); reboxedDir = await makeFakeReboxed(smokeDir); }
  data = new ReboxedData(reboxedDir);
  await data.load();
  sets = new SetStore(data.setsDir);
  protocol.handle('app', serveApp);
  hardenSession(session.defaultSession);
  registerIpc();
  rpc = new RpcServer({ file: join(appDir, 'mcp.json'), call: callPage });
  await rpc.start().catch((err) => console.warn('rpc', err.message));
  createWindow();
  if (smoke) smokeTimer = setTimeout(() => { process.stdout.write(`${JSON.stringify({ ok: false, error: 'smoke timeout' })}\n`); app.exit(1); }, 180000);
});

app.on('window-all-closed', () => { rpc?.stop(); app.quit(); });
