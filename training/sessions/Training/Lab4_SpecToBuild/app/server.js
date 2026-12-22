'use strict';
// Phase 8: Node ADS service (SPEC §12, WEB-1..5).
// Serves app/public over HTTP and bridges the PLC to the page over WebSocket, on 127.0.0.1 only.
//
// WebSocket protocol
//   server -> client
//     {type:'connection', connected, reason?}   on connect and on every change; connected = ADS up AND PLC in RUN
//     {type:'state', state}                     GVL_Api.stState (on-change notification, ~100 ms)
//     {type:'params', params}                   GVL_Param.stParam
//     {type:'ack', id, accepted, reason, seq, result}   reply to a command (result = E_CommandResult)
//     {type:'ack', id, accepted:true, reason:''}         reply to a parameter write
//     {type:'error', id?, message}
//   client -> server
//     {type:'command', id, cmd:{eCmd, nCar?, nFloor?, eDir?, fValue?, sText?}}   eCmd/eDir: number or name
//     {type:'params', id, params:{<some ST_Param fields>}}

const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer, WebSocket } = require('ws');
const { ADS } = require('ads-client');
const { Plc, SYM, CMD, DIR, sleep } = require('./lib/plc');

const HOST = '127.0.0.1';
const DEFAULT_PORT = 8080;
const PORT = parsePort(process.env.PORT, DEFAULT_PORT);
const DEFAULT_ADS_PORT = 851;
const ADS_NET_ID = process.env.ADS_NET_ID || 'localhost';         // local target (WEB-1)
const ADS_PORT = parsePort(process.env.ADS_PORT, DEFAULT_ADS_PORT);
const PUBLIC_DIR = path.join(__dirname, 'public');
const INDEX_FILE = 'index.html';

const SUBSCRIBE_CYCLE_MS = 100;          // ADS on-change notification cycle
const CONNECT_BACKOFF_MS = [1000, 2000, 5000];
const RECONNECT_INTERVAL_MS = 1000;      // ads-client autoReconnect interval after a lost connection
const STALE_STATE_MS = 3000;             // no state notification for this long while online -> resubscribe
const WATCHDOG_INTERVAL_MS = 1000;
const ONLINE_RETRY_MS = 1000;            // retry reading the full state after a failed refresh
const PING_INTERVAL_MS = 15000;          // WebSocket keep-alive; a dead peer is dropped (releases held doors)
const WS_MAX_PAYLOAD = 64 * 1024;        // largest accepted client message
const WS_MAX_BUFFERED = 1024 * 1024;     // skip state pushes to a client that can't keep up
const SHUTDOWN_TIMEOUT_MS = 3000;
const PLC_RUN = ADS.ADS_STATE.Run;

const MIME = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
});

