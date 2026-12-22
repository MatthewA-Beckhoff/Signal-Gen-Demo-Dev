'use strict';
// Mock of the Node service for checking the page without a PLC (Phases 9/10). Never touches ADS.
// Serves app/public and speaks the page's WebSocket protocol with a crude simulated building.
//
//   node tests/tools/mock-server.js [--port 8090] [--floors 15] [--ph 10] [--no-auto] [--flap 30]
//
// --no-auto   no random calls and no periodic trip to floor 13
// --flap N    every N s report the PLC as disconnected for 4 s (checks WEB-5 on the page)

const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : def;
};
const PORT = Number(opt('port', 8090));
const AUTO = !args.includes('--no-auto');
const FLAP_S = Number(opt('flap', 0));
const PUBLIC = path.resolve(__dirname, '..', '..', 'public');

const NUM_CARS = 4;
const MAX_FLOORS = 64;
const EVIL_FLOOR = 13;
const DT = 0.05;              // s per simulation step
const STATE_MS = 100;         // state push period
const CMD = { HallCall: 1, CarCall: 2, DoorOpenPress: 3, DoorOpenRelease: 4, DoorClose: 5, SetObstruction: 6, SetLoad: 7, EnterPin: 8, ApplyConfig: 9, ResetDiagnostics: 10 };
const CMD_BY_NAME = CMD;
const DIR = { None: 0, Up: 1, Down: 2 };
const DOOR = { Closed: 0, Opening: 1, Open: 2, Closing: 3 };
const CAR = { Idle: 0, Moving: 1, Stopping: 2, AtFloor: 3, Parking: 4 };

const params = {
  nFloors: Number(opt('floors', 15)), nPenthouseFloor: Number(opt('ph', 10)), sPenthousePin: '1010', tAuthTimeout: 10000,
  nPriorityMax: 5, fPriorityCostWeight: 5, tStopPenalty: 10000, tReversePenalty: 15000, tLoadPenaltyMax: 10000,
  tDispatchInterval: 500, tReassignHysteresis: 10000, tDoorOpen: 2000, tDoorClose: 3000, tDwell: 3000,
  fLevelTolerance: 0.005, tParkDelay: 30000, fRatedSpeed: 2.5, fAccel: 1.0, fJerk: 2.0, fFloorHeight: 3.5,
  fGLimit: 0.15, fRatedLoad: 1000, fFullLoadPercent: 80,
};

const newCall = () => ({ bLamp: false, nPriority: 0, nAssignedCar: 0, bAuthorised: false });
const state = {
  nHeartbeat: 0, nConfigRevision: 1, nFloorsActive: 0, nPenthouseActive: 0, fFloorHeightActive: 0, fCycleTime: 0.01,
  aCar: [], aHall: [],
  stDiag: {
    nGLimitViolations: 0, bGLimitClamped: false, nParamClampCount: 0, sLastParamClamp: '', nRejectedCommands: 0,
    sLastRejectReason: '', nWrongPinCount: 0, nAuthTimeouts: 0, fActiveAccelLimit: 1.0, nAssignmentChanges: 0,
    nCommandCount: 0, bHallAuthorised: false,
  },
};
for (let f = 0; f < MAX_FLOORS; f++) {
  state.aHall.push({ stUp: newCall(), stDown: newCall(), aLantern: [0, 0, 0, 0], aChimeCount: [0, 0, 0, 0] });
}
const sim = [];   // per-car private sim data
for (let c = 0; c < NUM_CARS; c++) {
  state.aCar.push({
    nFloor: 1, fPosition: 0, fVelocity: 0, fAccel: 0, eDirection: 0, eCarState: CAR.Idle, eDoorState: DOOR.Closed,
    fDoorPosition: 0, bDoorCreak: false, fLoadKg: 0, bFullLoad: false, bOverload: false, bObstructed: false,
    bExpress: false, nParkTarget: 0, nNextStop: 0, nStopCount: 0, aCarCall: new Array(MAX_FLOORS).fill(false),
    bAuthorised: false, nEvilArrivalCount: 0, stLastTrip: {},
  });
  sim.push({ target: 0, timer: 0, holdOpen: false, hallServe: null, authUntil: 0 });
}
let hallAuthUntil = 0;

