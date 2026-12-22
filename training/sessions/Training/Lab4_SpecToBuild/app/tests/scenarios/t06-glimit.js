'use strict';
// T-6 (MOT-2/4): full-length trip at the default g-limit, then at fGLimit = 0.05 g. Peak |a| <= limit, no violations.
const { restoreDefaults, resetDiagnostics, testMove, fmt, G, DEFAULT_PARAMS: P, ACCEL_EPSILON } = require('../helpers');
const { moveCarTo, waitIdle } = require('../moves');

module.exports = {
  id: 'T-6',
  title: 'g-limit on full-length trips',
  async run(ctx) {
    const { plc } = ctx;
    const nCar = 1;
    try {
      await restoreDefaults(plc);
      await resetDiagnostics(plc);
      for (const gLimit of [P.fGLimit, 0.05]) {
        await moveCarTo(plc, nCar, 1);
        await plc.setParams({ fGLimit: gLimit });
        await resetDiagnostics(plc);
        const limit = Math.min(P.fAccel, gLimit * G);
        await waitIdle(plc, nCar);
        const { ack, trip } = await testMove(plc, nCar, 15);
        if (!ctx.check(`${gLimit} g: trip 1→15 finished`, ack.accepted && trip ? 'yes' : ack.reason, 'yes', ack.accepted && trip)) continue;
        const d = (await plc.state()).stDiag;
        ctx.check(`${gLimit} g: active accel limit`, `${fmt(d.fActiveAccelLimit, 4)} m/s²`, `${fmt(limit, 4)}`, Math.abs(d.fActiveAccelLimit - limit) < 1e-9);
        ctx.check(`${gLimit} g: peak |a|`, `${fmt(trip.fPeakAccel, 6)} m/s²`, `≤ ${fmt(limit, 4)}`, trip.fPeakAccel <= limit + ACCEL_EPSILON);
        ctx.check(`${gLimit} g: peak v`, `${fmt(trip.fPeakVelocity, 4)} m/s`, `${P.fRatedSpeed} ± 0.01`, Math.abs(trip.fPeakVelocity - P.fRatedSpeed) <= 0.01);
        ctx.check(`${gLimit} g: violations`, d.nGLimitViolations, 0, d.nGLimitViolations === 0);
        ctx.note(`${gLimit} g: trip time ${fmt(trip.fTripTime, 2)} s, level error ${fmt(trip.fLevelError * 1000, 4)} mm`);
      }
    } finally {
      await restoreDefaults(plc);
    }
  },
};
