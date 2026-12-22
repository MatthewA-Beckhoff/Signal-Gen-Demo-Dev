'use strict';
/*
 * Scripted WebSocket client for the bridge checks of PLAN phase 4.
 *
 *   node test/ws-smoke.js <check> [<check> ...] [options]
 *
 * Checks:
 *   latency     N commands on tank 1 (Stopped <-> Holding/Filling), time from send to the pushed status change
 *   messages    every message type on tank 1; tanks 2..4 must stay unchanged
 *   malformed   malformed messages must be rejected with an error (and never acked)
 *   watch       log connection state transitions with timestamps (PLC stop/start recovery check)
 *   all         latency + messages + malformed
 *
 * Options:
 *   --url ws://127.0.0.1:3100   bridge address (default from HTTP_PORT env or 3000)
 *   --tries N                   latency tries (default 20)
 *   --limit MS                  latency pass limit for the maximum (default 500)
 *   --tank N                    test tank for latency/messages (default 1; independence checks use all others)
 *   --duration S                watch duration in seconds (default 120, 0 = until Ctrl+C)
 *   --help
 *
 * latency, messages and the valid-message part of all WRITE to the live PLC (tank 1 ends Stopped,
 * its config restored). malformed and watch never write.
 * Exit code 0 = all checks passed, 1 = something failed, 2 = usage error.
 */

const WebSocket = require('ws');

// ------------------------------------------------------------------ CLI
const argv = process.argv.slice(2);
const opts = {
  url: `ws://127.0.0.1:${process.env.HTTP_PORT || 3100}`,
  tries: 20,
  limit: 500,
  tank: 1,
  duration: 120,
};
const checks = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--help' || a === '-h') usage(0);
  else if (a === '--url') opts.url = argv[++i];
  else if (a === '--tries') opts.tries = Number(argv[++i]);
  else if (a === '--limit') opts.limit = Number(argv[++i]);
  else if (a === '--tank') opts.tank = Number(argv[++i]);
  else if (a === '--duration') opts.duration = Number(argv[++i]);
  else if (a.startsWith('--')) usage(2, `unknown option ${a}`);
  else checks.push(a);
}
function usage(code, msg) {
  if (msg) console.error(msg);
  const header = require('fs').readFileSync(__filename, 'utf8').split('/*')[1].split('*/')[0];
  const text = header.split('\n').map((l) => l.replace(/^ \* ?/, '')).join('\n');
  (code === 0 ? console.log : console.error)(text);
  process.exit(code);
}
if (checks.length === 0) usage(2, 'no check given');
const KNOWN = ['latency', 'messages', 'malformed', 'watch', 'all'];
for (const c of checks) if (!KNOWN.includes(c)) usage(2, `unknown check ${c}`);
if (!Number.isInteger(opts.tries) || opts.tries < 1) usage(2, '--tries must be a positive integer');
if (!Number.isInteger(opts.tank) || opts.tank < 1) usage(2, '--tank must be a positive integer');
const wanted = new Set(checks.includes('all') ? ['latency', 'messages', 'malformed', ...checks.filter((c) => c !== 'all')] : checks);

