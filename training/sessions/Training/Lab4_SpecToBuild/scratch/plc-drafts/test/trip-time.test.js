// Offline check of FB_EtaDispatch.M_TripTime against a JS port of FB_MotionProfile (ElevatorPlc/Car).
// Run: node trip-time.test.js
'use strict';

const G_STANDARD = 9.80665;
const ACCEL_EPSILON = 1e-6;
const POSITION_EPSILON = 1e-6;
const PROFILE_SOLVER_ITERATIONS = 60;
const DT = 0.01; // PlcTask 10 ms

// ---- port of FB_EtaDispatch.M_TripTime ----
function tripTime(distance, p) {
  const d = Math.abs(distance);
  const V = p.fRatedSpeed, J = p.fJerk;
  if (d <= POSITION_EPSILON || V <= 0 || J <= 0) return 0;
  const A = Math.min(Math.min(p.fAccel, p.fGLimit * G_STANDARD), Math.sqrt(V * J));
  if (A <= ACCEL_EPSILON) return 0;
  const accelTime = V / A + A / J;
  const dFull = V * accelTime;
  const dJerkOnly = 2 * A * A * A / (J * J);
  if (d >= dFull) return d / V + accelTime;
  if (d >= dJerkOnly) {
    const vp = (Math.sqrt(A * A * A * A / (J * J) + 4 * A * d) - A * A / J) / 2;
    return d / vp + vp / A + A / J;
  }
  const tj = Math.pow(d / (2 * J), 1 / 3);
  return 4 * tj;
}
function boundaries(p) {
  const V = p.fRatedSpeed, J = p.fJerk;
  const A = Math.min(Math.min(p.fAccel, p.fGLimit * G_STANDARD), Math.sqrt(V * J));
  return { dFull: V * (V / A + A / J), dJerkOnly: 2 * A * A * A / (J * J), A };
}

