// Phase 2: door timing, buttons, obstruction and interlocks on the isolated test bench.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { connect, Ev, sleep, r3, report } from './lib/plc.js';

let plc;
const B = 'GVL_Test.stBench.';
const Door = { Closed: 0, Opening: 1, Open: 2, Closing: 3, Nudging: 4 };
const Refusal = { Obstructed: 5, OpenPressed: 6 };
const TOL = 0.05;        // s, SPEC/PLAN: "within 50 ms"

before(async () => { plc = await connect(); await plc.write('GVL_Test.bEnable', true); });
after(async () => { await settle(); await plc.write('GVL_Test.bEnable', false); await plc.close(); });

async function settle() {
  await plc.write(B + 'bObstruction', false);
  await plc.write(B + 'bOpenHeld', false);
  await plc.until(() => plc.read(B + 'bStandstill'), 30000, 'standstill');
  await sleep(50);
  if ((await plc.read(B + 'nDoorState')) !== Door.Closed) await plc.pulse(B + 'bClose');
  await plc.until(async () => (await plc.read(B + 'nDoorState')) === Door.Closed, 30000, 'doors closed');
}
beforeEach(async () => {
  await settle();
  await plc.write(B + 'fTarget', 0);
  await plc.pulse(B + 'bPlace');
  await sleep(50);
});

/** Starts a stop. kind: 'car' or 'hall'. */
async function arrive(kind) {
  await plc.write(B + 'bCarCall', kind === 'car');
  await plc.write(B + 'bHallCall', kind === 'hall');
  const since = await plc.mark();
  await plc.pulse(B + 'bArrive');
  return since;
}
const ev = (since, code, ms) => plc.waitEvent(since, { eCode: code, nCar: 0 }, ms);

/** Time from the reference point of the stop (doors open for car calls, signal for hall calls) to closing. */
async function waited(since, kind) {
  const closing = await ev(since, Ev.DoorClosing, 30000);
  const ref = await ev(since, kind === 'car' ? Ev.DoorOpen : Ev.ArrivalSignal);
  const open = await ev(since, Ev.DoorOpen);
  return { wait: closing.fTime - ref.fTime, fullyOpen: closing.fTime - open.fTime };
}

test('door travel takes 2.5 s to open and 3.0 s to close', async (t) => {
  const since = await arrive('car');
  const closed = await ev(since, Ev.DoorClosed, 30000);
  const e = await plc.events(since);
  const at = (c) => e.find((x) => x.eCode === c).fTime;
  const opening = at(Ev.DoorOpen) - at(Ev.DoorOpening);
  const closing = closed.fTime - at(Ev.DoorClosing);
  report(t, `opening ${r3(opening)} s, closing ${r3(closing)} s`);
  assert.ok(Math.abs(opening - 2.5) <= TOL);
  assert.ok(Math.abs(closing - 3.0) <= TOL);
});

for (const [kind, normal, minimum] of [['car', 5, 3], ['hall', 9, 6.6]]) {
  test(`${kind} call: normal wait is ${normal} s`, async (t) => {
    const w = await waited(await arrive(kind), kind);
    report(t, `waited ${r3(w.wait)} s`);
    assert.ok(Math.abs(w.wait - normal) <= TOL);
  });

  test(`${kind} call: close pressed at once closes at the minimum of ${minimum} s`, async (t) => {
    const since = await arrive(kind);
    await plc.pulse(B + 'bClose');
    await sleep(60);
    assert.equal(await plc.read(B + 'bCloseLit'), true, 'button lights when accepted');
    const w = await waited(since, kind);
    report(t, `waited ${r3(w.wait)} s, fully open ${r3(w.fullyOpen)} s`);
    assert.ok(w.wait >= minimum - 0.001 && w.wait <= minimum + TOL);
    assert.ok(w.fullyOpen >= 3 - 0.001);
  });

  test(`${kind} call: close pressed after the minimum closes within 50 ms`, async (t) => {
    const since = await arrive(kind);
    const ref = await ev(since, kind === 'car' ? Ev.DoorOpen : Ev.ArrivalSignal);
    await plc.until(async () => (await plc.time()) > ref.fTime + minimum + 0.5, 20000);
    await plc.pulse(B + 'bClose');
    const closing = await ev(since, Ev.DoorClosing);
    const pressed = await ev(since, Ev.CloseAccepted);
    report(t, `closing ${r3((closing.fTime - pressed.fTime) * 1000)} ms after the press, ${r3(closing.fTime - ref.fTime)} s after the reference`);
    assert.ok(closing.fTime - pressed.fTime <= 0.05);
    assert.ok(closing.fTime - ref.fTime < normal);
  });

  test(`${kind} call: open reopens closing doors`, async () => {
    const since = await arrive(kind);
    await plc.pulse(B + 'bClose');
    await ev(since, Ev.DoorClosing);
    await sleep(700);
    const mark = await plc.mark();
    await plc.write(B + 'bOpenHeld', true);
    await ev(mark, Ev.DoorReopened, 2000);
    await plc.write(B + 'bOpenHeld', false);
    await ev(mark, Ev.DoorOpen, 5000);
  });

  test(`${kind} call: open cancels a remembered close`, async (t) => {
    const since = await arrive(kind);
    await plc.pulse(B + 'bClose');
    await sleep(100);
    await plc.write(B + 'bOpenHeld', true);
    await sleep(100);
    assert.equal(await plc.read(B + 'bCloseLit'), false);
    await plc.pulse(B + 'bClose');
    await sleep(60);
    assert.equal(await plc.read(B + 'nRefusal'), Refusal.OpenPressed, 'close is refused while open is pressed');
    await plc.write(B + 'bOpenHeld', false);
    const w = await waited(since, kind);
    report(t, `waited ${r3(w.wait)} s`);
    assert.ok(w.wait >= normal - 0.001, 'full normal wait after the cancelled close');
  });
}

