'use strict';
// T-10 (PH-1…5): penthouse car call without PIN / wrong PIN / correct PIN. With the correct PIN the car goes express:
// non-stop to PH, ignoring hall calls registered on its way, other car calls rejected.
// Authorisation timeout: tAuthTimeout (10 s) ± one cycle, measured in PLC cycles (heartbeat), not wall clock.
// Express down: an authorised PH hall call is answered by an empty car travelling non-stop to PH.
const { DIR, DOOR } = require('../../lib/plc');
const { car, fmt, DEFAULT_PARAMS: P } = require('../helpers');
const S = require('../lib/scenario');

const WRONG_PIN = '9999';
const HALL_PANEL = 0;
const UP_PLACEMENT = { 1: 1, 2: 15, 3: 14, 4: 12 };
const UP_HALL_CALLS = [3, 5, 7];              // Up calls on car 1's way to PH
const UP_REJECT_CALL = 5;                     // car call refused while express
const DOWN_PLACEMENT = { 1: 15, 2: 1, 3: 2, 4: 3 };
const AUTH_CAR = 2;                           // panel used for the timeout measurement
const AUTH_RESOLUTION_CYCLES = 4;             // max width of the measured interval for a conclusive result

const ackText = (a) => (a.accepted ? 'Accepted' : `Rejected '${a.reason}'`);

async function waitNoAuth(plc) {
  return S.watch(plc, {
    until: (s) => !s.stDiag.bHallAuthorised && s.aCar.every((c) => !c.bAuthorised),
    timeoutMs: S.wallTimeout(S.secs(P.tAuthTimeout) + 1),
    pollMs: 100,
  });
}

