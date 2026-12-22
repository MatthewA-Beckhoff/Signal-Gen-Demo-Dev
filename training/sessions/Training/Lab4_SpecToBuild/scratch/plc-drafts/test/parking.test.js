// Offline check of FB_ZonedSpreadParking (M_ParkingFloors, M_Targets, M_NextPermutation): faithful port with 1-based
// arrays and integer division, compared with a brute-force optimum. Run: node parking.test.js
'use strict';

const LOBBY_FLOOR = 1, NO_FLOOR = 0, MIN_FLOORS = 2, MAX_FLOORS = 64;
const idiv = (a, b) => Math.trunc(a / b); // ST INT division

// ---- port of M_IsUsed ----
function isUsed(N, nFloor, aFloor) {
  let used = false;
  for (let i = 1; i <= N; i++) if (aFloor[i] === nFloor) used = true;
  return used;
}

// ---- port of M_ParkingFloors ----
function parkingFloors(N, nFloors, nPenthouse, aFloor) {
  if (nFloors < MIN_FLOORS || nFloors > MAX_FLOORS) return false;
  aFloor[1] = LOBBY_FLOOR;
  const nZones = N - 1;
  const nRest = nFloors - LOBBY_FLOOR;
  for (let k = 1; k <= nZones; k++) aFloor[k + 1] = LOBBY_FLOOR + 1 + idiv((2 * k - 1) * nRest, 2 * nZones);
  if (nPenthouse >= LOBBY_FLOOR && nPenthouse <= nFloors) {
    for (let i = 1; i <= N; i++) {
      if (aFloor[i] === nPenthouse) {
        let bFound = false, nTry = 0;
        for (let nDist = 1; nDist <= nFloors; nDist++) {
          if (!bFound) {
            nTry = nPenthouse - nDist;
            if (nTry >= LOBBY_FLOOR && !isUsed(N, nTry, aFloor)) {
              bFound = true;
            } else {
              nTry = nPenthouse + nDist;
              bFound = nTry <= nFloors && !isUsed(N, nTry, aFloor);
            }
          }
        }
        if (!bFound) nTry = nPenthouse > LOBBY_FLOOR ? nPenthouse - 1 : nPenthouse + 1;
        aFloor[i] = nTry;
      }
    }
  }
  return true;
}

// ---- port of M_NextPermutation ----
function nextPermutation(nCount, aPerm) {
  let i = nCount - 1, bFound = false;
  while (i >= 1 && !bFound) {
    if (aPerm[i] < aPerm[i + 1]) bFound = true; else i--;
  }
  if (!bFound) return false;
  let j = nCount;
  while (aPerm[j] <= aPerm[i]) j--;
  [aPerm[i], aPerm[j]] = [aPerm[j], aPerm[i]];
  i++; j = nCount;
  while (i < j) { [aPerm[i], aPerm[j]] = [aPerm[j], aPerm[i]]; i++; j--; }
  return true;
}

// ---- port of M_Targets ----  (arrays are 1-based: index 0 unused)
let permCount = 0;
function targets(N, nFloors, nPenthouse, aCarFloor, aCandidate, aTarget) {
  const z = () => new Array(N + 1).fill(0);
  const aPark = z(), aSlotUsed = new Array(N + 1).fill(false), aCar = z(), aSlot = z(), aPerm = z();
  let aBest = z(), nCars = 0, nSlots = 0, nCost, nBestCost = 0, bHaveBest = false;
  for (let i = 1; i <= N; i++) aTarget[i] = NO_FLOOR;
  if (!parkingFloors(N, nFloors, nPenthouse, aPark)) return false;
  for (let i = 1; i <= N; i++) {
    if (aCandidate[i]) {
      let bFound = false;
      for (let j = 1; j <= N; j++) {
        if (!bFound && !aSlotUsed[j] && aPark[j] === aCarFloor[i]) { aSlotUsed[j] = true; aTarget[i] = aPark[j]; bFound = true; }
      }
      if (!bFound) { nCars++; aCar[nCars] = i; }
    }
  }
  for (let j = 1; j <= N; j++) if (!aSlotUsed[j]) { nSlots++; aSlot[nSlots] = j; aPerm[nSlots] = nSlots; }
  if (nCars > 0) {
    let bMore = true;
    while (bMore) {
      permCount++;
      nCost = 0;
      for (let k = 1; k <= nCars; k++) nCost += Math.abs(aCarFloor[aCar[k]] - aPark[aSlot[aPerm[k]]]);
      if (!bHaveBest || nCost < nBestCost) { nBestCost = nCost; aBest = aPerm.slice(); bHaveBest = true; }
      bMore = nextPermutation(nSlots, aPerm);
    }
    for (let k = 1; k <= nCars; k++) aTarget[aCar[k]] = aPark[aSlot[aBest[k]]];
  }
  return true;
}

