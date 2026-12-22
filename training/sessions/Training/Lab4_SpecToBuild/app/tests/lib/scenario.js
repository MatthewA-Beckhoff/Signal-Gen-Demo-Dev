'use strict';
// Shared setup, clean-up and PLC-time helpers for the Phase 4-7 scenario scripts (SPEC §14).
// Durations are measured in PLC time (stState.nHeartbeat × fCycleTime): the VM's real-time clock does not run at
// Windows wall-clock speed (≈ 86 %), so wall-clock timers are only used for timeouts.

const { CMD, DIR, DOOR, CAR, nameOf, sleep } = require('../../lib/plc');
const { DEFAULT_PARAMS, PLC_CYCLE_MS, restoreDefaults, car } = require('../helpers');

// tParkDelay while a test runs, so idle cars don't start parking moves in the middle of a scenario (1 h).
const PARK_HOLD_MS = 3600000;
const UDINT_RANGE = 2 ** 32;
// PLC seconds → wall-clock timeout: the VM clock runs slower than Windows time, plus a safety margin.
const WALL_FACTOR = 1.5;
const POLL_MS = 50;
const IDLE_TIMEOUT_MS = 180000;
const POSITION_EPS = 1e-6;
const LOAD_EPS = 1e-6;

// ---------------------------------------------------------------- state accessors

const carNumbers = (s) => s.aCar.map((_, i) => i + 1);
const hall = (s, nFloor) => s.aHall[nFloor - 1];
const hallCall = (s, nFloor, eDir) => (eDir === DIR.Up ? hall(s, nFloor).stUp : hall(s, nFloor).stDown);
const lantern = (s, nFloor, nCar) => hall(s, nFloor).aLantern[nCar - 1];
const chime = (s, nFloor, nCar) => hall(s, nFloor).aChimeCount[nCar - 1];
const carCallLamp = (s, nCar, nFloor) => car(s, nCar).aCarCall[nFloor - 1];
const floorPosition = (s, nFloor) => (nFloor - 1) * s.fFloorHeightActive;

const isIdle = (c) => c.eCarState === CAR.Idle && c.eDoorState === DOOR.Closed;
const isMoving = (c) => c.eCarState === CAR.Moving || c.eCarState === CAR.Stopping || c.eCarState === CAR.Parking
  || Math.abs(c.fVelocity) > 1e-9;
const doorName = (v) => nameOf(DOOR, v);
const carStateName = (v) => nameOf(CAR, v);
const dirName = (v) => nameOf(DIR, v);

function describeCar(s, n) {
  const c = car(s, n);
  return `car ${n}: floor ${c.nFloor}, ${carStateName(c.eCarState)}, doors ${doorName(c.eDoorState)}`;
}
const describeCars = (s) => carNumbers(s).map((n) => describeCar(s, n)).join('; ');

function anyLamp(s) {
  const nFloors = s.aHall.length;
  for (let f = 1; f <= nFloors; f++) {
    const h = hall(s, f);
    if (h.stUp.bLamp || h.stDown.bLamp) return true;
  }
  return s.aCar.some((c) => c.aCarCall.some((b) => b));
}

// ---------------------------------------------------------------- PLC time

/** PLC cycles between two state samples (UDINT heartbeat, wraps). */
const cycles = (s0, s1) => (((s1.nHeartbeat - s0.nHeartbeat) % UDINT_RANGE) + UDINT_RANGE) % UDINT_RANGE;
/** PLC seconds between two state samples. */
const plcSecs = (s0, s1) => cycles(s0, s1) * s1.fCycleTime;
/** Wall-clock timeout for something that takes plcSeconds of PLC time. */
const wallTimeout = (plcSeconds, extraMs = 3000) => Math.ceil(plcSeconds * 1000 * WALL_FACTOR + extraMs);
/** Door phase tolerance: two PLC cycles (one for the state transition, one for the door drive). */
const doorTol = (s) => 2 * s.fCycleTime + 1e-6;
/** PLC seconds of a TIME parameter (ms). */
const secs = (ms) => ms / 1000;

/** Rough S-curve trip time (s) over a distance with the given parameters; for timeouts and notes only. */
function estimateTripTime(distance, p = DEFAULT_PARAMS) {
  const v = p.fRatedSpeed;
  const a = p.fAccel;
  const j = p.fJerk;
  const dReach = v * (v / a + a / j); // distance to accelerate to v and brake again
  if (distance >= dReach) return distance / v + v / a + a / j;
  return 2 * Math.sqrt(distance / a) + a / j; // never reaches full speed (approximation)
}

