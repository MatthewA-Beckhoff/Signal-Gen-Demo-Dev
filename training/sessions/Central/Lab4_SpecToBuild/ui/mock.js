'use strict';
/*
 * In-process stand-in for the PLC, used by `node server.js --mock`. It follows ui-contract.md (same symbol
 * names, enums as { name, value }, arrays 0-based) but is only a crude simulation: two cars, directional
 * stops, a simple door cycle, hall calls assigned to the nearest car. It exists so index.html and
 * scripts/Test-UiBridge.ps1 can be exercised without TwinCAT. It does not model dispatch costs, nudging
 * timing or the safety monitor.
 */

const { EventEmitter } = require('events');

const N_FLOORS = 13;
const N_CARS = 2;
const N_LOBBY = 1;
const FLOOR_H = 3.5;                 // m
const RATED_SPEED = 1.6;             // m/s
const ACCEL = 0.8;                   // m/s2
const DOOR_TIME = 2.0;               // s, open and close
const DWELL = 3.0;                   // s
const CLOSE_AFTER = 1.0;             // s after fully open when Door Close is pressed
const PARK_DELAY = 10.0;             // s
const TICK_MS = 50;
const TAP_MS = 200;

const SCENARIOS = ['Travel 1 to 13', 'Door timing', 'Door open while closing', 'Door open held', 'Door close',
  'Obstruction while closing', 'Nudging', 'Dispatch', 'Parking', 'Out of service', 'Random traffic'];

const DIR = ['None', 'Up', 'Down'];
const CARSTATE = ['Idle', 'Moving', 'Parking', 'AtFloor', 'OutOfService'];
const DOORSTATE = ['Closed', 'Opening', 'Open', 'Closing', 'Nudging'];
const en = (list, name) => ({ name, value: list.indexOf(name) });

const range = (n, fn) => Array.from({ length: n }, (_, i) => fn(i));
const zeros = (n, v) => range(n, () => v);

