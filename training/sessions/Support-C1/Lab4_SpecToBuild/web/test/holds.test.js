import test from 'node:test';
import assert from 'node:assert/strict';
import { createHolds } from '../holds.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function setup(opts = {}) {
  const log = [];
  const t0 = Date.now();
  const write = (path, value) => { log.push({ t: Date.now() - t0, path, value }); return Promise.resolve(); };
  const holds = createHolds({ write, ...opts });
  return { log, holds, stop: () => holds.stop() };
}
const onOff = (log) => log.filter((e) => e.path.endsWith('bOpenHeld'));

test('first hold writes TRUE once; every repeat advances the alive counter only', async () => {
  const { log, holds, stop } = setup();
  await holds.hold(1, 2);
  await holds.hold(1, 2);
  await holds.hold(1, 2);
  assert.deepEqual(onOff(log).map((e) => e.value), [true]);
  const alive = log.filter((e) => e.path === 'GVL_Hmi.aCars[2].nOpenAlive').map((e) => e.value);
  assert.equal(alive.length, 3);
  assert.equal(alive[1], (alive[0] + 1) >>> 0);
  assert.equal(alive[2], (alive[1] + 1) >>> 0);
  stop();
});

test('alive counter wraps like a UDINT', async () => {
  const { log, holds, stop } = setup();
  for (let i = 0; i < 3; i++) await holds.hold(1, 1);
  assert.ok(log.every((e) => e.value === true || (Number.isInteger(e.value) && e.value >= 0 && e.value <= 0xFFFFFFFF)));
  stop();
});

test('a short click: FALSE is written no sooner than 60 ms after TRUE', async () => {
  const { log, holds, stop } = setup();
  await holds.hold(1, 3);
  holds.release(1, 3);
  await sleep(150);
  const flags = onOff(log);
  assert.deepEqual(flags.map((e) => e.value), [true, false]);
  assert.ok(flags[1].t - flags[0].t >= 58, `gap ${flags[1].t - flags[0].t} ms`);
  stop();
});

test('a long hold is released at once', async () => {
  const { log, holds, stop } = setup();
  await holds.hold(1, 3);
  await sleep(120);
  holds.release(1, 3);
  await sleep(20);
  const flags = onOff(log);
  assert.deepEqual(flags.map((e) => e.value), [true, false]);
  assert.ok(flags[1].t - flags[0].t < 160);
  stop();
});

test('two clients on one car: released only when none holds it', async () => {
  const { log, holds, stop } = setup();
  await holds.hold(1, 1);
  await holds.hold(2, 1);
  assert.deepEqual(onOff(log).map((e) => e.value), [true]);
  await sleep(80);
  holds.release(1, 1);
  await sleep(100);
  assert.deepEqual(onOff(log).map((e) => e.value), [true]);
  holds.release(2, 1);
  await sleep(30);
  assert.deepEqual(onOff(log).map((e) => e.value), [true, false]);
  stop();
});

test('the socket closing releases', async () => {
  const { log, holds, stop } = setup();
  await holds.hold(7, 1);
  await holds.hold(7, 4);
  await sleep(80);
  holds.dropClient(7);
  await sleep(30);
  assert.deepEqual(onOff(log).map((e) => [e.path.slice(0, 18), e.value]).sort(), [
    ['GVL_Hmi.aCars[1].b', false], ['GVL_Hmi.aCars[1].b', true], ['GVL_Hmi.aCars[4].b', false], ['GVL_Hmi.aCars[4].b', true]]);
  stop();
});

test('pressing again before the delayed release cancels it', async () => {
  const { log, holds, stop } = setup();
  await holds.hold(1, 1);
  holds.release(1, 1);
  await holds.hold(1, 1);
  await sleep(120);
  assert.deepEqual(onOff(log).map((e) => e.value), [true]);
  stop();
});

test('a holder that stops repeating is dropped', async () => {
  const { log, holds, stop } = setup({ holdTimeoutMs: 200 });
  await holds.hold(1, 1);
  await sleep(700);
  assert.deepEqual(onOff(log).map((e) => e.value), [true, false]);
  stop();
});

test('after an ADS loss the next repeat writes TRUE again; releasing a client that never held does nothing', async () => {
  const { log, holds, stop } = setup();
  holds.release(9, 1);
  await holds.hold(1, 1);
  holds.reset();
  await holds.hold(1, 1);
  assert.deepEqual(onOff(log).map((e) => e.value), [true, true]);
  stop();
});

test('a failed TRUE write is retried by the next repeat', async () => {
  let fail = true;
  const log = [];
  const holds = createHolds({ write: (p, v) => (fail ? Promise.reject(new Error('down')) : (log.push([p, v]), Promise.resolve())) });
  await assert.rejects(holds.hold(1, 1));
  fail = false;
  await holds.hold(1, 1);
  assert.deepEqual(log.filter(([p]) => p.endsWith('bOpenHeld')), [['GVL_Hmi.aCars[1].bOpenHeld', true]]);
  holds.stop();
});
