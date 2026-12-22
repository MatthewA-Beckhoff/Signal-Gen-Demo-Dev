// Validation rules shared by the browser, the gateway and the tests.
// Mirrors F_ValidateSettings / F_ValidateOperation / F_RejectText in the PLC: same order, same codes, same texts.
// The PLC stays the authority; these checks only avoid sending requests it would reject.

export const PCT_MIN = 0;
export const PCT_MAX = 100;

// E_RejectCode: name -> { value, text }
export const REJECT = Object.freeze({
  None:                  { value: 0,  text: '' },
  TankIndex:             { value: 1,  text: 'Tank number out of range' },
  ModeInvalid:           { value: 2,  text: 'Mode must be 0 (Off), 1 (Manual) or 2 (Auto)' },
  ManualValveRange:      { value: 3,  text: 'Manual valve must be 0-100 %' },
  DemandRange:           { value: 4,  text: 'Demand must be 0-100 %' },
  LimitOrder:            { value: 5,  text: 'Limits must satisfy 0 <= LL < L < H < HH <= 100' },
  SetpointOutsideLimits: { value: 6,  text: 'Setpoint must be above LL and below HH' },
  HysteresisNotPositive: { value: 7,  text: 'Hysteresis must be greater than 0' },
  HysteresisTooLarge:    { value: 8,  text: 'Hysteresis must be smaller than the gap between adjacent limits' },
  KpNegative:            { value: 9,  text: 'Kp must be 0 or greater' },
  TnNotPositive:         { value: 10, text: 'Tn must be greater than 0 s' },
  TvNegative:            { value: 11, text: 'Tv must be 0 s or greater' },
  DevBandNotPositive:    { value: 12, text: 'Deviation band must be greater than 0' },
  DevDelayNegative:      { value: 13, text: 'Deviation delay must be 0 s or greater' },
});

// E_TankMode (index = INT value)
export const MODES = Object.freeze(['Off', 'Manual', 'Auto']);

// E_AlarmKind (index = bit in the ack mask)
export const ALARM_KINDS = Object.freeze(['HH', 'H', 'L', 'LL', 'Deviation', 'SensorFault']);

// Fields of the settings object each reject code points at (for inline errors in the UI).
export const REJECT_FIELDS = Object.freeze({
  LimitOrder:            ['limits.ll', 'limits.l', 'limits.h', 'limits.hh'],
  SetpointOutsideLimits: ['setpoint'],
  HysteresisNotPositive: ['limits.hysteresis'],
  HysteresisTooLarge:    ['limits.hysteresis'],
  KpNegative:            ['tuning.kp'],
  TnNotPositive:         ['tuning.tn'],
  TvNegative:            ['tuning.tv'],
  DevBandNotPositive:    ['limits.devBand'],
  DevDelayNegative:      ['limits.devDelay'],
  ModeInvalid:           ['mode'],
  ManualValveRange:      ['manualValve'],
  DemandRange:           ['demand'],
});

export function rejectText(code) {
  return REJECT[code]?.text ?? 'Unknown reject code';
}

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const inPct = (v) => isNum(v) && v >= PCT_MIN && v <= PCT_MAX;

/**
 * First rule a settings object breaks, or 'None'.
 * settings = { setpoint, tuning: { kp, tn, tv }, limits: { ll, l, h, hh, hysteresis, devBand, devDelay } }
 */
export function validateSettings(settings) {
  const s = settings ?? {};
  const t = s.tuning ?? {};
  const lim = s.limits ?? {};
  const { ll, l, h, hh, hysteresis, devBand, devDelay } = lim;

  if (![ll, l, h, hh].every(isNum) || !(PCT_MIN <= ll && ll < l && l < h && h < hh && hh <= PCT_MAX)) {
    return 'LimitOrder';
  }
  if (!isNum(s.setpoint) || !(ll < s.setpoint && s.setpoint < hh)) return 'SetpointOutsideLimits';
  if (!isNum(hysteresis) || !(hysteresis > 0)) return 'HysteresisNotPositive';
  if (!(hysteresis < Math.min(l - ll, h - l, hh - h))) return 'HysteresisTooLarge';
  if (!isNum(t.kp) || !(t.kp >= 0)) return 'KpNegative';
  if (!isNum(t.tn) || !(t.tn > 0)) return 'TnNotPositive';
  if (!isNum(t.tv) || !(t.tv >= 0)) return 'TvNegative';
  if (!isNum(devBand) || !(devBand > 0)) return 'DevBandNotPositive';
  if (!isNum(devDelay) || !(devDelay >= 0)) return 'DevDelayNegative';
  return 'None';
}

/**
 * First rule a complete operation request breaks, or 'None'.
 * op = { mode: 0..2 (number), manualValve, demand, faultInject }
 */
export function validateOperation(op) {
  const o = op ?? {};
  if (!Number.isInteger(o.mode) || o.mode < 0 || o.mode >= MODES.length) return 'ModeInvalid';
  if (!inPct(o.manualValve)) return 'ManualValveRange';
  if (!inPct(o.demand)) return 'DemandRange';
  return 'None';
}

/** Mode as its INT value from a name ('Auto') or a number; undefined if unknown. */
export function modeValue(mode) {
  if (typeof mode === 'number') return mode;
  const i = MODES.indexOf(mode);
  return i >= 0 ? i : undefined;
}
