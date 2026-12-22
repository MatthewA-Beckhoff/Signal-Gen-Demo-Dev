'use strict';
// MOT-5: speed and acceleration don't depend on load. Car 1 travels 1 → 15 empty and again with 850 kg (full load,
// below overload) from exactly the same start (SimPlaceCar). The PLC trip records must be identical.
const { car, fmt, mm, resetDiagnostics, DEFAULT_PARAMS: P } = require('../helpers');
const S = require('../lib/scenario');

const N = 1;
const FROM = 1;
const TO = 15;
const LOADED_KG = 850;
const PEAK_EPS = 1e-9;      // identical within floating-point noise
const TIME_EPS = 1e-6;      // trip time is a whole number of cycles

async function trip(ctx, label, kg) {
  const { plc } = ctx;
  await S.requireIdle(plc, [N]);
  await S.placeCars(plc, { [N]: FROM });
  const s0 = await S.setLoads(plc, { [N]: kg });
  const c0 = car(s0, N);
  ctx.check(`${label}: load flags`, `${fmt(c0.fLoadKg, 0)} kg, full ${c0.bFullLoad}, overload ${c0.bOverload}`, `${kg} kg, full ${kg >= P.fRatedLoad * P.fFullLoadPercent / 100}, overload false`, c0.bOverload === false);
  const before = c0.stLastTrip.nTripCount;
  const cc = await S.carCall(plc, N, TO);
  if (!ctx.check(`${label}: car call ${TO}`, cc.accepted ? 'Accepted' : `Rejected '${cc.reason}'`, 'Accepted', cc.accepted)) return null;
  const t = await S.waitTrip(plc, N, before, S.tripTimeout(TO - FROM));
  if (!ctx.check(`${label}: trip ${FROM}→${TO}`, t ? `${t.nStartFloor} → ${t.nStopFloor}` : 'timeout', `${FROM} → ${TO}`, !!t && t.nStopFloor === TO)) return null;
  ctx.note(`${label}: peak v ${fmt(t.fPeakVelocity, 6)}, a ${fmt(t.fPeakAccel, 6)}, j ${fmt(t.fPeakJerk, 6)}, time ${fmt(t.fTripTime, 3)} s, level ${mm(t.fLevelError)}`);
  await S.requireIdle(plc, [N], S.wallTimeout(S.doorCycleSecs() + 2));
  return t;
}

module.exports = {
  id: 'MOT-5',
  title: 'Motion independent of load (850 kg vs empty)',
  async run(ctx) {
    const { plc } = ctx;
    try {
      await S.prepare(plc);
      await resetDiagnostics(plc);
      const empty = await trip(ctx, 'empty', 0);
      const loaded = await trip(ctx, `${LOADED_KG} kg`, LOADED_KG);
      if (!empty || !loaded) return;
      ctx.check('empty: peak v', `${fmt(empty.fPeakVelocity, 4)} m/s`, `${P.fRatedSpeed} ± 0.01`, Math.abs(empty.fPeakVelocity - P.fRatedSpeed) <= 0.01);
      for (const [field, unit, eps] of [['fPeakVelocity', 'm/s', PEAK_EPS], ['fPeakAccel', 'm/s²', PEAK_EPS], ['fPeakJerk', 'm/s³', PEAK_EPS], ['fTripTime', 's', TIME_EPS]]) {
        const d = loaded[field] - empty[field];
        ctx.check(`Δ ${field} (loaded − empty)`, `${d.toExponential(2)} ${unit}`, `|Δ| ≤ ${eps.toExponential(0)}`, Math.abs(d) <= eps);
      }
      ctx.check('level error loaded', mm(loaded.fLevelError), `|e| ≤ ${P.fLevelTolerance * 1000} mm`, Math.abs(loaded.fLevelError) <= P.fLevelTolerance);
      const d = (await plc.state()).stDiag;
      ctx.check('g-limit violations', d.nGLimitViolations, 0, d.nGLimitViolations === 0);
    } finally {
      await S.cleanup(ctx);
    }
  },
};
