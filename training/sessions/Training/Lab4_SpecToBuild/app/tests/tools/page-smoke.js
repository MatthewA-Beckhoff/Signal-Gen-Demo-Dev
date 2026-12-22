'use strict';
// Headless smoke test of the page scripts (app/public) with a tiny fake DOM and a fake WebSocket.
// No PLC, no ADS, no extra dependencies:  node tests/tools/page-smoke.js
// Prints check | measured | expected | PASS/FAIL and exits non-zero on failure.

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const PUBLIC = path.resolve(__dirname, '..', '..', 'public');
const L = require(path.join(PUBLIC, 'page-logic.js'));
const E = require(path.join(PUBLIC, 'evil.js'));

// ------------------------------------------------------------------ fake DOM
class ClassList {
  constructor(node) { this.node = node; this.set = new Set(); }
  add(...c) { c.forEach((x) => this.set.add(x)); }
  remove(...c) { c.forEach((x) => this.set.delete(x)); }
  contains(c) { return this.set.has(c); }
  toggle(c, on) { const v = on === undefined ? !this.set.has(c) : !!on; if (v) this.set.add(c); else this.set.delete(c); return v; }
}
class Node {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.parent = null;
    this.attrs = {};
    this.dataset = {};
    this.style = { setProperty(k, v) { this[k] = v; } };
    this.classList = new ClassList(this);
    this._text = '';
    this.listeners = {};
    this.disabled = false;
    this.value = '';
  }
  get className() { return [...this.classList.set].join(' '); }
  set className(v) { this.classList.set = new Set(String(v).split(/\s+/).filter(Boolean)); }
  get textContent() { return this.tagName === '#TEXT' ? this._text : this.children.map((c) => c.textContent).join(''); }
  set textContent(v) { this.children = []; if (String(v) !== '') this.append(String(v)); }
  get lastChild() { return this.children[this.children.length - 1] ?? null; }
  get offsetWidth() { return 10; }
  _adopt(n) { if (typeof n === 'string') { const t = new Node('#text'); t._text = n; n = t; } if (n.parent) n.remove(); n.parent = this; return n; }
  append(...ns) { ns.forEach((n) => this.children.push(this._adopt(n))); }
  prepend(...ns) { ns.reverse().forEach((n) => this.children.unshift(this._adopt(n))); }
  replaceChildren(...ns) { this.children.forEach((c) => { c.parent = null; }); this.children = []; this.append(...ns); }
  remove() { if (this.parent) { this.parent.children = this.parent.children.filter((c) => c !== this); this.parent = null; } }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'id') this.id = v; }
  hasAttribute(k) { return k in this.attrs; }
  addEventListener(t, fn) { (this.listeners[t] = this.listeners[t] || []).push(fn); }
  dispatch(t, ev = {}) { (this.listeners[t] || []).forEach((fn) => fn({ preventDefault() {}, button: 0, ...ev })); }
  setPointerCapture() {}
  *walk() { for (const c of this.children) { yield c; yield* c.walk(); } }
  _match(sel) {
    return sel.split(',').map((s) => s.trim()).some((s) => {
      if (s.startsWith('#')) return this.id === s.slice(1);
      if (s.startsWith('.')) return s.slice(1).split('.').every((c) => this.classList.contains(c));
      return this.tagName === s.toUpperCase();
    });
  }
  querySelectorAll(sel) {
    if (sel.startsWith(':scope > ')) return this.children.filter((c) => c._match(sel.slice(9)));
    return [...this.walk()].filter((n) => n._match(sel));
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
}

function makeDocument() {
  const doc = new Node('#document');
  const body = new Node('body');
  doc.body = body;
  doc.append(body);
  doc.readyState = 'complete';
  doc.activeElement = null;
  doc.createElement = (t) => new Node(t);
  const ids = ['topbar', 'conn', 'config-info', 'heartbeat', 'header-extra', 'offline-banner', 'shaft-scroll', 'shaft',
    'hall-head', 'hall-list', 'car-panels', 'params', 'apply-config', 'apply-result', 'diag', 'reset-diag', 'log', 'toasts'];
  const tags = { 'apply-config': 'button', 'reset-diag': 'button', diag: 'dl', log: 'ol' };
  for (const id of ids) { const n = new Node(tags[id] || 'div'); n.setAttribute('id', id); body.append(n); }
  const sound = new Node('input'); sound.setAttribute('id', 'sound-toggle'); sound.setAttribute('data-local', ''); sound.type = 'checkbox';
  body.append(sound);
  return doc;
}

