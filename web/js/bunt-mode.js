const STORAGE_KEY = 'lib_bunt_mode';
const BUNT_BTN_IDS = ['btn-bunt', 'btn-bunt-mob'];
const THEME_RESET_BTN_IDS = ['btn-day', 'btn-day-mob', 'btn-night', 'btn-night-mob'];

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

function syncBuntButtons(enabled) {
  const pressed = String(Boolean(enabled));
  for (const id of BUNT_BTN_IDS) {
    const btn = document.getElementById(id);
    if (btn) btn.setAttribute('aria-pressed', pressed);
  }
}

export function applyBuntMode(enabled, persist = true) {
  const active = Boolean(enabled);
  document.body.classList.toggle('is-bunt', active);
  syncBuntButtons(active);
  if (persist) writeSavedBuntMode(active);
}

export function initBuntMode() {
  applyBuntMode(readSavedBuntMode(), false);

  for (const id of BUNT_BTN_IDS) {
    document.getElementById(id)?.addEventListener('click', () => {
      const next = !document.body.classList.contains('is-bunt');
      applyBuntMode(next, true);
    });
  }

  for (const id of THEME_RESET_BTN_IDS) {
    document.getElementById(id)?.addEventListener('click', () => {
      applyBuntMode(false, true);
    });
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initBuntMode, { once: true });
} else {
  initBuntMode();
}
