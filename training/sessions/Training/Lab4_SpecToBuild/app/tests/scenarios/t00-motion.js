'use strict';
// MOT-1/2/4/6: S-curve trips of car 1 (full length and one floor), measured by the PLC trip recorder.
const { restoreDefaults, resetDiagnostics, testMove, fmt, mm, DEFAULT_PARAMS: P, JERK_MARGIN, ACCEL_EPSILON } = require('../helpers');
const { moveCarTo, waitIdle } = require('../moves');

module.exports = {
  id: 'MOTION',
  title: 'S-curve motion profile (car 1)',
  async run(ctx) {
    const { plc } = ctx;
    await restoreDefaults(plc);
    await resetDiagnostics(plc);
    const nCar = 1;
    const tol = P.fLevelTolerance;

    await moveCarTo(plc, nCar, 1);
    const trips = [
      { from: 1, to: 15, full: true },
      { from: 15, to: 14, full: false },
      { from: 14, to: 7, full: null },
      { from: 7, to: 8, full: false },
    ];
    for (const t of trips) {
      await waitIdle(plc, nCar);
      const { ack, trip } = await testMove(plc, nCar, t.to);
      const label = `${t.from}→${t.to}`;
      if (!ctx.check(`${label} accepted and finished`, ack.accepted ? (trip ? 'yes' : 'timeout') : `rejected: ${ack.reason}`, 'yes', ack.accepted && trip)) continue;
      if (t.full === true) {
        ctx.check(`${label} peak v`, `${fmt(trip.fPeakVelocity, 4)} m/s`, `${P.fRatedSpeed} ± 0.01`, Math.abs(trip.fPeakVelocity - P.fRatedSpeed) <= 0.01);
      } else if (t.full === false) {
        ctx.check(`${label} peak v (one floor)`, `${fmt(trip.fPeakVelocity, 4)} m/s`, `< ${P.fRatedSpeed}`, trip.fPeakVelocity < P.fRatedSpeed);
      }
      ctx.check(`${label} peak |a|`, `${fmt(trip.fPeakAccel, 6)} m/s²`, `≤ ${P.fAccel}`, trip.fPeakAccel <= P.fAccel + ACCEL_EPSILON);
      ctx.check(`${label} peak |jerk|`, `${fmt(trip.fPeakJerk, 6)} m/s³`, `≤ ${P.fJerk} (+${JERK_MARGIN})`, trip.fPeakJerk <= P.fJerk + JERK_MARGIN);
      ctx.check(`${label} level error`, mm(trip.fLevelError), `|e| ≤ ${tol * 1000} mm`, Math.abs(trip.fLevelError) <= tol);
      ctx.check(`${label} stop floor`, trip.nStopFloor, t.to, trip.nStopFloor === t.to);
      ctx.note(`${label}: trip time ${fmt(trip.fTripTime, 2)} s (PLC time)`);
      if (t.full === true) ctx.check(`${label} trip time`, `${fmt(trip.fTripTime, 2)} s`, '22–24 s', trip.fTripTime >= 22 && trip.fTripTime <= 24);
    }
    const d = (await plc.state()).stDiag;
    ctx.check('g-limit violations', d.nGLimitViolations, 0, d.nGLimitViolations === 0);
  },
};
