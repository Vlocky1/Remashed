// Remashed MCP server: lets your AI agent (Claude Code…) prepare the set in the running Remashed, instead of Gemini.
// Claude Code starts it (stdio, one JSON-RPC message per line); it forwards each tool call to the
// Remashed app through its local door (127.0.0.1, port + secret token in <userData>/mcp.json).
// Run with Remashed's own executable: ELECTRON_RUN_AS_NODE=1 Remashed.exe server.mjs
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import http from 'node:http';

const VERSION = '0.1.0';
const dir = process.env.REMASHED_DIR || join(process.env.APPDATA || join(process.env.HOME || '', '.config'), 'Remashed');

const str = (description) => ({ type: 'string', description });
const num = (description) => ({ type: 'number', description });
const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });

const TOOLS = [
  { name: 'get_set', description: 'The set being prepared in Remashed: its tracks in order (BPM, key, stems, where the vocals are) and each transition (style, length in beats, exit / entry in seconds, vocal clash warning). Start here.', inputSchema: obj({}) },
  { name: 'get_collection', description: 'The Reboxed playlists (folders, playlists with their ids and track counts) and how many tracks have stems.', inputSchema: obj({}) },
  { name: 'get_playlist', description: 'The tracks of a Reboxed playlist: id, title, artist, BPM, key, stems yes/no.', inputSchema: obj({ id: str('playlist id from get_collection') }, ['id']) },
  { name: 'search_tracks', description: 'Find tracks of the collection by title, artist or genre (50 at most).', inputSchema: obj({ query: str('words to find'), stems: { type: 'boolean', description: 'only tracks with stems' } }, ['query']) },
  { name: 'set_tracks', description: 'Replace the tracks of the set (in play order). Transitions of pairs that stay together are kept.', inputSchema: obj({ trackIds: { type: 'array', items: { type: 'string' } }, name: str('optional set name') }, ['trackIds']) },
  { name: 'set_transition', description: 'Set the transition between two consecutive tracks of the set. style: fade, bass_swap, filter, cut or mashup (vocals of `to` over the instrumental of `from`: both need stems). out / in: point ids from plan_request (o1…, i1…, v1…) or seconds.', inputSchema: obj({ from: str('outgoing track id'), to: str('incoming track id'), style: { type: 'string', enum: ['fade', 'bass_swap', 'filter', 'cut', 'mashup'] }, beats: num('4, 8, 16, 32 or 64'), out: str('exit id or seconds'), in: str('entry id or seconds'), why: str('a few words') }, ['from', 'to']) },
  { name: 'suggest_mashups', description: 'The tracks whose vocals fit best over this track\'s instrumental (key shift, tempo change, vocals), from the collection or only the set.', inputSchema: obj({ trackId: str('track id'), inSet: { type: 'boolean', description: 'only tracks of the set' } }, ['trackId']) },
  { name: 'plan_request', description: 'The full request Remashed sends to Gemini for the set (tracks, grids, phrases, exit / entry points, vocals, mashup fits). Read it, decide like a DJ, then answer with apply_plan.', inputSchema: obj({ keepOrder: { type: 'boolean', description: 'keep the order of the set' } }) },
  { name: 'apply_plan', description: 'Apply a plan in the JSON form plan_request asks for: {"order":[...],"transitions":[{"from":i,"to":j,"out":"o2","in":"v1","beats":32,"style":"mashup","why":"..."}]}. Points are checked and moved onto bars.', inputSchema: obj({ plan: str('the JSON answer'), keepOrder: { type: 'boolean', description: 'keep the order of the set' } }, ['plan']) },
  { name: 'save_set', description: 'Save the set: Reboxed (extension REMASHED on) brings it in as a playlist whose transitions the Automix plays live.', inputSchema: obj({ name: str('optional name') }) },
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
    const req = http.request({ host: '127.0.0.1', port, path: '/rpc', method: 'POST', headers: { 'Content-Type': 'application/json', 'x-remashed-token': token, 'Content-Length': Buffer.byteLength(body) }, timeout: 120000 }, (res) => {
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
  return { content: [{ type: 'text', text: typeof result === 'string' ? result : JSON.stringify(result, null, 1) }] };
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
        instructions: 'Remashed prepares DJ sets for Reboxed: the order, each transition and mashups (vocals of one track over the instrumental of another, from local stems). Read get_set, use plan_request to get every detail, answer with apply_plan or set_transition, then save_set.',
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
