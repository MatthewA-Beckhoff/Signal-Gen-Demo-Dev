'use strict';
/*
 * Elevator UI bridge (PLAN Phase 7, SPEC section 10).
 *
 *   node server.js            real PLC: ads-client -> 127.0.0.1.1.1:851
 *   node server.js --mock     (or MOCK=1) in-process simulation from mock.js, no PLC needed
 *
 * Only Node's built-in http module and ads-client 2.2.0. Listens on 127.0.0.1 only (PORT env overrides 8080).
 *
 * JSON conventions (the page in index.html relies on these):
 *   - Enums are passed through exactly as ads-client delivers them ("objectifyEnumerations": true), as
 *     { "name": "Moving", "value": 1 }. The page reads `.name`.
 *   - PLC arrays are 0-based JS arrays: element [0] is PLC index 1 (ads-client behaviour). Names given to
 *     POST /api/input use the PLC's own 1-based indexes, e.g. GVL_Sim.aCar[1].aFloor[13].bTap.
 *   - 64-bit integers (BigInt in ads-client) are converted to Number when safe, else to a decimal string.
 *     The contract has none today; this only protects JSON.stringify.
 *
 * Endpoints
 *   GET  /                 index.html (the only file ever read from disk)
 *   GET  /api/config       { connected:true, epoch, config:<GVL_Status.stConfig> }
 *   GET  /api/status       { connected:true, epoch, time, status:<GVL_Status.stStatus>,
 *                            inputs:{aCar:[{bObstruction,bOutOfService}]} (read back from GVL_Sim.aCar),
 *                            bridge:{activeHolds,watchdogReleases} }
 *                          or HTTP 503 { connected:false, error }
 *   POST /api/input        { name, value } -> 200 { ok:true } | 400 bad value | 403 not whitelisted | 503 PLC down
 *
 * `epoch` increases on every (re)connect and symbol-version change. The page compares it with the epoch it
 * built its view from and reloads /api/config when it differs.
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');

const MOCK = process.argv.includes('--mock') || process.env.MOCK === '1';
const HOST = '127.0.0.1';
const PORT = Number(process.env.PORT) || 8080;

const AMS_NET_ID = '127.0.0.1.1.1';
const ADS_PORT = 851;
const SYM_CONFIG = 'GVL_Status.stConfig';
const SYM_STATUS = 'GVL_Status.stStatus';
const SYM_CAR_INPUTS = 'GVL_Sim.aCar';

const STATUS_CACHE_MS = 80;        // concurrent/rapid status requests share one ADS read
const HOLD_TIMEOUT_MS = 1000;      // bHold must be refreshed within this time (SPEC section 10, "Stuck holds")
const HOLD_TICK_MS = 100;
const MAX_BODY_BYTES = 4096;
const RECONNECT_RETRY_MS = 2000;
const STALE_FAILURES_BEFORE_RECONNECT = 15;

const log = (...a) => console.log(new Date().toISOString(), ...a);

// ---------------------------------------------------------------------------------------------------------
// Backends. Both expose: start(), stop(), on(event), isConnected(), readConfig(), readStatus(), write(name, v)
// Events: 'changed' (connection (re)established or PLC symbol version changed: caches are stale)
//         'lost'    (connection lost)
// ---------------------------------------------------------------------------------------------------------

class AdsBackend extends EventEmitter {
  constructor() {
    super();
    this.client = null;
    this.stopped = false;
    this.connected = false;
    this.reconnectingManually = false;
  }

  isConnected() { return this.connected; }

  start() { this._connectLoop(); }

  async stop() {
    this.stopped = true;
    const c = this.client;
    this.client = null;
    this.connected = false;
    if (c) await c.disconnect().catch(() => {});
  }

  /*
   * Initial connect. ads-client 2.2.0's autoReconnect only applies after a first successful connect, so a
   * PLC that is not running yet is handled here: retry with a fresh client every RECONNECT_RETRY_MS.
   * After that the library does the work (README "Connecting": "If there are connection issues or the PLC
   * software is updated, the client will handle everything automatically."): autoReconnect re-establishes the
   * connection, and with monitorPlcSymbolVersion (default true) it clears and reloads its cached symbols and
   * data types when the PLC symbol version changes (activation / download). We only listen to the events to
   * drop our own cached config.
   */
  async _connectLoop() {
    const { Client } = require('ads-client');
    let announcedFailure = false;
    while (!this.stopped) {
      const client = new Client({
        targetAmsNetId: AMS_NET_ID,
        targetAdsPort: ADS_PORT,
        autoReconnect: true,
        reconnectInterval: RECONNECT_RETRY_MS,
        connectionCheckInterval: 1000,
        connectionDownDelay: 4000,
        monitorPlcSymbolVersion: true,
        objectifyEnumerations: true,
        timeoutDelay: 2000,
        hideConsoleWarnings: true
      });
      this._wire(client);
      this.client = client;               // set before connect(): the 'connect' event handlers read through it
      try {
        await client.connect();
        this.connected = true;
        announcedFailure = false;
        log('ads: connected to', AMS_NET_ID + ':' + ADS_PORT);
        this.emit('changed');
        return;
      } catch (err) {
        if (!announcedFailure) log('ads: connect failed, retrying every', RECONNECT_RETRY_MS, 'ms:', err && err.message);
        announcedFailure = true;
        this.connected = false;
        this.client = null;
        await client.disconnect().catch(() => {});
        await new Promise((r) => setTimeout(r, RECONNECT_RETRY_MS));
      }
    }
  }

  _wire(client) {
    client.on('connect', () => {
      // Emitted on the first connect and on every automatic reconnect.
      this.connected = true;
      log('ads: connection established');
      this.emit('changed');
    });
    client.on('reconnect', (allRestored, failed) => {
      log('ads: reconnected (subscriptions restored:', allRestored + (failed && failed.length ? ', failed: ' + failed.join(',') : '') + ')');
      this.emit('changed');
    });
    client.on('connectionLost', (socketFailure) => {
      this.connected = false;
      log('ads: connection lost (socket failure:', socketFailure + '), library is reconnecting');
      this.emit('lost');
    });
    client.on('disconnect', (lost) => {
      if (!lost && !this.stopped) log('ads: disconnected');
    });
    client.on('plcSymbolVersionChange', (v, prev) => {
      // The library has already dropped and reloaded its symbol and data type caches at this point.
      log('ads: PLC symbol version changed', prev, '->', v, '(new download/activation), refreshing config');
      this.emit('changed');
    });
    client.on('plcRuntimeStateChange', (s, prev) => {
      log('ads: PLC runtime state', prev && prev.adsStateStr, '->', s && s.adsStateStr);
    });
    client.on('tcSystemStateChange', (s, prev) => {
      log('ads: TwinCAT system state', prev && prev.adsStateStr, '->', s && s.adsStateStr);
    });
    client.on('warning', (m) => log('ads: warning:', m));
    client.on('client-error', (e) => log('ads: client error:', e && e.message));
  }

  _need() {
    if (!this.client || !this.connected) throw new Error('PLC not connected');
    return this.client;
  }

  async readConfig() { return (await this._need().readValue(SYM_CONFIG)).value; }

  async readStatus() { return (await this._need().readValue(SYM_STATUS)).value; }

  /** Latched car switches as the PLC sees them (its input image), so the page's toggles show the key, not the car state. */
  async readInputs() {
    const cars = (await this._need().readValue(SYM_CAR_INPUTS)).value;
    return { aCar: cars.map((c) => ({ bObstruction: !!c.bObstruction, bOutOfService: !!c.bOutOfService })) };
  }

  async write(name, value) { await this._need().writeValue(name, value); }

  /*
   * Safety net for a connection the library believes is up but where reads keep failing (for example stale
   * symbol handles after a download that did not bump the symbol version). Forces one reconnect, which
   * resets all cached symbol data.
   */
  async forceReconnect() {
    if (this.reconnectingManually || !this.client || !this.client.connection || !this.client.connection.connected) return;
    this.reconnectingManually = true;
    try {
      log('ads: repeated read failures on a live connection, forcing reconnect');
      await this.client.reconnect(true);
    } catch (err) {
      log('ads: forced reconnect failed:', err && err.message);
    } finally {
      this.reconnectingManually = false;
    }
  }
}

