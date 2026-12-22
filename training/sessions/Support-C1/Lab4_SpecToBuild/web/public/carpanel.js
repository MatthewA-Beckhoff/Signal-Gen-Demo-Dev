// Building tab, right side: the selected car's panel. Buttons light only from PLC status.
import {
  CARS, FLOORS, PENTHOUSE, EVIL_FLOOR, CAR_LETTERS, floorLabel, modeText, stateText, doorText, dirArrow, dirWord,
  refusalText, prankText, num, h, setText, setAttr, setClass, setHidden, setVar,
} from './format.js';
import { catIcon } from './theme.js';

const REPEAT_MS = 500; // the bridge advances the alive counter on each repeat; the PLC lets go 2 s after the last one

const MODE_MESSAGE = {
  1: 'Out of service.',
  2: 'Moving slowly to the nearest floor after a fault reset.',
  3: 'Overloaded. Remove some weight. Doors stay open.',
  4: 'Fire recall. Calls are not accepted.',
  5: 'Car fault. Waiting for the operator.',
};

export function createCarPanel(root, ctx) {
  // --- selector ---
  const selectButtons = CAR_LETTERS.map((l, i) => h('button', {
    type: 'button', class: 'cp-car', 'aria-pressed': 'false', text: `Car ${l}`, onclick: () => ctx.select(i + 1),
  }));
  const selector = h('div', { class: 'cp-select', role: 'group', 'aria-label': 'Choose car' }, ...selectButtons);

  // --- display ---
  const dispFloor = h('span', { class: 'cp-floor' });
  const dispArrow = h('span', { class: 'cp-arrow', 'aria-hidden': 'true' });
  const dispState = h('span', { class: 'cp-state' });
  const dispMode = h('span', { class: 'cp-mode' });
  const display = h('div', { class: 'cp-display', role: 'group', 'aria-label': 'Car display' },
    dispFloor, dispArrow, h('span', { class: 'cp-state-box' }, dispState, dispMode));

  // --- floor buttons: PH at the top, 3 per row ---
  const floorButtons = [];
  const grid = h('div', { class: 'cp-floors', role: 'group', 'aria-label': 'Floor buttons' });
  for (let f = FLOORS; f >= 1; f--) {
    const sub = h('span', { class: 'fb-sub' });
    const el = h('button', {
      type: 'button', class: `fb${f === EVIL_FLOOR ? ' fb-13' : ''}`, 'aria-pressed': 'false',
      'aria-label': `Floor ${floorLabel(f)}`,
      onclick: () => ctx.send('carCall', { car: ctx.selected, floor: f }),
    }, h('span', { class: 'fb-num', text: floorLabel(f) }), sub);
    if (f === EVIL_FLOOR) el.append(h('span', { class: 'deco13', 'aria-hidden': 'true' }, catIcon()));
    floorButtons[f] = { el, sub };
    grid.append(el);
  }

  // --- door and credential buttons ---
  const openBtn = h('button', { type: 'button', class: 'ctl ctl-open', 'aria-pressed': 'false' },
    h('span', { class: 'ctl-main', text: 'Door open' }), h('span', { class: 'ctl-sub', text: 'Press and hold' }));
  const closeBtn = h('button', { type: 'button', class: 'ctl ctl-close', 'aria-pressed': 'false', onclick: () => ctx.send('doorClose', { car: ctx.selected }) },
    h('span', { class: 'ctl-main', text: 'Door close' }), h('span', { class: 'ctl-sub' }));
  const credSub = h('span', { class: 'ctl-sub', text: 'Show to the reader' });
  const credBtn = h('button', { type: 'button', class: 'ctl ctl-cred', 'aria-pressed': 'false', onclick: () => ctx.send('credential', { car: ctx.selected }) },
    h('span', { class: 'ctl-main', text: 'Credential' }), credSub);
  const controls = h('div', { class: 'cp-controls' }, openBtn, closeBtn, credBtn);

  // --- load, indicators, messages ---
  const loadText = h('span', { class: 'load-text' });
  const loadFill = h('div', { class: 'bar-fill' });
  const loadBar = h('div', { class: 'bar', role: 'meter', 'aria-label': 'Load', 'aria-valuemin': '0', 'aria-valuemax': '100' }, loadFill);
  const buzzer = h('span', { class: 'chip', text: 'Buzzer off' });
  const blocked = h('span', { class: 'chip', text: 'Doors clear' });
  const passengers = h('span', { class: 'chip', text: 'Passengers 0' });
  const message = h('p', { class: 'cp-message', role: 'status', 'aria-live': 'polite' });
  const prank = h('p', { class: 'cp-prank', 'aria-hidden': 'true', hidden: true });

  root.append(selector, display, h('div', { class: 'cp-main' }, grid, controls),
    h('div', { class: 'cp-load' }, h('span', { class: 'cp-label', text: 'Load' }), loadBar, loadText),
    h('div', { class: 'cp-chips' }, buzzer, blocked, passengers), message, prank);

  // --- held open button: pointer and keyboard, released on every way of letting go ---
  let holding = 0;
  let repeat = null;
  function press() {
    if (holding || !ctx.isLive()) return;
    holding = ctx.selected;
    ctx.send('doorOpen', { car: holding, held: true });
    repeat = setInterval(() => ctx.send('doorOpen', { car: holding, held: true }, { quiet: true }), REPEAT_MS);
    setClass(openBtn, 'pressing', true);
  }
  function release() {
    if (!holding) return;
    clearInterval(repeat);
    ctx.send('doorOpen', { car: holding, held: false }, { quiet: true });
    holding = 0;
    setClass(openBtn, 'pressing', false);
  }
  const isHoldKey = (e) => e.key === ' ' || e.key === 'Enter';
  openBtn.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    openBtn.setPointerCapture(e.pointerId);
    press();
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) openBtn.addEventListener(type, release);
  openBtn.addEventListener('keydown', (e) => { if (isHoldKey(e)) { e.preventDefault(); if (!e.repeat) press(); } });
  openBtn.addEventListener('keyup', (e) => { if (isHoldKey(e)) { e.preventDefault(); release(); } });
  openBtn.addEventListener('blur', release);
  openBtn.addEventListener('contextmenu', (e) => e.preventDefault());
  window.addEventListener('blur', release);
  document.addEventListener('visibilitychange', () => { if (document.hidden) release(); });

  function update(status) {
    const i = ctx.selected - 1;
    const c = status?.aCars?.[i];
    const letter = CAR_LETTERS[i];
    for (let k = 0; k < CARS; k++) {
      setAttr(selectButtons[k], 'aria-pressed', String(k === i));
      setClass(selectButtons[k], 'selected', k === i);
    }
    setAttr(root, 'aria-label', `Selected car ${letter}`);
    setClass(root, 'dim', !!c && ctx.dim[i]);
    if (!c) {
      setText(dispFloor, '-'); setText(dispArrow, ''); setText(dispState, ''); setText(dispMode, '');
      setText(message, ''); setHidden(prank, true);
      for (let f = 1; f <= FLOORS; f++) { setClass(floorButtons[f].el, 'lit', false); setAttr(floorButtons[f].el, 'aria-pressed', 'false'); }
      return;
    }

    setText(dispFloor, floorLabel(c.nFloor));
    setText(dispArrow, dirArrow(c.eDirection));
    setText(dispState, `${stateText(c.eState)}, doors ${doorText(c.eDoor).toLowerCase()}`);
    setText(dispMode, modeText(c.eMode));
    setAttr(display, 'aria-label', `Car ${letter} display: floor ${floorLabel(c.nFloor)}${c.eDirection ? `, ${dirWord(c.eDirection)}` : ''}`);
    setClass(dispMode, 'warn', c.eMode !== 0);

    const authorized = num(c.fAuthorized) > 0;
    const refusedFloor = c.eCallRefusal ? c.nRefusedFloor : 0;
    for (let f = 1; f <= FLOORS; f++) {
      const b = floorButtons[f];
      const lit = !!c.abCalls?.[f - 1];
      setClass(b.el, 'lit', lit);
      setAttr(b.el, 'aria-pressed', String(lit));
      setClass(b.el, 'refused', refusedFloor === f);
      let sub = '';
      if (f === 2 && !status.bPoolOpen) sub = 'Closed';
      else if (f === PENTHOUSE) sub = authorized ? 'Unlocked' : 'Locked';
      setText(b.sub, sub);
      setAttr(b.el, 'aria-label', `Floor ${floorLabel(f)}${sub ? `, ${sub.toLowerCase()}` : ''}`);
    }

    setClass(openBtn, 'lit', !!c.bOpenLit);
    setAttr(openBtn, 'aria-pressed', String(!!c.bOpenLit));
    setClass(closeBtn, 'lit', !!c.bCloseLit);
    setAttr(closeBtn, 'aria-pressed', String(!!c.bCloseLit));
    setText(closeBtn.lastChild, c.eDoorRefusal ? 'Ignored' : '');
    setClass(closeBtn, 'refused', !!c.eDoorRefusal);
    setClass(credBtn, 'lit', authorized);
    setAttr(credBtn, 'aria-pressed', String(authorized));
    setText(credSub, authorized ? `Penthouse unlocked, ${Math.ceil(c.fAuthorized)} s left` : 'Show to the reader');

    const share = num(c.fLoadShare);
    const pct = Math.round(share * 100);
    setText(loadText, `${Math.round(num(c.fLoad))} kg, ${pct} %`);
    setVar(loadFill, '--w', `${Math.min(100, Math.max(0, pct))}%`);
    setClass(loadFill, 'over', share > 1);
    setClass(loadFill, 'high', share > (status.stParameters?.fBypassLoad ?? 0.8));
    setAttr(loadBar, 'aria-valuenow', String(Math.min(100, pct)));
    setAttr(loadBar, 'aria-valuetext', `${Math.round(num(c.fLoad))} kilograms, ${pct} percent`);

    setText(buzzer, c.bBuzzer ? 'Buzzer ON' : 'Buzzer off');
    setClass(buzzer, 'alert', !!c.bBuzzer);
    setText(blocked, c.bObstructed ? 'Doors blocked' : 'Doors clear');
    setClass(blocked, 'alert', !!c.bObstructed);
    setText(passengers, `Passengers ${num(c.nPassengers)}`);

    // One sentence at a time: a refusal beats the standing message of the mode.
    let text = '';
    if (c.eCallRefusal) text = `Floor ${floorLabel(c.nRefusedFloor)}: ${refusalText(c.eCallRefusal)}`;
    else if (c.eDoorRefusal) text = `Close button: ${refusalText(c.eDoorRefusal)}`;
    else if (c.eMode && MODE_MESSAGE[c.eMode]) text = MODE_MESSAGE[c.eMode];
    setText(message, text);
    setClass(message, 'refusal', !!(c.eCallRefusal || c.eDoorRefusal));

    // Floor 13 only: shown while the PLC says the theme is active (not in fire recall, not switched off).
    const spooky = status.bTheme && num(c.nPrank) > 0 ? prankText(c.nPrank) : '';
    setText(prank, spooky);
    setHidden(prank, !spooky);
  }

  /** Lets go of the door button, for example when the data is no longer live or another car is selected. */
  const releaseHold = release;
  return { update, releaseHold };
}