// ------------------------------------------------------------------ helpers
const now = () => performance.now();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stamp = () => new Date().toISOString().slice(11, 23);
const fmt = (ms) => `${ms.toFixed(1)} ms`;
const median = (a) => {
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const results = []; // {name, pass, detail}
function record(name, pass, detail) {
  results.push({ name, pass, detail });
  console.log(`  [${pass ? 'PASS' : 'FAIL'}] ${name}${detail ? ' - ' + detail : ''}`);
}
const note = (s) => console.log(`  ${s}`);

const ST = { Stopped: 0, Holding: 1, Filling: 2, Draining: 3, Drained: 4, Manual: 5, Alarm: 6 };

// ------------------------------------------------------------------ test client
class TestClient {
  constructor(url) {
    this.url = url;
    this.ws = null;
    this.conn = null; // last conn message
    this.status = []; // index 0 = tank 1
    this.cfg = [];
    this.tankCount = 0;
    this.nextId = 1;
    this.pending = new Map();
    this.waiters = new Set();
    this.listeners = [];
    this.open = false;
  }

  onEvent(fn) {
    this.listeners.push(fn);
  }

  connect() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.url);
      this.ws = ws;
      ws.on('open', () => {
        this.open = true;
        this.emit({ kind: 'ws', open: true });
        resolve();
      });
      ws.on('error', (e) => {
        if (!this.open) reject(e);
      });
      ws.on('close', () => {
        const was = this.open;
        this.open = false;
        for (const [, p] of this.pending) p.reject(new Error('socket closed'));
        this.pending.clear();
        if (was) this.emit({ kind: 'ws', open: false });
      });
      ws.on('message', (data) => this.onMessage(JSON.parse(data.toString('utf8'))));
    });
  }

  emit(ev) {
    for (const fn of this.listeners) fn(ev);
    for (const w of [...this.waiters]) w.check();
  }

  onMessage(m) {
    switch (m.type) {
      case 'conn':
        this.conn = m;
        this.emit({ kind: 'conn', msg: m });
        break;
      case 'snapshot':
        this.tankCount = m.tankCount;
        this.status = m.status;
        this.cfg = m.cfg;
        this.emit({ kind: 'snapshot', msg: m });
        break;
      case 'status':
        this.status = m.status;
        this.emit({ kind: 'status', msg: m });
        break;
      case 'config':
        this.cfg = m.cfg;
        this.emit({ kind: 'config', msg: m });
        break;
      case 'ack':
      case 'error': {
        const p = this.pending.get(m.id);
        if (p) {
          this.pending.delete(m.id);
          p.resolve({ reply: m, tAck: now() });
        } else {
          this.emit({ kind: 'unsolicited', msg: m });
        }
        break;
      }
      default:
        break;
    }
  }

  // Send a message with an id; resolves with {reply, tSent, tAck}.
  request(msg, timeoutMs = 3000) {
    const id = this.nextId++;
    const p = new Promise((resolve, reject) => {
      this.pending.set(id, {
        resolve: (r) => resolve({ ...r, tSent }),
        reject,
      });
      setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`no reply to ${JSON.stringify(msg)} within ${timeoutMs} ms`));
      }, timeoutMs);
    });
    const tSent = now();
    this.ws.send(JSON.stringify({ ...msg, id }));
    return p;
  }

  // Send raw data (text or Buffer) and wait for the next error/ack reply (no id possible for non-JSON).
  sendRaw(data, timeoutMs = 3000) {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => {
        this.listeners = this.listeners.filter((l) => l !== fn);
        reject(new Error('no reply to raw message'));
      }, timeoutMs);
      const fn = (ev) => {
        if (ev.kind === 'unsolicited') {
          clearTimeout(t);
          this.listeners = this.listeners.filter((l) => l !== fn);
          resolve(ev.msg);
        }
      };
      this.listeners.push(fn);
      this.ws.send(data);
    });
  }

  // Resolve with the elapsed ms (from t0) when pred(this) is true, reject on timeout.
  waitFor(pred, timeoutMs, t0 = now()) {
    return new Promise((resolve, reject) => {
      const w = {
        check: () => {
          if (pred(this)) {
            clearTimeout(timer);
            this.waiters.delete(w);
            resolve(now() - t0);
          }
        },
      };
      const timer = setTimeout(() => {
        this.waiters.delete(w);
        reject(new Error('timeout'));
      }, timeoutMs);
      this.waiters.add(w);
      w.check();
    });
  }

  close() {
    try {
      this.ws.close();
    } catch {
      /* ignore */
    }
  }
}

// Fields that identify a tank's observable state (the level is compared with a tolerance when stopped).
function stableKey(s) {
  return JSON.stringify([s.eState, s.bInletOpen, s.bOutletOpen, s.fSetpoint, s.fDrainTarget, s.bAlarmActive, s.abAlarm, s.sLastRejectReason]);
}