// ---- brute force: minimum total travel over every injective map candidates -> parking slots ----
function bruteMin(N, park, carFloor, cand) {
  const cars = [];
  for (let i = 1; i <= N; i++) if (cand[i]) cars.push(i);
  let best = Infinity;
  const used = new Array(N + 1).fill(false);
  (function rec(k, cost) {
    if (cost >= best) return;
    if (k === cars.length) { best = cost; return; }
    for (let j = 1; j <= N; j++) if (!used[j]) {
      used[j] = true; rec(k + 1, cost + Math.abs(carFloor[cars[k]] - park[j])); used[j] = false;
    }
  })(0, 0);
  return best;
}

// ---- deterministic RNG ----
let seed = 12345;
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x80000000; };
const rint = (lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1));

let failures = 0;
const rows = [];
function check(name, measured, expected, pass) {
  rows.push({ check: name, measured: String(measured), expected: String(expected), result: pass ? 'PASS' : 'FAIL' });
  if (!pass) failures++;
}

// 1. Expected parking floors (NUM_CARS = 4)
const cases = [
  { nFloors: 10, ph: 10, exp: [1, 3, 6, 9] },
  { nFloors: 15, ph: 10, exp: [1, 4, 9, 13] },
  { nFloors: 3, ph: 10, exp: [1, 2, 3, 3] },   // PH 10 > nFloors: disabled
  { nFloors: 2, ph: 10, exp: [1, 2, 2, 2] },
  { nFloors: 64, ph: 10, exp: [1, 12, 33, 54] },
  { nFloors: 10, ph: 0, exp: [1, 3, 6, 9] },
  { nFloors: 15, ph: 0, exp: [1, 4, 9, 13] },
  { nFloors: 10, ph: 9, exp: [1, 3, 6, 8] },   // PH hits a slot: moves below
  { nFloors: 15, ph: 4, exp: [1, 3, 9, 13] },
  { nFloors: 15, ph: 13, exp: [1, 4, 9, 12] },
  { nFloors: 3, ph: 3, exp: [1, 2, 2, 2] },    // too few floors: share the nearest non-PH floor
  { nFloors: 3, ph: 2, exp: [1, 1, 3, 3] },
  { nFloors: 2, ph: 2, exp: [1, 1, 1, 1] },
  { nFloors: 4, ph: 3, exp: [1, 2, 2, 4] },
];
for (const c of cases) {
  const a = new Array(5).fill(0);
  parkingFloors(4, c.nFloors, c.ph, a);
  const got = a.slice(1);
  check(`parking floors nFloors=${c.nFloors} PH=${c.ph}`, got.join(','), c.exp.join(','), got.join(',') === c.exp.join(','));
}

// 2. Properties of the parking floors for NUM_CARS 1..6, all nFloors 2..64, PH 0..nFloors+1
for (let N = 1; N <= 6; N++) {
  let bad = 0, nCases = 0, firstBad = '';
  for (let nFloors = MIN_FLOORS; nFloors <= MAX_FLOORS; nFloors++) {
    for (let ph = 0; ph <= nFloors + 1; ph++) {
      nCases++;
      const a = new Array(N + 1).fill(0);
      parkingFloors(N, nFloors, ph, a);
      const f = a.slice(1);
      const phActive = ph >= 1 && ph <= nFloors;
      const inRange = f.every(x => x >= 1 && x <= nFloors);
      const noPH = !phActive || f.every(x => x !== ph);
      const lobby = (phActive && ph === 1) || f[0] === 1;
      const avail = nFloors - (phActive ? 1 : 0);
      const distinct = new Set(f).size === Math.min(N, avail);
      if (!(inRange && noPH && lobby && distinct)) { bad++; if (!firstBad) firstBad = `N=${N} nFloors=${nFloors} PH=${ph} -> ${f}`; }
    }
  }
  check(`floors in range, never PH, lobby kept, distinct when possible (NUM_CARS=${N})`, `${bad} bad of ${nCases} ${firstBad}`, '0 bad', bad === 0);
}

