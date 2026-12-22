'use strict';
// T-3 (DOOR-1/4): Door Close during the dwell ends it at once. Closing starts within 0.05 s of the command
// (PLC time, upper bound), the PLC-measured dwell is shorter than tDwell, closing takes tDoorClose.
// Door Close and Door Open are rejected while the car moves.
const { CMD, DOOR } = require('../../lib/plc');
const { car, fmt, DEFAULT_PARAMS: P } = require('../helpers');
const S = require('../lib/scenario');

const N = 1;
const FLOOR = 5;
const MOVE_TO = 9;
const HOLD_OPEN_S = 1.0;      // PLC time the doors stay open before Door Close
const CLOSE_LATENCY_S = 0.05; // allowed delay between command and start of closing

module.exports = {
  id: 'T-3',
  title: 'Door Close during dwell',
  async run(ctx) {
    const { plc } = ctx;
    try {
      await S.prepare(plc);
      await S.placeCars(plc, { [N]: FLOOR });
      await S.startDoorCycle(plc, N);
      const sOpen = await S.waitDoor(plc, N, DOOR.Open, S.wallTimeout(S.secs(P.tDoorOpen) * 2));
      if (!ctx.check('doors open', sOpen ? 'Open' : 'timeout', 'Open', !!sOpen)) return;
      await S.holdPlc(plc, HOLD_OPEN_S);

      const s0 = await plc.state();
      const c0 = car(s0, N);
      if (!ctx.check('doors still open before Door Close', S.doorName(c0.eDoorState), 'Open', c0.eDoorState === DOOR.Open)) return;
      const ack = await S.doorClose(plc, N);
      ctx.check('Door Close during dwell', ack.accepted ? 'Accepted' : `Rejected '${ack.reason}'`, 'Accepted', ack.accepted);

      // Start of closing in PLC cycles: first sample showing Closing, extrapolated back by the door travel since then.
      const edge = await S.watchEdge(plc, (s) => car(s, N).eDoorState === DOOR.Closing, S.wallTimeout(1), 0, s0);
      if (!ctx.check('doors closing', edge ? 'Closing' : 'timeout', 'Closing', !!edge)) return;
      const sC = edge.after;
      const travelled = 1 - car(sC, N).fDoorPosition;
      const cyclesSinceStart = travelled * S.secs(P.tDoorClose) / sC.fCycleTime;
      const latency = Math.max(0, S.cycles(s0, sC) - 1 - cyclesSinceStart) * sC.fCycleTime;
      ctx.check('closing start after command (PLC, upper bound)', `≤ ${fmt(latency, 3)} s`, `≤ ${CLOSE_LATENCY_S} s`, latency <= CLOSE_LATENCY_S);
      ctx.note(`first Closing sample ${S.cycles(s0, sC)} cycles after the pre-command read, door position ${fmt(car(sC, N).fDoorPosition, 4)}`);

      const tD = await S.waitDoorPhase(plc, N, 'nDwellCount', c0.stLastTrip.nDwellCount, S.wallTimeout(1));
      if (ctx.check('dwell recorded', tD ? 'yes' : 'timeout', 'yes', !!tD)) {
        ctx.check('dwell time (PLC)', `${fmt(tD.fDwellTime, 3)} s`, `< ${fmt(S.secs(P.tDwell), 1)} s (≥ ${HOLD_OPEN_S} s held)`, tD.fDwellTime < S.secs(P.tDwell) && tD.fDwellTime >= HOLD_OPEN_S - 0.1);
      }
      const tC = await S.waitDoorPhase(plc, N, 'nDoorCloseCount', c0.stLastTrip.nDoorCloseCount, S.wallTimeout(S.secs(P.tDoorClose) + 1));
      if (ctx.check('closing recorded', tC ? 'yes' : 'timeout', 'yes', !!tC)) {
        const tol = S.doorTol(sC);
        ctx.check('closing time (PLC)', `${fmt(tC.fDoorCloseTime, 3)} s`, `${fmt(S.secs(P.tDoorClose), 1)} ± ${fmt(tol, 3)} s`, Math.abs(tC.fDoorCloseTime - S.secs(P.tDoorClose)) <= tol);
      }

      // DOOR-3/4: Door Close and Door Open are rejected while the car moves.
      await S.requireIdle(plc, [N], S.wallTimeout(2));
      await S.mustCommand(plc, CMD.CarCall, { nCar: N, nFloor: MOVE_TO }, `CarCall ${MOVE_TO}`);
      const mv = await S.watch(plc, { until: (s) => S.isMoving(car(s, N)) && Math.abs(car(s, N).fVelocity) > 0.1, timeoutMs: S.wallTimeout(3) });
      if (ctx.check('car moving', mv.timedOut ? 'timeout' : `v ${fmt(car(mv.state, N).fVelocity, 2)} m/s`, 'moving', !mv.timedOut)) {
        const dc = await S.doorClose(plc, N);
        ctx.check('Door Close while moving', dc.accepted ? 'Accepted' : `Rejected '${dc.reason}'`, "Rejected ('car moving')", !dc.accepted && /moving/i.test(dc.reason));
        const dop = await S.doorOpenPress(plc, N);
        await S.doorOpenRelease(plc, N);
        ctx.check('Door Open while moving', dop.accepted ? 'Accepted' : `Rejected '${dop.reason}'`, "Rejected ('car moving')", !dop.accepted && /moving/i.test(dop.reason));
      }
      await S.requireIdle(plc, [N], S.tripTimeout(MOVE_TO - FLOOR));
    } finally {
      await S.cleanup(ctx);
    }
  },
};
