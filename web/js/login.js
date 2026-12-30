// Abgelaufene Anmeldung: Die App startet aus dem Speicher, der Proxy davor kann also nicht mehr von selbst umleiten.
// /app?anmelden liegt nie im Speicher, darum zeigt er dort seine Anmeldeseite.
let tried = new URLSearchParams(location.search).has('anmelden');
if (tried) history.replaceState(history.state, '', location.pathname + location.hash);

export function login() {
  location.assign(`/app?anmelden${location.hash}`);
}

/** Beim Start ohne Rückfrage zur Anmeldung, aber nur einmal, sonst dreht es sich im Kreis. */
export function loginOnce() {
  if (tried) return false;
  tried = true;
  login();
  return true;
}
