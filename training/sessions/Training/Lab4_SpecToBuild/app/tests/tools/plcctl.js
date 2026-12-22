'use strict';
// Small CLI for ad hoc reads and parameter writes during verification.
//   node tests/tools/plcctl.js get <path>                e.g. GVL_Param.stParam.fRatedSpeed
//   node tests/tools/plcctl.js param <field> <value>     writes one GVL_Param.stParam field
//   node tests/tools/plcctl.js cmd <eCmd> [nCar] [nFloor] [eDir] [fValue] [sText]

const { Plc, CMD } = require('../../lib/plc');

async function main() {
  const [op, ...rest] = process.argv.slice(2);
  const plc = await new Plc({ autoReconnect: false }).connect();
  try {
    if (op === 'get') {
      console.log(JSON.stringify(await plc.read(rest[0]), null, 2));
    } else if (op === 'param') {
      const [field, raw] = rest;
      const value = Number.isNaN(Number(raw)) ? raw : Number(raw);
      await plc.setParams({ [field]: value });
      console.log(`${field} =`, (await plc.params())[field]);
    } else if (op === 'cmd') {
      const [eCmd, nCar, nFloor, eDir, fValue, sText] = rest;
      const ack = await plc.sendCommand({
        eCmd: CMD[eCmd] ?? Number(eCmd), nCar: Number(nCar ?? 0), nFloor: Number(nFloor ?? 0),
        eDir: Number(eDir ?? 0), fValue: Number(fValue ?? 0), sText: sText ?? '',
      });
      console.log(JSON.stringify(ack));
    } else {
      console.log('usage: get <path> | param <field> <value> | cmd <eCmd> [nCar] [nFloor] [eDir] [fValue] [sText]');
    }
  } finally {
    await plc.disconnect();
  }
}

main().catch((err) => { console.error(err.message); process.exitCode = 1; });
