'use strict';
/*
 * SPEC §9 acceptance run (criteria 2-8) through the bridge's WebSocket protocol, i.e. the same
 * path the browser uses. Works on tank 1; tanks 2..N must stay Stopped and unchanged.
 * Writes to the PLC (through the bridge): run only with the presenter's OK.
 *
 *   node test/acceptance.js [--url ws://127.0.0.1:3100] [--hold 60]
 *
 * Durations are measured with the Windows clock on this PC. In a VM the TwinCAT clock can drift
 * against it, so timeout durations are better measured in PLC time (see docs/ACCEPTANCE.md).
 */
const WebSocket = require('ws');

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
};
const URL_ = opt('url', 'ws://127.0.0.1:3100');
const HOLD_S = Number(opt('hold', 60));
const T = 1; // tank under test
const ST = { Stopped: 0, Holding: 1, Filling: 2, Draining: 3, Drained: 4, Manual: 5, Alarm: 6 };
const AL = { HighHigh: 1, LowLow: 2, FillTimeout: 3, DrainTimeout: 4 };

let ws;
let status = [];
let cfg = [];
let nextId = 1;
const pending = new Map();
const waiters = new Set();
const results = [];
const now = () => Number(process.hrtime.bigint() / 1000000n);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const s1 = () => status[T - 1];
const fmt = (v, d = 3) => Number(v).toFixed(d);

