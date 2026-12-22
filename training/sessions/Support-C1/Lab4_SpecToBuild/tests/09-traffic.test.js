// Phase 9: floor 13, statistics and simulated passengers (acceptance 12).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openBuilding, Ev, Dir, State, Mode, sleep, r3, report } from './lib/plc.js';

let plc; let b;
before(async () => { ({ plc, b } = await openBuilding()); });
after(async () => {
  const v = await b.violations();
  await b.leave(); await plc.close();
  assert.deepEqual(v, [0, 0, 0, 0, 0], 'safety monitor counters');
});

/** Door times of one stop of car 1 at a floor, closed early with the button. */
async function stopAt(floor, kind = 'car') {
  const since = await plc.mark();
  if (kind === 'car') await b.pressCar(1, floor); else await b.pressHall(floor, Dir.Up);
  await plc.waitEvent(since, { eCode: Ev.DoorOpening, nCar: 1, nFloor: floor }, 40000);
  await b.pressClose(1);
  await plc.waitEvent(since, { eCode: Ev.DoorClosed, nCar: 1, nFloor: floor }, 40000);
  const at = async (c) => (await plc.events(since, { eCode: c, nCar: 1, nFloor: floor }))[0].fTime;
  const [o, f, c, d] = [await at(Ev.DoorOpening), await at(Ev.DoorOpen), await at(Ev.DoorClosing), await at(Ev.DoorClosed)];
  return { opening: f - o, open: c - f, signal: c - o, closing: d - c };
}

test('floor 13: doors take 1 / 0.6 of the normal time, minimum open times hold (acceptance 12)', async (t) => {
  for (const [floor, pranks, factor, kind] of [[13, true, 0.6, 'car'], [13, true, 0.6, 'hall'], [12, true, 1, 'car'], [13, false, 1, 'car']]) {
    await b.reset([11, 2, 2, 2]); await b.onlyCar(1);
    await b.op('bPranks', pranks); await sleep(60);
    const s = await stopAt(floor, kind);
    report(t, `floor ${floor}, pranks ${pranks ? 'on' : 'off'}, ${kind} call: opening ${r3(s.opening)} s, open ${r3(s.open)} s, signal to closing ${r3(s.signal)} s, closing ${r3(s.closing)} s`);
    assert.ok(Math.abs(s.opening - 2.5 / factor) < 0.05);
    assert.ok(Math.abs(s.closing - 3 / factor) < 0.05);
    assert.ok(s.open >= 3 - 0.001);
    if (kind === 'hall') assert.ok(s.signal >= 6.6 - 0.001);
  }
});

test('pranks: messages and flicker below 3 flashes/s; the switch and fire recall end them at once', async (t) => {
  for (const ending of ['switch', 'recall']) {
    await b.reset([13, 2, 2, 2]);
    await b.op('bPranks', true); await sleep(60);
    await b.pressCar(1, 13);
    let flashes = 0; let last = false; const messages = new Set(); const t0 = await plc.time();
    while ((await plc.time()) < t0 + 5) { const c = await b.car(1); if (c.bFlicker && !last) flashes++; last = c.bFlicker; if (c.nPrank) messages.add(c.nPrank); }
    assert.ok(messages.size > 0); assert.ok(flashes > 0 && flashes / 5 < 3);
    if (ending === 'switch') await b.op('bPranks', false); else await b.op('bFireAlarm', true);
    await sleep(40);
    const s = await b.status();
    report(t, `${flashes} flashes in 5 s, messages ${[...messages].join(', ')}; ended by ${ending}`);
    assert.equal(s.bTheme, false); assert.equal(s.aCars[0].nPrank, 0); assert.equal(s.aCars[0].bFlicker, false);
    if (ending === 'recall') assert.equal(s.bPranks, true);
  }
});

/** Runs traffic and collects every event, reading often enough that none is lost. */
async function run(seconds, rate, onTick = async () => {}) {
  const all = []; let mark = await plc.mark();
  const collect = async () => { const e = await plc.events(mark); if (e.length) { all.push(...e); mark = e.at(-1).nNumber; } };
  await b.op('fTrafficRate', rate); await b.op('bTraffic', true);
  const end = Date.now() + seconds * 1000;
  while (Date.now() < end) { await collect(); await onTick(); await sleep(400); }
  await b.op('bTraffic', false);
  const s = await plc.until(async () => {
    await collect();
    const x = await b.status();
    return x.nWaiting === 0 && x.nRiding === 0 && x.aCars.every((c) => c.eState === State.Waiting) && x;
  }, 300000, 'every passenger at the destination');
  await collect();
  return { all, s };
}

