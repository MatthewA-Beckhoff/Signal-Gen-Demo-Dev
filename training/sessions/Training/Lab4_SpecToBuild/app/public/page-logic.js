// Pure page logic (no DOM). Loaded by index.html as window.ElevatorLogic and by Node tests via require().
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ElevatorLogic = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Enum values, identical to the PLC (docs/ADS-API.md, app/lib/plc.js).
  const CMD = Object.freeze({
    None: 0, HallCall: 1, CarCall: 2, DoorOpenPress: 3, DoorOpenRelease: 4, DoorClose: 5,
    SetObstruction: 6, SetLoad: 7, EnterPin: 8, ApplyConfig: 9, ResetDiagnostics: 10,
  });
  const DIR = Object.freeze({ None: 0, Up: 1, Down: 2 });
  const DOOR = Object.freeze({ Closed: 0, Opening: 1, Open: 2, Closing: 3 });
  const CAR = Object.freeze({ Idle: 0, Moving: 1, Stopping: 2, AtFloor: 3, Parking: 4 });

  const NUM_CARS = 4;
  const MAX_FLOORS = 64;
  const PIN_LEN = 8;
  const LOAD_MAX_KG = 1200;
  const LOAD_STEP_KG = 10;

  // Shaft band height in px: tall buildings get thinner bands, the shaft scrolls (WEB-7).
  const SHAFT_TARGET_PX = 560;
  const BAND_MIN_PX = 22;
  const BAND_MAX_PX = 48;

  const nameOf = (table, value) => Object.keys(table).find((k) => table[k] === value) ?? String(value);

  /** Floor label for indicators and buttons: 'PH' for the active penthouse floor (IND-4). */
  function floorLabel(floor, nPenthouse) {
    if (!Number.isFinite(floor) || floor < 1) return '–';
    return nPenthouse > 0 && floor === nPenthouse ? 'PH' : String(floor);
  }

  function dirArrow(eDir) {
    if (eDir === DIR.Up) return '▲';
    if (eDir === DIR.Down) return '▼';
    return '';
  }

  /** Key of the floor-dependent layout; the DOM is rebuilt only when it changes. */
  function configKey(st) {
    if (!st) return '';
    return `${st.nConfigRevision}|${st.nFloorsActive}|${st.nPenthouseActive}`;
  }

  function clampFloors(n) {
    const v = Math.trunc(Number(n));
    if (!Number.isFinite(v)) return 2;
    return Math.min(MAX_FLOORS, Math.max(2, v));
  }

  function bandHeight(nFloors) {
    const n = clampFloors(nFloors);
    return Math.min(BAND_MAX_PX, Math.max(BAND_MIN_PX, Math.round(SHAFT_TARGET_PX / n)));
  }

  /** Car offset above the bottom of the shaft in px, from the PLC position (m above floor 1). */
  function carOffsetPx(fPosition, fFloorHeight, bandPx, nFloors) {
    if (!(fFloorHeight > 0) || !Number.isFinite(fPosition)) return 0;
    const maxPx = (clampFloors(nFloors) - 1) * bandPx;
    return Math.min(maxPx, Math.max(0, (fPosition / fFloorHeight) * bandPx));
  }

  /** Hall buttons of a floor (CALL-1): no Up on the top floor, no Down on floor 1. */
  function hallButtons(floor, nFloors) {
    return { up: floor < nFloors, down: floor > 1 };
  }

  /**
   * Compares event counters. prev = null (first state after connect/rebuild) adopts the values
   * without firing; a decrease (PLC restart, reset) also adopts. Returns the indexes that increased.
   */
  function counterIncreases(prev, next) {
    if (!Array.isArray(prev) || !Array.isArray(next) || prev.length !== next.length) return [];
    const out = [];
    for (let i = 0; i < next.length; i++) {
      if (Number(next[i]) > Number(prev[i])) out.push(i);
    }
    return out;
  }

  /** WebSocket reconnect delay: doubles per failed attempt, capped. */
  function backoffMs(attempt, baseMs = 500, maxMs = 8000) {
    const n = Math.max(0, Math.trunc(attempt) || 0);
    return Math.min(maxMs, baseMs * 2 ** Math.min(n, 16));
  }

  // ST_Param fields (docs/ADS-API.md). kind 'time' is ms on the wire and seconds in the page.
  const PARAMS = Object.freeze([
    { key: 'nFloors', label: 'Floors', kind: 'int', unit: '', min: 2, max: MAX_FLOORS, applyOnly: true, active: 'nFloorsActive' },
    { key: 'nPenthouseFloor', label: 'Penthouse floor', kind: 'int', unit: '(0 = off)', min: 0, max: MAX_FLOORS, applyOnly: true, active: 'nPenthouseActive' },
    { key: 'fFloorHeight', label: 'Floor height', kind: 'real', unit: 'm', step: 0.1, applyOnly: true, active: 'fFloorHeightActive' },
    { key: 'sPenthousePin', label: 'Penthouse PIN', kind: 'string', unit: '', maxLength: PIN_LEN },
    { key: 'tAuthTimeout', label: 'Auth timeout', kind: 'time', unit: 's' },
    { key: 'nPriorityMax', label: 'Priority max', kind: 'int', unit: 'levels', min: 0 },
    { key: 'fPriorityCostWeight', label: 'Priority cost weight', kind: 'real', unit: 's/level', step: 0.5 },
    { key: 'tStopPenalty', label: 'Stop penalty', kind: 'time', unit: 's' },
    { key: 'tReversePenalty', label: 'Reverse penalty', kind: 'time', unit: 's' },
    { key: 'tLoadPenaltyMax', label: 'Load penalty max', kind: 'time', unit: 's' },
    { key: 'tDispatchInterval', label: 'Dispatch interval', kind: 'time', unit: 's' },
    { key: 'tReassignHysteresis', label: 'Reassign hysteresis', kind: 'time', unit: 's' },
    { key: 'tDoorOpen', label: 'Door open time', kind: 'time', unit: 's' },
    { key: 'tDoorClose', label: 'Door close time', kind: 'time', unit: 's' },
    { key: 'tDwell', label: 'Dwell time', kind: 'time', unit: 's' },
    { key: 'tParkDelay', label: 'Park delay', kind: 'time', unit: 's' },
    { key: 'fLevelTolerance', label: 'Level tolerance', kind: 'real', unit: 'm', step: 0.001 },
    { key: 'fRatedSpeed', label: 'Rated speed', kind: 'real', unit: 'm/s', step: 0.1 },
    { key: 'fAccel', label: 'Acceleration', kind: 'real', unit: 'm/s²', step: 0.1 },
    { key: 'fJerk', label: 'Jerk', kind: 'real', unit: 'm/s³', step: 0.1 },
    { key: 'fGLimit', label: 'G-limit', kind: 'real', unit: 'g', step: 0.01 },
    { key: 'fRatedLoad', label: 'Rated load', kind: 'real', unit: 'kg', step: 10 },
    { key: 'fFullLoadPercent', label: 'Full load', kind: 'real', unit: '%', step: 1 },
  ]);

  /** Formats a wire value for the input field. */
  function paramToDisplay(def, value) {
    if (value === undefined || value === null) return '';
    switch (def.kind) {
      case 'time': return String(Math.round(Number(value)) / 1000);
      case 'int': return String(Math.trunc(Number(value)));
      case 'real': return String(Number(Number(value).toPrecision(6)));
      default: return String(value);
    }
  }

  /** Parses an input field into a wire value. Returns { ok, value } or { ok: false, error }. */
  function paramFromInput(def, text) {
    const s = String(text ?? '').trim();
    if (def.kind === 'string') {
      if (s.length > (def.maxLength ?? PIN_LEN)) return { ok: false, error: `max ${def.maxLength ?? PIN_LEN} characters` };
      return { ok: true, value: s };
    }
    if (s === '') return { ok: false, error: 'empty' };
    const n = Number(s.replace(',', '.'));
    if (!Number.isFinite(n)) return { ok: false, error: 'not a number' };
    if (def.kind === 'time') {
      if (n < 0) return { ok: false, error: 'must be ≥ 0' };
      return { ok: true, value: Math.round(n * 1000) };
    }
    if (def.kind === 'int') {
      if (!Number.isInteger(n)) return { ok: false, error: 'must be an integer' };
      return { ok: true, value: n };
    }
    return { ok: true, value: n };
  }

  /** True while the applied value differs from the requested one (field marked "takes effect on Apply"). */
  function pendingApply(def, params, state) {
    if (!def.applyOnly || !params || !state) return false;
    const want = Number(params[def.key]);
    const have = Number(state[def.active]);
    if (!Number.isFinite(want) || !Number.isFinite(have)) return false;
    return Math.abs(want - have) > 1e-9;
  }

  /** Builds a full command object for the WebSocket protocol. */
  function makeCommand(eCmd, fields = {}) {
    return {
      eCmd,
      nCar: fields.nCar ?? 0,
      nFloor: fields.nFloor ?? 0,
      eDir: fields.eDir ?? DIR.None,
      fValue: fields.fValue ?? 0,
      sText: fields.sText ?? '',
    };
  }

  /** Short human-readable description of a command for the log. */
  function describeCommand(cmd, nPenthouse) {
    const name = nameOf(CMD, cmd.eCmd);
    const fl = (f) => floorLabel(f, nPenthouse);
    switch (cmd.eCmd) {
      case CMD.HallCall: return `${name} ${fl(cmd.nFloor)} ${nameOf(DIR, cmd.eDir)}`;
      case CMD.CarCall: return `${name} car ${cmd.nCar} → ${fl(cmd.nFloor)}`;
      case CMD.SetLoad: return `${name} car ${cmd.nCar} ${cmd.fValue} kg`;
      case CMD.SetObstruction: return `${name} car ${cmd.nCar} ${cmd.fValue ? 'on' : 'off'}`;
      case CMD.EnterPin: return `${name} ${cmd.nCar === 0 ? 'PH hall panel' : `car ${cmd.nCar}`}`;
      case CMD.DoorOpenPress: case CMD.DoorOpenRelease: case CMD.DoorClose:
        return `${name} car ${cmd.nCar}`;
      default: return name;
    }
  }

  return {
    CMD, DIR, DOOR, CAR, NUM_CARS, MAX_FLOORS, PIN_LEN, LOAD_MAX_KG, LOAD_STEP_KG, PARAMS,
    nameOf, floorLabel, dirArrow, configKey, clampFloors, bandHeight, carOffsetPx, hallButtons,
    counterIncreases, backoffMs, paramToDisplay, paramFromInput, pendingApply, makeCommand, describeCommand,
  };
});
