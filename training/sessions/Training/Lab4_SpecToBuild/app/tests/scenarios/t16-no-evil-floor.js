'use strict';
// T-16 (EVIL, CFG-3, PLC part): Apply nFloors = 12 → floor 13 doesn't exist: car call and hall calls at 13 are
// rejected, a trip to the top floor 12 raises no evil event and opens the doors at normal speed. Then Apply 15 again.
const { DIR } = require('../../lib/plc');
const { car, fmt, DEFAULT_PARAMS: P } = require('../helpers');
const S = require('../lib/scenario');

const SMALL = 12;
const EVIL = 13;
const N = 1;
const START = 11;

const ackText = (a) => (a.accepted ? 'Accepted' : `Rejected '${a.reason}'`);

module.exports = {
  id: 'T-16',
  title: 'nFloors = 12: no floor 13, no evil events',
  async run(ctx) {
    const { plc } = ctx;
    try {
      await S.prepare(plc);
      await plc.setParams({ nFloors: SMALL });
      const ap = await S.applyConfig(plc);
      const s1 = await plc.state();
      ctx.check(`ApplyConfig ${SMALL}`, `${ackText(ap)}, nFloorsActive ${s1.nFloorsActive}`, `Accepted, ${SMALL}`, ap.accepted && s1.nFloorsActive === SMALL);
      if (!ap.accepted) return;
      const cars = S.carNumbers(s1);
      const evil0 = cars.map((n) => car(s1, n).nEvilArrivalCount);

      const cc13 = await S.carCall(plc, N, EVIL);
      ctx.check(`car call ${EVIL}`, ackText(cc13), "Rejected ('floor out of range')", !cc13.accepted && /range/i.test(cc13.reason));
      const hDown = await S.hallCallCmd(plc, EVIL, DIR.Down);
      ctx.check(`hall call ${EVIL} Down`, ackText(hDown), 'Rejected', !hDown.accepted);
      const hUp = await S.hallCallCmd(plc, SMALL, DIR.Up);
      ctx.check(`hall call ${SMALL} Up (top floor)`, ackText(hUp), 'Rejected', !hUp.accepted);

      // Trip to the top floor: normal doors, no event.
      const s2 = await S.placeCars(plc, { [N]: START });
      const t0 = car(s2, N).stLastTrip;
      const cc = await S.carCall(plc, N, SMALL);
      ctx.check(`car call ${SMALL}`, ackText(cc), 'Accepted', cc.accepted);
      let creak = 0;
      const r = await S.watch(plc, {
        until: (s) => car(s, N).stLastTrip.nDoorCloseCount > t0.nDoorCloseCount && S.isIdle(car(s, N)),
        timeoutMs: S.tripTimeout(SMALL - START),
        onState: (s) => { if (car(s, N).bDoorCreak) creak++; },
      });
      const t = car(r.state, N).stLastTrip;
      const tol = S.doorTol(r.state);
      ctx.check(`trip to ${SMALL}`, r.timedOut ? `timeout (${S.describeCar(r.state, N)})` : `${t.nStartFloor} → ${t.nStopFloor}`, `${START} → ${SMALL}`, !r.timedOut && t.nStopFloor === SMALL);
      ctx.check(`opening time at ${SMALL} (PLC)`, `${fmt(t.fDoorOpenTime, 3)} s`, `${fmt(S.secs(P.tDoorOpen), 1)} ± ${fmt(tol, 3)} s`, Math.abs(t.fDoorOpenTime - S.secs(P.tDoorOpen)) <= tol);
      ctx.check('bDoorCreak samples', creak, 0, creak === 0);
      const dEvil = cars.map((n) => car(r.state, n).nEvilArrivalCount - evil0[n - 1]);
      ctx.check('evil-arrival counters (cars 1…4)', dEvil.map((d) => `+${d}`).join(', '), cars.map(() => '+0').join(', '), dEvil.every((d) => d === 0));
      const maxFloor = Math.max(...cars.map((n) => car(r.state, n).nFloor));
      ctx.check('highest car floor', maxFloor, `≤ ${SMALL}`, maxFloor <= SMALL);

      // Back to 15 floors.
      await plc.setParams({ nFloors: P.nFloors });
      await S.requireIdle(plc);
      const back = await S.applyConfig(plc);
      const s3 = await plc.state();
      ctx.check(`ApplyConfig ${P.nFloors}`, `${ackText(back)}, nFloorsActive ${s3.nFloorsActive}`, `Accepted, ${P.nFloors}`, back.accepted && s3.nFloorsActive === P.nFloors);
    } finally {
      await S.cleanup(ctx);
    }
  },
};
