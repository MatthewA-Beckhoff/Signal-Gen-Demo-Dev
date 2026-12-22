'use strict';
/*
 * Tank management bridge.
 *   - serves ui/public/ over HTTP
 *   - WebSocket on the same port: pushes GVL_Hmi status/config, accepts commands
 *   - talks ADS (ads-client) to the PLC; recovers on its own after PLC stop/start/activation
 * Listens on 127.0.0.1 only by default. No authentication (by request), so the Host and
 * Origin headers are checked to keep other web pages and DNS-rebinding tricks out.
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const { WebSocketServer } = require('ws');
const { Client, ADS } = require('ads-client');

// ---------------------------------------------------------------- configuration
function loadConfig() {
  const cfg = { amsNetId: '127.0.0.1.1.1', adsPort: 851, httpPort: 3100, bindAddress: '127.0.0.1' };
  const file = path.join(__dirname, '..', 'config.json');
  try {
    Object.assign(cfg, JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch (err) {
    if (err.code !== 'ENOENT') console.error(`config.json ignored: ${err.message}`);
  }
  const env = process.env;
  if (env.AMS_NET_ID) cfg.amsNetId = env.AMS_NET_ID;
  if (env.ADS_PORT) cfg.adsPort = Number(env.ADS_PORT);
  if (env.HTTP_PORT) cfg.httpPort = Number(env.HTTP_PORT);
  if (env.BIND_ADDRESS) cfg.bindAddress = env.BIND_ADDRESS;
  cfg.adsPort = Number(cfg.adsPort);
  cfg.httpPort = Number(cfg.httpPort);
  return cfg;
}

const CONFIG = loadConfig();
const PUBLIC_DIR = path.join(__dirname, '..', 'public');

// ---------------------------------------------------------------- PLC layout
const SYM = {
  count: 'GVL_Param.nTankCount',
  status: 'GVL_Hmi.astStatus',
  cfg: 'GVL_Hmi.astCfg',
  cmd: 'GVL_Hmi.astCmd',
  stopAll: 'GVL_Hmi.bStopAll',
  resetAll: 'GVL_Hmi.bResetAll',
};
const STATE_NAMES = ['Stopped', 'Holding', 'Filling', 'Draining', 'Drained', 'Manual', 'Alarm'];
const ALARM_NAMES = ['None', 'HighHigh', 'LowLow', 'FillTimeout', 'DrainTimeout'];

// ST_TankCmd BOOL members the browser may write. 'oneShot': the PLC clears it, so TRUE is written.
const CMD_ONE_SHOT = ['bAuto', 'bManual', 'bStop', 'bDrain', 'bResume', 'bReset'];
const CMD_LEVEL = ['bManualInlet', 'bManualOutlet'];

// ST_TankConfig. kind: pct = 0..100, rate = >= 0, time = TIME in ms (> 0), bool
const CFG_FIELDS = {
  fSetpoint: 'pct',
  fDeadband: 'pct',
  fHighHighLimit: 'pct',
  fLowLowLimit: 'pct',
  tFlowTimeout: 'time',
  fTimeoutMinChange: 'pct',
  fInflowRate: 'rate',
  fOutflowRate: 'rate',
  fConsumerDraw: 'rate',
  bFaultInletStuck: 'bool',
  bFaultOutletStuck: 'bool',
  bFaultSensorFrozen: 'bool',
};
const MAX_TIME_MS = 0xFFFFFFFF; // TIME is a UDINT of milliseconds

const RETRY_MS = 1000;
const WATCHDOG_MS = 2000;
const NOTIFY_CYCLE_MS = 50; // on-change cycle time (<= 100 ms required)

// ---------------------------------------------------------------- logging
const log = (...a) => console.log(new Date().toISOString().slice(11, 23), ...a);

// ---------------------------------------------------------------- shared state
const state = {
  conn: 'plcOffline', // 'connected' | 'plcOffline'
  detail: 'starting',
  tankCount: 0,
  status: [], // normalised, index 0 = tank 1
  cfg: [],
  client: null, // active ads-client while connected
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- normalising PLC values
function enumToNumber(v) {
  if (typeof v === 'number') return v;
  if (v && typeof v === 'object') {
    if (typeof v.value === 'number') return v.value;
    if (typeof v.name === 'string') {
      const i = STATE_NAMES.indexOf(v.name);
      if (i >= 0) return i;
    }
  }
  return -1;
}

function normStatus(s) {
  const eState = enumToNumber(s.eState);
  const ab = Array.isArray(s.abAlarm) ? s.abAlarm.map(Boolean) : [];
  while (ab.length < ALARM_NAMES.length) ab.push(false);
  return {
    eState,
    stateName: STATE_NAMES[eState] || 'Unknown',
    fLevel: s.fLevel,
    bLevelValid: !!s.bLevelValid,
    bInletOpen: !!s.bInletOpen,
    bOutletOpen: !!s.bOutletOpen,
    fSetpoint: s.fSetpoint,
    fDrainTarget: s.fDrainTarget,
    bAlarmActive: !!s.bAlarmActive,
    abAlarm: ab,
    alarms: ALARM_NAMES.filter((_, i) => i > 0 && ab[i]), // names of active alarms (index 0 = None is skipped)
    sLastRejectReason: typeof s.sLastRejectReason === 'string' ? s.sLastRejectReason : '',
  };
}

function normCfg(c) {
  const out = {};
  for (const k of Object.keys(CFG_FIELDS)) out[k] = c[k]; // TIME arrives as ms number
  return out;
}

// ---------------------------------------------------------------- HTTP (static files)
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function hostAllowed(req) {
  const host = (req.headers.host || '').toLowerCase();
  const hostname = host.startsWith('[') ? host.slice(0, host.indexOf(']') + 1) : host.split(':')[0];
  return ['localhost', '127.0.0.1', '[::1]'].includes(hostname);
}

function originAllowed(req) {
  const origin = req.headers.origin;
  if (!origin) return true; // non-browser clients (tests)
  try {
    return new URL(origin).host.toLowerCase() === (req.headers.host || '').toLowerCase();
  } catch {
    return false;
  }
}

const server = http.createServer((req, res) => {
  if (!hostAllowed(req)) {
    res.writeHead(403).end('Forbidden');
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' }).end('Method Not Allowed');
    return;
  }
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  } catch {
    res.writeHead(400).end('Bad Request');
    return;
  }
  if (pathname === '/') pathname = '/index.html';
  const file = path.normalize(path.join(PUBLIC_DIR, pathname));
  if (file !== PUBLIC_DIR && !file.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403).end('Forbidden');
    return;
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(req.method === 'HEAD' ? undefined : data);
  });
});

// ---------------------------------------------------------------- WebSocket
const wss = new WebSocketServer({
  server,
  maxPayload: 64 * 1024,
  verifyClient: ({ req }) => hostAllowed(req) && originAllowed(req),
});

function send(ws, obj) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(obj));
}
function broadcast(obj) {
  const text = JSON.stringify(obj);
  for (const ws of wss.clients) if (ws.readyState === ws.OPEN) ws.send(text);
}
const connMsg = () => ({ type: 'conn', state: state.conn, detail: state.detail });
const snapshotMsg = () => ({
  type: 'snapshot',
  tankCount: state.tankCount,
  stateNames: STATE_NAMES,
  alarmNames: ALARM_NAMES,
  status: state.status,
  cfg: state.cfg,
});

wss.on('connection', (ws, req) => {
  log(`client connected (${wss.clients.size} total) from ${req.socket.remoteAddress}`);
  send(ws, connMsg());
  if (state.conn === 'connected') send(ws, snapshotMsg());
  ws.on('message', (data, isBinary) => handleClientMessage(ws, data, isBinary));
  ws.on('close', () => log(`client disconnected (${wss.clients.size} left)`));
  ws.on('error', (err) => log(`client socket error: ${err.message}`));
});

function setConn(newState, detail) {
  if (state.conn === newState && state.detail === detail) return;
  const changed = state.conn !== newState;
  state.conn = newState;
  state.detail = detail || '';
  if (changed) log(`connection state: ${newState}${detail ? ' (' + detail + ')' : ''}`);
  broadcast(connMsg());
  if (newState === 'connected') broadcast(snapshotMsg());
}

// ---------------------------------------------------------------- validation of client messages
class BadRequest extends Error {}

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

function checkTank(m) {
  if (!Number.isInteger(m.tank) || m.tank < 1) throw new BadRequest('tank must be an integer >= 1');
  if (state.tankCount > 0 && m.tank > state.tankCount) throw new BadRequest(`tank must be 1..${state.tankCount}`);
}

// Returns a list of ADS writes [{path, value}] or throws BadRequest. Never touches the PLC.
function planWrites(m) {
  if (!m || typeof m !== 'object' || Array.isArray(m)) throw new BadRequest('message must be a JSON object');
  switch (m.type) {
    case 'cmd': {
      checkTank(m);
      const base = `${SYM.cmd}[${m.tank}]`;
      if (CMD_ONE_SHOT.includes(m.name)) {
        if (m.value !== undefined && m.value !== true) throw new BadRequest(`${m.name} is a one-shot, value must be true or omitted`);
        if (m.name === 'bDrain') {
          if (!isNum(m.drainTarget) || m.drainTarget < 0 || m.drainTarget > 100)
            throw new BadRequest('bDrain needs drainTarget, a number 0..100');
          return [
            { path: `${base}.fDrainTarget`, value: m.drainTarget },
            { path: `${base}.bDrain`, value: true },
          ];
        }
        if (m.drainTarget !== undefined) throw new BadRequest('drainTarget only goes with bDrain');
        return [{ path: `${base}.${m.name}`, value: true }];
      }
      if (CMD_LEVEL.includes(m.name)) {
        if (typeof m.value !== 'boolean') throw new BadRequest(`${m.name} needs a boolean value`);
        return [{ path: `${base}.${m.name}`, value: m.value }];
      }
      throw new BadRequest(`unknown command name: ${String(m.name)}`);
    }
    case 'cfg': {
      checkTank(m);
      const c = m.cfg;
      if (!c || typeof c !== 'object' || Array.isArray(c)) throw new BadRequest('cfg must be an object');
      for (const k of Object.keys(c)) if (!(k in CFG_FIELDS)) throw new BadRequest(`unknown cfg field: ${k}`);
      const out = {};
      for (const [k, kind] of Object.entries(CFG_FIELDS)) {
        const v = c[k];
        if (v === undefined) throw new BadRequest(`cfg.${k} is missing (the whole config is written at once)`);
        switch (kind) {
          case 'bool':
            if (typeof v !== 'boolean') throw new BadRequest(`cfg.${k} must be a boolean`);
            break;
          case 'pct':
            if (!isNum(v) || v < 0 || v > 100) throw new BadRequest(`cfg.${k} must be a number 0..100`);
            break;
          case 'rate':
            if (!isNum(v) || v < 0) throw new BadRequest(`cfg.${k} must be a number >= 0`);
            break;
          case 'time':
            if (!Number.isInteger(v) || v <= 0 || v > MAX_TIME_MS)
              throw new BadRequest(`cfg.${k} must be an integer number of ms, > 0`);
            break;
        }
        out[k] = v;
      }
      return [{ path: `${SYM.cfg}[${m.tank}]`, value: out }];
    }
    case 'global':
      if (m.name === 'StopAll') return [{ path: SYM.stopAll, value: true }];
      if (m.name === 'ResetAll') return [{ path: SYM.resetAll, value: true }];
      throw new BadRequest(`unknown global name: ${String(m.name)}`);
    default:
      throw new BadRequest(`unknown message type: ${String(m && m.type)}`);
  }
}

// ADS writes are serialised so that e.g. fDrainTarget always lands before bDrain.
let writeChain = Promise.resolve();

function handleClientMessage(ws, data, isBinary) {
  let m;
  if (isBinary) {
    send(ws, { type: 'error', error: 'binary messages are not supported' });
    return;
  }
  try {
    m = JSON.parse(data.toString('utf8'));
  } catch {
    send(ws, { type: 'error', error: 'invalid JSON' });
    return;
  }
  const id = m && typeof m === 'object' ? m.id : undefined;
  const reply = (obj) => send(ws, id === undefined ? obj : { ...obj, id });

  let writes;
  try {
    writes = planWrites(m);
  } catch (err) {
    if (!(err instanceof BadRequest)) throw err;
    log(`rejected ${m && m.type}: ${err.message}`);
    reply({ type: 'error', error: err.message });
    return;
  }
  const client = state.client;
  if (state.conn !== 'connected' || !client) {
    reply({ type: 'error', error: 'PLC offline, nothing written' });
    return;
  }
  writeChain = writeChain
    .then(async () => {
      for (const w of writes) await client.writeValue(w.path, w.value);
      log(`write ok: ${writes.map((w) => w.path).join(', ')}`);
      reply({ type: 'ack', ok: true });
    })
    .catch((err) => {
      log(`write failed: ${err.message}`);
      reply({ type: 'error', error: `ADS write failed: ${err.message}` });
    });
}

// ---------------------------------------------------------------- ADS session with self-recovery
let lastFailText = '';

function applyStatus(arr) {
  const next = arr.map(normStatus);
  const prev = state.status;
  const changed = next.some((s, i) => JSON.stringify(s) !== JSON.stringify(prev[i]));
  if (!changed && prev.length === next.length) return;
  state.status = next;
  if (state.conn === 'connected') broadcast({ type: 'status', status: next });
}

function applyCfg(arr) {
  const next = arr.map(normCfg);
  const prev = state.cfg;
  const changed = next.some((s, i) => JSON.stringify(s) !== JSON.stringify(prev[i]));
  if (!changed && prev.length === next.length) return;
  state.cfg = next;
  if (state.conn === 'connected') broadcast({ type: 'config', cfg: next });
}

async function runSession() {
  const client = new Client({
    targetAmsNetId: CONFIG.amsNetId,
    targetAdsPort: CONFIG.adsPort,
    autoReconnect: false, // this loop does the reconnecting, with a fresh client (fresh symbol caches)
    objectifyEnumerations: false, // enums as plain numbers; normStatus copes with {name,value} anyway
    hideConsoleWarnings: true,
    timeoutDelay: 2000,
    connectionCheckInterval: 1000,
    connectionDownDelay: 3000,
  });
  let ready = false;
  let resolveLost;
  const lost = new Promise((r) => (resolveLost = r));
  client.on('connectionLost', () => resolveLost('connection lost'));
  client.on('disconnect', (byLoss) => byLoss && resolveLost('disconnected'));
  client.on('plcSymbolVersionChange', (v, prev) => {
    if (ready && prev !== undefined && v !== prev) resolveLost(`PLC symbol version changed (${prev} -> ${v})`);
  });
  client.on('plcRuntimeStateChange', (s) => {
    if (ready && s.adsState !== ADS.ADS_STATE.Run) resolveLost(`PLC runtime ${s.adsStateStr}`);
  });
  client.on('client-error', (e) => log(`ads client error: ${e.message}`));

  let watchdog;
  try {
    await client.connect();
    const count = Number((await client.readValue(SYM.count)).value);
    if (!Number.isInteger(count) || count < 1) throw new Error(`${SYM.count} = ${count}`);
    state.tankCount = count;
    const st = await client.readValue(SYM.status);
    const cf = await client.readValue(SYM.cfg);
    if (!Array.isArray(st.value) || st.value.length !== count || !Array.isArray(cf.value) || cf.value.length !== count)
      throw new Error('astStatus/astCfg size does not match nTankCount');
    state.status = st.value.map(normStatus);
    state.cfg = cf.value.map(normCfg);

    await client.subscribeValue(SYM.status, (d) => applyStatus(d.value), NOTIFY_CYCLE_MS, true);
    await client.subscribeValue(SYM.cfg, (d) => applyCfg(d.value), NOTIFY_CYCLE_MS, true);

    state.client = client;
    ready = true;
    lastFailText = '';
    log(`ADS connected to ${CONFIG.amsNetId}:${CONFIG.adsPort}, ${count} tanks, subscriptions on-change @${NOTIFY_CYCLE_MS} ms`);
    setConn('connected', '');

    // Watchdog: a cheap read every WATCHDOG_MS. A failure means the PLC went away without us seeing an event.
    watchdog = setInterval(() => {
      client.readValue(SYM.count).catch((err) => resolveLost(`watchdog read failed: ${err.message}`));
    }, WATCHDOG_MS);

    const why = await lost;
    log(`ADS session ended: ${why}`);
  } finally {
    ready = false;
    clearInterval(watchdog);
    if (state.client === client) state.client = null;
    setConn('plcOffline', 'PLC not reachable');
    client.disconnect().catch(() => {});
  }
}

let stopping = false;
async function adsLoop() {
  while (!stopping) {
    try {
      await runSession();
    } catch (err) {
      const text = String(err && err.message ? err.message : err).split('\n')[0];
      if (text !== lastFailText) {
        log(`PLC not available: ${text} (retrying every ${RETRY_MS} ms)`);
        lastFailText = text;
      }
    }
    if (!stopping) await sleep(RETRY_MS);
  }
}

// ---------------------------------------------------------------- start / stop
// The WebSocketServer re-emits the http server's errors, so it needs a handler too.
const fatal = (err) => {
  const hint = err.code === 'EADDRINUSE' ? ` (port ${CONFIG.httpPort} is in use, set HTTP_PORT or config.json httpPort)` : '';
  console.error(`HTTP server error: ${err.message}${hint}`);
  process.exit(1);
};
server.on('error', fatal);
wss.on('error', fatal);
server.listen(CONFIG.httpPort, CONFIG.bindAddress, () => {
  log(`bridge listening on http://${CONFIG.bindAddress}:${CONFIG.httpPort}/ (ADS target ${CONFIG.amsNetId}:${CONFIG.adsPort})`);
  adsLoop();
});

function shutdown() {
  if (stopping) return;
  stopping = true;
  log('shutting down');
  for (const ws of wss.clients) ws.close(1001, 'bridge stopping');
  if (state.client) state.client.disconnect().catch(() => {});
  server.close();
  setTimeout(() => process.exit(0), 300).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('unhandledRejection', (err) => log(`unhandled rejection: ${err && err.message ? err.message : err}`));
