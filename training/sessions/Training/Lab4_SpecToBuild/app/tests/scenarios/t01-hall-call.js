'use strict';
// T-1 (CALL-1/3/4, DSP-1, IND-2): hall call at floor 5 Up with all cars idle. The nearest eligible car is assigned,
// arrives, opens its doors and shows the Up lantern with a chime; the call lamp clears and the priority resets.
const { DIR, DOOR } = require('../../lib/plc');
const { car, fmt, mm, DEFAULT_PARAMS: P } = require('../helpers');
const S = require('../lib/scenario');

const CALL_FLOOR = 5;
const PLACEMENT = { 1: 3, 2: 8, 3: 11, 4: 15 }; // car 1 is clearly nearest (2 floors)

module.exports = {
  id: 'T-1',
  title: 'Hall call 5 Up, all cars idle',
  async run(ctx) {
    const { plc } = ctx;
    try {
      await S.prepare(plc);
      const s0 = await S.placeCars(plc, PLACEMENT);
      const cars = S.carNumbers(s0);
      const expected = cars.reduce((best, n) => (Math.abs(PLACEMENT[n] - CALL_FLOOR) < Math.abs(PLACEMENT[best] - CALL_FLOOR) ? n : best), cars[0]);

      // CALL-1: no Up at the top floor, no Down at floor 1.
      const top = s0.nFloorsActive;
      const upTop = await S.hallCallCmd(plc, top, DIR.Up);
      ctx.check(`HallCall ${top} Up (top floor)`, upTop.accepted ? 'Accepted' : `Rejected '${upTop.reason}'`, 'Rejected', !upTop.accepted);
      const down1 = await S.hallCallCmd(plc, 1, DIR.Down);
      ctx.check('HallCall 1 Down (floor 1)', down1.accepted ? 'Accepted' : `Rejected '${down1.reason}'`, 'Rejected', !down1.accepted);

      const trips0 = cars.map((n) => car(s0, n).stLastTrip.nTripCount);
      const chime0 = cars.map((n) => S.chime(s0, CALL_FLOOR, n));
      const ack = await S.hallCallCmd(plc, CALL_FLOOR, DIR.Up);
      const sReg = await plc.state();
      ctx.check(`HallCall ${CALL_FLOOR} Up accepted`, ack.accepted ? 'Accepted' : `Rejected '${ack.reason}'`, 'Accepted', ack.accepted);
      if (!ack.accepted) return;
      const call = S.hallCall(sReg, CALL_FLOOR, DIR.Up);
      ctx.check('lamp after first press', call.bLamp, true, call.bLamp === true);
      ctx.check('priority after first press', call.nPriority, 0, call.nPriority === 0);

      // DSP-1: assignment within one dispatch interval (+ polling margin).
      const asg = await S.watch(plc, { until: (s) => S.hallCall(s, CALL_FLOOR, DIR.Up).nAssignedCar !== 0, timeoutMs: S.wallTimeout(2) });
      const assigned = S.hallCall(asg.state, CALL_FLOOR, DIR.Up).nAssignedCar;
      const tAssign = S.plcSecs(sReg, asg.state);
      ctx.check('assigned car', assigned || 'none', `car ${expected} (nearest)`, assigned === expected);
      ctx.check('time to assignment (PLC)', `${fmt(tAssign, 2)} s`, `≤ ${fmt(S.secs(P.tDispatchInterval) + 0.1, 2)} s`, !asg.timedOut && tAssign <= S.secs(P.tDispatchInterval) + 0.1);
      if (!assigned) return;

      // Arrival: doors open at floor 5 with the Up lantern for that car.
      let lanternUp = false;
      let lanternWrong = null;
      const served = await S.watch(plc, {
        timeoutMs: S.tripTimeout(Math.abs(PLACEMENT[assigned] - CALL_FLOOR)),
        onState: (s) => {
          const c = car(s, assigned);
          if (c.nFloor === CALL_FLOOR && c.eDoorState !== DOOR.Closed) {
            const l = S.lantern(s, CALL_FLOOR, assigned);
            if (l === DIR.Up) lanternUp = true;
            else if (l !== DIR.None) lanternWrong = l;
          }
        },
        until: (s) => !S.hallCall(s, CALL_FLOOR, DIR.Up).bLamp && car(s, assigned).eDoorState === DOOR.Open,
      });
      const sS = served.state;
      const after = S.hallCall(sS, CALL_FLOOR, DIR.Up);
      ctx.check('served (lamp cleared, doors open)', served.timedOut ? `timeout: ${S.describeCar(sS, assigned)}` : 'yes', 'yes', !served.timedOut);
      ctx.check('car floor at service', car(sS, assigned).nFloor, CALL_FLOOR, car(sS, assigned).nFloor === CALL_FLOOR);
      ctx.check('lantern while doors open', lanternUp ? 'Up' : (lanternWrong !== null ? S.dirName(lanternWrong) : 'not seen'), 'Up', lanternUp && lanternWrong === null);
      ctx.check('chime count', `+${S.chime(sS, CALL_FLOOR, assigned) - chime0[assigned - 1]}`, '+1', S.chime(sS, CALL_FLOOR, assigned) - chime0[assigned - 1] === 1);
      ctx.check('priority after service', after.nPriority, 0, after.nPriority === 0);
      ctx.note(`nAssignedCar after service: ${after.nAssignedCar}`);

      const trip = car(sS, assigned).stLastTrip;
      ctx.check('trip start → stop', `${trip.nStartFloor} → ${trip.nStopFloor}`, `${PLACEMENT[assigned]} → ${CALL_FLOOR}`, trip.nStartFloor === PLACEMENT[assigned] && trip.nStopFloor === CALL_FLOOR);
      ctx.check('level error', mm(trip.fLevelError), `|e| ≤ ${P.fLevelTolerance * 1000} mm`, Math.abs(trip.fLevelError) <= P.fLevelTolerance);

      // Only the assigned car moved; the lantern goes out once the doors have closed.
      const idle = await S.waitIdle(plc, null, S.wallTimeout(S.doorCycleSecs() + 2));
      const others = cars.filter((n) => n !== assigned && car(idle.state, n).stLastTrip.nTripCount !== trips0[n - 1]);
      ctx.check('other cars moved', others.length === 0 ? 'none' : others.join(', '), 'none', others.length === 0);
      const lAfter = S.lantern(idle.state, CALL_FLOOR, assigned);
      ctx.check('lantern after doors closed', S.dirName(lAfter), 'None', !idle.timedOut && lAfter === DIR.None);
    } finally {
      await S.cleanup(ctx);
    }
  },
};
