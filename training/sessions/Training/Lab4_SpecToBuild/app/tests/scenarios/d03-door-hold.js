'use strict';
// DOOR-3 / CALL-5: a held Door Open keeps the doors open past the dwell, and a car call to the standing floor
// (CALL-5, acts as a Door Open press) does not end the hold. Release lets the doors close again.
const { CMD, DOOR } = require('../../lib/plc');
const { car, fmt, DEFAULT_PARAMS: P } = require('../helpers');
const S = require('../lib/scenario');

const N = 1;
const FLOOR = 5;
const EXTRA_HOLD_S = 2.0;     // PLC time beyond tDwell the doors must stay open while held

module.exports = {
  id: 'DOOR-3',
  title: 'Held Door Open survives the dwell and a car call to the standing floor',
  async run(ctx) {
    const { plc } = ctx;
    try {
      await S.prepare(plc);
      await S.placeCars(plc, { [N]: FLOOR });
      await S.startDoorCycle(plc, N);
      const sOpen = await S.waitDoor(plc, N, DOOR.Open, S.wallTimeout(S.secs(P.tDoorOpen) * 2));
      if (!ctx.check('doors open', sOpen ? 'Open' : 'timeout', 'Open', !!sOpen)) return;

      const press = await S.doorOpenPress(plc, N);
      if (!ctx.check('Door Open press (hold)', press.accepted ? 'Accepted' : `Rejected '${press.reason}'`, 'Accepted', press.accepted)) return;
      const cc = await plc.sendCommand({ eCmd: CMD.CarCall, nCar: N, nFloor: FLOOR });
      ctx.check(`car call ${FLOOR} at the standing floor`, cc.accepted ? 'Accepted' : `Rejected '${cc.reason}'`, 'Accepted', cc.accepted);

      const holdS = S.secs(P.tDwell) + EXTRA_HOLD_S;
      const w = await S.watch(plc, { until: (s) => car(s, N).eDoorState !== DOOR.Open, timeoutMs: S.wallTimeout(holdS) });
      const sH = await plc.state();
      ctx.check(`doors while held (tDwell + ${EXTRA_HOLD_S} s PLC)`, w.timedOut ? 'Open' : S.doorName(car(w.state, N).eDoorState),
        'Open', w.timedOut && car(sH, N).eDoorState === DOOR.Open);

      const rel = await S.doorOpenRelease(plc, N);
      ctx.check('Door Open release', rel.accepted ? 'Accepted' : `Rejected '${rel.reason}'`, 'Accepted', rel.accepted);
      const sC = await S.waitDoor(plc, N, DOOR.Closed, S.wallTimeout(S.secs(P.tDwell) + S.secs(P.tDoorClose) + 2));
      ctx.check('doors closed after release', sC ? 'Closed' : 'timeout', 'Closed', !!sC);
      ctx.note(`hold observed for ${fmt(holdS, 1)} s PLC time`);
    } finally {
      await S.cleanup(ctx);
    }
  },
};
