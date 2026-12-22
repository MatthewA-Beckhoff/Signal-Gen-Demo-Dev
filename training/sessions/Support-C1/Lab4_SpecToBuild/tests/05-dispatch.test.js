// Phase 5: assignment of hall calls to four cars (acceptance 4).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openBuilding, Ev, Dir, State, H, CARS, sleep, r3, report } from './lib/plc.js';
import { eta } from './lib/model.js';

let plc; let b;
before(async () => { ({ plc, b } = await openBuilding()); });
after(async () => {
  const v = await b.violations();
  await setMargin(5);
  await b.leave(); await plc.close();
  assert.deepEqual(v, [0, 0, 0, 0, 0], 'safety monitor counters');
});

async function setMargin(v) {
  await plc.write('GVL_Hmi.stRequested.fReassignMargin', v);
  await b.op('bApplySettings', true);
  await plc.until(async () => (await b.status()).stParameters.fReassignMargin === v, 2000, 'margin');
}

/** What the model needs, taken from displays and the event log. */
async function describe(s) {
  const log = await plc.events(0);
  return s.aCars.map((c, i) => {
    const mine = log.filter((e) => e.nCar === i + 1);
    const last = (code) => mine.filter((e) => e.eCode === code).at(-1)?.fTime ?? -1;
    let doorsLeft = 0;
    if (c.eState === State.Stopped) {
      const signal = last(Ev.ArrivalSignal);
      const close = last(Ev.DoorClosing);
      if (close > last(Ev.DoorOpening)) doorsLeft = close + 3 - s.fTime;
      else {
        const atStop = (code) => mine.some((e) => e.eCode === code && e.fTime >= last(Ev.DoorOpening) - 0.05);
        const opened = last(Ev.DoorOpening) + 2.5;
        doorsLeft = Math.max(opened + (atStop(Ev.CarCallServed) ? 5 : 3), atStop(Ev.HallCallServed) ? signal + 9 : 0) + 3 - s.fTime;
      }
    }
    const list = (key) => s.aFloors.flatMap((f, n) => (f[key].bActive && f[key].nCar === i + 1 ? [n + 1] : []));
    return {
      pos: c.fPosition, vel: c.fVelocity, dir: c.eDirection, doorsLeft,
      car: c.abCalls.flatMap((lit, n) => (lit ? [n + 1] : [])), up: list('stUp'), down: list('stDown'),
      usable: c.eMode === 0 && c.fLoadShare <= 0.8,
    };
  });
}

/** Presses a hall button and compares the chosen car with the model. */
async function check(t, name, floor, dir) {
  const s = await b.status();
  const cars = await describe(s);
  const times = cars.map((c) => (c.usable ? eta(c, floor, dir) : Infinity));
  const expected = times.indexOf(Math.min(...times)) + 1;
  const sorted = [...times].sort((x, y) => x - y);
  const since = await plc.mark();
  await b.pressHall(floor, dir);
  const e = await plc.waitEvent(since, { eCode: Ev.HallCallAssigned, nFloor: floor, fValue: dir }, 3000);
  report(t, `${name}: hall ${floor} ${dir > 0 ? 'up' : 'down'} -> car ${e.nCar}, estimates ${times.map((x) => (x === Infinity ? '-' : x.toFixed(1))).join(' / ')} s`);
  if (sorted[0] !== sorted[1]) assert.ok(sorted[1] - sorted[0] > 0.3, 'situation is clear enough to test');
  assert.equal(e.nCar, expected, name);
  return { since, expected, times };
}

test('idle cars: the closest one, ties to the lowest car number', async (t) => {
  await b.reset([1, 5, 9, 14]);
  await check(t, '1 idle, low', 2, Dir.Up);
  await b.reset([1, 5, 9, 14]);
  await check(t, '2 idle, middle', 8, Dir.Down);
  await b.reset([1, 5, 9, 14]);
  await check(t, '3 idle, top', 15, Dir.Down);
  await b.reset([4, 6, 6, 14]);
  await check(t, '4 tie', 5, Dir.Up);
});

