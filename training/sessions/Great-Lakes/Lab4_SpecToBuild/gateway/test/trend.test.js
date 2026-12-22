import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RingBuffer, TrendStore } from '../src/trend.js';
import { TREND_CAPACITY } from '../src/config.js';

test('capacity is 10 min at 500 ms', () => {
  assert.equal(TREND_CAPACITY, 1200);
});

test('ring buffer keeps the newest items, oldest first', () => {
  const rb = new RingBuffer(3);
  assert.deepEqual(rb.toArray(), []);
  [1, 2].forEach((v) => rb.push(v));
  assert.deepEqual(rb.toArray(), [1, 2]);
  [3, 4, 5].forEach((v) => rb.push(v));
  assert.deepEqual(rb.toArray(), [3, 4, 5]);
  assert.equal(rb.size, 3);
});

test('ring buffer at full capacity', () => {
  const rb = new RingBuffer(TREND_CAPACITY);
  for (let i = 0; i < TREND_CAPACITY + 7; i += 1) rb.push(i);
  const a = rb.toArray();
  assert.equal(a.length, TREND_CAPACITY);
  assert.equal(a[0], 7);
  assert.equal(a.at(-1), TREND_CAPACITY + 6);
});

test('invalid capacity is refused', () => {
  assert.throws(() => new RingBuffer(0), RangeError);
  assert.throws(() => new RingBuffer(1.5), RangeError);
});

test('trend store sizes from the tank count and resets on change', () => {
  const ts = new TrendStore(4);
  ts.reset(2);
  ts.pushAll([{ v: 'a1' }, { v: 'b1' }]);
  ts.pushAll([{ v: 'a2' }, { v: 'b2' }]);
  assert.equal(ts.tankCount, 2);
  assert.deepEqual(ts.history(1).map((s) => s.v), ['a1', 'a2']);
  assert.deepEqual(ts.history(2).map((s) => s.v), ['b1', 'b2']);
  assert.deepEqual(ts.history(3), []);
  ts.reset(3);
  assert.equal(ts.tankCount, 3);
  assert.deepEqual(ts.history(1), []);
});
