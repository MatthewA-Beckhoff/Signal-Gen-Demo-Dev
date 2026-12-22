// Phase 8: faults, fire recall, overload, out of service and their priority (acceptance 8, 9, 10).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openBuilding, Ev, Dir, Mode, State, Refusal, H, sleep, r3, report } from './lib/plc.js';

let plc; let b;
before(async () => { ({ plc, b } = await openBuilding()); });
after(async () => {
  const v = await b.violations();
  await b.leave(); await plc.close();
  assert.deepEqual(v, [0, 0, 0, 0, 0], 'safety monitor counters');
});

const alarm = async (on, floor = 5) => { await b.op('nAlarmFloor', floor); await b.op('bFireAlarm', on); await sleep(60); };
const passing = (car, floor) => plc.until(async () => (await b.car(car)).fPosition > (floor - 1) * H, 30000, `car ${car} passing ${floor}`);

test('fault during a trip: hall calls reassigned within 1 s and served (acceptance 8)', async (t) => {
  await b.reset([1, 3, 3, 3]); await b.onlyCar(1);
  const since = await plc.mark();
  await b.pressHall(12, Dir.Down); await b.pressHall(9, Dir.Up); await b.pressCar(1, 14);
  await passing(1, 4.4); // stops well between two floors, so the recovery trip is long enough to measure
  for (const i of [2, 3, 4]) await b.set(i, 'fManualLoad', 0);
  const mark = await plc.mark();
  await b.set(1, 'bFault', true);
  const fault = await plc.waitEvent(mark, { eCode: Ev.ModeChanged, nCar: 1, fValue: Mode.Fault }, 2000);
  await sleep(1000);
  const moved = (await plc.events(mark, { eCode: Ev.HallCallAssigned })).filter((e) => e.nCar !== 1);
  assert.deepEqual([...new Set(moved.map((e) => e.nFloor))].sort((x, y) => x - y), [9, 12]);
  const delays = [9, 12].map((f) => moved.find((e) => e.nFloor === f).fTime - fault.fTime);
  for (const f of [9, 12]) assert.notEqual((await plc.waitEvent(mark, { eCode: Ev.HallCallServed, nFloor: f }, 90000)).nCar, 1);
  const stranded = await b.car(1);
  report(t, `reassigned after ${delays.map((d) => r3(d)).join(' and ')} s, both served; car stopped at ${r3(stranded.fPosition)} m`);
  assert.ok(delays.every((d) => d < 1));
  assert.equal(stranded.fVelocity, 0); assert.equal(stranded.fDoorOpening, 0);

  const reset = await plc.mark();
  const nearest = Math.round(stranded.fPosition / H) + 1;
  await b.set(1, 'bFaultReset', true);
  let top = 0;
  const arrived = await plc.until(async () => { top = Math.max(top, Math.abs((await b.car(1)).fVelocity)); return (await plc.events(reset, { eCode: Ev.Arrived, nCar: 1 }))[0]; }, 20000, 'recovery trip');
  await plc.waitEvent(reset, { eCode: Ev.DoorOpen, nCar: 1 });
  assert.equal(arrived.nFloor, nearest);
  assert.ok(top <= 0.5 + 1e-9 && top > 0.1);
  assert.ok((await b.car(1)).abCalls.every((c) => !c), 'car calls cleared');
  await plc.waitEvent(reset, { eCode: Ev.ModeChanged, nCar: 1, fValue: Mode.Normal }, 10000);
  report(t, `recovery at ${r3(top)} m/s to floor ${arrived.nFloor}, doors opened, calls cleared`);
  assert.equal(since > 0, true);
});

