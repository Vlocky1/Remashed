// Local door for AI agents (the bundled MCP server that Claude Code starts): POST /rpc on 127.0.0.1
// with a secret token read from userData/mcp.json. Calls go to the page, which answers.
// A web page cannot use it: the token header needs a CORS preflight that is never allowed, a request
// from a page carries an Origin header, and a site's name made to point at 127.0.0.1 (DNS rebinding)
// carries its own Host header: all three are refused.
import http from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { writeFile } from 'node:fs/promises';

/**
 * Is this Host header this computer itself (127.0.0.1 / localhost, on our port)? A web site whose name
 * was made to point at 127.0.0.1 sends its own name here. No header (not a browser): allowed.
 */
export function localHost(host, port) {
  if (host == null) return true;
  const m = /^(\[[0-9a-f:.]+\]|[^:\s]+)(?::(\d+))?$/i.exec(String(host).trim());
  return !!m && ['127.0.0.1', 'localhost', '[::1]'].includes(m[1].toLowerCase()) && (m[2] == null || Number(m[2]) === port);
}

/** Compares a secret in constant time (a wrong guess takes as long as an almost right one). */
export function sameSecret(given, secret) {
  const a = Buffer.from(String(given ?? '')); const b = Buffer.from(String(secret ?? ''));
  return a.length === b.length && b.length > 0 && timingSafeEqual(a, b);
}

export const RPC_PORTS = Array.from({ length: 10 }, (_, i) => 47860 + i);

export class RpcServer {
  /** @param {{file: string, call: (method: string, params: object) => Promise<any>}} o */
  constructor({ file, call }) {
    this.file = file; this.call = call;
    this.token = randomBytes(24).toString('hex');
    this.server = null; this.port = null;
  }

  async start(ports = RPC_PORTS) {
    for (const port of ports) {
      try {
        await new Promise((resolve, reject) => {
          const s = http.createServer((req, res) => this.handle(req, res));
          s.once('error', reject);
          s.listen(port, '127.0.0.1', () => { this.server = s; this.port = port; resolve(); });
        });
        break;
      } catch { /* port taken */ }
    }
    if (!this.server) throw new Error('No free local port for the AI agent link');
    await writeFile(this.file, JSON.stringify({ port: this.port, token: this.token, pid: process.pid }));
    return this.port;
  }

  stop() { this.server?.close(); this.server = null; }

  handle(req, res) {
    const send = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (req.method === 'OPTIONS') return send(403, { error: 'no' });
    if (!localHost(req.headers.host, this.port)) return send(403, { error: 'Only this computer may call Remashed' });
    if (req.headers.origin) return send(403, { error: 'Pages may not call Remashed' });
    if (req.method === 'GET' && req.url === '/hello') return send(200, { app: 'Remashed' });
    if (req.method !== 'POST' || req.url !== '/rpc') return send(404, { error: 'not found' });
    if (!sameSecret(req.headers['x-remashed-token'], this.token)) return send(401, { error: 'bad token' });
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (d) => { body += d; if (body.length > 2e6) req.destroy(); });
    req.on('end', async () => {
      let msg;
      try { msg = JSON.parse(body); } catch { return send(400, { error: 'bad JSON' }); }
      if (typeof msg?.method !== 'string') return send(400, { error: 'method?' });
      try { send(200, { result: await this.call(msg.method, msg.params ?? {}) }); } catch (err) { send(200, { error: String(err?.message ?? err) }); }
    });
  }
}