/** Wall-clock timeout for a car trip over nFloors floors including one full door cycle at the end. */
function tripTimeout(nFloors, p = DEFAULT_PARAMS) {
  const travel = estimateTripTime(Math.max(1, nFloors) * p.fFloorHeight, p);
  return wallTimeout(travel + doorCycleSecs(p));
}

/** Door cycle in PLC seconds: opening (evil-floor slowdown included), dwell, closing. */
const doorCycleSecs = (p = DEFAULT_PARAMS) => secs(2 * p.tDoorOpen + p.tDwell + p.tDoorClose);

// ---------------------------------------------------------------- polling

/**
 * Polls stState until until(state) is truthy (or timeoutMs); calls onState(state) for every sample.
 * Resolves { state, timedOut, samples }.
 */
async function watch(plc, { until, timeoutMs, pollMs = POLL_MS, onState }) {
  const end = Date.now() + timeoutMs;
  let samples = 0;
  for (;;) {
    const s = await plc.state();
    samples++;
    if (onState) onState(s);
    if (until && until(s)) return { state: s, timedOut: false, samples };
    if (Date.now() >= end) return { state: s, timedOut: true, samples };
    if (pollMs > 0) await sleep(pollMs);
  }
}

/** Watches for plcSeconds of PLC time (heartbeat based). Resolves { state, timedOut, samples, first }. */
async function holdPlc(plc, plcSeconds, onState, pollMs = POLL_MS) {
  const first = await plc.state();
  if (onState) onState(first);
  const r = await watch(plc, { until: (s) => plcSecs(first, s) >= plcSeconds, timeoutMs: wallTimeout(plcSeconds), pollMs, onState });
  return { ...r, first };
}

/**
 * Tight polling for a state edge. Resolves { before, after }: the last sample where pred was false and the first
 * where it is true, so the PLC cycle of the edge lies in (before.nHeartbeat, after.nHeartbeat]. null on timeout.
 */
async function watchEdge(plc, pred, timeoutMs, pollMs = 0, start = null) {
  let before = start ?? await plc.state();
  if (pred(before)) return { before: null, after: before };
  const end = Date.now() + timeoutMs;
  for (;;) {
    if (pollMs > 0) await sleep(pollMs);
    const s = await plc.state();
    if (pred(s)) return { before, after: s };
    before = s;
    if (Date.now() >= end) return null;
  }
}

/** Waits until the given cars (default all) are idle with doors closed. Resolves { state, timedOut }. */
async function waitIdle(plc, nCars = null, timeoutMs = IDLE_TIMEOUT_MS) {
  return watch(plc, {
    until: (s) => (nCars ?? carNumbers(s)).every((n) => isIdle(car(s, n))),
    timeoutMs,
    pollMs: 100,
  });
}

/** Like waitIdle, but throws on timeout. */
async function requireIdle(plc, nCars = null, timeoutMs = IDLE_TIMEOUT_MS) {
  const r = await waitIdle(plc, nCars, timeoutMs);
  if (r.timedOut) throw new Error(`cars not idle after ${Math.round(timeoutMs / 1000)} s: ${describeCars(r.state)}`);
  return r.state;
}

/** Waits until car nCar shows door state eDoor. Resolves the state or null. */
async function waitDoor(plc, nCar, eDoor, timeoutMs, pollMs = POLL_MS) {
  const r = await watch(plc, { until: (s) => car(s, nCar).eDoorState === eDoor, timeoutMs, pollMs });
  return r.timedOut ? null : r.state;
}

/** Waits for the next finished trip of a car (nTripCount > prevCount). Resolves the trip record or null. */
async function waitTrip(plc, nCar, prevCount, timeoutMs) {
  const r = await watch(plc, { until: (s) => car(s, nCar).stLastTrip.nTripCount > prevCount, timeoutMs, pollMs: 100 });
  return r.timedOut ? null : car(r.state, nCar).stLastTrip;
}

/** Waits until a door phase counter (e.g. 'nDoorOpenCount') of a car exceeds prevCount. Resolves the trip record or null. */
async function waitDoorPhase(plc, nCar, counter, prevCount, timeoutMs) {
  const r = await watch(plc, { until: (s) => car(s, nCar).stLastTrip[counter] > prevCount, timeoutMs, pollMs: 50 });
  return r.timedOut ? null : car(r.state, nCar).stLastTrip;
}

// ---------------------------------------------------------------- commands

const command = (plc, eCmd, fields = {}) => plc.sendCommand({ eCmd, ...fields });

/** Sends a command and throws if the PLC rejects it (setup steps only). */
async function mustCommand(plc, eCmd, fields, what) {
  const ack = await command(plc, eCmd, fields);
  if (!ack.accepted) throw new Error(`${what}: rejected ('${ack.reason}')`);
  return ack;
}

