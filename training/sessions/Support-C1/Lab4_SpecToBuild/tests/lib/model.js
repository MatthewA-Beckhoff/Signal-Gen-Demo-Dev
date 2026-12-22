// Independent model of SPEC 5: estimated arrival of a car and best parking floors. Written from the spec, not from the PLC code.
import { travelTime, H, FLOORS, Dir } from './plc.js';

const OPEN = 2.5, CLOSE = 3, WAIT_CAR = 5, WAIT_HALL = 9, MIN_CAR = 3;

/**
 * Seconds until the car arrives for a hall call.
 * car: { pos (m), vel (m/s), dir, doorsLeft (s until the doors are closed, 0 = closed), car: [floors], up: [floors], down: [floors] }
 */
export function eta(car, goal, goalDir) {
  const set = { car: new Set(car.car), up: new Set(car.up), down: new Set(car.down) };
  set[goalDir === Dir.Up ? 'up' : 'down'].add(goal);
  let dir = car.dir; let t = car.doorsLeft ?? 0; let pos = car.pos; let v = Math.abs(car.vel ?? 0);

  // Stops in serving order: with the direction first, then the farthest one against it, then the rest of the way back.
  const ahead = (d, from, inclusive) => {
    const on = (f) => (d === Dir.Up ? (inclusive ? f >= from : f > from) : (inclusive ? f <= from : f < from));
    const along = [...set.car, ...set[d === Dir.Up ? 'up' : 'down']].filter(on);
    if (along.length) return d === Dir.Up ? Math.min(...along) : Math.max(...along);
    const against = [...set[d === Dir.Up ? 'down' : 'up']].filter(on);
    if (against.length) return d === Dir.Up ? Math.max(...against) : Math.min(...against);
    return null;
  };

  let floor = Math.round(pos / H) + 1;
  if (v > 0) {
    const stop = (v * v) / 2;
    const first = dir === Dir.Up ? Math.ceil((pos + stop) / H - 1e-6) + 1 : Math.floor((pos - stop) / H + 1e-6) + 1;
    const next = ahead(dir, first, true) ?? first;
    t += travelTime(Math.abs((next - 1) * H - pos), v);
    floor = next;
  }
  for (let n = 0; n < 60; n++) {
    if (dir === Dir.None) {
      if (set.up.has(floor)) dir = Dir.Up;
      else if (set.down.has(floor)) dir = Dir.Down;
      else {
        const all = [...set.car, ...set.up, ...set.down].filter((f) => f !== floor);
        if (all.length) {
          const near = all.sort((a, b) => Math.abs(a - floor) - Math.abs(b - floor) || b - a)[0];
          dir = near > floor ? Dir.Up : Dir.Down;
        }
      }
    }
    const own = dir === Dir.Up ? 'up' : 'down'; const other = dir === Dir.Up ? 'down' : 'up';
    if (!set[own].has(floor) && ahead(dir, floor, false) === null && (set[other].has(floor) || ahead(-dir, floor, false) !== null)) { dir = -dir; continue; }
    const hall = set[own].has(floor); const carCall = set.car.has(floor);
    if (hall || carCall) {
      if (floor === goal && dir === goalDir && hall) return t;
      t += Math.max(OPEN + (carCall ? WAIT_CAR : MIN_CAR), hall ? WAIT_HALL : 0);
      set.car.delete(floor); set[own].delete(floor);
      if (set[other].has(floor) && ahead(dir, floor, false) === null) {
        dir = -dir; // second arrival signal with open doors
        if (floor === goal && dir === goalDir) return t;
        set[other].delete(floor);
        t += WAIT_HALL;
      }
      t += CLOSE;
    } else {
      const next = ahead(dir, floor, false);
      if (next === null) throw new Error('model: goal not reached');
      t += travelTime(Math.abs(next - floor) * H);
      floor = next;
    }
  }
  throw new Error('model: too many stops');
}

/** Best parking floors for n idle cars: full search, ties to the lowest floors. */
export function parking(n, poolOpen = true) {
  const weight = (f) => (f === 1 ? 5 : f === 2 && poolOpen ? 3 : 1);
  let best = { cost: Infinity, floors: [] };
  const search = (chosen, from) => {
    if (chosen.length === n) {
      let cost = 0;
      for (let f = 1; f <= FLOORS; f++) cost += weight(f) * Math.min(...chosen.map((c) => travelTime(Math.abs(c - f) * H)));
      if (cost < best.cost - 1e-9) best = { cost, floors: chosen };
      return;
    }
    for (let f = from; f <= FLOORS - 1; f++) search([...chosen, f], f + 1);
  };
  search([], 1);
  return best;
}
