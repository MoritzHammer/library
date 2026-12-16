// Darstellung Tag / Nacht / Bunt. Alle Umschalter tragen `data-mode-btn` (Event-Delegation),
// dadurch funktionieren Header-Menü, mobiles Menü und Profileinstellungen gleich.
const STORAGE_KEY = 'lib_bunt_mode';

function readSavedBuntMode() {
  try {
    return localStorage.getItem(STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function writeSavedBuntMode(enabled) {
  try {
    localStorage.setItem(STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    // Speicherzugriff im privaten Modus ignorieren
  }
}

// Setzt aria-pressed aller Darstellungs-Umschalter aus dem Zustand der Body-Klassen.
export function syncModeButtons() {
  const body = document.body;
  const current = body.classList.contains('is-bunt')
    ? 'bunt'
    : (body.classList.contains('is-night') ? 'night' : 'day');
  document.querySelectorAll('[data-mode-btn]').forEach((btn) => {
    btn.setAttribute('aria-pressed', String(btn.dataset.modeBtn === current));
  });
}

export function applyBuntMode(enabled, persist = true) {
  const active = Boolean(enabled);
  document.body.classList.toggle('is-bunt', active);
  syncModeButtons();
  if (persist) writeSavedBuntMode(active);
}

export function initBuntMode() {
  applyBuntMode(readSavedBuntMode(), false);
  document.addEventListener('click', (e) => {
    const btn = e.target instanceof Element ? e.target.closest('[data-mode-btn]') : null;
    if (!btn) return;
    if (btn.dataset.modeBtn === 'bunt') {
      applyBuntMode(!document.body.classList.contains('is-bunt'), true);
    } else {
      // Tag und Nacht beenden den Bunt-Modus.
      applyBuntMode(false, true);
    }
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initBuntMode, { once: true });
} else {
  initBuntMode();
}