// ------------------------------------------------------------------ fake socket + timers
let clock = 0;
const timers = [];
const fakeSetTimeout = (fn, ms) => { const t = { fn, at: clock + (ms || 0), every: 0 }; timers.push(t); return t; };
const fakeSetInterval = (fn, ms) => { const t = { fn, at: clock + ms, every: ms }; timers.push(t); return t; };
const fakeClear = (t) => { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1); };
function advance(ms) {
  const end = clock + ms;
  for (;;) {
    const due = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
    if (!due) break;
    clock = due.at;
    if (due.every) due.at += due.every; else fakeClear(due);
    due.fn();
  }
  clock = end;
}

const sockets = [];
class FakeWebSocket {
  constructor(url) { this.url = url; this.readyState = 0; this.sent = []; sockets.push(this); }
  send(s) { this.sent.push(JSON.parse(s)); }
  open() { this.readyState = 1; this.onopen?.(); }
  recv(msg) { this.onmessage?.({ data: JSON.stringify(msg) }); }
  close() { this.readyState = 3; this.onclose?.(); }
}
FakeWebSocket.OPEN = 1;

// ------------------------------------------------------------------ state factory
function makeState(nFloors, rev, ph = 10) {
  const call = () => ({ bLamp: false, nPriority: 0, nAssignedCar: 0, bAuthorised: false });
  return {
    nHeartbeat: 1, nConfigRevision: rev, nFloorsActive: nFloors, nPenthouseActive: ph <= nFloors ? ph : 0,
    fFloorHeightActive: 3.5, fCycleTime: 0.01,
    aCar: [0, 1, 2, 3].map(() => ({
      nFloor: 1, fPosition: 0, fVelocity: 0, fAccel: 0, eDirection: 0, eCarState: 0, eDoorState: 0, fDoorPosition: 0,
      bDoorCreak: false, fLoadKg: 0, bFullLoad: false, bOverload: false, bObstructed: false, bExpress: false,
      nParkTarget: 0, nNextStop: 0, nStopCount: 0, aCarCall: new Array(64).fill(false), bAuthorised: false,
      nEvilArrivalCount: 7, stLastTrip: {},
    })),
    aHall: Array.from({ length: 64 }, () => ({ stUp: call(), stDown: call(), aLantern: [0, 0, 0, 0], aChimeCount: [0, 0, 0, 0] })),
    stDiag: { nGLimitViolations: 0, bGLimitClamped: false, nParamClampCount: 0, sLastParamClamp: '', nRejectedCommands: 0,
      sLastRejectReason: '', nWrongPinCount: 0, nAuthTimeouts: 0, fActiveAccelLimit: 1, nAssignmentChanges: 0, nCommandCount: 0, bHallAuthorised: false },
  };
}
const clone = (o) => JSON.parse(JSON.stringify(o));

class FakeDate extends Date { static now() { return clock; } }

// ------------------------------------------------------------------ load page in a sandbox
function loadPage() {
  sockets.length = 0;
  timers.length = 0;
  const document = makeDocument();
  const window = {
    document, location: { protocol: 'http:', host: '127.0.0.1:8080' }, WebSocket: FakeWebSocket,
    setTimeout: fakeSetTimeout, setInterval: fakeSetInterval, clearTimeout: fakeClear, clearInterval: fakeClear,
    requestAnimationFrame: (fn) => fakeSetTimeout(fn, 16), addEventListener() {},
    performance: { now: () => clock }, console, Date: FakeDate, JSON, Math, Number, String, Array, Object, Map, Set, Promise,
  };
  window.window = window;
  window.self = window;
  const ctx = vm.createContext(window);
  for (const f of ['page-logic.js', 'app.js', 'evil.js']) {
    vm.runInContext(fs.readFileSync(path.join(PUBLIC, f), 'utf8'), ctx, { filename: f });
  }
  return { window, document, page: window.ElevatorPage };
}

const rows = [];
const check = (name, measured, expected, ok) => rows.push({ name, measured: String(measured), expected: String(expected), ok: !!ok });

