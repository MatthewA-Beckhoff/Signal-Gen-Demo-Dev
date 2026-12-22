// Operator tab: fire alarm, per-car faults and load, clock, settings, traffic, statistics, diagnostics.
// Every switch shows the state the PLC reports. Input fields the user is editing are never overwritten.
import {
  CARS, FLOORS, CAR_LETTERS, floorLabel, modeText, refusalText, VIOLATION_NAMES, num, fmtNumber, fmtClock,
  secondsToHHMM, hhmmToSeconds, h, setText, setAttr, setClass,
} from './format.js';

// ST_Parameters, grouped. kind 'time' is edited as HH:MM and sent as seconds of the day.
const SETTINGS = [
  ['Building and drive', [
    ['fFloorHeight', 'Floor height', 'm'], ['fTopSpeed', 'Top speed', 'm/s'], ['fAcceleration', 'Acceleration', 'm/s²'],
    ['fRecoverySpeed', 'Recovery speed after a fault reset', 'm/s'], ['fRatedLoad', 'Rated load', 'kg'],
  ]],
  ['Doors', [
    ['fDoorOpenTime', 'Opening travel time', 's'], ['fDoorCloseTime', 'Closing travel time', 's'],
    ['fMinOpenCar', 'Minimum fully open, car call (ADA 3.0 or more)', 's'], ['fMinNotifyHall', 'Minimum from arrival signal, hall call (ADA 5.0 or more)', 's'],
    ['fWaitCar', 'Normal wait, car call', 's'], ['fWaitHall', 'Normal wait, hall call', 's'],
    ['fNudgeDelay', 'Obstruction time before nudging (ADA 20 or more)', 's'],
    ['fNudgeSpeed', 'Nudging door speed', 'share of normal'], ['fCreakySpeed', 'Creaky door speed, floor 13', 'share of normal'],
  ]],
  ['Dispatch and parking', [
    ['fReassignMargin', 'Reassignment margin', 's'], ['fBypassLoad', 'Full-car bypass load', 'share of rated'], ['fIdleTime', 'Idle time before parking', 's'],
    ['fWeightLobby', 'Parking weight, floor 1', ''], ['fWeightPool', 'Parking weight, floor 2', ''], ['fWeightOther', 'Parking weight, other floors', ''],
  ]],
  ['Access and floor 2 hours', [
    ['fCredentialTime', 'Penthouse credential valid for', 's'],
    ['fPoolOpens', 'Floor 2 opens', 'HH:MM', 'time'], ['fPoolCloses', 'Floor 2 closes', 'HH:MM', 'time'],
  ]],
  ['Simulation', [['fPassengerMass', 'Passenger mass', 'kg']]],
];

const roundTo = (v, d = 3) => Math.round(v * 10 ** d) / 10 ** d;

/** An input that follows the PLC value until the user starts editing it. */
function createField(input, kind = 'number') {
  let dirty = false;
  const text = (v) => (kind === 'time' ? secondsToHHMM(v) : String(roundTo(num(v))));
  const same = (v) => (kind === 'time' ? input.value === text(v) : Number(input.value) === roundTo(num(v)) && input.value !== '');
  input.addEventListener('input', () => { dirty = true; });
  return {
    input,
    get dirty() { return dirty; },
    clear() { dirty = false; },
    // The number to send, or NaN.
    value() { return kind === 'time' ? hhmmToSeconds(input.value) : (input.value.trim() === '' ? NaN : Number(input.value)); },
    sync(v) {
      if (v === undefined) return;
      if (dirty) { if (same(v)) dirty = false; return; }
      if (document.activeElement === input) return;
      const t = text(v);
      if (input.value !== t) input.value = t;
    },
  };
}

function toggle(label, onClick) {
  const el = h('button', { type: 'button', class: 'toggle', 'aria-pressed': 'false', onclick: onClick });
  return {
    el,
    set(on, text = label) { setAttr(el, 'aria-pressed', String(!!on)); setClass(el, 'lit', !!on); setText(el, `${text}: ${on ? 'on' : 'off'}`); },
  };
}

const card = (title, ...kids) => h('section', { class: 'card' }, h('h2', { text: title }), ...kids);
const row = (...kids) => h('div', { class: 'op-row' }, ...kids);
const numberInput = (attrs = {}) => h('input', { type: 'number', step: 'any', inputmode: 'decimal', ...attrs });
// Plain text, not type=time: that one follows the browser's locale (AM/PM) and the page wants HH:MM.
const timeEditor = (attrs = {}) => h('input', { type: 'text', inputmode: 'numeric', placeholder: 'HH:MM', maxlength: '5', pattern: '[0-9]{1,2}:[0-9]{2}', class: 'short', ...attrs });
const actionButton = (text, onclick) => h('button', { type: 'button', class: 'btn', text, onclick });

