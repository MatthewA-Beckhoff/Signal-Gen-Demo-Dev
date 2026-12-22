'use strict';
// T-13 (WEB-5): the service reports a stopped PLC as not connected and recovers after a start,
// with fresh state, without being restarted.
// Starts app/server.js as a child process on a free port, watches it over WebSocket,
// then STOPS and STARTS the PLC runtime (port 851) itself. Needs --with-restart and the presenter's OK.
const path = require('path');
const net = require('net');
const { spawn } = require('child_process');
const { WebSocket } = require('ws');
const { Client, ADS } = require('ads-client');
const { sleep } = require('../../lib/plc');
const { PLC_CYCLE_MS } = require('../helpers');

const SERVER = path.join(__dirname, '..', '..', 'server.js');
const FLAG = '--with-restart';
const START_TIMEOUT_MS = 15000;       // server up, WebSocket open, first online state
const OFFLINE_TIMEOUT_MS = 10000;     // connected:false after stopPlc()
const ONLINE_TIMEOUT_MS = 20000;      // connected:true after startPlc()
const STOP_HOLD_MS = 2000;            // PLC stays stopped this long
const IDLE_TIMEOUT_MS = 60000;        // cars at rest before stopping
const LIVE_WINDOW_MS = 1000;          // heartbeat must keep advancing over this window after the restart
const LIVE_MIN_FRACTION = 0.5;        // of the cycles in LIVE_WINDOW_MS
const START_RETRIES = 5;
const POLL_MS = 50;

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function until(fn, timeoutMs) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() >= end) return null;
    await sleep(POLL_MS);
  }
}

/** Opens a WebSocket to the service, retrying until the server listens. */
async function openSocket(url, timeoutMs) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    try {
      return await new Promise((resolve, reject) => {
        const ws = new WebSocket(url);
        ws.once('open', () => resolve(ws));
        ws.once('error', reject);
      });
    } catch (err) {
      if (Date.now() >= end) throw err;
      await sleep(250);
    }
  }
}

