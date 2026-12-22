'use strict';
/*
 * Test-UiPage.js: clicks through ui/index.html in headless Edge/Chrome (DevTools protocol over Node 22's built-in
 * WebSocket, no packages) against the running bridge and PLC.
 *
 *   SPEC 11.5  every control writes the intended input, and its lamp or state updates on the page within 0.5 s
 *   SPEC 11.6  floor 13 shows red buttons and flames; calls to and from floor 13 are served
 *
 *   node scripts/Test-UiPage.js [--url http://127.0.0.1:8080] [--browser <exe>] [--shot <file.png>]
 *
 * Latencies are measured from the click in the page to the change being visible in the page's own DOM (page poll
 * 200 ms + bridge + PLC). The browser runs with a throw-away profile and is closed at the end.
 * The scenario Start / Run all checks abort at once, so scenario results 1 and 2 read "Aborted" until the next run.
 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const argv = process.argv.slice(2);
function arg(name, def) { const i = argv.indexOf('--' + name); return i >= 0 && i + 1 < argv.length ? argv[i + 1] : def; }
const BASE = arg('url', 'http://127.0.0.1:8080');
const BROWSER = arg('browser', [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
].find((p) => fs.existsSync(p)));
const SHOT = arg('shot', '');
const CDP_PORT = 9333;
const LIMIT_MS = 500;           // SPEC 11.5
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
const latencies = [];
function rec(name, ok, detail) {
  results.push({ name, ok, detail: detail || '' });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : ''));
}

// ------------------------------------------------------------------------------------------------ CDP plumbing

function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const pending = new Map();
    let id = 0;
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) {
        const p = pending.get(m.id); pending.delete(m.id);
        if (m.error) p.reject(new Error(m.error.message)); else p.resolve(m.result);
      }
    };
    ws.onerror = () => reject(new Error('DevTools WebSocket error'));
    ws.onopen = () => resolve({
      send(method, params) {
        return new Promise((res, rej) => {
          const i = ++id; pending.set(i, { resolve: res, reject: rej });
          ws.send(JSON.stringify({ id: i, method, params: params || {} }));
        });
      },
      close() { ws.close(); }
    });
  });
}

let cdp;
async function ev(expr) {
  const r = await cdp.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) {
    throw new Error('page: ' + ((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text));
  }
  return r.result.value;
}

/** Polls a page expression every 10 ms until truthy. Returns { ok, ms, value }. */
async function waitPage(expr, timeoutMs) {
  const t0 = Date.now();
  let v;
  do {
    try { v = await ev(expr); } catch (e) { v = undefined; }
    if (v) return { ok: true, ms: Date.now() - t0, value: v };
    await sleep(10);
  } while (Date.now() - t0 < timeoutMs);
  return { ok: false, ms: Date.now() - t0, value: v };
}

async function api(p) { return (await fetch(BASE + p, { cache: 'no-store' })).json(); }
async function status() { return (await api('/api/status')).status; }
async function post(name, value) {
  return fetch(BASE + '/api/input', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, value }) });
}

/** Waits (bridge status) until the predicate holds. */
async function waitStatus(pred, timeoutMs) {
  const t0 = Date.now();
  do {
    try { if (pred(await status())) return true; } catch (e) { /* retry */ }
    await sleep(100);
  } while (Date.now() - t0 < timeoutMs);
  return false;
}

