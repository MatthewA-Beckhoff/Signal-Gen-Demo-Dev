'use strict';
// CALL-6 (collective selective): car 1 at floor 1, car calls 7, 3, 5 pressed in that order. The car stops at
// 3, 5, 7 in travel order, opening its doors at each (nStopCount + 1 per stop), and clears each lamp.
const { DOOR } = require('../../lib/plc');
const { car, mm, DEFAULT_PARAMS: P } = require('../helpers');
const S = require('../lib/scenario');

const N = 1;
const START = 1;
const CALLS = [7, 3, 5];
const EXPECTED = [3, 5, 7];

module.exports = {
  id: 'COLLECTIVE',
  title: 'Collective selective: calls 7, 3, 5 from floor 1',
  async run(ctx) {
    const { plc } = ctx;
    try {
      await S.prepare(plc);
      const s0 = await S.placeCars(plc, { [N]: START });
      const stops0 = car(s0, N).nStopCount;
      const trip0 = car(s0, N).stLastTrip.nTripCount;

      const acks = [];
      for (const f of CALLS) acks.push(await S.carCall(plc, N, f));
      const sReg = await plc.state();
      ctx.check(`car calls ${CALLS.join(', ')} accepted`, `${acks.filter((a) => a.accepted).length} of ${acks.length}`, `${acks.length}`, acks.every((a) => a.accepted));
      const lamps = CALLS.filter((f) => S.carCallLamp(sReg, N, f));
      ctx.check('car call lamps', lamps.join(', '), CALLS.join(', '), lamps.length === CALLS.length);

      // Each stop: nStopCount increments while the car stands at a floor with doors opening/open.
      const stops = [];
      const trips = [];
      let lastStops = stops0;
      let lastTrip = trip0;
      const lampOrder = [];
      const r = await S.watch(plc, {
        timeoutMs: S.tripTimeout(EXPECTED[EXPECTED.length - 1] - START) + S.wallTimeout(2 * S.doorCycleSecs()),
        pollMs: 50,
        onState: (s) => {
          const c = car(s, N);
          if (c.nStopCount !== lastStops) {
            stops.push({ floor: c.nFloor, door: c.eDoorState, delta: c.nStopCount - lastStops });
            lastStops = c.nStopCount;
          }
          if (c.stLastTrip.nTripCount !== lastTrip) { trips.push({ ...c.stLastTrip }); lastTrip = c.stLastTrip.nTripCount; }
          for (const f of CALLS) if (!lampOrder.includes(f) && !S.carCallLamp(s, N, f)) lampOrder.push(f);
        },
        until: (s) => stops.length >= EXPECTED.length && S.isIdle(car(s, N)),
      });
      ctx.check('all calls served, car idle', r.timedOut ? `timeout (${S.describeCar(r.state, N)})` : 'yes', 'yes', !r.timedOut);
      ctx.check('stop order (nStopCount / nFloor)', stops.map((x) => x.floor).join(', ') || 'none', EXPECTED.join(', '),
        stops.length === EXPECTED.length && stops.every((x, i) => x.floor === EXPECTED[i] && x.delta === 1));
      ctx.check('doors not closed at each stop', stops.every((x) => x.door !== DOOR.Closed) ? 'yes' : 'no', 'yes', stops.every((x) => x.door !== DOOR.Closed));
      ctx.check('nStopCount', `+${car(r.state, N).nStopCount - stops0}`, `+${EXPECTED.length}`, car(r.state, N).nStopCount - stops0 === EXPECTED.length);
      ctx.check('trips', trips.map((t) => `${t.nStartFloor}→${t.nStopFloor}`).join(', ') || 'none', '1→3, 3→5, 5→7',
        trips.length === EXPECTED.length && trips.every((t, i) => t.nStopFloor === EXPECTED[i] && t.nStartFloor === (i === 0 ? START : EXPECTED[i - 1])));
      for (const t of trips) ctx.check(`level error ${t.nStartFloor}→${t.nStopFloor}`, mm(t.fLevelError), `|e| ≤ ${P.fLevelTolerance * 1000} mm`, Math.abs(t.fLevelError) <= P.fLevelTolerance);
      ctx.check('lamps cleared in order', lampOrder.join(', '), EXPECTED.join(', '), lampOrder.join(',') === EXPECTED.join(','));
    } finally {
      await S.cleanup(ctx);
    }
  },
};
