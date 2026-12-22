'use strict';
// T-9 (LOAD-2, DSP-3): car 1 with 850 kg (full load, below overload) is nearest to a hall call on its way but is
// never assigned to it; it travels non-stop to its car call. Another car serves the hall call.
const { DIR } = require('../../lib/plc');
const { car, fmt, DEFAULT_PARAMS: P } = require('../helpers');
const S = require('../lib/scenario');

const N = 1;
const START = 5;
const HALL = { nFloor: 8, eDir: DIR.Up };
const CAR_CALL = 12;
const PLACEMENT = { 1: START, 2: 1, 3: 15, 4: 14 }; // car 1 is 3 floors from the hall call, the others ≥ 6
const FULL_KG = 850;

module.exports = {
  id: 'T-9',
  title: 'Full load 850 kg: bypass hall calls, serve car calls',
  async run(ctx) {
    const { plc } = ctx;
    try {
      await S.prepare(plc);
      await S.placeCars(plc, PLACEMENT);
      const s0 = await S.setLoads(plc, { [N]: FULL_KG });
      const c0 = car(s0, N);
      ctx.check('load flags', `bFullLoad ${c0.bFullLoad}, bOverload ${c0.bOverload}`, `TRUE (≥ ${P.fFullLoadPercent} %), FALSE`, c0.bFullLoad === true && c0.bOverload === false);
      const trip0 = c0.stLastTrip.nTripCount;
      const stops0 = c0.nStopCount;
      const cars = S.carNumbers(s0);
      const chime0 = cars.map((n) => S.chime(s0, HALL.nFloor, n));

      const cc = await S.carCall(plc, N, CAR_CALL);
      ctx.check(`car call ${CAR_CALL} (full load)`, cc.accepted ? 'Accepted' : `Rejected '${cc.reason}'`, 'Accepted', cc.accepted);
      const hc = await S.hallCallCmd(plc, HALL.nFloor, HALL.eDir);
      ctx.check(`hall call ${HALL.nFloor} Up`, hc.accepted ? 'Accepted' : `Rejected '${hc.reason}'`, 'Accepted', hc.accepted);
      if (!cc.accepted || !hc.accepted) return;

      // Watch until car 1 has finished its trip and the hall call is served.
      const assignedTo = new Set();
      let car1Trip = null;
      const r = await S.watch(plc, {
        timeoutMs: S.tripTimeout(15),
        pollMs: 100,
        onState: (s) => {
          const a = S.hallCall(s, HALL.nFloor, HALL.eDir).nAssignedCar;
          if (a !== 0) assignedTo.add(a);
          const t = car(s, N).stLastTrip;
          if (!car1Trip && t.nTripCount > trip0) car1Trip = { ...t };
        },
        until: (s) => car1Trip && !S.hallCall(s, HALL.nFloor, HALL.eDir).bLamp,
      });
      ctx.check('car 1 trip finished and hall call served', r.timedOut ? `timeout (${S.describeCars(r.state)})` : 'yes', 'yes', !r.timedOut);
      ctx.check('hall call assigned to', [...assignedTo].join(', ') || 'none', `not car ${N}`, assignedTo.size > 0 && !assignedTo.has(N));
      if (car1Trip) {
        ctx.check(`car ${N} trip`, `${car1Trip.nStartFloor} → ${car1Trip.nStopFloor}`, `${START} → ${CAR_CALL} (non-stop)`, car1Trip.nStartFloor === START && car1Trip.nStopFloor === CAR_CALL);
        ctx.check(`car ${N} peak v`, `${fmt(car1Trip.fPeakVelocity, 4)} m/s`, `${P.fRatedSpeed} ± 0.01`, Math.abs(car1Trip.fPeakVelocity - P.fRatedSpeed) <= 0.01);
      }
      const chimes = cars.map((n) => S.chime(r.state, HALL.nFloor, n) - chime0[n - 1]);
      ctx.check(`chimes at floor ${HALL.nFloor} (cars ${cars.join(', ')})`, chimes.map((d) => `+${d}`).join(', '), `car ${N} +0, one other car +1`,
        chimes[N - 1] === 0 && chimes.reduce((a, b) => a + b, 0) === 1);

      const sI = await S.requireIdle(plc, null, S.wallTimeout(S.doorCycleSecs() + 2));
      ctx.check(`car ${N} stops with door opening`, `+${car(sI, N).nStopCount - stops0}`, '+1', car(sI, N).nStopCount - stops0 === 1);
      ctx.check(`car call ${CAR_CALL} lamp after service`, S.carCallLamp(sI, N, CAR_CALL), false, S.carCallLamp(sI, N, CAR_CALL) === false);
    } finally {
      await S.cleanup(ctx);
    }
  },
};