function check(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${name} - ${detail}`);
}

function onStatusChange() {
  for (const w of [...waiters]) if (w.pred()) { waiters.delete(w); w.resolve(now()); }
}
function waitFor(pred, timeoutMs, what) {
  if (pred()) return Promise.resolve(now());
  return new Promise((resolve, reject) => {
    const w = { pred, resolve };
    waiters.add(w);
    setTimeout(() => { if (waiters.delete(w)) reject(new Error(`timeout waiting for ${what}`)); }, timeoutMs);
  });
}
function send(msg) {
  return new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ ...msg, id }));
    setTimeout(() => pending.delete(id) && reject(new Error('no reply')), 5000);
  });
}
const cmd = (name, extra) => send({ type: 'cmd', tank: T, name, ...(extra || {}) });
const setCfg = (patch) => send({ type: 'cfg', tank: T, cfg: { ...cfg[T - 1], ...patch } });
const global = (name) => send({ type: 'global', name });

async function observe(seconds) {
  // Samples every pushed status of tank 1 for `seconds`
  const t0 = now();
  let min = Infinity, max = -Infinity, both = 0, prev = s1().eState;
  const fillStarts = [];
  while (now() - t0 < seconds * 1000) {
    await sleep(5);
    const s = s1();
    min = Math.min(min, s.fLevel);
    max = Math.max(max, s.fLevel);
    if (s.bInletOpen && s.bOutletOpen) both++;
    if (s.eState === ST.Filling && prev !== ST.Filling) fillStarts.push(now());
    prev = s.eState;
  }
  const periods = fillStarts.slice(1).map((t, i) => (t - fillStarts[i]) / 1000);
  return { min, max, both, periods };
}

async function main() {
  ws = new WebSocket(URL_);
  ws.on('message', (data) => {
    const m = JSON.parse(data);
    if (m.type === 'snapshot') { status = m.status; cfg = m.cfg; onStatusChange(); }
    if (m.type === 'status') { status = m.status; onStatusChange(); }
    if (m.type === 'config') { cfg = m.cfg; onStatusChange(); }
    if (m.type === 'ack' || m.type === 'error') {
      const p = pending.get(m.id);
      if (p) { pending.delete(m.id); m.type === 'ack' ? p.resolve(m) : p.reject(new Error(m.error)); }
    }
  });
  await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });
  await waitFor(() => status.length > 0, 5000, 'snapshot');
  console.log(`acceptance via ${URL_}, ${status.length} tanks, tank under test: ${T}`);

  await global('StopAll');
  await waitFor(() => status.every((s) => s.eState === ST.Stopped), 2000, 'all Stopped');
  await global('ResetAll');
  await sleep(200);
  const others0 = JSON.stringify([status.slice(1), cfg.slice(1)]);
  const defaults = { ...cfg[T - 1] };

  console.log('\nCriterion 3: auto-hold (setpoint 80, deadband 5, consumer active)');
  await cmd('bAuto');
  await waitFor(() => s1().eState === ST.Holding && s1().fLevel >= 79.9, 60000, 'setpoint reached');
  const h = await observe(HOLD_S);
  check('auto-hold band 75..80 (+1 cycle)', h.min >= 74.999 && h.max <= 80.01 && h.both === 0,
    `${HOLD_S} s: min ${fmt(h.min, 4)} max ${fmt(h.max, 4)} %, period ${h.periods.map((p) => fmt(p, 2)).join(', ')} s, both valves open ${h.both}x`);

  console.log('\nCriterion 7: validation');
  await setCfg({ fSetpoint: 96 });
  await sleep(300);
  check('setpoint 96 with HH 95 rejected, old value active', cfg[T - 1].fSetpoint === 80 && s1().fSetpoint === 80 && /HighHigh/.test(s1().sLastRejectReason),
    `cfg ${cfg[T - 1].fSetpoint}, active ${s1().fSetpoint}, reason "${s1().sLastRejectReason}"`);

  console.log('\nCriterion 4: drain to 30 from Holding');
  await waitFor(() => s1().eState === ST.Holding, 30000, 'Holding');
  await cmd('bDrain', { drainTarget: 30 });
  await waitFor(() => s1().eState === ST.Drained, 30000, 'Drained');
  const lv0 = s1().fLevel;
  await sleep(20000);
  check('ends Drained at <= 30 % and does not refill', lv0 <= 30 && s1().eState === ST.Drained && s1().fLevel === lv0,
    `Drained at ${fmt(lv0, 4)} %, after 20 s ${['Stopped', 'Holding', 'Filling', 'Draining', 'Drained', 'Manual', 'Alarm'][s1().eState]} at ${fmt(s1().fLevel, 4)} %`);
  await cmd('bResume');
  const tr = now();
  await waitFor(() => s1().eState === ST.Holding && s1().fLevel >= 79.99, 60000, 'refilled');
  check('Resume refills to the setpoint', true, `back at ${fmt(s1().fLevel, 3)} % after ${fmt((now() - tr) / 1000, 2)} s`);

  console.log('\nCriterion 5: high-high');
  await waitFor(() => s1().fLevel <= 78, 30000, 'level <= 78');
  await setCfg({ fSetpoint: 50 });
  await sleep(200);
  await setCfg({ fHighHighLimit: 60 });
  await waitFor(() => s1().abAlarm[AL.HighHigh], 2000, 'HH');
  await sleep(100);
  check('HH latches, inlet closed, state Alarm', s1().eState === ST.Alarm && !s1().bInletOpen,
    `level ${fmt(s1().fLevel)} %, HH 60, state ${s1().stateName}, inlet ${s1().bInletOpen}`);
  await cmd('bReset');
  await sleep(200);
  check('reset rejected while level > HH', s1().eState === ST.Alarm && s1().abAlarm[AL.HighHigh],
    `state ${s1().stateName}, reason "${s1().sLastRejectReason}"`);
  await setCfg({ fHighHighLimit: 95 });
  await sleep(200);
  await cmd('bReset');
  await sleep(200);
  check('reset works once the condition has cleared', s1().eState === ST.Stopped && !s1().bAlarmActive, `state ${s1().stateName}`);
  await setCfg({ fSetpoint: 80 });
  await sleep(200);

  console.log('\nCriterion 6: flow timeouts (tFlowTimeout 10 s, Windows clock)');
  await cmd('bAuto');
  await waitFor(() => s1().eState === ST.Filling, 30000, 'Filling');
  await sleep(1000);
  await setCfg({ bFaultInletStuck: true });
  let t0 = now();
  await waitFor(() => s1().abAlarm[AL.FillTimeout], 25000, 'FillTimeout');
  let dt = (now() - t0) / 1000;
  check('inlet stuck while Filling raises FillTimeout', s1().eState === ST.Alarm, `after ${fmt(dt, 2)} s (Windows clock), state ${s1().stateName}`);
  await setCfg({ bFaultInletStuck: false });
  await sleep(200);
  await cmd('bReset');
  await sleep(200);
  await cmd('bAuto');
  await waitFor(() => s1().eState === ST.Holding && s1().fLevel >= 79.9, 60000, 'setpoint');
  await cmd('bDrain', { drainTarget: 30 });
  await waitFor(() => s1().eState === ST.Draining, 2000, 'Draining');
  await sleep(1000);
  await setCfg({ bFaultOutletStuck: true });
  t0 = now();
  await waitFor(() => s1().abAlarm[AL.DrainTimeout], 25000, 'DrainTimeout');
  dt = (now() - t0) / 1000;
  check('outlet stuck while Draining raises DrainTimeout', s1().eState === ST.Alarm, `after ${fmt(dt, 2)} s (Windows clock), state ${s1().stateName}`);
  await setCfg({ bFaultOutletStuck: false });
  await sleep(200);
  await cmd('bReset');
  await sleep(200);

  console.log('\nCriterion 8: Stop-all');
  await cmd('bAuto');
  await sleep(500);
  t0 = now();
  await global('StopAll');
  await waitFor(() => status.every((s) => s.eState === ST.Stopped && !s.bInletOpen && !s.bOutletOpen), 2000, 'all Stopped');
  check('Stop-all puts every tank in Stopped with valves closed', true, `after ${now() - t0} ms: ${status.map((s, i) => `T${i + 1} ${s.stateName}`).join(', ')}`);

  console.log('\nCriterion 2: independence');
  await setCfg(defaults);
  await sleep(300);
  const others1 = JSON.stringify([status.slice(1), cfg.slice(1)]);
  check('tanks 2..N status and config unchanged by all tank 1 activity', others0 === others1,
    others0 === others1 ? 'identical before and after' : 'DIFFERENT');

  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${failed ? 'FAIL' : 'PASS'}: ${results.length - failed}/${results.length} checks passed`);
  ws.close();
  process.exit(failed ? 1 : 0);
}

main().catch(async (err) => {
  console.error(`ABORTED: ${err.message}`);
  try { await global('StopAll'); } catch {}
  process.exit(1);
});
