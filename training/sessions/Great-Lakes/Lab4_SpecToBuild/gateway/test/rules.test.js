import { test } from 'node:test';
import assert from 'node:assert/strict';
import { REJECT, rejectText, validateOperation, validateSettings, modeValue } from '../public/js/rules.js';

const defaults = () => ({
  setpoint: 50,
  tuning: { kp: 5, tn: 20, tv: 0 },
  limits: { ll: 10, l: 20, h: 80, hh: 90, hysteresis: 2, devBand: 10, devDelay: 30 },
});

const withChange = (fn) => {
  const s = defaults();
  fn(s);
  return s;
};

test('defaults are valid', () => {
  assert.equal(validateSettings(defaults()), 'None');
});

test('each settings rule gives its code (same cases as the Phase 5 PLC test)', () => {
  const cases = [
    [(s) => { s.limits.ll = 25; }, 'LimitOrder'],
    [(s) => { s.limits.hh = 101; }, 'LimitOrder'],
    [(s) => { s.limits.ll = -1; }, 'LimitOrder'],
    [(s) => { s.limits.h = 20; }, 'LimitOrder'],
    [(s) => { s.setpoint = 95; }, 'SetpointOutsideLimits'],
    [(s) => { s.setpoint = 10; }, 'SetpointOutsideLimits'],
    [(s) => { s.limits.hysteresis = 0; }, 'HysteresisNotPositive'],
    [(s) => { s.limits.hysteresis = 15; }, 'HysteresisTooLarge'],
    [(s) => { s.limits.hysteresis = 10; }, 'HysteresisTooLarge'],
    [(s) => { s.tuning.kp = -1; }, 'KpNegative'],
    [(s) => { s.tuning.tn = 0; }, 'TnNotPositive'],
    [(s) => { s.tuning.tv = -1; }, 'TvNegative'],
    [(s) => { s.limits.devBand = 0; }, 'DevBandNotPositive'],
    [(s) => { s.limits.devDelay = -1; }, 'DevDelayNegative'],
  ];
  for (const [change, code] of cases) assert.equal(validateSettings(withChange(change)), code);
});

test('boundaries that are allowed', () => {
  assert.equal(validateSettings(withChange((s) => { s.limits.ll = 0; s.limits.hh = 100; })), 'None');
  assert.equal(validateSettings(withChange((s) => { s.tuning.kp = 0; s.limits.devDelay = 0; })), 'None');
  assert.equal(validateSettings(withChange((s) => { s.limits.hysteresis = 9.99; })), 'None');
});

test('non-finite and missing values are rejected', () => {
  assert.equal(validateSettings(withChange((s) => { s.limits.devDelay = NaN; })), 'DevDelayNegative');
  assert.equal(validateSettings(withChange((s) => { s.limits.l = Infinity; })), 'LimitOrder');
  assert.equal(validateSettings(withChange((s) => { s.tuning.kp = '3'; })), 'KpNegative');
  assert.equal(validateSettings(withChange((s) => { delete s.setpoint; })), 'SetpointOutsideLimits');
  assert.equal(validateSettings(undefined), 'LimitOrder');
});

test('the first failing rule wins (PLC order)', () => {
  const s = withChange((x) => { x.limits.ll = 25; x.tuning.kp = -1; });
  assert.equal(validateSettings(s), 'LimitOrder');
});

test('operation rules', () => {
  const ok = { mode: 1, manualValve: 30, demand: 10, faultInject: false };
  assert.equal(validateOperation(ok), 'None');
  assert.equal(validateOperation({ ...ok, mode: 5 }), 'ModeInvalid');
  assert.equal(validateOperation({ ...ok, mode: 1.5 }), 'ModeInvalid');
  assert.equal(validateOperation({ ...ok, manualValve: 120 }), 'ManualValveRange');
  assert.equal(validateOperation({ ...ok, manualValve: NaN }), 'ManualValveRange');
  assert.equal(validateOperation({ ...ok, demand: -0.1 }), 'DemandRange');
  assert.equal(validateOperation({ ...ok, demand: 100 }), 'None');
});

test('mode values and reject texts', () => {
  assert.equal(modeValue('Auto'), 2);
  assert.equal(modeValue('Off'), 0);
  assert.equal(modeValue(1), 1);
  assert.equal(modeValue('Fast'), undefined);
  assert.equal(rejectText('DevDelayNegative'), 'Deviation delay must be 0 s or greater');
  assert.equal(rejectText('Nope'), 'Unknown reject code');
  assert.deepEqual(Object.values(REJECT).map((r) => r.value), [...Array(14).keys()]);
});