function applyConfig() {
  state.nFloorsActive = Math.min(MAX_FLOORS, Math.max(2, params.nFloors));
  state.nPenthouseActive = params.nPenthouseFloor > 0 && params.nPenthouseFloor <= state.nFloorsActive ? params.nPenthouseFloor : 0;
  state.fFloorHeightActive = params.fFloorHeight;
  for (const h of state.aHall) { h.stUp = newCall(); h.stDown = newCall(); h.aLantern = [0, 0, 0, 0]; }
  state.aCar.forEach((car, i) => {
    car.aCarCall.fill(false);
    car.nFloor = Math.min(car.nFloor, state.nFloorsActive);
    car.fPosition = (car.nFloor - 1) * state.fFloorHeightActive;
    sim[i].target = 0;
  });
}
applyConfig();

const floorPos = (f) => (f - 1) * state.fFloorHeightActive;
const pending = (c) => {
  const car = state.aCar[c];
  const calls = [];
  for (let f = 1; f <= state.nFloorsActive; f++) if (car.aCarCall[f - 1]) calls.push(f);
  for (let f = 1; f <= state.nFloorsActive; f++) {
    const h = state.aHall[f - 1];
    if (h.stUp.nAssignedCar === c + 1 || h.stDown.nAssignedCar === c + 1) calls.push(f);
  }
  return calls;
};

function step() {
  state.nHeartbeat += 5;
  const now = Date.now();
  if (state.stDiag.bHallAuthorised && now > hallAuthUntil) { state.stDiag.bHallAuthorised = false; state.stDiag.nAuthTimeouts++; }
  // Assign unassigned hall calls to the nearest car (no real dispatching).
  for (let f = 1; f <= state.nFloorsActive; f++) {
    for (const key of ['stUp', 'stDown']) {
      const call = state.aHall[f - 1][key];
      if (!call.bLamp || call.nAssignedCar) continue;
      let best = 0; let bestD = Infinity;
      state.aCar.forEach((car, i) => {
        if (car.bOverload || car.bFullLoad) return;
        const d = Math.abs(car.nFloor - f) + pending(i).length * 3 - call.nPriority;
        if (d < bestD) { bestD = d; best = i + 1; }
      });
      call.nAssignedCar = best;
    }
  }
  state.aCar.forEach((car, i) => stepCar(car, sim[i], i, now));
}

