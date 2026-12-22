'use strict';
// T-12 (CFG-2/3, PLC part): ApplyConfig nFloors = 20 while all cars are idle → accepted, calls cleared, revision + 1.
// While a car moves or has its doors open → rejected with a reason naming the car, nothing changes.
// Back to 15 floors: cars above the new top floor are placed at the top.
const { DIR, DOOR } = require('../../lib/plc');
const { car, fmt, DEFAULT_PARAMS: P } = require('../helpers');
const S = require('../lib/scenario');

const BIG = 20;
const N = 1;
const FAR = 18;           // car call only valid with 20 floors
const HALL_FLOOR = 5;
const FULL_KG = 850;

const ackText = (a) => (a.accepted ? 'Accepted' : `Rejected '${a.reason}'`);

module.exports = {
  id: 'T-12',
  title: 'Apply configuration: nFloors 20 idle / moving, back to 15',
  async run(ctx) {
    const { plc } = ctx;
    try {
      const s0 = await S.prepare(plc);
      const cars = S.carNumbers(s0);
      await S.placeCars(plc, { 1: 1, 2: 4, 3: 8, 4: 12 });

      // Out of range before the change.
      const oor = await S.carCall(plc, N, FAR);
      ctx.check(`car call ${FAR} with ${s0.nFloorsActive} floors`, ackText(oor), "Rejected ('floor out of range')", !oor.accepted && /range/i.test(oor.reason));

      // A registered call that Apply must clear: hall call with all cars full-load (unassigned, cars stay idle).
      await S.setLoads(plc, Object.fromEntries(cars.map((n) => [n, FULL_KG])));
      const hc = await S.hallCallCmd(plc, HALL_FLOOR, DIR.Up);
      const sReg = await plc.state();
      ctx.check(`hall call ${HALL_FLOOR} Up registered (unassigned)`, `${ackText(hc)}, lamp ${S.hallCall(sReg, HALL_FLOOR, DIR.Up).bLamp}`, 'Accepted, TRUE', hc.accepted && S.hallCall(sReg, HALL_FLOOR, DIR.Up).bLamp);

      await plc.setParams({ nFloors: BIG });
      const rev0 = (await plc.state()).nConfigRevision;
      const ap = await S.applyConfig(plc);
      const s1 = await plc.state();
      ctx.check(`ApplyConfig ${BIG} while idle`, ackText(ap), 'Accepted', ap.accepted);
      ctx.check('nFloorsActive', s1.nFloorsActive, BIG, s1.nFloorsActive === BIG);
      ctx.check('nConfigRevision', `+${s1.nConfigRevision - rev0}`, '+1', s1.nConfigRevision - rev0 === 1);
      ctx.check('calls cleared', S.anyLamp(s1) ? 'lamps lit' : 'none', 'none', !S.anyLamp(s1));
      ctx.check('penthouse / floor height unchanged', `${s1.nPenthouseActive}, ${fmt(s1.fFloorHeightActive, 2)} m`, `${P.nPenthouseFloor}, ${fmt(P.fFloorHeight, 2)} m`, s1.nPenthouseActive === P.nPenthouseFloor && Math.abs(s1.fFloorHeightActive - P.fFloorHeight) < 1e-9);
      await S.setLoads(plc, Object.fromEntries(cars.map((n) => [n, 0])));
      if (!ap.accepted) return;

      // While moving: rejected, naming the car; nothing changes.
      const trip0 = car(s1, N).stLastTrip.nTripCount;
      const cc = await S.carCall(plc, N, FAR);
      ctx.check(`car call ${FAR} with ${BIG} floors`, ackText(cc), 'Accepted', cc.accepted);
      const mv = await S.watch(plc, { until: (s) => Math.abs(car(s, N).fVelocity) > 0.1, timeoutMs: S.wallTimeout(3) });
      await plc.setParams({ nFloors: P.nFloors });
      const rev1 = mv.state.nConfigRevision;
      const rj = await S.applyConfig(plc);
      const s2 = await plc.state();
      ctx.check(`ApplyConfig ${P.nFloors} while car ${N} moves`, ackText(rj), `Rejected ('car ${N} moving')`, !rj.accepted && rj.reason.includes(`car ${N}`));
      ctx.check('config unchanged after rejection', `${s2.nFloorsActive} floors, revision +${s2.nConfigRevision - rev1}`, `${BIG} floors, +0`, s2.nFloorsActive === BIG && s2.nConfigRevision === rev1);
      ctx.check(`car call ${FAR} still registered`, S.carCallLamp(s2, N, FAR), true, S.carCallLamp(s2, N, FAR) === true);

      const trip = await S.waitTrip(plc, N, trip0, S.tripTimeout(FAR));
      ctx.check(`trip to floor ${FAR}`, trip ? `${trip.nStartFloor} → ${trip.nStopFloor}` : 'timeout', `1 → ${FAR}`, !!trip && trip.nStopFloor === FAR);

      // While doors are open: rejected, naming the car.
      await S.requireIdle(plc, null, S.wallTimeout(S.doorCycleSecs() + 2));
      await S.startDoorCycle(plc, N);
      const sOpen = await S.watch(plc, { until: (s) => car(s, N).eDoorState !== DOOR.Closed, timeoutMs: S.wallTimeout(1) });
      const rd = await S.applyConfig(plc);
      ctx.check(`ApplyConfig while car ${N} doors ${S.doorName(car(sOpen.state, N).eDoorState)}`, ackText(rd), `Rejected (names car ${N})`, !rd.accepted && rd.reason.includes(`car ${N}`));

      // Back to 15 floors: cars above the top are placed at the top.
      await S.requireIdle(plc, null, S.wallTimeout(S.doorCycleSecs() + 2));
      await S.placeCars(plc, { 4: BIG });
      const rev2 = (await plc.state()).nConfigRevision;
      const back = await S.applyConfig(plc);
      const s3 = await plc.state();
      ctx.check(`ApplyConfig ${P.nFloors} while idle`, ackText(back), 'Accepted', back.accepted);
      ctx.check('nFloorsActive / revision', `${s3.nFloorsActive}, +${s3.nConfigRevision - rev2}`, `${P.nFloors}, +1`, s3.nFloorsActive === P.nFloors && s3.nConfigRevision - rev2 === 1);
      const top = s3.nFloorsActive;
      const above = [[N, FAR], [4, BIG]].map(([n, f]) => `car ${n} ${f}→${car(s3, n).nFloor}`);
      ctx.check('cars above the new top placed at the top', above.join(', '), `→ ${top}`, car(s3, N).nFloor === top && car(s3, 4).nFloor === top
        && Math.abs(car(s3, 4).fPosition - S.floorPosition(s3, top)) < 1e-6);
      const unchanged = [2, 3].filter((n) => car(s3, n).nFloor !== { 2: 4, 3: 8 }[n]);
      ctx.check('cars below the top unchanged', unchanged.length === 0 ? 'yes' : `moved: ${unchanged.join(', ')}`, 'yes', unchanged.length === 0);
      const sI = await S.waitIdle(plc, null, S.wallTimeout(2));
      ctx.check('cars idle after Apply', sI.timedOut ? S.describeCars(sI.state) : 'yes', 'yes', !sI.timedOut);
    } finally {
      await S.cleanup(ctx);
    }
  },
};
