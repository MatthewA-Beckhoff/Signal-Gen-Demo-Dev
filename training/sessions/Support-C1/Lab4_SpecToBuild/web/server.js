// Bridge between the browser and the PLC: serves web/public, pushes GVL_Hmi.stStatus over a
// WebSocket and forwards the allowed commands (commands.js). It makes no decisions.
// Listens on 127.0.0.1 only, and refuses requests that do not name this server in Host/Origin.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { translate } from './commands.js';
import { createHolds } from './holds.js';

const HOST = '127.0.0.1';
const PORT = Number(process.env.PORT) || 8080;
const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');
const MAX_CLIENTS = 20;
const MAX_MESSAGE_BYTES = 16 * 1024;
const MAX_MESSAGES_PER_SECOND = 100;

const log = (text) => console.log(`${new Date().toTimeString().slice(0, 8)} ${text}`);

const allowedHosts = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);
const allowedOrigins = new Set([`http://127.0.0.1:${PORT}`, `http://localhost:${PORT}`]);

const MIME = new Map(Object.entries({
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.png': 'image/png', '.json': 'application/json; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
}));

const SECURITY_HEADERS = {
  'Content-Security-Policy': [
    "default-src 'none'", "script-src 'self'", "style-src 'self'", "img-src 'self' data:",
    `connect-src 'self' ws://127.0.0.1:${PORT} ws://localhost:${PORT}`,
    "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
  ].join('; '),
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cache-Control': 'no-store',
};

// ---- PLC source: the real ADS connection, or the fake one for page development ----
let source;
if (process.env.MOCK === '1') {
  const { createMockSource } = await import('./mock.js');
  source = createMockSource({ log });
} else {
  const { createAdsSource } = await import('./ads-source.js');
  source = createAdsSource({ log });
}

// ---- Write queue: one write at a time, in the order the messages arrived ----
let queue = Promise.resolve();
function enqueue(task) {
  const result = queue.then(task);
  queue = result.catch(() => {});
  return result;
}
const writeNow = (p, v) => enqueue(() => source.write(p, v));
const holds = createHolds({ write: writeNow, log });

// ---- State shared with the clients ----
let plcConnected = false;
let latestStatus = null;
let latestText = null;

// BigInt (64-bit PLC types) has no JSON form. Dates already become strings.
const replacer = (_k, v) => (typeof v === 'bigint' ? Number(v) : v);

// ---- HTTP: static files only ----
function hostOk(req) { return allowedHosts.has(req.headers.host ?? ''); }

function deny(res, code, text) {
  res.writeHead(code, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(text);
}

async function serveStatic(req, res) {
  let pathname;
  try { pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { return deny(res, 400, 'Bad request'); }
  if (pathname === '/') pathname = '/index.html';
  if (pathname.includes('\0') || pathname.includes('\\') || pathname.split('/').includes('..')) return deny(res, 400, 'Bad request');
  const type = MIME.get(path.extname(pathname).toLowerCase());
  if (!type) return deny(res, 404, 'Not found');
  const file = path.join(PUBLIC_DIR, pathname);
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return deny(res, 400, 'Bad request');
  try {
    const real = await fs.promises.realpath(file);       // a link inside public/ must not lead out of it
    if (!real.startsWith(PUBLIC_DIR + path.sep)) return deny(res, 404, 'Not found');
    const data = await fs.promises.readFile(real);
    res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': type, 'Content-Length': data.length });
    res.end(req.method === 'HEAD' ? undefined : data);
  } catch {
    deny(res, 404, 'Not found');
  }
}

const server = http.createServer((req, res) => {
  if (!hostOk(req)) return deny(res, 403, 'Forbidden');
  if (req.method !== 'GET' && req.method !== 'HEAD') return deny(res, 405, 'Method not allowed');
  serveStatic(req, res);
});

// ---- WebSocket ----
const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });
let nextClient = 1;