export function createOperator(root, ctx) {
  const send = (cmd, args) => ctx.send(cmd, args);
  let last = null; // newest status, for handlers

  // ---- Fire ----
  const fireToggle = toggle('Fire alarm', () => send('fireAlarm', { on: !last?.bFireAlarm, floor: floorField.value() }));
  const floorSelect = h('select', { id: 'alarm-floor', 'aria-label': 'Alarm floor' });
  for (let f = 1; f <= FLOORS; f++) floorSelect.append(h('option', { value: String(f), text: floorLabel(f) }));
  const floorField = createField(floorSelect);
  floorSelect.addEventListener('change', () => { if (last?.bFireAlarm) send('fireAlarm', { on: true, floor: floorField.value() }); });
  const recallInfo = h('p', { class: 'op-info' });
  const recallRefusal = h('p', { class: 'op-info refusal', role: 'status', 'aria-live': 'polite' });
  const fireCard = card('Fire alarm and recall',
    row(fireToggle.el, h('label', { for: 'alarm-floor', text: 'Alarm floor' }), floorSelect),
    row(actionButton('Recall reset', () => send('recallReset')), recallInfo), recallRefusal);

  // ---- Cars ----
  const carRows = [];
  const carTable = h('table', { class: 'op-table' },
    h('thead', {}, h('tr', {}, ...['Car', 'Mode', 'Load now', 'Fault', 'Obstruction', 'Out of service', 'Added load'].map((t) => h('th', { scope: 'col', text: t })))));
  const body = h('tbody');
  for (let i = 0; i < CARS; i++) {
    const car = i + 1;
    const mode = h('span');
    const load = h('span');
    const obstruction = toggle('Obstruction', () => send('obstruction', { car, on: !carRows[i].obstruction.pressed }));
    const oos = toggle('Out of service', () => send('outOfService', { car, on: !carRows[i].oos.pressed }));
    obstruction.el.setAttribute('aria-label', `Car ${CAR_LETTERS[i]} obstruction`);
    oos.el.setAttribute('aria-label', `Car ${CAR_LETTERS[i]} out of service`);
    const loadInput = numberInput({ min: '0', max: '3000', placeholder: '0', 'aria-label': `Car ${CAR_LETTERS[i]} added load in kg`, class: 'short' });
    const loadField = createField(loadInput);
    const setLoad = () => { const kg = loadField.value(); if (Number.isFinite(kg)) { send('load', { car, kg }); loadField.clear(); } };
    loadInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') setLoad(); });
    body.append(h('tr', {},
      h('th', { scope: 'row', text: CAR_LETTERS[i] }), h('td', {}, mode), h('td', {}, load),
      h('td', {}, h('button', { type: 'button', class: 'btn', text: 'Fault', 'aria-label': `Car ${CAR_LETTERS[i]} fault`, onclick: () => send('fault', { car }) }),
        ' ', h('button', { type: 'button', class: 'btn', text: 'Reset', 'aria-label': `Car ${CAR_LETTERS[i]} fault reset`, onclick: () => send('faultReset', { car }) })),
      h('td', {}, obstruction.el), h('td', {}, oos.el),
      h('td', {}, loadInput, ' kg ', h('button', { type: 'button', class: 'btn', text: 'Set', 'aria-label': `Car ${CAR_LETTERS[i]} set added load`, onclick: setLoad }))));
    carRows.push({ mode, load, obstruction: { ...obstruction, pressed: false }, oos: { ...oos, pressed: false }, loadField });
  }
  carTable.append(body);
  const carsCard = card('Cars', h('div', { class: 'table-wrap' }, carTable),
    h('p', { class: 'op-hint', text: 'Switches show what the PLC reports. Load is added to the simulated passengers.' }));

  // ---- Clock ----
  const clockShow = h('p', { class: 'op-big' });
  const clockInfo = h('p', { class: 'op-info' });
  const timeInput = timeEditor({ 'aria-label': 'Set building time' });
  const timeField = createField(timeInput, 'time');
  const pause = toggle('Clock paused', () => send('clockPaused', { on: !last?.bClockPaused }));
  const speedInput = numberInput({ min: '1', max: '3600', class: 'short', 'aria-label': 'Clock speed' });
  const speedField = createField(speedInput);
  const setSpeed = (v) => { if (Number.isFinite(v)) { send('clockSpeed', { speed: v }); speedField.clear(); } };
  const setTime = () => { const s = timeField.value(); if (Number.isFinite(s)) { send('clock', { seconds: s }); timeField.clear(); } };
  speedInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') setSpeed(speedField.value()); });
  const clockCard = card('Building clock', clockShow, clockInfo,
    row(h('label', { for: 'clock-set', text: 'Set time' }), Object.assign(timeInput, { id: 'clock-set' }), actionButton('Set time', setTime), pause.el),
    row(h('label', { for: 'clock-speed', text: 'Speed' }), Object.assign(speedInput, { id: 'clock-speed' }), ' times ', actionButton('Set speed', () => setSpeed(speedField.value())),
      ...[1, 60, 600, 3600].map((v) => actionButton(`×${v}`, () => setSpeed(v)))),
    h('p', { class: 'op-hint', text: 'The clock only affects floor 2 opening hours. Cars and doors always run in real time.' }));

  // ---- Settings ----
  const fields = new Map(); // key -> { field, active, row }
  const settingsGroups = SETTINGS.map(([title, list]) => h('fieldset', { class: 'group' }, h('legend', { text: title }),
    ...list.map(([key, label, unit, kind = 'number']) => {
      const id = `set-${key}`;
      const input = kind === 'time' ? timeEditor({ id }) : numberInput({ id, class: 'short' });
      const field = createField(input, kind);
      const active = h('span', { class: 'active' });
      const rowEl = h('div', { class: 'set-row' }, h('label', { for: id, text: label }), input, h('span', { class: 'unit', text: unit }), h('span', { class: 'active-wrap' }, 'active ', active));
      fields.set(key, { field, active, row: rowEl, label, kind });
      return rowEl;
    })));
  const applyResult = h('p', { class: 'op-result', role: 'status', 'aria-live': 'polite' });
  let pending = null; // { applied, rejected, at } of the last Apply
  async function apply() {
    const values = {};
    for (const [key, f] of fields) {
      if (!f.field.dirty) continue;
      const v = f.field.value();
      if (!Number.isFinite(v)) { showResult(`Enter a valid value for "${f.label}".`, 'bad'); return; }
      values[key] = v;
    }
    if (Object.keys(values).length === 0) { showResult('Nothing to apply. Change a value first.', ''); return; }
    pending = { applied: last.nApplied, rejected: last.nRejected, at: performance.now() };
    showResult('Applying...', '');
    const ack = await ctx.send('settings', { values }, { quiet: true });
    if (!ack.ok) { pending = null; showResult(`Not sent: ${ack.error}`, 'bad'); }
  }
  function showResult(text, kind) { setText(applyResult, text); setClass(applyResult, 'ok', kind === 'ok'); setClass(applyResult, 'bad', kind === 'bad'); }
  function checkResult(status) {
    if (!pending) return;
    if (status.nApplied !== pending.applied) {
      pending = null;
      for (const f of fields.values()) { f.field.clear(); setClass(f.row, 'bad', false); }
      showResult('Accepted. The new settings are active.', 'ok');
    } else if (status.nRejected !== pending.rejected) {
      pending = null;
      const bad = status.sRejected;
      for (const [key, f] of fields) setClass(f.row, 'bad', key === bad);
      const name = fields.get(bad)?.label;
      showResult(`Rejected: ${name ? `${name} (${bad})` : (bad || 'a value')} is not allowed. Nothing was changed.`, 'bad');
    } else if (performance.now() - pending.at > 3000) {
      pending = null;
      showResult('No answer from the PLC yet. Check the active values.', 'bad');
    }
  }
  const discard = () => { for (const f of fields.values()) { f.field.clear(); setClass(f.row, 'bad', false); } pending = null; showResult('', ''); last && syncSettings(last); };
  const settingsCard = card('Settings',
    h('p', { class: 'op-hint', text: 'Change values, then press Apply. The PLC accepts all changes or none.' }),
    h('div', { class: 'groups' }, ...settingsGroups),
    row(actionButton('Apply', apply), actionButton('Discard changes', discard)), applyResult);
  settingsCard.classList.add('wide');
  function syncSettings(status) {
    for (const [key, f] of fields) {
      const v = status.stParameters?.[key];
      f.field.sync(v);
      setText(f.active, f.kind === 'time' ? secondsToHHMM(v) : fmtNumber(v, 3));
    }
  }

  // ---- Simulation: pranks and traffic ----
  const pranks = toggle('Floor 13 pranks', () => send('pranks', { on: !last?.bPranks }));
  const traffic = toggle('Traffic generator', () => send('traffic', { on: !last?.bTraffic }));
  const rateInput = numberInput({ min: '1', max: '60', class: 'short', id: 'traffic-rate' });
  const rateField = createField(rateInput);
  const setRate = () => { const r = rateField.value(); if (Number.isFinite(r)) { send('trafficRate', { rate: r }); rateField.clear(); } };
  rateInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') setRate(); });
  const trafficInfo = h('p', { class: 'op-info' });
  const simCard = card('Pranks and traffic', row(pranks.el), row(traffic.el),
    row(h('label', { for: 'traffic-rate', text: 'Passengers per minute' }), rateInput, actionButton('Set rate', setRate)), trafficInfo);

  // ---- Statistics ----
  const statCells = {};
  const statList = h('dl', { class: 'stats' });
  for (const [key, label] of [['avg', 'Average hall wait'], ['max', 'Longest hall wait'], ['hall', 'Hall calls served'], ['car', 'Car calls served'], ['trips', 'Trips per car']]) {
    statCells[key] = h('dd');
    statList.append(h('dt', { text: label }), statCells[key]);
  }
  const statsCard = card('Statistics', statList, row(actionButton('Reset statistics', () => send('resetStatistics'))));

  // ---- Diagnostics ----
  const execInfo = h('p', { class: 'op-info' });
  const counters = VIOLATION_NAMES.map((name) => ({ name, value: h('span', { class: 'counter-value' }), el: null }));
  const counterList = h('ul', { class: 'counters' }, ...counters.map((c) => (c.el = h('li', {}, c.value, ' ', c.name))));
  const safetyLine = h('p', { class: 'op-info strong' });
  const diagCard = card('Diagnostics', execInfo, safetyLine, counterList);

  carsCard.classList.add('wide');
  fireToggle.el.classList.add('danger');
  root.append(h('div', { class: 'op-grid' }, fireCard, clockCard, simCard, carsCard, statsCard, diagCard, settingsCard));

  function update(status) {
    if (!status) return;
    last = status;
    // Fire
    fireToggle.set(status.bFireAlarm, 'Fire alarm');
    floorField.sync(status.nAlarmFloor);
    setText(recallInfo, status.nRecallFloor > 0 ? `Recall active: cars go to floor ${floorLabel(status.nRecallFloor)}.` : 'No recall.');
    setText(recallRefusal, refusalText(status.eRecallRefusal));
    // Cars
    for (let i = 0; i < CARS; i++) {
      const c = status.aCars[i];
      const r = carRows[i];
      setText(r.mode, modeText(c.eMode));
      setText(r.load, `${Math.round(num(c.fLoad))} kg`);
      r.obstruction.pressed = !!c.bObstruction;
      r.oos.pressed = !!c.bOutOfService;
      r.obstruction.set(!!c.bObstruction, 'Obstruction');
      r.oos.set(!!c.bOutOfService, 'Out of service');
    }
    // Clock
    setText(clockShow, fmtClock(status.fClock));
    setText(clockInfo, `Speed \u00D7${fmtNumber(status.fClockSpeed, 0)}${status.bClockPaused ? ', paused' : ''}. Floor 2 is ${status.bPoolOpen ? 'open' : 'closed'}.`);
    pause.set(status.bClockPaused, 'Clock paused');
    timeField.sync(status.fClock);
    speedField.sync(status.fClockSpeed);
    // Settings
    syncSettings(status);
    checkResult(status);
    // Simulation
    pranks.set(status.bPranks, 'Floor 13 pranks');
    traffic.set(status.bTraffic, 'Traffic generator');
    rateField.sync(status.fTrafficRate);
    setText(trafficInfo, `Waiting: ${num(status.nWaiting)}. Riding: ${num(status.nRiding)}.`);
    // Statistics
    const st = status.stStatistics ?? {};
    setText(statCells.avg, `${fmtNumber(st.fAverageWait, 1)} s`);
    setText(statCells.max, `${fmtNumber(st.fLongestWait, 1)} s`);
    setText(statCells.hall, String(num(st.nHallServed)));
    setText(statCells.car, String(num(st.nCarServed)));
    setText(statCells.trips, CAR_LETTERS.map((l, i) => `${l} ${num(st.anTrips?.[i])}`).join('   '));
    // Diagnostics
    setText(execInfo, `PLC cycle execution: ${fmtNumber(status.fExecTime, 2)} ms (longest ${fmtNumber(status.fExecTimeMax, 2)} ms). Overruns: ${num(status.nOverruns)}. ${status.bReady ? 'Ready.' : 'Not ready.'}${status.bConfigError ? ' Configuration error.' : ''}`);
    let bad = 0;
    counters.forEach((c, i) => {
      const v = num(status.anViolations?.[i]);
      if (v) bad++;
      setText(c.value, String(v));
      setClass(c.el, 'ok', v === 0);
      setClass(c.el, 'bad', v !== 0);
    });
    setText(safetyLine, bad ? `Safety monitor: ${bad} counter${bad > 1 ? 's' : ''} above 0.` : 'Safety monitor: all counters are 0.');
    setClass(safetyLine, 'ok', !bad);
    setClass(safetyLine, 'bad', !!bad);
  }

  return { update };
}
