'use strict';
// T-5 (PRI-1/2/3, MOT-5): two equal hall calls, one pressed repeatedly. Car 1 stands midway between them; the other
// cars are full-load (ineligible). Both calls are registered while car 1 is full-load too, so the dispatcher sees
// them in the same evaluation once car 1 is unloaded. The higher-priority call must be served first. Two rounds
// with the roles swapped rule out a floor-order bias. Car speed is unchanged (peak v = fRatedSpeed ± 0.01).
const { DIR, DOOR } = require('../../lib/plc');
const { car, fmt, DEFAULT_PARAMS: P } = require('../helpers');
const S = require('../lib/scenario');

const N = 1;
const MID = 8;
const CALL_A = { nFloor: 4, eDir: DIR.Down, name: '4 Down' };  // 4 floors below MID
const CALL_B = { nFloor: 12, eDir: DIR.Up, name: '12 Up' };    // 4 floors above MID
const OTHERS = { 2: 1, 3: 3, 4: 15 };
const FULL_KG = 850;
const SPEED_TOL = 0.01;

module.exports = {
  id: 'T-5',
  title: 'Call priority: higher-priority call served first',
  async run(ctx) {
    const { plc } = ctx;
    try {
      await S.prepare(plc);
      await S.placeCars(plc, OTHERS);
      await S.setLoads(plc, Object.fromEntries(Object.keys(OTHERS).map((n) => [n, FULL_KG])));
      const presses = 1 + P.nPriorityMax; // first press registers (0), each further press +1

      for (const [round, high, low] of [[1, CALL_B, CALL_A], [2, CALL_A, CALL_B]]) {
        const tag = `round ${round}`;
        await S.requireIdle(plc, [N]);
        await S.placeCars(plc, { [N]: MID });
        await S.setLoads(plc, { [N]: FULL_KG }); // all cars ineligible while the calls are registered

        const lowAcks = await S.pressHall(plc, low.nFloor, low.eDir, 1);
        const acks = await S.pressHall(plc, high.nFloor, high.eDir, presses + (round === 1 ? 1 : 0));
        const sReg = await plc.state();
        const all = [...lowAcks, ...acks];
        ctx.check(`${tag}: presses accepted`, `${all.filter((a) => a.accepted).length} of ${all.length}`, `${all.length}`, all.every((a) => a.accepted));
        const pLow = S.hallCall(sReg, low.nFloor, low.eDir).nPriority;
        const pHigh = S.hallCall(sReg, high.nFloor, high.eDir).nPriority;
        ctx.check(`${tag}: priority ${low.name} (1 press)`, pLow, 0, pLow === 0);
        ctx.check(`${tag}: priority ${high.name} (${acks.length} presses)`, pHigh, `${P.nPriorityMax}${round === 1 ? ' (capped)' : ''}`, pHigh === P.nPriorityMax);

        // No eligible car: both calls stay unassigned for more than one dispatch interval.
        const hold = await S.holdPlc(plc, 2 * S.secs(P.tDispatchInterval));
        const unassigned = [low, high].every((c) => S.hallCall(hold.state, c.nFloor, c.eDir).nAssignedCar === 0);
        ctx.check(`${tag}: calls unassigned while all cars full`, unassigned ? 'yes' : 'no', 'yes', unassigned);

        const sStart = await S.setLoads(plc, { [N]: 0 });
        const chime0 = { low: S.chime(sStart, low.nFloor, N), high: S.chime(sStart, high.nFloor, N) };
        const order = [];
        const trips = [];
        let lastTrip = car(sStart, N).stLastTrip.nTripCount;
        const r = await S.watch(plc, {
          timeoutMs: S.tripTimeout(4) + S.tripTimeout(8),
          pollMs: 100,
          onState: (s) => {
            for (const [key, c] of [['high', high], ['low', low]]) {
              if (!order.includes(key) && !S.hallCall(s, c.nFloor, c.eDir).bLamp) order.push(key);
            }
            const t = car(s, N).stLastTrip;
            if (t.nTripCount !== lastTrip) { trips.push({ ...t }); lastTrip = t.nTripCount; }
          },
          until: () => order.length === 2,
        });
        ctx.check(`${tag}: both calls served`, r.timedOut ? `timeout (${S.describeCar(r.state, N)})` : 'yes', 'yes', !r.timedOut);
        ctx.check(`${tag}: served first`, order[0] === 'high' ? high.name : (order[0] === 'low' ? low.name : 'none'), `${high.name} (priority ${P.nPriorityMax})`, order[0] === 'high');
        const dHigh = S.chime(r.state, high.nFloor, N) - chime0.high;
        const dLow = S.chime(r.state, low.nFloor, N) - chime0.low;
        ctx.check(`${tag}: served by car ${N} (chimes)`, `${high.name} +${dHigh}, ${low.name} +${dLow}`, '+1, +1', dHigh === 1 && dLow === 1);
        const prio = [high, low].map((c) => S.hallCall(r.state, c.nFloor, c.eDir).nPriority);
        ctx.check(`${tag}: priorities after service`, prio.join(', '), '0, 0', prio.every((p) => p === 0));

        // Wait for the last door cycle so the second trip record is complete.
        const idle = await S.waitIdle(plc, [N], S.wallTimeout(S.doorCycleSecs() + 2));
        const tLast = car(idle.state, N).stLastTrip;
        if (tLast.nTripCount !== lastTrip) trips.push({ ...tLast });
        ctx.check(`${tag}: trips`, trips.map((t) => `${t.nStartFloor}→${t.nStopFloor}`).join(', ') || 'none',
          `${MID}→${high.nFloor}, ${high.nFloor}→${low.nFloor}`,
          trips.length === 2 && trips[0].nStopFloor === high.nFloor && trips[1].nStopFloor === low.nFloor);
        for (const t of trips) {
          ctx.check(`${tag}: peak v ${t.nStartFloor}→${t.nStopFloor}`, `${fmt(t.fPeakVelocity, 4)} m/s`, `${P.fRatedSpeed} ± ${SPEED_TOL}`, Math.abs(t.fPeakVelocity - P.fRatedSpeed) <= SPEED_TOL);
        }
        if (car(idle.state, N).eDoorState !== DOOR.Closed) ctx.note(`${tag}: car ${N} doors not closed at the end of the round`);
      }
    } finally {
      await S.cleanup(ctx);
    }
  },
};