function createMock({ log }) {
  const ev = new EventEmitter();
  let connected = false;
  let timer = null;
  let sim;

  const config = {
    nFloors: N_FLOORS,
    nCars: N_CARS,
    nLobby: N_LOBBY,
    fFloorHeight: FLOOR_H,
    aFloorLabel: range(N_FLOORS, (i) => String(i + 1)),
    aFloorTheme: range(N_FLOORS, (i) => en(['Normal', 'Evil'], i === N_FLOORS - 1 ? 'Evil' : 'Normal')),
    fTimeScaleMin: 1,
    fTimeScaleMax: 10,
    nScenarios: SCENARIOS.length,
    aScenarioName: SCENARIOS.slice()
  };

  function newCar(i) {
    return {
      pos: i === 0 ? 0 : 9 * FLOOR_H * 1000,   // mm; car 2 starts at floor 10 like the dispatch test
      vel: 0, dir: 'None', announced: 'None',
      door: 'Closed', doorPos: 0, dwell: 0, heldOpen: 0, closeReq: false, reopenReq: false,
      stops: new Set(), carLamp: zeros(N_FLOORS, false), parking: false, idle: 0,
      obstruction: false, oos: false,
      openHold: false, openTapUntil: 0, closeTapUntil: 0, closeHold: false
    };
  }

  function reset() {
    sim = {
      t: 0, cycle: 0, scale: 1,
      cars: range(N_CARS, newCar),
      up: zeros(N_FLOORS, false), down: zeros(N_FLOORS, false),
      upCar: zeros(N_FLOORS, 0), downCar: zeros(N_FLOORS, 0),
      upReg: zeros(N_FLOORS, 0), downReg: zeros(N_FLOORS, 0),
      served: 0, waitSum: 0, waitMax: 0,
      violations: 0,
      scen: { n: 0, running: false, step: 0, msg: '', passed: 0, failed: 0, results: range(SCENARIOS.length, () => ({ done: false, passed: false, checks: [] })), endAt: 0, seed: 12345 },
      execUs: 40, execMax: 40, exceed: 0
    };
  }
  reset();

  const floorOf = (c) => Math.min(N_FLOORS, Math.max(1, Math.round(c.pos / (FLOOR_H * 1000)) + 1));
  const levelPos = (f) => (f - 1) * FLOOR_H * 1000;
  const isLevel = (c) => c.vel === 0 && Math.abs(c.pos - levelPos(floorOf(c))) < 5;
  const available = (c) => !c.oos;

  function assignHall(kind, f) {
    // nearest available car by floor distance plus pending stops
    let best = 0, bestCost = Infinity;
    sim.cars.forEach((c, i) => {
      if (!available(c)) return;
      const cost = Math.abs(floorOf(c) - f) + c.stops.size * 2;
      if (cost < bestCost) { bestCost = cost; best = i + 1; }
    });
    if (kind === 'up') sim.upCar[f - 1] = best; else sim.downCar[f - 1] = best;
    if (best) { const c = sim.cars[best - 1]; c.stops.add(f); c.parking = false; }
    return best;
  }

  function hallTap(kind, f) {
    const lamps = kind === 'up' ? sim.up : sim.down;
    if (lamps[f - 1]) return;
    // coincident call: a car stopped here with doors not locked, or idle here, reopens instead of storing
    const here = sim.cars.find((c) => available(c) && floorOf(c) === f && isLevel(c) && (c.door !== 'Closed' || c.stops.size === 0));
    if (here) { here.reopenReq = true; return; }
    lamps[f - 1] = true;
    (kind === 'up' ? sim.upReg : sim.downReg)[f - 1] = sim.t;
    assignHall(kind, f);
  }

  function carTap(ci, f) {
    const c = sim.cars[ci];
    if (c.oos) return;
    if (floorOf(c) === f && isLevel(c)) { c.reopenReq = true; return; }
    c.carLamp[f - 1] = true;
    c.stops.add(f);
    c.parking = false;
  }

  function reassignFrom(ci) {
    const car = ci + 1;
    for (let f = 1; f <= N_FLOORS; f++) {
      if (sim.up[f - 1] && sim.upCar[f - 1] === car) assignHall('up', f);
      if (sim.down[f - 1] && sim.downCar[f - 1] === car) assignHall('down', f);
    }
  }

  function nextStop(c) {
    if (c.stops.size === 0) return c.parking ? N_LOBBY : 0;
    const cur = floorOf(c);
    const list = [...c.stops];
    const ahead = (dir) => list.filter((f) => (dir === 'Up' ? levelPos(f) >= c.pos - 1 : levelPos(f) <= c.pos + 1));
    const pick = (arr, dir) => arr.sort((a, b) => (dir === 'Up' ? a - b : b - a))[0];
    if (c.dir === 'Up' || c.dir === 'None') { const a = ahead('Up'); if (a.length) return pick(a, 'Up'); }
    if (c.dir === 'Down' || c.dir === 'None') { const a = ahead('Down'); if (a.length) return pick(a, 'Down'); }
    return list.sort((a, b) => Math.abs(a - cur) - Math.abs(b - cur))[0];
  }

  function arrive(c, ci, f) {
    c.pos = levelPos(f); c.vel = 0;
    c.stops.delete(f);
    c.carLamp[f - 1] = false;
    const hasAbove = [...c.stops].some((s) => s > f), hasBelow = [...c.stops].some((s) => s < f);
    let ann = c.dir;
    if (ann === 'None' || (ann === 'Up' && !hasAbove && !(sim.up[f - 1] && sim.upCar[f - 1] === ci + 1)) ||
        (ann === 'Down' && !hasBelow && !(sim.down[f - 1] && sim.downCar[f - 1] === ci + 1))) {
      ann = sim.up[f - 1] && sim.upCar[f - 1] === ci + 1 ? 'Up' : sim.down[f - 1] && sim.downCar[f - 1] === ci + 1 ? 'Down' : (hasAbove ? 'Up' : hasBelow ? 'Down' : 'None');
    }
    c.announced = ann;
    const served = (kind) => {
      const lamps = kind === 'up' ? sim.up : sim.down, cars = kind === 'up' ? sim.upCar : sim.downCar, reg = kind === 'up' ? sim.upReg : sim.downReg;
      if (lamps[f - 1] && cars[f - 1] === ci + 1) {
        const w = sim.t - reg[f - 1];
        sim.served++; sim.waitSum += w; sim.waitMax = Math.max(sim.waitMax, w);
        lamps[f - 1] = false; cars[f - 1] = 0;
      }
    };
    if (ann === 'Up' || ann === 'None') served('up');
    if (ann === 'Down' || ann === 'None') served('down');
    c.door = 'Opening'; c.dwell = 0; c.heldOpen = 0; c.closeReq = false; c.idle = 0;
    if (f === N_LOBBY) c.parking = false;
  }

  function stepCar(c, ci, dt) {
    const now = Date.now();
    const holdingOpen = c.openHold || now < c.openTapUntil;
    if ((c.closeHold || now < c.closeTapUntil) && c.door !== 'Closed') c.closeReq = true;   // early Door Close is remembered
    const f = floorOf(c);

    if (c.oos && c.vel === 0 && c.door === 'Closed' && isLevel(c) && !c.oosOpened) { c.door = 'Opening'; c.oosOpened = true; }
    if (!c.oos) c.oosOpened = false;

    // doors
    if (c.vel === 0 && isLevel(c)) {
      if (c.reopenReq) {
        c.reopenReq = false;
        if (c.door === 'Closed' || c.door === 'Closing') c.door = 'Opening';
        c.dwell = 0;
      }
      if (c.door === 'Opening') {
        c.doorPos = Math.min(100, c.doorPos + 100 / DOOR_TIME * dt);
        if (c.doorPos >= 100) { c.door = 'Open'; c.dwell = 0; }
      } else if (c.door === 'Open') {
        if (holdingOpen || c.obstruction) { c.dwell = 0; c.heldOpen += dt; }
        else {
          c.dwell += dt;
          if (c.oos) { /* stays open */ }
          else if (c.dwell >= DWELL || (c.closeReq && c.dwell >= CLOSE_AFTER)) { c.door = 'Closing'; c.closeReq = false; c.heldOpen = 0; }
        }
      } else if (c.door === 'Closing') {
        if (holdingOpen || c.obstruction) c.door = 'Opening';
        else {
          c.doorPos = Math.max(0, c.doorPos - 100 / DOOR_TIME * dt);
          if (c.doorPos <= 0) { c.door = 'Closed'; c.announced = 'None'; }
        }
      }
      if (c.door === 'Closed' && holdingOpen && !c.oos) c.door = 'Opening';
    }
    c.buzzer = c.door === 'Open' && c.dwell > DWELL + 20;

    // motion
    const doorsShut = c.door === 'Closed';
    let target = c.oos ? (c.vel !== 0 ? (c.dir === 'Down' ? Math.max(1, Math.floor(c.pos / (FLOOR_H * 1000)) + 1) : Math.min(N_FLOORS, Math.ceil(c.pos / (FLOOR_H * 1000)) + 1)) : 0) : nextStop(c);
    if (c.oos && c.vel === 0) { c.stops.clear(); c.carLamp.fill(false); }

    if (c.vel === 0 && doorsShut && target && !c.oos) {
      if (target === f && isLevel(c)) {
        if (c.stops.has(f)) { arrive(c, ci, f); return; }
        c.parking = false;
      } else {
        c.dir = levelPos(target) > c.pos ? 'Up' : 'Down';
        c.vel = c.dir === 'Up' ? 0.001 : -0.001;
        c.idle = 0;
      }
    }
    if (c.vel !== 0) {
      if (!target) target = f;
      const sign = levelPos(target) >= c.pos ? 1 : -1;
      const remaining = Math.abs(levelPos(target) - c.pos) / 1000;
      const vWant = Math.min(RATED_SPEED, Math.sqrt(2 * ACCEL * Math.max(remaining, 0)));
      let v = Math.abs(c.vel);
      if (v < vWant) v = Math.min(vWant, v + ACCEL * dt); else v = Math.max(vWant, v - ACCEL * dt);
      v = Math.max(v, 0.02);
      const step = v * dt * 1000;
      if (step >= Math.abs(levelPos(target) - c.pos) - 0.5) {
        c.pos = levelPos(target); c.vel = 0;
        if (c.parking && target === N_LOBBY && c.stops.size === 0) { c.parking = false; c.dir = 'None'; }
        else if (c.stops.has(target)) arrive(c, ci, target);
        else { c.dir = 'None'; c.announced = 'None'; }
      } else { c.pos += sign * step; c.vel = sign * v; c.dir = sign > 0 ? 'Up' : 'Down'; }
    } else if (c.door === 'Closed') {
      if (c.stops.size === 0 && !c.oos) {
        c.idle += dt;
        if (c.idle >= PARK_DELAY && floorOf(c) !== N_LOBBY) { c.parking = true; }
        if (c.stops.size === 0 && c.door === 'Closed' && !c.parking) c.dir = 'None';
      }
    }
  }

  function tick() {
    const dt = TICK_MS / 1000 * sim.scale;
    sim.t += dt; sim.cycle += Math.round(TICK_MS);
    sim.cars.forEach((c, i) => stepCar(c, i, dt));
    const s = sim.scen;
    if (s.running && Date.now() >= s.endAt) {
      s.running = false; s.step = 0; s.msg = 'Done (mock)';
      const r = s.results[s.n - 1];
      const ok = s.n % 4 !== 0;
      r.done = true; r.passed = ok;
      r.checks = [
        { sName: 'Measured time', fMeasured: 27.9, fExpected: 27.85, fTolerance: 0.56, bPassed: true },
        { sName: 'Peak speed', fMeasured: ok ? 1.6 : 1.7, fExpected: 1.6, fTolerance: 0.016, bPassed: ok }
      ];
      if (ok) s.passed++; else s.failed++;
    } else if (s.running) { s.step = 1 + Math.floor((s.endAt - Date.now()) / 500); }
    sim.execUs = 38 + Math.round(Math.random() * 14);
    sim.execMax = Math.max(sim.execMax, sim.execUs);
  }

  function buildStatus() {
    const cars = sim.cars.map((c, i) => {
      const f = floorOf(c);
      const ns = nextStop(c);
      const moving = c.vel !== 0;
      let state = 'Idle';
      if (c.oos) state = 'OutOfService';
      else if (moving) state = c.parking && c.stops.size === 0 ? 'Parking' : 'Moving';
      else if (c.door !== 'Closed') state = 'AtFloor';
      else if (c.parking) state = 'Parking';
      return {
        nFloor: f,
        sFloorLabel: config.aFloorLabel[f - 1],
        fPositionMm: Math.round(c.pos * 10) / 10,
        fVelocity: Math.round(c.vel * 1000) / 1000,
        eDirection: en(DIR, moving ? (c.vel > 0 ? 'Up' : 'Down') : 'None'),
        eAnnounced: en(DIR, c.announced),
        eState: en(CARSTATE, state),
        eDoorState: en(DOORSTATE, c.buzzer ? 'Nudging' : c.door),
        fDoorPosition: Math.round(c.doorPos * 10) / 10,
        bDoorsClosedLocked: c.door === 'Closed',
        bLevel: isLevel(c),
        bBuzzer: !!c.buzzer,
        bAvailable: available(c),
        bOutOfService: c.oos,
        bObstructed: c.obstruction,
        fHeldOpenTime: Math.round(c.heldOpen * 100) / 100,
        nCommittedStops: c.stops.size,
        nNextStop: ns,
        aCarCallLamp: c.carLamp.slice(),
        aHallUpAssigned: range(N_FLOORS, (k) => sim.up[k] && sim.upCar[k] === i + 1),
        aHallDownAssigned: range(N_FLOORS, (k) => sim.down[k] && sim.downCar[k] === i + 1)
      };
    });
    const s = sim.scen;
    return {
      fSimTime: Math.round(sim.t * 1000) / 1000,
      nCycle: sim.cycle,
      fTimeScale: sim.scale,
      aCar: cars,
      stGroup: {
        aHallUpLamp: sim.up.slice(), aHallDownLamp: sim.down.slice(),
        aHallUpCar: sim.upCar.slice(), aHallDownCar: sim.downCar.slice(),
        nCallsServed: sim.served,
        fAvgWait: sim.served ? sim.waitSum / sim.served : 0,
        fMaxWait: sim.waitMax,
        nViolationCount: sim.violations,
        eFirstViolation: en(['None', 'MovingDoorsOpen', 'DoorsOpenNotLevel', 'OutOfRange', 'Overspeed', 'HallCallAssignment'], 'None'),
        nFirstViolationCar: 0
      },
      stScenario: {
        nScenario: s.n, bRunning: s.running, nStep: s.step, sMessage: s.msg, nPassed: s.passed, nFailed: s.failed,
        aResult: SCENARIOS.map((name, i) => {
          const r = s.results[i];
          return {
            sName: name, bDone: r.done, bPassed: r.passed, nChecks: r.checks.length,
            aCheck: range(6, (k) => r.checks[k] || { sName: '', fMeasured: 0, fExpected: 0, fTolerance: 0, bPassed: false })
          };
        })
      },
      stTask: { fCycleTimeUs: 1000, fExecTimeUs: sim.execUs, fExecTimeMaxUs: sim.execMax, nExceedCount: sim.exceed }
    };
  }

  // -----------------------------------------------------------------------------------------------
  // writes (names were already whitelisted by server.js; this parses them again to act on them)
  // -----------------------------------------------------------------------------------------------
  function write(name, value) {
    let m;
    if (name === 'GVL_Sim.fTimeScale') { sim.scale = value; return; }
    if ((m = /^GVL_Sim\.aHallUp\[(\d+)\]\.(bTap|bHold)$/.exec(name))) { if (value) hallTap('up', +m[1]); return; }
    if ((m = /^GVL_Sim\.aHallDown\[(\d+)\]\.(bTap|bHold)$/.exec(name))) { if (value) hallTap('down', +m[1]); return; }
    if ((m = /^GVL_Sim\.aCar\[(\d+)\]\.aFloor\[(\d+)\]\.(bTap|bHold)$/.exec(name))) { if (value) carTap(+m[1] - 1, +m[2]); return; }
    if ((m = /^GVL_Sim\.aCar\[(\d+)\]\.(stDoorOpen|stDoorClose)\.(bTap|bHold)$/.exec(name))) {
      const c = sim.cars[+m[1] - 1];
      if (m[2] === 'stDoorOpen') {
        if (m[3] === 'bHold') c.openHold = value; else if (value) c.openTapUntil = Date.now() + TAP_MS;
      } else {
        if (m[3] === 'bHold') c.closeHold = value; else if (value) c.closeTapUntil = Date.now() + TAP_MS;
      }
      return;
    }
    if ((m = /^GVL_Sim\.aCar\[(\d+)\]\.(bObstruction|bOutOfService)$/.exec(name))) {
      const ci = +m[1] - 1, c = sim.cars[ci];
      if (m[2] === 'bObstruction') c.obstruction = value;
      else { c.oos = value; if (value) { c.stops.clear(); c.carLamp.fill(false); reassignFrom(ci); } }
      return;
    }
    if (name === 'GVL_Test.nScenario') { sim.scen.n = value; return; }
    if (name === 'GVL_Test.nSeed') { sim.scen.seed = value; return; }
    if (name === 'GVL_Test.bStart') {
      if (value && sim.scen.n >= 1 && !sim.scen.running) {
        Object.assign(sim.scen, { running: true, step: 1, msg: 'Running scenario ' + sim.scen.n + ' (mock)', endAt: Date.now() + 3000 });
        sim.scen.results[sim.scen.n - 1] = { done: false, passed: false, checks: [] };
      }
      return;
    }
    if (name === 'GVL_Test.bStartAll') {
      if (value && !sim.scen.running) {
        sim.scen.n = 1;
        Object.assign(sim.scen, { running: true, step: 1, msg: 'Running all scenarios (mock)', endAt: Date.now() + 3000 });
        sim.scen.results[0] = { done: false, passed: false, checks: [] };
      }
      return;
    }
    if (name === 'GVL_Test.bAbort') { if (value && sim.scen.running) { sim.scen.running = false; sim.scen.msg = 'Aborted'; sim.scen.step = 0; } return; }
    if (name === 'GVL_Test.bResetViolations') { if (value) sim.violations = 0; return; }
    if (name === 'GVL_Test.bResetStats') { if (value) { sim.served = 0; sim.waitSum = 0; sim.waitMax = 0; sim.execMax = sim.execUs; } return; }
    throw new Error('mock: unknown symbol ' + name);
  }

  const api = Object.assign(ev, {
    start() {
      connected = true;
      timer = setInterval(tick, TICK_MS);
      timer.unref();
      setImmediate(() => ev.emit('changed'));
    },
    async stop() { clearInterval(timer); connected = false; },
    isConnected() { return connected; },
    async readConfig() { if (!connected) throw new Error('PLC not connected (mock restart)'); return JSON.parse(JSON.stringify(config)); },
    async readStatus() { if (!connected) throw new Error('PLC not connected (mock restart)'); return buildStatus(); },
    async readInputs() {
      if (!connected) throw new Error('PLC not connected (mock restart)');
      return { aCar: sim.cars.map((c) => ({ bObstruction: !!c.obstruction, bOutOfService: !!c.oos })) };
    },
    async write(name, value) { if (!connected) throw new Error('PLC not connected (mock restart)'); write(name, value); },
    /** Mock only (POST /api/_mock/restart): drop the connection for 1.5 s, reset the simulation, signal symbol change. */
    simulateRestart() {
      log('mock: simulating PLC restart');
      connected = false;
      ev.emit('lost');
      setTimeout(() => { reset(); connected = true; ev.emit('changed'); }, 1500);
    }
  });
  return api;
}

module.exports = { createMock };