// Integer ranges by ADS data type (TIME is ADST_UINT32, in ms).
const INT_RANGES = Object.freeze({
  ADST_INT8: [-(2 ** 7), 2 ** 7 - 1],
  ADST_UINT8: [0, 2 ** 8 - 1],
  ADST_INT16: [-(2 ** 15), 2 ** 15 - 1],
  ADST_UINT16: [0, 2 ** 16 - 1],
  ADST_INT32: [-(2 ** 31), 2 ** 31 - 1],
  ADST_UINT32: [0, 2 ** 32 - 1],
  ADST_INT64: [Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
  ADST_UINT64: [0, Number.MAX_SAFE_INTEGER],
});
const REAL_TYPES = new Set(['ADST_REAL32', 'ADST_REAL64']);
const STRING_BYTES_PER_CHAR = { ADST_STRING: 1, ADST_WSTRING: 2 };
const COMMAND_FIELDS = ['eCmd', 'nCar', 'nFloor', 'eDir', 'fValue', 'sText'];

const log = (...args) => console.log(new Date().toISOString(), ...args);

function parsePort(raw, fallback) {
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error(`invalid PORT '${raw}'`);
  return n;
}

/** JSON.stringify that never meets a BigInt (LINT/ULINT would come back as BigInt from ads-client). */
function toJson(msg) {
  return JSON.stringify(msg, (_k, v) => {
    if (typeof v !== 'bigint') return v;
    return v >= BigInt(Number.MIN_SAFE_INTEGER) && v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : v.toString();
  });
}

// ---------------------------------------------------------------------------------------------
// Field schemas, read from the PLC data types so validation follows the PLC (ST_Param, ST_Command)

/** Builds { field: rule } from the struct behind a symbol. */
async function readSchema(client, symbolPath) {
  const symbol = await client.getSymbol(symbolPath);
  const dataType = await client.getDataType(symbol.type);
  const schema = {};
  for (const item of dataType.subItems) {
    const t = item.adsDataTypeStr;
    let rule;
    if (item.enumInfos?.length) rule = { kind: 'enum', values: new Set(item.enumInfos.map((e) => Number(e.value))) };
    else if (INT_RANGES[t]) rule = { kind: 'int', min: INT_RANGES[t][0], max: INT_RANGES[t][1] };
    else if (REAL_TYPES.has(t)) rule = { kind: 'real' };
    else if (t === 'ADST_BIT') rule = { kind: 'bool' };
    else if (STRING_BYTES_PER_CHAR[t]) rule = { kind: 'string', maxLen: item.size / STRING_BYTES_PER_CHAR[t] - 1 };
    else rule = { kind: 'unsupported' };
    schema[item.name] = { ...rule, type: item.type };
  }
  return schema;
}

/** Returns an error text, or null if value fits the rule. */
function checkValue(name, value, rule) {
  switch (rule.kind) {
    case 'int':
      if (!Number.isInteger(value)) return `${name} must be an integer (${rule.type})`;
      if (value < rule.min || value > rule.max) return `${name} out of range ${rule.min}..${rule.max} (${rule.type})`;
      return null;
    case 'enum':
      if (!Number.isInteger(value) || !rule.values.has(value)) return `${name}: unknown value ${value}`;
      return null;
    case 'real':
      return typeof value === 'number' && Number.isFinite(value) ? null : `${name} must be a finite number (${rule.type})`;
    case 'bool':
      return typeof value === 'boolean' ? null : `${name} must be a boolean`;
    case 'string':
      if (typeof value !== 'string') return `${name} must be a string (${rule.type})`;
      return value.length <= rule.maxLen ? null : `${name} longer than ${rule.maxLen} characters`;
    default:
      return `${name} can't be written (${rule.type})`;
  }
}

/** Validates a partial ST_Param object. Throws with a readable message. */
function validateParams(params, schema) {
  if (!params || typeof params !== 'object' || Array.isArray(params)) throw new Error('params must be an object');
  const names = Object.keys(params);
  if (names.length === 0) throw new Error('params is empty');
  for (const name of names) {
    if (!Object.hasOwn(schema, name)) throw new Error(`unknown parameter '${name}'`);
    const err = checkValue(name, params[name], schema[name]);
    if (err) throw new Error(err);
  }
  return params;
}

function enumValue(table, raw, field) {
  if (typeof raw === 'string') {
    if (!Object.hasOwn(table, raw)) throw new Error(`${field}: unknown name '${raw}'`);
    return table[raw];
  }
  if (Number.isInteger(raw) && Object.values(table).includes(raw)) return raw;
  throw new Error(`${field}: unknown value ${JSON.stringify(raw)}`);
}

/** Validates a command from a client; enum names are mapped to numbers. Throws with a readable message. */
function parseCommand(raw, schema) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('cmd must be an object');
  for (const k of Object.keys(raw)) {
    if (!COMMAND_FIELDS.includes(k)) throw new Error(`cmd: unknown field '${k}'`);
  }
  if (raw.eCmd === undefined) throw new Error('cmd.eCmd is required');
  const cmd = { eCmd: enumValue(CMD, raw.eCmd, 'eCmd') };
  if (raw.eDir !== undefined) cmd.eDir = enumValue(DIR, raw.eDir, 'eDir');
  for (const k of ['nCar', 'nFloor', 'fValue', 'sText']) {
    if (raw[k] === undefined) continue;
    const err = schema?.[k] ? checkValue(k, raw[k], schema[k]) : null;
    if (err) throw new Error(err);
    cmd[k] = raw[k];
  }
  return cmd;
}

