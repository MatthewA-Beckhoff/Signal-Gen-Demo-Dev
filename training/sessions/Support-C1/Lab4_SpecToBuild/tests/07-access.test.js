// Phase 7: penthouse access, floor 2 hours and the building clock (acceptance 6 and 7).
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { openBuilding, Ev, Dir, Refusal, H, sleep, r3, report, travelTime } from './lib/plc.js';

let plc; let b;
before(async () => { ({ plc, b } = await openBuilding()); });
after(async () => {
  const v = await b.violations();
  await b.leave(); await plc.close();
  assert.deepEqual(v, [0, 0, 0, 0, 0], 'safety monitor counters');
});
beforeEach(async () => { await b.reset([12, 12, 2, 2]); });

async function press(car, floor) {
  const since = await plc.mark();
  await b.pressCar(car, floor);
  const e = await plc.until(async () => (await plc.events(since, { nCar: car, nFloor: floor })).find((x) => x.eCode === Ev.CarCallAccepted || x.eCode === Ev.CarCallRefused), 2000, 'answer');
  return e.eCode === Ev.CarCallAccepted ? 'accepted' : Object.keys(Refusal).find((k) => Refusal[k] === e.fValue);
}
const setClock = async (hours) => { await b.op('fClockTime', hours * 3600); await b.op('bSetClock', true); await sleep(60); };
async function setHours(opens, closes) {
  await plc.write('GVL_Hmi.stRequested.fPoolOpens', opens * 3600);
  await plc.write('GVL_Hmi.stRequested.fPoolCloses', closes * 3600);
  await b.op('bApplySettings', true);
  await plc.until(async () => { const p = (await b.status()).stParameters; return p.fPoolOpens === opens * 3600 && p.fPoolCloses === closes * 3600; }, 2000, 'hours');
}

test('PH: refused, accepted once with a credential, refused on the next trip (acceptance 6)', async (t) => {
  const first = await press(1, 15);
  assert.equal(first, 'NotAuthorized');
  const c = await b.car(1);
  assert.equal(c.eCallRefusal, Refusal.NotAuthorized); assert.equal(c.nRefusedFloor, 15);

  const since = await plc.mark();
  await b.credential(1); await sleep(60);
  const left = (await b.car(1)).fAuthorized;
  assert.ok(left > 9.5 && left <= 10);
  const other = await press(2, 15);
  assert.equal(other, 'NotAuthorized', 'a credential in car A does not unlock car B');
  const second = await press(1, 15);
  assert.equal(second, 'accepted');
  assert.equal((await b.car(1)).fAuthorized, 0, 'covers one trip');
  await plc.waitEvent(since, { eCode: Ev.CarCallServed, nCar: 1, nFloor: 15 }, 30000);
  await sleep(100);
  const third = await press(1, 15);
  assert.equal(third, 'NotAuthorized');
  report(t, `without: ${first}; car B: ${other}; with credential: ${second}; next trip: ${third}`);
});

test('PH authorization ends after 10 s', async (t) => {
  const since = await plc.mark();
  await b.credential(1);
  const shown = await plc.waitEvent(since, { eCode: Ev.Credential });
  await plc.until(async () => (await b.car(1)).fAuthorized === 0 && (await plc.time()) > shown.fTime + 1, 15000, 'expiry');
  const time = (await plc.time()) - shown.fTime;
  assert.equal(await press(1, 15), 'NotAuthorized');
  report(t, `expired after ${r3(time)} s`);
  assert.ok(Math.abs(time - 10) < 0.15);
});

test('the penthouse hall button always works', async () => {
  const since = await plc.mark();
  await b.pressHall(15, Dir.Down);
  await plc.waitEvent(since, { eCode: Ev.HallCallServed, nFloor: 15 }, 30000);
});

test('floor 2 closed: car call refused, hall call served, earlier call completed (acceptance 7)', async (t) => {
  await setClock(21.9); // 21:54
  const since = await plc.mark();
  assert.equal(await press(1, 2), 'accepted');
  await setClock(23);
  assert.equal((await b.status()).bPoolOpen, false);
  const refused = await press(2, 2);
  assert.equal(refused, 'FloorClosed');
  const early = await plc.waitEvent(since, { eCode: Ev.CarCallServed, nCar: 1, nFloor: 2 }, 40000);
  await b.reset([12, 12, 9, 9]); await setClock(23);
  const mark = await plc.mark();
  await b.pressHall(2, Dir.Up);
  const hall = await plc.waitEvent(mark, { eCode: Ev.HallCallServed, nFloor: 2 }, 40000);
  report(t, `car call at 23:00 ${refused}; call from 21:54 served by car ${early.nCar}; hall call at 23:00 served by car ${hall.nCar}`);
  await setClock(12);
  assert.equal(await press(2, 2), 'accepted');
});

test('opening hours: limits, past midnight, always open', async (t) => {
  const open = async (h) => { await setClock(h); return (await b.status()).bPoolOpen; };
  const read = async (list) => { const r = []; for (const h of list) r.push(await open(h)); return r; };
  assert.deepEqual(await read([5.99, 6, 21.99, 22]), [false, true, true, false]);
  await setHours(22, 6);
  assert.deepEqual(await read([21.99, 22, 0, 5.99, 6, 12]), [false, true, true, true, false, false]);
  await setHours(8, 8);
  assert.deepEqual(await read([0, 8, 20]), [true, true, true]);
  await setHours(6, 22);
  report(t, '06-22, 22-06 and equal times checked at their limits');
});

test('clock speed 3600 runs the clock, not the cars', async (t) => {
  await b.reset([4, 12, 2, 2]);
  await setClock(8);
  await b.op('fClockSpeed', 3600); await b.op('bClockPaused', false);
  const s0 = await b.status();
  const since = await plc.mark();
  await b.pressCar(1, 10);
  const arrived = await plc.waitEvent(since, { eCode: Ev.Arrived, nCar: 1 }, 30000);
  const s1 = await b.status();
  await b.op('bClockPaused', true); await b.op('fClockSpeed', 1);
  const departed = (await plc.events(since, { eCode: Ev.Departed, nCar: 1 }))[0];
  const trip = arrived.fTime - departed.fTime; const speed = (s1.fClock - s0.fClock) / (s1.fTime - s0.fTime);
  report(t, `trip ${r3(trip)} s, formula ${r3(travelTime(6 * H))} s; clock ran at ${r3(speed)}`);
  assert.ok(Math.abs(trip - travelTime(6 * H)) < 0.05);
  assert.ok(Math.abs(speed - 3600) < 5);
  await sleep(100);
  const p0 = (await b.status()).fClock; await sleep(500);
  assert.equal((await b.status()).fClock, p0, 'paused');
});
