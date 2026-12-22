// Phase 1: task timing and the simulated drive on the isolated test bench.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, Ev, travelTime, sleep, r3, report } from './lib/plc.js';

let plc;
const B = 'GVL_Test.stBench.';
const H = 3.2;

before(async () => { plc = await connect(); await plc.write('GVL_Test.bEnable', true); });
after(async () => { await plc.write('GVL_Test.bEnable', false); await plc.close(); });

async function place(pos) {
  await plc.until(() => plc.read(B + 'bStandstill'), 30000, 'bench standstill');
  await plc.write(B + 'fTarget', pos);
  await plc.pulse(B + 'bPlace');
  // Wait until the PLC took the command: the position alone can be right already, and the next fTarget would be used instead.
  await plc.until(async () => !(await plc.read(B + 'bPlace')), 2000, 'place command read');
  await plc.until(async () => Math.abs((await plc.read(B + 'fPosition')) - pos) < 1e-9, 2000, 'placing');
}
async function move(target, speed = 2.5) {
  await plc.write(B + 'fTarget', target);
  await plc.write(B + 'fMaxSpeed', speed);
  const since = await plc.mark();
  await plc.pulse(B + 'bMove');
  return since;
}

test('floor 1 to PH takes 20.4 s and stops level', async (t) => {
  await place(0);
  const since = await move(14 * H);
  const end = await plc.waitEvent(since, { eCode: Ev.Arrived, nCar: 0 }, 30000);
  const start = (await plc.events(since, { eCode: Ev.Departed, nCar: 0 }))[0];
  const time = end.fTime - start.fTime;
  report(t, `trip ${r3(time)} s, level error ${r3((end.fValue - 44.8) * 1000)} mm`);
  assert.ok(Math.abs(time - 20.4) <= 1);
  assert.ok(Math.abs(end.fValue - 44.8) <= 0.005);
});

test('one-floor trip matches the travel time formula', async (t) => {
  await place(0);
  const since = await move(H);
  const end = await plc.waitEvent(since, { eCode: Ev.Arrived, nCar: 0 });
  const start = (await plc.events(since, { eCode: Ev.Departed, nCar: 0 }))[0];
  const time = end.fTime - start.fTime;
  report(t, `measured ${r3(time)} s, formula ${r3(travelTime(H))} s`);
  assert.ok(Math.abs(time - travelTime(H)) <= 0.05);
});

test('a target change during the trip gives the same time as a direct trip', async (t) => {
  await place(0);
  const since = await move(5 * H);
  await plc.until(async () => (await plc.read(B + 'fPosition')) > 4, 10000, 'position 4 m');
  await plc.write(B + 'fTarget', 9 * H);
  await plc.pulse(B + 'bMove');
  const end = await plc.waitEvent(since, { eCode: Ev.Arrived, nCar: 0 });
  const starts = await plc.events(since, { eCode: Ev.Departed, nCar: 0 });
  assert.equal(starts.length, 2);
  const time = end.fTime - starts[0].fTime;
  report(t, `measured ${r3(time)} s, formula ${r3(travelTime(9 * H))} s`);
  assert.ok(Math.abs(time - travelTime(9 * H)) <= 0.05);
  assert.ok(Math.abs(end.fValue - 9 * H) <= 0.005);
});

test('a target inside the stopping distance is refused', async () => {
  await place(0);
  const since = await move(5 * H);
  await plc.until(async () => (await plc.read(B + 'fVelocity')) > 2.49, 10000, 'top speed');
  await plc.write(B + 'fTarget', (await plc.read(B + 'fPosition')) + 1.0);
  await plc.pulse(B + 'bMove');
  await plc.until(async () => !(await plc.read(B + 'bMove')), 1000, 'command read');
  assert.equal(await plc.read(B + 'bMoveDone'), false);
  const end = await plc.waitEvent(since, { eCode: Ev.Arrived, nCar: 0 });
  assert.ok(Math.abs(end.fValue - 5 * H) <= 0.005);
});

