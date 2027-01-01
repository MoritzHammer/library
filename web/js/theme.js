// Darstellung Tag, Nacht und Bunt. Umschalten, Merken und die Klassen an <html> übernimmt das Kit (/kit/js/theme.js).
// Hier steht, was nur die Bibliothek braucht: Favicon, Abgleich mit dem Server und die Anzeige ohne eigene Wahl.
import { getTheme, initTheme as initKitTheme, isBunt, setBunt, setTheme, syncThemeButtons } from '/kit/js/theme.js';
import { syncFavicon } from './brand.js';
import { saveUiPref } from './ui-sync.js';

export const isNight = () => document.documentElement.classList.contains('is-night');

// Die Bibliothek hat keinen Knopf „System“. Ohne eigene Wahl zeigt der Umschalter, was gerade zu sehen ist.
export function syncModeButtons() {
  const chosen = getTheme();
  syncThemeButtons(chosen === 'system' ? (isNight() ? 'night' : 'day') : chosen);
}

/** Wert vom Server übernehmen. Bunt gilt nur auf diesem Gerät und bleibt deshalb an. */
export function applyServerTheme(night) {
  const bunt = isBunt();
  setTheme(night ? 'night' : 'day');
  if (bunt) setBunt(true);
}

export function initTheme() {
  addEventListener('kit:theme', () => {
    syncFavicon(isNight());
    syncModeButtons();
  });
  initKitTheme();
  document.addEventListener('click', (e) => {
    const btn = e.target instanceof Element ? e.target.closest('button[data-theme]') : null;
    if (btn && btn.dataset.theme !== 'bunt' && !document.documentElement.hasAttribute('data-guest')) saveUiPref({ theme: btn.dataset.theme });
  });
}