// ---- port of FB_MotionProfile (Accelerate / Brake phases, analytic states) ----
class MotionProfile {
  constructor() { this.phase = 'Idle'; this.fPos = 0; this.fS = 0; this.fV = 0; this.fA = 0; this.fT = 0; this.bDone = false; }
  start(target, speed, accel, jerk) {
    if (this.phase !== 'Idle') return false;
    this.fDir = target > this.fPos ? 1 : -1;
    this.fStart = this.fPos; this.fTarget = target; this.fDist = Math.abs(target - this.fPos);
    this.fVmax = speed; this.fAccelLimit = accel; this.fJerk = jerk;
    if (this.fVmax * this.fJerk >= this.fAccelLimit ** 2) {
      this.fApeak = this.fAccelLimit; this.fTj = this.fApeak / this.fJerk; this.fTa = this.fVmax / this.fApeak - this.fTj;
    } else {
      this.fApeak = Math.sqrt(this.fVmax * this.fJerk); this.fTj = this.fApeak / this.fJerk; this.fTa = 0;
    }
    this.fS = 0; this.fV = 0; this.fA = 0; this.fT = 0; this.phase = 'Accelerate';
    return true;
  }
  accelState(t) {
    const J = this.fJerk, Tj = this.fTj, Ta = this.fTa, Ap = this.fApeak;
    const v1 = J * Tj * Tj / 2, s1 = J * Tj ** 3 / 6;
    const v2 = v1 + Ap * Ta, s2 = s1 + v1 * Ta + Ap * Ta * Ta / 2;
    const v3 = v2 + Ap * Tj - J * Tj * Tj / 2, s3 = s2 + v2 * Tj + Ap * Tj * Tj / 2 - J * Tj ** 3 / 6;
    let u;
    if (t <= Tj) return { s: J * t ** 3 / 6, v: J * t * t / 2, a: J * t };
    if (t <= Tj + Ta) { u = t - Tj; return { s: s1 + v1 * u + Ap * u * u / 2, v: v1 + Ap * u, a: Ap }; }
    if (t <= 2 * Tj + Ta) { u = t - Tj - Ta; return { s: s2 + v2 * u + Ap * u * u / 2 - J * u ** 3 / 6, v: v2 + Ap * u - J * u * u / 2, a: Ap - J * u }; }
    u = t - 2 * Tj - Ta; return { s: s3 + v3 * u, v: v3, a: 0 };
  }
  brakeDistance(vb, ab, ad) {
    const J = this.fJerk;
    if (ad <= ACCEL_EPSILON || J <= 0) return { d: 0, t1: 0, t2: 0, t3: 0 };
    const t1 = (ab + ad) / J;
    const s1 = vb * t1 + ab * t1 * t1 / 2 - J * t1 ** 3 / 6;
    const v1 = vb + ab * t1 - J * t1 * t1 / 2;
    const t2 = Math.max(0, (v1 - ad * ad / (2 * J)) / ad);
    const s2 = v1 * t2 - ad * t2 * t2 / 2;
    const v2 = v1 - ad * t2;
    const t3 = ad / J;
    const s3 = v2 * t3 - ad * t3 * t3 / 2 + J * t3 ** 3 / 6;
    return { d: s1 + s2 + s3, t1, t2, t3 };
  }
  maxDecel(vb, ab) { return Math.min(this.fAccelLimit, Math.sqrt(Math.max(0, this.fJerk * vb + ab * ab / 2))); }
  minBrakeDistance(vb, ab) { return this.brakeDistance(vb, ab, this.maxDecel(vb, ab)).d; }
  startBraking() {
    const remaining = this.fDist - this.fS;
    let hi = this.maxDecel(this.fV, this.fA), lo, mid;
    if (hi <= ACCEL_EPSILON || this.brakeDistance(this.fV, this.fA, hi).d >= remaining) {
      this.fDecel = hi;
    } else {
      lo = hi;
      for (let i = 1; i <= PROFILE_SOLVER_ITERATIONS; i++) { lo /= 2; if (this.brakeDistance(this.fV, this.fA, lo).d >= remaining) break; }
      for (let i = 1; i <= PROFILE_SOLVER_ITERATIONS; i++) {
        mid = (lo + hi) / 2;
        if (this.brakeDistance(this.fV, this.fA, mid).d > remaining) lo = mid; else hi = mid;
      }
      this.fDecel = hi;
    }
    const b = this.brakeDistance(this.fV, this.fA, this.fDecel);
    this.fTb1 = b.t1; this.fTb2 = b.t2; this.fTb3 = b.t3;
    this.fS0 = this.fS; this.fV0 = this.fV; this.fA0 = this.fA;
    this.phase = 'Brake';
  }
  brakeState(t) {
    const J = this.fJerk, D = this.fDecel, Tb1 = this.fTb1, Tb2 = this.fTb2, Tb3 = this.fTb3;
    if (t >= Tb1 + Tb2 + Tb3) { this.fS = this.fDist; this.fV = 0; this.fA = 0; this.phase = 'Idle'; this.bDone = true; return; }
    const v1 = this.fV0 + this.fA0 * Tb1 - J * Tb1 * Tb1 / 2;
    const s1 = this.fS0 + this.fV0 * Tb1 + this.fA0 * Tb1 * Tb1 / 2 - J * Tb1 ** 3 / 6;
    const v2 = v1 - D * Tb2, s2 = s1 + v1 * Tb2 - D * Tb2 * Tb2 / 2;
    let u;
    if (t <= Tb1) {
      this.fA = this.fA0 - J * t; this.fV = this.fV0 + this.fA0 * t - J * t * t / 2;
      this.fS = this.fS0 + this.fV0 * t + this.fA0 * t * t / 2 - J * t ** 3 / 6;
    } else if (t <= Tb1 + Tb2) {
      u = t - Tb1; this.fA = -D; this.fV = v1 - D * u; this.fS = s1 + v1 * u - D * u * u / 2;
    } else {
      u = t - Tb1 - Tb2; this.fA = -D + J * u; this.fV = v2 - D * u + J * u * u / 2;
      this.fS = s2 + v2 * u - D * u * u / 2 + J * u ** 3 / 6;
    }
    this.fV = Math.max(0, this.fV);
  }
  cycle(dt) {
    this.bDone = false;
    if (this.phase === 'Accelerate') {
      const n = this.accelState(this.fT + dt);
      if (n.s + this.minBrakeDistance(n.v, n.a) > this.fDist) {
        this.startBraking(); this.fT = dt; this.brakeState(this.fT);
      } else { this.fT += dt; this.fS = n.s; this.fV = n.v; this.fA = n.a; }
    } else if (this.phase === 'Brake') {
      this.fT += dt; this.brakeState(this.fT);
    }
    this.fPos = this.fStart + this.fDir * this.fS;
  }
}

// Simulated trip time: cycles from the first profile cycle to bDone, times DT.
function simTripTime(distance, p) {
  const mp = new MotionProfile();
  const A = Math.min(p.fAccel, p.fGLimit * G_STANDARD);
  mp.start(distance, p.fRatedSpeed, A, p.fJerk);
  let n = 0;
  while (true) { mp.cycle(DT); n++; if (mp.bDone || n > 1e6) break; }
  return n * DT;
}

const DEFAULTS = { fRatedSpeed: 2.5, fAccel: 1.0, fJerk: 2.0, fGLimit: 0.15 };
const LOWG = { ...DEFAULTS, fGLimit: 0.05 };
let failures = 0;
const rows = [];
function check(name, measured, expected, pass) {
  rows.push({ check: name, measured, expected, result: pass ? 'PASS' : 'FAIL' });
  if (!pass) failures++;
}
const fmt = (x, n = 3) => Number(x).toFixed(n);

