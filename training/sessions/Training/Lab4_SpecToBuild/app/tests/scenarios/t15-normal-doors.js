'use strict';
// T-15 (EVIL-2/6, PLC part): car calls to floor 12 and then 14 (passing 13 without stopping). No evil event, no creak,
// PLC-measured opening time = tDoorOpen and closing time = tDoorClose at both floors.
const { car, fmt, mm, DEFAULT_PARAMS: P } = require('../helpers');
const S = require('../lib/scenario');

const N = 1;
const START = 11;
const STOPS = [12, 14];

module.exports = {
  id: 'T-15',
  title: 'Normal doors at floors 12 and 14',
  async run(ctx) {
    const { plc } = ctx;
    try {
      await S.prepare(plc);
      const s0 = await S.placeCars(plc, { [N]: START });
      const evil0 = car(s0, N).nEvilArrivalCount;
      const tol = S.doorTol(s0);
      let creak = 0;
      let from = START;

      for (const floor of STOPS) {
        const t0 = car(await plc.state(), N).stLastTrip;
        const cc = await S.carCall(plc, N, floor);
        if (!ctx.check(`car call ${floor}`, cc.accepted ? 'Accepted' : `Rejected '${cc.reason}'`, 'Accepted', cc.accepted)) continue;
        const r = await S.watch(plc, {
          until: (s) => car(s, N).stLastTrip.nDoorCloseCount > t0.nDoorCloseCount && S.isIdle(car(s, N)),
          timeoutMs: S.tripTimeout(Math.abs(floor - from)),
          pollMs: 50,
          onState: (s) => { if (car(s, N).bDoorCreak) creak++; },
        });
        const t = car(r.state, N).stLastTrip;
        if (!ctx.check(`${floor}: served`, r.timedOut ? `timeout (${S.describeCar(r.state, N)})` : 'yes', 'yes', !r.timedOut)) continue;
        ctx.check(`${floor}: trip`, `${t.nStartFloor} → ${t.nStopFloor}`, `${from} → ${floor}`, t.nStartFloor === from && t.nStopFloor === floor);
        ctx.check(`${floor}: level error`, mm(t.fLevelError), `|e| ≤ ${P.fLevelTolerance * 1000} mm`, Math.abs(t.fLevelError) <= P.fLevelTolerance);
        ctx.check(`${floor}: opening time (PLC)`, `${fmt(t.fDoorOpenTime, 3)} s`, `${fmt(S.secs(P.tDoorOpen), 1)} ± ${fmt(tol, 3)} s`, t.nDoorOpenCount > t0.nDoorOpenCount && Math.abs(t.fDoorOpenTime - S.secs(P.tDoorOpen)) <= tol);
        ctx.check(`${floor}: closing time (PLC)`, `${fmt(t.fDoorCloseTime, 3)} s`, `${fmt(S.secs(P.tDoorClose), 1)} ± ${fmt(tol, 3)} s`, Math.abs(t.fDoorCloseTime - S.secs(P.tDoorClose)) <= tol);
        ctx.check(`${floor}: reported floor`, car(r.state, N).nFloor, floor, car(r.state, N).nFloor === floor);
        ctx.check(`${floor}: evil-arrival counter`, `+${car(r.state, N).nEvilArrivalCount - evil0}`, '+0', car(r.state, N).nEvilArrivalCount === evil0);
        from = floor;
      }
      ctx.check('bDoorCreak samples', creak, 0, creak === 0);
    } finally {
      await S.cleanup(ctx);
    }
  },
};