// 3. Matching vs brute force: random cases, NUM_CARS 1..6
for (let N = 1; N <= 6; N++) {
  let bad = 0, keepBad = 0, phBad = 0, nCases = 0, maxPerm = 0, firstBad = '';
  for (let t = 0; t < 20000; t++) {
    const nFloors = rint(MIN_FLOORS, MAX_FLOORS);
    const r = rnd();
    const ph = r < 0.3 ? 0 : r < 0.4 ? nFloors + rint(1, 5) : rint(1, nFloors);
    const carFloor = [0], cand = [false];
    for (let i = 1; i <= N; i++) { carFloor.push(rint(1, nFloors)); cand.push(rnd() < 0.7); }
    // sometimes put cars on parking floors to exercise PARK-3
    const park = new Array(N + 1).fill(0);
    parkingFloors(N, nFloors, ph, park);
    for (let i = 1; i <= N; i++) if (rnd() < 0.3) carFloor[i] = park[rint(1, N)];
    const tgt = new Array(N + 1).fill(-1);
    permCount = 0;
    targets(N, nFloors, ph, carFloor, cand, tgt);
    maxPerm = Math.max(maxPerm, permCount);
    nCases++;
    let cost = 0;
    const slotCount = {}, useCount = {};
    for (let j = 1; j <= N; j++) slotCount[park[j]] = (slotCount[park[j]] || 0) + 1;
    let valid = true;
    for (let i = 1; i <= N; i++) {
      if (!cand[i]) { if (tgt[i] !== 0) valid = false; continue; }
      cost += Math.abs(carFloor[i] - tgt[i]);
      useCount[tgt[i]] = (useCount[tgt[i]] || 0) + 1;
      if (ph >= 1 && ph <= nFloors && tgt[i] === ph) phBad++;
    }
    for (const f in useCount) if (useCount[f] > (slotCount[f] || 0)) valid = false;
    const best = bruteMin(N, park, carFloor, cand);
    if (!valid || cost !== best) { bad++; if (!firstBad) firstBad = `nF=${nFloors} PH=${ph} cars=${carFloor.slice(1)} cand=${cand.slice(1).map(Number)} tgt=${tgt.slice(1)} cost=${cost} best=${best}`; }
    // PARK-3: a candidate on a parking floor that has spare capacity stays put
    const onSlot = {};
    for (let i = 1; i <= N; i++) if (cand[i] && slotCount[carFloor[i]]) onSlot[carFloor[i]] = (onSlot[carFloor[i]] || 0) + 1;
    for (let i = 1; i <= N; i++) if (cand[i] && slotCount[carFloor[i]] && onSlot[carFloor[i]] <= slotCount[carFloor[i]] && tgt[i] !== carFloor[i]) keepBad++;
  }
  check(`total travel = brute-force optimum, slots respected (NUM_CARS=${N}, ${nCases} random cases)`, `${bad} mismatches ${firstBad}`, '0', bad === 0);
  check(`PARK-3 car on a free parking floor keeps it (NUM_CARS=${N})`, `${keepBad} violations`, '0', keepBad === 0);
  check(`never parks at PH (NUM_CARS=${N})`, `${phBad} violations`, '0', phBad === 0);
  check(`permutations evaluated per call (NUM_CARS=${N})`, `max ${maxPerm}`, `<= ${[1, 1, 2, 6, 24, 120, 720][N]}`, maxPerm <= [1, 1, 2, 6, 24, 120, 720][N]);
}

// 4. Worked examples (NUM_CARS = 4)
const examples = [
  { name: 'T-11 like: nFloors=10 PH=10, all cars at 5, all candidates', nF: 10, ph: 10, cars: [5, 5, 5, 5], cand: [1, 1, 1, 1] },
  { name: 'nFloors=10 PH=10, cars 1,1,1,1', nF: 10, ph: 10, cars: [1, 1, 1, 1], cand: [1, 1, 1, 1] },
  { name: 'nFloors=15 PH=10, cars 10,2,14,7', nF: 15, ph: 10, cars: [10, 2, 14, 7], cand: [1, 1, 1, 1] },
  { name: 'nFloors=15 PH=10, car 2 busy', nF: 15, ph: 10, cars: [10, 2, 14, 7], cand: [1, 0, 1, 1] },
  { name: 'nFloors=10, car on parking floor 6 keeps it', nF: 10, ph: 10, cars: [6, 10, 10, 2], cand: [1, 1, 1, 1] },
];
const exRows = [];
for (const e of examples) {
  const tgt = new Array(5).fill(0);
  targets(4, e.nF, e.ph, [0, ...e.cars], [false, ...e.cand.map(Boolean)], tgt);
  exRows.push({ case: e.name, 'car floors': e.cars.join(','), targets: tgt.slice(1).join(',') });
}

console.table(rows);
console.table(exRows);
console.log(failures === 0 ? 'ALL PASS' : `${failures} FAIL`);
process.exit(failures === 0 ? 0 : 1);