function stepCar(car, s, i, now) {
  if (car.bAuthorised && now > s.authUntil) { car.bAuthorised = false; state.stDiag.nAuthTimeouts++; }
  car.bFullLoad = car.fLoadKg >= params.fRatedLoad * params.fFullLoadPercent / 100;
  car.bOverload = car.fLoadKg > params.fRatedLoad;
  const doorOpenS = params.tDoorOpen / 1000 * (car.bDoorCreak ? 2 : 1);
  switch (car.eDoorState) {
    case DOOR.Opening:
      car.fDoorPosition = Math.min(1, car.fDoorPosition + DT / doorOpenS);
      if (car.fDoorPosition >= 1) { car.eDoorState = DOOR.Open; car.bDoorCreak = false; s.timer = params.tDwell / 1000; }
      return;
    case DOOR.Open:
      if (s.holdOpen || car.bOverload || car.bObstructed) s.timer = params.tDwell / 1000;
      s.timer -= DT;
      if (s.timer <= 0) car.eDoorState = DOOR.Closing;
      return;
    case DOOR.Closing:
      if (car.bObstructed || s.holdOpen) { car.eDoorState = DOOR.Opening; return; }
      car.fDoorPosition = Math.max(0, car.fDoorPosition - DT / (params.tDoorClose / 1000));
      if (car.fDoorPosition <= 0) {
        car.eDoorState = DOOR.Closed;
        state.aHall[car.nFloor - 1].aLantern[i] = 0;
      }
      return;
    default: break;
  }
  if (!s.target) {
    const calls = pending(i);
    if (!calls.length) { car.eCarState = CAR.Idle; car.eDirection = DIR.None; car.nNextStop = 0; return; }
    calls.sort((a, b) => Math.abs(a - car.nFloor) - Math.abs(b - car.nFloor));
    s.target = calls[0];
    if (car.bOverload) { s.target = 0; return; }
  }
  const goal = floorPos(s.target);
  const d = goal - car.fPosition;
  car.nNextStop = s.target;
  if (Math.abs(d) < 0.01) {
    car.fPosition = goal; car.fVelocity = 0; car.nFloor = s.target; car.eCarState = CAR.AtFloor;
    arrive(car, s, i);
    return;
  }
  car.eDirection = d > 0 ? DIR.Up : DIR.Down;
  const vmax = Math.min(params.fRatedSpeed, Math.sqrt(2 * params.fAccel * Math.abs(d)));
  const v = Math.min(vmax, Math.abs(car.fVelocity) + params.fAccel * DT);
  car.fVelocity = Math.sign(d) * v;
  car.fPosition += Math.sign(d) * Math.min(Math.abs(d), v * DT);
  car.eCarState = CAR.Moving;
  const passed = Math.floor(car.fPosition / state.fFloorHeightActive + 1e-6) + 1;
  car.nFloor = car.eDirection === DIR.Up ? passed : Math.ceil(car.fPosition / state.fFloorHeightActive - 1e-6) + 1;
}

function arrive(car, s, i) {
  const f = s.target;
  s.target = 0;
  car.aCarCall[f - 1] = false;
  const h = state.aHall[f - 1];
  for (const [key, dir] of [['stUp', DIR.Up], ['stDown', DIR.Down]]) {
    if (h[key].bLamp && h[key].nAssignedCar === i + 1) {
      h[key] = newCall();
      h.aLantern[i] = dir;
      h.aChimeCount[i]++;
    }
  }
  car.nStopCount++;
  car.eDoorState = DOOR.Opening;
  if (f === EVIL_FLOOR && state.nFloorsActive >= EVIL_FLOOR) { car.bDoorCreak = true; car.nEvilArrivalCount++; }
  if (car.bExpress && f === state.nPenthouseActive) car.bExpress = false;
}

function reject(reason) {
  state.stDiag.nRejectedCommands++;
  state.stDiag.sLastRejectReason = reason;
  return { accepted: false, reason };
}