// ---------------------------------------------------------------------------------------------
// ADS bridge: connection, PLC run state, subscriptions, cached state/params, commands

class Bridge {
  constructor(plc, hooks) {
    this.plc = plc;
    this.hooks = hooks;               // { onConnection(status), onState(state), onParams(params) }
    this.adsConnected = false;
    this.adsDetail = 'connecting';
    this.plcState = null;             // AdsState of the PLC runtime (port 851)
    this.online = false;              // ADS up and PLC in RUN, full state read
    this.status = { connected: false, reason: 'starting' };
    this.lastState = null;
    this.lastParams = null;
    this.paramSchema = null;
    this.cmdSchema = null;
    this.lastStateAt = 0;
    this.updating = Promise.resolve();
    this.retryTimer = null;
    this.needSubscribe = true;
    this.pendingReleases = new Set(); // cars whose DoorOpenRelease could not be sent yet
    this.isHeldElsewhere = () => false;

    plc.on('disconnect', () => {
      if (!this.adsConnected) return;
      this.adsConnected = false;
      this.adsDetail = 'ADS connection lost, reconnecting';
      this.update();
    });
    plc.on('reconnect', (allRestored, failed) => {
      if (!allRestored) log(`ADS reconnected, subscriptions not restored: ${(failed ?? []).join(', ')}`);
      this.adsConnected = true;
      if (!allRestored) this.needSubscribe = true;
      this.readRunState().finally(() => this.update());
    });
    plc.client.on('plcRuntimeStateChange', (state) => {
      log(`PLC runtime state: ${state.adsStateStr ?? state.adsState}`);
      this.plcState = state;
      this.update();
    });
    plc.client.on('plcSymbolVersionChange', (version, previous) => {
      if (previous === undefined || previous === version) return;
      log(`PLC symbol version changed ${previous} -> ${version}, field schemas reloaded on next use`);
      this.paramSchema = null;
      this.cmdSchema = null;
    });
  }

  async start() {
    for (let attempt = 0; ; attempt++) {
      try {
        await this.plc.connect();
        break;
      } catch (err) {
        const wait = CONNECT_BACKOFF_MS[Math.min(attempt, CONNECT_BACKOFF_MS.length - 1)];
        if (err.message !== this.lastConnectError) log(`ADS connect failed, retrying with backoff up to ${CONNECT_BACKOFF_MS.at(-1) / 1000} s: ${err.message}`);
        this.lastConnectError = err.message;
        this.adsDetail = `cannot connect to the PLC runtime ${this.plc.client.settings.targetAmsNetId}:${this.plc.client.settings.targetAdsPort} (attempt ${attempt + 1})`;
        this.update();
        // A failed connect can leave a socket assigned; drop it so the next connect() starts clean.
        await this.plc.client.disconnect(true).catch(() => {});
        await sleep(wait);
      }
    }
    log('ADS connected');
    this.adsConnected = true;
    await this.readRunState();
    this.update();
    setInterval(() => this.watchdog(), WATCHDOG_INTERVAL_MS).unref();
  }

  async readRunState() {
    try {
      this.plcState = await this.plc.client.readPlcRuntimeState();
    } catch (err) {
      this.plcState = null;
      log(`reading PLC runtime state failed: ${err.message}`);
    }
  }

  /** Subscribes to stState and stParam, replacing our earlier subscriptions. */
  async subscribe() {
    await this.unsubscribe();
    await this.plc.subscribe(SYM.state, (v) => this.onState(v), SUBSCRIBE_CYCLE_MS);
    await this.plc.subscribe(SYM.param, (v) => this.onParams(v), SUBSCRIBE_CYCLE_MS);
  }

