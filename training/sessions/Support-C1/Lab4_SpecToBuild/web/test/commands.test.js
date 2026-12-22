import test from 'node:test';
import assert from 'node:assert/strict';
import { translate, PARAM_FIELDS, COMMAND_NAMES } from '../commands.js';

const status = { stParameters: Object.fromEntries(PARAM_FIELDS.map((f, i) => [f, i + 0.5])) };
const ok = (msg, st = status) => { const r = translate(msg, st); assert.equal(r.ok, true, JSON.stringify(r)); return r; };
const bad = (msg, st = status) => { const r = translate(msg, st); assert.equal(r.ok, false, JSON.stringify(msg)); assert.ok(r.error.length > 0); return r; };

test('every command of the list exists', () => {
  assert.deepEqual([...COMMAND_NAMES].sort(), ['carCall', 'hallCall', 'doorClose', 'doorOpen', 'credential', 'fault', 'faultReset', 'outOfService',
    'obstruction', 'load', 'fireAlarm', 'recallReset', 'clock', 'clockPaused', 'clockSpeed', 'pranks', 'traffic', 'trafficRate', 'resetStatistics', 'settings'].sort());
});

test('unknown commands and bad messages are refused', () => {
  for (const m of [null, 5, 'x', [], {}, { cmd: 5 }, { cmd: 'write' }, { cmd: '__proto__' }, { cmd: 'constructor' }, { cmd: 'toString' }]) bad(m);
});

test('carCall: 1-based paths, ranges and types', () => {
  assert.deepEqual(ok({ cmd: 'carCall', car: 2, floor: 7 }).writes, [{ path: 'GVL_Hmi.aCars[2].abFloor[7]', value: true }]);
  assert.equal(ok({ cmd: 'carCall', car: 4, floor: 15 }).writes[0].path, 'GVL_Hmi.aCars[4].abFloor[15]');
  for (const [car, floor] of [[0, 1], [5, 1], [1, 0], [1, 16], [1.5, 2], [1, 2.5], ['1', 2], [1, '2'], [NaN, 1], [1, Infinity], [undefined, 1], [1, null]]) bad({ cmd: 'carCall', car, floor });
});

test('hallCall: directions, floor 1 down and PH up are passed on (the PLC refuses them)', () => {
  assert.equal(ok({ cmd: 'hallCall', floor: 3, direction: 'up' }).writes[0].path, 'GVL_Hmi.abHallUp[3]');
  assert.equal(ok({ cmd: 'hallCall', floor: 3, direction: 'down' }).writes[0].path, 'GVL_Hmi.abHallDown[3]');
  assert.equal(ok({ cmd: 'hallCall', floor: 1, direction: 'down' }).writes[0].path, 'GVL_Hmi.abHallDown[1]');
  assert.equal(ok({ cmd: 'hallCall', floor: 15, direction: 'up' }).writes[0].path, 'GVL_Hmi.abHallUp[15]');
  for (const direction of ['UP', 'sideways', 1, undefined, '__proto__']) bad({ cmd: 'hallCall', floor: 3, direction });
  bad({ cmd: 'hallCall', floor: 16, direction: 'up' });
});

test('car pulses and levels', () => {
  assert.deepEqual(ok({ cmd: 'doorClose', car: 1 }).writes, [{ path: 'GVL_Hmi.aCars[1].bClose', value: true }]);
  assert.equal(ok({ cmd: 'credential', car: 3 }).writes[0].path, 'GVL_Hmi.aCars[3].bCredential');
  assert.equal(ok({ cmd: 'fault', car: 3 }).writes[0].path, 'GVL_Hmi.aCars[3].bFault');
  assert.equal(ok({ cmd: 'faultReset', car: 3 }).writes[0].path, 'GVL_Hmi.aCars[3].bFaultReset');
  assert.deepEqual(ok({ cmd: 'outOfService', car: 2, on: false }).writes, [{ path: 'GVL_Hmi.aCars[2].bOutOfService', value: false }]);
  assert.deepEqual(ok({ cmd: 'obstruction', car: 2, on: true }).writes, [{ path: 'GVL_Hmi.aCars[2].bObstruction', value: true }]);
  bad({ cmd: 'obstruction', car: 2, on: 1 });
  bad({ cmd: 'outOfService', car: 2 });
  bad({ cmd: 'doorClose', car: 9 });
});

test('doorOpen returns a hold request, not a write', () => {
  assert.deepEqual(ok({ cmd: 'doorOpen', car: 2, held: true }), { ok: true, writes: [], hold: { car: 2, held: true } });
  assert.equal(ok({ cmd: 'doorOpen', car: 2, held: false }).hold.held, false);
  bad({ cmd: 'doorOpen', car: 2 });
  bad({ cmd: 'doorOpen', car: 2, held: 'true' });
});

test('load range 0 to 3000', () => {
  assert.equal(ok({ cmd: 'load', car: 1, kg: 0 }).writes[0].value, 0);
  assert.equal(ok({ cmd: 'load', car: 1, kg: 3000 }).writes[0].value, 3000);
  assert.equal(ok({ cmd: 'load', car: 1, kg: 812.5 }).writes[0].value, 812.5);
  for (const kg of [-1, 3000.1, NaN, Infinity, '100', null, undefined]) bad({ cmd: 'load', car: 1, kg });
});