// Watches tanks other than `testTank` and records every deviation from the baseline.
class IndependenceMonitor {
  constructor(c, testTank) {
    this.c = c;
    this.testTank = testTank;
    this.violations = [];
    this.skipped = null;
    const others = [];
    for (let i = 1; i <= c.tankCount; i++) if (i !== testTank) others.push(i);
    this.others = others;
    if (others.some((i) => c.status[i - 1].eState !== ST.Stopped)) {
      this.skipped = `tanks ${others.join(',')} not all Stopped at start`;
      return;
    }
    this.base = new Map(others.map((i) => [i, { key: stableKey(c.status[i - 1]), level: c.status[i - 1].fLevel, cfg: JSON.stringify(c.cfg[i - 1]) }]));
    c.onEvent((ev) => {
      if (ev.kind !== 'status' && ev.kind !== 'config') return;
      for (const i of this.others) {
        const b = this.base.get(i);
        const s = c.status[i - 1];
        if (stableKey(s) !== b.key) this.violations.push(`tank ${i} status changed: ${stableKey(s)}`);
        else if (Math.abs(s.fLevel - b.level) > 0.01) this.violations.push(`tank ${i} level moved ${b.level} -> ${s.fLevel}`);
        if (JSON.stringify(c.cfg[i - 1]) !== b.cfg) this.violations.push(`tank ${i} cfg changed`);
      }
    });
  }

  report(name) {
    if (this.skipped) {
      note(`WARN independence not assessed: ${this.skipped}`);
      return;
    }
    const uniq = [...new Set(this.violations)];
    record(name, uniq.length === 0, uniq.length ? uniq.slice(0, 3).join('; ') : `tanks ${this.others.join(',')} unchanged`);
  }
}

async function expectState(c, tank, states, timeoutMs, t0) {
  const want = Array.isArray(states) ? states : [states];
  return c.waitFor((x) => want.includes(x.status[tank - 1].eState), timeoutMs, t0);
}

async function command(c, tank, name, extra = {}) {
  const t0 = now();
  const r = await c.request({ type: 'cmd', tank, name, ...extra });
  if (r.reply.type !== 'ack') throw new Error(`${name}: ${r.reply.error}`);
  return t0;
}

async function toStopped(c, tank) {
  if (c.status[tank - 1].eState === ST.Stopped) return;
  const t0 = await command(c, tank, 'bStop');
  await expectState(c, tank, ST.Stopped, 3000, t0);
}

function requireConnected(c) {
  if (!c.conn || c.conn.state !== 'connected' || c.tankCount < 1) {
    throw new Error(`bridge reports PLC ${c.conn ? c.conn.state : 'unknown'}: no snapshot, check cannot run`);
  }
  if (opts.tank > c.tankCount) throw new Error(`--tank ${opts.tank} > tank count ${c.tankCount}`);
}

// ------------------------------------------------------------------ (a) latency
async function checkLatency(c) {
  console.log(`\nLatency: ${opts.tries} commands on tank ${opts.tank} (Stopped <-> Holding/Filling), limit ${opts.limit} ms`);
  requireConnected(c);
  const tank = opts.tank;
  await toStopped(c, tank);
  await sleep(200);
  const lat = [];
  const ackLat = [];
  const fails = [];
  try {
    for (let n = 0; n < opts.tries; n++) {
      const toAuto = n % 2 === 0;
      const t0 = now();
      const r = await c.request({ type: 'cmd', tank, name: toAuto ? 'bAuto' : 'bStop' });
      if (r.reply.type !== 'ack') {
        fails.push(`try ${n + 1}: ${r.reply.error}`);
        break;
      }
      ackLat.push(r.tAck - t0);
      try {
        const ms = await expectState(c, tank, toAuto ? [ST.Holding, ST.Filling] : [ST.Stopped], 3000, t0);
        lat.push(ms);
      } catch {
        fails.push(`try ${n + 1}: no state change within 3 s (state ${c.status[tank - 1].stateName})`);
        break;
      }
      await sleep(100);
    }
  } finally {
    await toStopped(c, tank).catch((e) => note(`WARN could not restore Stopped: ${e.message}`));
  }
  if (lat.length === 0) {
    record('latency', false, fails.join('; ') || 'no samples');
    return;
  }
  const max = Math.max(...lat);
  note(`samples: ${lat.map((x) => x.toFixed(0)).join(' ')} ms`);
  note(`ack (write done): median ${fmt(median(ackLat))}, max ${fmt(Math.max(...ackLat))}`);
  record(
    'latency send -> pushed state change',
    fails.length === 0 && lat.length === opts.tries && max <= opts.limit,
    `n=${lat.length}/${opts.tries}, median ${fmt(median(lat))}, min ${fmt(Math.min(...lat))}, max ${fmt(max)}, limit ${opts.limit} ms${fails.length ? '; ' + fails.join('; ') : ''}`,
  );
}