test('a held open button keeps the doors open and lets go 2 s after the last sign of life', async (t) => {
  const since = await arrive('car');
  await plc.write(B + 'bOpenHeld', true);
  let alive = 0; const t0 = Date.now();
  while (Date.now() - t0 < 12000) { await plc.write(B + 'nOpenAlive', ++alive); await sleep(400); }
  assert.equal(await plc.read(B + 'nDoorState'), Door.Open, 'open far beyond the normal wait');
  await plc.write(B + 'nOpenAlive', ++alive);
  const last = await plc.time();
  const closing = await ev(since, Ev.DoorClosing, 10000);
  report(t, `released ${r3(closing.fTime - last)} s after the last sign of life`);
  assert.ok(Math.abs(closing.fTime - last - 2) <= 0.1);
});

test('obstruction: reopen, nudge after 20 s, retry every 2 s, never closed while blocked', async (t) => {
  const since = await arrive('car');
  await ev(since, Ev.DoorClosing);
  await sleep(500);
  const mark = await plc.mark();
  await plc.write(B + 'bObstruction', true);
  const reopened = await ev(mark, Ev.DoorReopened, 2000);
  await ev(mark, Ev.DoorOpen, 5000);
  await plc.pulse(B + 'bClose');
  await sleep(60);
  assert.equal(await plc.read(B + 'nRefusal'), Refusal.Obstructed, 'close is refused while obstructed');
  const nudging = await ev(mark, Ev.DoorNudging, 30000);
  report(t, `nudging ${r3(nudging.fTime - reopened.fTime)} s after the obstruction`);
  assert.ok(Math.abs(nudging.fTime - reopened.fTime - 20) <= TOL);
  const stall1 = await ev(mark, Ev.DoorStalled, 15000);
  report(t, `reduced speed: 70 % of the travel in ${r3(stall1.fTime - nudging.fTime)} s (expected ${r3((0.7 * 3) / 0.4)} s)`);
  assert.ok(Math.abs(stall1.fTime - nudging.fTime - (0.7 * 3) / 0.4) <= 0.1);
  assert.equal(await plc.read(B + 'bBuzzer'), true);
  await plc.until(async () => (await plc.events(mark, { eCode: Ev.DoorStalled })).length >= 3, 10000, 'retries');
  const stalls = await plc.events(mark, { eCode: Ev.DoorStalled });
  report(t, `retry interval ${r3(stalls[2].fTime - stalls[1].fTime)} s`);
  assert.ok(Math.abs(stalls[2].fTime - stalls[1].fTime - 2) <= 0.1);
  assert.equal((await plc.events(mark, { eCode: Ev.DoorClosed })).length, 0);
  assert.ok((await plc.read(B + 'fOpening')) >= 0.3 - 1e-6);
  await plc.write(B + 'bObstruction', false);
  await ev(mark, Ev.DoorClosed, 10000);
});

test('interlock: a move command with open doors has no effect', async () => {
  const since = await arrive('car');
  await ev(since, Ev.DoorOpening);
  for (const state of [Door.Opening, Door.Open, Door.Closing]) {
    await plc.until(async () => (await plc.read(B + 'nDoorState')) === state, 20000);
    await plc.write(B + 'fTarget', 32);
    await plc.pulse(B + 'bMove');
    await sleep(100);
    assert.equal(await plc.read(B + 'bMoveDone'), false);
    assert.equal(await plc.read(B + 'fPosition'), 0);
  }
  await ev(since, Ev.DoorClosed, 10000);
  assert.equal((await plc.events(since, { eCode: Ev.Departed })).length, 0);
});

test('interlock: open and arrive commands while moving have no effect', async () => {
  await plc.write(B + 'fTarget', 32);
  const since = await plc.mark();
  await plc.pulse(B + 'bMove');
  await plc.until(async () => (await plc.read(B + 'fPosition')) > 2, 10000);
  await plc.pulse(B + 'bArrive');
  await plc.write(B + 'bOpenHeld', true);
  await sleep(1000);
  assert.equal(await plc.read(B + 'fOpening'), 0);
  await plc.write(B + 'bOpenHeld', false);
  await ev(since, Ev.Arrived, 30000);
  assert.equal((await plc.events(since, { eCode: Ev.DoorOpening })).length, 0);
});
