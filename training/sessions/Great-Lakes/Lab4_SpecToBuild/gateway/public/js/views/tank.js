// Tank detail: live values, mode, operation and settings forms with pre-checks, reject message, alarms (PLAN 7.2).
// A form group the user has edited is not overwritten by status updates until it is applied or reverted.

import {
  MODES, REJECT_FIELDS, modeValue, rejectText, validateOperation, validateSettings,
} from '../rules.js';
import { FLOW_LABELS, fmt, getPath, h, levelClass, setPath } from '../util.js';
import { alarmRows, renderRows } from './alarms.js';

const OP_FIELDS = [
  ['manualValve', 'Manual valve', '%'],
  ['demand', 'Demand', '%'],
];
const SETTINGS_FIELDS = [
  ['setpoint', 'Setpoint', '%'],
  ['tuning.kp', 'Kp', '%/%'],
  ['tuning.tn', 'Tn', 's'],
  ['tuning.tv', 'Tv', 's'],
  ['limits.ll', 'LL', '%'],
  ['limits.l', 'L', '%'],
  ['limits.h', 'H', '%'],
  ['limits.hh', 'HH', '%'],
  ['limits.hysteresis', 'Hysteresis', '%'],
  ['limits.devBand', 'Deviation band', '%'],
  ['limits.devDelay', 'Deviation delay', 's'],
];

const readNumber = (input) => (input.value.trim() === '' ? NaN : Number(input.value));

/** A group of numeric inputs with dirty tracking, pre-check and an Apply button. */
function formGroup(title, fields, { validate, apply }) {
  const inputs = {};
  const errors = {};
  const rows = fields.map(([path, label, unit]) => {
    inputs[path] = h('input', { type: 'number', step: 'any', id: `f-${path}`, inputmode: 'decimal' });
    errors[path] = h('div', { class: 'field-err' });
    return h('div', { class: 'field' },
      h('label', { for: `f-${path}` }, label),
      h('div', { class: 'input-unit' }, inputs[path], h('span', { class: 'unit' }, unit)),
      errors[path]);
  });
  const applyBtn = h('button', { class: 'primary' }, 'Apply');
  const revertBtn = h('button', {}, 'Revert');
  const msg = h('div', { class: 'msg' });
  const group = {
    dirty: false,
    inputs,
    el: h('section', { class: 'panel' }, h('h2', {}, title), h('div', { class: 'fields' }, rows),
      h('div', { class: 'toolbar' }, applyBtn, revertBtn, msg)),
    values() {
      const v = {};
      for (const [path] of fields) setPath(v, path, readNumber(inputs[path]));
      return v;
    },
    check() {
      const code = validate(group.values());
      const badList = REJECT_FIELDS[code] ?? [];
      const bad = new Set(badList);
      for (const [path] of fields) {
        errors[path].textContent = path === badList[0] ? rejectText(code) : '';   // text once, all fields marked
        inputs[path].classList.toggle('invalid', bad.has(path));
      }
      applyBtn.disabled = code !== 'None';
      return code;
    },
    fill(source) {
      if (group.dirty) return;
      for (const [path] of fields) {
        if (document.activeElement === inputs[path]) continue;
        const v = getPath(source, path);
        inputs[path].value = typeof v === 'number' ? String(+v.toFixed(3)) : '';
      }
      group.check();
    },
    showResult(res) {
      msg.textContent = res.ok ? 'Applied' : `Rejected (${res.source === 'gateway' ? 'pre-check' : 'PLC'}): ${res.text || res.code}`;
      msg.className = `msg ${res.ok ? 'ok' : 'err'}`;
    },
  };
  for (const [path] of fields) {
    inputs[path].addEventListener('input', () => {
      group.dirty = true;
      msg.textContent = '';
      group.check();
    });
  }
  applyBtn.addEventListener('click', async () => {
    if (group.check() !== 'None') return;
    applyBtn.disabled = true;
    const res = await apply(group.values());
    group.showResult(res);
    if (res.ok) group.dirty = false;
    group.check();
  });
  revertBtn.addEventListener('click', () => {
    group.dirty = false;
    msg.textContent = '';
    group.revert?.();
  });
  return group;
}

