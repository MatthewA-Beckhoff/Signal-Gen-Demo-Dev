'use strict';
// T-2 (CALL-5, DOOR-2/3): car calls while the doors are closing. A car call for the current floor acts as Door Open
// (doors reverse, no call registered); a car call for another floor is registered; Door Open reverses closing doors.
// Interlock: the car does not move until its doors are fully closed.
const { DOOR } = require('../../lib/plc');
const { car, fmt, mm, DEFAULT_PARAMS: P } = require('../helpers');
const S = require('../lib/scenario');

const N = 1;
const START = 5;
const TARGET = 9;
module.exports = {
  id: 'T-2',
  title: 'Car call and Door Open while doors close',
  async run(ctx) {
    const { plc } = ctx;
    try {
      await S.prepare(plc);
      const s0 = await S.placeCars(plc, { [N]: START });
      const pos0 = car(s0, N).fPosition;
      const trip0 = car(s0, N).stLastTrip.nTripCount;

      // Interlock monitor for the whole scenario: no motion while the doors are not closed.
      let samples = 0;
      let violations = 0;
      let maxDoorOpenSpeed = 0;
      const monitor = (s) => {
        const c = car(s, N);
        if (c.eDoorState === DOOR.Closed) return;
        samples++;
        maxDoorOpenSpeed = Math.max(maxDoorOpenSpeed, Math.abs(c.fVelocity));
        const departed = c.stLastTrip.nTripCount !== trip0; // doors open at the destination are fine
        if (Math.abs(c.fVelocity) > 1e-9 || (!departed && Math.abs(c.fPosition - pos0) > P.fLevelTolerance)) violations++;
      };

      // Start a door cycle at the current floor.
      await S.startDoorCycle(plc, N);

      // 1) CALL-5: car call for the current floor while closing → acts as Door Open, not registered.
      const r1 = await S.checkReverse(ctx, N, `car call ${START} (own floor)`, () => S.carCall(plc, N, START));
      if (r1) ctx.check(`car call ${START} lamp`, S.carCallLamp(r1.state, N, START), false, S.carCallLamp(r1.state, N, START) === false);

      // 2) Car call for another floor while closing: registered.
      const sC2 = await S.waitDoor(plc, N, DOOR.Closing, S.wallTimeout(S.doorCycleSecs()));
      ctx.check('second closing', sC2 ? 'Closing' : 'timeout', 'Closing', !!sC2);
      const cc = await S.carCall(plc, N, TARGET);
      const sCc = await plc.state();
      const stops0 = car(sCc, N).nStopCount;
      ctx.check(`car call ${TARGET} while closing`, cc.accepted ? 'Accepted' : `Rejected '${cc.reason}'`, 'Accepted', cc.accepted);
      ctx.check(`car call ${TARGET} lamp`, S.carCallLamp(sCc, N, TARGET), true, S.carCallLamp(sCc, N, TARGET) === true);
      monitor(sCc);

      // 3) Door Open while closing (the car has a call pending): doors reverse, car stays.
      const r3 = await S.checkReverse(ctx, N, 'Door Open press', () => S.doorOpenPress(plc, N));
      await S.doorOpenRelease(plc, N);

      // The car leaves only after the doors are fully closed, then serves floor 9.
      const tr = await S.watch(plc, {
        until: (s) => car(s, N).stLastTrip.nTripCount > trip0,
        timeoutMs: S.tripTimeout(TARGET - START) + S.wallTimeout(S.doorCycleSecs()),
        onState: monitor,
      });
      const t = car(tr.state, N).stLastTrip;
      ctx.check('trip after doors closed', tr.timedOut ? `timeout: ${S.describeCar(tr.state, N)}` : `${t.nStartFloor} → ${t.nStopFloor}`, `${START} → ${TARGET}`, !tr.timedOut && t.nStartFloor === START && t.nStopFloor === TARGET);
      ctx.check('interlock: samples with doors not closed and motion', `${violations} of ${samples} (max |v| ${fmt(maxDoorOpenSpeed, 4)} m/s)`, '0', violations === 0 && samples > 0 && !!r3);
      ctx.check('level error', mm(t.fLevelError), `|e| ≤ ${P.fLevelTolerance * 1000} mm`, Math.abs(t.fLevelError) <= P.fLevelTolerance);

      const sI = await S.requireIdle(plc, [N], S.wallTimeout(S.doorCycleSecs() + 2));
      ctx.check(`car call ${TARGET} lamp after service`, S.carCallLamp(sI, N, TARGET), false, S.carCallLamp(sI, N, TARGET) === false);
      ctx.check('stops with door opening', `+${car(sI, N).nStopCount - stops0}`, '+1', car(sI, N).nStopCount - stops0 === 1);
    } finally {
      await S.cleanup(ctx);
    }
  },
};
