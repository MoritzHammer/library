// Kern des Service Workers. Die App ruft in /sw.js kitServiceWorker({ version, shell, apiCache }) auf.
// version und shell setzt der Server aus dem Inhalt aller Web-Dateien ein, nichts wird von Hand gezählt.
// API-Antworten werden nur gespeichert, wenn ihr Pfad ausdrücklich in apiCache steht.
/* exported kitServiceWorker */
function kitServiceWorker({ version, shell, apiCache = [] }) {
  const SHELL = `kit-shell-${version}`;
  const DATA = 'kit-data';
  const OWNER = '/__kit_owner';
  const files = new Set(shell);

  self.addEventListener('install', (event) => {
    // addAll scheitert als Ganzes: lieber die alte Version behalten als eine halbe neue.
    event.waitUntil(caches.open(SHELL)
      .then((c) => c.addAll(shell.map((u) => new Request(u, { cache: 'no-cache' }))))
      .then(() => self.skipWaiting()));
  });
  self.addEventListener('activate', (event) => {
    event.waitUntil(caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== SHELL && k !== DATA).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()));
  });

  const offline = () => new Response(JSON.stringify({ message: 'Offline: Diese Daten sind nicht gespeichert.' }), { status: 503, headers: { 'Content-Type': 'application/json; charset=utf-8' } });

  /** Leert den Datenspeicher bei abgelaufener Sitzung und bei Nutzerwechsel. */
  async function guard(resp) {
    if (resp.status === 401 || resp.status === 403) { await caches.delete(DATA); return; }
    const user = resp.headers.get('X-Kit-User');
    if (!user) return;
    const cache = await caches.open(DATA);
    const known = await cache.match(OWNER);
    if (known && (await known.text()) === user) return;
    await caches.delete(DATA);
    await (await caches.open(DATA)).put(OWNER, new Response(user));
  }

  async function handleApi(req, url) {
    const allowed = req.method === 'GET' && apiCache.includes(url.pathname);
    let resp;
    try {
      resp = await fetch(req);
    } catch (err) {
      if (!allowed) { if (req.method === 'GET') return offline(); throw err; }
      return (await (await caches.open(DATA)).match(req)) || offline();
    }
    await guard(resp);
    if (allowed && resp.ok && !resp.redirected) await (await caches.open(DATA)).put(req, resp.clone());
    return resp;
  }

  async function handleShell(req, url) {
    // Dateien und Seite kommen immer frisch vom Server, der Speicher ist nur für offline.
    try {
      return await fetch(req);
    } catch (err) {
      const cache = await caches.open(SHELL);
      const path = url.pathname + url.search;
      const hit = files.has(path) && await cache.match(path);
      if (hit) return hit;
      if (req.mode === 'navigate') return cache.match('/');
      throw err;
    }
  }

  self.addEventListener('fetch', (event) => {
    const url = new URL(event.request.url);
    if (url.origin !== self.location.origin) return;
    if (url.pathname.startsWith('/api/')) event.respondWith(handleApi(event.request, url));
    else if (event.request.method === 'GET') event.respondWith(handleShell(event.request, url));
  });
}