// ------------------------------------------------------------------ (b) every message type
async function checkMessages(c) {
  console.log(`\nMessages: every type on tank ${opts.tank}; the other tanks must stay unchanged`);
  requireConnected(c);
  const tank = opts.tank;
  const mon = new IndependenceMonitor(c, tank);
  const origCfg = JSON.parse(JSON.stringify(c.cfg[tank - 1]));
  const step = async (name, fn) => {
    try {
      const detail = await fn();
      record(name, true, detail);
    } catch (e) {
      record(name, false, e.message);
    }
  };
  try {
    await toStopped(c, tank);
    await sleep(200);

    await step('cmd bAuto -> Holding/Filling', async () => {
      const t0 = await command(c, tank, 'bAuto');
      const ms = await expectState(c, tank, [ST.Holding, ST.Filling], 3000, t0);
      return `${c.status[tank - 1].stateName} after ${fmt(ms)}`;
    });
    await step('cmd bStop -> Stopped', async () => {
      const t0 = await command(c, tank, 'bStop');
      return `after ${fmt(await expectState(c, tank, ST.Stopped, 3000, t0))}`;
    });
    await step('cmd bManual -> Manual', async () => {
      const t0 = await command(c, tank, 'bManual');
      return `after ${fmt(await expectState(c, tank, ST.Manual, 3000, t0))}`;
    });
    await step('cmd bManualInlet true/false -> bInletOpen follows', async () => {
      let t0 = await command(c, tank, 'bManualInlet', { value: true });
      const a = await c.waitFor((x) => x.status[tank - 1].bInletOpen === true, 3000, t0);
      t0 = await command(c, tank, 'bManualInlet', { value: false });
      const b = await c.waitFor((x) => x.status[tank - 1].bInletOpen === false, 3000, t0);
      return `open ${fmt(a)}, close ${fmt(b)}`;
    });
    await step('cmd bManualOutlet true/false -> bOutletOpen follows', async () => {
      let t0 = await command(c, tank, 'bManualOutlet', { value: true });
      const a = await c.waitFor((x) => x.status[tank - 1].bOutletOpen === true, 3000, t0);
      t0 = await command(c, tank, 'bManualOutlet', { value: false });
      const b = await c.waitFor((x) => x.status[tank - 1].bOutletOpen === false, 3000, t0);
      return `open ${fmt(a)}, close ${fmt(b)}`;
    });
    await step('cmd bStop (from Manual) -> Stopped', async () => {
      const t0 = await command(c, tank, 'bStop');
      return `after ${fmt(await expectState(c, tank, ST.Stopped, 3000, t0))}`;
    });

    await step('cmd bDrain in Stopped is rejected with a reason', async () => {
      await command(c, tank, 'bDrain', { drainTarget: 10 });
      await sleep(400);
      const s = c.status[tank - 1];
      if (s.eState !== ST.Stopped) throw new Error(`state became ${s.stateName}`);
      if (!s.sLastRejectReason) throw new Error('sLastRejectReason is empty');
      return `reason "${s.sLastRejectReason}"`;
    });

    await step('cmd bAuto + bDrain (fDrainTarget then bDrain) -> Draining -> Drained', async () => {
      let t0 = await command(c, tank, 'bAuto');
      await expectState(c, tank, [ST.Holding, ST.Filling], 3000, t0);
      const level = c.status[tank - 1].fLevel;
      const target = Math.max(origCfg.fLowLowLimit + 1, Math.min(10, level - 2));
      t0 = await command(c, tank, 'bDrain', { drainTarget: target });
      const a = await expectState(c, tank, ST.Draining, 3000, t0);
      if (Math.abs(c.status[tank - 1].fDrainTarget - target) > 1e-6) throw new Error(`active drain target ${c.status[tank - 1].fDrainTarget} != ${target}`);
      const b = await expectState(c, tank, ST.Drained, 30000, t0);
      return `Draining after ${fmt(a)}, Drained after ${(b / 1000).toFixed(2)} s at level ${c.status[tank - 1].fLevel.toFixed(2)} (target ${target})`;
    });
    await step('cmd bResume -> Holding/Filling', async () => {
      const t0 = await command(c, tank, 'bResume');
      return `after ${fmt(await expectState(c, tank, [ST.Holding, ST.Filling], 3000, t0))}`;
    });
    await step('cmd bStop -> Stopped (again)', async () => {
      const t0 = await command(c, tank, 'bStop');
      return `after ${fmt(await expectState(c, tank, ST.Stopped, 3000, t0))}`;
    });
    await step('cmd bReset is written (ack)', async () => {
      await command(c, tank, 'bReset');
      return 'acked';
    });

    await step('cfg valid change: setpoint appears in cfg and status', async () => {
      const sp = origCfg.fSetpoint === 70 ? 71 : 70;
      const t0 = now();
      const r = await c.request({ type: 'cfg', tank, cfg: { ...origCfg, fSetpoint: sp } });
      if (r.reply.type !== 'ack') throw new Error(r.reply.error);
      const ms = await c.waitFor((x) => x.cfg[tank - 1].fSetpoint === sp && x.status[tank - 1].fSetpoint === sp, 3000, t0);
      return `fSetpoint ${origCfg.fSetpoint} -> ${sp} visible after ${fmt(ms)}`;
    });
    await step('cfg all fields round-trip (TIME in ms)', async () => {
      const cur = c.cfg[tank - 1];
      for (const k of Object.keys(origCfg)) if (k !== 'fSetpoint' && cur[k] !== origCfg[k]) throw new Error(`${k} changed ${origCfg[k]} -> ${cur[k]}`);
      return `tFlowTimeout ${cur.tFlowTimeout} ms`;
    });
    await step('cfg invalid for the PLC (setpoint >= HH): reverted, reason set', async () => {
      const bad = { ...c.cfg[tank - 1], fSetpoint: Math.min(100, origCfg.fHighHighLimit + 1) };
      const keep = c.cfg[tank - 1].fSetpoint;
      const t0 = now();
      const r = await c.request({ type: 'cfg', tank, cfg: bad });
      if (r.reply.type !== 'ack') throw new Error(r.reply.error);
      await sleep(500);
      if (c.cfg[tank - 1].fSetpoint !== keep) throw new Error(`cfg setpoint is ${c.cfg[tank - 1].fSetpoint}, expected revert to ${keep}`);
      if (!c.status[tank - 1].sLastRejectReason) throw new Error('sLastRejectReason is empty');
      return `reverted to ${keep} within ${fmt(now() - t0)}, reason "${c.status[tank - 1].sLastRejectReason}"`;
    });
    await step('cfg restore original', async () => {
      const t0 = now();
      const r = await c.request({ type: 'cfg', tank, cfg: origCfg });
      if (r.reply.type !== 'ack') throw new Error(r.reply.error);
      await c.waitFor((x) => JSON.stringify(x.cfg[tank - 1]) === JSON.stringify(origCfg), 3000, t0);
      return 'original config back';
    });

    const othersIdle = c.status.every((s, i) => i === tank - 1 || s.eState === ST.Stopped);
    if (othersIdle) {
      await step('global ResetAll is written (ack)', async () => {
        const r = await c.request({ type: 'global', name: 'ResetAll' });
        if (r.reply.type !== 'ack') throw new Error(r.reply.error);
        return 'acked';
      });
      await step('global StopAll -> every tank Stopped', async () => {
        let t0 = await command(c, tank, 'bAuto');
        await expectState(c, tank, [ST.Holding, ST.Filling], 3000, t0);
        t0 = now();
        const r = await c.request({ type: 'global', name: 'StopAll' });
        if (r.reply.type !== 'ack') throw new Error(r.reply.error);
        const ms = await c.waitFor((x) => x.status.every((s) => s.eState === ST.Stopped && !s.bInletOpen && !s.bOutletOpen), 3000, t0);
        return `all Stopped, valves closed after ${fmt(ms)}`;
      });
    } else {
      note('WARN global StopAll/ResetAll skipped: other tanks are not Stopped (they would change by design)');
    }
  } finally {
    // restore tank state and config no matter what happened
    try {
      await c.request({ type: 'cmd', tank, name: 'bManualInlet', value: false });
      await c.request({ type: 'cmd', tank, name: 'bManualOutlet', value: false });
      if (JSON.stringify(c.cfg[tank - 1]) !== JSON.stringify(origCfg)) await c.request({ type: 'cfg', tank, cfg: origCfg });
      await toStopped(c, tank);
      note(`tank ${tank} restored: ${c.status[tank - 1].stateName}, cfg ${JSON.stringify(c.cfg[tank - 1]) === JSON.stringify(origCfg) ? 'original' : 'DIFFERENT'}`);
    } catch (e) {
      note(`WARN restore failed: ${e.message}`);
    }
  }
  mon.report('independence: other tanks unchanged during all messages');
}

