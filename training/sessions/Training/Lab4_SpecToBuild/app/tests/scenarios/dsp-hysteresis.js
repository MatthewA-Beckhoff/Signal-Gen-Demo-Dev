'use strict';
// DSP-4: re-evaluation with hysteresis. Car 1 gets a hall call while it is the only eligible car; then a second car
// becomes eligible (unloaded).
//  A) the new car is cheaper by less than tReassignHysteresis → the call stays with car 1 (no change counted);
//  B) the new car is cheaper by far more → the call moves to it once (nAssignmentChanges + 1), car 1 doesn't serve it.
// Reports every assignment change with its PLC time after the unload and car 1's motion at that moment.
const { DIR } = require('../../lib/plc');
const { car, fmt, DEFAULT_PARAMS: P } = require('../helpers');
const S = require('../lib/scenario');

const N = 1;
const FULL_KG = 850;
const CASES = [
  {
    name: 'A (difference < hysteresis)',
    hall: { nFloor: 8, eDir: DIR.Up },
    placement: { 1: 1, 2: 4, 3: 12, 4: 15 },
    candidate: 2,
    expectChange: false,
  },
  {
    name: 'B (difference > hysteresis)',
    hall: { nFloor: 14, eDir: DIR.Down },
    placement: { 1: 1, 2: 15, 3: 12, 4: 5 },
    candidate: 2,
    expectChange: true,
  },
];

async function runCase(ctx, c) {
  const { plc } = ctx;
  const tag = c.name.split(' ')[0];
  const { nFloor, eDir } = c.hall;
  const others = Object.keys(c.placement).map(Number).filter((n) => n !== N);
  await S.requireIdle(plc);
  await S.setLoads(plc, Object.fromEntries(Object.keys(c.placement).map((n) => [n, 0])));
  await S.placeCars(plc, c.placement);
  await S.setLoads(plc, Object.fromEntries(others.map((n) => [n, FULL_KG])));

  const est1 = S.estimateTripTime(Math.abs(c.placement[N] - nFloor) * P.fFloorHeight);
  const est2 = S.estimateTripTime(Math.abs(c.placement[c.candidate] - nFloor) * P.fFloorHeight);
  ctx.note(`${tag}: travel estimate car ${N} ${fmt(est1, 1)} s vs car ${c.candidate} ${fmt(est2, 1)} s (Δ ${fmt(est1 - est2, 1)} s, hysteresis ${fmt(S.secs(P.tReassignHysteresis), 1)} s)`);

  const hc = await S.hallCallCmd(plc, nFloor, eDir);
  if (!ctx.check(`${tag}: hall call ${nFloor} ${S.dirName(eDir)}`, hc.accepted ? 'Accepted' : `Rejected '${hc.reason}'`, 'Accepted', hc.accepted)) return;
  const asg = await S.watch(plc, { until: (s) => S.hallCall(s, nFloor, eDir).nAssignedCar !== 0, timeoutMs: S.wallTimeout(2), pollMs: 20 });
  const first = S.hallCall(asg.state, nFloor, eDir).nAssignedCar;
  if (!ctx.check(`${tag}: first assignment`, first ? `car ${first}` : 'none', `car ${N} (only eligible)`, first === N)) return;

  const sU = await plc.state();
  const changes0 = sU.stDiag.nAssignmentChanges;
  const chime0 = S.carNumbers(sU).map((n) => S.chime(sU, nFloor, n));
  await S.setLoads(plc, { [c.candidate]: 0 });

  const history = [];
  let current = first;
  const r = await S.watch(plc, {
    timeoutMs: S.tripTimeout(15),
    pollMs: 50,
    onState: (s) => {
      const a = S.hallCall(s, nFloor, eDir).nAssignedCar;
      if (a !== current && a !== 0) {
        const c1 = car(s, N);
        history.push({ to: a, t: S.plcSecs(sU, s), floor: c1.nFloor, v: c1.fVelocity, acc: c1.fAccel, state: S.carStateName(c1.eCarState) });
        current = a;
      }
    },
    until: (s) => !S.hallCall(s, nFloor, eDir).bLamp,
  });
  const sEnd = r.state;
  const dChanges = sEnd.stDiag.nAssignmentChanges - changes0;
  const servedBy = S.carNumbers(sEnd).filter((n) => S.chime(sEnd, nFloor, n) - chime0[n - 1] > 0);
  for (const h of history) {
    ctx.note(`${tag}: reassigned to car ${h.to} at +${fmt(h.t, 2)} s (PLC) after the unload; car ${N} then at floor ${h.floor}, ${h.state}, v ${fmt(h.v, 2)} m/s, a ${fmt(h.acc, 2)} m/s²`);
  }
  ctx.check(`${tag}: call served`, r.timedOut ? 'timeout' : `by car ${servedBy.join(', ') || '?'}`, `car ${c.expectChange ? c.candidate : N}`, !r.timedOut && servedBy.length === 1 && servedBy[0] === (c.expectChange ? c.candidate : N));
  ctx.check(`${tag}: nAssignmentChanges`, `+${dChanges}`, c.expectChange ? '+1' : '+0', dChanges === (c.expectChange ? 1 : 0));
  ctx.check(`${tag}: observed reassignments`, history.length ? history.map((h) => `→ car ${h.to} at +${fmt(h.t, 2)} s`).join(', ') : 'none',
    c.expectChange ? `→ car ${c.candidate} within ${fmt(2 * S.secs(P.tDispatchInterval), 1)} s` : 'none',
    c.expectChange ? history.length === 1 && history[0].to === c.candidate && history[0].t <= 2 * S.secs(P.tDispatchInterval) + 0.05 : history.length === 0);
  if (c.expectChange && history.length === 1) {
    const h = history[0];
    const decelerating = Math.sign(h.acc) !== 0 && Math.sign(h.acc) !== Math.sign(h.v) && Math.abs(h.v) > 1e-6;
    ctx.check(`${tag}: car ${N} not decelerating at the change`, decelerating ? 'decelerating' : `v ${fmt(h.v, 2)}, a ${fmt(h.acc, 2)}`, 'not decelerating', !decelerating);
  }
  const sI = await S.requireIdle(plc, null, S.tripTimeout(15));
  const c1 = car(sI, N);
  ctx.note(`${tag}: car ${N} ends at floor ${c1.nFloor}, doors ${S.doorName(c1.eDoorState)}`);
}

module.exports = {
  id: 'DSP-4',
  title: 'Reassignment hysteresis',
  async run(ctx) {
    const { plc } = ctx;
    try {
      await S.prepare(plc);
      for (const c of CASES) await runCase(ctx, c);
    } finally {
      await S.cleanup(ctx);
    }
  },
};