async function expressUp(ctx, PH) {
  const { plc } = ctx;
  const N = 1;
  const s0 = await S.placeCars(plc, UP_PLACEMENT);
  const d0 = s0.stDiag;

  // a) no PIN
  const a1 = await S.carCall(plc, N, PH);
  ctx.check(`car call PH (${PH}) without PIN`, ackText(a1), "Rejected ('…authoris…')", !a1.accepted && /authori/i.test(a1.reason));
  // b) wrong PIN
  const w = await S.enterPin(plc, N, WRONG_PIN);
  const sW = await plc.state();
  ctx.check(`EnterPin car ${N} wrong PIN`, ackText(w), 'Rejected', !w.accepted);
  ctx.check('nWrongPinCount', `+${sW.stDiag.nWrongPinCount - d0.nWrongPinCount}`, '+1', sW.stDiag.nWrongPinCount - d0.nWrongPinCount === 1);
  ctx.check(`car ${N} bAuthorised after wrong PIN`, car(sW, N).bAuthorised, false, car(sW, N).bAuthorised === false);
  const a2 = await S.carCall(plc, N, PH);
  ctx.check('car call PH after wrong PIN', ackText(a2), 'Rejected', !a2.accepted);
  // c) correct PIN
  const ok = await S.enterPin(plc, N, P.sPenthousePin);
  const sA = await plc.state();
  ctx.check(`EnterPin car ${N} correct PIN`, ackText(ok), 'Accepted', ok.accepted);
  ctx.check(`car ${N} bAuthorised`, car(sA, N).bAuthorised, true, car(sA, N).bAuthorised === true);
  const trip0 = car(sA, N).stLastTrip.nTripCount;
  const stops0 = car(sA, N).nStopCount;
  const chime0 = UP_HALL_CALLS.map((f) => S.chime(sA, f, N));
  const a3 = await S.carCall(plc, N, PH);
  const sP = await plc.state();
  ctx.check('car call PH with PIN', ackText(a3), 'Accepted', a3.accepted);
  if (!a3.accepted) return;
  ctx.check('authorisation consumed', car(sP, N).bAuthorised, false, car(sP, N).bAuthorised === false);
  ctx.check('PH car call lamp', S.carCallLamp(sP, N, PH), true, S.carCallLamp(sP, N, PH) === true);

  // Hall calls on the way, and a car call the express car must refuse.
  const hAcks = [];
  for (const f of UP_HALL_CALLS) hAcks.push(await S.hallCallCmd(plc, f, DIR.Up));
  ctx.check(`hall calls ${UP_HALL_CALLS.join(', ')} Up registered`, `${hAcks.filter((a) => a.accepted).length} of ${hAcks.length}`, `${hAcks.length}`, hAcks.every((a) => a.accepted));
  const rej = await S.carCall(plc, N, UP_REJECT_CALL);
  ctx.check(`car call ${UP_REJECT_CALL} while express`, ackText(rej), 'Rejected', !rej.accepted);

  let expressSeen = false;
  let assignedToCar = false;
  const r = await S.watch(plc, {
    timeoutMs: S.tripTimeout(PH),
    pollMs: 100,
    onState: (s) => {
      if (car(s, N).bExpress) expressSeen = true;
      if (UP_HALL_CALLS.some((f) => S.hallCall(s, f, DIR.Up).nAssignedCar === N)) assignedToCar = true;
    },
    until: (s) => car(s, N).stLastTrip.nTripCount > trip0,
  });
  const t = car(r.state, N).stLastTrip;
  ctx.check(`car ${N} bExpress during the trip`, expressSeen, true, expressSeen);
  ctx.check(`car ${N} trip`, r.timedOut ? `timeout (${S.describeCar(r.state, N)})` : `${t.nStartFloor} → ${t.nStopFloor}`, `${UP_PLACEMENT[N]} → ${PH} (non-stop)`, !r.timedOut && t.nStartFloor === UP_PLACEMENT[N] && t.nStopFloor === PH);
  ctx.check(`intermediate hall calls assigned to car ${N}`, assignedToCar ? 'yes' : 'no', 'no', !assignedToCar);
  const sI = await S.requireIdle(plc, [N], S.wallTimeout(S.doorCycleSecs() + 2));
  const dChime = UP_HALL_CALLS.map((f, i) => S.chime(sI, f, N) - chime0[i]);
  ctx.check(`car ${N} chimes at ${UP_HALL_CALLS.join(', ')}`, dChime.map((d) => `+${d}`).join(', '), UP_HALL_CALLS.map(() => '+0').join(', '), dChime.every((d) => d === 0));
  ctx.check(`car ${N} stops with door opening`, `+${car(sI, N).nStopCount - stops0}`, '+1 (PH only)', car(sI, N).nStopCount - stops0 === 1);
  ctx.check(`car ${N} bExpress after arrival`, car(sI, N).bExpress, false, car(sI, N).bExpress === false);

  // The other cars serve the hall calls.
  const sAll = await S.requireIdle(plc);
  const left = UP_HALL_CALLS.filter((f) => S.hallCall(sAll, f, DIR.Up).bLamp);
  ctx.check('intermediate hall calls served by other cars', left.length === 0 ? 'all' : `open: ${left.join(', ')}`, 'all', left.length === 0);
}

async function authTimeout(ctx) {
  const { plc } = ctx;
  const nAuth = (s) => car(s, AUTH_CAR).bAuthorised;
  const pre = await plc.state();
  const timeouts0 = pre.stDiag.nAuthTimeouts;
  // Tight polling runs while the command is sent, so the PLC cycle of the edge is bracketed closely.
  const startP = S.watchEdge(plc, nAuth, S.wallTimeout(2), 0, pre);
  const ack = await S.enterPin(plc, AUTH_CAR, P.sPenthousePin);
  const start = await startP;
  ctx.check(`EnterPin car ${AUTH_CAR} (timeout test)`, ackText(ack), 'Accepted', ack.accepted && !!start);
  if (!ack.accepted || !start || !start.before) return;
  const expected = S.secs(P.tAuthTimeout) / start.after.fCycleTime; // cycles
  // Poll slowly until shortly before the expected expiry, then tightly.
  await S.watch(plc, { until: (s) => S.cycles(start.after, s) >= expected - 30 || !nAuth(s), timeoutMs: S.wallTimeout(S.secs(P.tAuthTimeout)), pollMs: 100 });
  const end = await S.watchEdge(plc, (s) => !nAuth(s), S.wallTimeout(2), 0);
  if (!ctx.check('authorisation expired', end && end.before ? 'yes' : 'no (or already expired before tight polling)', 'yes', !!end && !!end.before)) return;
  const dMin = S.cycles(start.after, end.before) + 1;
  const dMax = S.cycles(start.before, end.after) - 1;
  const cyc = end.after.fCycleTime;
  const consistent = dMin <= expected + 1 && dMax >= expected - 1;
  const conclusive = dMax - dMin <= AUTH_RESOLUTION_CYCLES;
  ctx.check('auth valid for (PLC cycles)', `${dMin}…${dMax} (${fmt(dMin * cyc, 2)}…${fmt(dMax * cyc, 2)} s)`, `${expected} ± 1 (${fmt(S.secs(P.tAuthTimeout), 1)} s ± 1 cycle)`, consistent && conclusive);
  if (!conclusive) ctx.note(`auth timeout interval ${dMax - dMin} cycles wide: polling too slow for a ±1 cycle result`);
  const sE = await plc.state();
  ctx.check('nAuthTimeouts', `+${sE.stDiag.nAuthTimeouts - timeouts0}`, '+1', sE.stDiag.nAuthTimeouts - timeouts0 === 1);
}

