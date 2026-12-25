// Name im Header (T74, überarbeitet): Der Name-Button führt direkt zu den Kontoeinstellungen (onOpen aus app.js).

import { html, render } from '/kit/js/dom.js';
import { toast } from './ui.js';
import { syncModeButtons } from './theme.js';

// Abmelde-Knopf. Die Logik liegt in performLogout und wird von Seitenleiste und Profileinstellungen genutzt.
export function logoutButtonHtml(id) {
  return html`<button type="button" class="btn btn--danger btn--sm" id="${id}" title="Von der aktuellen Sitzung abmelden">Abmelden</button>`;
}

// Meldet ab: Login-Dienst (Authelia) mit Rücksprung auf die Startseite. Ohne Anmeldung (AUTH_MODE=none) nur ein Hinweis.
export function performLogout(me) {
  if (me?.auth_mode === 'none') {
    toast('Im Single-User-Modus (AUTH_MODE=none) ist keine Abmeldung erforderlich.', 'info');
    return;
  }
  const rd = encodeURIComponent(`${location.origin}/`);
  let target = me?.logout_url || '';
  if (target) {
    if (!/[?&]rd=/.test(target)) {
      target += (target.includes('?') ? '&' : '?') + `rd=${rd}`;
    }
  } else {
    // Auth-Host aus dem Domainnamen ableiten. Bei IP-Adressen oder kurzen Namen gilt der Pfad am eigenen Host.
    const host = location.hostname;
    const parts = host.split('.');
    const isIp = /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
    if (!isIp && parts.length >= 3) {
      target = `${location.protocol}//auth.${parts.slice(1).join('.')}/logout?rd=${rd}`;
    } else {
      target = `/authelia/logout?rd=${rd}`;
    }
  }
  window.location.assign(target);
}

// Gemeinsamer Tag/Nacht/Bunt-Umschalter (Seitenleiste und Profileinstellungen).
export function modeSegmentHtml(extraClass = '') {
  return html`
    <div class="mode-switch ${extraClass}" role="group" aria-label="Darstellung">
      <button type="button" data-theme="day" aria-pressed="false" title="Tag-Modus"><span class="mode-ico" aria-hidden="true">☀</span><span class="btn-lbl">Tag</span></button>
      <button type="button" data-theme="night" aria-pressed="false" title="Nacht-Modus"><span class="mode-ico" aria-hidden="true">☾</span><span class="btn-lbl">Nacht</span></button>
      <button type="button" data-theme="bunt" aria-pressed="false" title="Bauhaus-Bunt-Modus"><span class="mode-ico" aria-hidden="true">◈</span><span class="btn-lbl">Bunt</span></button>
    </div>`;
}

export function mountUserMenus(me) {
  const name = me?.display_name || me?.username || '';
  document.querySelectorAll('[data-user-menu-slot]').forEach((slot) => {
    render(slot, html`
      <button type="button" class="user-pill" data-um-open title="Kontoeinstellungen öffnen">
        <span class="user-avatar" data-um-initial aria-hidden="true">${initialOf(name)}</span>
        <span class="user-pill-name" data-um-name>${name}</span>
      </button>`);
    slot.hidden = false;
  });
  setUserMenuLabel(name);
  syncModeButtons();
}

// Erster Buchstabe des Namens für das Profilbild-Quadrat (Emoji und Umlaute bleiben ganz).
function initialOf(name) {
  const first = Array.from(String(name || '').trim())[0] || '?';
  return first.toLocaleUpperCase('de-DE');
}

export function setUserMenuLabel(label) {
  document.querySelectorAll('[data-um-name]').forEach((el) => { el.textContent = label || ''; });
  document.querySelectorAll('[data-um-initial]').forEach((el) => { el.textContent = initialOf(label); });
}

export function initUserMenus({ onOpen } = {}) {
  document.addEventListener('click', (e) => {
    const t = e.target instanceof Element ? e.target : null;
    if (t?.closest('[data-um-open]')) onOpen?.();
  });
}
