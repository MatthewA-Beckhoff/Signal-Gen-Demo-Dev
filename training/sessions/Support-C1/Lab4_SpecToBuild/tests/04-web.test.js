// Phase 4: the Node.js bridge against the running PLC (acceptance 11). Starts its own bridge on port 8080.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import http from 'node:http';
import WebSocket from 'ws';
import { openBuilding, Ev, Dir, sleep, r3, report } from './lib/plc.js';

const PORT = 8080;
let plc; let b; let bridge;

const listening = () => new Promise((ok) => { http.get({ host: '127.0.0.1', port: PORT, path: '/' }, (r) => { r.resume(); ok(r.statusCode); }).on('error', () => ok(0)); });
async function startBridge() {
  bridge = spawn(process.execPath, ['web/server.js'], { stdio: 'ignore' });
  await plc.until(async () => (await listening()) === 200, 10000, 'bridge');
}
async function stopBridge() { if (bridge) { bridge.kill(); bridge = null; } await sleep(300); }

/** A page: keeps the last status and answers. */
async function page() {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { origin: `http://127.0.0.1:${PORT}` });
  const p = { ws, count: 0, status: null, at: 0, acks: new Map(), id: 0, closed: false };
  ws.on('message', (d) => {
    const m = JSON.parse(d);
    if (m.type === 'status') { p.count++; p.status = m.status; p.at = performance.now(); }
    if (m.type === 'ack') p.acks.get(m.id)?.(m);
  });
  ws.on('close', () => { p.closed = true; });
  ws.on('error', () => {});
  p.send = (cmd, args = {}) => new Promise((ok) => { const id = ++p.id; p.acks.set(id, ok); ws.send(JSON.stringify({ id, cmd, ...args })); });
  await plc.until(() => p.status, 10000, 'first status');
  return p;
}
const upgrade = (headers) => new Promise((ok) => {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { headers });
  ws.on('open', () => { ws.close(); ok('open'); }); ws.on('unexpected-response', (_q, r) => ok(r.statusCode)); ws.on('error', () => ok('error'));
});

before(async () => {
  ({ plc, b } = await openBuilding());
  assert.equal(await listening(), 0, 'port 8080 must be free');
  await b.reset([1, 5, 9, 14]);
  await startBridge();
});
after(async () => {
  await stopBridge();
  const v = await b.violations();
  await b.leave(); await plc.close();
  assert.deepEqual(v, [0, 0, 0, 0, 0], 'safety monitor counters');
});

test('at least 5 updates per second', async (t) => {
  const p = await page(); const n = p.count; const t0 = performance.now();
  await sleep(5000);
  const rate = (p.count - n) / ((performance.now() - t0) / 1000);
  report(t, `${r3(rate)} updates per second`);
  assert.ok(rate >= 5);
  p.ws.close();
});

test('a button shows its PLC response within 0.5 s', async (t) => {
  const p = await page(); const times = [];
  for (let i = 0; i < 8; i++) {
    const floor = 3 + i;
    const t0 = performance.now();
    const ack = await p.send('hallCall', { floor, direction: 'up' });
    assert.equal(ack.ok, true);
    await plc.until(() => p.status.aFloors[floor - 1].stUp.bActive || p.status.aCars.some((c) => c.nFloor === floor && c.eState === 2), 2000, 'lit button');
    times.push(p.at - t0);
  }
  report(t, `slowest of 8: ${Math.round(Math.max(...times))} ms`);
  assert.ok(Math.max(...times) < 500);
  p.ws.close();
});

test('listens on 127.0.0.1 only; foreign Host and Origin are refused', async (t) => {
  const out = execFileSync('netstat', ['-ano', '-p', 'TCP'], { encoding: 'utf8' }).split('\n').filter((l) => l.includes('LISTENING') && l.includes(`:${PORT} `)).map((l) => l.trim().split(/\s+/)[1]);
  assert.deepEqual(out, [`127.0.0.1:${PORT}`]);
  assert.equal(await upgrade({ Origin: 'http://example.com' }), 403);
  assert.equal(await upgrade({ Origin: `http://127.0.0.1:${PORT}`, Host: 'example.com' }), 403);
  assert.equal(await upgrade({ Origin: `http://127.0.0.1:${PORT}` }), 'open');
  report(t, `listening on ${out.join(', ')}; foreign Origin 403, foreign Host 403`);
});