function createBackend() {
  if (MOCK) return require('./mock.js').createMock({ log });
  return new AdsBackend();
}

const backend = createBackend();

// ---------------------------------------------------------------------------------------------------------
// Config cache (read once per connection) and connection epoch
// ---------------------------------------------------------------------------------------------------------

let epoch = 0;                // bumped whenever the backend reports (re)connect or symbol-version change
let cfgValue = null;
let cfgPromise = null;
let cfgGen = 0;

function normalizeConfig(c) {
  if (!c || typeof c !== 'object') throw new Error('stConfig is not a structure');
  for (const k of ['nFloors', 'nCars', 'nScenarios']) {
    if (!Number.isInteger(c[k]) || c[k] < 0) throw new Error('stConfig.' + k + ' invalid: ' + c[k]);
  }
  if (c.nFloors < 2 || c.nCars < 1) throw new Error('stConfig has no building (nFloors=' + c.nFloors + ', nCars=' + c.nCars + ')');
  return c;
}

function invalidateConfig(reason) {
  epoch++;
  cfgGen++;
  cfgValue = null;
  statusCache.data = null;
  if (reason) log('bridge: config invalidated (' + reason + '), epoch', epoch);
}

function getConfig() {
  if (cfgValue) return Promise.resolve(cfgValue);
  if (!cfgPromise) {
    const gen = cfgGen;
    cfgPromise = backend.readConfig().then((raw) => {
      const c = normalizeConfig(raw);
      if (gen !== cfgGen) { cfgPromise = null; return getConfig(); }   // invalidated while reading: read again
      cfgValue = c;
      log('bridge: config read (' + c.nFloors + ' floors, ' + c.nCars + ' cars, ' + c.nScenarios + ' scenarios), epoch', epoch);
      return c;
    }).finally(() => { if (gen === cfgGen) cfgPromise = null; });
  }
  return cfgPromise;
}

