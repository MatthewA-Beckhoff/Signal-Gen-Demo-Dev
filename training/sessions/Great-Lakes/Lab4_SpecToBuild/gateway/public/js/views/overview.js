// Overview: one card per tank (SPEC 10). Cards are built once per tank count and updated in place.

import { FLOW_LABELS, fmt, h, levelClass, listedAlarms } from '../util.js';

const MARKERS = [['ll', 'LL'], ['l', 'L'], ['h', 'H'], ['hh', 'HH']];

function buildCard(n) {
  const fill = h('div', { class: 'fill' });
  const markers = Object.fromEntries(MARKERS.map(([key, label]) => [key, h('div', { class: 'marker' }, h('span', {}, label))]));
  const sp = h('div', { class: 'marker setpoint' }, h('span', {}, 'SP'));
  const el = {
    root: null,
    fill,
    markers,
    sp,
    mode: h('span', { class: 'mode' }),
    level: h('div', { class: 'level-value' }),
    valve: h('div'),
    forced: h('span', { class: 'forced', hidden: true }, 'FORCED CLOSED'),
    flow: h('div', { class: 'flow' }),
    alarm: h('div', { class: 'alarm-ind' }),
  };
  el.root = h('a', { class: 'card', href: `#/tank/${n}` },
    h('div', { class: 'card-head' }, h('strong', {}, `Tank ${n}`), el.mode),
    h('div', { class: 'card-body' },
      h('div', { class: 'bar' }, fill, ...Object.values(markers), sp),
      h('div', { class: 'readout' },
        el.level,
        h('div', { class: 'label' }, 'Valve actual / cmd'), el.valve, el.forced,
        el.flow,
        el.alarm)));
  return el;
}

function updateCard(el, t) {
  if (!t) return;
  const lvl = Math.min(100, Math.max(0, t.level));
  el.fill.style.height = `${lvl}%`;
  el.fill.className = `fill ${t.sensorValid ? levelClass(t) : 'critical'}`;
  for (const [key] of MARKERS) el.markers[key].style.bottom = `${t.settings.limits[key]}%`;
  el.sp.style.bottom = `${t.settings.setpoint}%`;
  el.mode.textContent = t.mode;
  el.mode.className = `mode mode-${t.mode.toLowerCase()}`;
  el.level.textContent = `${fmt(t.level)} %`;
  el.valve.textContent = `${fmt(t.valvePos)} / ${fmt(t.valveCmd)} %`;
  el.forced.hidden = !t.valveForced;
  el.flow.textContent = FLOW_LABELS[t.flowTrend] ?? t.flowTrend;
  const listed = listedAlarms(t);
  if (listed.length === 0) {
    el.alarm.className = 'alarm-ind none';
    el.alarm.textContent = 'No alarms';
  } else {
    el.alarm.className = `alarm-ind sev-${t.worstSeverity.toLowerCase()}${t.anyUnacked ? ' blink' : ''}`;
    el.alarm.textContent = `${listed.length} alarm${listed.length > 1 ? 's' : ''}${t.anyUnacked ? ' (unacked)' : ''}`;
  }
}

export function mount(root, store) {
  let count = -1;
  let cards = [];
  const grid = h('div', { class: 'grid' });
  root.append(h('h1', {}, 'Overview'), grid);

  function update() {
    if (count !== store.tankCount) {
      count = store.tankCount;
      cards = Array.from({ length: count }, (_, i) => buildCard(i + 1));
      grid.replaceChildren(...cards.map((c) => c.root));
      if (count === 0) grid.append(h('p', { class: 'muted' }, 'Waiting for the gateway…'));
    }
    cards.forEach((c, i) => updateCard(c, store.tanks[i]));
  }

  update();
  return {
    onEvent(type) {
      if (type === 'status' || type === 'connection') update();
    },
  };
}