// Page-side helpers. Rows and floor buttons are built from the top floor down.
const HELPERS = `window.__t = {
  rows() { return document.querySelectorAll('.floorsbody .frow'); },
  hall(kind, f) { const r = this.rows(); return r[r.length - f].querySelector('.hb.' + kind); },
  panel(c) { return document.querySelectorAll('.cpanel')[c - 1]; },
  nCars() { return document.querySelectorAll('.cpanel').length; },
  dd(c, i) { return this.panel(c).querySelectorAll('dl.st dd')[i].textContent; },
  floorBtn(c, f) { const b = this.panel(c).querySelectorAll('.fgrid .fb'); return b[b.length - f]; },
  ctl(c, i) { return this.panel(c).querySelectorAll('.ctl .btn')[i]; },        // 0 open, 1 close, 2 obstruction, 3 oos
  carFloor(c) { const m = this.dd(c, 0).match(/nearest (\\d+)/); return m ? parseInt(m[1], 10) : 0; },
  door(c) { return this.dd(c, 4).trim().split(' ')[0]; },
  state(c) { return this.dd(c, 3).trim(); },
  announced(c) { const m = this.dd(c, 2).match(/announced (\\S+)/); return m ? m[1] : ''; },
  open(c) { const d = this.door(c); return d === 'Opening' || d === 'Open'; },
  openAt(f, dir) {
    for (let c = 1; c <= this.nCars(); c++) {
      if (this.open(c) && this.carFloor(c) === f && (!dir || this.announced(c) === dir)) return c;
    }
    return 0;
  },
  kpi(name) { const dts = document.querySelectorAll('#kpis dt'); for (const d of dts) if (d.textContent === name) return d.nextSibling.textContent; return null; },
  pointer(el, type) { el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse', isPrimary: true, button: 0 })); },
  red(el) {   // fill and border both dominated by red
    const cs = getComputedStyle(el);
    return [cs.backgroundColor, cs.borderTopColor].every((c) => { const m = c.match(/\\d+/g).map(Number); return m[0] >= 60 && m[0] > 2.5 * m[1] && m[0] > 2.5 * m[2]; });
  },
  failures: []
};
new MutationObserver(() => { const t = document.getElementById('toast').textContent; if (/fail/i.test(t)) window.__t.failures.push(t); })
  .observe(document.getElementById('toast'), { childList: true, characterData: true, subtree: true });
true`;

/** Clicks via a page expression and waits for a page condition; records the latency. */
async function clickAndWait(name, clickExpr, condExpr, limitMs) {
  await ev(clickExpr);
  const w = await waitPage(condExpr, Math.max(limitMs || LIMIT_MS, 2000));
  const ok = w.ok && w.ms <= (limitMs || LIMIT_MS);
  latencies.push({ name, ms: w.ok ? w.ms : null });
  rec(name, ok, w.ok ? w.ms + ' ms' : 'not seen within ' + w.ms + ' ms');
  return w;
}