// ---------------------------------------------------------------------------------------------------------
// Status cache (one ADS read serves requests arriving within STATUS_CACHE_MS)
// ---------------------------------------------------------------------------------------------------------

const statusCache = { t: 0, data: null, promise: null };
let readFailures = 0;

function getStatus() {
  const now = Date.now();
  if (statusCache.data && now - statusCache.t < STATUS_CACHE_MS) return Promise.resolve(statusCache.data);
  if (!statusCache.promise) {
    statusCache.promise = Promise.all([backend.readStatus(), backend.readInputs()]).then(([status, inputs]) => {
      const s = { status, inputs };
      readFailures = 0;
      statusCache.data = s;
      statusCache.t = Date.now();
      return s;
    }).catch((err) => {
      statusCache.data = null;
      if (++readFailures === STALE_FAILURES_BEFORE_RECONNECT && typeof backend.forceReconnect === 'function') {
        backend.forceReconnect();
      }
      throw err;
    }).finally(() => { statusCache.promise = null; });
  }
  return statusCache.promise;
}

// ---------------------------------------------------------------------------------------------------------
// Write queue: all PLC writes (page, watchdog) go through one chain so their order is preserved
// ---------------------------------------------------------------------------------------------------------

let writeChain = Promise.resolve();

function writePlc(name, value) {
  const p = writeChain.then(() => backend.write(name, value));
  writeChain = p.catch(() => {});
  statusCache.data = null;
  return p;
}

// ---------------------------------------------------------------------------------------------------------
// Whitelist (contract "Writable inputs"). Case-sensitive, anchored, canonical spelling only. Index values
// are 1..999 without leading zeros so every accepted name is already in canonical form.
// ---------------------------------------------------------------------------------------------------------

