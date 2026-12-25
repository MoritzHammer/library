// Startet, was jede App braucht: Theme, Banner für Offline und Sitzung, Service Worker.
import { $, html, render } from './dom.js';
import { initTheme } from './theme.js';

function banner(id, content, error = false) {
  if ($(`#${id}`)) return;
  const el = document.createElement('div');
  el.id = id;
  el.className = `banner ${error ? 'banner--error' : ''}`;
  el.setAttribute('role', error ? 'alert' : 'status');
  render(el, html`<div class="wrap">${content}</div>`);
  $('.site-header')?.after(el);
}

export function initShell() {
  initTheme();

  const offline = () => {
    if (navigator.onLine) $('#banner-offline')?.remove();
    else banner('banner-offline', html`<span>Offline. Du siehst gespeicherte Daten.</span>`);
  };
  addEventListener('online', offline);
  addEventListener('offline', offline);
  offline();

  addEventListener('kit:unauthorized', () => {
    banner('banner-session', html`<span>Deine Sitzung ist abgelaufen.</span><button type="button" class="btn" data-login>Neu anmelden</button>`, true);
    $('#banner-session [data-login]')?.addEventListener('click', () => location.reload());
  });

  if ('serviceWorker' in navigator && isSecureContext) {
    navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch((err) => console.warn('Service Worker:', err));
  }
}