  async unsubscribe() {
    const ours = new Set([SYM.state, SYM.param]);
    const all = this.plc.client.activeSubscriptions ?? {};
    for (const target of Object.values(all)) {
      for (const sub of Object.values(target)) {
        if (!sub.internal && ours.has(sub.settings?.target)) await this.plc.client.unsubscribe(sub).catch(() => {});
      }
    }
  }

  onState(state) {
    this.lastState = state;
    this.lastStateAt = Date.now();
    if (this.online) this.hooks.onState(state);
  }

  onParams(params) {
    this.lastParams = params;
    if (this.online) this.hooks.onParams(params);
  }

  /** Serialized re-evaluation of the connection status; going online reads the full state first. */
  update(opts = {}) {
    const run = () => this._update(opts).catch((err) => log(`status update failed: ${err.message}`));
    this.updating = this.updating.then(run, run);
    return this.updating;
  }

  async _update() {
    const running = this.plcState?.adsState === PLC_RUN;
    const wantOnline = this.adsConnected && running;
    let reason = '';
    if (!this.adsConnected) reason = this.adsDetail;
    else if (!running) reason = `PLC not in RUN (${this.plcState?.adsStateStr ?? 'unknown'})`;

    let wentOnline = false;
    if (wantOnline && !this.online) {
      try {
        if (this.needSubscribe) {
          await this.subscribe();
          this.needSubscribe = false;
        }
        await this.refresh();
        this.online = true;
        wentOnline = true;
      } catch (err) {
        reason = `reading PLC state failed: ${err.message}`;
        this.scheduleRetry();
      }
    } else if (!wantOnline) {
      this.online = false;
    }

    const status = this.online ? { connected: true } : { connected: false, reason };
    if (status.connected !== this.status.connected || status.reason !== this.status.reason) {
      this.status = status;
      log(`connection: ${status.connected ? 'online' : `offline (${status.reason})`}`);
      this.hooks.onConnection(status);
    }
    if (wentOnline) {
      this.hooks.onState(this.lastState);
      this.hooks.onParams(this.lastParams);
      this.flushReleases();
    }
  }

  /** Reads state, params and field schemas explicitly (after connect, reconnect or PLC start). */
  async refresh() {
    await this.loadSchemas();
    this.lastState = await this.plc.state();
    this.lastParams = await this.plc.params();
    this.lastStateAt = Date.now();
    log(`full state read: nConfigRevision ${this.lastState.nConfigRevision}, nFloorsActive ${this.lastState.nFloorsActive}, nHeartbeat ${this.lastState.nHeartbeat}`);
  }

  async loadSchemas() {
    if (!this.paramSchema) this.paramSchema = await readSchema(this.plc.client, SYM.param);
    if (!this.cmdSchema) this.cmdSchema = await readSchema(this.plc.client, SYM.cmd);
  }

  scheduleRetry() {
    if (this.retryTimer) return;
    this.retryTimer = setTimeout(() => { this.retryTimer = null; this.update(); }, ONLINE_RETRY_MS);
  }

  /** The heartbeat changes every PLC cycle, so silence while online means a broken notification. */
  async watchdog() {
    if (!this.online || Date.now() - this.lastStateAt < STALE_STATE_MS) return;
    log(`no state notification for ${STALE_STATE_MS} ms, resubscribing`);
    this.lastStateAt = Date.now();
    try {
      await this.subscribe();
      await this.refresh();
      this.hooks.onState(this.lastState);
      this.hooks.onParams(this.lastParams);
    } catch (err) {
      log(`resubscribe failed: ${err.message}`);
    }
  }

  /** Validates a client command (enum names mapped to numbers). Throws if offline or invalid. */
  async parseCommand(raw) {
    if (!this.online) throw new Error(`not connected to the PLC: ${this.status.reason}`);
    await this.loadSchemas();
    return parseCommand(raw, this.cmdSchema);
  }