test('5 minutes of heavy traffic: nobody stranded, statistics match the event log', async (t) => {
  await b.reset([1, 5, 9, 14]);
  await b.op('bPranks', true);
  await b.op('bResetStatistics', true); await sleep(60);
  const zero = (await b.status()).stStatistics;
  assert.equal(zero.nHallServed, 0); assert.deepEqual(zero.anTrips, [0, 0, 0, 0]);
  const created0 = await plc.read('MAIN.fbTraffic.nCreated'); const served0 = await plc.read('MAIN.fbTraffic.nServed');
  const { all, s } = await run(300, 20);
  const created = (await plc.read('MAIN.fbTraffic.nCreated')) - created0; const servedP = (await plc.read('MAIN.fbTraffic.nServed')) - served0;

  // Statistics from the log
  const pressed = new Map(); const waits = [];
  for (const e of all) {
    const key = `${e.nFloor}/${e.fValue}`;
    if (e.eCode === Ev.HallCallAccepted) pressed.set(key, e.fTime);
    if (e.eCode === Ev.HallCallServed) { waits.push(e.fTime - pressed.get(key)); pressed.delete(key); }
  }
  const average = waits.reduce((x, y) => x + y, 0) / waits.length;
  const st = s.stStatistics;
  report(t, `${created} passengers, ${servedP} arrived; hall calls ${waits.length}, average wait ${r3(average)} s, longest ${r3(Math.max(...waits))} s; trips ${st.anTrips.join(' ')}; longest execution ${r3(s.fExecTimeMax)} ms`);
  assert.ok(created > 60); assert.equal(servedP, created);
  assert.equal(pressed.size, 0);
  assert.equal(st.nHallServed, waits.length);
  assert.equal(st.nCarServed, all.filter((e) => e.eCode === Ev.CarCallServed).length);
  assert.ok(Math.abs(st.fAverageWait - average) < 0.05);
  assert.ok(Math.abs(st.fLongestWait - Math.max(...waits)) < 0.05);
  assert.deepEqual(st.anTrips, [1, 2, 3, 4].map((n) => all.filter((e) => e.eCode === Ev.Departed && e.nCar === n).length));
  assert.ok(s.aCars.every((c) => c.fLoad === 0), 'loads return to 0');
  assert.deepEqual(s.anViolations, [0, 0, 0, 0, 0]);
});

test('passengers respect penthouse access and floor 2 hours', async (t) => {
  await b.reset([1, 5, 9, 14]);
  await b.op('fClockTime', 82800); await b.op('bSetClock', true); await sleep(60);
  const { all } = await run(120, 30);
  const ph = all.filter((e) => e.eCode === Ev.CarCallAccepted && e.nFloor === 15).length;
  const pool = all.filter((e) => e.eCode === Ev.CarCallAccepted && e.nFloor === 2).length;
  report(t, `${all.filter((e) => e.eCode === Ev.PassengerServed).length} passengers, ${ph} penthouse calls each after a credential, floor 2 calls while closed: ${pool}`);
  assert.equal(pool, 0);
  assert.ok(all.filter((e) => e.eCode === Ev.Credential).length >= ph);
});

test('fire recall with passengers: everybody leaves, traffic continues after the reset', async (t) => {
  await b.reset([1, 5, 9, 14]);
  await b.op('fTrafficRate', 30); await b.op('bTraffic', true);
  await sleep(40000);
  const riding = (await b.status()).nRiding;
  await b.op('nAlarmFloor', 5); await b.op('bFireAlarm', true);
  const s = await plc.until(async () => { const x = await b.status(); return x.nRiding === 0 && x.nWaiting === 0 && x.aCars.every((c) => c.eMode === Mode.FireRecall && c.nFloor === 1 && c.fDoorOpening >= 1) && x; }, 60000, 'everybody out');
  assert.ok(s.aCars.every((c) => c.fLoad === 0));
  await b.op('bFireAlarm', false); await sleep(60); await b.op('bRecallReset', true);
  const since = await plc.mark();
  await plc.waitEvent(since, { eCode: Ev.PassengerServed }, 90000);
  report(t, `${riding} passengers were riding; all left, traffic resumed`);
  await b.op('bTraffic', false);
  await plc.until(async () => { const x = await b.status(); return x.nRiding + x.nWaiting === 0; }, 200000, 'building empty');
});
