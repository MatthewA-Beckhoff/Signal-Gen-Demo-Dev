// Gateway entry point: static web server for public/ and the WebSocket hub (PLAN 6.1-6.3).

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';
import * as cfg from './config.js';
import { Plc } from './plc.js';
import { TrendStore } from './trend.js';

const PUBLIC_DIR = path.resolve(fileURLToPath(new URL('../public', import.meta.url)));

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
};

const log = (msg) => console.log(`${new Date().toISOString()} ${msg}`);

// ---------- static files ----------

function send(res, code, text) {
  res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(text);
}

/** Resolve a URL path inside PUBLIC_DIR, or null if it escapes it. */
export function resolvePublic(urlPath, root = PUBLIC_DIR) {
  let p;
  try {
    p = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (p.includes('\0')) return null;
  if (p.endsWith('/')) p += 'index.html';
  const full = path.resolve(root, `.${path.posix.normalize(`/${p}`)}`);
  return full.startsWith(root + path.sep) ? full : null;
}

function serveStatic(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    send(res, 405, 'Method not allowed');
    return;
  }
  const full = resolvePublic(new URL(req.url, 'http://localhost').pathname);
  if (!full) {
    send(res, 403, 'Forbidden');
    return;
  }
  fs.stat(full, (err, st) => {
    if (err || !st.isFile()) {   // directories are never listed
      send(res, 404, 'Not found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(full).toLowerCase()] ?? 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    });
    if (req.method === 'HEAD') res.end();
    else fs.createReadStream(full).pipe(res);
  });
}

// ---------- gateway ----------

function main() {
  const plc = new Plc(log);
  const trend = new TrendStore(cfg.TREND_CAPACITY);
  const server = http.createServer(serveStatic);
  const wss = new WebSocketServer({ server, path: cfg.WS_PATH });

  const sendTo = (ws, msg) => {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  };
  const broadcast = (msg) => {
    const data = JSON.stringify(msg);
    for (const ws of wss.clients) if (ws.readyState === WebSocket.OPEN) ws.send(data);
  };
  const hello = () => ({
    type: 'hello',
    tankCount: plc.tankCount,
    connected: plc.connected,
    config: {
      statusPeriodMs: cfg.STATUS_PERIOD_MS,
      trendPeriodMs: cfg.TREND_PERIOD_MS,
      trendSeconds: cfg.TREND_SECONDS,
      trendCapacity: cfg.TREND_CAPACITY,
    },
  });

  plc.on('hello', () => {
    trend.reset(plc.tankCount);
    broadcast(hello());
  });
  plc.on('connection', () => broadcast(hello()));
  plc.on('status', () => {
    broadcast({ type: 'status', connected: plc.connected, time: new Date().toISOString(), tanks: plc.tanks });
  });

  setInterval(() => {
    if (!plc.connected || plc.tanks.length !== trend.tankCount) return;
    const t = Date.now();
    const samples = plc.tanks.map((k) => ({ t, level: k.level, setpoint: k.setpoint, valvePos: k.valvePos }));
    trend.pushAll(samples);
    broadcast({ type: 'trendPoint', t, tanks: samples });
  }, cfg.TREND_PERIOD_MS);

  async function handle(ws, msg) {
    const tank = msg.tank;
    switch (msg.type) {
      case 'operation': {
        const { mode, manualValve, demand, faultInject } = msg;
        const result = await plc.request('operation', tank, { mode, manualValve, demand, faultInject });
        sendTo(ws, { type: 'result', reqId: msg.reqId, tank, kind: 'operation', ...result });
        break;
      }
      case 'settings': {
        const result = await plc.request('settings', tank, { settings: msg.settings });
        sendTo(ws, { type: 'result', reqId: msg.reqId, tank, kind: 'settings', ...result });
        break;
      }
      case 'ack': {
        const result = await plc.ack(tank, msg.alarm);
        sendTo(ws, { type: 'result', reqId: msg.reqId, tank, kind: 'ack', ...result });
        break;
      }
      case 'ackAll': {
        const result = await plc.ackAll();
        sendTo(ws, { type: 'result', reqId: msg.reqId, kind: 'ackAll', ...result });
        break;
      }
      case 'trendRequest':
        sendTo(ws, { type: 'trend', tank, samples: trend.history(tank) });
        break;
      default:
        sendTo(ws, { type: 'result', reqId: msg.reqId, ok: false, code: 'UnknownMessage', text: `Unknown message type: ${msg.type}` });
    }
  }

  wss.on('connection', (ws) => {
    sendTo(ws, hello());
    ws.on('message', (data) => {
      let msg;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        sendTo(ws, { type: 'result', ok: false, code: 'BadJson', text: 'Message is not valid JSON' });
        return;
      }
      handle(ws, msg).catch((err) => log(`message handling failed: ${err.message}`));
    });
  });

  server.listen(cfg.HTTP_PORT, cfg.HOST, () => log(`listening on http://${cfg.HOST}:${cfg.HTTP_PORT} (WebSocket ${cfg.WS_PATH})`));
  plc.start();

  const shutdown = async () => {
    log('shutting down');
    await plc.stop();
    server.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
