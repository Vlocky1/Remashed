// The local door for AI agents answers this computer only (no page, no rebound site name, the whole
// token), and only known https pages open in the browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RpcServer, localHost, sameSecret } from '../src/main/rpc.js';
import { externalOk } from '../src/main/security.js';

const post = (port, headers) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/rpc', headers: { 'Content-Type': 'application/json', ...headers } }, (res) => {
    let text = ''; res.setEncoding('utf8');
    res.on('data', (d) => { text += d; });
    res.on('end', () => resolve({ status: res.statusCode, text }));
  });
  req.on('error', reject);
  req.end(JSON.stringify({ method: 'get_patch', params: {} }));
});

test('Host header and token checks', () => {
  assert.equal(localHost('127.0.0.1:47990', 47990), true);
  assert.equal(localHost('localhost', 47990), true);
  assert.equal(localHost('evil.example:47990', 47990), false);
  assert.equal(localHost('127.0.0.1:1', 47990), false);
  assert.equal(sameSecret('abc', 'abc'), true);
  assert.equal(sameSecret('abd', 'abc'), false);
  assert.equal(sameSecret('', ''), false);
});

test('agent door refuses a rebound site name, a page and a wrong token', async () => {
  const rpc = new RpcServer({ file: join(tmpdir(), `remashed-rpc-test-${process.pid}.json`), call: async (m) => ({ m }) });
  const port = await rpc.start(Array.from({ length: 10 }, (_, i) => 47990 + i));
  try {
    assert.equal((await post(port, { Host: `evil.example:${port}`, 'x-remashed-token': rpc.token })).status, 403);
    assert.equal((await post(port, { Origin: 'https://evil.example', 'x-remashed-token': rpc.token })).status, 403);
    assert.equal((await post(port, { 'x-remashed-token': 'nope' })).status, 401);
    const ok = await post(port, { 'x-remashed-token': rpc.token });
    assert.equal(ok.status, 200);
    assert.deepEqual(JSON.parse(ok.text), { result: { m: 'get_patch' } });
  } finally { rpc.stop(); }
});

test('only known https pages open in the browser', () => {
  assert.equal(externalOk('https://reboxed.github.io/remboursement.html'), true);
  assert.equal(externalOk('https://checkout.dodopayments.com/buy/pdt_x?quantity=1'), true);
  for (const bad of ['http://reboxed.github.io/', 'https://evil.example/', 'file:///C:/Windows/System32/calc.exe', 'ms-settings:', 'https://reboxed.github.io.evil.example/', 'https://dodopayments.com.evil.example/', null]) assert.equal(externalOk(bad), false, String(bad));
});
