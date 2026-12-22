// Trend: level, setpoint and valve % of one tank over the last 10 min on a canvas (PLAN 7.2).
// Full history from the gateway on open, then live points.

import { h } from '../util.js';

const SERIES = [
  { key: 'level', label: 'Level %', color: '#1e88e5', dash: [] },
  { key: 'setpoint', label: 'Setpoint %', color: '#2e7d32', dash: [6, 4] },
  { key: 'valvePos', label: 'Valve %', color: '#ef6c00', dash: [] },
];
const PAD = { left: 48, right: 16, top: 16, bottom: 36 };
const Y_STEP = 20;          // % per grid line
const GAP_FACTOR = 2.5;     // a step longer than this many periods breaks the line

export function mount(root, store, n) {
  const cfg = store.hello?.config ?? { trendPeriodMs: 500, trendSeconds: 600, trendCapacity: 1200 };
  const windowMs = cfg.trendSeconds * 1000;
  let samples = [];

  const select = h('select', { onchange: (e) => { location.hash = `#/trend/${e.target.value}`; } });
  for (let i = 1; i <= store.tankCount; i += 1) select.append(h('option', { value: i, selected: i === n }, `Tank ${i}`));
  const canvas = h('canvas', { class: 'trend' });
  const info = h('span', { class: 'muted' });
  const legend = h('div', { class: 'legend' }, SERIES.map((s) => h('span', {},
    h('i', { style: { borderColor: s.color, borderStyle: s.dash.length ? 'dashed' : 'solid' } }), s.label)));
  root.append(
    h('div', { class: 'title-row' }, h('h1', {}, 'Trend'), select, h('a', { href: `#/tank/${n}` }, `Tank ${n} detail`)),
    h('section', { class: 'panel' }, legend, h('div', { class: 'canvas-wrap' }, canvas), info));

  function draw() {
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth;
    const hgt = canvas.clientHeight;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(hgt * dpr);
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, hgt);
    const pw = w - PAD.left - PAD.right;
    const ph = hgt - PAD.top - PAD.bottom;
    const tEnd = samples.length ? samples.at(-1).t : Date.now();
    const tStart = tEnd - windowMs;
    const x = (t) => PAD.left + ((t - tStart) / windowMs) * pw;
    const y = (v) => PAD.top + (1 - Math.min(100, Math.max(0, v)) / 100) * ph;

    ctx.font = '12px system-ui, sans-serif';
    ctx.strokeStyle = '#ddd';
    ctx.fillStyle = '#555';
    ctx.lineWidth = 1;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let v = 0; v <= 100; v += Y_STEP) {
      ctx.beginPath();
      ctx.moveTo(PAD.left, y(v));
      ctx.lineTo(PAD.left + pw, y(v));
      ctx.stroke();
      ctx.fillText(`${v} %`, PAD.left - 6, y(v));
    }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    const minutes = cfg.trendSeconds / 60;
    for (let m = 0; m <= minutes; m += 1) {
      const t = tStart + m * 60000;
      ctx.beginPath();
      ctx.moveTo(x(t), PAD.top);
      ctx.lineTo(x(t), PAD.top + ph);
      ctx.stroke();
      ctx.fillText(m === minutes ? 'now' : `−${minutes - m} min`, x(t), PAD.top + ph + 6);
    }

    const maxStep = cfg.trendPeriodMs * GAP_FACTOR;
    for (const s of SERIES) {
      ctx.strokeStyle = s.color;
      ctx.setLineDash(s.dash);
      ctx.lineWidth = 2;
      ctx.beginPath();
      let prevT = null;
      for (const p of samples) {
        if (p.t < tStart) continue;
        if (prevT === null || p.t - prevT > maxStep) ctx.moveTo(x(p.t), y(p[s.key]));
        else ctx.lineTo(x(p.t), y(p[s.key]));
        prevT = p.t;
      }
      ctx.stroke();
    }
    ctx.setLineDash([]);
    const span = samples.length > 1 ? (samples.at(-1).t - samples[0].t) / 1000 : 0;
    info.textContent = `${samples.length} samples (${(span / 60).toFixed(1)} min), one every ${cfg.trendPeriodMs} ms`;
  }

  const onResize = () => draw();
  window.addEventListener('resize', onResize);
  store.send({ type: 'trendRequest', tank: n });
  draw();

  return {
    onEvent(type, m) {
      if (type === 'trend' && m.tank === n) {
        samples = m.samples;
        draw();
      } else if (type === 'trendPoint') {
        const p = m.tanks[n - 1];
        if (!p) return;
        samples.push(p);
        while (samples.length > cfg.trendCapacity || (samples.length && samples[0].t < p.t - windowMs)) samples.shift();
        draw();
      } else if (type === 'connection' && store.online) {
        store.send({ type: 'trendRequest', tank: n });   // refill after a reconnect
      }
    },
    unmount() {
      window.removeEventListener('resize', onResize);
    },
  };
}