test('moving toward beats a car farther away, moving away loses', async (t) => {
  await b.reset([1, 14, 14, 14]);
  await b.pressCar(1, 12);
  await plc.until(async () => (await b.car(1)).fPosition > 2 * H, 20000);
  await check(t, '5 moving toward', 8, Dir.Up);

  await b.reset([4, 12, 14, 14]);
  await b.pressCar(1, 12);
  await plc.until(async () => (await b.car(1)).fPosition > 6 * H, 20000);
  await check(t, '6 moving away', 5, Dir.Up);
});

test('a hall call against the travel direction counts the way to the turning point', async (t) => {
  await b.reset([2, 14, 14, 14]);
  await b.pressCar(1, 10);
  await plc.until(async () => (await b.car(1)).fPosition > 3 * H, 20000);
  await check(t, '7 opposite direction', 7, Dir.Down);
});

test('planned stops count', async (t) => {
  await b.reset([1, 14, 14, 14]);
  for (const f of [3, 5, 7]) await b.pressCar(1, f);
  await plc.until(async () => (await b.car(1)).fPosition > 0.5, 20000);
  await check(t, '8 three stops on the way', 9, Dir.Up);
});

test('doors open: the rest of the stop counts', async (t) => {
  await b.reset([6, 9, 14, 14]);
  await b.pressCar(1, 6);
  await plc.until(async () => (await b.car(1)).eState === State.Stopped, 3000);
  await sleep(500);
  await check(t, '9 doors just opened', 7, Dir.Up);
  await b.reset([6, 12, 14, 14]);
  await b.pressCar(1, 6);
  await plc.until(async () => (await b.car(1)).fDoorOpening >= 1, 6000);
  await sleep(5500);
  await check(t, '10 doors closing', 7, Dir.Up);
});

test('above 80 % load a car gets no hall calls but serves its car calls', async (t) => {
  await b.reset([5, 12, 14, 14]);
  await b.set(1, 'fManualLoad', 921);
  await sleep(60);
  const { since } = await check(t, '11 full car', 6, Dir.Up);
  await b.pressCar(1, 7);
  await plc.waitEvent(since, { eCode: Ev.CarCallServed, nCar: 1, nFloor: 7 }, 20000);
  await b.reset([5, 12, 14, 14]);
  await b.set(1, 'fManualLoad', 919); await sleep(60);
  await check(t, '12 just below 80 %', 6, Dir.Up);
});

test('assigned hall calls count as stops for the next one', async (t) => {
  await b.reset([1, 12, 14, 14]);
  await b.pressHall(3, Dir.Up); await sleep(60); await b.pressHall(5, Dir.Up); await sleep(60);
  await check(t, '13 two hall stops', 8, Dir.Up);
});

test('estimated and actual arrival differ by less than 1 s', async (t) => {
  for (const [name, prepare, floor, dir] of [
    ['idle', async () => {}, 9, Dir.Up],
    ['one stop on the way', async () => b.pressCar(1, 4), 9, Dir.Up],
    ['two stops and a reversal', async () => { await b.pressCar(1, 5); await b.pressCar(1, 10); }, 7, Dir.Down],
    ['up and down at one floor', async () => b.pressHall(6, Dir.Up), 6, Dir.Down],
  ]) {
    await b.reset([1, 2, 2, 2]); await b.onlyCar(1);
    await prepare(); await sleep(300);
    const since = await plc.mark();
    await b.pressHall(floor, dir);
    await sleep(40);
    const key = dir === Dir.Up ? 'stUp' : 'stDown';
    const s = await b.status(); const estimate = s.fTime + s.aFloors[floor - 1][key].fEta;
    const accepted = (await plc.events(since, { eCode: Ev.HallCallAccepted }))[0];
    const served = await plc.waitEvent(since, { eCode: Ev.HallCallServed, nFloor: floor, fValue: dir }, 90000);
    const first = s.aFloors[floor - 1][key].fEta; const actual = served.fTime - accepted.fTime;
    report(t, `${name}: estimated ${r3(first)} s, actual ${r3(actual)} s`);
    assert.ok(Math.abs(served.fTime - estimate) < 1);
  }
});

