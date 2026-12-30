// Abgelaufene Anmeldung: Die App startet aus dem Speicher, der Proxy davor kann also nicht mehr von selbst umleiten.
const MARK = 'anmelden';

/** Öffnet die App am Speicher vorbei. Der Proxy zeigt dann seine Anmeldeseite. */
export function login() {
  location.assign(`/?${MARK}${location.hash}`);
}

/**
 * Beim Start geht es ohne Rückfrage zur Anmeldung, aber nur einmal. Mitten in der Arbeit, oder wenn es
 * danach immer noch nicht klappt, entscheidet die App in onExpired, meist mit einem Hinweis und login().
 */
export function initLogin(onExpired) {
  let tried = new URLSearchParams(location.search).has(MARK);
  if (tried) history.replaceState(history.state, '', location.pathname + location.hash);
  addEventListener('kit:unauthorized', (e) => {
    if (tried || !e.detail?.start) { onExpired(); return; }
    tried = true;
    login();
  });
}