test('recovery near PH goes to floor 14; a car already level at PH opens there (P2)', async (t) => {
  // At full speed the car needs 3.125 m to stop, so this fault leaves it between 14 and PH, closer to PH.
  await b.reset([10, 3, 3, 3]);
  await b.credential(1); await sleep(60); await b.pressCar(1, 15);
  await plc.until(async () => (await b.car(1)).fPosition > 12.75 * H, 30000);
  await b.set(1, 'bFault', true); await sleep(100);
  await plc.until(async () => (await b.car(1)).fVelocity === 0, 10000);
  const at = (await b.car(1)).fPosition;
  assert.ok(at > 13.5 * H && at < 13.95 * H, `nearest floor is PH (${r3(at / H + 1)})`);
  let since = await plc.mark();
  await b.set(1, 'bFaultReset', true);
  const arrived = await plc.waitEvent(since, { eCode: Ev.Arrived, nCar: 1 }, 20000);
  assert.equal(arrived.nFloor, 14);
  await plc.waitEvent(since, { eCode: Ev.DoorOpen, nCar: 1, nFloor: 14 }, 5000);

  // Fault while already braking for PH: the emergency stop ends level at PH.
  await b.reset([10, 3, 3, 3]);
  await b.credential(1); await sleep(60); await b.pressCar(1, 15);
  await plc.until(async () => (await b.car(1)).fPosition > 13.3 * H, 30000);
  await b.set(1, 'bFault', true); await sleep(100);
  await plc.until(async () => (await b.car(1)).fVelocity === 0, 10000);
  assert.equal((await b.car(1)).fDoorOpening, 0, 'doors stay closed during the fault');
  since = await plc.mark();
  await b.set(1, 'bFaultReset', true);
  await plc.waitEvent(since, { eCode: Ev.DoorOpen, nCar: 1, nFloor: 15 }, 5000);
  assert.equal((await plc.events(since, { eCode: Ev.Departed, nCar: 1 })).length, 0);
  report(t, `stopped at ${r3(at / H + 1)} floors, recovered to floor ${arrived.nFloor}; level at PH: opened there`);
});

test('fault with open doors: the doors stay where they are', async () => {
  await b.reset([4, 3, 3, 3]);
  await b.pressCar(1, 4);
  await plc.until(async () => (await b.car(1)).fDoorOpening >= 1, 6000);
  await b.set(1, 'bFault', true);
  await sleep(8000);
  const c = await b.car(1);
  assert.equal(c.eMode, Mode.Fault); assert.ok(c.fDoorOpening >= 1);
});

const held = (floor, cars, timeoutMs = 60000) => plc.until(async () => {
  const s = await b.status();
  return cars.every((n) => { const c = s.aCars[n - 1]; return c.nFloor === floor && c.eState === State.Stopped && c.fDoorOpening >= 1; }) && s;
}, timeoutMs, `cars at floor ${floor} with open doors`);

test('fire recall: idle, moving toward, moving away, doors open (acceptance 9)', async (t) => {
  await b.reset([5, 13, 4, 8]);
  const since = await plc.mark();
  await b.pressCar(4, 8);                                  // car 4: doors open
  await plc.until(async () => (await b.car(4)).fDoorOpening >= 1, 8000);
  await b.pressCar(2, 6); await b.pressCar(2, 3);          // car 2: moving toward floor 1
  await b.pressCar(3, 12);                                 // car 3: moving away
  await plc.until(async () => Math.abs((await b.car(3)).fVelocity) > 2.4 && Math.abs((await b.car(2)).fVelocity) > 2.4, 10000);
  const before3 = (await b.car(3)).fPosition;
  const mark = await plc.mark();
  await b.pressHall(7, Dir.Up);
  await alarm(true, 5);
  const s = await held(1, [1, 2, 3, 4]);
  const e = await plc.events(mark);
  for (const n of [1, 2, 4]) assert.deepEqual(e.filter((x) => x.nCar === n && (x.eCode === Ev.Arrived || x.eCode === Ev.Stopping)).map((x) => x.nFloor), [1], `car ${n} travels nonstop`);
  const stops3 = e.filter((x) => x.nCar === 3 && x.eCode === Ev.Arrived).map((x) => x.nFloor);
  assert.equal(stops3.length, 2); assert.equal(stops3[1], 1);
  assert.ok((stops3[0] - 1) * H >= before3 && (stops3[0] - 1) * H - before3 < 3.2 * 3, 'stops at the next possible floor');
  assert.deepEqual(e.filter((x) => x.nCar === 3 && x.eCode === Ev.DoorOpening).map((x) => x.nFloor), [1], 'doors stay closed at the turning point');
  assert.ok(s.aFloors.every((f) => !f.stUp.bActive && !f.stDown.bActive), 'calls cancelled');
  assert.ok(s.aCars.every((c) => c.abCalls.every((x) => !x) && c.eMode === Mode.FireRecall));
  report(t, `all at floor 1 after ${r3(Math.max(...e.filter((x) => x.eCode === Ev.DoorOpen).map((x) => x.fTime)) - e.find((x) => x.eCode === Ev.RecallStarted).fTime)} s; car 3 turned at floor ${stops3[0]} with closed doors`);

  // Held until reset
  const hold = await plc.mark();
  await b.pressClose(1); await b.pressCar(2, 9); await b.pressHall(4, Dir.Up); await sleep(12000);
  const s2 = await held(1, [1, 2, 3, 4], 100);
  assert.equal((await plc.events(hold, { eCode: Ev.DoorClosing })).length, 0);
  assert.equal((await plc.events(hold, { eCode: Ev.CloseRefused, nCar: 1 }))[0].fValue, Refusal.FireRecall);
  assert.equal((await plc.events(hold, { eCode: Ev.CarCallRefused, nCar: 2 }))[0].fValue, Refusal.FireRecall);
  assert.equal((await plc.events(hold, { eCode: Ev.HallCallRefused })).length, 1);
  assert.ok(s2.bFireRecall);

  await b.op('bRecallReset', true); await sleep(60);
  let x = await b.status();
  assert.equal(x.bFireRecall, true); assert.equal(x.eRecallRefusal, Refusal.AlarmActive);
  await alarm(false); await sleep(500);
  assert.equal((await b.status()).bFireRecall, true, 'recall never ends by itself');
  await b.op('bRecallReset', true); await sleep(60);
  x = await b.status();
  assert.equal(x.bFireRecall, false);
  assert.ok(x.aCars.every((c) => c.eMode === Mode.Normal));
  report(t, 'close button, car and hall calls refused; reset refused while the alarm was active');
  assert.ok(since > 0);
});

