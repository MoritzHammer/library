// Wer ist angemeldet? Eine Quelle für Kopfzeile, „Mehr“ und Einstellungen.
// GET /api/me liefert { username, display_name, auth_mode, is_admin, version, logout_url }, im Kit über account_routes.
import { api } from './api.js';
import { html, render } from './dom.js';

let me = null;
addEventListener('kit:changed', () => { me = null; });

/** Gemerkt bis zur nächsten Änderung, damit der Wechsel zwischen Einstellungsseiten nicht flackert. */
export function getMe() {
  if (!me) {
    const mine = api.get('/api/me');
    me = mine;
    mine.catch(() => { if (me === mine) me = null; });
  }
  return me;
}

export const nameOf = (user) => user?.display_name || user?.username || '';
export const hasLogin = (user) => Boolean(user) && user.auth_mode !== 'none';

/** Adresse zum Abmelden: LOGOUT_URL des Servers, sonst auth.<Domain> wie bei Authelia üblich. */
export function logoutUrl(user, { protocol, hostname, origin } = location) {
  const back = `rd=${encodeURIComponent(`${origin}/`)}`;
  const base = user?.logout_url;
  if (base) return /[?&]rd=/.test(base) ? base : `${base}${base.includes('?') ? '&' : '?'}${back}`;
  const parts = hostname.split('.');
  const isIp = /^[\d.]+$/.test(hostname) || hostname.includes(':');
  return !isIp && parts.length >= 3 ? `${protocol}//auth.${parts.slice(1).join('.')}/logout?${back}` : `/authelia/logout?${back}`;
}

/** Füllt <a class="user-pill only-desktop" href="#/settings/konto" data-tab="settings" data-user-pill hidden>. */
export async function mountUserPill() {
  const pills = document.querySelectorAll('[data-user-pill]');
  const user = await getMe().catch(() => null);
  const name = nameOf(user) || 'Konto';
  for (const pill of pills) {
    render(pill, html`<span class="user-pill-initial" aria-hidden="true">${[...name][0].toLocaleUpperCase('de-DE')}</span><span class="user-pill-name">${name}</span>`);
    pill.title = 'Konto und Einstellungen';
    pill.hidden = false;
  }
}
