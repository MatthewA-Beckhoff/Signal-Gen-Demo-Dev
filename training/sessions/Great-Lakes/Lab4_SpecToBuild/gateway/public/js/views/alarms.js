// Alarms: active or unacknowledged alarms of all tanks, critical first, then newest (PLAN 7.2).

import { ALARM_LABELS, STATE_LABELS, SEVERITY_RANK, h, listedAlarms, localTime } from '../util.js';

/** Rows over all tanks, sorted. */
export function alarmRows(tanks) {
  const rows = tanks.flatMap((t) => listedAlarms(t).map((a) => ({ tank: t.tank, ...a })));
  return rows.sort((a, b) => (SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity])
    || ((b.timeRaised ?? '').localeCompare(a.timeRaised ?? '')));
}

/** Rows for an alarm table with an Ack button per unacked alarm. */
export function renderRows(rows, store, onResult, withTank = true) {
  return rows.map((r) => {
    const unacked = r.state === 'ActiveUnacked' || r.state === 'ClearedUnacked';
    const ack = unacked
      ? h('button', {
        onclick: async () => onResult(await store.request({ type: 'ack', tank: r.tank, alarm: r.kind })),
      }, 'Ack')
      : '';
    return h('tr', { class: `sev-row-${r.severity.toLowerCase()}${unacked ? ' unacked' : ''}` },
      withTank ? h('td', {}, h('a', { href: `#/tank/${r.tank}` }, `Tank ${r.tank}`)) : null,
      h('td', {}, ALARM_LABELS[r.kind] ?? r.kind),
      h('td', {}, h('span', { class: `sev sev-${r.severity.toLowerCase()}` }, r.severity)),
      h('td', {}, STATE_LABELS[r.state] ?? r.state),
      h('td', {}, localTime(r.timeRaised)),
      h('td', {}, ack));
  });
}

export function mount(root, store) {
  const tbody = h('tbody');
  const msg = h('span', { class: 'msg' });
  const showResult = (res) => {
    msg.textContent = res.ok ? 'Acknowledged' : `${res.code}: ${res.text}`;
    msg.className = `msg ${res.ok ? 'ok' : 'err'}`;
  };
  const ackAll = h('button', { onclick: async () => showResult(await store.request({ type: 'ackAll' })) }, 'Ack all');
  const empty = h('p', { class: 'muted' }, 'No active or unacknowledged alarms.');
  root.append(
    h('h1', {}, 'Alarms'),
    h('fieldset', { class: 'controls plain' },
      h('div', { class: 'toolbar' }, ackAll, msg),
      h('table', { class: 'alarms' },
        h('thead', {}, h('tr', {},
          h('th', {}, 'Tank'), h('th', {}, 'Alarm'), h('th', {}, 'Severity'), h('th', {}, 'State'),
          h('th', {}, 'Time raised'), h('th', {}, ''))),
        tbody)),
    empty);

  let lastKey = null;
  function update() {
    const rows = alarmRows(store.tanks);
    const key = JSON.stringify(rows);
    if (key === lastKey) return;   // rebuild only on change, so a click is never lost to a re-render
    lastKey = key;
    tbody.replaceChildren(...renderRows(rows, store, showResult));
    empty.hidden = rows.length > 0;
  }
  update();
  return {
    onEvent(type) {
      if (type === 'status' || type === 'connection') update();
    },
  };
}
