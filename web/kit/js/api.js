// Ein Weg zum Server: JSON, deutsche Fehlermeldungen, abgelaufene Sitzung als Ereignis.
// Ereignisse: 'kit:unauthorized' (Sitzung abgelaufen), 'kit:changed' (nach jeder erfolgreichen Änderung).
export class ApiError extends Error {
  constructor(message, status, data = {}) {
    super(message);
    this.status = status;
    this.data = data;
    /** true, wenn der Server nicht erreichbar war (Grundlage für Offline-Warteschlangen). */
    this.offline = status === 0;
  }
}

/** Meldung des Servers: `message`, sonst ein `error` mit Text (keine Kennung wie "not_found"). */
function messageOf(data) {
  if (typeof data?.message === 'string') return data.message;
  if (typeof data?.error === 'string' && /\s/.test(data.error)) return data.error;
  return null;
}

// Kommt vor der ersten Antwort schon „nicht angemeldet“, führt login.js gleich zur Anmeldung.
let answered = false;
const expired = () => dispatchEvent(new CustomEvent('kit:unauthorized', { detail: { start: !answered } }));

async function request(method, url, body, { signal, credentials = 'same-origin', cache, once } = {}) {
  // redirect manual: Eine abgelaufene Sitzung leitet auf die Anmeldeseite des Proxys um, das ist kein JSON.
  const opts = { method, signal, credentials, cache, redirect: 'manual', headers: {} };
  if (body instanceof FormData || body instanceof Blob) opts.body = body;
  else if (body !== undefined) { opts.body = JSON.stringify(body); opts.headers['Content-Type'] = 'application/json'; }

  // Kennung des Auftrags: Kommt er zweimal an, wirkt er nur einmal (siehe outbox.js).
  if (once) opts.headers['X-Kit-Once'] = once;

  let res;
  try {
    res = await fetch(url, opts);
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    throw new ApiError('Der Server ist gerade nicht erreichbar.', 0);
  }
  if (res.type === 'opaqueredirect') {
    expired();
    throw new ApiError('Sitzung abgelaufen. Bitte neu anmelden.', 401);
  }
  if (res.ok) answered = true;
  if (res.ok && method !== 'GET') dispatchEvent(new CustomEvent('kit:changed'));
  if (res.status === 204) return null;
  const isJson = (res.headers.get('content-type') || '').includes('application/json');
  const data = isJson ? await res.json().catch((err) => { if (err.name === 'AbortError') throw err; return null; }) : null;
  if (res.ok && isJson) return data;
  if (res.status === 401) expired();
  const fallback = {
    401: 'Sitzung abgelaufen. Bitte neu anmelden.',
    413: 'Die Datei ist zu groß.',
    502: 'Der Server antwortet gerade nicht.',
    504: 'Der Server hat zu lange gebraucht.',
  }[res.status] || (res.ok ? 'Unerwartete Antwort vom Server.' : `Anfrage fehlgeschlagen (Status ${res.status}).`);
  throw new ApiError(messageOf(data) || fallback, res.status, data || {});
}

// Vorgeladene GET-Antworten: Beim Berühren eines Tabs starten die Anfragen schon, der Wechsel findet sie fertig vor.
const warm = new Map();
const WARM_MS = 6000;
addEventListener('kit:changed', () => warm.clear());

function prefetch(urls) {
  const now = Date.now();
  for (const url of urls) {
    const hit = warm.get(url);
    if (hit && now - hit.at < WARM_MS) continue;
    const p = request('GET', url);
    p.catch(() => {});
    warm.set(url, { at: now, p });
  }
}

function take(url) {
  const hit = warm.get(url);
  if (!hit) return null;
  warm.delete(url);
  return Date.now() - hit.at < WARM_MS ? hit.p : null;
}

export const api = {
  prefetch,
  // Mit eigenen Optionen (z. B. signal) nie aus dem Vorrat bedienen.
  get: (url, opts) => (opts ? request('GET', url, undefined, opts) : take(url) || request('GET', url)),
  post: (url, body = {}, opts) => request('POST', url, body, opts),
  put: (url, body = {}, opts) => request('PUT', url, body, opts),
  /** del(url, { body, signal, once }): Manche Löschungen brauchen eine Bestätigung im Body. */
  del: (url, { body, ...opts } = {}) => request('DELETE', url, body, opts),
};
