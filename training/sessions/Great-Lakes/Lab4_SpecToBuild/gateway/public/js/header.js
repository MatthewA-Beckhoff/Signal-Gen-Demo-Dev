// Header logo: the user-supplied file (SVG, then PNG); if neither loads, the text "BECKHOFF" (SPEC 10).
// The <img> is only inserted after it has loaded, so a broken image is never shown.

import { h } from './util.js';

const LOGO_SOURCES = ['img/beckhoff-logo.svg', 'img/beckhoff-logo.png'];

export function initLogo(slot) {
  const tryNext = (i) => {
    if (i >= LOGO_SOURCES.length) {
      slot.replaceChildren(h('span', { class: 'logo-text' }, 'BECKHOFF'));
      return;
    }
    const img = new Image();
    img.alt = 'Beckhoff';
    img.className = 'logo-img';
    img.onload = () => slot.replaceChildren(img);
    img.onerror = () => tryNext(i + 1);
    img.src = LOGO_SOURCES[i];
  };
  tryNext(0);
}

/** Connection badge: gateway (WebSocket) and PLC state. */
export function setBadge(badge, wsOpen, plcConnected) {
  let text = 'PLC connected';
  let cls = 'badge ok';
  if (!wsOpen) {
    text = 'Gateway offline';
    cls = 'badge off';
  } else if (!plcConnected) {
    text = 'PLC disconnected';
    cls = 'badge off';
  }
  badge.textContent = text;
  badge.className = cls;
}