// ------------------------------------------------------------------ pure logic
check('floorLabel PH', L.floorLabel(10, 10), 'PH', L.floorLabel(10, 10) === 'PH');
check('floorLabel PH off', L.floorLabel(10, 0), '10', L.floorLabel(10, 0) === '10');
check('hallButtons top/bottom', JSON.stringify([L.hallButtons(15, 15), L.hallButtons(1, 15)]), 'top no Up, 1 no Down',
  !L.hallButtons(15, 15).up && L.hallButtons(15, 15).down && L.hallButtons(1, 15).up && !L.hallButtons(1, 15).down);
check('time param s→ms', L.paramFromInput({ kind: 'time' }, '2.5').value, 2500, L.paramFromInput({ kind: 'time' }, '2.5').value === 2500);
check('time param ms→s', L.paramToDisplay({ kind: 'time' }, 500), '0.5', L.paramToDisplay({ kind: 'time' }, 500) === '0.5');
check('int param rejects 2.5', L.paramFromInput({ kind: 'int' }, '2.5').ok, false, !L.paramFromInput({ kind: 'int' }, '2.5').ok);
check('PARAMS covers ST_Param', L.PARAMS.length, 23, L.PARAMS.length === 23);
check('counter adopt (prev null)', L.counterIncreases(null, [3]).length, 0, L.counterIncreases(null, [3]).length === 0);
check('counter increase', JSON.stringify(L.counterIncreases([1, 2], [1, 3])), '[1]', JSON.stringify(L.counterIncreases([1, 2], [1, 3])) === '[1]');
check('bandHeight 2 / 64', `${L.bandHeight(2)} / ${L.bandHeight(64)}`, '48 / 22', L.bandHeight(2) === 48 && L.bandHeight(64) === 22);
check('backoff capped', L.backoffMs(20), 8000, L.backoffMs(20) === 8000);
{
  const t = E.createArrivalTracker();
  const a = t.update([5, 5, 5, 5], true);
  const b = t.update([5, 6, 5, 5], true);
  t.reset();
  const c = t.update([9, 9, 9, 9], true);
  const d = t.update([9, 9, 9, 10], false);
  check('evil tracker adopt/fire/reset/inactive', JSON.stringify([a, b, c, d]), '[[],[1],[],[]]', JSON.stringify([a, b, c, d]) === '[[],[1],[],[]]');
}
check('evil timeline', [E.indicatorAt(1999), E.indicatorAt(2000), E.messageAt(2999) === E.MSG_WELCOME, E.messageAt(3000) === E.MSG_KIDDING, E.messageAt(5000)].join(','),
  '666,,true,true,', E.indicatorAt(1999) === '666' && E.indicatorAt(2000) === null && E.messageAt(2999) === E.MSG_WELCOME && E.messageAt(3000) === E.MSG_KIDDING && E.messageAt(5000) === null);

