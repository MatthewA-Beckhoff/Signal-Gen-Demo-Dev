'use strict';
// Shared helpers for the scenario scripts.

const { CMD, sleep } = require('../lib/plc');

// Parameter defaults (PLAN "Parameters"); TIME fields in ms.
const DEFAULT_PARAMS = Object.freeze({
  nFloors: 15,
  nPenthouseFloor: 10,
  sPenthousePin: '1010',
  tAuthTimeout: 10000,
  nPriorityMax: 5,
  fPriorityCostWeight: 5.0,
  tStopPenalty: 10000,
  tReversePenalty: 15000,
  tLoadPenaltyMax: 10000,
  tDispatchInterval: 500,
  tReassignHysteresis: 10000,
  tDoorOpen: 2000,
  tDoorClose: 3000,
  tDwell: 3000,
  fLevelTolerance: 0.005,
  tParkDelay: 30000,
  fRatedSpeed: 2.5,
  fAccel: 1.0,
  fJerk: 2.0,
  fFloorHeight: 3.5,
  fGLimit: 0.15,
  fRatedLoad: 1000,
  fFullLoadPercent: 80,
});

const PLC_CYCLE_MS = 10;
const G = 9.80665;
// Discretization margin for the jerk measured by finite differences of the finite-difference acceleration.
const JERK_MARGIN = 1e-6;
const ACCEL_EPSILON = 1e-6;

/** Writes all default parameters; waits a few PLC cycles so the sanitizer has run. */
async function restoreDefaults(plc) {
  await plc.setParams({ ...DEFAULT_PARAMS });
  await sleep(5 * PLC_CYCLE_MS);
}

async function resetDiagnostics(plc) {
  return plc.sendCommand({ eCmd: CMD.ResetDiagnostics });
}

const car = (state, n) => state.aCar[n - 1];

/**
 * Registers a car call (TestMoveCar until Phase 3) and waits until the trip has finished; resolves { ack, trip }.
 * The trip record is the PLC's own measurement of that trip.
 */
async function testMove(plc, nCar, nFloor, timeoutMs = 60000) {
  const before = car(await plc.state(), nCar).stLastTrip.nTripCount;
  const ack = await plc.sendCommand({ eCmd: CMD.CarCall, nCar, nFloor });
  if (!ack.accepted) return { ack, trip: null };
  const trip = await plc.waitFor(async () => {
    const t = car(await plc.state(), nCar).stLastTrip;
    return t.nTripCount > before ? t : null;
  }, timeoutMs, 100);
  return { ack, trip };
}

const fmt = (v, digits = 3) => (typeof v === 'number' ? v.toFixed(digits) : String(v));
const mm = (m) => `${(m * 1000).toFixed(3)} mm`;

module.exports = {
  DEFAULT_PARAMS, PLC_CYCLE_MS, G, JERK_MARGIN, ACCEL_EPSILON,
  restoreDefaults, resetDiagnostics, car, testMove, fmt, mm,
};
