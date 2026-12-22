'use strict';
// T-11 (PARK-1…4, PH-6, DOOR-6): nFloors = 10, all cars idle for tParkDelay (5 s for the test). Cars park at the
// lobby and spread floors, never at PH, without opening doors (no stop, no evil event); minimal total travel; cars
// on a parking floor stay. PARK-4: a hall call during a park move cancels it and the car serves the call.
const { DIR, DOOR, CAR } = require('../../lib/plc');
const { car, fmt, DEFAULT_PARAMS: P } = require('../helpers');
const S = require('../lib/scenario');

const FLOORS = 10;
const PARK_DELAY_MS = 5000;
const START = { 1: 2, 2: 3, 3: 4, 4: 5 };
const FULL_KG = 850;

/** Minimal total travel to assign the cars in `from` (floors) to the floors in `to` (same length). */
function minimalTravel(from, to) {
  let best = Infinity;
  const permute = (rest, i, sum) => {
    if (i === from.length) { best = Math.min(best, sum); return; }
    for (let k = 0; k < rest.length; k++) {
      permute([...rest.slice(0, k), ...rest.slice(k + 1)], i + 1, sum + Math.abs(from[i] - rest[k]));
    }
  };
  permute(to, 0, 0);
  return best;
}

module.exports = {
  id: 'T-11',
  title: 'Idle parking with nFloors = 10',
  async run(ctx) {
    const { plc } = ctx;
    try {
      await S.prepare(plc);
      await plc.setParams({ nFloors: FLOORS });
      await S.requireIdle(plc);
      const ap = await S.applyConfig(plc);
      const sCfg = await plc.state();
      ctx.check(`ApplyConfig nFloors ${FLOORS}`, `${ap.accepted ? 'Accepted' : `Rejected '${ap.reason}'`}, nFloorsActive ${sCfg.nFloorsActive}`, `Accepted, ${FLOORS}`, ap.accepted && sCfg.nFloorsActive === FLOORS);
      if (!ap.accepted) return;
      const PH = sCfg.nPenthouseActive;
      ctx.check('penthouse active', PH, P.nPenthouseFloor, PH === P.nPenthouseFloor);

      const s0 = await S.placeCars(plc, START);
      const cars = S.carNumbers(s0);
      const base = Object.fromEntries(cars.map((n) => {
        const c = car(s0, n);
        return [n, { stops: c.nStopCount, opens: c.stLastTrip.nDoorOpenCount, evil: c.nEvilArrivalCount, trips: c.stLastTrip.nTripCount }];
      }));

      // PARK-1: idle cars become candidates after tParkDelay.
      await plc.setParams({ tParkDelay: PARK_DELAY_MS });
      const sDelay = await plc.state();
      const parkSeen = new Set();
      const targets = {};
      let firstPark = null;
      let doorViolations = 0;
      const r = await S.watch(plc, {
        timeoutMs: S.wallTimeout(S.secs(PARK_DELAY_MS) + 20),
        pollMs: 100,
        onState: (s) => {
          for (const n of cars) {
            const c = car(s, n);
            if (c.eCarState === CAR.Parking) {
              parkSeen.add(n);
              if (c.nParkTarget) targets[n] = c.nParkTarget;
              if (!firstPark) firstPark = s;
            }
            if (c.eDoorState !== DOOR.Closed) doorViolations++;
          }
        },
        until: (s) => parkSeen.size > 0 && cars.every((n) => S.isIdle(car(s, n))),
      });
      if (!ctx.check('parking moves finished', r.timedOut ? `timeout (${S.describeCars(r.state)})` : `cars ${[...parkSeen].join(', ')} parked`, 'some cars park, then all idle', !r.timedOut)) return;
      if (firstPark) ctx.note(`first Parking state ${fmt(S.plcSecs(sDelay, firstPark), 2)} s (PLC) after tParkDelay := ${PARK_DELAY_MS / 1000} s (cars were idle before)`);
      const sP = r.state;
      const final = Object.fromEntries(cars.map((n) => [n, car(sP, n).nFloor]));
      const floors = cars.map((n) => final[n]);
      ctx.check('parked floors (cars 1…4)', floors.join(', '), 'lobby included', floors.includes(1));
      ctx.check('penthouse never a parking floor', floors.includes(PH) ? `car at ${PH}` : 'none at PH', 'none at PH', !floors.includes(PH));
      ctx.check('one parking floor per car', new Set(floors).size, cars.length, new Set(floors).size === cars.length);
      ctx.check('all floors in range', floors.every((f) => f >= 1 && f <= FLOORS) ? 'yes' : 'no', `1…${FLOORS}`, floors.every((f) => f >= 1 && f <= FLOORS));
      ctx.check('doors closed during parking (samples not closed)', doorViolations, 0, doorViolations === 0);
      const wrongTarget = Object.entries(targets).filter(([n, t]) => final[n] !== t);
      ctx.check('cars stop at their nParkTarget', wrongTarget.length === 0 ? Object.entries(targets).map(([n, t]) => `car ${n}→${t}`).join(', ') : wrongTarget.map(([n, t]) => `car ${n}: target ${t}, at ${final[n]}`).join('; '), 'all', wrongTarget.length === 0);
      const extraStops = cars.filter((n) => car(sP, n).nStopCount !== base[n].stops || car(sP, n).stLastTrip.nDoorOpenCount !== base[n].opens);
      ctx.check('door openings during parking', extraStops.length === 0 ? 'none' : `cars ${extraStops.join(', ')}`, 'none', extraStops.length === 0);
      const evil = cars.filter((n) => car(sP, n).nEvilArrivalCount !== base[n].evil);
      ctx.check('evil-arrival events during parking', evil.length === 0 ? 'none' : `cars ${evil.join(', ')}`, 'none', evil.length === 0);
      const states = cars.map((n) => car(sP, n).nParkTarget);
      ctx.check('nParkTarget after parking', states.join(', '), '0 (none)', states.every((t) => t === 0));

      // PARK-3: cars on a parking floor stay; the others take the free floors with minimal total travel.
      const stayed = cars.filter((n) => floors.includes(START[n]));
      const wrongStay = stayed.filter((n) => final[n] !== START[n]);
      ctx.check('cars already on a parking floor stay', wrongStay.length === 0 ? (stayed.length ? `cars ${stayed.join(', ')}` : 'n/a') : `moved: ${wrongStay.join(', ')}`, 'stay', wrongStay.length === 0);
      const movers = cars.filter((n) => !stayed.includes(n));
      const freeFloors = floors.filter((f) => !stayed.some((n) => START[n] === f));
      const actual = movers.reduce((sum, n) => sum + Math.abs(final[n] - START[n]), 0);
      const optimum = movers.length === freeFloors.length ? minimalTravel(movers.map((n) => START[n]), freeFloors) : NaN;
      ctx.check('total parking travel (floors)', actual, `${optimum} (minimum)`, actual === optimum);

      // Parked cars stay parked.
      let moves = 0;
      await S.holdPlc(plc, S.secs(PARK_DELAY_MS) + 2, (s) => { moves += cars.filter((n) => !S.isIdle(car(s, n))).length; }, 200);
      ctx.check(`no further moves for ${PARK_DELAY_MS / 1000 + 2} s`, moves === 0 ? 'none' : `${moves} busy samples`, 'none', moves === 0);

      // PARK-4: the car on the highest parking floor is placed away and parks again; a hall call during that move
      // (other cars full-load, so this car is the only eligible one) cancels it and the car serves the call.
      const X = cars.reduce((a, b) => (final[b] > final[a] ? b : a), cars[0]);
      const others = cars.filter((n) => n !== X);
      await S.setLoads(plc, Object.fromEntries(others.map((n) => [n, FULL_KG])));
      const away = [...Array(FLOORS).keys()].map((i) => i + 1).find((f) => !floors.includes(f) && f !== PH);
      await S.placeCars(plc, { [X]: away });
      const mv = await S.watch(plc, {
        until: (s) => car(s, X).eCarState === CAR.Parking && car(s, X).nParkTarget !== 0 && Math.abs(car(s, X).fVelocity) > 0.05,
        timeoutMs: S.wallTimeout(S.secs(PARK_DELAY_MS) + 5),
        pollMs: 50,
      });
      if (!ctx.check(`car ${X} park move from ${away}`, mv.timedOut ? `not seen (${S.describeCar(mv.state, X)})` : `target ${car(mv.state, X).nParkTarget}`, 'Parking', !mv.timedOut)) return;
      const target = car(mv.state, X).nParkTarget;
      const up = target > away;
      // Hall call between the car and its target, in its direction; otherwise behind it.
      const ahead = up ? target - 1 : target + 1;
      const pos = car(mv.state, X).nFloor;
      const hallFloor = (up ? ahead >= pos + 2 : ahead <= pos - 2) ? ahead : away;
      const hallDir = hallFloor === away ? (up ? DIR.Down : DIR.Up) : (up ? DIR.Up : DIR.Down);
      const dirOk = !(hallFloor === FLOORS && hallDir === DIR.Up) && !(hallFloor === 1 && hallDir === DIR.Down);
      const eDir = dirOk ? hallDir : (hallDir === DIR.Up ? DIR.Down : DIR.Up);
      const chime0 = S.chime(mv.state, hallFloor, X);
      const hc = await S.hallCallCmd(plc, hallFloor, eDir);
      const sH = await plc.state();
      ctx.check(`hall call ${hallFloor} ${S.dirName(eDir)} during park move`, hc.accepted ? 'Accepted' : `Rejected '${hc.reason}'`, 'Accepted', hc.accepted);
      if (!hc.accepted) return;
      const cancel = await S.watch(plc, {
        until: (s) => car(s, X).nParkTarget === 0 && car(s, X).eCarState !== CAR.Parking,
        timeoutMs: S.wallTimeout(2 * S.secs(P.tDispatchInterval) + 1),
        pollMs: 20,
      });
      ctx.check('park move cancelled', cancel.timedOut ? 'no' : `after ${fmt(S.plcSecs(sH, cancel.state), 2)} s`, `≤ ${fmt(2 * S.secs(P.tDispatchInterval), 1)} s`, !cancel.timedOut && S.plcSecs(sH, cancel.state) <= 2 * S.secs(P.tDispatchInterval));
      const assigned = S.hallCall(cancel.state, hallFloor, eDir).nAssignedCar;
      ctx.check('hall call assigned to', assigned ? `car ${assigned}` : 'none', `car ${X}`, assigned === X);
      const served = await S.watch(plc, {
        until: (s) => !S.hallCall(s, hallFloor, eDir).bLamp && car(s, X).eDoorState === DOOR.Open,
        timeoutMs: S.tripTimeout(FLOORS),
        pollMs: 100,
      });
      ctx.check(`car ${X} serves the call`, served.timedOut ? `timeout (${S.describeCar(served.state, X)})` : `floor ${car(served.state, X).nFloor}, chime +${S.chime(served.state, hallFloor, X) - chime0}`, `floor ${hallFloor}, chime +1`,
        !served.timedOut && car(served.state, X).nFloor === hallFloor && S.chime(served.state, hallFloor, X) - chime0 === 1);
    } finally {
      await S.cleanup(ctx);
    }
  },
};
