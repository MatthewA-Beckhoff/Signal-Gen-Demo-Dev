// MiniSignalGen web HMI bridge: serves public/ and relays PLC data over ADS (ads-client).
// Listens on 127.0.0.1 only. Configure with env vars ADS_NETID, ADS_PORT, HTTP_PORT, READ_ONLY=1.
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('ads-client');

const CFG = {
  netId: process.env.ADS_NETID || 'localhost',
  adsPort: Number(process.env.ADS_PORT || 851),
  httpPort: Number(process.env.HTTP_PORT || 8080),
  readOnly: process.env.READ_ONLY === '1',
};

const NUM_CHANNELS = 3;
const LIVE_CYCLE_MS = 10;      // ADS notification cycle for the live trend
const PUSH_INTERVAL_MS = 50;   // how often batched samples go to the browser
const CONFIG_POLL_MS = 500;
const STATE_POLL_MS = 1000;
const RETRY_MS = 3000;
const CAPTURE_TIMEOUT_MS = 200000; // longest capture: 2000 samples × divider 80 × 1 ms = 160 s
const MAX_BODY = 4096;

// Writable ST_ChannelConfig fields with their validation rules (units as in the PLC).
const FIELDS = {
  bEnable:    { type: 'bool' },
  eWaveform:  { type: 'int', min: 0, max: 2 },      // E_Waveform: 0 Sine, 1 Square, 2 Triangle
  fFreqHz:    { type: 'num', min: 0.001, max: 100 }, // FB_Channel clamps to 0.1 / cycle time = 100 Hz at 1 ms
  fAmplitude: { type: 'num', min: 0, max: 10 },
  fOffset:    { type: 'num', min: -10, max: 10 },
  fDutyCycle: { type: 'num', min: 0, max: 100 },     // percent
};

const client = new Client({
  targetAmsNetId: CFG.netId,
  targetAdsPort: CFG.adsPort,
  objectifyEnumerations: false, // enums as plain numbers both ways
  autoReconnect: true,
});

const state = {
  connected: false,
  plcState: null,
  lastError: null,
  config: null,
  captureBusy: false,
};
let liveBuffer = [];   // [{t, out:[..], raw:[..]}] waiting to be pushed
let latestRaw = null;
let subscribed = false;
const sseClients = new Set();

// ---------- ADS ----------

async function connectLoop() {
  while (!client.connection.connected) {
    try {
      await client.connect();
      log(`ADS connected to ${CFG.netId}:${CFG.adsPort}`);
    } catch (err) {
      setError(`connect: ${err.message}`);
      await sleep(RETRY_MS);
    }
  }
  state.connected = true;
  state.lastError = null;
  await subscribeLive();
}

async function subscribeLive() {
  if (subscribed) return;
  try {
    await client.subscribeValue('GVL_Status.aRaw', (d) => { latestRaw = d.value; }, LIVE_CYCLE_MS, false);
    await client.subscribeValue('GVL_Status.aOutput', (d) => {
      liveBuffer.push({ t: d.timestamp.getTime(), out: d.value, raw: latestRaw });
      if (liveBuffer.length > 2000) liveBuffer.splice(0, liveBuffer.length - 2000);
    }, LIVE_CYCLE_MS, false);
    subscribed = true;
  } catch (err) {
    setError(`subscribe: ${err.message}`);
  }
}

client.on('connectionLost', () => { state.connected = false; setError('ADS connection lost, reconnecting'); });
client.on('reconnect', () => { state.connected = true; state.lastError = null; log('ADS reconnected'); });
client.on('plcSymbolVersionChange', () => log('PLC symbol version changed (new download or activation)'));

async function pollConfig() {
  if (!client.connection.connected) return;
  try {
    const r = await client.readValue('GVL_Config.aChannel');
    state.config = r.value;
  } catch (err) {
    setError(`read config: ${err.message}`);
  }
}

async function pollPlcState() {
  state.connected = client.connection.connected;
  if (!state.connected) { state.plcState = null; return; }
  try {
    const s = await client.readPlcRuntimeState();
    state.plcState = s.adsStateStr || String(s.adsState);
  } catch (err) {
    state.plcState = null;
    setError(`read state: ${err.message}`);
  }
}

async function writeChannel(n, body) {
  const writes = [];
  for (const [key, rule] of Object.entries(FIELDS)) {
    if (!(key in body)) continue;
    writes.push([key, validate(key, rule, body[key])]);
  }
  if (writes.length === 0) throw httpError(400, 'no writable fields in request');
  for (const [key, value] of writes) {
    await client.writeValue(`GVL_Config.aChannel[${n}].${key}`, value);
  }
  await pollConfig();
  return Object.fromEntries(writes);
}

async function runCapture(divider) {
  if (state.captureBusy) throw httpError(409, 'a capture is already running');
  state.captureBusy = true;
  try {
    await client.writeValue('GVL_Capture.nDivider', divider);
    await client.writeValue('GVL_Capture.bStart', true);
    // FB_Capture clears bStart on its next cycle; if it doesn't, the PLC isn't running and
    // bDone would still describe the previous capture.
    const tStart = Date.now();
    while ((await client.readValue('GVL_Capture.bStart')).value) {
      if (Date.now() - tStart > 2000) {
        await client.writeValue('GVL_Capture.bStart', false);
        throw httpError(503, 'PLC did not pick up the capture request. Is the PLC running?');
      }
      await sleep(50);
    }
    const t0 = Date.now();
    for (;;) {
      const done = (await client.readValue('GVL_Capture.bDone')).value;
      const busy = (await client.readValue('GVL_Capture.bBusy')).value;
      if (done && !busy) break;
      if (Date.now() - t0 > CAPTURE_TIMEOUT_MS) throw httpError(504, 'capture timed out');
      await sleep(200);
    }
    const [period, count, ch1, ch2, ch3] = await Promise.all([
      client.readValue('GVL_Capture.fSamplePeriod'),
      client.readValue('GVL_Capture.nCount'),
      client.readValue('GVL_Capture.aCh1'),
      client.readValue('GVL_Capture.aCh2'),
      client.readValue('GVL_Capture.aCh3'),
    ]);
    const n = count.value;
    return { samplePeriod: period.value, divider, count: n,
             channels: [ch1.value.slice(0, n), ch2.value.slice(0, n), ch3.value.slice(0, n)] };
  } finally {
    state.captureBusy = false;
  }
}

