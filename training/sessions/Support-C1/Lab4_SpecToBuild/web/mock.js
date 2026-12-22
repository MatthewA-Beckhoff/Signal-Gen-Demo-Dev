// MOCK=1 only: a small fake of the PLC for developing the page without a target. It is NOT a
// model of the real control logic: cars drive straight to the nearest call, and just enough of
// the commands is understood to show every state of the page. Never use it for verification of the PLC.

const CARS = 4, FLOORS = 15, SIM_DT = 0.1;

export function createMockSource({ log = () => {} } = {}) {
  let timer = null;
  let handlers = { onStatus() {}, onState() {} };
  let connected = false;
  const freeze = process.env.MOCK_FREEZE === '1'; // status stops changing: shows the "no new cycle" state

  const params = {
    fFloorHeight: 3.2, fTopSpeed: 2.5, fAcceleration: 1.0, fRecoverySpeed: 0.5, fRatedLoad: 1150,
    fDoorOpenTime: 2.5, fDoorCloseTime: 3.0, fMinOpenCar: 3.0, fMinNotifyHall: 6.6, fWaitCar: 5.0, fWaitHall: 9.0,
    fNudgeDelay: 20, fNudgeSpeed: 0.4, fCreakySpeed: 0.6,
    fReassignMargin: 5, fBypassLoad: 0.8, fIdleTime: 10, fWeightLobby: 5, fWeightPool: 3, fWeightOther: 1,
    fCredentialTime: 10, fPoolOpens: 21600, fPoolCloses: 79200, fPassengerMass: 75,
  };
  const op = { bFireAlarm: false, nAlarmFloor: 5, bPranks: true, bTraffic: false, fTrafficRate: 10, bClockPaused: false, fClockSpeed: 1 };
  const s = { cycle: 1000, t: 0, clock: 12 * 3600, applied: 0, rejected: 0, sRejected: '', recall: 0, recallRefusal: 0, recallRefusalUntil: 0 };
  const stats = { nHallServed: 0, nCarServed: 0, anTrips: [0, 0, 0, 0] };
  const mkCar = (i) => ({
    pos: [0, 12, 25.6, 44.8][i], vel: 0, door: 0, doorTimer: 0, targets: new Set(), dir: 0, mode: 0, held: false, alive: 0,
    manualLoad: 0, obstruction: false, oos: false, auth: 0, refusal: 0, refusedFloor: 0, refusalUntil: 0, prank: 0, flicker: false,
  });
  const cars = Array.from({ length: CARS }, (_, i) => mkCar(i));
  const hall = { up: Array(FLOORS + 1).fill(0), down: Array(FLOORS + 1).fill(0) }; // 0 = off, else car number
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const poolOpen = () => s.clock >= params.fPoolOpens && s.clock < params.fPoolCloses;
  const floorOf = (c) => Math.round(c.pos / params.fFloorHeight) + 1;

  function write(path, value) {
    let m;
    if ((m = /^GVL_Hmi\.aCars\[(\d)\]\.(\w+)(?:\[(\d+)\])?$/.exec(path))) {
      const c = cars[Number(m[1]) - 1];
      const field = m[2], idx = m[3] ? Number(m[3]) : 0;
      if (field === 'abFloor') {
        if (c.mode === 5 || c.mode === 4) { c.refusal = c.mode === 5 ? 8 : 7; c.refusedFloor = idx; c.refusalUntil = s.t + 2; }
        else if (idx === 15 && c.auth <= 0) { c.refusal = 1; c.refusedFloor = idx; c.refusalUntil = s.t + 2; }
        else if (idx === 2 && !poolOpen()) { c.refusal = 2; c.refusedFloor = idx; c.refusalUntil = s.t + 2; }
        else { if (idx === 15) c.auth = 0; c.targets.add(idx); }
      } else if (field === 'bOpenHeld') c.held = value;
      else if (field === 'nOpenAlive') c.alive = value;
      else if (field === 'bCredential') c.auth = params.fCredentialTime;
      else if (field === 'bFault') c.mode = 5;
      else if (field === 'bFaultReset' && c.mode === 5) c.mode = 0;
      else if (field === 'bOutOfService') c.oos = value;
      else if (field === 'bObstruction') c.obstruction = value;
      else if (field === 'fManualLoad') c.manualLoad = value;
    } else if ((m = /^GVL_Hmi\.abHall(Up|Down)\[(\d+)\]$/.exec(path))) {
      const list = m[1] === 'Up' ? hall.up : hall.down, f = Number(m[2]);
      if (!list[f]) {
        const c = cars.map((car, i) => [Math.abs(car.pos / params.fFloorHeight + 1 - f), i + 1]).sort((a, b) => a[0] - b[0])[0];
        list[f] = c[1];
      }
    } else if ((m = /^GVL_Hmi\.stOperator\.(\w+)$/.exec(path))) {
      const f = m[1];
      if (f === 'bRecallReset') { if (op.bFireAlarm) { s.recallRefusal = 11; s.recallRefusalUntil = s.t + 3; } else s.recall = 0; }
      else if (f === 'bSetClock') { /* fClockTime was written just before */ }
      else if (f === 'fClockTime') s.clock = value;
      else if (f === 'bResetStatistics') { stats.nHallServed = 0; stats.nCarServed = 0; stats.anTrips = [0, 0, 0, 0]; }
      else if (f === 'bApplySettings') applySettings();
      else op[f] = value;
      if (f === 'bFireAlarm' && value) s.recall = op.nAlarmFloor === 1 ? 3 : 1;
    } else if ((m = /^GVL_Hmi\.stRequested\.(\w+)$/.exec(path))) {
      requested[m[1]] = value;
    } else throw new Error(`mock: unknown path ${path}`);
  }
  const requested = {};
  function applySettings() {
    // Stand-in rule so both outcomes can be shown: ADA minimum for the open time.
    if (requested.fMinOpenCar < 3) { s.rejected++; s.sRejected = 'fMinOpenCar'; return; }
    Object.assign(params, requested);
    s.applied++; s.sRejected = '';
  }

  function stepCar(c, i) {
    const fh = params.fFloorHeight;
    const recallFloor = s.recall;
    if (c.auth > 0) c.auth = Math.max(0, c.auth - SIM_DT);
    if (c.mode !== 5 && c.mode !== 4 && c.mode !== 3 && c.oos) c.mode = 1;
    if (c.mode === 1 && !c.oos) c.mode = 0;
    if (recallFloor && c.mode !== 5) { c.mode = 4; c.targets = new Set([recallFloor]); }
    if (!recallFloor && c.mode === 4) c.mode = 0;
    const load = c.manualLoad;
    if (c.mode === 0 && load > params.fRatedLoad) c.mode = 3;
    if (c.mode === 3 && load <= params.fRatedLoad) c.mode = 0;
    // Doors
    const moving = Math.abs(c.vel) > 0.01;
    const atFloor = !moving && Math.abs(c.pos / fh - Math.round(c.pos / fh)) < 0.002;
    if (c.doorTimer > 0) {
      c.door = Math.min(1, c.door + SIM_DT / params.fDoorOpenTime);
      c.doorTimer -= SIM_DT;
      if (c.held || c.mode === 3 || (c.mode === 4 && atFloor)) c.doorTimer = Math.max(c.doorTimer, 1);
    } else if (c.door > 0) {
      c.door = c.obstruction ? Math.max(c.door, 0.3) : Math.max(0, c.door - SIM_DT / params.fDoorCloseTime);
      if (c.obstruction && c.door <= 0.3) c.door = Math.min(1, c.door + 0.2);
    }
    if (c.mode === 5) { c.vel = 0; return; }
    // Targets: own targets plus hall calls assigned to this car
    const want = new Set(c.targets);
    if (!recallFloor && c.mode === 0) {
      for (let f = 1; f <= FLOORS; f++) if (hall.up[f] === i + 1 || hall.down[f] === i + 1) want.add(f);
    }
    if (c.door > 0 || c.doorTimer > 0 || want.size === 0 || c.mode === 3 || c.mode === 1) {
      c.vel = 0;
      if (atFloor && c.mode === 1 && c.door === 0) c.targets.clear();
      return;
    }
    const here = c.pos / fh + 1;
    const target = [...want].sort((a, b) => Math.abs(a - here) - Math.abs(b - here))[0];
    const diff = (target - 1) * fh - c.pos;
    if (Math.abs(diff) < 0.02) {
      c.pos = (target - 1) * fh; c.vel = 0; c.targets.delete(target);
      if (hall.up[target] === i + 1 || hall.down[target] === i + 1) { hall.up[target] = 0; hall.down[target] = 0; stats.nHallServed++; }
      stats.nCarServed++; stats.anTrips[i]++;
      c.doorTimer = 4; c.dir = 0;
      if (target === 13 && op.bPranks && !recallFloor) c.prank = 1 + ((stats.nCarServed) % 6);
      return;
    }
    c.dir = Math.sign(diff);
    const v = Math.min(params.fTopSpeed, Math.sqrt(2 * params.fAcceleration * Math.abs(diff)) + 0.1);
    c.vel = c.dir * Math.max(0.3, v);
    c.pos = clamp(c.pos + c.vel * SIM_DT, 0, (FLOORS - 1) * fh);
    if (Math.abs((target - 1) * fh - c.pos) < Math.abs(c.vel) * SIM_DT) c.pos = (target - 1) * fh;
    if (c.door === 0) c.prank = 0;
  }

  function tick() {
    if (freeze) return;
    s.cycle = (s.cycle + 1) >>> 0;
    s.t += SIM_DT;
    if (!op.bClockPaused) s.clock = (s.clock + SIM_DT * op.fClockSpeed) % 86400;
    cars.forEach(stepCar);
    handlers.onStatus(snapshot());
  }

  function snapshot() {
    const theme = op.bPranks && !s.recall;
    const carStatus = cars.map((c, i) => {
      const load = c.manualLoad + (c.door > 0.9 ? 0 : 0);
      const flick = theme && c.prank > 0 && Math.floor(s.t * 2) % 3 === 0; // slow: below 3 flashes a second
      return {
        fPosition: c.pos, fVelocity: c.vel, fDoorOpening: c.door, fLoad: load, fLoadShare: load / params.fRatedLoad,
        fAuthorized: c.auth,
        abCalls: Array.from({ length: FLOORS }, (_, f) => c.targets.has(f + 1)),
        eMode: c.mode, eState: Math.abs(c.vel) > 0.01 ? 1 : (c.door > 0 || c.doorTimer > 0 ? 2 : 0),
        eDoor: c.doorTimer > 0 ? (c.door < 1 ? 1 : 2) : (c.door > 0 ? 3 : 0),
        eDirection: c.dir, eLantern: c.doorTimer > 0 ? (c.dir || 1) : 0,
        nFloor: floorOf(c), nTarget: [...c.targets][0] || 0, nParkFloor: 0, nPassengers: 0,
        eCallRefusal: s.t < c.refusalUntil ? c.refusal : 0, nRefusedFloor: s.t < c.refusalUntil ? c.refusedFloor : 0,
        eDoorRefusal: 0, nPrank: theme ? c.prank : 0, bFlicker: flick,
        bCloseLit: false, bOpenLit: c.held, bBuzzer: c.mode === 3, bObstructed: c.obstruction && c.door > 0, bIdle: c.targets.size === 0, fManualLoad: c.manualLoad ?? 0, bOutOfService: !!c.oos, bObstruction: !!c.obstruction,
      };
    });
    const floors = Array.from({ length: FLOORS }, (_, i) => {
      const f = i + 1;
      const call = (list, ok) => ({ bActive: ok && !!list[f], nCar: ok ? list[f] : 0, fEta: ok && list[f] ? 5 + ((f * 7) % 20) : 0, fWait: 3 });
      return { stUp: call(hall.up, f < FLOORS), stDown: call(hall.down, f > 1), nWaiting: op.bTraffic ? (f * 3) % 4 : 0 };
    });
    return {
      nCycle: s.cycle, fTime: s.t, aCars: carStatus, aFloors: floors, stParameters: { ...params },
      stStatistics: { fAverageWait: 11.4, fLongestWait: 38.2, nHallServed: stats.nHallServed, nCarServed: stats.nCarServed, anTrips: stats.anTrips },
      fClock: s.clock, fClockSpeed: op.fClockSpeed, fTrafficRate: op.fTrafficRate, fExecTime: 0.21, fExecTimeMax: 0.4, nOverruns: 0,
      anViolations: [0, 0, 0, 0, 0], nWaiting: op.bTraffic ? 6 : 0, nRiding: op.bTraffic ? 3 : 0,
      nAlarmFloor: op.nAlarmFloor, nRecallFloor: s.recall, eRecallRefusal: s.t < s.recallRefusalUntil ? s.recallRefusal : 0,
      nApplied: s.applied, nRejected: s.rejected, sRejected: s.sRejected,
      bReady: true, bConfigError: false, bFireAlarm: op.bFireAlarm, bFireRecall: !!s.recall, bClockPaused: op.bClockPaused,
      bPoolOpen: poolOpen(), bPranks: op.bPranks, bTheme: theme, bTraffic: op.bTraffic,
    };
  }

  return {
    start(h) {
      handlers = h;
      log('MOCK: fake PLC data, no ADS connection');
      connected = true;
      h.onState(true);
      timer = setInterval(tick, 100);
    },
    stop() { clearInterval(timer); },
    isConnected: () => connected,
    async write(path, value) { write(path, value); },
  };
}
