// The held door-open button. The page repeats "held" every 500 ms while the button is pressed;
// each repeat advances the car's alive counter, and the PLC lets go 2 s after the last change.
// Several clients may hold the same car: it is released only when none holds it.

const HOLD_TIMEOUT_MS = 1500;  // a holder that stops repeating is dropped (page crashed, tab frozen)
const MIN_TRUE_MS = 60;        // the 10 ms PLC task must see TRUE at least this long
const SWEEP_MS = 250;

/**
 * write(path, value) must queue the write at once (call order = write order) and return a promise.
 * Time and timers can be replaced for tests.
 */
export function createHolds({ write, log = () => {}, now = Date.now, holdTimeoutMs = HOLD_TIMEOUT_MS, minTrueMs = MIN_TRUE_MS }) {
  const cars = new Map();
  const state = (car) => {
    if (!cars.has(car)) {
      cars.set(car, {
        holders: new Map(),                                   // client -> time of last refresh
        on: false,                                            // bOpenHeld TRUE has been written
        trueAt: 0,
        alive: Math.floor(Math.random() * 0x100000000) >>> 0, // random start, so a restarted bridge does not repeat the PLC's last value
        timer: null,
      });
    }
    return cars.get(car);
  };
  const path = (car, field) => `GVL_Hmi.aCars[${car}].${field}`;

  async function hold(client, car) {
    const c = state(car);
    c.holders.set(client, now());
    if (c.timer) { clearTimeout(c.timer); c.timer = null; } // pressed again before the release was written
    const writes = [];
    if (!c.on) {
      c.on = true;
      c.trueAt = now();
      writes.push(write(path(car, 'bOpenHeld'), true));
    }
    c.alive = (c.alive + 1) >>> 0;
    writes.push(write(path(car, 'nOpenAlive'), c.alive));
    try {
      await Promise.all(writes);
    } catch (e) {
      c.on = false; // not written: the next repeat starts again
      throw e;
    }
  }

  function release(client, car) {
    const c = cars.get(car);
    if (!c || !c.holders.delete(client)) return;
    if (c.holders.size > 0 || !c.on || c.timer) return;
    const wait = Math.max(0, c.trueAt + minTrueMs - now());
    c.timer = setTimeout(() => {
      c.timer = null;
      if (c.holders.size > 0 || !c.on) return;
      c.on = false;
      write(path(car, 'bOpenHeld'), false).catch((e) => log(`release of car ${car} failed (the PLC lets go by itself): ${e.message}`));
    }, wait);
  }

  const dropClient = (client) => { for (const car of cars.keys()) release(client, car); };

  // After an ADS loss the PLC releases by itself; forget what was written so the next repeat writes TRUE again.
  function reset() {
    for (const c of cars.values()) {
      if (c.timer) { clearTimeout(c.timer); c.timer = null; }
      c.on = false;
    }
  }

  const sweep = setInterval(() => {
    const t = now();
    for (const [car, c] of cars) {
      for (const [client, last] of c.holders) if (t - last > holdTimeoutMs) release(client, car);
    }
  }, SWEEP_MS);
  sweep.unref();

  function stop() {
    clearInterval(sweep);
    for (const c of cars.values()) if (c.timer) { clearTimeout(c.timer); c.timer = null; }
  }

  // Cars with TRUE written: the server clears them at shutdown.
  const held = () => [...cars].filter(([, c]) => c.on).map(([car]) => car);

  return { hold, release, dropClient, reset, stop, held };
}