const carCall = (plc, nCar, nFloor) => command(plc, CMD.CarCall, { nCar, nFloor });
const hallCallCmd = (plc, nFloor, eDir) => command(plc, CMD.HallCall, { nFloor, eDir });
const doorOpenPress = (plc, nCar) => command(plc, CMD.DoorOpenPress, { nCar });
const doorOpenRelease = (plc, nCar) => command(plc, CMD.DoorOpenRelease, { nCar });
const doorClose = (plc, nCar) => command(plc, CMD.DoorClose, { nCar });
const setObstruction = (plc, nCar, bActive) => command(plc, CMD.SetObstruction, { nCar, fValue: bActive ? 1 : 0 });
const enterPin = (plc, nCar, sText) => command(plc, CMD.EnterPin, { nCar, sText });
const applyConfig = (plc) => command(plc, CMD.ApplyConfig);

/** Presses a hall button `times` times. Resolves the acks. */
async function pressHall(plc, nFloor, eDir, times = 1) {
  const acks = [];
  for (let i = 0; i < times; i++) acks.push(await hallCallCmd(plc, nFloor, eDir));
  return acks;
}

/** Starts a door cycle at the car's current floor (Door Open press + release). Throws on rejection. */
async function startDoorCycle(plc, nCar) {
  await mustCommand(plc, CMD.DoorOpenPress, { nCar }, `DoorOpenPress car ${nCar}`);
  await mustCommand(plc, CMD.DoorOpenRelease, { nCar }, `DoorOpenRelease car ${nCar}`);
}

/**
 * Waits until car nCar's doors are closing, sends a command (send() → ack) and records whether the doors reverse
 * (Opening/Open) within windowS of PLC time. Resolves { ack, state } or null if the doors never started closing.
 */
async function checkReverse(ctx, nCar, label, send, windowS = 0.3, p = DEFAULT_PARAMS) {
  const { plc } = ctx;
  const sC = await waitDoor(plc, nCar, DOOR.Closing, wallTimeout(doorCycleSecs(p)));
  if (!ctx.check(`${label}: doors closing before command`, sC ? 'Closing' : 'timeout', 'Closing', !!sC)) return null;
  const ack = await send();
  const s1 = await plc.state();
  const reversed = (s) => [DOOR.Opening, DOOR.Open].includes(car(s, nCar).eDoorState);
  const r = await watch(plc, { until: (s) => reversed(s) || plcSecs(s1, s) > windowS, timeoutMs: wallTimeout(windowS), pollMs: 20 });
  ctx.check(`${label}: command`, ack.accepted ? 'Accepted' : `Rejected '${ack.reason}'`, 'Accepted', ack.accepted);
  ctx.check(`${label}: doors reverse`, `${doorName(car(r.state, nCar).eDoorState)} after ${plcSecs(s1, r.state).toFixed(2)} s`,
    `Opening/Open ≤ ${windowS} s`, reversed(r.state));
  return { ack, state: r.state };
}

/**
 * Places cars instantly with SimPlaceCar: floors = { nCar: nFloor, ... }. Waits for each car to be idle first,
 * then until the state shows every car at its floor. Throws on rejection or timeout.
 */
async function placeCars(plc, floors) {
  const list = Object.entries(floors).map(([n, f]) => [Number(n), f]);
  await requireIdle(plc, list.map(([n]) => n));
  for (const [nCar, nFloor] of list) await mustCommand(plc, CMD.SimPlaceCar, { nCar, nFloor }, `SimPlaceCar car ${nCar} → ${nFloor}`);
  const r = await watch(plc, {
    until: (s) => list.every(([n, f]) => car(s, n).nFloor === f && Math.abs(car(s, n).fPosition - floorPosition(s, f)) < POSITION_EPS),
    timeoutMs: 3000,
  });
  if (r.timedOut) throw new Error(`SimPlaceCar: cars not at their floors (${describeCars(r.state)})`);
  return r.state;
}

/** Sets simulated loads: loads = { nCar: kg, ... }. Throws on rejection; waits until the state shows them. */
async function setLoads(plc, loads) {
  const list = Object.entries(loads).map(([n, kg]) => [Number(n), kg]);
  for (const [nCar, kg] of list) await mustCommand(plc, CMD.SetLoad, { nCar, fValue: kg }, `SetLoad car ${nCar} ${kg} kg`);
  const r = await watch(plc, { until: (s) => list.every(([n, kg]) => Math.abs(car(s, n).fLoadKg - kg) < LOAD_EPS), timeoutMs: 3000 });
  if (r.timedOut) throw new Error('SetLoad: loads not reflected in the state');
  return r.state;
}