const N = '([1-9][0-9]{0,2})';
const RE_TIME_SCALE = /^GVL_Sim\.fTimeScale$/;
const RE_HALL_UP = new RegExp('^GVL_Sim\\.aHallUp\\[' + N + '\\]\\.(bTap|bHold)$');
const RE_HALL_DOWN = new RegExp('^GVL_Sim\\.aHallDown\\[' + N + '\\]\\.(bTap|bHold)$');
const RE_CAR_FLOOR = new RegExp('^GVL_Sim\\.aCar\\[' + N + '\\]\\.aFloor\\[' + N + '\\]\\.(bTap|bHold)$');
const RE_CAR_DOOR = new RegExp('^GVL_Sim\\.aCar\\[' + N + '\\]\\.(stDoorOpen|stDoorClose)\\.(bTap|bHold)$');
const RE_CAR_SWITCH = new RegExp('^GVL_Sim\\.aCar\\[' + N + '\\]\\.(bObstruction|bOutOfService)$');
const RE_TEST_SCENARIO = /^GVL_Test\.nScenario$/;
const RE_TEST_SEED = /^GVL_Test\.nSeed$/;
const RE_TEST_COMMAND = /^GVL_Test\.(bStart|bStartAll|bAbort|bResetViolations|bResetStats)$/;

/** Returns null (not whitelisted), or { type:'BOOL'|'INT'|'LREAL', min, max, hold } */
function classify(name, cfg) {
  let m;
  if (RE_TIME_SCALE.test(name)) {
    return { type: 'LREAL', min: cfg.fTimeScaleMin, max: cfg.fTimeScaleMax };
  }
  if ((m = RE_HALL_UP.exec(name))) {
    const f = +m[1];
    return f >= 1 && f <= cfg.nFloors - 1 ? { type: 'BOOL', hold: m[2] === 'bHold' } : null;
  }
  if ((m = RE_HALL_DOWN.exec(name))) {
    const f = +m[1];
    return f >= 2 && f <= cfg.nFloors ? { type: 'BOOL', hold: m[2] === 'bHold' } : null;
  }
  if ((m = RE_CAR_FLOOR.exec(name))) {
    const c = +m[1], f = +m[2];
    return c >= 1 && c <= cfg.nCars && f >= 1 && f <= cfg.nFloors ? { type: 'BOOL', hold: m[3] === 'bHold' } : null;
  }
  if ((m = RE_CAR_DOOR.exec(name))) {
    const c = +m[1];
    return c >= 1 && c <= cfg.nCars ? { type: 'BOOL', hold: m[3] === 'bHold' } : null;
  }
  if ((m = RE_CAR_SWITCH.exec(name))) {
    const c = +m[1];
    return c >= 1 && c <= cfg.nCars ? { type: 'BOOL' } : null;
  }
  if (RE_TEST_SCENARIO.test(name)) return { type: 'INT', min: 0, max: cfg.nScenarios };
  if (RE_TEST_SEED.test(name)) return { type: 'INT', min: 0, max: 32767 };
  if (RE_TEST_COMMAND.test(name)) return { type: 'BOOL' };
  return null;
}

/** Syntax-only pre-check so a non-whitelisted name is answered 403 even while the PLC is unreachable. */
function looksWhitelisted(name) {
  return RE_TIME_SCALE.test(name) || RE_HALL_UP.test(name) || RE_HALL_DOWN.test(name) || RE_CAR_FLOOR.test(name) ||
    RE_CAR_DOOR.test(name) || RE_CAR_SWITCH.test(name) || RE_TEST_SCENARIO.test(name) || RE_TEST_SEED.test(name) ||
    RE_TEST_COMMAND.test(name);
}

/** Returns an error text, or null when the value fits the rule. */
function checkValue(rule, value) {
  switch (rule.type) {
    case 'BOOL':
      return typeof value === 'boolean' ? null : 'value must be a JSON boolean';
    case 'INT':
      if (typeof value !== 'number' || !Number.isInteger(value)) return 'value must be an integer';
      if (value < rule.min || value > rule.max) return 'value must be in ' + rule.min + '..' + rule.max;
      return null;
    case 'LREAL':
      if (typeof value !== 'number' || !Number.isFinite(value)) return 'value must be a finite number';
      if (value < rule.min || value > rule.max) return 'value must be in ' + rule.min + '..' + rule.max;
      return null;
    default:
      return 'unknown type';
  }
}

