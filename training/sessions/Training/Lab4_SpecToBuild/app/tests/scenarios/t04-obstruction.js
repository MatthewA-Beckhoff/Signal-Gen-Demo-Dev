'use strict';
// T-4 (DOOR-4/5): obstruction while the doors close → they reopen fully. Door Close is rejected while obstructed,
// the doors don't close while the obstruction stays active, and close normally once it is cleared.
const { DOOR } = require('../../lib/plc');
const { car, fmt, DEFAULT_PARAMS: P } = require('../helpers');
const S = require('../lib/scenario');

const N = 1;
const FLOOR = 5;
const REVERSE_WINDOW_S = 0.3;
const IGNORE_WINDOW_S = 1.0; // after a rejected Door Close the doors must not start closing in this PLC time

module.exports = {
  id: 'T-4',
  title: 'Obstruction while closing, then Door Close',
  async run(ctx) {
    const { plc } = ctx;
    try {
      await S.prepare(plc);
      await S.placeCars(plc, { [N]: FLOOR });
      await S.startDoorCycle(plc, N);
      const sC = await S.waitDoor(plc, N, DOOR.Closing, S.wallTimeout(S.doorCycleSecs()));
      if (!ctx.check('doors closing', sC ? 'Closing' : 'timeout', 'Closing', !!sC)) return;

      const ob = await S.setObstruction(plc, N, true);
      const s1 = await plc.state();
      ctx.check('SetObstruction 1 while closing', ob.accepted ? 'Accepted' : `Rejected '${ob.reason}'`, 'Accepted', ob.accepted);
      ctx.check('bObstructed', car(s1, N).bObstructed, true, car(s1, N).bObstructed === true);
      const rev = await S.watch(plc, {
        until: (s) => [DOOR.Opening, DOOR.Open].includes(car(s, N).eDoorState) || S.plcSecs(s1, s) > REVERSE_WINDOW_S,
        timeoutMs: S.wallTimeout(REVERSE_WINDOW_S),
        pollMs: 20,
      });
      const cRev = car(rev.state, N);
      ctx.check('doors reverse', `${S.doorName(cRev.eDoorState)} after ${fmt(S.plcSecs(s1, rev.state), 2)} s`, `Opening/Open ≤ ${REVERSE_WINDOW_S} s`, [DOOR.Opening, DOOR.Open].includes(cRev.eDoorState));
      const sO = await S.waitDoor(plc, N, DOOR.Open, S.wallTimeout(S.secs(P.tDoorOpen) * 2));
      ctx.check('doors fully open again', sO ? `Open, position ${fmt(car(sO, N).fDoorPosition, 3)}` : 'timeout', 'Open, 1.000', !!sO && car(sO, N).fDoorPosition >= 1 - 1e-6);

      // Door Close while obstructed: rejected, and closing does not start.
      const dc = await S.doorClose(plc, N);
      ctx.check('Door Close while obstructed', dc.accepted ? 'Accepted' : `Rejected '${dc.reason}'`, 'Rejected', !dc.accepted);
      let closingSeen = false;
      await S.holdPlc(plc, IGNORE_WINDOW_S, (s) => { if (car(s, N).eDoorState === DOOR.Closing) closingSeen = true; }, 20);
      ctx.check(`closing within ${IGNORE_WINDOW_S} s after Door Close`, closingSeen ? 'yes' : 'no', 'no', !closingSeen);

      // While the obstruction stays active the doors never close (longer than a full dwell + close).
      const holdS = S.secs(P.tDwell + P.tDoorClose) + 1;
      let closedSeen = false;
      let minPos = 1;
      await S.holdPlc(plc, holdS, (s) => {
        const c = car(s, N);
        if (c.eDoorState === DOOR.Closed) closedSeen = true;
        minPos = Math.min(minPos, c.fDoorPosition);
      });
      ctx.check(`doors closed while obstructed (${fmt(holdS, 0)} s)`, `${closedSeen ? 'yes' : 'no'} (min position ${fmt(minPos, 3)})`, 'no', !closedSeen);

      // Clear: doors close normally.
      const clr = await S.setObstruction(plc, N, false);
      ctx.check('SetObstruction 0', clr.accepted ? 'Accepted' : `Rejected '${clr.reason}'`, 'Accepted', clr.accepted);
      const idle = await S.waitIdle(plc, [N], S.wallTimeout(S.secs(P.tDwell + P.tDoorClose) + 2));
      ctx.check('doors close after clearing', idle.timedOut ? `timeout: ${S.describeCar(idle.state, N)}` : 'Closed, car idle', 'Closed, car idle', !idle.timedOut);
      const t = car(idle.state, N).stLastTrip;
      const tol = S.doorTol(idle.state);
      ctx.check('last closing time (PLC)', `${fmt(t.fDoorCloseTime, 3)} s`, `${fmt(S.secs(P.tDoorClose), 1)} ± ${fmt(tol, 3)} s`, Math.abs(t.fDoorCloseTime - S.secs(P.tDoorClose)) <= tol);
    } finally {
      await S.cleanup(ctx);
    }
  },
};
