'use strict';
// Phase 1 foundation: heartbeat rate, command handshake (duplicate nSeq, unknown command).
const { CMD, sleep } = require('../../lib/plc');
const { fmt } = require('../helpers');

module.exports = {
  id: 'P1',
  title: 'Heartbeat and command handshake',
  async run(ctx) {
    const { plc } = ctx;

    // Heartbeat: 100 per second ± 1 % (two reads 10 s apart). Measured against the task's DC time, because the
    // VM's real-time clock does not run at Windows wall-clock speed; the wall-clock rate is reported as a note.
    const readHb = async () => {
      const [hb, ti] = await Promise.all([
        plc.read('GVL_Api.stState.nHeartbeat'),
        plc.read('TwinCAT_SystemInfoVarList._TaskInfo[1]'),
      ]);
      return { hb, dc: BigInt(ti.DcTaskTime), wall: process.hrtime.bigint() };
    };
    const a = await readHb();
    await sleep(10000);
    const b = await readHb();
    const dcSecs = Number(b.dc - a.dc) / 1e9;
    const wallSecs = Number(b.wall - a.wall) / 1e9;
    const rate = (b.hb - a.hb) / dcSecs;
    ctx.check('heartbeat rate (PLC DC time)', `${fmt(rate, 2)} /s over ${fmt(dcSecs, 2)} s`, '100 /s ± 1 %', Math.abs(rate - 100) <= 1);
    ctx.note(`wall clock: ${fmt((b.hb - a.hb) / wallSecs, 2)} heartbeats/s; PLC DC time ran ${fmt(dcSecs / wallSecs * 100, 1)} % of Windows time`);

    // Duplicate nSeq is applied once (ApplyConfig with unchanged parameters counts nConfigRevision).
    const c0 = (await plc.state()).nConfigRevision;
    const ack = await plc.sendDuplicateForTest({ eCmd: CMD.ApplyConfig });
    await sleep(100);
    const c1 = (await plc.state()).nConfigRevision;
    ctx.check('duplicate nSeq acked', ack.accepted, true, ack.accepted);
    ctx.check('duplicate nSeq processed', `${c1 - c0} time(s)`, '1 time', c1 - c0 === 1);

    // Unknown command is rejected with a reason.
    const r0 = (await plc.state()).stDiag.nRejectedCommands;
    const bad = await plc.sendCommand({ eCmd: 99 });
    const d = (await plc.state()).stDiag;
    ctx.check('unknown command result', bad.accepted ? 'Accepted' : 'Rejected', 'Rejected', !bad.accepted);
    ctx.check('unknown command reason', `'${bad.reason}'`, 'non-empty', bad.reason.length > 0);
    ctx.check('nRejectedCommands', `+${d.nRejectedCommands - r0}`, '+1', d.nRejectedCommands - r0 === 1);
    ctx.check('sLastRejectReason', `'${d.sLastRejectReason}'`, 'same reason', d.sLastRejectReason === bad.reason);
  },
};