// ---------------------------------------------------------------------------------------------------------
// Hold watchdog: a bHold written TRUE must be written TRUE again within HOLD_TIMEOUT_MS, else the bridge
// writes FALSE. Writing FALSE cancels the watch (once the PLC write succeeded).
// ---------------------------------------------------------------------------------------------------------

const holds = new Map();      // symbol name -> epoch ms of last TRUE write request
const releasing = new Set();
let watchdogReleases = 0;

async function releaseHold(name, byWatchdog) {
  if (releasing.has(name)) return;
  const stamp = holds.get(name);
  releasing.add(name);
  try {
    await writePlc(name, false);
    if (holds.get(name) === stamp) holds.delete(name);
    if (byWatchdog) {
      watchdogReleases++;
      log('watchdog: released stale hold', name);
    }
  } catch (err) {
    // keep the watch: it is retried on the next tick while the PLC is reachable
    if (byWatchdog) log('watchdog: release of', name, 'failed:', err && err.message);
  } finally {
    releasing.delete(name);
  }
}

setInterval(() => {
  if (!holds.size || !backend.isConnected()) return;
  const now = Date.now();
  for (const [name, t] of holds) {
    if (now - t > HOLD_TIMEOUT_MS) releaseHold(name, true);
  }
}, HOLD_TICK_MS).unref();

/** After a reconnect: write FALSE where possible and forget every watch. */
async function clearHolds() {
  const names = [...holds.keys()];
  holds.clear();
  for (const n of names) {
    try { await writePlc(n, false); } catch (e) { /* best effort; a fresh PLC start has all inputs FALSE anyway */ }
  }
  if (names.length) log('bridge: cleared', names.length, 'hold watch(es) after reconnect');
}

backend.on('changed', () => {
  invalidateConfig('reconnect or symbol change');
  clearHolds();
  getConfig().catch((e) => log('bridge: config read failed:', e && e.message));
});
backend.on('lost', () => {
  invalidateConfig('connection lost');
});

// ---------------------------------------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------------------------------------

const INDEX_FILE = path.join(__dirname, 'index.html');
const ALLOWED_HOSTS = new Set([HOST + ':' + PORT, 'localhost:' + PORT]);
const ALLOWED_ORIGINS = new Set(['http://' + HOST + ':' + PORT, 'http://localhost:' + PORT]);

