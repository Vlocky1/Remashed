// Remashed MCP server: lets your AI agent (Claude Code…) work on the mashup that is open in Remashed.
// Claude Code starts it (stdio, one JSON-RPC message per line); it forwards each tool call to the
// Remashed app through its local door (127.0.0.1, port + secret token in <userData>/mcp.json).
// Run with Remashed's own executable: ELECTRON_RUN_AS_NODE=1 Remashed.exe server.mjs
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import http from 'node:http';

const VERSION = '0.5.0';
const dir = process.env.REMASHED_DIR || join(process.env.APPDATA || join(process.env.HOME || '', '.config'), 'Remashed');

const str = (description) => ({ type: 'string', description });
const num = (description) => ({ type: 'number', description });
const yes = (description) => ({ type: 'boolean', description });
const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });

const TOOLS = [
  { name: 'get_project', description: 'The mashup that is open: name, tempo, key, its tracks (parts of 32 beats: drop, break, groove; where someone sings), clips, actions and marks. Positions are in beats. Start here.', inputSchema: obj({}) },
  { name: 'how_to', description: 'Every operation of the tool edit, the types of actions and the rules of a good mashup. Read it once before you edit.', inputSchema: obj({}) },
  { name: 'search_tracks', description: "Find tracks of the user's collection by title, artist or genre (50 at most), or with fits: the ones whose voice goes best over the mashup that is open (tempo, key, how much is sung).", inputSchema: obj({ query: str('words to find'), fits: yes('sort by how well they go with the mashup'), stems: yes('only tracks with stems (needed to take a voice or an instrumental apart)') }) },
  { name: 'add_track', description: 'Add a track of the collection to the mashup (6 at most). The first one gives its tempo and its key; the others are brought to them. Nothing plays until clips are placed: use propose or edit.', inputSchema: obj({ id: str('track id from search_tracks') }, ['id']) },
  { name: 'propose', description: 'A whole arrangement made by Remashed, in place of the timeline. Ideas: breaks (voice on breaks and grooves, drops clean), hook (a piece of the voice on the drops too), short, switch (the last drop goes on with the other track), duet, swap (the tracks change places). turn 0, 1, 2… gives other choices.', inputSchema: obj({ idea: { type: 'string', enum: ['breaks', 'hook', 'short', 'switch', 'duet', 'swap'] }, turn: num('0, 1, 2…'), base: str('ref (A, B…) of the track that plays') }) },
  { name: 'edit', description: 'Change the mashup with a list of operations, done in order as one step of undo. Each is checked; those that make no sense are left out and told. Operations: setTempo, setKey, setName, setAbout, removeTrack, setTrack, relink, addClip, moveClips, trimClips, splitClips, duplicateClips, deleteClips, setClips, addAction, setAction, deleteActions, setLane, insertTime, deleteTime, setMark, deleteMark, arrange, clear, addTrack, propose. Example: {"ops":[{"do":"addClip","track":"B","part":"vocals","at":64,"len":32,"from":128},{"do":"addAction","type":"echo","lane":"B:vocals","at":95,"len":1}]}. how_to gives their fields.', inputSchema: obj({ ops: { type: 'array', items: { type: 'object' } } }, ['ops']) },
  { name: 'undo', description: 'Take back the last change.', inputSchema: obj({}) },
  { name: 'redo', description: 'Do again what was taken back.', inputSchema: obj({}) },
  { name: 'play', description: 'Play the mashup from a beat, or stop it.', inputSchema: obj({ from: num('beat (where it is by default)'), stop: yes('stop') }) },
  { name: 'new_project', description: 'Start an empty mashup. The one that is open must have been saved.', inputSchema: obj({ name: str('its name') }) },
  { name: 'save_project', description: 'Save the project (.rmshd).', inputSchema: obj({ name: str('optional name') }) },
  { name: 'export_mp3', description: 'Make the MP3 of the mashup: Reboxed then has it in its collection, in the playlist Remashed. Takes some seconds.', inputSchema: obj({ kbps: { type: 'number', enum: [320, 256, 192] } }) },
];

async function door() {
  const cfg = JSON.parse(await readFile(join(dir, 'mcp.json'), 'utf8').catch(() => 'null'));
  if (!cfg?.port || !cfg?.token) throw new Error('Remashed is not running: start it, then try again.');
  return cfg;
}

async function call(method, params) {
  const { port, token } = await door();
  const body = JSON.stringify({ method, params });
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: '/rpc', method: 'POST', headers: { 'Content-Type': 'application/json', 'x-remashed-token': token, 'Content-Length': Buffer.byteLength(body) }, timeout: 620000 }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { data += d; });
      res.on('end', () => {
        try { const j = JSON.parse(data); if (j.error) reject(new Error(j.error)); else resolve(j.result); } catch { reject(new Error(`Remashed answered ${res.statusCode}`)); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('Remashed did not answer')));
    req.on('error', (e) => reject(e.code === 'ECONNREFUSED' ? new Error('Remashed is not running: start it, then try again.') : e));
    req.end(body);
  });
}

async function runTool(name, args) {
  if (!TOOLS.some((t) => t.name === name)) throw new Error(`Unknown tool ${name}`);
  const result = await call(name, args ?? {});
  return { content: [{ type: 'text', text: typeof result === 'string' ? result : JSON.stringify(result) }] };
}

const send = (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`);

async function onMessage(m) {
  const reply = (result) => m.id !== undefined && send({ jsonrpc: '2.0', id: m.id, result });
  const fail = (code, message) => m.id !== undefined && send({ jsonrpc: '2.0', id: m.id, error: { code, message } });
  switch (m.method) {
    case 'initialize':
      return reply({
        protocolVersion: m.params?.protocolVersion || '2025-06-18',
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'remashed', version: VERSION },
        instructions: "Remashed is a mashup editor: the voice of one track over the music of another, from the user's Reboxed collection (local stems). Read get_project and how_to, find tracks with search_tracks, add them with add_track, get a whole arrangement with propose, change it with edit, listen with play, then save_project and export_mp3.",
      });
    case 'ping': return reply({});
    case 'tools/list': return reply({ tools: TOOLS });
    case 'tools/call':
      try { return reply(await runTool(m.params?.name, m.params?.arguments)); } catch (err) { return reply({ content: [{ type: 'text', text: String(err.message ?? err) }], isError: true }); }
    default:
      if (m.method?.startsWith('notifications/')) return undefined;
      return fail(-32601, `Method not found: ${m.method}`);
  }
}

let buf = '';
let chain = Promise.resolve();
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  buf += d; let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
    if (!line) continue;
    let m; try { m = JSON.parse(line); } catch { send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); continue; }
    chain = chain.then(() => onMessage(m)).catch(() => {}); // answers in order
  }
});
process.stdin.on('end', () => chain.then(() => process.exit(0)));
