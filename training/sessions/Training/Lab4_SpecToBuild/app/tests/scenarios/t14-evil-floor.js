'use strict';
// T-14 (EVIL-2/6, PLC part): car call to floor 13 with nFloors = 15. The evil-arrival counter increments by exactly 1,
// the PLC-measured opening time is 2 × tDoorOpen with bDoorCreak while opening, closing takes tDoorClose, Door Open
// and the obstruction still reverse closing doors, and the reported floor is 13.
const { DOOR } = require('../../lib/plc');
const { car, fmt, mm, DEFAULT_PARAMS: P } = require('../helpers');
const S = require('../lib/scenario');

const N = 1;
const START = 11;
const EVIL = 13;
const EVIL_DOOR_SLOWDOWN = 2;

module.exports = {
  id: 'T-14',
  title: 'Evil floor 13: event, slow doors, reversals',
  async run(ctx) {
    const { plc } = ctx;
    try {
      const sPrep = await S.prepare(plc);
      if (!ctx.check('floor 13 exists', `nFloorsActive ${sPrep.nFloorsActive}`, `≥ ${EVIL}`, sPrep.nFloorsActive >= EVIL)) return;
      const s0 = await S.placeCars(plc, { [N]: START });
      const c0 = car(s0, N);
      const evil0 = c0.nEvilArrivalCount;
      const t0 = c0.stLastTrip;
      const tol = S.doorTol(s0);

      let creakWhileOpening = false;
      let creakOtherwise = 0;
      const creakMonitor = (s) => {
        const c = car(s, N);
        if (!c.bDoorCreak) return;
        if (c.nFloor === EVIL && c.eDoorState === DOOR.Opening) creakWhileOpening = true;
        else creakOtherwise++;
      };

      const cc = await S.carCall(plc, N, EVIL);
      if (!ctx.check(`car call ${EVIL}`, cc.accepted ? 'Accepted' : `Rejected '${cc.reason}'`, 'Accepted', cc.accepted)) return;

      // Arrival and the first (slow) opening phase.
      const op = await S.watch(plc, {
        until: (s) => car(s, N).stLastTrip.nDoorOpenCount > t0.nDoorOpenCount,
        timeoutMs: S.tripTimeout(EVIL - START),
        pollMs: 50,
        onState: creakMonitor,
      });
      if (!ctx.check('arrived and doors opened', op.timedOut ? `timeout (${S.describeCar(op.state, N)})` : 'yes', 'yes', !op.timedOut)) return;
      const sA = op.state;
      const tA = car(sA, N).stLastTrip;
      ctx.check('trip', `${tA.nStartFloor} → ${tA.nStopFloor}`, `${START} → ${EVIL}`, tA.nStartFloor === START && tA.nStopFloor === EVIL);
      ctx.check('level error', mm(tA.fLevelError), `|e| ≤ ${P.fLevelTolerance * 1000} mm`, Math.abs(tA.fLevelError) <= P.fLevelTolerance);
      ctx.check('reported floor', car(sA, N).nFloor, EVIL, car(sA, N).nFloor === EVIL);
      ctx.check('evil-arrival counter at arrival', `+${car(sA, N).nEvilArrivalCount - evil0}`, '+1', car(sA, N).nEvilArrivalCount - evil0 === 1);
      const expOpen = EVIL_DOOR_SLOWDOWN * S.secs(P.tDoorOpen);
      ctx.check('opening time at 13 (PLC)', `${fmt(tA.fDoorOpenTime, 3)} s`, `${fmt(expOpen, 1)} ± ${fmt(tol, 3)} s (2 × tDoorOpen)`, Math.abs(tA.fDoorOpenTime - expOpen) <= tol);
      ctx.check('bDoorCreak while opening at 13', creakWhileOpening, true, creakWhileOpening);

      // First closing is uninterrupted: its time is the normal tDoorClose.
      const cl = await S.watch(plc, {
        until: (s) => car(s, N).stLastTrip.nDoorCloseCount > t0.nDoorCloseCount,
        timeoutMs: S.wallTimeout(S.secs(P.tDwell + P.tDoorClose) + 2),
        onState: creakMonitor,
      });
      const tC = car(cl.state, N).stLastTrip;
      ctx.check('closing time at 13 (PLC)', cl.timedOut ? 'timeout' : `${fmt(tC.fDoorCloseTime, 3)} s`, `${fmt(S.secs(P.tDoorClose), 1)} ± ${fmt(tol, 3)} s`, !cl.timedOut && Math.abs(tC.fDoorCloseTime - S.secs(P.tDoorClose)) <= tol);

      // Door Open and the obstruction reverse closing doors at 13 too (doors closed now: open them with Door Open).
      await S.requireIdle(plc, [N], S.wallTimeout(2));
      await S.startDoorCycle(plc, N);
      const evilBeforeReopen = car(await plc.state(), N).nEvilArrivalCount;
      await S.checkReverse(ctx, N, 'Door Open at 13', () => S.doorOpenPress(plc, N));
      await S.doorOpenRelease(plc, N);
      await S.checkReverse(ctx, N, 'obstruction at 13', () => S.setObstruction(plc, N, true));
      await S.setObstruction(plc, N, false);
      const idle = await S.waitIdle(plc, [N], S.wallTimeout(S.doorCycleSecs() + 2));
      ctx.check('doors closed again', idle.timedOut ? S.describeCar(idle.state, N) : 'yes', 'yes', !idle.timedOut);

      const cEnd = car(idle.state, N);
      ctx.check('evil-arrival counter for the stop', `+${evilBeforeReopen - evil0}`, '+1 (one arrival)', evilBeforeReopen - evil0 === 1);
      ctx.note(`door re-openings at 13 by Door Open/reversal changed the counter by +${cEnd.nEvilArrivalCount - evilBeforeReopen}`);
      ctx.check('reported floor at the end', cEnd.nFloor, EVIL, cEnd.nFloor === EVIL);
      ctx.check('bDoorCreak samples outside opening at 13', creakOtherwise, 0, creakOtherwise === 0);
      ctx.check(`trips while at ${EVIL}`, cEnd.stLastTrip.nTripCount - tA.nTripCount, 0, cEnd.stLastTrip.nTripCount === tA.nTripCount);
    } finally {
      await S.cleanup(ctx);
    }
  },
};