export function mount(root, store, n) {
  const tankNow = () => store.tanks[n - 1];

  // Header with tank selector
  const select = h('select', { onchange: (e) => { location.hash = `#/tank/${e.target.value}`; } });
  for (let i = 1; i <= store.tankCount; i += 1) select.append(h('option', { value: i, selected: i === n }, `Tank ${i}`));
  const trendLink = h('a', { href: `#/trend/${n}` }, 'Trend');

  // Live values
  const live = {
    level: h('span', { class: 'big' }),
    mode: h('span'),
    valve: h('span'),
    forced: h('span', { class: 'forced', hidden: true }, 'FORCED CLOSED'),
    demand: h('span'),
    outflow: h('span', { class: 'forced', hidden: true }, 'OUTFLOW INHIBITED'),
    flow: h('span'),
    sensor: h('span'),
  };
  const liveRows = [
    ['Level', live.level], ['Mode', live.mode], ['Valve actual / cmd', h('span', {}, live.valve, ' ', live.forced)],
    ['Demand', h('span', {}, live.demand, ' ', live.outflow)], ['Flow', live.flow], ['Sensor', live.sensor],
  ];

  // Mode buttons and fault inject act at once (the gateway fills the other operation fields from the status).
  const modeMsg = h('div', { class: 'msg' });
  const showModeResult = (res) => {
    modeMsg.textContent = res.ok ? 'Applied' : `Rejected: ${res.text || res.code}`;
    modeMsg.className = `msg ${res.ok ? 'ok' : 'err'}`;
  };
  const modeButtons = MODES.map((m) => h('button', {
    class: 'mode-btn',
    onclick: async () => showModeResult(await store.request({ type: 'operation', tank: n, mode: m })),
  }, m));
  const fault = h('input', {
    type: 'checkbox',
    id: 'fault',
    onchange: async (e) => showModeResult(await store.request({ type: 'operation', tank: n, faultInject: e.target.checked })),
  });

  const opGroup = formGroup('Manual valve and demand', OP_FIELDS, {
    validate: (v) => validateOperation({ ...v, mode: modeValue(tankNow()?.mode) }),
    apply: (v) => store.request({ type: 'operation', tank: n, ...v }),
  });
  const setGroup = formGroup('Settings (persistent)', SETTINGS_FIELDS, {
    validate: validateSettings,
    apply: (v) => store.request({ type: 'settings', tank: n, settings: v }),
  });
  opGroup.revert = () => opGroup.fill(tankNow());
  setGroup.revert = () => setGroup.fill(tankNow()?.settings);

  const plcReject = h('div', { class: 'reject', hidden: true });
  const alarmBody = h('tbody');
  const noAlarms = h('p', { class: 'muted' }, 'No active or unacknowledged alarms.');
  const alarmMsg = h('span', { class: 'msg' });
  const showAlarmResult = (res) => {
    alarmMsg.textContent = res.ok ? 'Acknowledged' : `${res.code}: ${res.text}`;
    alarmMsg.className = `msg ${res.ok ? 'ok' : 'err'}`;
  };

  root.append(
    h('div', { class: 'title-row' }, h('h1', {}, `Tank ${n}`), select, trendLink),
    h('div', { class: 'detail' },
      h('section', { class: 'panel' }, h('h2', {}, 'Live'),
        h('dl', { class: 'live' }, liveRows.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]))),
      h('fieldset', { class: 'controls' },
        h('section', { class: 'panel' }, h('h2', {}, 'Mode'),
          h('div', { class: 'toolbar' }, modeButtons),
          h('label', { class: 'check' }, fault, ' Sensor-fault inject (simulation)'),
          modeMsg),
        opGroup.el),
      h('fieldset', { class: 'controls' }, setGroup.el),
      h('section', { class: 'panel' }, h('h2', {}, 'Last PLC request result'), plcReject),
      h('fieldset', { class: 'controls panel' }, h('h2', {}, 'Alarms'),
        h('table', { class: 'alarms' },
          h('thead', {}, h('tr', {}, h('th', {}, 'Alarm'), h('th', {}, 'Severity'), h('th', {}, 'State'),
            h('th', {}, 'Time raised'), h('th', {}, ''))),
          alarmBody),
        noAlarms, alarmMsg)));

  let alarmKey = null;
  function update() {
    const t = tankNow();
    if (!t) return;
    live.level.textContent = `${fmt(t.level)} %`;
    live.level.className = `big lvl-${t.sensorValid ? levelClass(t) : 'critical'}`;
    live.mode.textContent = t.mode;
    live.valve.textContent = `${fmt(t.valvePos)} / ${fmt(t.valveCmd)} %`;
    live.forced.hidden = !t.valveForced;
    live.demand.textContent = `${fmt(t.demand)} %`;
    live.outflow.hidden = !t.outflowInhibited;
    live.flow.textContent = `${FLOW_LABELS[t.flowTrend] ?? t.flowTrend} (${fmt(t.levelRate, 3)} %/s)`;
    live.sensor.textContent = t.sensorValid ? 'OK' : 'FAULT';
    modeButtons.forEach((b, i) => b.classList.toggle('active', MODES[i] === t.mode));
    if (document.activeElement !== fault) fault.checked = t.faultInject;
    opGroup.fill(t);
    setGroup.fill(t.settings);
    plcReject.hidden = false;
    plcReject.className = t.reject.code === 'None' ? 'reject ok' : 'reject err';
    plcReject.textContent = t.reject.code === 'None'
      ? (t.requestCounter > 0 ? 'Accepted' : 'No request since the PLC started')
      : `Rejected: ${t.reject.text} (${t.reject.code})`;

    const rows = alarmRows([t]);
    const key = JSON.stringify(rows);
    if (key !== alarmKey) {
      alarmKey = key;
      alarmBody.replaceChildren(...renderRows(rows, store, showAlarmResult, false));
      noAlarms.hidden = rows.length > 0;
    }
  }

  update();
  return {
    onEvent(type) {
      if (type === 'status' || type === 'connection') update();
    },
  };
}