server.on('upgrade', (req, socket, head) => {
  let pathname = '';
  try { pathname = new URL(req.url, 'http://x').pathname; } catch { /* stays empty */ }
  const ok = hostOk(req) && allowedOrigins.has(req.headers.origin ?? '') && pathname === '/ws' && wss.clients.size < MAX_CLIENTS;
  if (!ok) {
    socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => onConnection(ws));
});

const send = (ws, obj) => { if (ws.readyState === 1) ws.send(JSON.stringify(obj)); };

function onConnection(ws) {
  const client = nextClient++;
  let windowStart = Date.now();
  let count = 0;
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  log(`client ${client} connected (${wss.clients.size} total)`);
  send(ws, { type: 'plc', connected: plcConnected });
  if (latestText && ws.readyState === 1) ws.send(latestText);

  ws.on('message', (data, isBinary) => {
    if (isBinary) return;
    const now = Date.now();
    if (now - windowStart >= 1000) { windowStart = now; count = 0; }
    let msg;
    try { msg = JSON.parse(data.toString()); } catch { return send(ws, { type: 'ack', id: null, ok: false, error: 'Message is not valid JSON' }); }
    const id = (typeof msg?.id === 'string' && msg.id.length <= 64) || Number.isSafeInteger(msg?.id) ? msg.id : null;
    const ack = (ok, error) => send(ws, ok ? { type: 'ack', id, ok } : { type: 'ack', id, ok, error });
    if (++count > MAX_MESSAGES_PER_SECOND) return ack(false, 'Too many commands');
    handle(client, msg).then(() => ack(true), (e) => ack(false, e.message));
  });

  ws.on('close', () => {
    holds.dropClient(client);
    log(`client ${client} left`);
  });
  ws.on('error', () => {}); // 'close' follows
}

async function handle(client, msg) {
  const r = translate(msg, latestStatus);
  if (!r.ok) throw new Error(r.error);
  if (!plcConnected) throw new Error('No PLC connection');
  if (r.hold) {
    if (r.hold.held) await holds.hold(client, r.hold.car);
    else holds.release(client, r.hold.car);
  }
  if (r.writes.length) {
    await enqueue(async () => { for (const w of r.writes) await source.write(w.path, w.value); });
  }
}

function broadcast(text) {
  for (const ws of wss.clients) {
    if (ws.readyState === 1 && ws.bufferedAmount < 1_000_000) ws.send(text); // a slow client skips frames
  }
}

source.start({
  onStatus(status) {
    latestStatus = status;
    latestText = JSON.stringify({ type: 'status', status }, replacer);
    broadcast(latestText);
  },
  onState(connected) {
    plcConnected = connected;
    if (!connected) { latestStatus = null; latestText = null; holds.reset(); }
    broadcast(JSON.stringify({ type: 'plc', connected }));
  },
});

// Dead sockets are dropped, which also releases a held open button.
const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 10_000);
heartbeat.unref();

// An ADS or socket error must never take the bridge down.
process.on('uncaughtException', (e) => log(`unexpected error: ${e.stack ?? e}`));
process.on('unhandledRejection', (e) => log(`unexpected rejection: ${e?.stack ?? e}`));

// ---- Start and stop ----
server.listen(PORT, HOST, () => log(`Elevator bridge on http://${HOST}:${PORT}${process.env.MOCK === '1' ? ' (MOCK data)' : ''}`));

let stopping = false;
async function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  log(`${signal}: shutting down`);
  const force = setTimeout(() => process.exit(0), 3000);
  force.unref();
  // Let go of any held door button now instead of waiting for the PLC time-out.
  if (plcConnected) {
    await Promise.all(holds.held().map((car) => writeNow(`GVL_Hmi.aCars[${car}].bOpenHeld`, false).catch(() => {})));
  }
  holds.stop();
  source.stop();
  clearInterval(heartbeat);
  for (const ws of wss.clients) ws.close(1001, 'Server stopping');
  server.close(() => process.exit(0));
  server.closeAllConnections();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