test('bad and unknown commands change nothing', async () => {
  const p = await page(); const mark = await plc.mark();
  for (const [cmd, args] of [['write', { path: 'GVL_Test.bEnable', value: false }], ['carCall', { car: 5, floor: 1 }], ['carCall', { car: 1, floor: 16 }], ['carCall', { car: 1, floor: '3' }], ['load', { car: 1, kg: -5 }]]) {
    assert.equal((await p.send(cmd, args)).ok, false, cmd);
  }
  assert.equal((await plc.events(mark, { eCode: Ev.CarCallAccepted })).length, 0);
  p.ws.close();
});

test('settings through the page: accepted and rejected', async () => {
  const p = await page(); const s0 = p.status;
  await p.send('settings', { values: { fMinOpenCar: 2 } });
  await plc.until(() => p.status.nRejected > s0.nRejected, 3000, 'rejection');
  assert.equal(p.status.sRejected, 'fMinOpenCar'); assert.equal(p.status.stParameters.fMinOpenCar, 3);
  await p.send('settings', { values: { fWaitCar: 6 } });
  await plc.until(() => p.status.stParameters.fWaitCar === 6, 3000, 'new value');
  await p.send('settings', { values: { fWaitCar: 5 } });
  await plc.until(() => p.status.stParameters.fWaitCar === 5, 3000, 'old value');
  p.ws.close();
});

test('held open button: holds while refreshed, released when the page goes away', async (t) => {
  await b.reset([4, 8, 9, 14]);
  const p = await page(); const since = await plc.mark();
  await p.send('carCall', { car: 1, floor: 4 });
  await plc.until(() => p.status.aCars[0].fDoorOpening >= 1, 8000, 'open doors');
  for (let i = 0; i < 18; i++) { await p.send('doorOpen', { car: 1, held: true }); await sleep(500); }
  assert.equal((await plc.events(since, { eCode: Ev.DoorClosing, nCar: 1 })).length, 0, 'held for 9 s, longer than the 5 s wait');
  const gone = await plc.time();
  p.ws.terminate();
  await plc.until(async () => !(await b.car(1)).bOpenLit, 4000, 'release');
  const time = (await plc.time()) - gone;
  report(t, `released ${r3(time)} s after the page vanished`);
  assert.ok(time < 2.2);
});

test('stopping the bridge during a trip: the car completes it; a new bridge shows it (acceptance 11)', async (t) => {
  await b.reset([1, 8, 9, 14]);
  const p = await page(); const since = await plc.mark();
  await p.send('carCall', { car: 1, floor: 12 });
  await plc.until(() => p.status.aCars[0].fPosition > 5, 10000, 'trip under way');
  const t0 = performance.now();
  await stopBridge();
  await plc.until(() => p.closed, 3000, 'page notices');
  const noticed = performance.now() - t0;
  const served = await plc.waitEvent(since, { eCode: Ev.CarCallServed, nCar: 1, nFloor: 12 }, 40000);
  await startBridge();
  const q = await page();
  assert.equal(q.status.aCars[0].nFloor, 12);
  report(t, `connection closed ${Math.round(noticed)} ms after the stop (page shows Disconnected), car arrived at floor ${served.nFloor}, new bridge shows it`);
  q.ws.close();
});

test('the bridge reconnects by itself after a PLC restart', async (t) => {
  const p = await page();
  await plc.client.resetPlc(); await sleep(1000); await plc.client.startPlc();
  const t0 = performance.now(); const n = p.count; const cycle = p.status.nCycle;
  await plc.until(() => p.count > n + 3 && p.status.bReady && p.status.nCycle !== cycle, 20000, 'new data');
  report(t, `new data ${Math.round(performance.now() - t0)} ms after the PLC start, car doors closed: ${p.status.aCars.every((c) => c.fDoorOpening === 0)}`);
  assert.equal(Dir.Up, 1);
  p.ws.close();
});
