// Building tab, left side: 15 floors, four shafts with moving cars, hall call buttons.
import {
  CARS, FLOORS, PENTHOUSE, EVIL_FLOOR, CAR_LETTERS, floorLabel, floorRowLabel, carLetter,
  modeText, doorText, dirArrow, dirWord, fmtEta, num, h, setText, setAttr, setClass, setHidden, setVar,
} from './format.js';
import { catIcon, mirrorIcon, flames } from './theme.js';

const MAX_EXTRAPOLATION_S = 0.15; // status comes every 100 ms; never guess further ahead than this

export function createBuilding(root, ctx) {
  const floors = [];            // index 1..15
  const cars = [];              // index 0..3
  const rows = h('div', { class: 'b-rows' });
  const overlay = h('div', { class: 'b-cars' });

  // Top row is PH, bottom row is floor 1.
  for (let f = FLOORS; f >= 1; f--) {
    const label = h('span', { class: 'b-label', text: floorRowLabel(f) });
    const up = f < PENTHOUSE ? hallButton(f, 'up') : null;
    const down = f > 1 ? hallButton(f, 'down') : null;
    const waiting = h('span', { class: 'b-waiting', hidden: true });
    const halls = h('span', { class: 'b-hall' }, up?.el ?? h('span', { class: 'hall-gap' }), down?.el ?? h('span', { class: 'hall-gap' }), waiting);
    const shafts = h('span', { class: 'b-shafts' });
    const row = h('div', { class: `b-row${f === EVIL_FLOOR ? ' b-row-13' : ''}`, 'data-floor': String(f) }, label, halls, shafts);
    if (f === EVIL_FLOOR) {
      // Hidden by CSS unless the PLC says the theme is active.
      shafts.append(h('span', { class: 'deco13', 'aria-hidden': 'true' }, flames(11), catIcon(), mirrorIcon()));
    }
    floors[f] = { up, down, waiting };
    rows.append(row);
  }

  for (let i = 0; i < CARS; i++) {
    const door = h('span', { class: 'door-win' }, h('span', { class: 'door door-l' }), h('span', { class: 'door door-r' }));
    const lantern = h('span', { class: 'lantern', 'aria-hidden': 'true' });
    const letter = h('b', { class: 'car-letter', text: CAR_LETTERS[i] });
    const arrow = h('span', { class: 'car-arrow', 'aria-hidden': 'true' });
    const floor = h('span', { class: 'car-floor' });
    const sub = h('span', { class: 'car-sub' });
    const el = h('button', { type: 'button', class: 'car', 'aria-pressed': 'false', onclick: () => ctx.select(i + 1) },
      door, lantern, h('span', { class: 'car-info' }, h('span', { class: 'car-top' }, letter, arrow, floor), sub));
    cars.push({ el, lantern, arrow, floor, sub });
    overlay.append(h('div', { class: 'b-shaft' }, el));
  }

  const head = h('div', { class: 'b-head', 'aria-hidden': 'true' },
    h('span', { class: 'b-label' }), h('span', { class: 'b-hall' }),
    h('span', { class: 'b-shafts' }, ...CAR_LETTERS.map((l) => h('span', { class: 'b-shaft-name', text: `Car ${l}` }))));
  root.append(head, h('div', { class: 'b-body' }, rows, overlay));

  function hallButton(floor, dir) {
    const arrowChar = dir === 'up' ? '▲' : '▼';
    const who = h('span', { class: 'hall-who' });
    const el = h('button', {
      type: 'button', class: `hall hall-${dir}`, 'aria-pressed': 'false',
      'aria-label': `Floor ${floorLabel(floor)}, call ${dir}`,
      onclick: () => ctx.send('hallCall', { floor, direction: dir }),
    }, h('span', { class: 'hall-arrow', 'aria-hidden': 'true', text: arrowChar }), who);
    return { el, who };
  }

  function updateHall(btn, call, dir, floor) {
    const lit = !!call?.bActive;
    setClass(btn.el, 'lit', lit);
    setAttr(btn.el, 'aria-pressed', String(lit));
    const assigned = lit && call.nCar > 0 ? `${carLetter(call.nCar)} ${fmtEta(call.fEta)}`.trim() : '';
    setText(btn.who, assigned);
    const eta = lit && call.nCar > 0 && fmtEta(call.fEta) ? `, about ${fmtEta(call.fEta).slice(0, -1)} seconds` : '';
    setAttr(btn.el, 'aria-label', `Floor ${floorLabel(floor)}, call ${dir}${lit && call.nCar > 0 ? `, car ${carLetter(call.nCar)}` : ''}${eta}`);
  }

  /** Called when a status arrives, or with null when the data is no longer live. */
  function update(status) {
    for (let f = 1; f <= FLOORS; f++) {
      const info = status?.aFloors?.[f - 1];
      const fl = floors[f];
      if (fl.up) updateHall(fl.up, info?.stUp, 'up', f);
      if (fl.down) updateHall(fl.down, info?.stDown, 'down', f);
      const w = num(info?.nWaiting);
      setText(fl.waiting, w > 0 ? `${w} waiting` : '');
      setHidden(fl.waiting, w <= 0);
    }
    for (let i = 0; i < CARS; i++) {
      const c = status?.aCars?.[i];
      const v = cars[i];
      if (!c) { setText(v.floor, ''); setText(v.arrow, ''); setText(v.sub, ''); continue; }
      setText(v.floor, floorLabel(c.nFloor));
      setText(v.arrow, dirArrow(c.eDirection));
      setClass(v.arrow, 'moving', Math.abs(num(c.fVelocity)) > 0.05);
      setText(v.lantern, c.eLantern > 0 ? '▲' : c.eLantern < 0 ? '▼' : '');
      setClass(v.lantern, 'lit', c.eLantern !== 0);
      const sub = c.eMode !== 0 ? modeText(c.eMode)
        : Math.abs(num(c.fVelocity)) > 0.05 ? 'Moving'
          : c.eDoor !== 0 ? doorText(c.eDoor)
            : c.bIdle ? 'Idle' : 'Waiting';
      setText(v.sub, sub);
      setVar(v.el, '--open', String(Math.round(num(c.fDoorOpening) * 100) / 100));
      setClass(v.el, 'mode-fault', c.eMode === 5);
      setClass(v.el, 'mode-fire', c.eMode === 4);
      setClass(v.el, 'mode-oos', c.eMode === 1 || c.eMode === 2);
      setClass(v.el, 'mode-overload', c.eMode === 3);
      setClass(v.el, 'dim', ctx.dim[i]);
      setAttr(v.el, 'aria-label', `Car ${CAR_LETTERS[i]}, floor ${floorLabel(c.nFloor)}, ${sub.toLowerCase()}${c.eDirection ? `, ${dirWord(c.eDirection)}` : ''}. Select`);
    }
    for (let i = 0; i < CARS; i++) {
      setAttr(cars[i].el, 'aria-pressed', String(ctx.selected === i + 1));
      setClass(cars[i].el, 'selected', ctx.selected === i + 1);
    }
  }

  /** Every animation frame: moves the cars smoothly between the 10 Hz status updates. */
  function frame(status, receivedAt, now) {
    if (!status) return;
    const dt = Math.min(MAX_EXTRAPOLATION_S, Math.max(0, (now - receivedAt) / 1000));
    const fh = num(status.stParameters?.fFloorHeight, 3.2) || 3.2;
    for (let i = 0; i < CARS; i++) {
      const c = status.aCars[i];
      const y = Math.min(FLOORS - 1, Math.max(0, (num(c.fPosition) + num(c.fVelocity) * dt) / fh));
      setVar(cars[i].el, '--y', y.toFixed(3));
    }
  }

  return { update, frame };
}
