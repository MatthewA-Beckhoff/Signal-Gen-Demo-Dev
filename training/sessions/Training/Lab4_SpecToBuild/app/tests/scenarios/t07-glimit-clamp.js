'use strict';
// T-7 (MOT-3): fGLimit writes above the ceiling or <= 0 are clamped and flagged.
const { sleep } = require('../../lib/plc');
const { restoreDefaults, resetDiagnostics, DEFAULT_PARAMS, fmt } = require('../helpers');

module.exports = {
  id: 'T-7',
  title: 'fGLimit clamp',
  async run(ctx) {
    const { plc } = ctx;
    await restoreDefaults(plc);
    await resetDiagnostics(plc);

    const cases = [
      { write: 12, expect: 10 },
      { write: 0, expect: DEFAULT_PARAMS.fGLimit },
      { write: -1, expect: DEFAULT_PARAMS.fGLimit },
    ];
    for (const c of cases) {
      await resetDiagnostics(plc);
      await plc.setParams({ fGLimit: c.write });
      await sleep(100);
      const p = await plc.params();
      const d = (await plc.state()).stDiag;
      ctx.check(`fGLimit := ${c.write} reads back`, fmt(p.fGLimit, 3), fmt(c.expect, 3), Math.abs(p.fGLimit - c.expect) < 1e-9);
      ctx.check(`fGLimit := ${c.write} bGLimitClamped`, d.bGLimitClamped, true, d.bGLimitClamped === true);
      ctx.check(`fGLimit := ${c.write} nParamClampCount`, d.nParamClampCount, 1, d.nParamClampCount === 1);
      ctx.check(`fGLimit := ${c.write} sLastParamClamp`, `'${d.sLastParamClamp}'`, "names fGLimit", d.sLastParamClamp.includes('fGLimit'));
    }

    // A valid value is not clamped.
    await resetDiagnostics(plc);
    await plc.setParams({ fGLimit: 0.05 });
    await sleep(100);
    const p = await plc.params();
    const d = (await plc.state()).stDiag;
    ctx.check('fGLimit := 0.05 reads back', fmt(p.fGLimit, 3), '0.050', Math.abs(p.fGLimit - 0.05) < 1e-9);
    ctx.check('fGLimit := 0.05 not flagged', d.bGLimitClamped, false, d.bGLimitClamped === false && d.nParamClampCount === 0);
    ctx.check('active accel limit at 0.05 g', fmt(d.fActiveAccelLimit, 4), '0.4903 m/s²', Math.abs(d.fActiveAccelLimit - 0.05 * 9.80665) < 1e-9);

    await restoreDefaults(plc);
    await resetDiagnostics(plc);
  },
};
