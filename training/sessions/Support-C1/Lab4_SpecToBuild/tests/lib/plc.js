// Shared test helpers: ADS connection, event log access, travel time math.
import ads from 'ads-client';

export const TARGET = { amsNetId: '169.254.2.174.1.1', port: 851 };
export const FLOORS = 15;
export const CARS = 4;

export const Ev = Object.freeze({
  Departed: 1, Arrived: 2, Stopping: 3,
  DoorOpening: 10, DoorOpen: 11, DoorClosing: 12, DoorClosed: 13, DoorReopened: 14, DoorNudging: 15, DoorStalled: 16,
  ArrivalSignal: 17, CloseAccepted: 18, CloseRefused: 19,
  CarCallAccepted: 20, CarCallRefused: 21, CarCallServed: 22, CarCallCancelled: 23,
  HallCallAccepted: 30, HallCallRefused: 31, HallCallServed: 32, HallCallAssigned: 33, HallCallCancelled: 34,
  ModeChanged: 40, ParkingTrip: 50, ParkingPlanned: 51, Credential: 60, RecallStarted: 70, RecallEnded: 71, PassengerServed: 80,
});

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Time to cover a distance and stop, from PLAN 5.4 (spec values: 2.5 m/s, 1.0 m/s²). */
export function travelTime(d, v0 = 0, vm = 2.5, a = 1.0) {
  const peak = Math.sqrt(a * d + (v0 * v0) / 2);
  if (peak <= vm) return (2 * peak - v0) / a;
  return (2 * vm - v0) / a + (d - (2 * vm * vm - v0 * v0) / (2 * a)) / vm;
}