test('a 4 s advantage does not move a call, a 6 s advantage does', async (t) => {
  for (const [floor2, moves] of [[4, false], [6, true]]) {
    await b.reset([1, floor2, 2, 2]); await b.onlyCar(1);
    const since = await plc.mark();
    await b.pressHall(14, Dir.Up);
    await plc.waitEvent(since, { eCode: Ev.HallCallAssigned, nCar: 1 }, 2000);
    const s = await b.status(); const c = await describe(s);
    const gain = eta(c[0], 14, Dir.Up) - eta({ ...c[1], usable: true }, 14, Dir.Up);
    await b.set(2, 'fManualLoad', 0);
    await sleep(1500);
    const now = (await b.floor(14)).stUp.nCar;
    report(t, `advantage ${r3(gain)} s: call stays with car ${now}`);
    assert.ok(moves ? gain > 5.5 && gain < 7 : gain > 3.5 && gain < 4.5);
    assert.equal(now, moves ? 2 : 1);
    assert.equal((await plc.events(since, { eCode: Ev.HallCallAssigned })).length, moves ? 2 : 1, 'no jumping back and forth');
  }
});

test('a braking car keeps its call, even when another one is at the floor', async (t) => {
  await setMargin(0);
  // Control: not braking yet, the call moves.
  await b.reset([1, 10, 2, 2]); await b.onlyCar(1);
  await b.pressHall(10, Dir.Up);
  await plc.until(async () => (await b.car(1)).fPosition > 3 * H, 20000);
  await b.set(2, 'fManualLoad', 0); await sleep(500);
  assert.equal((await b.floor(10)).stUp.bActive, false, 'car 2 answers at once');

  await b.reset([1, 10, 2, 2]); await b.onlyCar(1);
  const since = await plc.mark();
  await b.pressHall(10, Dir.Up);
  await plc.until(async () => (await b.car(1)).fPosition > 8.1 * H, 20000);
  assert.equal((await b.status()).aCars[0].eState, State.Moving);
  await b.set(2, 'fManualLoad', 0);
  const served = await plc.waitEvent(since, { eCode: Ev.HallCallServed, nFloor: 10 });
  report(t, `served by car ${served.nCar}`);
  assert.equal(served.nCar, 1);
  await setMargin(5);
});

test('holding the doors of a car open moves its hall calls to others', async (t) => {
  // Car 2 is about 3 s faster, less than the margin.
  await b.reset([5, 14, 2, 2]); await b.onlyCar(1);
  const since = await plc.mark();
  await b.pressCar(1, 5); await sleep(1000);
  await b.pressHall(7, Dir.Up);
  await plc.waitEvent(since, { eCode: Ev.HallCallAssigned, nCar: 1 }, 2000);
  await b.set(2, 'fManualLoad', 0); await sleep(800);
  assert.equal((await b.floor(7)).stUp.nCar, 1, 'stays while the doors run normally');
  await b.set(1, 'bOpenHeld', true);
  let alive = 1; const timer = setInterval(() => b.set(1, 'nOpenAlive', alive++).catch(() => {}), 400);
  const moved = await plc.waitEvent(since, { eCode: Ev.HallCallAssigned, nCar: 2 }, 3000).finally(() => clearInterval(timer));
  await b.set(1, 'bOpenHeld', false);
  report(t, `moved to car ${moved.nCar}`);
  await plc.waitEvent(since, { eCode: Ev.HallCallServed, nCar: 2, nFloor: 7 }, 30000);
});

test('28 hall calls at once: task execution time below 2 ms, every call served', async (t) => {
  await b.reset([1, 5, 9, 14]);
  await plc.write('MAIN.bResetTiming', true); await sleep(40);
  const since = await plc.mark();
  for (let f = 1; f <= 15; f++) { if (f < 15) await b.pressHall(f, Dir.Up); if (f > 1) await b.pressHall(f, Dir.Down); }
  await sleep(1000);
  assert.ok((await b.status()).aFloors.filter((f) => f.stUp.bActive).length + (await b.status()).aFloors.filter((f) => f.stDown.bActive).length >= 20);
  await plc.until(async () => (await b.status()).aFloors.every((f) => !f.stUp.bActive && !f.stDown.bActive), 240000, 'all served');
  const s = await b.status();
  const served = (await plc.read('MAIN.fbLog.nCount')) - since;
  report(t, `longest execution ${r3(s.fExecTimeMax)} ms, ${served} events, overruns ${s.nOverruns}, car numbers used ${CARS}`);
  assert.ok(s.fExecTimeMax < 2);
});