test('stop at full speed takes 3.125 m', async (t) => {
  await place(0);
  const since = await move(14 * H);
  await plc.until(async () => (await plc.read(B + 'fVelocity')) > 2.4999, 10000, 'top speed');
  await plc.pulse(B + 'bStop');
  const end = await plc.waitEvent(since, { eCode: Ev.Arrived, nCar: 0 });
  const stop = (await plc.events(since, { eCode: Ev.Stopping, nCar: 0 }))[0];
  const dist = end.fValue - stop.fValue;
  report(t, `stopping distance ${r3(dist)} m`);
  assert.ok(Math.abs(dist - 3.125) <= 0.05);
});

test('a call back to the start floor just after departure is refused and does not stop the PLC', async (t) => {
  let behind = 0;
  for (let i = 0; i < 150; i++) {
    const up = i % 2 === 0; const start = 4 * H;
    await place(start);
    await move(start + (up ? H : -H));
    while (await plc.read(B + 'bMove'));                                           // no pause: the window is only about 40 ms
    await plc.write(B + 'fTarget', start); await plc.pulse(B + 'bMove');           // within the first cycles of the trip
    await plc.until(async () => !(await plc.read(B + 'bMove')), 2000, 'command read');
    if ((await plc.read(B + 'fVelocity')) !== 0 && !(await plc.read(B + 'bMoveDone'))) behind++;
    await plc.until(() => plc.read(B + 'bStandstill'), 10000, 'standstill');
  }
  const c0 = await plc.read('GVL_Hmi.stStatus.nCycle'); await sleep(200);
  report(t, `150 tries, ${behind} refused during the trip, PLC keeps running`);
  assert.ok(await plc.read('GVL_Hmi.stStatus.nCycle') > c0);
  assert.ok(behind > 50);
});

test('NaN, infinity and huge values at the test bench do not stop the PLC', async () => {
  await place(0);
  for (const bad of [NaN, Infinity, -Infinity, 1e300]) {
    for (const cmd of ['bPlace', 'bMove']) {
      await plc.write(B + 'fTarget', bad); await plc.write(B + 'fMaxSpeed', bad); await plc.pulse(B + cmd);
      await plc.until(async () => !(await plc.read(B + cmd)), 2000, 'command read');
      await plc.pulse(B + 'bStop');
      await plc.until(() => plc.read(B + 'bStandstill'), 30000, 'standstill');
    }
  }
  const p = await plc.read(B + 'fPosition');
  assert.ok(p >= 0 && p <= 15 * H);
});

test('task is set to 10 ms, never overruns in 60 s, and PLC time follows real time', async (t) => {
  const info = 'TwinCAT_SystemInfoVarList._TaskInfo[1].';
  assert.equal(await plc.read(info + 'CycleTime'), 100000);
  await plc.pulse('MAIN.bResetTiming');
  await sleep(50);
  const c0 = await plc.read(info + 'CycleCount'); const p0 = await plc.time(); const t0 = performance.now();
  await sleep(60000);
  const c1 = await plc.read(info + 'CycleCount'); const p1 = await plc.time(); const t1 = performance.now();
  const period = (t1 - t0) / (c1 - c0);
  const ratio = ((p1 - p0) * 1000) / (t1 - t0);
  const overruns = await plc.read('MAIN.nOverruns');
  report(t, `average period ${r3(period)} ms (a virtual machine loses timer ticks), longest gap ${r3((await plc.read('MAIN.fCycleMax')) * 1000)} ms`);
  report(t, `PLC time / PC time ${r3(ratio)}, overruns ${overruns}, longest execution ${r3(await plc.read('MAIN.fExecTimeMax'))} ms`);
  assert.equal(overruns, 0);
  assert.ok(Math.abs(ratio - 1) < 0.005);
});
