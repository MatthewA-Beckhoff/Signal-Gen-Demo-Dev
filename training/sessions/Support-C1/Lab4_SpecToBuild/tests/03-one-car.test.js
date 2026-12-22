// Phase 3: one car serving car and hall calls. The other cars are kept out by their load.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { openBuilding, Ev, Dir, State, H, sleep, r3, report, travelTime } from './lib/plc.js';

let plc; let b;
const TOL = 0.05;

before(async () => { ({ plc, b } = await openBuilding()); });
after(async () => {
  const v = await b.violations();
  await b.leave(); await plc.close();
  assert.deepEqual(v, [0, 0, 0, 0, 0], 'safety monitor counters');
});
beforeEach(async () => { await b.reset([1, 2, 2, 2]); await b.onlyCar(1); });

const served = async (since) => (await plc.events(since))
  .filter((e) => e.nCar === 1 && (e.eCode === Ev.CarCallServed || e.eCode === Ev.HallCallServed)).map((e) => e.nFloor);

test('floor 1 to PH in a real car: 20.4 s and level (acceptance 1)', async (t) => {
  const since = await plc.mark();
  await b.credential(1); await sleep(40); await b.pressCar(1, 15);
  const arrived = await plc.waitEvent(since, { eCode: Ev.Arrived, nCar: 1 }, 40000);
  const departed = (await plc.events(since, { eCode: Ev.Departed, nCar: 1 }))[0];
  const time = arrived.fTime - departed.fTime; const error = arrived.fValue - 14 * H;
  report(t, `trip ${r3(time)} s, level error ${r3(error * 1000)} mm`);
  assert.equal(arrived.nFloor, 15);
  assert.ok(Math.abs(time - 20.4) <= 1);
  assert.ok(Math.abs(error) <= 0.005);
});

test('calls pressed in mixed order are served in travel direction before reversing', async (t) => {
  await b.reset([5, 2, 2, 2]); await b.onlyCar(1);
  const since = await plc.mark();
  await b.pressCar(1, 8); await sleep(1500);
  for (const f of [4, 10, 7, 3]) await b.pressCar(1, f);
  await plc.until(async () => (await served(since)).length === 5, 120000, 'five stops');
  const order = await served(since);
  report(t, `order ${order.join(', ')}`);
  assert.deepEqual(order, [7, 8, 10, 4, 3]);
});

test('a call beyond the stopping distance is served on the way, a closer one later', async (t) => {
  let since = await plc.mark();
  await b.pressCar(1, 9);
  await plc.until(async () => (await b.car(1)).fPosition > 3 * H, 20000, 'passing floor 4');
  // At 2.5 m/s the car needs 3.125 m: floor 5 (<= 3.2 m ahead, shrinking) is too close now, floor 7 isn't.
  await sleep(150);
  await b.pressCar(1, 5); await b.pressCar(1, 7);
  await plc.until(async () => (await served(since)).length === 3, 90000, 'three stops');
  const order = await served(since);
  report(t, `order ${order.join(', ')}`);
  assert.deepEqual(order, [7, 9, 5]);
});

test('a hall call stays lit until doors open in that direction; pressing again has no effect', async () => {
  const since = await plc.mark();
  await b.pressHall(6, Dir.Up); await sleep(60);
  const first = (await b.floor(6)).stUp;
  assert.equal(first.bActive, true);
  await sleep(1000);
  await b.pressHall(6, Dir.Up); await sleep(60);
  assert.ok((await b.floor(6)).stUp.fWait > 1, 'the waiting time goes on');
  assert.equal((await plc.events(since, { eCode: Ev.HallCallAccepted })).length, 1);
  const s = await plc.waitEvent(since, { eCode: Ev.HallCallServed, nFloor: 6 });
  const open = await plc.waitEvent(since, { eCode: Ev.DoorOpening, nCar: 1 });
  assert.ok(Math.abs(open.fTime - s.fTime) <= TOL);
  await sleep(50);
  assert.equal((await b.floor(6)).stUp.bActive, false);
  const before1 = (await plc.events(since, { eCode: Ev.HallCallServed })).length;
  assert.equal(before1, 1);
});

test('a hall call against the travel direction is served only at the turning point', async (t) => {
  const since = await plc.mark();
  await b.pressHall(5, Dir.Down); await b.pressHall(9, Dir.Down); await sleep(100); await b.pressCar(1, 7);
  await plc.until(async () => (await served(since)).length === 3, 90000, 'three stops');
  const order = await served(since);
  report(t, `order ${order.join(', ')}`);
  assert.deepEqual(order, [7, 9, 5]);
});

