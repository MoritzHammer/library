// Startet, was jede App braucht: Theme, Sperre, Startbild, Banner für Offline und Sitzung, Service Worker.
import { $, html, render } from './dom.js';
import { initLock } from './lock.js';
import { initLogin, login } from './login.js';
import { initSplash } from './splash.js';
import { initTheme } from './theme.js';

/** Streifen unter der Kopfzeile, je id einmal. */
export function banner(id, content, error = false) {
  if ($(`#${id}`)) return;
  const el = document.createElement('div');
  el.id = id;
  el.className = `banner ${error ? 'banner--error' : ''}`;
  el.setAttribute('role', error ? 'alert' : 'status');
  render(el, html`<div class="wrap">${content}</div>`);
  $('.site-header')?.after(el);
}

/** Markiert das Suchfeld, wenn die Suche offen ist. Sonst false. */
export function focusSearch() {
  if (!/^#\/suche(\?|$)/.test(location.hash)) return false;
  const input = $('#view-root input[type="search"]');
  input?.focus();
  input?.select();
  return Boolean(input);
}

/**
 * Doppeltipp auf die Lupe: Der erste Tipp öffnet die Suche, der zweite wählt das Feld aus.
 * Das geschieht direkt im Tipp, sonst öffnet das iPhone die Tastatur nicht.
 */
export function initSearchTap() {
  document.addEventListener('click', (e) => {
    if (e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (e.target.closest?.('a[href="#/suche"]') && focusSearch()) e.preventDefault();
  });
}

export function initShell() {
  initTheme();
  initSearchTap();
  initLock();
  initSplash();

  const offline = () => {
    if (navigator.onLine) $('#banner-offline')?.remove();
    else banner('banner-offline', html`<span>Offline. Du siehst gespeicherte Daten.</span>`);
  };
  addEventListener('online', offline);
  addEventListener('offline', offline);
  offline();

  initLogin(() => {
    banner('banner-session', html`<span>Deine Sitzung ist abgelaufen.</span><button type="button" class="btn" data-login>Neu anmelden</button>`, true);
    $('#banner-session [data-login]')?.addEventListener('click', login);
  });

  if ('serviceWorker' in navigator && isSecureContext) {
    navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch((err) => console.warn('Service Worker:', err));
    // Ein Knopf in einer Benachrichtigung hat etwas geändert.
    navigator.serviceWorker.addEventListener('message', (e) => { if (e.data === 'kit:changed') dispatchEvent(new CustomEvent('kit:changed')); });
  }
}
