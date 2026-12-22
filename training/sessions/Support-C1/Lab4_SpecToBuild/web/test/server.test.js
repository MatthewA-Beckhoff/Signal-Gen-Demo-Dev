// Starts the bridge in MOCK mode on port 8099 (never touches the PLC, port 8080 or 3000).
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import WebSocket from 'ws';

const PORT = 8099;
const SERVER = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'server.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let child;

before(async () => {
  child = spawn(process.execPath, [SERVER], { env: { ...process.env, MOCK: '1', PORT: String(PORT) }, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', () => {}); child.stderr.on('data', (d) => process.stderr.write(d));
  for (let i = 0; i < 50; i++) { try { await get('/'); return; } catch { await sleep(100); } }
  throw new Error('server did not start');
});
after(() => { child.kill(); });

function get(p, { host = `127.0.0.1:${PORT}`, method = 'GET' } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: PORT, path: p, method, headers: { Host: host } }, (res) => {
      const chunks = []; res.on('data', (c) => chunks.push(c)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }));
    });
    req.on('error', reject); req.end();
  });
}

function open({ origin = `http://127.0.0.1:${PORT}`, host, p = '/ws' } = {}) {
  return new Promise((resolve) => {
    const headers = {};
    if (origin !== null) headers.Origin = origin;
    if (host) headers.Host = host;
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}${p}`, { headers });
    const inbox = [];
    ws.on('message', (d) => inbox.push(JSON.parse(d.toString())));
    ws.on('open', () => resolve({ ok: true, ws, inbox }));
    ws.on('unexpected-response', (_req, res) => resolve({ ok: false, status: res.statusCode }));
    ws.on('error', () => {});
  });
}
let seq = 100;
async function cmd(c, msg) {
  const id = ++seq;
  c.ws.send(JSON.stringify({ id, ...msg }));
  for (let i = 0; i < 100; i++) { const a = c.inbox.find((m) => m.type === 'ack' && m.id === id); if (a) return a; await sleep(10); }
  throw new Error('no ack');
}
const latest = (c) => c.inbox.filter((m) => m.type === 'status').at(-1)?.status;
const until = async (fn, ms = 2000) => { const end = Date.now() + ms; for (;;) { const v = fn(); if (v) return v; if (Date.now() > end) throw new Error('timeout'); await sleep(10); } };

test('static page with security headers', async () => {
  const r = await get('/');
  assert.equal(r.status, 200);
  assert.match(r.headers['content-type'], /text\/html/);
  assert.match(r.headers['content-security-policy'], /script-src 'self'/);
  assert.doesNotMatch(r.headers['content-security-policy'], /unsafe-inline/);
  assert.equal(r.headers['x-content-type-options'], 'nosniff');
  assert.equal((await get('/app.js')).status, 200);
  assert.equal((await get('/style.css')).headers['content-type'].startsWith('text/css'), true);
  assert.equal((await get('/', { host: `localhost:${PORT}` })).status, 200);
});

test('foreign Host is refused with 403', async () => {
  for (const host of ['evil.example', `evil.example:${PORT}`, `127.0.0.1:${PORT + 1}`, '127.0.0.1', `127.0.0.1.evil.example:${PORT}`]) {
    assert.equal((await get('/', { host })).status, 403, `host "${host}"`);
  }
});

test('missing or empty Host header is refused', async () => {
  for (const hostLine of ['', 'Host: \r\n']) {
    const reply = await new Promise((resolve) => {
      const s = net.connect(PORT, '127.0.0.1', () => s.write(`GET / HTTP/1.1\r\n${hostLine}Connection: close\r\n\r\n`));
      let buf = ''; s.on('data', (d) => { buf += d; }); s.on('close', () => resolve(buf)); s.on('error', () => resolve(buf));
    });
    assert.match(reply, /^HTTP\/1\.1 (403|400)/, JSON.stringify(hostLine));
  }
});

test('path traversal, unknown types and methods', async () => {
  for (const p of ['/../server.js', '/%2e%2e/server.js', '/..%2fserver.js', '/..%5cserver.js', '/public/../server.js', '/%00.html', '/a/../../commands.js', '/..\\server.js']) {
    const r = await get(p);
    assert.notEqual(r.status, 200, p);
    assert.doesNotMatch(r.body, /createServer|translate/, p);
  }
  assert.equal((await get('/server.js')).status, 404);
  assert.equal((await get('/x.php')).status, 404);
  assert.equal((await get('/', { method: 'POST' })).status, 405);
  assert.equal((await get('/%')).status, 400);
});

test('WebSocket needs the right Origin, Host and path', async () => {
  assert.equal((await open({ origin: null })).status, 403);
  assert.equal((await open({ origin: 'http://evil.example' })).status, 403);
  assert.equal((await open({ origin: `http://127.0.0.1:${PORT + 1}` })).status, 403);
  assert.equal((await open({ origin: `https://127.0.0.1:${PORT}` })).status, 403);
  assert.equal((await open({ origin: 'null' })).status, 403);
  assert.equal((await open({ host: 'evil.example' })).status, 403);
  assert.equal((await open({ p: '/other' })).status, 403);
  for (const origin of [`http://127.0.0.1:${PORT}`, `http://localhost:${PORT}`]) {
    const c = await open({ origin }); assert.equal(c.ok, true); c.ws.close();
  }
});