test('one chime up, two chimes down', async () => {
  let since = await plc.mark();
  await b.pressHall(3, Dir.Up);
  assert.equal((await plc.waitEvent(since, { eCode: Ev.ArrivalSignal, nCar: 1 })).fValue, 1);
  await plc.until(async () => (await b.car(1)).eLantern === Dir.Up, 200, 'lantern up'); // lit one cycle after the signal
  await b.reset([1, 2, 2, 2]); await b.onlyCar(1);
  since = await plc.mark();
  await b.pressHall(3, Dir.Down);
  assert.equal((await plc.waitEvent(since, { eCode: Ev.ArrivalSignal, nCar: 1 })).fValue, 2);
  await plc.until(async () => (await b.car(1)).eLantern === Dir.Down, 200, 'lantern down'); // lit one cycle after the signal
});

/** Closing time of a stop at a floor relative to doors open and to the arrival signal. */
async function stopTimes(since, floor) {
  const closing = await plc.waitEvent(since, { eCode: Ev.DoorClosing, nCar: 1, nFloor: floor }, 60000);
  const e = await plc.events(since, { nCar: 1, nFloor: floor });
  const last = (c) => e.filter((x) => x.eCode === c && x.fTime <= closing.fTime).at(-1)?.fTime;
  return { open: closing.fTime - last(Ev.DoorOpen), signal: closing.fTime - last(Ev.ArrivalSignal) };
}

test('waits in a real car: car call 5 s, hall call 9 s, both: the longer one', async (t) => {
  let since = await plc.mark();
  await b.pressCar(1, 2);
  const car = await stopTimes(since, 2);
  await b.reset([1, 2, 2, 2]); await b.onlyCar(1);
  since = await plc.mark();
  await b.pressHall(2, Dir.Up);
  const hall = await stopTimes(since, 2);
  await b.reset([1, 2, 2, 2]); await b.onlyCar(1);
  since = await plc.mark();
  await b.pressHall(3, Dir.Up); await b.pressCar(1, 3);
  const both = await stopTimes(since, 3);
  report(t, `car ${r3(car.open)} s after open; hall ${r3(hall.signal)} s after signal; both ${r3(both.signal)} s after signal, ${r3(both.open)} s open`);
  assert.ok(Math.abs(car.open - 5) <= TOL);
  assert.ok(Math.abs(hall.signal - 9) <= TOL);
  assert.ok(Math.abs(both.signal - 9) <= TOL && both.open >= 5);
});

test('close button in a real car, early and late, for car and hall calls (acceptance 3)', async (t) => {
  for (const [kind, min, normal] of [['car', 3, 5], ['hall', 6.6, 9]]) {
    for (const when of ['early', 'late']) {
      await b.reset([1, 2, 2, 2]); await b.onlyCar(1);
      const since = await plc.mark();
      if (kind === 'car') await b.pressCar(1, 3); else await b.pressHall(3, Dir.Up);
      const opening = await plc.waitEvent(since, { eCode: Ev.DoorOpening, nCar: 1 });
      const ref = kind === 'car' ? opening.fTime + 2.5 : opening.fTime;
      if (when === 'late') await plc.until(async () => (await plc.time()) > ref + min + 0.7, 20000);
      await b.pressClose(1);
      const s = await stopTimes(since, 3); const wait = kind === 'car' ? s.open : s.signal;
      report(t, `${kind} call, pressed ${when}: closes after ${r3(wait)} s (minimum ${min}, normal ${normal})`);
      assert.ok(wait >= min - 0.001 && wait < normal - 0.5);
      if (when === 'early') assert.ok(wait <= min + TOL);
    }
  }
});

test('up and down lit at one floor: the car signals again for the other direction (P7)', async (t) => {
  const since = await plc.mark();
  await b.pressHall(4, Dir.Up); await b.pressHall(4, Dir.Down);
  await plc.until(async () => (await plc.events(since, { eCode: Ev.HallCallServed, nFloor: 4 })).length === 2, 30000, 'both served');
  const e = await plc.events(since, { nCar: 1, nFloor: 4 });
  const signals = e.filter((x) => x.eCode === Ev.ArrivalSignal);
  assert.deepEqual(signals.map((x) => x.fValue), [1, 2]);
  assert.equal(e.filter((x) => x.eCode === Ev.DoorClosing && x.fTime < signals[1].fTime).length, 0, 'doors stay open');
  report(t, `second signal ${r3(signals[1].fTime - signals[0].fTime)} s after the first`);
  assert.ok(Math.abs(signals[1].fTime - signals[0].fTime - 9) <= TOL);
  const s = await stopTimes(since, 4);
  assert.ok(Math.abs(s.signal - 9) <= TOL);
});

