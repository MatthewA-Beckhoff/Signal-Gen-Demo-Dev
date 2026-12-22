// Entry point: connects the modules, owns the "live or not" decision for the whole page.
import { CARS, floorLabel, fmtClock, fmtNumber, setText, setAttr, setClass, setHidden } from './format.js';
import { createConnection } from './connection.js';
import { createBuilding } from './building.js';
import { createCarPanel } from './carpanel.js';
import { createOperator } from './operator.js';
import { createFlickerGate } from './theme.js';

const $ = (id) => document.getElementById(id);
const conn = createConnection();
const gates = Array.from({ length: CARS }, () => createFlickerGate());

// Shared with the modules. Modules read; only this file changes `selected` and `dim`.
const ctx = {
  selected: 1,
  dim: Array(CARS).fill(false),
  isLive: () => live,
  select,
  send(cmd, args, opts = {}) {
    return conn.send(cmd, args).then((r) => {
      if (!r.ok && !opts.quiet) notify(r.error || 'The command was not accepted');
      return r;
    });
  },
};

let live = false;
let status = null;        // newest live status
let receivedAt = 0;
let tab = 'building';

const building = createBuilding($('building'), ctx);
const carPanel = createCarPanel($('carpanel'), ctx);
const operator = createOperator($('view-operator'), ctx);

// ---- Messages from the bridge (refused or failed commands) ----
let noticeTimer = null;
function notify(text) {
  setText($('notice'), text);
  setClass($('notice'), 'on', !!text);
  clearTimeout(noticeTimer);
  if (text) noticeTimer = setTimeout(() => notify(''), 6000);
}

// ---- Tabs ----
const tabs = { building: $('tab-building'), operator: $('tab-operator') };
function showTab(name) {
  tab = name;
  for (const [key, btn] of Object.entries(tabs)) {
    setAttr(btn, 'aria-selected', String(key === name));
    btn.tabIndex = key === name ? 0 : -1;
    setHidden($(`view-${key}`), key !== name);
  }
  carPanel.releaseHold();
  render();
}
for (const [name, btn] of Object.entries(tabs)) {
  btn.addEventListener('click', () => showTab(name));
  btn.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const other = name === 'building' ? 'operator' : 'building';
    showTab(other);
    tabs[other].focus();
  });
}

function select(n) {
  if (n === ctx.selected) return;
  carPanel.releaseHold();
  ctx.selected = n;
  render();
}

// ---- Rendering ----
function bannerText(s) {
  if (s.bFireRecall) return `FIRE RECALL. Cars are returning to floor ${floorLabel(s.nRecallFloor)}. Do not use the elevators.`;
  if (s.bFireAlarm) return 'Fire alarm is on. Recall is starting.';
  if (s.bConfigError) return 'PLC configuration error. All cars stay stopped.';
  if (!s.bReady) return 'The PLC is starting. Calls are not accepted yet.';
  return '';
}

function render() {
  const s = live ? status : null;
  // Everything on screen comes from `s`; with no live data it shows nothing that could look current.
  setClass(document.body, 'theme', !!s?.bTheme);
  setClass(document.body, 'stale', !live);
  setClass(document.body, 'recall', !!s?.bFireRecall);
  const text = s ? bannerText(s) : '';
  setText($('banner'), text);
  setHidden($('banner'), !text);
  setClass($('banner'), 'fire', !!s?.bFireRecall || !!s?.bFireAlarm);
  setText($('clock'), s ? fmtClock(s.fClock) : '--:--:--');
  setText($('clock-note'), s ? `${s.bClockPaused ? 'paused' : `×${fmtNumber(s.fClockSpeed, 0)}`}` : '');
  if (s) for (let i = 0; i < CARS; i++) ctx.dim[i] = gates[i](!!s.bTheme && !!s.aCars[i].bFlicker);
  else ctx.dim.fill(false);
  if (tab === 'building') { building.update(s); carPanel.update(s); } else operator.update(s);
}

function setLive(value, reason) {
  live = value;
  setText($('conn'), live ? 'Connected' : 'Disconnected');
  setClass($('conn'), 'pill-ok', live);
  setClass($('conn'), 'pill-bad', !live);
  setHidden($('offline'), live);
  setText($('offline-reason'), reason || '');
  $('main').inert = !live;
  if (!live) { status = null; carPanel.releaseHold(); }
  render();
}

conn.onLive(setLive);
conn.onStatus((s) => {
  status = s;
  receivedAt = performance.now();
  if (live) render();
});

function frame(now) {
  if (live && tab === 'building') building.frame(status, receivedAt, now);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

if (location.hash === '#operator') showTab('operator');
setLive(false, 'Waiting for the bridge');