// ------------------------------------------------------------------ page with 15 floors
{
  const { document, page } = loadPage();
  check('ElevatorPage hook API', typeof page?.on, 'function', typeof page?.on === 'function');
  check('WebSocket opened to /', sockets[0]?.url, 'ws://127.0.0.1:8080/', sockets[0]?.url === 'ws://127.0.0.1:8080/');
  const ws = sockets[0];
  const applyBtn = document.querySelector('#apply-config');
  check('controls disabled before connect', applyBtn.disabled, true, applyBtn.disabled === true);
  ws.open();
  ws.recv({ type: 'connection', connected: true });
  ws.recv({ type: 'params', params: { nFloors: 15, nPenthouseFloor: 10, fFloorHeight: 3.5, tDoorOpen: 2000, sPenthousePin: '1010' } });
  const st = makeState(15, 1);
  ws.recv({ type: 'state', state: clone(st) });
  check('controls enabled when connected', applyBtn.disabled, false, applyBtn.disabled === false);
  const hallRows = document.querySelectorAll('.hall-row').filter((r) => r.dataset.floor);
  check('hall rows (15 floors)', hallRows.length, 15, hallRows.length === 15);
  check('PH label on floor 10', page.dom.hallRow(10).children[0].textContent, 'PH', page.dom.hallRow(10).children[0].textContent === 'PH');
  check('PIN entry only on PH row', document.querySelectorAll('.pin-entry').length, '1 hall + 4 car', document.querySelectorAll('.pin-entry').length === 5);
  check('car-call buttons', document.querySelectorAll('.call-btn').length, 60, document.querySelectorAll('.call-btn').length === 60);
  const tDoorOpen = document.querySelectorAll('.param-row')[12].children[1];
  check('tDoorOpen shown in s', tDoorOpen.value, '2', tDoorOpen.value === '2');

  // EVIL-1 decorations
  check('evil band + hall row', [page.dom.band(13).classList.contains('evil-floor'), page.dom.hallRow(13).classList.contains('evil-floor')].join(','), 'true,true',
    page.dom.band(13).classList.contains('evil-floor') && page.dom.hallRow(13).classList.contains('evil-floor'));
  check('red 13 buttons', document.querySelectorAll('.evil-btn').length, 4, document.querySelectorAll('.evil-btn').length === 4);

  // hall call lamp + priority, lantern + chime adopt
  st.aHall[4].stUp = { bLamp: true, nPriority: 3, nAssignedCar: 2, bAuthorised: false };
  st.aHall[4].aLantern[1] = 1;
  st.aHall[4].aChimeCount[1] = 1;
  ws.recv({ type: 'state', state: clone(st) });
  const up5 = page.dom.hallRow(5).querySelector('.hall-btn');
  check('hall lamp lit', up5.classList.contains('lit'), true, up5.classList.contains('lit'));
  check('priority badge', page.dom.hallRow(5).querySelector('.prio').textContent, 'P3', page.dom.hallRow(5).querySelector('.prio').textContent === 'P3');
  check('lantern lit', page.dom.hallRow(5).querySelectorAll('.lantern')[1].classList.contains('lit'), true, page.dom.hallRow(5).querySelectorAll('.lantern')[1].classList.contains('lit'));

  // commands
  ws.sent.length = 0;
  up5.dispatch('click');
  const open1 = page.dom.carPanel(1).querySelector('.door-open');
  open1.dispatch('pointerdown', { pointerId: 1 });
  open1.dispatch('pointerleave');
  open1.dispatch('pointerup');
  const cmds = ws.sent.map((m) => `${m.cmd.eCmd}:${m.cmd.nFloor || m.cmd.nCar}`);
  check('HallCall + DoorOpen press/release once', cmds.join(' '), '1:5 3:1 4:1', cmds.join(' ') === '1:5 3:1 4:1');
  ws.recv({ type: 'ack', id: ws.sent[0].id, accepted: false, reason: 'test reason' });
  check('rejected ack logged', document.querySelector('#log').children[0]?.textContent.includes('test reason'), true,
    document.querySelector('#log').children[0]?.textContent.includes('test reason'));

  // param write: s -> ms
  ws.sent.length = 0;
  tDoorOpen.value = '2.5';
  tDoorOpen.dispatch('change');
  check('param write in ms', JSON.stringify(ws.sent[0]?.params), '{"tDoorOpen":2500}', JSON.stringify(ws.sent[0]?.params) === '{"tDoorOpen":2500}');

  // evil arrival: car 2 counter 7 -> 8 fires once; message timeline
  st.aCar[1].nEvilArrivalCount = 8;
  st.aCar[1].nFloor = 13;
  st.aCar[1].fPosition = 12 * 3.5;
  st.aCar[1].eCarState = 3;
  st.aCar[1].eDoorState = 1;
  st.aCar[1].bDoorCreak = true;
  st.nHeartbeat++;
  ws.recv({ type: 'state', state: clone(st) });
  const ind2 = page.dom.carIndicator(2);
  const hall13 = page.dom.hallIndicator(13, 2);
  check('666 on car + hall indicator', `${ind2.textContent}/${hall13.textContent}`, '666/666', ind2.textContent === '666' && hall13.textContent === '666');
  check('other car unaffected', page.dom.carIndicator(1).textContent, '1', page.dom.carIndicator(1).textContent === '1');
  const msg = () => page.dom.carExtra(2).querySelector('.evil-msg').textContent;
  check('welcome message', msg(), E.MSG_WELCOME, msg() === E.MSG_WELCOME);
  check('glow + creak', [page.dom.shaftCar(2).classList.contains('evil-glow'), page.dom.carExtra(2).querySelector('.evil-creak').classList.contains('on')].join(','),
    'true,true', page.dom.shaftCar(2).classList.contains('evil-glow') && page.dom.carExtra(2).querySelector('.evil-creak').classList.contains('on'));
  advance(2100);
  ws.recv({ type: 'state', state: clone(st) });
  check('indicator back to 13 after 2 s', ind2.textContent, '13', ind2.textContent === '13');
  advance(1000);
  check('kidding message at 3.1 s', msg(), E.MSG_KIDDING, msg() === E.MSG_KIDDING);
  advance(2000);
  check('message cleared at 5.1 s', msg(), '', msg() === '');

  // disconnect: controls disabled, banner state; a held Door Open is released after reconnect
  page.dom.carPanel(3).querySelector('.door-open').dispatch('pointerdown', { pointerId: 2 });
  ws.recv({ type: 'connection', connected: false, reason: 'ADS lost' });
  ws.sent.length = 0;
  check('disconnect disables controls', [applyBtn.disabled, up5.disabled, document.body.classList.contains('offline')].join(','), 'true,true,true',
    applyBtn.disabled && up5.disabled && document.body.classList.contains('offline'));
  check('sound toggle stays local', document.querySelector('#sound-toggle').disabled, false, document.querySelector('#sound-toggle').disabled === false);
  // reconnect with a higher counter: adopted, no replay
  ws.recv({ type: 'connection', connected: true });
  const rel = ws.sent.filter((m) => m.cmd?.eCmd === 4).map((m) => m.cmd.nCar).join(',');
  check('owed DoorOpenRelease after reconnect', rel, '3', rel === '3');
  st.aCar[1].nEvilArrivalCount = 9;
  ws.recv({ type: 'state', state: clone(st) });
  check('no replay after reconnect', ind2.textContent, '13', ind2.textContent === '13');

  // config change: 64 floors, then 12 floors, then 2
  ws.recv({ type: 'state', state: clone(makeState(64, 2)) });
  check('rebuild to 64 floors', document.querySelectorAll('.hall-row').filter((r) => r.dataset.floor).length, 64,
    document.querySelectorAll('.hall-row').filter((r) => r.dataset.floor).length === 64);
  check('64 floors: shaft height', document.querySelector('#shaft').style.height, `${64 * 22}px`, document.querySelector('#shaft').style.height === `${64 * 22}px`);
  ws.recv({ type: 'state', state: clone(makeState(12, 3)) });
  check('12 floors: no evil classes', document.querySelectorAll('.evil-floor').length + document.querySelectorAll('.evil-btn').length + document.querySelectorAll('.evil-msg').length,
    0, document.querySelectorAll('.evil-floor').length + document.querySelectorAll('.evil-btn').length + document.querySelectorAll('.evil-msg').length === 0);
  check('12 floors: body not evil', document.body.classList.contains('evil-on'), false, !document.body.classList.contains('evil-on'));
  const st12 = makeState(12, 3);
  st12.aCar[0].nEvilArrivalCount = 99;
  ws.recv({ type: 'state', state: st12 });
  check('12 floors: counter change ignored', page.dom.carIndicator(1).textContent, '1', page.dom.carIndicator(1).textContent === '1');
  ws.recv({ type: 'state', state: clone(makeState(2, 4)) });
  const r2 = document.querySelectorAll('.hall-row').filter((r) => r.dataset.floor);
  check('2 floors: rows + buttons', `${r2.length} rows, ${document.querySelectorAll('.hall-btn').length} hall btns`, '2 rows, 2 hall btns',
    r2.length === 2 && document.querySelectorAll('.hall-btn').length === 2);

  // WebSocket close -> reconnect scheduled
  ws.close();
  advance(600);
  check('WebSocket reconnects', sockets.length, 2, sockets.length === 2);
}

// ------------------------------------------------------------------ report
const w = Math.max(...rows.map((r) => r.name.length));
const wm = Math.min(40, Math.max(...rows.map((r) => r.measured.length)));
console.log(`${'check'.padEnd(w)} | ${'measured'.padEnd(wm)} | expected | result`);
for (const r of rows) console.log(`${r.name.padEnd(w)} | ${r.measured.slice(0, 40).padEnd(wm)} | ${r.expected.slice(0, 40)} | ${r.ok ? 'PASS' : 'FAIL'}`);
const failed = rows.filter((r) => !r.ok).length;
console.log(`\n${rows.length - failed}/${rows.length} passed`);
process.exit(failed ? 1 : 0);