// ------------------------------------------------------------------ (c) malformed messages
async function checkMalformed(c) {
  console.log('\nMalformed: each message must be rejected with an error reply, never acked');
  const tank = opts.tank;
  const base = c.cfg[tank - 1];
  const fullCfg = base || {
    fSetpoint: 80, fDeadband: 5, fHighHighLimit: 95, fLowLowLimit: 5, tFlowTimeout: 10000, fTimeoutMinChange: 1,
    fInflowRate: 4, fOutflowRate: 5, fConsumerDraw: 0.3, bFaultInletStuck: false, bFaultOutletStuck: false, bFaultSensorFrozen: false,
  };
  const cfgWith = (patch) => ({ ...fullCfg, ...patch });
  const dropped = (k) => {
    const x = { ...fullCfg };
    delete x[k];
    return x;
  };
  const cases = [
    ['cmd without tank', { type: 'cmd', name: 'bStop' }],
    ['cmd tank 0', { type: 'cmd', tank: 0, name: 'bStop' }],
    ['cmd tank -1', { type: 'cmd', tank: -1, name: 'bStop' }],
    ['cmd tank 1.5', { type: 'cmd', tank: 1.5, name: 'bStop' }],
    ['cmd tank "1" (string)', { type: 'cmd', tank: '1', name: 'bStop' }],
    ['cmd tank 99', { type: 'cmd', tank: 99, name: 'bStop' }],
    ['cmd unknown name', { type: 'cmd', tank, name: 'bFoo' }],
    ['cmd non-BOOL member fDrainTarget', { type: 'cmd', tank, name: 'fDrainTarget', value: 50 }],
    ['cmd missing name', { type: 'cmd', tank }],
    ['cmd path-injection name', { type: 'cmd', tank, name: 'bStop].x[1' }],
    ['cmd one-shot with value false', { type: 'cmd', tank, name: 'bAuto', value: false }],
    ['cmd bDrain without drainTarget', { type: 'cmd', tank, name: 'bDrain' }],
    ['cmd bDrain drainTarget string', { type: 'cmd', tank, name: 'bDrain', drainTarget: 'abc' }],
    ['cmd bDrain drainTarget null', { type: 'cmd', tank, name: 'bDrain', drainTarget: null }],
    ['cmd bDrain drainTarget -1', { type: 'cmd', tank, name: 'bDrain', drainTarget: -1 }],
    ['cmd bDrain drainTarget 101', { type: 'cmd', tank, name: 'bDrain', drainTarget: 101 }],
    ['cmd bAuto with stray drainTarget', { type: 'cmd', tank, name: 'bAuto', drainTarget: 10 }],
    ['cmd bManualInlet without value', { type: 'cmd', tank, name: 'bManualInlet' }],
    ['cmd bManualInlet value "yes"', { type: 'cmd', tank, name: 'bManualInlet', value: 'yes' }],
    ['cmd bManualOutlet value 1', { type: 'cmd', tank, name: 'bManualOutlet', value: 1 }],
    ['cfg without tank', { type: 'cfg', cfg: fullCfg }],
    ['cfg tank 0', { type: 'cfg', tank: 0, cfg: fullCfg }],
    ['cfg without cfg', { type: 'cfg', tank }],
    ['cfg cfg is a string', { type: 'cfg', tank, cfg: 'x' }],
    ['cfg cfg is an array', { type: 'cfg', tank, cfg: [] }],
    ['cfg missing field fHighHighLimit', { type: 'cfg', tank, cfg: dropped('fHighHighLimit') }],
    ['cfg missing field tFlowTimeout', { type: 'cfg', tank, cfg: dropped('tFlowTimeout') }],
    ['cfg partial (setpoint only)', { type: 'cfg', tank, cfg: { fSetpoint: 60 } }],
    ['cfg unknown field', { type: 'cfg', tank, cfg: cfgWith({ fBogus: 1 }) }],
    ['cfg fSetpoint string', { type: 'cfg', tank, cfg: cfgWith({ fSetpoint: '60' }) }],
    ['cfg fSetpoint null', { type: 'cfg', tank, cfg: cfgWith({ fSetpoint: null }) }],
    ['cfg fSetpoint 150', { type: 'cfg', tank, cfg: cfgWith({ fSetpoint: 150 }) }],
    ['cfg fLowLowLimit -1', { type: 'cfg', tank, cfg: cfgWith({ fLowLowLimit: -1 }) }],
    ['cfg fDeadband 101', { type: 'cfg', tank, cfg: cfgWith({ fDeadband: 101 }) }],
    ['cfg fInflowRate -1', { type: 'cfg', tank, cfg: cfgWith({ fInflowRate: -1 }) }],
    ['cfg fConsumerDraw string', { type: 'cfg', tank, cfg: cfgWith({ fConsumerDraw: 'fast' }) }],
    ['cfg tFlowTimeout 0', { type: 'cfg', tank, cfg: cfgWith({ tFlowTimeout: 0 }) }],
    ['cfg tFlowTimeout -5', { type: 'cfg', tank, cfg: cfgWith({ tFlowTimeout: -5 }) }],
    ['cfg tFlowTimeout 1.5', { type: 'cfg', tank, cfg: cfgWith({ tFlowTimeout: 1.5 }) }],
    ['cfg tFlowTimeout 1e12 (> UDINT)', { type: 'cfg', tank, cfg: cfgWith({ tFlowTimeout: 1e12 }) }],
    ['cfg bool field as 1', { type: 'cfg', tank, cfg: cfgWith({ bFaultInletStuck: 1 }) }],
    ['cfg bool field as "true"', { type: 'cfg', tank, cfg: cfgWith({ bFaultSensorFrozen: 'true' }) }],
    ['global unknown name', { type: 'global', name: 'Explode' }],
    ['global missing name', { type: 'global' }],
    ['global lower-case stopall', { type: 'global', name: 'stopall' }],
    ['unknown type', { type: 'write', path: 'GVL_Hmi.bStopAll', value: true }],
    ['missing type', { tank, name: 'bStop' }],
  ];
  const before = JSON.stringify([c.status.map(stableKey), c.cfg]);
  let ok = 0;
  const bad = [];
  for (const [name, msg] of cases) {
    try {
      const r = await c.request(msg);
      if (r.reply.type === 'error' && r.reply.error) ok++;
      else bad.push(`${name}: got ${r.reply.type}`);
    } catch (e) {
      bad.push(`${name}: ${e.message}`);
    }
  }
  // not representable through request(): invalid JSON, JSON that is not an object, binary frames
  const raw = [
    ['invalid JSON', '{not json'],
    ['empty string', ''],
    ['JSON array', '[1,2,3]'],
    ['JSON number', '42'],
    ['JSON null', 'null'],
    ['binary frame', Buffer.from([1, 2, 3, 4])],
  ];
  for (const [name, data] of raw) {
    try {
      const m = await c.sendRaw(data);
      if (m.type === 'error' && m.error) ok++;
      else bad.push(`${name}: got ${m.type}`);
    } catch (e) {
      bad.push(`${name}: ${e.message}`);
    }
  }
  const total = cases.length + raw.length;
  record('malformed messages rejected with an error', ok === total, `${ok}/${total} rejected${bad.length ? '; failed: ' + bad.join(' | ') : ''}`);
  await sleep(500);
  if (c.tankCount > 0) {
    const after = JSON.stringify([c.status.map(stableKey), c.cfg]);
    record('no state or config change after the malformed messages', after === before, after === before ? 'unchanged on all tanks' : 'something changed (a rejected message may have reached the PLC)');
  } else {
    note('PLC offline: no state comparison possible (errors above still show nothing was written)');
  }
}