async function expressDown(ctx, PH) {
  const { plc } = ctx;
  const s0 = await S.placeCars(plc, DOWN_PLACEMENT);
  const d0 = s0.stDiag;

  const h1 = await S.hallCallCmd(plc, PH, DIR.Down);
  ctx.check(`hall call PH (${PH}) Down without PIN`, ackText(h1), "Rejected ('…authoris…')", !h1.accepted && /authori/i.test(h1.reason));
  const w = await S.enterPin(plc, HALL_PANEL, WRONG_PIN);
  const sW = await plc.state();
  ctx.check('EnterPin hall panel wrong PIN', ackText(w), 'Rejected', !w.accepted);
  ctx.check('nWrongPinCount', `+${sW.stDiag.nWrongPinCount - d0.nWrongPinCount}`, '+1', sW.stDiag.nWrongPinCount - d0.nWrongPinCount === 1);
  const ok = await S.enterPin(plc, HALL_PANEL, P.sPenthousePin);
  const sA = await plc.state();
  ctx.check('EnterPin hall panel correct PIN', ackText(ok), 'Accepted', ok.accepted);
  ctx.check('bHallAuthorised', sA.stDiag.bHallAuthorised, true, sA.stDiag.bHallAuthorised === true);
  const h2 = await S.hallCallCmd(plc, PH, DIR.Down);
  const sH = await plc.state();
  ctx.check('hall call PH Down with PIN', ackText(h2), 'Accepted', h2.accepted);
  if (!h2.accepted) return;
  ctx.check('hall authorisation consumed', sH.stDiag.bHallAuthorised, false, sH.stDiag.bHallAuthorised === false);

  const asg = await S.watch(plc, { until: (s) => S.hallCall(s, PH, DIR.Down).nAssignedCar !== 0, timeoutMs: S.wallTimeout(2) });
  const X = S.hallCall(asg.state, PH, DIR.Down).nAssignedCar;
  if (!ctx.check('PH hall call assigned', X ? `car ${X}` : 'none', 'a car', !!X)) return;
  const cX = car(asg.state, X);
  const startFloor = DOWN_PLACEMENT[X];
  ctx.check(`car ${X} empty, no car calls`, `load ${fmt(cX.fLoadKg, 0)} kg, car calls ${cX.aCarCall.filter((b) => b).length}`, '0 kg, 0', cX.fLoadKg === 0 && !cX.aCarCall.some((b) => b));
  const trip0 = cX.stLastTrip.nTripCount;
  const stops0 = cX.nStopCount;
  const chimePH0 = S.chime(asg.state, PH, X);

  // A hall call between the car and PH, in its travel direction: an express car must pass it.
  const dir = startFloor > PH ? DIR.Down : DIR.Up;
  const lo = Math.min(startFloor, PH) + 1;
  const hi = Math.max(startFloor, PH) - 1;
  const mid = (startFloor + PH) / 2;
  const candidates = [];
  for (let f = lo; f <= hi; f++) if (f !== 13) candidates.push(f); // avoid the evil floor
  candidates.sort((a, b) => Math.abs(a - mid) - Math.abs(b - mid));
  const between = candidates[0] ?? null;
  let chimeB0 = 0;
  if (between !== null) {
    const hb = await S.hallCallCmd(plc, between, dir);
    ctx.check(`hall call ${between} ${S.dirName(dir)} on the way`, ackText(hb), 'Accepted', hb.accepted);
    chimeB0 = S.chime(await plc.state(), between, X);
  } else {
    ctx.note(`car ${X} starts next to PH: no intermediate hall call possible`);
  }

  let expressSeen = false;
  let assignedBetween = false;
  let lanternDown = false;
  const r = await S.watch(plc, {
    timeoutMs: S.tripTimeout(Math.abs(startFloor - PH)),
    pollMs: 100,
    onState: (s) => {
      const c = car(s, X);
      if (c.bExpress) expressSeen = true;
      if (between !== null && S.hallCall(s, between, dir).nAssignedCar === X) assignedBetween = true;
      if (c.nFloor === PH && c.eDoorState !== DOOR.Closed && S.lantern(s, PH, X) === DIR.Down) lanternDown = true;
    },
    until: (s) => car(s, X).stLastTrip.nTripCount > trip0 && !S.hallCall(s, PH, DIR.Down).bLamp && car(s, X).eDoorState === DOOR.Open,
  });
  const t = car(r.state, X).stLastTrip;
  ctx.check(`car ${X} trip`, r.timedOut ? `timeout (${S.describeCar(r.state, X)})` : `${t.nStartFloor} → ${t.nStopFloor}`, `${startFloor} → ${PH} (non-stop)`, !r.timedOut && t.nStartFloor === startFloor && t.nStopFloor === PH);
  ctx.check(`car ${X} bExpress on the way to PH`, expressSeen, true, expressSeen);
  ctx.check(`car ${X} lantern Down at PH, chime`, `${lanternDown ? 'Down' : 'not seen'}, +${S.chime(r.state, PH, X) - chimePH0}`, 'Down, +1', lanternDown && S.chime(r.state, PH, X) - chimePH0 === 1);
  if (between !== null) {
    ctx.check(`hall call ${between} assigned to car ${X}`, assignedBetween ? 'yes' : 'no', 'no', !assignedBetween);
    ctx.check(`car ${X} chime at ${between}`, `+${S.chime(r.state, between, X) - chimeB0}`, '+0', S.chime(r.state, between, X) - chimeB0 === 0);
  }
  ctx.check(`car ${X} stops with door opening`, `+${car(r.state, X).nStopCount - stops0}`, '+1 (PH only)', car(r.state, X).nStopCount - stops0 === 1);

  // After pickup: the passenger's car call to the lobby ends the express-down service.
  const cc = await S.carCall(plc, X, 1);
  ctx.check(`car ${X} car call 1 after pickup`, ackText(cc), 'Accepted', cc.accepted);
  const sI = await S.requireIdle(plc, [X], S.tripTimeout(PH) + S.wallTimeout(S.doorCycleSecs()));
  ctx.check(`car ${X} at the lobby, bExpress`, `floor ${car(sI, X).nFloor}, ${car(sI, X).bExpress}`, 'floor 1, FALSE', car(sI, X).nFloor === 1 && car(sI, X).bExpress === false);
  await S.requireIdle(plc);
}

module.exports = {
  id: 'T-10',
  title: 'Penthouse: PIN, express up, auth timeout, express down',
  async run(ctx) {
    const { plc } = ctx;
    try {
      const s = await S.prepare(plc);
      const PH = s.nPenthouseActive;
      if (!ctx.check('penthouse active', PH, P.nPenthouseFloor, PH === P.nPenthouseFloor)) return;
      const na = await waitNoAuth(plc);
      if (!ctx.check('no authorisation pending at start', na.timedOut ? 'still authorised' : 'none', 'none', !na.timedOut)) return;

      await expressUp(ctx, PH);
      await authTimeout(ctx);
      await waitNoAuth(plc);
      await expressDown(ctx, PH);
    } finally {
      await S.cleanup(ctx);
    }
  },
};
