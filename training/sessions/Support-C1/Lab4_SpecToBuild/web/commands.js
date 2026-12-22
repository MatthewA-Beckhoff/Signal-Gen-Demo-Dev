// The only way the page can change anything in the PLC: a fixed list of commands.
// Pure functions, no ADS code. The bridge validates type and range only; every decision
// (refusals, penthouse access, floor 2 hours, fire recall) is made by the PLC.

export const CARS = 4;
export const FLOORS = 15;

// Every field of ST_Parameters, in declaration order. Anything else is rejected.
export const PARAM_FIELDS = Object.freeze([
  'fFloorHeight', 'fTopSpeed', 'fAcceleration', 'fRecoverySpeed', 'fRatedLoad',
  'fDoorOpenTime', 'fDoorCloseTime', 'fMinOpenCar', 'fMinNotifyHall', 'fWaitCar', 'fWaitHall',
  'fNudgeDelay', 'fNudgeSpeed', 'fCreakySpeed',
  'fReassignMargin', 'fBypassLoad', 'fIdleTime', 'fWeightLobby', 'fWeightPool', 'fWeightOther',
  'fCredentialTime', 'fPoolOpens', 'fPoolCloses',
  'fPassengerMass',
]);

const HMI = 'GVL_Hmi';
const isInt = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;
const isNum = (v, min, max) => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
const isBool = (v) => typeof v === 'boolean';

const checkCar = (m) => (isInt(m.car, 1, CARS) ? null : 'car must be a whole number from 1 to 4');
const checkFloor = (f, name = 'floor') => (isInt(f, 1, FLOORS) ? null : `${name} must be a whole number from 1 to 15`);
const checkOn = (m) => (isBool(m.on) ? null : 'on must be true or false');
const first = (...errors) => errors.find((e) => e) ?? null;

const W = (path, value) => ({ path: `${HMI}.${path}`, value });
const pulse = (path) => W(path, true); // the PLC clears pulses itself
const carPath = (m, field) => `aCars[${m.car}].${field}`;

// name -> { check(msg, status) -> error text or null, writes(msg, status) -> [{path, value}], hold? }
const COMMANDS = new Map(Object.entries({
  carCall: {
    check: (m) => first(checkCar(m), checkFloor(m.floor)),
    writes: (m) => [pulse(carPath(m, `abFloor[${m.floor}]`))],
  },
  hallCall: {
    check: (m) => first(checkFloor(m.floor), (m.direction === 'up' || m.direction === 'down') ? null : "direction must be 'up' or 'down'"),
    writes: (m) => [pulse(`${m.direction === 'up' ? 'abHallUp' : 'abHallDown'}[${m.floor}]`)],
  },
  doorClose: { check: checkCar, writes: (m) => [pulse(carPath(m, 'bClose'))] },
  // The held open button is handled by holds.js (alive counter, release timing).
  doorOpen: {
    check: (m) => first(checkCar(m), isBool(m.held) ? null : 'held must be true or false'),
    writes: () => [],
    hold: (m) => ({ car: m.car, held: m.held }),
  },
  credential: { check: checkCar, writes: (m) => [pulse(carPath(m, 'bCredential'))] },
  fault: { check: checkCar, writes: (m) => [pulse(carPath(m, 'bFault'))] },
  faultReset: { check: checkCar, writes: (m) => [pulse(carPath(m, 'bFaultReset'))] },
  outOfService: { check: (m) => first(checkCar(m), checkOn(m)), writes: (m) => [W(carPath(m, 'bOutOfService'), m.on)] },
  obstruction: { check: (m) => first(checkCar(m), checkOn(m)), writes: (m) => [W(carPath(m, 'bObstruction'), m.on)] },
  load: {
    check: (m) => first(checkCar(m), isNum(m.kg, 0, 3000) ? null : 'kg must be a number from 0 to 3000'),
    writes: (m) => [W(carPath(m, 'fManualLoad'), m.kg)],
  },
  fireAlarm: {
    check: (m) => first(checkOn(m), m.floor === undefined ? null : checkFloor(m.floor, 'floor')),
    // Floor first, so the PLC never sees the alarm with an old floor.
    writes: (m) => [...(m.floor === undefined ? [] : [W('stOperator.nAlarmFloor', m.floor)]), W('stOperator.bFireAlarm', m.on)],
  },
  recallReset: { check: () => null, writes: () => [pulse('stOperator.bRecallReset')] },
  clock: {
    check: (m) => (isNum(m.seconds, 0, 86399) ? null : 'seconds must be a number from 0 to 86399'),
    writes: (m) => [W('stOperator.fClockTime', m.seconds), pulse('stOperator.bSetClock')],
  },
  clockPaused: { check: checkOn, writes: (m) => [W('stOperator.bClockPaused', m.on)] },
  clockSpeed: {
    check: (m) => (isNum(m.speed, 1, 3600) ? null : 'speed must be a number from 1 to 3600'),
    writes: (m) => [W('stOperator.fClockSpeed', m.speed)],
  },
  pranks: { check: checkOn, writes: (m) => [W('stOperator.bPranks', m.on)] },
  traffic: { check: checkOn, writes: (m) => [W('stOperator.bTraffic', m.on)] },
  trafficRate: {
    check: (m) => (isNum(m.rate, 1, 60) ? null : 'rate must be a number from 1 to 60'),
    writes: (m) => [W('stOperator.fTrafficRate', m.rate)],
  },
  resetStatistics: { check: () => null, writes: () => [pulse('stOperator.bResetStatistics')] },
  settings: {
    check: (m, status) => {
      const v = m.values;
      if (v === null || typeof v !== 'object' || Array.isArray(v)) return 'values must be an object';
      const keys = Object.keys(v);
      if (keys.length === 0) return 'values is empty';
      for (const k of keys) {
        if (!PARAM_FIELDS.includes(k)) return `unknown setting: ${k.slice(0, 40)}`;
        if (typeof v[k] !== 'number' || !Number.isFinite(v[k])) return `setting ${k} must be a number`;
      }
      const active = status && status.stParameters;
      if (!active) return 'no PLC data yet, cannot apply settings';
      for (const f of PARAM_FIELDS) {
        if (!(f in v) && !Number.isFinite(active[f])) return `active value of ${f} is not available`;
      }
      return null;
    },
    // Whole set, merged over the active values: the PLC accepts or rejects all of it.
    writes: (m, status) => [
      ...PARAM_FIELDS.map((f) => W(`stRequested.${f}`, f in m.values ? m.values[f] : status.stParameters[f])),
      pulse('stOperator.bApplySettings'),
    ],
  },
}));

export const COMMAND_NAMES = Object.freeze([...COMMANDS.keys()]);

/**
 * Turns one client message into PLC writes.
 * Returns { ok: true, writes: [{path, value}], hold?: {car, held} } or { ok: false, error }.
 */
export function translate(msg, status) {
  if (msg === null || typeof msg !== 'object' || Array.isArray(msg)) return { ok: false, error: 'Message must be an object' };
  if (typeof msg.cmd !== 'string') return { ok: false, error: 'cmd is missing' };
  const def = COMMANDS.get(msg.cmd);
  if (!def) return { ok: false, error: `Unknown command: ${msg.cmd.slice(0, 40)}` };
  const error = def.check(msg, status);
  if (error) return { ok: false, error: `${msg.cmd}: ${error}` };
  const out = { ok: true, writes: def.writes(msg, status) };
  if (def.hold) out.hold = def.hold(msg);
  return out;
}