// ------------------------------------------------------------------ (d) watch
async function watch() {
  console.log(`\nWatch: logging connection transitions${opts.duration ? ` for ${opts.duration} s` : ' until Ctrl+C'}`);
  const events = []; // {t, what}
  const t00 = now();
  const log = (what) => {
    events.push({ t: now(), what });
    console.log(`  ${stamp()}  +${((now() - t00) / 1000).toFixed(3)} s  ${what}`);
  };
  let stop = false;
  let c = null;
  let wsDown = false;
  let lastConn = null;
  let awaitingStatus = false;
  const recoveries = []; // {offlineAt, connectedAt, updatesAt}
  let cur = null;
  process.on('SIGINT', () => {
    stop = true;
  });
  const deadline = opts.duration ? now() + opts.duration * 1000 : Infinity;
  while (!stop && now() < deadline) {
    c = new TestClient(opts.url);
    c.onEvent((ev) => {
      if (ev.kind === 'conn') {
        if (ev.msg.state !== lastConn) {
          log(`conn: ${ev.msg.state}${ev.msg.detail ? ' (' + ev.msg.detail + ')' : ''}`);
          if (ev.msg.state === 'plcOffline') cur = { offlineAt: now() };
          if (ev.msg.state === 'connected' && cur && !cur.connectedAt) {
            cur.connectedAt = now();
            awaitingStatus = true;
          }
          lastConn = ev.msg.state;
        }
      } else if (ev.kind === 'snapshot') {
        const lv = ev.msg.status.map((s) => `${s.stateName}@${s.fLevel.toFixed(1)}`).join(' ');
        log(`snapshot received: ${lv}`);
      } else if (ev.kind === 'status' && awaitingStatus) {
        awaitingStatus = false;
        if (cur) {
          cur.updatesAt = now();
          recoveries.push(cur);
          cur = null;
        }
        log('status updates resumed');
      }
    });
    try {
      await c.connect();
      if (wsDown) {
        log('bridge reachable again (WebSocket open)');
        wsDown = false;
        lastConn = null; // the new socket gets a fresh conn message
      } else if (events.length === 0) log('WebSocket open');
      await new Promise((resolve) => {
        c.onEvent((ev) => ev.kind === 'ws' && !ev.open && resolve());
        const t = setInterval(() => (stop || now() >= deadline) && (clearInterval(t), resolve()), 200);
      });
      if (!stop && now() < deadline) {
        if (!wsDown) log('bridge offline (WebSocket closed)');
        wsDown = true;
        cur = cur || { offlineAt: now() };
        lastConn = null;
      }
    } catch {
      if (!wsDown) {
        log('bridge offline (cannot connect)');
        wsDown = true;
      }
    }
    c.close();
    if (!stop && now() < deadline) await sleep(500);
  }
  console.log('');
  note(`${events.length} events logged`);
  if (recoveries.length === 0) {
    record('watch: PLC recovery', false, 'no offline -> connected -> updates cycle observed (INCOMPLETE: stop and start the PLC while watching)');
  } else {
    for (const r of recoveries) {
      note(`recovery: offline -> connected ${((r.connectedAt - r.offlineAt) / 1000).toFixed(2)} s, -> first status update ${((r.updatesAt - r.offlineAt) / 1000).toFixed(2)} s`);
    }
    record('watch: PLC recovery', true, `${recoveries.length} cycle(s), last recovery ${((recoveries[recoveries.length - 1].updatesAt - recoveries[recoveries.length - 1].offlineAt) / 1000).toFixed(2)} s`);
  }
}