// 1. Reference points (target measurements quoted by the coordinator)
const refs = [
  { name: '49 m (1->15) defaults', d: 49, p: DEFAULTS, real: 22.6 },
  { name: '3.5 m (1 floor) defaults', d: 3.5, p: DEFAULTS, real: 4.30 },
  { name: '49 m at 0.05 g', d: 49, p: LOWG, real: 24.96 },
];
for (const r of refs) {
  const est = tripTime(r.d, r.p);
  const sim = simTripTime(r.d, r.p);
  check(`${r.name}: estimate vs target-measured ${r.real}s`, `${fmt(est)} s (err ${fmt(est - r.real)} s, ${fmt(100 * (est - r.real) / r.real, 2)} %)`, `|err| <= 0.1 s`, Math.abs(est - r.real) <= 0.1);
  check(`${r.name}: JS profile port vs target-measured`, `${fmt(sim, 2)} s`, `${r.real} s ± 0.02`, Math.abs(sim - r.real) <= 0.02 + 1e-9);
}

// 2. Continuity at the branch boundaries
for (const [label, p] of [['defaults', DEFAULTS], ['0.05 g', LOWG], ['low speed V*J<A² (V=0.3,A=1,J=2)', { fRatedSpeed: 0.3, fAccel: 1, fJerk: 2, fGLimit: 0.15 }]]) {
  const b = boundaries(p);
  const eps = 1e-9;
  for (const [bn, d] of [['dFull', b.dFull], ['dJerkOnly', b.dJerkOnly]]) {
    const jump = Math.abs(tripTime(d + eps, p) - tripTime(d - eps, p));
    check(`continuity at ${bn}=${fmt(d, 4)} m (${label})`, `jump ${jump.toExponential(2)} s`, '< 1e-6 s', jump < 1e-6);
  }
}

// 3. Monotonicity over 0..250 m in 1 mm steps, for several parameter sets
const sets = [DEFAULTS, LOWG, { fRatedSpeed: 1.0, fAccel: 0.5, fJerk: 0.8, fGLimit: 0.15 }, { fRatedSpeed: 6, fAccel: 1.5, fJerk: 1.0, fGLimit: 10 }, { fRatedSpeed: 0.3, fAccel: 1, fJerk: 2, fGLimit: 0.15 }];
for (const p of sets) {
  let prev = 0, ok = true, worst = Infinity;
  for (let i = 1; i <= 250000; i++) {
    const t = tripTime(i * 0.001, p);
    if (t <= prev) { ok = false; }
    worst = Math.min(worst, t - prev);
    prev = t;
  }
  check(`strictly increasing 0..250 m (V=${p.fRatedSpeed} A=${p.fAccel} J=${p.fJerk} g=${p.fGLimit})`, `min step ${worst.toExponential(2)} s`, '> 0', ok);
}

// 4. Error vs the JS profile port across distances (all multiples of 3.5 m to 64 floors, plus odd distances)
for (const [label, p] of [['defaults', DEFAULTS], ['0.05 g', LOWG]]) {
  let maxAbs = 0, maxRel = 0, at = 0, sumAbs = 0, n = 0;
  const ds = [];
  for (let f = 1; f <= 63; f++) ds.push(f * 3.5);
  for (let d = 0.05; d < 10; d += 0.05) ds.push(d);
  for (const d of ds) {
    const e = tripTime(d, p) - simTripTime(d, p);
    sumAbs += Math.abs(e); n++;
    if (Math.abs(e) > maxAbs) { maxAbs = Math.abs(e); at = d; maxRel = e / simTripTime(d, p); }
  }
  check(`estimate vs profile port, ${ds.length} distances 0.05..220.5 m (${label})`, `max |err| ${fmt(maxAbs)} s at ${fmt(at, 2)} m (${fmt(100 * maxRel, 2)} %), mean ${fmt(sumAbs / n)} s`, 'max |err| <= 0.1 s', maxAbs <= 0.1);
}

// 5. Per-floor table at defaults
const table = [];
for (const f of [1, 2, 3, 5, 9, 14, 20, 63]) {
  const d = f * 3.5;
  table.push({ floors: f, 'd (m)': d, 'estimate (s)': fmt(tripTime(d, DEFAULTS)), 'profile port (s)': fmt(simTripTime(d, DEFAULTS), 2) });
}

console.table(rows);
console.log('Defaults, boundaries:', boundaries(DEFAULTS), '0.05 g:', boundaries(LOWG));
console.table(table);
console.log(failures === 0 ? 'ALL PASS' : `${failures} FAIL`);
process.exit(failures === 0 ? 0 : 1);