module.exports = {
  id: 'T-13',
  title: 'Service survives PLC stop/start (WEB-5)',
  inSuite: false,
  needsFlag: FLAG,
  async run(ctx) {
    // The runner selects a scenario named on the command line even without its flag; this one stops the PLC.
    if (!ctx.flags.has(FLAG)) {
      ctx.check(`${FLAG} given`, 'missing', `${FLAG} (this test stops and restarts the PLC)`, false);
      return;
    }

    const port = await freePort();
    const output = [];
    const child = spawn(process.execPath, [SERVER], {
      env: { ...process.env, PORT: String(port) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const pid0 = child.pid;
    child.stdout.on('data', (d) => output.push(...d.toString().split(/\r?\n/).filter(Boolean)));
    child.stderr.on('data', (d) => output.push(...d.toString().split(/\r?\n/).filter(Boolean)));

    const events = [];      // { t, type, connected?, reason?, hb? }
    let wsClosed = false;
    let ws = null;
    const ctl = new Client({ targetAmsNetId: 'localhost', targetAdsPort: 851, hideConsoleWarnings: true, autoReconnect: false });
    let stopped = false;

    const lastConn = () => [...events].reverse().find((e) => e.type === 'connection');
    const statesSince = (t) => events.filter((e) => e.type === 'state' && e.t >= t);
    const lastHb = () => [...events].reverse().find((e) => e.type === 'state')?.hb;

    try {
      ws = await openSocket(`ws://127.0.0.1:${port}/`, START_TIMEOUT_MS);
      ws.on('close', () => { wsClosed = true; });
      ws.on('message', (data) => {
        const msg = JSON.parse(data.toString());
        const t = Date.now();
        if (msg.type === 'connection') events.push({ t, type: 'connection', connected: msg.connected, reason: msg.reason });
        else if (msg.type === 'state') events.push({ t, type: 'state', hb: msg.state.nHeartbeat, cars: msg.state.aCar });
      });

      const online = await until(() => lastConn()?.connected === true && lastHb() !== undefined, START_TIMEOUT_MS);
      ctx.check('service online before the stop', online ? 'connected:true + state' : `last: ${JSON.stringify(lastConn() ?? null)}`, 'connected:true + state', !!online);
      if (!online) return;

      // Stop only with the cars at rest, so no trip is cut short.
      const atRest = await until(() => {
        const s = [...events].reverse().find((e) => e.type === 'state');
        return s?.cars.every((c) => c.fVelocity === 0);
      }, IDLE_TIMEOUT_MS);
      ctx.check('cars at rest before the stop', atRest ? 'yes' : 'still moving', 'all fVelocity = 0', !!atRest);
      if (!atRest) return;

      await ctl.connect();
      const hbBeforeStop = lastHb();
      const tStop = Date.now();
      stopped = true;
      await ctl.stopPlc();

      const off = await until(() => events.find((e) => e.type === 'connection' && e.t >= tStop && e.connected === false), OFFLINE_TIMEOUT_MS);
      ctx.check('saw connected:false after PLC stop', off ? `after ${off.t - tStop} ms, reason '${off.reason}'` : 'not seen',
        `within ${OFFLINE_TIMEOUT_MS} ms`, !!off);
      await sleep(STOP_HOLD_MS);
    } catch (err) {
      ctx.check('scenario steps', `exception: ${err.message}`, 'no exception', false);
    } finally {
      // Always bring the PLC back to RUN.
      if (stopped) {
        let started = false;
        for (let i = 0; i < START_RETRIES && !started; i++) {
          try {
            await ctl.startPlc();
            started = true;
          } catch (err) {
            ctx.note(`startPlc attempt ${i + 1} failed: ${err.message}`);
            await sleep(1000);
          }
        }
        const rs = await ctl.readPlcRuntimeState().catch(() => null);
        ctx.check('PLC back in RUN', rs ? (rs.adsStateStr ?? rs.adsState) : 'unknown', 'Run', rs?.adsState === ADS.ADS_STATE.Run);
      }
    }

    try {
      if (stopped) {
        const tStart = Date.now();
        const on = await until(() => events.find((e) => e.type === 'connection' && e.t >= tStart && e.connected === true), ONLINE_TIMEOUT_MS);
        ctx.check('saw connected:true after PLC start', on ? `after ${on.t - tStart} ms` : 'not seen', `within ${ONLINE_TIMEOUT_MS} ms`, !!on);

        const hbStop = events.filter((e) => e.type === 'state' && e.t < tStart).at(-1)?.hb;
        const fresh = on && await until(() => statesSince(on.t).find((e) => e.hb > hbStop), ONLINE_TIMEOUT_MS);
        ctx.check('fresh state after reconnect', fresh ? `nHeartbeat ${hbStop} -> ${fresh.hb}` : 'no newer heartbeat',
          'nHeartbeat increased', !!fresh);

        if (fresh) {
          await sleep(LIVE_WINDOW_MS);
          const later = lastHb();
          const minCycles = Math.round((LIVE_WINDOW_MS / PLC_CYCLE_MS) * LIVE_MIN_FRACTION);
          ctx.check(`notifications live ${LIVE_WINDOW_MS} ms after reconnect`, `+${later - fresh.hb} cycles`, `>= ${minCycles}`,
            later - fresh.hb >= minCycles);
        }
      }

      const alive = child.exitCode === null && child.signalCode === null && child.pid === pid0;
      ctx.check('service process not restarted', `pid ${child.pid}, ${alive ? 'running' : `exited ${child.exitCode}`}`, `pid ${pid0}, running`, alive);
      ctx.check('WebSocket stayed open', wsClosed ? 'closed' : 'open', 'open', !wsClosed);
    } finally {
      if (ws) ws.close();
      await ctl.disconnect().catch(() => {});
      child.kill();
      await until(() => child.exitCode !== null || child.signalCode !== null, 3000);
      if (ctx.rows.some((r) => !r.pass)) output.slice(-30).forEach((line) => ctx.note(`server: ${line}`));
    }
  },
};