function command(cmd) {
  state.stDiag.nCommandCount++;
  const eCmd = typeof cmd.eCmd === 'string' ? CMD_BY_NAME[cmd.eCmd] : cmd.eCmd;
  const nF = state.nFloorsActive;
  const ci = cmd.nCar - 1;
  const car = state.aCar[ci];
  const needsCar = [CMD.CarCall, CMD.DoorOpenPress, CMD.DoorOpenRelease, CMD.DoorClose, CMD.SetObstruction, CMD.SetLoad].includes(eCmd);
  if (needsCar && !car) return reject('invalid car');
  switch (eCmd) {
    case CMD.HallCall: {
      if (!(cmd.nFloor >= 1 && cmd.nFloor <= nF)) return reject('invalid floor');
      if ((cmd.eDir === DIR.Up && cmd.nFloor === nF) || (cmd.eDir === DIR.Down && cmd.nFloor === 1) || !cmd.eDir) return reject('no such hall button');
      if (cmd.nFloor === state.nPenthouseActive && !state.stDiag.bHallAuthorised) return reject('penthouse hall panel not authorised');
      const call = state.aHall[cmd.nFloor - 1][cmd.eDir === DIR.Up ? 'stUp' : 'stDown'];
      if (call.bLamp) call.nPriority = Math.min(params.nPriorityMax, call.nPriority + 1);
      else Object.assign(call, { bLamp: true, nPriority: 0, nAssignedCar: 0 });
      if (cmd.nFloor === state.nPenthouseActive) state.stDiag.bHallAuthorised = false;
      return { accepted: true, reason: '' };
    }
    case CMD.CarCall:
      if (!(cmd.nFloor >= 1 && cmd.nFloor <= nF)) return reject('invalid floor');
      if (cmd.nFloor === state.nPenthouseActive) {
        if (!car.bAuthorised) return reject('penthouse not authorised');
        car.bAuthorised = false; car.bExpress = true;
      }
      if (cmd.nFloor === car.nFloor && car.eDoorState !== DOOR.Closed) { car.eDoorState = DOOR.Opening; return { accepted: true, reason: 'acts as Door Open' }; }
      car.aCarCall[cmd.nFloor - 1] = true;
      return { accepted: true, reason: '' };
    case CMD.DoorOpenPress:
      if (Math.abs(car.fVelocity) > 0) return reject('car moving');
      sim[ci].holdOpen = true;
      if (car.eDoorState !== DOOR.Open) car.eDoorState = DOOR.Opening;
      return { accepted: true, reason: '' };
    case CMD.DoorOpenRelease:
      sim[ci].holdOpen = false;
      return { accepted: true, reason: '' };
    case CMD.DoorClose:
      if (car.bObstructed) return reject('obstructed');
      if (car.bOverload) return reject('overloaded');
      if (car.eDoorState === DOOR.Open) sim[ci].timer = 0;
      return { accepted: true, reason: '' };
    case CMD.SetObstruction:
      car.bObstructed = cmd.fValue >= 0.5;
      return { accepted: true, reason: '' };
    case CMD.SetLoad:
      car.fLoadKg = Math.max(0, Number(cmd.fValue) || 0);
      return { accepted: true, reason: '' };
    case CMD.EnterPin:
      if (cmd.sText !== params.sPenthousePin) { state.stDiag.nWrongPinCount++; return reject('wrong PIN'); }
      if (cmd.nCar === 0) { state.stDiag.bHallAuthorised = true; hallAuthUntil = Date.now() + params.tAuthTimeout; return { accepted: true, reason: '' }; }
      if (!car) return reject('invalid car');
      car.bAuthorised = true; sim[ci].authUntil = Date.now() + params.tAuthTimeout;
      return { accepted: true, reason: '' };
    case CMD.ApplyConfig:
      if (state.aCar.some((c) => c.eCarState === CAR.Moving || c.eDoorState !== DOOR.Closed)) return reject('cars not idle with doors closed');
      applyConfig();
      state.nConfigRevision++;
      return { accepted: true, reason: `applied ${state.nFloorsActive} floors` };
    case CMD.ResetDiagnostics:
      Object.assign(state.stDiag, { nGLimitViolations: 0, bGLimitClamped: false, nParamClampCount: 0, sLastParamClamp: '', nRejectedCommands: 0, sLastRejectReason: '', nWrongPinCount: 0, nAuthTimeouts: 0, nAssignmentChanges: 0 });
      return { accepted: true, reason: '' };
    default:
      return reject('not implemented in mock');
  }
}

function setParams(partial) {
  for (const [k, v] of Object.entries(partial || {})) {
    if (!(k in params)) return { accepted: false, reason: `unknown parameter ${k}` };
    params[k] = v;
  }
  if (params.fGLimit > 10) { params.fGLimit = 10; state.stDiag.bGLimitClamped = true; state.stDiag.nParamClampCount++; state.stDiag.sLastParamClamp = 'fGLimit > 10 g → 10 g'; }
  if (params.nFloors > MAX_FLOORS || params.nFloors < 2) { params.nFloors = Math.min(MAX_FLOORS, Math.max(2, params.nFloors)); state.stDiag.nParamClampCount++; state.stDiag.sLastParamClamp = 'nFloors clamped'; }
  state.stDiag.fActiveAccelLimit = Math.min(params.fAccel, params.fGLimit * 9.80665);
  return { accepted: true, reason: '' };
}