test('fire recall: alarm on floor 1 sends the cars to floor 3; out of service and overloaded cars', async (t) => {
  await b.reset([6, 10, 12, 1]);
  await b.set(2, 'bOutOfService', true);
  await plc.waitEvent(0, { eCode: Ev.ModeChanged, nCar: 2, fValue: Mode.OutOfService }, 2000);
  await b.pressCar(3, 12);
  await plc.until(async () => (await b.car(3)).fDoorOpening >= 1, 8000);
  await b.set(3, 'fManualLoad', 1200); await sleep(60);
  await alarm(true, 1);
  const s = await held(3, [1, 2, 4]);
  assert.equal(s.nRecallFloor, 3);
  await sleep(8000);
  const c = await b.car(3);
  assert.equal(c.nFloor, 12); assert.ok(c.fDoorOpening >= 1, 'the overloaded car stays with open doors');
  await b.set(3, 'fManualLoad', 0);
  await held(3, [1, 2, 3, 4]);
  report(t, 'cars 1, 2 (out of service) and 4 at floor 3; overloaded car 3 stayed at 12 and followed when the load was removed');
  // The alarm floor may change, the recall floor stays (one decision per recall).
  await b.op('nAlarmFloor', 7); await sleep(60);
  assert.equal((await b.status()).nRecallFloor, 3);
  await alarm(false);
});

test('overload: doors stay open, buzzer, no departure; recovers by itself (acceptance 10)', async (t) => {
  await b.reset([4, 12, 12, 12]);
  const since = await plc.mark();
  await b.pressCar(1, 4); await b.pressCar(1, 9);
  await plc.until(async () => (await b.car(1)).fDoorOpening >= 1, 8000);
  await b.set(1, 'fManualLoad', 1151);
  await sleep(12000);
  let c = await b.car(1);
  assert.equal(c.eMode, Mode.Overload); assert.equal(c.bBuzzer, true); assert.ok(c.fDoorOpening >= 1);
  assert.equal((await plc.events(since, { eCode: Ev.Departed, nCar: 1 })).length, 0);
  await b.pressClose(1); await sleep(60);
  assert.equal((await b.car(1)).eDoorRefusal, Refusal.Overload);
  const mark = await plc.mark();
  await b.set(1, 'fManualLoad', 1150);
  await plc.waitEvent(mark, { eCode: Ev.CarCallServed, nCar: 1, nFloor: 9 }, 30000);
  c = await b.car(1);
  assert.equal(c.eMode, Mode.Normal); assert.equal(c.bBuzzer, false);
  report(t, '1151 kg: held for 12 s with buzzer, close button refused; 1150 kg: continued to floor 9');
});