// ------------------------------------------------------------------ main
async function main() {
  console.log(`ws-smoke: ${opts.url}, checks: ${[...wanted].join(', ')}`);
  if (wanted.has('latency') || wanted.has('messages') || wanted.has('malformed')) {
    const c = new TestClient(opts.url);
    try {
      await c.connect();
    } catch (e) {
      console.log(`FAIL: cannot connect to ${opts.url}: ${e.message}`);
      process.exit(1);
    }
    // wait for the first conn message and, if connected, the snapshot
    await c.waitFor((x) => x.conn !== null, 3000).catch(() => {});
    if (c.conn && c.conn.state === 'connected') await c.waitFor((x) => x.tankCount > 0, 3000).catch(() => {});
    console.log(`bridge reports ${c.conn ? c.conn.state : 'no conn message'}, ${c.tankCount} tanks`);
    for (const [name, fn] of [['latency', checkLatency], ['messages', checkMessages], ['malformed', checkMalformed]]) {
      if (!wanted.has(name)) continue;
      try {
        await fn(c);
      } catch (e) {
        record(name, false, e.message);
      }
    }
    c.close();
  }
  if (wanted.has('watch')) await watch();

  console.log('\nSummary');
  for (const r of results) console.log(`  ${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? ' - ' + r.detail : ''}`);
  const failed = results.filter((r) => !r.pass).length;
  console.log(`\n${failed === 0 ? 'PASS' : 'FAIL'}: ${results.length - failed}/${results.length} checks passed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(`FAIL: ${e.stack || e.message}`);
  process.exit(1);
});
