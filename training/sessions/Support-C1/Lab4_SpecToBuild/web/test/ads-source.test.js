// Tests the reconnect logic of ads-source.js with a fake client class. No network, no PLC.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAdsSource } from '../ads-source.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 4000) => { const end = Date.now() + ms; while (!fn()) { if (Date.now() > end) throw new Error('timeout'); await sleep(10); } };

// A scripted fake: behaviour of the n-th client is given by script[n].
function makeFake(script) {
  const stats = { created: 0, maxParallelReads: 0, reads: 0, disconnected: 0, writes: [] };
  class Fake {
    constructor(settings) {
      this.n = stats.created++;
      this.settings = settings;
      this.script = script[Math.min(this.n, script.length - 1)];
      this.readCount = 0;
      stats.settings = settings;
    }
    on() {}
    async connect() { if (this.script.connectError) throw new Error(this.script.connectError); }
    async readValue() {
      stats.reads++; this.readCount++;
      stats.inFlight = (stats.inFlight ?? 0) + 1;
      stats.maxParallelReads = Math.max(stats.maxParallelReads, stats.inFlight);
      try {
        await sleep(this.script.readMs ?? 5);
        if (this.script.failAfter !== undefined && this.readCount > this.script.failAfter) throw new Error('ADS error 1808 symbol not found');
        return { value: { nCycle: this.n * 1000 + this.readCount, layout: this.script.layout ?? 'a' } };
      } finally { stats.inFlight--; }
    }
    async writeValue(path, value) { stats.writes.push([this.n, path, value]); }
    async disconnect() { stats.disconnected++; }
  }
  return { Fake, stats };
}

function run(script, extra = {}) {
  const { Fake, stats } = makeFake(script);
  const events = [];
  const src = createAdsSource({ ClientClass: Fake, pollMs: 20, retryMs: 50, log: (t) => events.push(t), ...extra });
  const statuses = [];
  const states = [];
  src.start({ onStatus: (s) => statuses.push(s), onState: (c) => states.push(c) });
  return { src, stats, events, statuses, states };
}

test('reads in a loop, one at a time, with the intended client settings', async () => {
  const { src, stats, statuses, states } = run([{}]);
  await until(() => statuses.length >= 8);
  src.stop();
  assert.equal(stats.maxParallelReads, 1);
  assert.deepEqual(states, [true]);
  assert.equal(stats.settings.targetAmsNetId, '169.254.2.174.1.1');
  assert.equal(stats.settings.targetAdsPort, 851);
  assert.equal(stats.settings.objectifyEnumerations, false);
  assert.equal(stats.settings.autoReconnect, false);
});

test('a read error drops the client and builds a fresh one, also when the layout changed', async () => {
  const { src, stats, statuses, states } = run([{ failAfter: 3, layout: 'old' }, { layout: 'new' }]);
  await until(() => statuses.some((s) => s.layout === 'new'));
  src.stop();
  assert.ok(stats.created >= 2);
  assert.ok(stats.disconnected >= 1);
  assert.deepEqual(states.slice(0, 3), [true, false, true]);
  assert.equal(stats.maxParallelReads, 1);
});

test('keeps trying while the target is down and recovers by itself', async () => {
  const { src, stats, statuses, states, events } = run([{ connectError: 'target not reachable' }, { connectError: 'target not reachable' }, { connectError: 'target not reachable' }, {}]);
  await until(() => statuses.length >= 2);
  src.stop();
  assert.ok(stats.created >= 4);
  assert.deepEqual(states, [true]);                                    // never reported "connected" before it worked
  assert.equal(events.filter((e) => e.includes('target not reachable')).length, 1); // the same error is logged once
});

test('writes go to the current client and fail while there is none', async () => {
  const { src, stats, statuses } = run([{ failAfter: 2 }, { connectError: 'down' }, { connectError: 'down' }, {}]);
  await assert.rejects(src.write('GVL_Hmi.x', 1), /No PLC connection/);
  await until(() => statuses.length >= 1);
  await src.write('GVL_Hmi.aCars[1].bClose', true);
  assert.deepEqual(stats.writes[0], [0, 'GVL_Hmi.aCars[1].bClose', true]);
  await until(() => !src.isConnected());
  await assert.rejects(src.write('GVL_Hmi.x', 1), /No PLC connection/);
  await until(() => src.isConnected(), 6000);
  await src.write('GVL_Hmi.y', 2);
  assert.ok(stats.writes.at(-1)[0] >= 3);
  src.stop();
});

test('a hanging read is abandoned after 3 s and a new client is made', async () => {
  const { src, stats, statuses, states } = run([{ readMs: 3600 }, {}]);
  await until(() => statuses.length >= 1, 8000);
  src.stop();
  assert.ok(stats.created >= 2);
  assert.deepEqual(states, [true]);
});

test('stop ends the loop', async () => {
  const { src, stats, statuses } = run([{}]);
  await until(() => statuses.length >= 2);
  src.stop();
  await sleep(150);
  const n = statuses.length;
  await sleep(200);
  assert.equal(statuses.length, n);
});
