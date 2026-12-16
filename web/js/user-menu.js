// Benutzer-Menü am Namen (T74): Profil- und Generelle Einstellungen, Darstellung und öffentliche Seite.
// Der Menü-Inhalt wird pro Slot (`data-user-menu-slot`) eingesetzt: Header (Desktop) und Mobil-Menü.

import { esc } from './ui.js';
import { syncModeButtons } from './bunt-mode.js';

let seq = 0;

// Gemeinsamer Tag/Nacht/Bunt-Umschalter, auch auf der Profileinstellungs-Seite verwendet.
export function modeSegmentHtml(extraClass = '') {
  return `
    <div class="mode-switch ${extraClass}" role="group" aria-label="Darstellung">
      <button type="button" data-mode-btn="day" aria-pressed="false" title="Tag-Modus"><span class="mode-ico" aria-hidden="true">☀</span><span class="btn-lbl">Tag</span></button>
      <button type="button" data-mode-btn="night" aria-pressed="false" title="Nacht-Modus"><span class="mode-ico" aria-hidden="true">☾</span><span class="btn-lbl">Nacht</span></button>
      <button type="button" data-mode-btn="bunt" aria-pressed="false" title="Bauhaus-Bunt-Modus"><span class="mode-ico" aria-hidden="true">◈</span><span class="btn-lbl">Bunt</span></button>
    </div>`;
}

function menuHtml(key, name, pubHref) {
  const pid = `um-panel-${key}-${++seq}`;
  return `
    <div class="user-menu" data-user-menu="${esc(key)}">
      <button type="button" class="user-pill" data-um-toggle aria-haspopup="menu" aria-expanded="false" aria-controls="${pid}" title="Profil und Einstellungen">
        <span class="user-pill-name" data-um-name>${esc(name)}</span>
        <span class="user-pill-caret" aria-hidden="true">▾</span>
      </button>
      <div class="user-menu-panel" id="${pid}" role="menu" aria-label="Profil und Einstellungen" hidden>
        <a role="menuitem" href="#/settings/profile" class="user-menu-item">Profileinstellungen</a>
        <a role="menuitem" href="#/settings/general" class="user-menu-item">Generelle Einstellungen</a>
        <div class="user-menu-group" role="group" aria-label="Darstellung">
          <span class="meta-label">Darstellung</span>
          ${modeSegmentHtml()}
        </div>
        <a role="menuitem" href="${esc(pubHref)}" target="_blank" rel="noopener" class="user-menu-item user-menu-item--ext">Öffentliche Seite <span aria-hidden="true">↗</span></a>
      </div>
    </div>`;
}

export function mountUserMenus(me) {
  const name = me?.display_name || me?.username || '';
  const pubHref = `/u/${encodeURIComponent(me?.username || '')}`;
  document.querySelectorAll('[data-user-menu-slot]').forEach((slot) => {
    slot.innerHTML = menuHtml(slot.dataset.userMenuSlot, name, pubHref);
    slot.hidden = false;
  });
  syncModeButtons();
}

export function setUserMenuLabel(label) {
  document.querySelectorAll('[data-um-name]').forEach((el) => { el.textContent = label || ''; });
}

function openMenu(wrap, focusFirst = false) {
  closeMenus(wrap);
  const toggle = wrap.querySelector('[data-um-toggle]');
  const panel = wrap.querySelector('[role="menu"]');
  if (!toggle || !panel) return;
  panel.hidden = false;
  toggle.setAttribute('aria-expanded', 'true');
  if (focusFirst) panel.querySelector('[role="menuitem"]')?.focus();
}

function closeMenus(except = null, restoreFocus = false) {
  document.querySelectorAll('[data-user-menu]').forEach((wrap) => {
    if (wrap === except) return;
    const panel = wrap.querySelector('[role="menu"]');
    if (!panel || panel.hidden) return;
    panel.hidden = true;
    const toggle = wrap.querySelector('[data-um-toggle]');
    toggle?.setAttribute('aria-expanded', 'false');
    if (restoreFocus && toggle) toggle.focus();
  });
}

export function initUserMenus() {
  document.addEventListener('click', (e) => {
    const t = e.target instanceof Element ? e.target : null;
    if (!t) return;
    const toggle = t.closest('[data-um-toggle]');
    if (toggle) {
      const wrap = toggle.closest('[data-user-menu]');
      if (toggle.getAttribute('aria-expanded') === 'true') closeMenus(null);
      else openMenu(wrap, false);
      return;
    }
    const item = t.closest('[role="menuitem"]');
    if (item && item.closest('[data-user-menu]')) {
      closeMenus(null);
      return;
    }
    if (!t.closest('[data-user-menu]')) closeMenus(null);
  });

  document.addEventListener('keydown', (e) => {
    const t = e.target instanceof Element ? e.target : null;
    const wrap = t?.closest('[data-user-menu]');
    if (!wrap) return;
    const panel = wrap.querySelector('[role="menu"]');
    if (!panel || panel.hidden) {
      if ((e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') && t.matches('[data-um-toggle]')) {
        e.preventDefault();
        openMenu(wrap, true);
      }
      return;
    }
    const items = [...panel.querySelectorAll('[role="menuitem"]')];
    const idx = items.indexOf(document.activeElement);
    if (e.key === 'Escape') {
      e.preventDefault();
      closeMenus(null, true);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      items[(idx + 1 + items.length) % items.length]?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      items[(idx - 1 + items.length) % items.length]?.focus();
    } else if (e.key === 'Home') {
      e.preventDefault();
      items[0]?.focus();
    } else if (e.key === 'End') {
      e.preventDefault();
      items[items.length - 1]?.focus();
    } else if (e.key === 'Tab') {
      closeMenus(null);
    }
  });
}