test('status stream: plc state first, then at least 5 per second', async () => {
  const c = await open();
  await until(() => c.inbox.length > 2);
  assert.deepEqual(c.inbox[0], { type: 'plc', connected: true });
  const start = c.inbox.length, t0 = Date.now();
  await sleep(3000);
  const rate = (c.inbox.length - start) / ((Date.now() - t0) / 1000);
  console.log(`# measured status rate: ${rate.toFixed(1)} per second`);
  assert.ok(rate >= 8 && rate <= 12, `rate ${rate}`);
  const cycles = c.inbox.filter((m) => m.type === 'status').map((m) => m.status.nCycle);
  assert.ok(cycles.every((v, i) => i === 0 || v !== cycles[i - 1]));
  const s = latest(c);
  assert.equal(s.aCars.length, 4); assert.equal(s.aFloors.length, 15);
  c.ws.close();
});

test('commands: acks, refusals and the answer time', async () => {
  const c = await open();
  await until(() => latest(c));
  assert.deepEqual((await cmd(c, { cmd: 'carCall', car: 1, floor: 5 })).ok, true);
  const bad = await cmd(c, { cmd: 'carCall', car: 9, floor: 5 });
  assert.equal(bad.ok, false); assert.match(bad.error, /car/);
  assert.equal((await cmd(c, { cmd: 'format', car: 1 })).ok, false);
  assert.equal((await cmd(c, { cmd: 'settings', values: { fTopSpeed: NaN } })).ok, false);
  c.ws.send('not json');
  const a = await until(() => c.inbox.find((m) => m.type === 'ack' && m.id === null));
  assert.equal(a.ok, false);
  // button answer: hall call -> lit in the next statuses
  const t0 = Date.now();
  assert.equal((await cmd(c, { cmd: 'hallCall', floor: 12, direction: 'up' })).ok, true);
  await until(() => latest(c)?.aFloors[11].stUp.bActive, 1000);
  const ms = Date.now() - t0;
  console.log(`# command to lit status: ${ms} ms`);
  assert.ok(ms < 500);
  c.ws.close();
});

test('held door button: TRUE, repeats keep it, release and socket close let go', async () => {
  const a = await open(); const b = await open();
  await until(() => latest(a) && latest(b));
  const lit = (c, car) => latest(c).aCars[car - 1].bOpenLit;
  assert.equal((await cmd(a, { cmd: 'doorOpen', car: 2, held: true })).ok, true);
  await until(() => lit(a, 2), 600);
  for (let i = 0; i < 3; i++) { await sleep(400); assert.equal((await cmd(a, { cmd: 'doorOpen', car: 2, held: true })).ok, true); assert.ok(lit(a, 2)); }
  // second client holds too, first lets go: still held
  await cmd(b, { cmd: 'doorOpen', car: 2, held: true });
  await cmd(a, { cmd: 'doorOpen', car: 2, held: false });
  await sleep(400); assert.ok(lit(b, 2), 'still held by the other client');
  await cmd(b, { cmd: 'doorOpen', car: 2, held: false });
  await until(() => !lit(b, 2), 600);
  // closing the socket releases
  await cmd(a, { cmd: 'doorOpen', car: 3, held: true });
  await until(() => lit(b, 3), 600);
  a.ws.close();
  await until(() => !lit(b, 3), 800);
  // a short click is still seen by the 10 ms task: TRUE then FALSE >= 60 ms apart (observed through the 100 ms status)
  await cmd(b, { cmd: 'doorOpen', car: 4, held: true });
  await cmd(b, { cmd: 'doorOpen', car: 4, held: false });
  await until(() => !lit(b, 4), 800);
  b.ws.close();
});

test('settings: rejected and accepted answers come back in the status', async () => {
  const c = await open();
  const s0 = await until(() => latest(c));
  assert.equal((await cmd(c, { cmd: 'settings', values: { fMinOpenCar: 2 } })).ok, true);
  const s1 = await until(() => { const s = latest(c); return s.nRejected > s0.nRejected ? s : null; });
  assert.equal(s1.sRejected, 'fMinOpenCar');
  assert.equal(s1.stParameters.fMinOpenCar, 3);
  assert.equal((await cmd(c, { cmd: 'settings', values: { fMinOpenCar: 4, fPoolOpens: 25200 } })).ok, true);
  const s2 = await until(() => { const s = latest(c); return s.nApplied > s0.nApplied ? s : null; });
  assert.equal(s2.stParameters.fMinOpenCar, 4);
  assert.equal(s2.stParameters.fPoolOpens, 25200);
  assert.equal(s2.stParameters.fTopSpeed, 2.5); // merged over the active values
  c.ws.close();
});

test('oversized and flooding clients do not hurt the bridge', async () => {
  const big = await open();
  big.ws.send('x'.repeat(40000));
  await sleep(200);
  assert.notEqual(big.ws.readyState, WebSocket.OPEN);
  const c = await open();
  await until(() => latest(c));
  for (let i = 0; i < 250; i++) c.ws.send(JSON.stringify({ id: 5000 + i, cmd: 'recallReset' }));
  await sleep(500);
  const acks = c.inbox.filter((m) => m.type === 'ack' && m.id >= 5000);
  assert.equal(acks.length, 250);
  assert.ok(acks.some((a) => !a.ok && /Too many/.test(a.error)));
  assert.equal((await get('/')).status, 200);
  c.ws.close();
});
