// Names, texts and small helpers shared by the page modules.

export const CARS = 4;
export const FLOORS = 15;
export const PENTHOUSE = 15;
export const EVIL_FLOOR = 13;
export const CAR_LETTERS = ['A', 'B', 'C', 'D'];

export const floorLabel = (n) => (n === PENTHOUSE ? 'PH' : String(n));
// Label of a floor row in the building (SPEC 2).
export const floorRowLabel = (n) => (n === 2 ? '2 Gym & Pool' : floorLabel(n));
export const carLetter = (n) => CAR_LETTERS[n - 1] ?? '-';

export const MODE_TEXT = ['Normal', 'Out of service', 'Recovery', 'Overload', 'Fire recall', 'Fault'];
export const STATE_TEXT = ['Waiting', 'Moving', 'Stopped', 'Parking', 'Stranded'];
export const DOOR_TEXT = ['Closed', 'Opening', 'Open', 'Closing', 'Nudging'];
export const modeText = (m) => MODE_TEXT[m] ?? `Mode ${m}`;
export const stateText = (s) => STATE_TEXT[s] ?? `State ${s}`;
export const doorText = (d) => DOOR_TEXT[d] ?? `Door ${d}`;

export const dirArrow = (d) => (d > 0 ? '▲' : d < 0 ? '▼' : '');
export const dirWord = (d) => (d > 0 ? 'up' : d < 0 ? 'down' : 'no direction');

// E_Refusal in plain words. 0 = accepted.
const REFUSAL = {
  1: 'Penthouse needs a credential. Show it to the reader first.',
  2: 'Floor 2 is closed.',
  3: 'There is no such call.',
  4: 'The car is overloaded. Remove some weight.',
  5: 'The doors are blocked.',
  6: 'The door open button is pressed.',
  7: 'Fire recall is active. Not available.',
  8: 'The car has a fault.',
  9: 'The car is out of service.',
  10: 'The doors are already closed.',
  11: 'The fire alarm is still active.',
  12: 'That value is not allowed.',
  13: 'The system is not ready.',
};
export const refusalText = (code) => (code ? (REFUSAL[code] ?? `Refused (code ${code}).`) : '');

// Names of the five safety monitor counters (PLAN 5.6).
export const VIOLATION_NAMES = [
  'Moving with doors open',
  'Doors open while not level',
  'Doors closed too early',
  'Closed while blocked',
  'Penthouse without authorization',
];

// Floor 13 prank messages; the PLC sends the number (nPrank).
export const PRANK_MESSAGES = [
  'Did you hear that?',
  'Someone is standing behind you.',
  'The lights do not like it here.',
  'There is no floor 13. Yet here you are.',
  'Please do not look in the mirror.',
  'Going down. Forever.',
];
export const prankText = (n) => (n > 0 ? PRANK_MESSAGES[(n - 1) % PRANK_MESSAGES.length] : '');

export const num = (v, fallback = 0) => (Number.isFinite(v) ? v : fallback);

export function fmtClock(seconds) {
  const s = Math.floor(num(seconds)) % 86400;
  const p = (n) => String(n).padStart(2, '0');
  return `${p(Math.floor(s / 3600))}:${p(Math.floor((s % 3600) / 60))}:${p(s % 60)}`;
}
export const secondsToHHMM = (seconds) => fmtClock(seconds).slice(0, 5);
export function hhmmToSeconds(text) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(text ?? '');
  if (!m) return NaN;
  const h = Number(m[1]), min = Number(m[2]);
  return h > 23 || min > 59 ? NaN : h * 3600 + min * 60;
}

export const fmtEta = (s) => (Number.isFinite(s) && s > 0 ? `${s >= 100 ? '99+' : Math.round(s)}s` : '');
export const fmtNumber = (v, digits = 1) => (Number.isFinite(v) ? String(Math.round(v * 10 ** digits) / 10 ** digits) : '-');

// --- DOM helpers. The status arrives 10 times a second; only touch the DOM when a value changed. ---

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c !== undefined && c !== null) el.append(c);
  return el;
}

export function svg(tag, attrs = {}, ...children) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  for (const c of children) el.append(c);
  return el;
}

const last = new WeakMap(); // element -> { key: last value written }
function changed(el, key, value) {
  let m = last.get(el);
  if (!m) { m = {}; last.set(el, m); }
  if (m[key] === value) return false;
  m[key] = value;
  return true;
}
export const setText = (el, t) => { if (changed(el, 'text', t)) el.textContent = t; };
export const setAttr = (el, name, v) => { if (changed(el, `a:${name}`, v)) el.setAttribute(name, v); };
export const setClass = (el, name, on) => { if (changed(el, `c:${name}`, !!on)) el.classList.toggle(name, !!on); };
export const setHidden = (el, hidden) => { if (changed(el, 'hidden', !!hidden)) el.hidden = !!hidden; };
export const setVar = (el, name, v) => { if (changed(el, `v:${name}`, v)) el.style.setProperty(name, v); };
export const setDisabled = (el, on) => { if (changed(el, 'disabled', !!on)) el.disabled = !!on; };
