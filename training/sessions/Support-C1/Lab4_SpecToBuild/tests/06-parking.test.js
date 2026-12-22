// Phase 6: idle parking (acceptance 5) and the state after a PLC restart.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openBuilding, Ev, Dir, State, H, CARS, sleep, r3, report } from './lib/plc.js';
import { parking } from './lib/model.js';

let plc; let b;
before(async () => { ({ plc, b } = await openBuilding()); });
after(async () => {
  const v = await b.violations();
  await b.leave(); await plc.close();
  assert.deepEqual(v, [0, 0, 0, 0, 0], 'safety monitor counters');
});

/** Waits until the given cars are idle, planned and standing at their parking floors. */
const parked = (cars, timeoutMs = 60000) => plc.until(async () => {
  const s = await b.status();
  return cars.every((n) => { const c = s.aCars[n - 1]; return c.bIdle && c.nParkFloor > 0 && c.eState === State.Waiting && c.nFloor === c.nParkFloor; }) && s;
}, timeoutMs, 'cars parked');
const floors = (s, cars) => cars.map((n) => s.aCars[n - 1].nFloor).sort((x, y) => x - y);

for (const n of [4, 3, 2, 1]) {
  test(`${n} idle car(s) park at the floors of the full search`, async (t) => {
    await b.reset([1, 1, 1, 1], { parking: true });
    for (let i = n + 1; i <= CARS; i++) await b.set(i, 'bOutOfService', true);
    await sleep(1000);
    const cars = [1, 2, 3, 4].slice(0, n);
    const s = await parked(cars);
    const best = parking(n);
    report(t, `floors ${floors(s, cars).join(', ')}, expected ${best.floors.join(', ')} (weighted time ${r3(best.cost)} s)`);
    assert.deepEqual(floors(s, cars), best.floors);
    assert.ok(!floors(s, cars).includes(15));
    if (n === 4) {
      const mark = await plc.mark();
      await sleep(15000);
      assert.equal((await plc.events(mark, { eCode: Ev.Departed })).length, 0, 'nothing moves once parked');
      assert.equal((await plc.events(mark, { eCode: Ev.DoorOpening })).length, 0, 'doors stay closed');
    }
  });
}

test('one busy car: the other three redistribute', async (t) => {
  const start = parking(4).floors;
  await b.reset(start, { parking: true });
  await parked([1, 2, 3, 4]);
  await b.set(4, 'bOutOfService', false);
  const since = await plc.mark();
  await b.pressCar(1, 8);
  await plc.until(async () => (await plc.events(since, { eCode: Ev.ParkingPlanned })).length === 3, 3000, 'new plan');
  await sleep(150); // the status shows the new floors one cycle after the event
  const s = await parked([2, 3, 4]);
  report(t, `car 1 busy, others at ${floors(s, [2, 3, 4]).join(', ')}, expected ${parking(3).floors.join(', ')}`);
  assert.deepEqual(floors(s, [2, 3, 4]), parking(3).floors);
});

test('floor 2 closed: parking stops favouring it', async (t) => {
  for (const n of [4, 3, 2, 1]) {
    if (parking(n, true).floors.join() === parking(n, false).floors.join()) continue;
    await b.reset([1, 1, 1, 1], { parking: true });
    for (let i = n + 1; i <= CARS; i++) await b.set(i, 'bOutOfService', true);
    const cars = [1, 2, 3, 4].slice(0, n);
    await sleep(1000);
    const open = floors(await parked(cars), cars);
    await b.op('fClockTime', 82800); await b.op('bSetClock', true); // 23:00
    await sleep(1500);
    const closed = floors(await parked(cars), cars);
    report(t, `${n} idle: open ${open.join(', ')}, closed ${closed.join(', ')}`);
    assert.deepEqual(open, parking(n, true).floors);
    assert.deepEqual(closed, parking(n, false).floors);
  }
});

test('a hall call takes over a parking trip without a stop at the parking floor', async (t) => {
  await b.reset([1, 1, 1, 1]);
  await plc.until(async () => (await b.status()).aCars.every((c) => c.bIdle), 20000, 'all idle'); // one plan for all four
  await sleep(1000);
  const since = await plc.mark();
  await plc.write('GVL_Test.bNoParking', false);
  const trips = await plc.until(async () => { const e = await plc.events(since, { eCode: Ev.ParkingTrip }); return e.length >= 3 && e; }, 30000, 'parking trips');
  const top = trips.sort((x, y) => y.nFloor - x.nFloor)[0];
  await plc.until(async () => (await b.car(top.nCar)).fPosition > 7 * H, 20000);
  await b.pressHall(14, Dir.Down);
  const served = await plc.waitEvent(since, { eCode: Ev.HallCallServed, nFloor: 14 }, 40000);
  const stops = (await plc.events(since, { nCar: served.nCar })).filter((e) => e.eCode === Ev.Arrived);
  report(t, `car ${served.nCar} was on its way to ${top.nFloor}, stops: ${stops.map((e) => e.nFloor).join(', ')}`);
  assert.equal(served.nCar, top.nCar);
  assert.deepEqual(stops.map((e) => e.nFloor), [14]);
});

test('after a PLC restart: stopped, closed, at the parking floors, no calls', async (t) => {
  await b.reset([7, 7, 7, 7]);
  await b.pressCar(1, 12); await b.pressHall(3, Dir.Up);
  await sleep(2000);
  await plc.client.resetPlc(); await sleep(500); await plc.client.startPlc();
  const s = await plc.until(async () => { try { const x = await b.status(); return x.bReady && x; } catch { return false; } }, 15000, 'PLC ready');
  const at = floors(s, [1, 2, 3, 4]);
  report(t, `ready ${r3(s.fTime)} s after the start, cars at ${at.join(', ')}`);
  assert.deepEqual(at, parking(4).floors);
  assert.ok(s.aCars.every((c) => c.eState === State.Waiting && c.fVelocity === 0 && c.fDoorOpening === 0 && c.abCalls.every((x) => !x)));
  assert.ok(s.aFloors.every((f) => !f.stUp.bActive && !f.stDown.bActive));
  const mark = await plc.mark();
  await sleep(15000);
  assert.equal((await plc.events(mark, { eCode: Ev.Departed })).length, 0, 'the cars stay where they are');
});