// HTTP static files
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.ico': 'image/x-icon' };
const server = http.createServer((req, res) => {
  const url = decodeURIComponent((req.url || '/').split('?')[0]);
  const file = path.resolve(PUBLIC, `.${url === '/' ? '/index.html' : url}`);
  if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); res.end(); return; }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); res.end('not found'); return; }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(data);
  });
});

let plcConnected = true;
const wss = new WebSocketServer({ server });
const broadcast = (msg) => { const s = JSON.stringify(msg); for (const ws of wss.clients) if (ws.readyState === 1) ws.send(s); };
wss.on('connection', (ws) => {
  ws.send(JSON.stringify({ type: 'connection', connected: plcConnected, reason: plcConnected ? '' : 'mock flap' }));
  ws.send(JSON.stringify({ type: 'params', params }));
  ws.on('message', (data) => {
    let msg;
    try { msg = JSON.parse(data); } catch { ws.send(JSON.stringify({ type: 'error', message: 'bad JSON' })); return; }
    if (!plcConnected) { ws.send(JSON.stringify({ type: 'error', id: msg.id, message: 'PLC not connected' })); return; }
    if (msg.type === 'command') {
      const r = command(msg.cmd || {});
      ws.send(JSON.stringify({ type: 'ack', id: msg.id, accepted: r.accepted, reason: r.reason, seq: state.stDiag.nCommandCount }));
    } else if (msg.type === 'params') {
      const r = setParams(msg.params);
      ws.send(JSON.stringify({ type: 'ack', id: msg.id, accepted: r.accepted, reason: r.reason, seq: null }));
      broadcast({ type: 'params', params });
    } else {
      ws.send(JSON.stringify({ type: 'error', id: msg.id, message: `unknown type ${msg.type}` }));
    }
  });
});

setInterval(step, DT * 1000);
setInterval(() => { if (plcConnected) broadcast({ type: 'state', state }); }, STATE_MS);
if (AUTO) {
  // Random traffic, and car 1 visits floor 13 about every 20 s.
  setInterval(() => {
    const n = state.nFloorsActive;
    const f = 1 + Math.floor(Math.random() * n);
    const dir = f === n ? DIR.Down : f === 1 ? DIR.Up : (Math.random() < 0.5 ? DIR.Up : DIR.Down);
    if (f !== state.nPenthouseActive) command({ eCmd: CMD.HallCall, nFloor: f, eDir: dir });
    const c = 2 + Math.floor(Math.random() * 3);
    command({ eCmd: CMD.CarCall, nCar: c, nFloor: 1 + Math.floor(Math.random() * n) });
  }, 4000);
  setInterval(() => {
    if (state.nFloorsActive < EVIL_FLOOR) return;
    const car = state.aCar[0];
    command({ eCmd: CMD.CarCall, nCar: 1, nFloor: car.nFloor === EVIL_FLOOR ? 1 : EVIL_FLOOR });
  }, 20000);
}
if (FLAP_S > 0) {
  setInterval(() => {
    plcConnected = false;
    broadcast({ type: 'connection', connected: false, reason: 'mock flap' });
    setTimeout(() => { plcConnected = true; broadcast({ type: 'connection', connected: true }); }, 4000);
  }, FLAP_S * 1000);
}

server.listen(PORT, '127.0.0.1', () => {
  console.log(`mock service on http://127.0.0.1:${PORT}/  floors=${state.nFloorsActive} auto=${AUTO} flap=${FLAP_S || 'off'}`);
});