test('fireAlarm writes the floor before the alarm', () => {
  assert.deepEqual(ok({ cmd: 'fireAlarm', on: true, floor: 1 }).writes, [
    { path: 'GVL_Hmi.stOperator.nAlarmFloor', value: 1 }, { path: 'GVL_Hmi.stOperator.bFireAlarm', value: true }]);
  assert.deepEqual(ok({ cmd: 'fireAlarm', on: false }).writes, [{ path: 'GVL_Hmi.stOperator.bFireAlarm', value: false }]);
  bad({ cmd: 'fireAlarm', on: true, floor: 0 });
  bad({ cmd: 'fireAlarm', on: true, floor: 16 });
  bad({ cmd: 'fireAlarm', on: 'yes' });
  bad({ cmd: 'fireAlarm', on: true, floor: 2.5 });
});

test('recallReset, resetStatistics', () => {
  assert.deepEqual(ok({ cmd: 'recallReset' }).writes, [{ path: 'GVL_Hmi.stOperator.bRecallReset', value: true }]);
  assert.deepEqual(ok({ cmd: 'resetStatistics' }).writes, [{ path: 'GVL_Hmi.stOperator.bResetStatistics', value: true }]);
});

test('clock: seconds 0..86399, set pulse after the value', () => {
  assert.deepEqual(ok({ cmd: 'clock', seconds: 3600 }).writes, [
    { path: 'GVL_Hmi.stOperator.fClockTime', value: 3600 }, { path: 'GVL_Hmi.stOperator.bSetClock', value: true }]);
  ok({ cmd: 'clock', seconds: 0 }); ok({ cmd: 'clock', seconds: 86399 });
  for (const seconds of [-1, 86400, NaN, '5', undefined]) bad({ cmd: 'clock', seconds });
});

test('clockPaused, clockSpeed 1..3600, pranks, traffic, trafficRate 1..60', () => {
  assert.equal(ok({ cmd: 'clockPaused', on: true }).writes[0].path, 'GVL_Hmi.stOperator.bClockPaused');
  ok({ cmd: 'clockSpeed', speed: 1 }); ok({ cmd: 'clockSpeed', speed: 3600 });
  for (const speed of [0, 0.5, 3601, NaN, 'fast']) bad({ cmd: 'clockSpeed', speed });
  assert.equal(ok({ cmd: 'pranks', on: false }).writes[0].path, 'GVL_Hmi.stOperator.bPranks');
  assert.equal(ok({ cmd: 'traffic', on: true }).writes[0].path, 'GVL_Hmi.stOperator.bTraffic');
  ok({ cmd: 'trafficRate', rate: 1 }); ok({ cmd: 'trafficRate', rate: 60 });
  for (const rate of [0, 61, -3, NaN, Infinity, null]) bad({ cmd: 'trafficRate', rate });
});

test('settings: merged over the active values, all fields, pulse last', () => {
  const r = ok({ cmd: 'settings', values: { fMinOpenCar: 4, fPoolOpens: 25200 } });
  assert.equal(r.writes.length, PARAM_FIELDS.length + 1);
  assert.deepEqual(r.writes.at(-1), { path: 'GVL_Hmi.stOperator.bApplySettings', value: true });
  const byPath = Object.fromEntries(r.writes.map((w) => [w.path, w.value]));
  assert.equal(byPath['GVL_Hmi.stRequested.fMinOpenCar'], 4);
  assert.equal(byPath['GVL_Hmi.stRequested.fPoolOpens'], 25200);
  assert.equal(byPath['GVL_Hmi.stRequested.fTopSpeed'], status.stParameters.fTopSpeed);
  assert.ok(r.writes.every((w) => w.path.startsWith('GVL_Hmi.stRequested.') || w.path.endsWith('bApplySettings')));
});

test('settings: bad input never reaches the PLC', () => {
  bad({ cmd: 'settings' });
  bad({ cmd: 'settings', values: {} });
  bad({ cmd: 'settings', values: [] });
  bad({ cmd: 'settings', values: null });
  bad({ cmd: 'settings', values: { fNoSuchField: 1 } });
  bad({ cmd: 'settings', values: { 'fTopSpeed]; x': 1 } });
  bad({ cmd: 'settings', values: { fTopSpeed: NaN } });
  bad({ cmd: 'settings', values: { fTopSpeed: Infinity } });
  bad({ cmd: 'settings', values: { fTopSpeed: '2.5' } });
  bad({ cmd: 'settings', values: { fTopSpeed: null } });
  bad({ cmd: 'settings', values: { __proto__x: 1 } });
  bad({ cmd: 'settings', values: { fTopSpeed: 2 } }, null);                 // no status yet
  bad({ cmd: 'settings', values: { fTopSpeed: 2 } }, { stParameters: { fTopSpeed: 2.5 } }); // active values incomplete
});

test('paths contain only what the table builds (no injection through arguments)', () => {
  const r = translate({ cmd: 'carCall', car: 1, floor: 2, path: 'MAIN.x', value: 7, extra: 'GVL_Hmi.stOperator' }, status);
  assert.deepEqual(r.writes, [{ path: 'GVL_Hmi.aCars[1].abFloor[2]', value: true }]);
});
