'use strict';
// DSP-3/5: with every car at full load (≥ 80 %) a hall call stays registered and unassigned; an overloaded car is not
// eligible either. Once one car is unloaded, the call is assigned to it at the next evaluation and served.
const { DIR, DOOR } = require('../../lib/plc');
const { car, fmt, DEFAULT_PARAMS: P } = require('../helpers');
const S = require('../lib/scenario');

const HALL = { nFloor: 5, eDir: DIR.Up };
const FREE = 2;                                  // the car that becomes eligible
const PLACEMENT = { 1: 9, 2: 1, 3: 12, 4: 15 };
const FULL_KG = 850;
const OVERLOAD_KG = 1050;

module.exports = {
  id: 'DSP-5',
  title: 'No eligible car: call stays unassigned, retried',
  async run(ctx) {
    const { plc } = ctx;
    try {
      const s0 = await S.prepare(plc);
      const cars = S.carNumbers(s0);
      await S.placeCars(plc, PLACEMENT);
      await S.setLoads(plc, Object.fromEntries(cars.map((n) => [n, FULL_KG])));

      const hc = await S.hallCallCmd(plc, HALL.nFloor, HALL.eDir);
      ctx.check(`hall call ${HALL.nFloor} Up`, hc.accepted ? 'Accepted' : `Rejected '${hc.reason}'`, 'Accepted', hc.accepted);
      if (!hc.accepted) return;

      // Stage 1: all cars full load, for six dispatch intervals.
      const holdS = 6 * S.secs(P.tDispatchInterval);
      let assigned1 = 0;
      let lamp1 = true;
      await S.holdPlc(plc, holdS, (s) => {
        const c = S.hallCall(s, HALL.nFloor, HALL.eDir);
        if (c.nAssignedCar !== 0) assigned1 = c.nAssignedCar;
        if (!c.bLamp) lamp1 = false;
      });
      ctx.check(`all cars ${FULL_KG} kg: assignment over ${fmt(holdS, 1)} s`, assigned1 ? `car ${assigned1}` : 'none', 'none', assigned1 === 0);
      ctx.check('lamp stays lit', lamp1, true, lamp1);

      // Stage 2: car FREE overloaded instead of full: still not eligible.
      await S.setLoads(plc, { [FREE]: OVERLOAD_KG });
      let assigned2 = 0;
      await S.holdPlc(plc, holdS, (s) => {
        const c = S.hallCall(s, HALL.nFloor, HALL.eDir);
        if (c.nAssignedCar !== 0) assigned2 = c.nAssignedCar;
      });
      ctx.check(`car ${FREE} overloaded: assignment over ${fmt(holdS, 1)} s`, assigned2 ? `car ${assigned2}` : 'none', 'none', assigned2 === 0);

      // Stage 3: car FREE unloaded → assigned at the next evaluation.
      // (If overload opened the car's doors, they close again before it departs; the service timeout allows for it.)
      const sU = await plc.state(); // read before the command: dt below is an upper bound
      await S.setLoads(plc, { [FREE]: 0 });
      const asg = await S.watch(plc, {
        until: (s) => S.hallCall(s, HALL.nFloor, HALL.eDir).nAssignedCar !== 0,
        timeoutMs: S.wallTimeout(2 * S.secs(P.tDispatchInterval)),
        pollMs: 20,
      });
      const who = S.hallCall(asg.state, HALL.nFloor, HALL.eDir).nAssignedCar;
      const dt = S.plcSecs(sU, asg.state);
      const limit = S.secs(P.tDispatchInterval) + 0.05;
      ctx.check(`car ${FREE} unloaded: assigned to`, who ? `car ${who}` : 'none', `car ${FREE}`, who === FREE);
      ctx.check('time to assignment (PLC)', asg.timedOut ? 'timeout' : `${fmt(dt, 2)} s`, `≤ ${fmt(limit, 2)} s (one tDispatchInterval)`, !asg.timedOut && dt <= limit);

      const chime0 = S.chime(asg.state, HALL.nFloor, FREE);
      const served = await S.watch(plc, {
        until: (s) => !S.hallCall(s, HALL.nFloor, HALL.eDir).bLamp && car(s, FREE).eDoorState === DOOR.Open,
        timeoutMs: S.wallTimeout(S.doorCycleSecs()) + S.tripTimeout(Math.abs(PLACEMENT[FREE] - HALL.nFloor)),
        pollMs: 100,
      });
      ctx.check(`served by car ${FREE}`, served.timedOut ? `timeout (${S.describeCar(served.state, FREE)})` : `floor ${car(served.state, FREE).nFloor}, chime +${S.chime(served.state, HALL.nFloor, FREE) - chime0}`,
        `floor ${HALL.nFloor}, chime +1`, !served.timedOut && car(served.state, FREE).nFloor === HALL.nFloor && S.chime(served.state, HALL.nFloor, FREE) - chime0 === 1);
      const moved = cars.filter((n) => n !== FREE && car(served.state, n).nFloor !== PLACEMENT[n]);
      ctx.check('full-load cars stayed', moved.length === 0 ? 'yes' : `moved: ${moved.join(', ')}`, 'yes', moved.length === 0);
    } finally {
      await S.cleanup(ctx);
    }
  },
};