  /** Sends a validated command through the serialized queue; resolves the PLC ack. */
  async command(cmd) {
    if (!this.online) throw new Error(`not connected to the PLC: ${this.status.reason}`);
    return this.plc.sendCommand(cmd);
  }

  async writeParams(params) {
    if (!this.online) throw new Error(`not connected to the PLC: ${this.status.reason}`);
    await this.loadSchemas();
    validateParams(params, this.paramSchema);
    await this.plc.setParams(params);
  }

  /** Sends DoorOpenRelease for a car (Decision 7); kept for later if the PLC is offline. */
  releaseDoor(nCar) {
    if (!this.online) {
      this.pendingReleases.add(nCar);
      return Promise.resolve();
    }
    return this.plc.sendCommand({ eCmd: CMD.DoorOpenRelease, nCar }).then(
      (ack) => log(`door open released for car ${nCar} (${ack.accepted ? 'accepted' : `rejected: ${ack.reason}`})`),
      (err) => { log(`door open release for car ${nCar} failed: ${err.message}`); this.pendingReleases.add(nCar); },
    );
  }

  flushReleases() {
    const cars = [...this.pendingReleases];
    this.pendingReleases.clear();
    for (const nCar of cars) {
      if (!this.isHeldElsewhere(nCar)) this.releaseDoor(nCar);
    }
  }
}

// ---------------------------------------------------------------------------------------------
// HTTP static files

const allowedHosts = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);

function sendText(res, code, text, headers = {}) {
  res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': Buffer.byteLength(text), ...headers });
  res.end(text);
}

function serveStatic(req, res) {
  if (!allowedHosts.has(req.headers.host ?? '')) return sendText(res, 403, 'Forbidden host\n');
  if (req.method !== 'GET' && req.method !== 'HEAD') return sendText(res, 405, 'Method not allowed\n', { Allow: 'GET, HEAD' });

  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  } catch {
    return sendText(res, 400, 'Bad request\n');
  }
  if (pathname.includes('\0') || pathname.includes(':')) return sendText(res, 400, 'Bad request\n');
  if (pathname.endsWith('/')) pathname += INDEX_FILE;

  const file = path.resolve(PUBLIC_DIR, '.' + pathname);
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return sendText(res, 403, 'Forbidden\n');

  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) return sendText(res, 404, 'Not found\n');
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
  });
}

// ---------------------------------------------------------------------------------------------
// WebSocket clients

function send(ws, msg) {
  if (ws.readyState === WebSocket.OPEN) ws.send(typeof msg === 'string' ? msg : toJson(msg));
}

