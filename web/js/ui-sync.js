// Geräteübergreifende Synchronisation von UI-Einstellungen über /api/me/settings.
// Schreibt lokal sofort in localStorage (für schnellen Boot vor dem ersten Paint)
// und speichert Änderungen entprellt am Server.

import { api } from './api.js';

let pendingPatch = {};
let saveTimer = 0;
let hydrating = false;

export function saveUiPref(patch) {
  if (hydrating || !patch || typeof patch !== 'object') return;
  pendingPatch = { ...pendingPatch, ...patch };
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const payload = pendingPatch;
    pendingPatch = {};
    api.updateMySettings({ ui_prefs: payload }).catch(() => {});
  }, 350);
}

function setLS(key, value) {
  try {
    if (value == null) localStorage.removeItem(key);
    else localStorage.setItem(key, String(value));
  } catch {
    // Speicher gesperrt.
  }
}

export function applyServerUiPrefs(uiPrefs, hooks = {}) {
  if (!uiPrefs || typeof uiPrefs !== 'object') return false;
  hydrating = true;
  let changed = false;
  try {
    if (uiPrefs.booksDisplay === 'spines' || uiPrefs.booksDisplay === 'cover') {
      const cur = localStorage.getItem('bib_books_display');
      if (cur !== uiPrefs.booksDisplay) {
        setLS('bib_books_display', uiPrefs.booksDisplay);
        changed = true;
      }
    }
    if (typeof uiPrefs.spineDeco === 'boolean') {
      const next = uiPrefs.spineDeco ? '1' : '0';
      if (localStorage.getItem('bib_spine_deco') !== next) {
        setLS('bib_spine_deco', next);
        changed = true;
      }
    }
    if (Array.isArray(uiPrefs.spineBoardOrder)) {
      const next = JSON.stringify(uiPrefs.spineBoardOrder.filter((x) => typeof x === 'string'));
      if (localStorage.getItem('bib_spine_board_order') !== next) {
        setLS('bib_spine_board_order', next);
        changed = true;
      }
    }
    if (Array.isArray(uiPrefs.spineCollapsed)) {
      const next = JSON.stringify(uiPrefs.spineCollapsed.filter((x) => typeof x === 'string'));
      if (localStorage.getItem('bib_spine_collapsed') !== next) {
        setLS('bib_spine_collapsed', next);
        changed = true;
      }
    }
    if (uiPrefs.coverPrefs && typeof uiPrefs.coverPrefs === 'object') {
      const next = JSON.stringify(uiPrefs.coverPrefs);
      if (localStorage.getItem('bib_cover_prefs') !== next) {
        setLS('bib_cover_prefs', next);
        hooks.onCoverPrefs?.();
        changed = true;
      }
    }
    if (uiPrefs.uiPrefs && typeof uiPrefs.uiPrefs === 'object') {
      const next = JSON.stringify(uiPrefs.uiPrefs);
      if (localStorage.getItem('bib_ui_prefs') !== next) {
        setLS('bib_ui_prefs', next);
        hooks.onUiPrefs?.();
        changed = true;
      }
    }
    if (uiPrefs.theme === 'day' || uiPrefs.theme === 'night') {
      if (localStorage.getItem('mh_theme') !== uiPrefs.theme) {
        setLS('mh_theme', uiPrefs.theme);
        hooks.onTheme?.(uiPrefs.theme === 'night');
        changed = true;
      }
    }
    if (uiPrefs.readerPrefs && typeof uiPrefs.readerPrefs === 'object') {
      const rp = uiPrefs.readerPrefs;
      if (rp.fs != null) setLS('mh_reader_fs', String(rp.fs));
      if (rp.ff) setLS('mh_reader_ff', String(rp.ff));
      if (rp.lh) setLS('mh_reader_lh', String(rp.lh));
      if (rp.w) setLS('mh_reader_w', String(rp.w));
    }
  } catch {
    // Ignorieren, falls localStorage blockiert ist.
  } finally {
    hydrating = false;
  }
  return changed;
}