function jsonReplacer(_k, v) {
  if (typeof v === 'bigint') return Number.isSafeInteger(Number(v)) ? Number(v) : v.toString();
  return v;
}

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj, jsonReplacer);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY_BYTES) { reject(Object.assign(new Error('body too large'), { code: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function handleInput(req, res) {
  const ct = String(req.headers['content-type'] || '').toLowerCase();
  if (!ct.startsWith('application/json')) return sendJson(res, 415, { ok: false, error: 'Content-Type must be application/json' });
  let body;
  try {
    body = JSON.parse(await readBody(req));
  } catch (err) {
    if (err && err.code === 413) return sendJson(res, 413, { ok: false, error: 'body too large' });
    return sendJson(res, 400, { ok: false, error: 'body is not valid JSON' });
  }
  if (!body || typeof body !== 'object' || Array.isArray(body) || typeof body.name !== 'string' || !('value' in body)) {
    return sendJson(res, 400, { ok: false, error: 'body must be { "name": string, "value": ... }' });
  }
  const { name, value } = body;

  if (!looksWhitelisted(name)) return sendJson(res, 403, { ok: false, error: 'input not allowed' });

  let cfg;
  try { cfg = await getConfig(); } catch (err) {
    return sendJson(res, 503, { ok: false, connected: false, error: 'PLC unreachable: ' + (err && err.message) });
  }
  const rule = classify(name, cfg);
  if (!rule) return sendJson(res, 403, { ok: false, error: 'input not allowed (index out of range)' });
  const bad = checkValue(rule, value);
  if (bad) return sendJson(res, 400, { ok: false, error: bad });

  const stamp = Date.now();
  try {
    await writePlc(name, value);
  } catch (err) {
    log('input write failed:', name, err && err.message);
    return sendJson(res, 503, { ok: false, connected: false, error: 'PLC write failed: ' + (err && err.message) });
  }
  if (rule.hold) {
    if (value === true) holds.set(name, stamp);
    else holds.delete(name);          // FALSE written successfully: watch cancelled
  }
  sendJson(res, 200, { ok: true });
}

async function handle(req, res) {
  const host = String(req.headers.host || '').toLowerCase();
  if (!ALLOWED_HOSTS.has(host)) return sendJson(res, 403, { error: 'bad Host header' });

  let url;
  try { url = new URL(req.url, 'http://' + host); } catch (e) { return sendJson(res, 400, { error: 'bad URL' }); }
  const p = url.pathname;

  if (p === '/') {
    if (req.method !== 'GET') return sendJson(res, 405, { error: 'method not allowed' });
    fs.readFile(INDEX_FILE, (err, buf) => {
      if (err) return sendJson(res, 500, { error: 'index.html missing' });
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': buf.length, 'Cache-Control': 'no-store' });
      res.end(buf);
    });
    return;
  }

  if (p === '/api/config') {
    if (req.method !== 'GET') return sendJson(res, 405, { error: 'method not allowed' });
    try {
      const config = await getConfig();
      return sendJson(res, 200, { connected: true, epoch, config });
    } catch (err) {
      return sendJson(res, 503, { connected: false, error: String((err && err.message) || err) });
    }
  }

  if (p === '/api/status') {
    if (req.method !== 'GET') return sendJson(res, 405, { error: 'method not allowed' });
    try {
      const { status, inputs } = await getStatus();
      return sendJson(res, 200, {
        connected: true,
        epoch,
        time: Date.now(),
        status,
        inputs,
        bridge: { activeHolds: [...holds.keys()], watchdogReleases }
      });
    } catch (err) {
      return sendJson(res, 503, { connected: false, epoch, error: String((err && err.message) || err) });
    }
  }

  if (p === '/api/input') {
    if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' });
    const origin = req.headers.origin;
    if (origin !== undefined && !ALLOWED_ORIGINS.has(String(origin).toLowerCase())) {
      return sendJson(res, 403, { ok: false, error: 'bad Origin' });
    }
    return handleInput(req, res);
  }

  if (MOCK && p === '/api/_mock/restart' && req.method === 'POST') {
    backend.simulateRestart();
    return sendJson(res, 200, { ok: true });
  }

  return sendJson(res, 404, { error: 'not found' });
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((err) => {
    log('http: handler error:', err && err.stack || err);
    if (!res.headersSent) sendJson(res, 500, { error: 'internal error' });
    else res.end();
  });
});
server.keepAliveTimeout = 5000;

server.on('error', (err) => {
  log('http: server error:', err && err.message);
  if (err && err.code === 'EADDRINUSE') process.exit(2);
});

server.listen(PORT, HOST, () => {
  log('elevator-ui listening on http://' + HOST + ':' + PORT + (MOCK ? ' (MOCK MODE, no PLC)' : ' (PLC ' + AMS_NET_ID + ':' + ADS_PORT + ')'));
  backend.start();
});

// Never die on a PLC or library error.
process.on('uncaughtException', (err) => log('uncaughtException:', err && err.stack || err));
process.on('unhandledRejection', (err) => log('unhandledRejection:', err && err.stack || err));

let shuttingDown = false;
async function shutdown(sig) {
  if (shuttingDown) return;
  shuttingDown = true;
  log('shutting down (' + sig + ')');
  try { await Promise.race([clearHolds(), new Promise((r) => setTimeout(r, 1000))]); } catch (e) { /* ignore */ }
  try { await Promise.race([backend.stop(), new Promise((r) => setTimeout(r, 1000))]); } catch (e) { /* ignore */ }
  server.close();
  setTimeout(() => process.exit(0), 100).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