test('a hall button reopens closing doors if the car serves that direction (P12)', async () => {
  const since = await plc.mark();
  await b.pressHall(4, Dir.Up);
  await plc.waitEvent(since, { eCode: Ev.DoorClosing, nCar: 1 }, 40000);
  await sleep(500);
  const mark = await plc.mark();
  await b.pressHall(4, Dir.Up);
  await plc.waitEvent(mark, { eCode: Ev.DoorReopened, nCar: 1 }, 2000);
  await plc.waitEvent(mark, { eCode: Ev.HallCallServed, nFloor: 4 }, 2000);
});

test('floor 1 Down and PH Up are refused', async () => {
  const since = await plc.mark();
  await b.pressHall(1, Dir.Down); await b.pressHall(15, Dir.Up); await sleep(100);
  assert.equal((await plc.events(since, { eCode: Ev.HallCallRefused })).length, 2);
  assert.equal((await b.floor(1)).stDown.bActive, false);
  assert.equal((await b.floor(15)).stUp.bActive, false);
});

test('settings below an ADA minimum are rejected and the old values stay active', async (t) => {
  const R = 'GVL_Hmi.stRequested.';
  const active = (await b.status()).stParameters;
  async function apply(field, value) {
    const s0 = await b.status();
    await plc.write(R + field, value);
    await b.op('bApplySettings', true);
    const s1 = await plc.until(async () => { const s = await b.status(); return s.nApplied + s.nRejected > s0.nApplied + s0.nRejected && s; }, 2000, 'settings answer');
    await plc.write(R + field, active[field]);
    return { accepted: s1.nApplied > s0.nApplied, sRejected: s1.sRejected, active: s1.stParameters };
  }
  for (const [field, value] of [['fMinOpenCar', 2.9], ['fMinNotifyHall', 4.9], ['fNudgeDelay', 19], ['fWaitCar', 2], ['fTopSpeed', 99], ['fDoorOpenTime', NaN], ['fDoorOpenTime', Infinity]]) {
    const a = await apply(field, value);
    assert.equal(a.accepted, false, field);
    assert.equal(a.sRejected, field);
    assert.deepEqual(a.active, active);
  }
  const good = await apply('fWaitCar', 4);
  assert.equal(good.accepted, true);
  assert.equal(good.active.fWaitCar, 4);
  await b.op('bApplySettings', true); await sleep(60);
  assert.equal((await b.status()).stParameters.fWaitCar, 5);
  report(t, 'rejected: fMinOpenCar 2.9, fMinNotifyHall 4.9, fNudgeDelay 19, fWaitCar 2, fTopSpeed 99, fDoorOpenTime NaN and infinity');
});

test('NaN and infinity in operator values do not stop the PLC', async (t) => {
  for (const bad of [NaN, Infinity, -Infinity]) {
    for (const f of ['fClockTime', 'fClockSpeed', 'fTrafficRate']) await b.op(f, bad);
    for (let i = 1; i <= 4; i++) await b.set(i, 'fManualLoad', bad);
    await b.op('bSetClock', true); await sleep(200);
    const c0 = (await b.status()).nCycle; await sleep(200);
    const s = await b.status();
    assert.ok(s.nCycle > c0, 'PLC still runs');
    assert.ok(s.aCars.every((c) => c.fLoad === 0) && s.fClock >= 0 && s.fClock < 86400);
  }
  for (const [f, v] of [['fClockSpeed', 1], ['fTrafficRate', 10]]) await b.op(f, v);
  report(t, 'NaN, infinity and -infinity written to clock, speed, traffic rate and load: PLC keeps running');
});

test('5 minutes of scripted calls: every call served, safety counters 0', async (t) => {
  let seed = 7; const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return 1 + Math.floor((seed / 2147483648) * n); };
  const end = Date.now() + 300000; let pressed = 0;
  while (Date.now() < end) {
    const f = rnd(15);
    if (rnd(2) === 1) { if (f !== 15) await b.pressCar(1, f); } else if (f === 1) await b.pressHall(1, Dir.Up); else if (f === 15) await b.pressHall(15, Dir.Down); else await b.pressHall(f, rnd(2) === 1 ? Dir.Up : Dir.Down);
    if (rnd(4) === 1) await b.pressClose(1);
    if (rnd(6) === 1) { await b.set(1, 'bOpenHeld', true); await sleep(200); await b.set(1, 'bOpenHeld', false); }
    pressed++; await sleep(rnd(8) * 1000);
  }
  const s = await plc.until(async () => { const x = await b.status(); return x.aFloors.every((f) => !f.stUp.bActive && !f.stDown.bActive) && x.aCars[0].abCalls.every((c) => !c) && x; }, 240000, 'all calls served');
  report(t, `${pressed} button presses, violations ${s.anViolations.join(' ')}, longest execution ${r3(s.fExecTimeMax)} ms`);
  assert.deepEqual(s.anViolations, [0, 0, 0, 0, 0]);
});