test('out of service: car calls first, then one door cycle, then it stays (acceptance 10)', async (t) => {
  await b.reset([4, 8, 8, 8]); await b.onlyCar(1);
  const since = await plc.mark();
  await b.pressCar(1, 7); await b.pressCar(1, 10); await b.pressHall(12, Dir.Down);
  await plc.waitEvent(since, { eCode: Ev.HallCallAssigned, nCar: 1, nFloor: 12 }, 2000);
  await passing(1, 4.2);
  await b.set(2, 'fManualLoad', 0);
  const mark = await plc.mark();
  await b.set(1, 'bOutOfService', true);
  const moved = await plc.waitEvent(mark, { eCode: Ev.HallCallAssigned, nCar: 2, nFloor: 12 }, 2000);
  const mode = await plc.waitEvent(mark, { eCode: Ev.ModeChanged, nCar: 1 }, 2000);
  assert.ok(moved.fTime - mode.fTime < 0.1);
  await plc.waitEvent(mark, { eCode: Ev.CarCallServed, nCar: 1, nFloor: 10 }, 60000);
  await plc.waitEvent(mark, { eCode: Ev.DoorClosed, nCar: 1, nFloor: 10 }, 20000); // the event, because the doors still show closed in the cycle that starts the stop
  await b.pressCar(1, 3); await sleep(3000);
  const c = await b.car(1);
  assert.equal(c.nFloor, 10); assert.equal(c.fDoorOpening, 0);
  assert.equal((await plc.events(mark, { eCode: Ev.CarCallRefused, nCar: 1 }))[0].fValue, Refusal.OutOfService);
  const stops = (await plc.events(since, { eCode: Ev.Arrived, nCar: 1 })).map((e) => e.nFloor);
  assert.deepEqual(stops, [7, 10]);
  report(t, `hall call reassigned after ${r3(moved.fTime - mode.fTime)} s, stops ${stops.join(', ')}, then closed and stayed`);
  // Idle car: one door cycle where it is
  const m2 = await plc.mark();
  await b.set(3, 'bOutOfService', true);
  await plc.waitEvent(m2, { eCode: Ev.DoorOpen, nCar: 3, nFloor: 8 }, 8000);
  await plc.waitEvent(m2, { eCode: Ev.DoorClosed, nCar: 3, nFloor: 8 }, 15000);
  await b.set(1, 'bOutOfService', false);
  await plc.until(async () => (await b.car(1)).eMode === Mode.Normal, 1000, 'back in service');
});

test('obstruction in a real car: reopen, nudge after 20 s, never closed while blocked (acceptance 10)', async (t) => {
  await b.reset([4, 12, 12, 12]);
  const since = await plc.mark();
  await b.pressCar(1, 4);
  const closing = await plc.waitEvent(since, { eCode: Ev.DoorClosing, nCar: 1 }, 20000);
  await sleep(500);
  await b.set(1, 'bObstruction', true);
  const reopened = await plc.waitEvent(since, { eCode: Ev.DoorReopened, nCar: 1 }, 4000);
  const nudge = await plc.waitEvent(since, { eCode: Ev.DoorNudging, nCar: 1 }, 40000);
  await sleep(200);
  assert.equal((await b.car(1)).bBuzzer, true);
  await sleep(10000);
  assert.ok((await b.car(1)).fDoorOpening > 0);
  assert.equal((await plc.events(since, { eCode: Ev.DoorClosed, nCar: 1 })).length, 0);
  await b.set(1, 'bObstruction', false);
  await plc.waitEvent(since, { eCode: Ev.DoorClosed, nCar: 1 }, 20000);
  report(t, `reopened ${r3(reopened.fTime - closing.fTime)} s after closing started, nudging ${r3(nudge.fTime - reopened.fTime)} s after reopening`);
});

test('every pair of conditions follows the priority', async (t) => {
  const on = {
    fault: () => b.set(1, 'bFault', true), recall: () => alarm(true, 5),
    overload: () => b.set(1, 'fManualLoad', 1200), service: () => b.set(1, 'bOutOfService', true),
  };
  const off = {
    fault: () => b.set(1, 'bFaultReset', true), recall: async () => { await alarm(false); await b.op('bRecallReset', true); },
    overload: () => b.set(1, 'fManualLoad', 0), service: () => b.set(1, 'bOutOfService', false),
  };
  const mode = { fault: Mode.Fault, recall: Mode.FireRecall, overload: Mode.Overload, service: Mode.OutOfService };
  const order = ['fault', 'recall', 'overload', 'service'];
  for (let hi = 0; hi < 4; hi++) {
    for (let lo = hi + 1; lo < 4; lo++) {
      for (const first of [hi, lo]) {
        const [h, l] = [order[hi], order[lo]];
        await b.reset([1, 12, 12, 12]);
        await on[order[first]](); await sleep(60);
        await on[first === hi ? l : h](); await sleep(60);
        assert.equal((await b.car(1)).eMode, mode[h], `${h} wins over ${l}`);
        await off[h]();
        await plc.until(async () => (await b.car(1)).eMode === mode[l], 10000, `${l} remains after ${h}`);
        await off[l]();
      }
    }
  }
  report(t, '6 pairs in both orders');
});