async function setTimeScale(v) {
  await ev(`(() => { const s = document.getElementById('ts'); s.value = '${v}'; s.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
}

async function waitCarIdle(c, timeoutMs) {
  return (await waitPage(`__t.state(${c}) === 'Idle' && __t.door(${c}) === 'Closed'`, timeoutMs)).ok;
}

// ------------------------------------------------------------------------------------------------ tests

async function testFloor13(cfg) {
  const n = cfg.nFloors;
  const evil = [];
  for (let f = 1; f <= n; f++) if ((cfg.aFloorTheme[f - 1] || {}).name === 'Evil') evil.push(f);
  rec('config: evil floor is 13', evil.length === 1 && evil[0] === 13, 'evil floors: ' + evil.join(','));
  for (const f of evil) {
    const hall = await ev(`(() => { const b = __t.hall('down', ${f}); return b.classList.contains('evil') && __t.red(b); })()`);
    rec(`floor ${f}: hall button red`, hall, '');
    const carBtns = await ev(`(() => { let ok = true; for (let c = 1; c <= __t.nCars(); c++) { const b = __t.floorBtn(c, ${f}); ok = ok && b.classList.contains('evil') && __t.red(b); } return ok; })()`);
    rec(`floor ${f}: car buttons red in every car`, carBtns, '');
    const flames = await ev(`(() => {
      const shafts = document.querySelectorAll('.shaftbody'); let n = 0, anim = 0, placed = 0;
      shafts.forEach((s) => {
        const fl = s.querySelector('.fl.evil'), fm = s.querySelector('.flames');
        if (!fm) return; n++;
        if (fl && fm.style.top === fl.style.top) placed++;
        fm.querySelectorAll('i').forEach((i) => { if (getComputedStyle(i).animationName !== 'none') anim++; });
      });
      return { shafts: shafts.length, flames: n, placed, animated: anim };
    })()`);
    rec(`floor ${f}: flames in both shafts, on that floor, animated`,
      flames.flames === flames.shafts && flames.placed === flames.shafts && flames.animated > 0,
      `${flames.flames}/${flames.shafts} shafts, ${flames.placed} placed on the floor, ${flames.animated} animated flames`);
  }
  const normal = await ev(`(() => { const b = __t.hall('down', 12); return !b.classList.contains('evil') && !__t.red(b); })()`);
  rec('floor 12: hall button not red (control)', normal, '');
}

async function testTimeScale(v) {
  await setTimeScale(v);
  const t0 = Date.now();
  const ok = await waitStatus((s) => Math.abs(s.fTimeScale - v) < 1e-9, 2000);
  const w = await waitPage(`document.getElementById('tsv').textContent === 'x${v}'`, 2000);
  const ms = Date.now() - t0;
  latencies.push({ name: 'time scale ' + v, ms: ok && w.ok ? ms : null });
  rec(`time scale slider -> ${v}`, ok && w.ok && ms <= LIMIT_MS, ms + ' ms');
}

async function testCarControls(c) {
  if (!(await waitCarIdle(c, 90000))) { rec(`car ${c}: idle before door tests`, false, 'car not idle'); return; }

  // Door Open, press and hold (page refreshes the hold every poll; the bridge watchdog must not release it)
  const hold = `GVL_Sim.aCar[${c}].stDoorOpen.bHold`;
  await clickAndWait(`car ${c}: Door Open pressed -> doors opening`, `__t.pointer(__t.ctl(${c}, 0), 'pointerdown'), true`, `__t.open(${c})`);
  let allOpen = true, holdSeen = true;
  const t0 = Date.now();
  while (Date.now() - t0 < 1500) {   // 15 s sim at x10: below the nudging point (dwell + 20 s)
    allOpen = allOpen && await ev(`__t.open(${c})`);
    const st = await api('/api/status');
    holdSeen = holdSeen && st.bridge.activeHolds.includes(hold);
    await sleep(100);
  }
  rec(`car ${c}: doors stay open while Door Open is held (1.5 s real = 15 s sim)`, allOpen && holdSeen, `open throughout: ${allOpen}, hold active: ${holdSeen}`);
  await ev(`__t.pointer(__t.ctl(${c}, 0), 'pointerup'), true`);
  const rel = await waitStatus((s) => s.aCar[c - 1].eDoorState.name === 'Closing' || s.aCar[c - 1].eDoorState.name === 'Closed', 3000);
  const st = await api('/api/status');
  rec(`car ${c}: Door Open released -> hold cleared, doors close`, rel && !st.bridge.activeHolds.includes(hold), '');
  await waitCarIdle(c, 30000);

  // Door Close at time scale 1: open with a short Door Open press, then Door Close 1.2 s after fully open.
  // The controller closes at once (past the 1.0 s minimum); the dwell alone would close at 2.0 s.
  await setTimeScale(1);
  await ev(`__t.pointer(__t.ctl(${c}, 0), 'pointerdown'), true`);
  await sleep(120);
  await ev(`__t.pointer(__t.ctl(${c}, 0), 'pointerup'), true`);
  const op = await waitPage(`__t.door(${c}) === 'Open'`, 5000);
  if (!op.ok) { rec(`car ${c}: Door Close`, false, 'doors did not open'); } else {
    await sleep(1200);
    await clickAndWait(`car ${c}: Door Close -> doors closing`, `__t.ctl(${c}, 1).click(), true`, `__t.door(${c}) === 'Closing' || __t.door(${c}) === 'Closed'`);
  }
  await setTimeScale(10);
  await waitCarIdle(c, 30000);

  // Obstruction and out-of-service toggles
  await clickAndWait(`car ${c}: Obstruction on -> shown`, `__t.ctl(${c}, 2).click(), true`, `__t.ctl(${c}, 2).classList.contains('on')`);
  await clickAndWait(`car ${c}: Obstruction off -> cleared`, `__t.ctl(${c}, 2).click(), true`, `!__t.ctl(${c}, 2).classList.contains('on')`);
  await clickAndWait(`car ${c}: Out of service on -> state OutOfService`, `__t.ctl(${c}, 3).click(), true`,
    `__t.ctl(${c}, 3).classList.contains('on') && __t.state(${c}) === 'OutOfService'`);
  await clickAndWait(`car ${c}: Out of service off -> key released`, `__t.ctl(${c}, 3).click(), true`, `!__t.ctl(${c}, 3).classList.contains('on')`);
  await waitCarIdle(c, 30000);
}

async function testCallButtons(cfg) {
  const n = cfg.nFloors;
  for (let f = n; f >= 1; f--) {
    for (const kind of ['down', 'up']) {
      if ((kind === 'down' && f < 2) || (kind === 'up' && f > n - 1)) continue;
      const dir = kind === 'up' ? 'Up' : 'Down';
      // lit, or served at once by a car standing there (coincident call: registered for one PLC cycle only)
      await clickAndWait(`hall ${dir} ${f} -> lamp`, `__t.hall('${kind}', ${f}).click(), true`,
        `__t.hall('${kind}', ${f}).classList.contains('lit') || __t.openAt(${f}, '${dir}') > 0`);
    }
  }
  for (let c = 1; c <= cfg.nCars; c++) {
    for (let f = n; f >= 1; f--) {
      await clickAndWait(`car ${c} floor ${f} -> lamp`, `__t.floorBtn(${c}, ${f}).click(), true`,
        `__t.floorBtn(${c}, ${f}).classList.contains('lit') || (__t.carFloor(${c}) === ${f} && __t.open(${c}))`);
    }
  }
}

async function waitAllServed(timeoutMs) {
  return waitStatus((s) => !s.stGroup.aHallUpLamp.some(Boolean) && !s.stGroup.aHallDownLamp.some(Boolean) &&
    s.aCar.every((c) => !c.aCarCallLamp.some(Boolean) && c.eDoorState.name === 'Closed'), timeoutMs);
}

async function testFloor13Calls() {
  // From 13 to the lobby
  await ev(`__t.hall('down', 13).click(), true`);
  let w = await waitPage(`__t.openAt(13, 'Down')`, 60000);
  rec('floor 13: hall Down served (doors open at 13, Down announced)', w.ok, w.ok ? `car ${w.value} after ${w.ms} ms (x10)` : 'not served');
  if (w.ok) {
    const car = w.value;
    await ev(`__t.floorBtn(${car}, 1).click(), true`);
    const w2 = await waitPage(`__t.carFloor(${car}) === 1 && __t.open(${car})`, 60000);
    rec('floor 13 -> 1: car call served', w2.ok, w2.ok ? `car ${car} after ${w2.ms} ms (x10)` : 'not served');
  }
  // From the lobby to 13
  await waitAllServed(60000);
  await ev(`__t.hall('up', 1).click(), true`);
  w = await waitPage(`__t.openAt(1, 'Up')`, 60000);
  rec('floor 1: hall Up served (doors open, Up announced)', w.ok, w.ok ? `car ${w.value} after ${w.ms} ms (x10)` : 'not served');
  if (w.ok) {
    const car = w.value;
    await ev(`__t.floorBtn(${car}, 13).click(), true`);
    const w2 = await waitPage(`__t.carFloor(${car}) === 13 && __t.open(${car})`, 60000);
    rec('floor 1 -> 13: car call served', w2.ok, w2.ok ? `car ${car} after ${w2.ms} ms (x10)` : 'not served');
  }
}

async function testGroupAndScenario() {
  await waitAllServed(90000);
  const before = await ev(`__t.kpi('Calls served')`);
  await clickAndWait('Reset stats -> calls served 0', `document.getElementById('btnResetStats').click(), true`, `__t.kpi('Calls served') === '0'`);
  rec('  (calls served before reset)', Number(before) > 0, before);
  await ev(`document.getElementById('btnResetViol').click(), true`);
  await sleep(600);
  rec('Reset violations -> written, violations 0', (await ev(`__t.kpi('Safety violations')`)) === '0' && (await ev('__t.failures.length')) === 0, '');

  await ev(`(() => { const s = document.getElementById('scenSel'); s.value = '2'; s.dispatchEvent(new Event('change', { bubbles: true }));
    const seed = document.getElementById('seed'); seed.value = '12345'; return true; })()`);
  await clickAndWait('Start (scenario 2) -> running', `document.getElementById('btnStart').click(), true`,
    `/RUNNING \\(scenario 2/.test(document.getElementById('scenMsg').textContent)`);
  await clickAndWait('Abort -> idle', `document.getElementById('btnAbort').click(), true`,
    `/^idle/.test(document.getElementById('scenMsg').textContent)`);
  await clickAndWait('Run all -> running scenario 1', `document.getElementById('btnStartAll').click(), true`,
    `/RUNNING \\(scenario 1/.test(document.getElementById('scenMsg').textContent)`);
  await clickAndWait('Abort -> idle', `document.getElementById('btnAbort').click(), true`,
    `/^idle/.test(document.getElementById('scenMsg').textContent)`);
}

// ------------------------------------------------------------------------------------------------ main

async function main() {
  if (!BROWSER) throw new Error('no Edge or Chrome found; pass --browser <exe>');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'elevator-uipage-'));
  const browser = spawn(BROWSER, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--remote-debugging-port=' + CDP_PORT, '--user-data-dir=' + profile, '--window-size=1680,1050', 'about:blank'], { stdio: 'ignore' });
  try {
    let page;
    for (let i = 0; i < 75 && !page; i++) {
      try { page = (await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json()).find((t) => t.type === 'page'); } catch (e) { /* starting */ }
      if (!page) await sleep(200);
    }
    if (!page) throw new Error('browser did not expose a page target');
    cdp = await connect(page.webSocketDebuggerUrl);
    await cdp.send('Page.enable');
    await cdp.send('Page.navigate', { url: BASE + '/' });
    const built = await waitPage(`document.querySelectorAll('.cpanel').length > 0 && document.querySelectorAll('.cpanel dl.st dd')[0].textContent !== '-'`, 15000);
    rec('page loads, builds from /api/config and shows live status', built.ok, built.ms + ' ms');
    if (!built.ok) return;
    await ev(HELPERS);
    const cfg = (await api('/api/config')).config;

    await testFloor13(cfg);
    if (SHOT) {
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(SHOT, Buffer.from(shot.data, 'base64'));
      console.log('screenshot: ' + SHOT);
    }
    await testTimeScale(10);
    for (let c = 1; c <= cfg.nCars; c++) await testCarControls(c);
    await testCallButtons(cfg);
    rec('all calls served after the button sweep', await waitAllServed(180000), '');
    await testFloor13Calls();
    await testGroupAndScenario();
    await testTimeScale(1);

    const failures = await ev('__t.failures');
    rec('no failed writes reported by the page', failures.length === 0, failures.join(' | '));
    const st = await status();
    rec('safety violations after the page test', st.stGroup.nViolationCount === 0, String(st.stGroup.nViolationCount));
  } finally {
    try { if (cdp) cdp.close(); } catch (e) { /* ignore */ }
    browser.kill();
    await sleep(500);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) { /* profile still locked: left in temp */ }
    // never leave a key or an obstruction behind
    for (let c = 1; c <= 8; c++) {
      try { await post(`GVL_Sim.aCar[${c}].bObstruction`, false); await post(`GVL_Sim.aCar[${c}].bOutOfService`, false); await post(`GVL_Sim.aCar[${c}].stDoorOpen.bHold`, false); } catch (e) { break; }
    }
  }
}

main().then(() => {
  const ms = latencies.filter((l) => l.ms !== null).map((l) => l.ms).sort((a, b) => a - b);
  if (ms.length) {
    const avg = ms.reduce((a, b) => a + b, 0) / ms.length;
    console.log(`\nclick -> page update latency: n=${ms.length}, min ${ms[0]} ms, median ${ms[Math.floor(ms.length / 2)]} ms, ` +
      `avg ${avg.toFixed(0)} ms, max ${ms[ms.length - 1]} ms (limit ${LIMIT_MS} ms)`);
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`${results.length - failed.length} PASS, ${failed.length} FAIL`);
  process.exit(failed.length ? 1 : 0);
}, (err) => {
  console.error('ERROR', err && err.stack || err);
  process.exit(2);
});