function main() {
  const plc = new Plc({ netId: ADS_NET_ID, port: ADS_PORT, autoReconnect: true, reconnectInterval: RECONNECT_INTERVAL_MS });
  const server = http.createServer(serveStatic);
  const wss = new WebSocketServer({ server, maxPayload: WS_MAX_PAYLOAD, verifyClient: verifyClient });

  let sizeKey = null;
  const broadcast = (json, isState = false) => {
    for (const ws of wss.clients) {
      if (isState && ws.bufferedAmount > WS_MAX_BUFFERED) continue;
      send(ws, json);
    }
  };

  const bridge = new Bridge(plc, {
    onConnection: (status) => broadcast(toJson({ type: 'connection', ...status })),
    onState: (state) => {
      const json = toJson({ type: 'state', state });
      // PLAN risk (64 floors): log the payload size once per configuration.
      const key = `${state.nConfigRevision}/${state.nFloorsActive}`;
      if (key !== sizeKey) {
        sizeKey = key;
        log(`state message size: ${Buffer.byteLength(json)} bytes (nFloorsActive ${state.nFloorsActive}, nConfigRevision ${state.nConfigRevision})`);
      }
      broadcast(json, true);
    },
    onParams: (params) => broadcast(toJson({ type: 'params', params })),
  });
  bridge.isHeldElsewhere = (nCar) => [...wss.clients].some((c) => c.held?.has(nCar));

  function verifyClient(info) {
    if (!allowedHosts.has(info.req.headers.host ?? '')) return false;
    const origin = info.origin;
    if (!origin) return true; // non-browser clients (tests)
    try {
      return allowedHosts.has(new URL(origin).host);
    } catch {
      return false;
    }
  }

  wss.on('connection', (ws) => {
    ws.held = new Set();     // cars with DoorOpenPress sent and no DoorOpenRelease yet
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });
    ws.on('error', (err) => log(`websocket error: ${err.message}`));

    send(ws, { type: 'connection', ...bridge.status });
    if (bridge.lastState) send(ws, { type: 'state', state: bridge.lastState });
    if (bridge.lastParams) send(ws, { type: 'params', params: bridge.lastParams });

    ws.on('message', (data, isBinary) => {
      let msg;
      try {
        if (isBinary) throw new Error('binary messages are not supported');
        msg = JSON.parse(data.toString('utf8'));
        if (!msg || typeof msg !== 'object') throw new Error('message must be a JSON object');
      } catch (err) {
        return send(ws, { type: 'error', message: `bad message: ${err.message}` });
      }
      handleMessage(ws, msg).catch((err) => send(ws, { type: 'error', id: msg.id, message: err.message }));
    });

    ws.on('close', () => {
      const cars = [...ws.held];
      ws.held.clear();
      for (const nCar of cars) {
        if (!bridge.isHeldElsewhere(nCar)) bridge.releaseDoor(nCar);
      }
    });
  });

  async function handleMessage(ws, msg) {
    if (msg.type === 'command') {
      // Track held Door Open buttons (Decision 7): added when the press is sent, dropped if it fails.
      const cmd = await bridge.parseCommand(msg.cmd);
      const nCar = cmd.nCar ?? 0;
      const press = cmd.eCmd === CMD.DoorOpenPress;
      if (press) ws.held.add(nCar);
      if (cmd.eCmd === CMD.DoorOpenRelease) ws.held.delete(nCar);
      let ack;
      try {
        ack = await bridge.command(cmd);
      } catch (err) {
        if (press) ws.held.delete(nCar);
        throw err;
      }
      if (press && !ack.accepted) ws.held.delete(nCar);
      send(ws, { type: 'ack', id: msg.id, accepted: ack.accepted, reason: ack.reason, seq: ack.seq, result: ack.result });
    } else if (msg.type === 'params') {
      await bridge.writeParams(msg.params);
      send(ws, { type: 'ack', id: msg.id, accepted: true, reason: '' });
    } else {
      throw new Error(`unknown message type '${msg.type}'`);
    }
  }

  const pinger = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) { ws.terminate(); continue; }
      ws.isAlive = false;
      ws.ping();
    }
  }, PING_INTERVAL_MS);

  server.on('error', (err) => {
    log(`HTTP server error: ${err.message}`);
    process.exit(1);
  });
  server.listen(PORT, HOST, () => {
    log(`listening on http://${HOST}:${PORT} (pid ${process.pid}), PLC ${ADS_NET_ID}:${ADS_PORT}`);
    bridge.start().catch((err) => log(`ADS bridge failed: ${err.message}`));
  });

  let stopping = false;
  const shutdown = async (signal) => {
    if (stopping) return;
    stopping = true;
    log(`${signal}: shutting down`);
    clearInterval(pinger);
    for (const ws of wss.clients) ws.terminate();   // close handlers queue any door releases
    await sleep(100);
    await Promise.race([plc.queue, sleep(SHUTDOWN_TIMEOUT_MS)]);
    await Promise.race([plc.disconnect().catch(() => {}), sleep(SHUTDOWN_TIMEOUT_MS)]);
    server.close();
    process.exit(0);
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

if (require.main === module) main();

module.exports = { parseCommand, validateParams, checkValue, toJson };
