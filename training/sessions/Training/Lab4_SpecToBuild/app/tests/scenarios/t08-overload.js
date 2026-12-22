'use strict';
// T-8 (LOAD-3, DOOR-4): load 1050 kg. Overload set while the doors close reopens them; the car does not depart with
// a car call pending, the doors stay open, Door Close is rejected. Unloading resumes normal service.
const { CMD, DOOR } = require('../../lib/plc');
const { car, fmt, DEFAULT_PARAMS: P } = require('../helpers');
const S = require('../lib/scenario');

const N = 1;
const FLOOR = 5;
const TARGET = 9;
const OVERLOAD_KG = 1050;
const REVERSE_WINDOW_S = 0.3;

module.exports = {
  id: 'T-8',
  title: 'Overload 1050 kg: no departure, doors stay open',
  async run(ctx) {
    const { plc } = ctx;
    try {
      await S.prepare(plc);
      const s0 = await S.placeCars(plc, { [N]: FLOOR });
      const pos0 = car(s0, N).fPosition;
      const trip0 = car(s0, N).stLastTrip.nTripCount;

      // Overload while the doors close → they reopen.
      await S.startDoorCycle(plc, N);
      const sC = await S.waitDoor(plc, N, DOOR.Closing, S.wallTimeout(S.doorCycleSecs()));
      if (!ctx.check('doors closing', sC ? 'Closing' : 'timeout', 'Closing', !!sC)) return;
      const ld = await S.command(plc, CMD.SetLoad, { nCar: N, fValue: OVERLOAD_KG });
      const s1 = await plc.state();
      ctx.check(`SetLoad ${OVERLOAD_KG} kg`, ld.accepted ? 'Accepted' : `Rejected '${ld.reason}'`, 'Accepted', ld.accepted);
      const c1 = car(s1, N);
      ctx.check('load flags', `fLoadKg ${fmt(c1.fLoadKg, 0)}, bOverload ${c1.bOverload}, bFullLoad ${c1.bFullLoad}`, `${OVERLOAD_KG}, TRUE, TRUE`, Math.abs(c1.fLoadKg - OVERLOAD_KG) < 1e-6 && c1.bOverload && c1.bFullLoad);
      const rev = await S.watch(plc, {
        until: (s) => [DOOR.Opening, DOOR.Open].includes(car(s, N).eDoorState) || S.plcSecs(s1, s) > REVERSE_WINDOW_S,
        timeoutMs: S.wallTimeout(REVERSE_WINDOW_S),
        pollMs: 20,
      });
      ctx.check('doors reopen on overload', S.doorName(car(rev.state, N).eDoorState), 'Opening/Open', [DOOR.Opening, DOOR.Open].includes(car(rev.state, N).eDoorState));

      // A car call is registered but the car does not depart; Door Close is rejected.
      const cc = await S.carCall(plc, N, TARGET);
      ctx.check(`car call ${TARGET} while overloaded`, cc.accepted ? 'Accepted' : `Rejected '${cc.reason}'`, 'Accepted', cc.accepted);
      await S.waitDoor(plc, N, DOOR.Open, S.wallTimeout(S.secs(P.tDoorOpen) * 2));
      const dc = await S.doorClose(plc, N);
      ctx.check('Door Close while overloaded', dc.accepted ? 'Accepted' : `Rejected '${dc.reason}'`, 'Rejected', !dc.accepted);

      const holdS = S.secs(P.tDwell + P.tDoorClose) + 4;
      let closedSeen = false;
      let moved = false;
      let maxV = 0;
      await S.holdPlc(plc, holdS, (s) => {
        const c = car(s, N);
        if (c.eDoorState === DOOR.Closed) closedSeen = true;
        maxV = Math.max(maxV, Math.abs(c.fVelocity));
        if (Math.abs(c.fPosition - pos0) > P.fLevelTolerance || Math.abs(c.fVelocity) > 1e-9) moved = true;
      });
      ctx.check(`car departs while overloaded (${fmt(holdS, 0)} s)`, `${moved ? 'yes' : 'no'} (max |v| ${fmt(maxV, 4)} m/s)`, 'no', !moved);
      ctx.check(`doors closed while overloaded (${fmt(holdS, 0)} s)`, closedSeen ? 'yes' : 'no', 'no', !closedSeen);

      // Unload: normal operation resumes and the call is served.
      const un = await S.command(plc, CMD.SetLoad, { nCar: N, fValue: 0 });
      ctx.check('SetLoad 0 kg', un.accepted ? 'Accepted' : `Rejected '${un.reason}'`, 'Accepted', un.accepted);
      const sU = await plc.state();
      ctx.check('bOverload after unloading', car(sU, N).bOverload, false, car(sU, N).bOverload === false);
      const trip = await S.waitTrip(plc, N, trip0, S.tripTimeout(TARGET - FLOOR) + S.wallTimeout(S.doorCycleSecs()));
      ctx.check('trip after unloading', trip ? `${trip.nStartFloor} → ${trip.nStopFloor}` : 'timeout', `${FLOOR} → ${TARGET}`, !!trip && trip.nStartFloor === FLOOR && trip.nStopFloor === TARGET);
      await S.requireIdle(plc, [N], S.wallTimeout(S.doorCycleSecs() + 2));
    } finally {
      await S.cleanup(ctx);
    }
  },
};