/** A PLC that stopped (an exception, for example) must fail the test at once instead of hanging it. */
async function answer(promise, what) {
  let timer;
  const limit = new Promise((_, no) => { timer = setTimeout(() => no(new Error(`PLC does not answer (${what}). Is it still running?`)), 5000); });
  promise.catch(() => {});
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

export class Plc {
  async connect() {
    this.client = new ads.Client({
      targetAmsNetId: TARGET.amsNetId, targetAdsPort: TARGET.port,
      objectifyEnumerations: false, hideConsoleWarnings: true,
    });
    await this.client.connect();
    return this;
  }
  async close() { await this.client.disconnect(); }
  async read(path) { return (await answer(this.client.readValue(path), `read ${path}`)).value; }
  async write(path, value) { await answer(this.client.writeValue(path, value), `write ${path}`); }

  /** Resolves when fn() returns something truthy; throws after the timeout. */
  async until(fn, timeoutMs, what = 'condition') {
    const end = Date.now() + timeoutMs;
    for (;;) {
      const v = await fn();
      if (v) return v;
      if (Date.now() > end) throw new Error(`Timeout after ${timeoutMs} ms waiting for ${what}`);
      await sleep(30);
    }
  }

  /** Number of the newest event; pass it to events()/waitEvent() to look only at later ones. */
  async mark() { return this.read('MAIN.fbLog.nCount'); }
  async time() { return this.read('MAIN.fbLog.fTime'); }

  /** Events after a mark, oldest first. Throws when some were already overwritten. */
  async events(since = 0, filter = {}) {
    const all = await this.read('MAIN.fbLog.aEvents');
    const list = all.filter((e) => e.nNumber > since).sort((a, b) => a.nNumber - b.nNumber);
    if (list.length && list[0].nNumber > since + 1 && since > 0) throw new Error('Event log overflow: events were lost');
    return list.filter((e) => Object.entries(filter).every(([k, v]) => e[k] === v));
  }
  async waitEvent(since, filter, timeoutMs = 30000) {
    return this.until(async () => (await this.events(since, filter))[0], timeoutMs, `event ${JSON.stringify(filter)}`);
  }

  /** Runs async fn for each pulse name: sets it TRUE, the PLC clears it. */
  async pulse(path) { await this.write(path, true); }
}

export const connect = () => new Plc().connect();

/** Rounds for readable reports. */
export const r3 = (x) => Math.round(x * 1000) / 1000;

/** Prints a measured value so it can be copied into PROGRESS.md. */
export const report = (t, text) => t.diagnostic(text);

// ---------- whole building ----------
export const H = 3.2;                       // m, SPEC 2
export const Dir = Object.freeze({ Down: -1, None: 0, Up: 1 });
export const Mode = Object.freeze({ Normal: 0, OutOfService: 1, Recovery: 2, Overload: 3, FireRecall: 4, Fault: 5 });
export const State = Object.freeze({ Waiting: 0, Moving: 1, Stopped: 2, Parking: 3, Stranded: 4 });
export const Refusal = Object.freeze({
  None: 0, NotAuthorized: 1, FloorClosed: 2, NoSuchCall: 3, Overload: 4, Obstructed: 5, OpenPressed: 6,
  FireRecall: 7, CarFault: 8, OutOfService: 9, DoorsClosed: 10, AlarmActive: 11, InvalidValue: 12, NotReady: 13,
});

/** Buttons, readings and known start states for tests on the four cars. Cars are 1 to 4, floors 1 to 15. */
export class Building {
  constructor(plc) { this.plc = plc; }
  status() { return this.plc.read('GVL_Hmi.stStatus'); }
  async car(n) { return (await this.status()).aCars[n - 1]; }
  async floor(n) { return (await this.status()).aFloors[n - 1]; }

  pressCar(car, floor) { return this.plc.pulse(`GVL_Hmi.aCars[${car}].abFloor[${floor}]`); }
  pressHall(floor, dir) { return this.plc.pulse(`GVL_Hmi.${dir === Dir.Up ? 'abHallUp' : 'abHallDown'}[${floor}]`); }
  pressClose(car) { return this.plc.pulse(`GVL_Hmi.aCars[${car}].bClose`); }
  credential(car) { return this.plc.pulse(`GVL_Hmi.aCars[${car}].bCredential`); }
  set(car, field, value) { return this.plc.write(`GVL_Hmi.aCars[${car}].${field}`, value); }
  op(field, value) { return this.plc.write(`GVL_Hmi.stOperator.${field}`, value); }

  async allWaiting(timeoutMs = 90000) {
    return this.plc.until(async () => {
      const s = await this.status();
      for (let i = 0; i < CARS; i++) {
        if (s.aCars[i].eState === State.Stopped && !s.aCars[i].bCloseLit) await this.pressClose(i + 1);
      }
      return s.aCars.every((c) => c.eState === State.Waiting) && s;
    }, timeoutMs, 'all cars waiting');
  }

  /** Known state: no calls, no special conditions, defaults active, cars closed at the given floors, no parking trips. */
  async reset(floors = [1, 1, 1, 1], { parking = false } = {}) {
    const p = this.plc;
    await p.write('GVL_Test.bEnable', true);
    await p.write('GVL_Test.bNoParking', true);
    for (const [f, v] of [['bFireAlarm', false], ['bTraffic', false], ['bPranks', false], ['fClockSpeed', 1], ['bClockPaused', true], ['fClockTime', 43200], ['bSetClock', true]]) await this.op(f, v);
    await sleep(40);
    await this.op('bRecallReset', true);
    for (let i = 1; i <= CARS; i++) {
      for (const [f, v] of [['bObstruction', false], ['bOpenHeld', false], ['fManualLoad', 0], ['bOutOfService', false], ['bFaultReset', true]]) await this.set(i, f, v);
    }
    await sleep(40);
    await p.pulse('GVL_Test.bClearCalls');
    await sleep(40);
    await this.allWaiting();
    for (let i = 1; i <= CARS; i++) await p.write(`GVL_Test.anPlace[${i}]`, floors[i - 1]);
    await p.until(async () => (await p.read('GVL_Test.anPlace')).every((f) => f === 0), 2000, 'place commands read');
    await p.until(async () => (await this.status()).aCars.every((c, i) => c.nFloor === floors[i]), 2000, 'cars placed');
    await sleep(40);
    if (parking) await p.write('GVL_Test.bNoParking', false);   // only now: a car on a parking trip can't be placed
  }

  /** Leaves only the given car to answer hall calls: the others are above the bypass load. */
  async onlyCar(car) {
    for (let i = 1; i <= CARS; i++) await this.set(i, 'fManualLoad', i === car ? 0 : 1000);
    await sleep(40);
  }

  async leave() {
    await this.reset();
    await this.op('bPranks', true);
    await this.op('bClockPaused', false);
    await this.plc.write('GVL_Test.bNoParking', false);
    await this.plc.write('GVL_Test.bEnable', false);
  }

  async violations() { return (await this.status()).anViolations; }
}

export async function openBuilding() {
  const plc = await connect();
  return { plc, b: new Building(plc) };
}
