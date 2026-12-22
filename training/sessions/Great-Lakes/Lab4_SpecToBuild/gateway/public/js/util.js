// Small DOM and formatting helpers shared by the views.

/** Create an element: h('div', { class: 'x', onclick: fn }, child, 'text', ...). */
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c === undefined || c === null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export function fmt(v, digits = 1) {
  return typeof v === 'number' && Number.isFinite(v) ? v.toFixed(digits) : '–';
}

export function getPath(obj, path) {
  return path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

export function setPath(obj, path, value) {
  const keys = path.split('.');
  const last = keys.pop();
  const target = keys.reduce((o, k) => (o[k] ??= {}), obj);
  target[last] = value;
}

const CRITICAL_KINDS = ['HH', 'LL', 'SensorFault'];
const WARNING_KINDS = ['H', 'L', 'Deviation'];

/** Level bar colour class (SPEC 10): critical (HH, LL, sensor fault) / warning (H, L, deviation) / normal. */
export function levelClass(tank) {
  const raised = tank.alarms.filter((a) => a.raised).map((a) => a.kind);
  if (raised.some((k) => CRITICAL_KINDS.includes(k))) return 'critical';
  if (raised.some((k) => WARNING_KINDS.includes(k))) return 'warning';
  return 'normal';
}

export const ALARM_LABELS = Object.freeze({
  HH: 'High-high', H: 'High', L: 'Low', LL: 'Low-low', Deviation: 'Deviation', SensorFault: 'Sensor fault',
});

export const STATE_LABELS = Object.freeze({
  Inactive: 'Inactive', ActiveUnacked: 'Active, unacked', ActiveAcked: 'Active, acked', ClearedUnacked: 'Cleared, unacked',
});

export const SEVERITY_RANK = Object.freeze({ None: 0, Warning: 1, Critical: 2 });

/** Alarms shown in lists: everything not Inactive (active or still unacked). */
export const listedAlarms = (tank) => tank.alarms.filter((a) => a.state !== 'Inactive');

export function localTime(iso) {
  return iso ? new Date(iso).toLocaleString() : '–';
}

export const FLOW_LABELS = Object.freeze({ Filling: '▲ filling', Draining: '▼ draining', Stable: '● stable' });
