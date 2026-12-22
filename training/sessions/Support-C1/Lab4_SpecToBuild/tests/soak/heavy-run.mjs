// Acceptance 2: heavy traffic with random obstructions, overloads, faults and one fire recall. Not part of npm test.
// Usage: node tests/soak/heavy-run.mjs [minutes]
import { openBuilding, Ev, CARS, Mode, sleep, r3 } from '../lib/plc.js';

const minutes = Number(process.argv[2] ?? 30);
const { plc, b } = await openBuilding();
await b.reset([1, 5, 9, 14], { parking: true });
await plc.write('MAIN.bResetTiming', true);
await b.op('bPranks', true); await b.op('bClockPaused', false); await b.op('bResetStatistics', true);
const v0 = await b.violations();
const c0 = await plc.read('MAIN.fbTraffic.nCreated'); const s0 = await plc.read('MAIN.fbTraffic.nServed');
await b.op('fTrafficRate', 20); await b.op('bTraffic', true);

let seed = 20260101; const rnd = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
const count = { obstruction: 0, overload: 0, fault: 0, recall: 0 }; const events = {}; let mark = await plc.mark(); let ids = 0; let worstExec = 0; let cycle = 0; let stalled = 0;
const start = Date.now(); const end = start + minutes * 60000; let next = start + 10000; let recallAt = start + minutes * 30000;
const active = new Map(); // car -> { until, undo }
const tick = async () => {
  const e = await plc.events(mark); if (e.length) { mark = e.at(-1).nNumber; ids += e.length; for (const x of e) events[x.eCode] = (events[x.eCode] ?? 0) + 1; }
  const s = await b.status(); worstExec = Math.max(worstExec, s.fExecTimeMax); if (s.nCycle === cycle) stalled++; cycle = s.nCycle;
  for (const [car, a] of active) if (Date.now() > a.until) { await a.undo(); active.delete(car); }
  return s;
};
const report = (s) => console.log(`${((Date.now() - start) / 60000).toFixed(0).padStart(3)} min  violations ${s.anViolations.join(' ')}  waiting ${s.nWaiting} riding ${s.nRiding}  exec max ${r3(s.fExecTimeMax)} ms  overruns ${s.nOverruns}  ${JSON.stringify(count)}`);
let lastReport = 0; let lastTick = Date.now(); let longestGap = 0; const o0 = (await b.status()).nOverruns;
while (Date.now() < end) {
  const s = await tick();
  longestGap = Math.max(longestGap, Date.now() - lastTick); lastTick = Date.now();
  if (Date.now() - lastReport > 300000) { report(s); lastReport = Date.now(); }
  if (Date.now() > next) {
    next = Date.now() + 8000 + rnd() * 12000;
    const car = 1 + Math.floor(rnd() * CARS);
    if (!active.has(car)) {
      const kind = ['obstruction', 'overload', 'fault'][Math.floor(rnd() * 3)]; count[kind]++;
      if (kind === 'obstruction') { await b.set(car, 'bObstruction', true); active.set(car, { until: Date.now() + 5000 + rnd() * 30000, undo: () => b.set(car, 'bObstruction', false) }); }
      if (kind === 'overload') { await b.set(car, 'fManualLoad', 1200); active.set(car, { until: Date.now() + 5000 + rnd() * 15000, undo: () => b.set(car, 'fManualLoad', 0) }); }
      if (kind === 'fault') { await b.set(car, 'bFault', true); active.set(car, { until: Date.now() + 5000 + rnd() * 20000, undo: () => b.set(car, 'bFaultReset', true) }); }
    }
  }
  if (recallAt && Date.now() > recallAt) {
    recallAt = 0; count.recall++;
    await b.op('nAlarmFloor', 5); await b.op('bFireAlarm', true);
    active.set('alarm', { until: Date.now() + 60000, undo: async () => {
      const x = await b.status();
      console.log(`     fire recall: ${x.aCars.filter((c) => c.eMode === Mode.FireRecall && c.nFloor === 1 && c.fDoorOpening >= 1).length} cars at floor 1 with open doors, modes ${x.aCars.map((c) => c.eMode).join(' ')}`);
      await b.op('bFireAlarm', false); await sleep(100); await b.op('bRecallReset', true);
    } });
  }
  await sleep(400);
}
await b.op('bTraffic', false);
for (const a of active.values()) await a.undo();
active.clear();
const s = await plc.until(async () => { const x = await tick(); return x.nWaiting === 0 && x.nRiding === 0 && x; }, 400000, 'everybody at the destination');
report(s);
const created = (await plc.read('MAIN.fbTraffic.nCreated')) - c0; const served = (await plc.read('MAIN.fbTraffic.nServed')) - s0;
console.log(`passengers ${created} created, ${served} arrived, ${created - served} left early (recall, faults, overload)`);
console.log(`trips ${s.stStatistics.anTrips.join(' ')}, hall calls ${s.stStatistics.nHallServed}, average wait ${r3(s.stStatistics.fAverageWait)} s, longest ${r3(s.stStatistics.fLongestWait)} s`);
console.log(`events ${ids}, doors closed ${events[Ev.DoorClosed]}, nudging ${events[Ev.DoorNudging] ?? 0}, longest cycle gap ${r3((await plc.read('MAIN.fCycleMax')) * 1000)} ms, reads without a new cycle ${stalled}`);
const v = s.anViolations.map((x, i) => x - v0[i]);
const overruns = s.nOverruns - o0;
console.log(`overruns during the run ${overruns}, longest gap between two checks ${r3(longestGap / 1000)} s, fire recalls ${count.recall}`);
if (longestGap > 5000 || count.recall !== 1) { console.log('INVALID: the machine was paused or the run was cut short; repeat it'); await b.leave(); await plc.close(); process.exit(2); }
console.log(v.every((x) => x === 0) && s.fExecTimeMax < 10 ? `PASS: 0 violations in ${minutes} minutes, execution below the cycle time` : `FAIL: violations ${v.join(' ')}, longest execution ${s.fExecTimeMax} ms`);
await b.leave(); await plc.close(); process.exit(0);
