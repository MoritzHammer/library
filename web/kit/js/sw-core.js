// Kern des Service Workers. Die App ruft in /sw.js kitServiceWorker({ version, shell, apiCache }) auf.
// version und shell setzt der Server aus dem Inhalt aller Web-Dateien ein, nichts wird von Hand gezählt.
// push: true, wenn die App das Feature `notify` nutzt.
// API-Antworten werden nur gespeichert, wenn ihr Pfad ausdrücklich in apiCache steht.
/* exported kitServiceWorker */
function kitServiceWorker({ version, shell, apiCache = [], push = false, icon = '/icons/icon-192.png' }) {
  const SHELLS = 'kit-shell-';
  const SHELL = SHELLS + version;
  const DATA = 'kit-data';
  const OWNER = '/__kit_owner';

  async function load(url) {
    const resp = await fetch(url, { cache: 'no-cache', redirect: 'manual' });
    if (!resp.ok) throw new Error(`${url}: Status ${resp.status}`);
    return resp;
  }

  /** Speichert eine Version ganz oder gar nicht: Aus dem Speicher startet die App, eine halbe Version wäre kaputt. */
  async function fill() {
    const cache = await caches.open(SHELL);
    // Die Seite kommt als Letztes hinein. Ist sie da, ist die Version vollständig.
    if (!shell.includes('/') || await cache.match('/')) return;
    await Promise.all(shell.filter((u) => u !== '/').map(async (u) => cache.put(u, await load(u))));
    const page = await load('/');
    // Ohne Anmeldung kann unter / eine andere Seite liegen, und während des Ladens kann eine neue Version kommen.
    if (!(await page.clone().text()).includes(version)) throw new Error('Die Seite gehört nicht zu dieser Version.');
    await cache.put('/', page);
  }

  self.addEventListener('install', (event) => {
    event.waitUntil(fill().then(() => self.skipWaiting()));
  });
  self.addEventListener('activate', (event) => {
    // Die Version davor bleibt: Eine noch offene Seite lädt daraus ihre restlichen Dateien.
    event.waitUntil(caches.keys().then((keys) => {
      const before = keys.filter((k) => k.startsWith(SHELLS) && k !== SHELL).pop();
      return Promise.all(keys.filter((k) => ![SHELL, DATA, before].includes(k)).map((k) => caches.delete(k)));
    }).then(() => self.clients.claim()));
  });

  const offline = () => new Response(JSON.stringify({ message: 'Offline: Diese Daten sind nicht gespeichert.' }), { status: 503, headers: { 'Content-Type': 'application/json; charset=utf-8' } });

  /** Leert den Datenspeicher bei abgelaufener Sitzung und bei Nutzerwechsel. */
  async function guard(resp) {
    if (resp.type === 'opaqueredirect' || resp.status === 401 || resp.status === 403) { await caches.delete(DATA); return; }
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

  /** Die Adresse eines Skripts trägt seine Version, darum passt auch ein Treffer aus der Version davor. */
  async function stored(path) {
    const hit = await (await caches.open(SHELL)).match(path);
    if (hit || !path.includes('?v=')) return hit;
    for (const key of await caches.keys()) {
      const old = key.startsWith(SHELLS) && await (await caches.open(key)).match(path);
      if (old) return old;
    }
    return undefined;
  }

  async function handleShell(req, url) {
    // Erst der Speicher, dann der Server. Neues holt der Browser nebenher: Er prüft sw.js bei jedem Öffnen.
    // /?anmelden (login.js) liegt nie im Speicher, so kommt die Anmeldeseite des Proxys durch.
    const hit = await stored(url.pathname + url.search);
    if (hit) return hit;
    try {
      return await fetch(req);
    } catch (err) {
      const page = req.mode === 'navigate' && await stored('/');
      if (page) return page;
      throw err;
    }
  }

  self.addEventListener('fetch', (event) => {
    const url = new URL(event.request.url);
    if (url.origin !== self.location.origin) return;
    if (url.pathname.startsWith('/api/')) event.respondWith(handleApi(event.request, url));
    else if (event.request.method === 'GET') event.respondWith(handleShell(event.request, url));
  });

  if (!push) return;
  self.addEventListener('push', (event) => {
    // Ohne sichtbare Meldung entzieht der Browser die Erlaubnis, darum auch bei unlesbarem Inhalt eine zeigen.
    let msg = {};
    try { msg = event.data.json(); } catch { /* bleibt leer */ }
    const buttons = msg.buttons || [];
    event.waitUntil(self.registration.showNotification(msg.title || 'Neue Nachricht', {
      body: msg.body || '', icon, tag: msg.tag || undefined, lang: 'de',
      data: { url: msg.url || '/', paths: buttons.map((b) => b.path) },
      actions: buttons.map((b, i) => ({ action: String(i), title: b.label })),
    }));
  });

  /** Der Knopf ist ein Link zum einmaligen Gebrauch. Er wirkt auch, wenn die Sitzung abgelaufen ist. */
  async function press(path) {
    let ok = false;
    try { ok = (await fetch(path, { method: 'POST', redirect: 'manual' })).ok; } catch { /* offline */ }
    if (!ok) await self.registration.showNotification('Das hat nicht geklappt', { body: 'Bitte öffne die App und erledige es dort.', icon, lang: 'de', data: { url: '/', paths: [] } });
    for (const client of await self.clients.matchAll()) client.postMessage('kit:changed');
  }

  async function openApp(target) {
    const url = new URL(target, self.location.origin);
    if (url.origin !== self.location.origin) return;
    const [client] = await self.clients.matchAll({ type: 'window' });
    if (!client) { await self.clients.openWindow(url); return; }
    await client.focus();
    if (client.url !== url.href) await client.navigate(url);
  }

  self.addEventListener('notificationclick', (event) => {
    const { url, paths } = event.notification.data;
    event.notification.close();
    const path = event.action && paths[Number(event.action)];
    event.waitUntil(path ? press(path) : openApp(url));
  });
}