// ---------- HTTP ----------

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'GET' && url.pathname === '/') return sendFile(res, 'index.html');
    if (req.method === 'GET' && url.pathname === '/api/state') return sendJson(res, 200, publicState());
    if (req.method === 'GET' && url.pathname === '/api/stream') return openStream(req, res);

    const m = url.pathname.match(/^\/api\/channel\/(\d+)$/);
    if (req.method === 'POST' && m) {
      guardWrite(req);
      const n = Number(m[1]);
      if (n < 1 || n > NUM_CHANNELS) throw httpError(400, `channel must be 1..${NUM_CHANNELS}`);
      const written = await writeChannel(n, await readJson(req));
      log(`write channel ${n}: ${JSON.stringify(written)}`);
      return sendJson(res, 200, { ok: true, written, config: state.config });
    }
    if (req.method === 'POST' && url.pathname === '/api/capture') {
      guardWrite(req);
      const body = await readJson(req);
      const divider = validate('divider', { type: 'int', min: 1, max: 100000 }, body.divider ?? 1);
      log(`capture start, divider ${divider}`);
      return sendJson(res, 200, await runCapture(divider));
    }
    throw httpError(404, 'not found');
  } catch (err) {
    sendJson(res, err.status || 500, { ok: false, error: err.message });
  }
});

function openStream(req, res) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  res.write(`event: state\ndata: ${JSON.stringify(publicState())}\n\n`);
  sseClients.add(res);
  req.on('close', () => sseClients.delete(res));
}

function broadcast(event, data) {
  const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of sseClients) res.write(msg);
}

function publicState() {
  return { connected: state.connected, plcState: state.plcState, lastError: state.lastError,
           config: state.config, captureBusy: state.captureBusy, readOnly: CFG.readOnly,
           target: `${CFG.netId}:${CFG.adsPort}`, liveCycleMs: LIVE_CYCLE_MS };
}

// Writes only from this machine's page (blocks cross-site form posts) and only when not read-only.
function guardWrite(req) {
  if (CFG.readOnly) throw httpError(403, 'bridge is running read-only (READ_ONLY=1)');
  if (!client.connection.connected) throw httpError(503, 'not connected to the PLC');
  const origin = req.headers.origin;
  if (origin && origin !== `http://127.0.0.1:${CFG.httpPort}` && origin !== `http://localhost:${CFG.httpPort}`) {
    throw httpError(403, 'cross-origin write refused');
  }
  if (!String(req.headers['content-type'] || '').startsWith('application/json')) {
    throw httpError(415, 'content-type must be application/json');
  }
}

function validate(key, rule, v) {
  if (rule.type === 'bool') {
    if (typeof v !== 'boolean') throw httpError(400, `${key} must be true/false`);
    return v;
  }
  const n = Number(v);
  if (!Number.isFinite(n)) throw httpError(400, `${key} must be a number`);
  if (rule.type === 'int' && !Number.isInteger(n)) throw httpError(400, `${key} must be an integer`);
  if (n < rule.min || n > rule.max) throw httpError(400, `${key} must be ${rule.min}..${rule.max}`);
  return n;
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (c) => {
      body += c;
      if (body.length > MAX_BODY) { reject(httpError(413, 'body too large')); req.destroy(); }
    });
    req.on('end', () => {
      try { resolve(body ? JSON.parse(body) : {}); } catch { reject(httpError(400, 'invalid JSON')); }
    });
    req.on('error', reject);
  });
}

function sendFile(res, name) {
  fs.readFile(path.join(__dirname, 'public', name), (err, data) => {
    if (err) return sendJson(res, 404, { ok: false, error: 'not found' });
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}

function sendJson(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
}

function httpError(status, message) { return Object.assign(new Error(message), { status }); }
function setError(msg) {
  if (/Getting symbol/.test(msg)) msg += ` (is MiniSignalGen activated on ${CFG.netId}:${CFG.adsPort}?)`;
  if (state.lastError !== msg) log(msg);
  state.lastError = msg;
}
function log(msg) { console.log(`${new Date().toISOString()}  ${msg}`); }
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

// ---------- start ----------

setInterval(() => {
  if (liveBuffer.length) { broadcast('samples', liveBuffer); liveBuffer = []; }
}, PUSH_INTERVAL_MS);
setInterval(async () => { await pollConfig(); }, CONFIG_POLL_MS);
setInterval(async () => {
  await pollPlcState();
  if (state.connected && !subscribed) await subscribeLive(); // retry, e.g. after MiniSignalGen gets activated
  broadcast('state', publicState());
}, STATE_POLL_MS);

server.listen(CFG.httpPort, '127.0.0.1', () => {
  log(`Web HMI on http://127.0.0.1:${CFG.httpPort}  (ADS ${CFG.netId}:${CFG.adsPort}${CFG.readOnly ? ', READ-ONLY' : ''})`);
  connectLoop();
});

process.on('SIGINT', async () => {
  try { await client.disconnect(); } catch { /* exiting anyway */ }
  process.exit(0);
});