// ---------------------------------------------------------------- setup and clean-up

/** Releases every simulated input: Door Open released, obstruction off, load 0. Waits for moving cars to stop. */
async function releaseInputs(plc, timeoutMs = IDLE_TIMEOUT_MS) {
  const end = Date.now() + timeoutMs;
  const pending = new Set(carNumbers(await plc.state()));
  while (pending.size > 0) {
    const s = await plc.state();
    for (const n of [...pending]) {
      const c = car(s, n);
      if (isMoving(c)) continue;
      await doorOpenRelease(plc, n);
      if (c.bObstructed) await setObstruction(plc, n, false);
      if (Math.abs(c.fLoadKg) > LOAD_EPS) await command(plc, CMD.SetLoad, { nCar: n, fValue: 0 });
      pending.delete(n);
    }
    if (pending.size === 0) break;
    if (Date.now() >= end) throw new Error(`inputs not released, cars still moving: ${[...pending].join(', ')}`);
    await sleep(200);
  }
  const s = await plc.state();
  const stuck = carNumbers(s).filter((n) => car(s, n).bObstructed || Math.abs(car(s, n).fLoadKg) > LOAD_EPS);
  if (stuck.length > 0) throw new Error(`inputs not released for car(s) ${stuck.join(', ')}`);
}

/** True if the configuration differs from the defaults or any call lamp is lit. */
const needsApply = (s) => s.nFloorsActive !== DEFAULT_PARAMS.nFloors
  || s.nPenthouseActive !== DEFAULT_PARAMS.nPenthouseFloor
  || Math.abs(s.fFloorHeightActive - DEFAULT_PARAMS.fFloorHeight) > 1e-9
  || anyLamp(s);

/** Waits for all cars idle, then applies the default configuration if needed (clears all calls). */
async function settle(plc) {
  for (let attempt = 1; ; attempt++) {
    const state = await requireIdle(plc);
    if (!needsApply(state)) return state;
    const ack = await applyConfig(plc);
    if (ack.accepted) {
      await sleep(5 * PLC_CYCLE_MS);
      const s = await plc.state();
      if (!needsApply(s)) return s;
    }
    if (attempt >= 3) throw new Error(`clean-up ApplyConfig failed: '${ack.reason}' (${describeCars(state)})`);
  }
}

/**
 * Known starting point for a scenario: default parameters (tParkDelay held at 1 h unless parkHold is false),
 * inputs released, all cars idle with doors closed, 15 floors, no calls. Resolves the state.
 */
async function prepare(plc, { parkHold = true } = {}) {
  await plc.setParams({ ...DEFAULT_PARAMS, tParkDelay: parkHold ? PARK_HOLD_MS : DEFAULT_PARAMS.tParkDelay });
  await sleep(5 * PLC_CYCLE_MS);
  await releaseInputs(plc);
  return settle(plc);
}

/**
 * Leaves the system clean (call from finally): inputs released, cars idle, default configuration, no calls,
 * default parameters (tParkDelay back to 30 s). Records a check row instead of throwing.
 */
async function cleanup(ctx) {
  const { plc } = ctx;
  try {
    await plc.setParams({ ...DEFAULT_PARAMS, tParkDelay: PARK_HOLD_MS });
    await releaseInputs(plc);
    const s = await settle(plc);
    await restoreDefaults(plc);
    ctx.check('clean-up', `idle, ${s.nFloorsActive} floors, no calls, defaults`, 'clean', true);
  } catch (err) {
    await restoreDefaults(plc).catch(() => {});
    ctx.check('clean-up', `failed: ${err.message}`, 'clean', false);
  }
}

module.exports = {
  PARK_HOLD_MS, POLL_MS, IDLE_TIMEOUT_MS,
  carNumbers, hall, hallCall, lantern, chime, carCallLamp, floorPosition,
  isIdle, isMoving, doorName, carStateName, dirName, describeCar, describeCars, anyLamp,
  cycles, plcSecs, wallTimeout, doorTol, secs, estimateTripTime, tripTimeout, doorCycleSecs,
  watch, holdPlc, watchEdge, waitIdle, requireIdle, waitDoor, waitTrip, waitDoorPhase,
  command, mustCommand, carCall, hallCallCmd, doorOpenPress, doorOpenRelease, doorClose, setObstruction, enterPin,
  applyConfig, pressHall, startDoorCycle, checkReverse, placeCars, setLoads,
  releaseInputs, needsApply, settle, prepare, cleanup,
};
