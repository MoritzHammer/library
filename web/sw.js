// Service Worker for Offline-PWA support (App Shell + Covers + Read-Only API Cache).
// Die Version setzt der Server aus dem Inhalt aller Web-Dateien ein (assets.rs), hier wird nichts von Hand gezählt.
// Er hängt sie auch an jede Adresse von .js und .css, hier in der Liste genauso wie in index.html und in import.
const VERSION = '__WEB_VERSION__';
const SHELLS = 'bibliothek-shell-';
const SHELL_CACHE = SHELLS + VERSION;
const DATA_CACHE = 'bibliothek-data-v83';
const COVER_CACHE = 'bibliothek-covers-v69';
// Stimme zum Vorlesen (rund 90 MB, keine Nutzerdaten). Bleibt über Updates erhalten; gleicher Name in audiobook-engine.js.
const SPEECH_CACHE = 'bibliothek-speech-v1';

const SHELL_URLS = [
  '/kit/css/tokens.css',
  '/kit/css/base.css',
  '/kit/css/components.css',
  '/kit/css/shell.css',
  '/kit/css/backgrounds.css',
  '/kit/css/sidebar.css',
  '/kit/css/charts.css',
  '/kit/css/shelf.css',
  '/kit/css/reader.css',
  '/kit/css/bunt.css',
  '/css/app.css',
  '/css/books.css',
  '/css/panels.css',
  '/css/tools.css',
  '/css/responsive.css',
  '/css/dashboard.css',
  '/css/insights.css',
  '/css/requests.css',
  '/css/reader.css',
  '/css/audiobook.css',
  '/css/circle.css',
  '/css/bunt.css',
  '/css/navigation.css',
  '/css/covers.css',
  '/css/spines.css',
  '/css/touch.css',
  '/css/utilities.css',
  '/css/share.css',
  '/kit/css/reader-page.css',
  '/kit/js/api.js',
  '/kit/js/backgrounds.js',
  '/kit/js/bg-patterns.js',
  '/kit/js/charts.js',
  '/kit/js/dom.js',
  '/kit/js/reader.js',
  '/kit/js/shapes.js',
  '/kit/js/shares.js',
  '/kit/js/shelf-film.js',
  '/kit/js/shelf-poster.js',
  '/kit/js/shelf-review.js',
  '/kit/js/shelf.js',
  '/kit/js/sidebar.js',
  '/kit/js/theme.js',
  '/kit/js/theme-boot.js',
  '/kit/js/ui.js',
  '/kit/fonts/big-shoulders-display-latin.woff2',
  '/kit/fonts/instrument-sans-italic-latin.woff2',
  '/kit/fonts/instrument-sans-latin.woff2',
  '/kit/fonts/instrument-serif-italic-latin.woff2',
  '/kit/fonts/instrument-serif-latin.woff2',
  '/js/api.js',
  '/js/brand.js',
  '/js/html.js',
  '/js/app-setup.js',
  '/js/demo-banner.js',
  '/js/app-state.js',
  '/js/book-manage-html.js',
  '/js/book-store.js',
  '/js/group-read-form.js',
  '/js/group-read-parts.js',
  '/js/offline-store.js',
  '/js/overview-html.js',
  '/js/quote-edit.js',
  '/js/quote-export.js',
  '/js/spine-art.js',
  '/js/spine-boards.js',
  '/js/stats-format.js',
  '/js/stats-sections.js',
  '/js/ui-books.js',
  '/js/widget-parts.js',
  '/js/ui.js',
  '/js/ui-sync.js',
  '/js/app.js',
  '/js/theme.js',
  '/js/add-book.js',
  '/js/book-detail.js',
  '/js/book-state.js',
  '/js/book-hero.js',
  '/js/book-overview.js',
  '/js/book-reading.js',
  '/js/book-quotes.js',
  '/js/book-manage.js',
  '/js/book-sync.js',
  '/js/book-modals.js',
  '/js/bookshelf-spines.js',
  '/js/circle.js',
  '/js/group-reads.js',
  '/js/dashboard.js',
  '/js/dates.js',
  '/js/discover.js',
  '/js/goals.js',
  '/js/fold.js',
  '/js/goal-list.js',
  '/js/book-picker.js',
  '/js/bulk-fields.js',
  '/js/merge-tool.js',
  '/js/names-tool.js',
  '/js/split-tool.js',
  '/js/storage-tool.js',
  '/js/tool-block.js',
  '/js/trash-tool.js',
  '/js/modals.js',
  '/js/series-modals.js',
  '/js/library-modals.js',
  '/js/notify-settings.js',
  '/js/offline-books.js',
  '/js/progress-sync.js',
  '/js/public.js',
  '/js/stats.js',
  '/js/stats-export.js',
  '/js/tierlist.js',
  '/js/diary.js',
  '/js/top-ten.js',
  '/js/top-ten-share.js',
  '/js/tools.js',
  '/js/quotes.js',
  '/js/quote-tools.js',
  '/js/share-dialog.js',
  '/js/shelf-sharing.js',
  '/js/quote-review.js',
  '/js/year-review.js',
  '/js/reader.js',
  '/js/audiobook.js',
  '/js/audiobook-engine.js',
  '/js/audiobook-maker.js',
  '/js/audiobook-player.js',
  '/js/audiobook-store.js',
  '/js/audiobook-text.js',
  '/js/audiobook-worker.js',
  '/js/reader-bars.js',
  '/js/reader-position.js',
  '/js/reader-text.js',
  '/js/fulltext-search.js',
  '/js/fulltext-admin.js',
  '/js/scanner.js',
  '/js/vendor/ean13-decoder.js',
  '/js/zip.js',
  '/js/booklists.js',
  '/js/link-collection.js',
  '/js/login.js',
  '/js/cover-badges.js',
  '/js/cover-boot.js',
  '/js/ui-boot.js',
  '/js/cover-placeholders.js',
  '/js/cover-prefs.js',
  '/js/cover-settings.js',
  '/js/global-search.js',
  '/js/nav-memory.js',
  '/js/onboarding.js',
  '/js/shortcuts.js',
  '/js/settings-pages.js',
  '/js/sidebar.js',
  '/js/more.js',
  '/js/search-page.js',
  '/js/tags.js',
  '/js/tour.js',
  '/js/ui-prefs.js',
  '/js/reading-time.js',
  '/js/works.js',
  '/js/user-menu.js',
  '/js/widgets.js',
  '/js/day-log.js',
  '/js/widget-embed.js',
  '/js/quick-access.js',
  '/js/reading-timer.js',
  '/manifest.webmanifest',
  '/favicon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
];

async function clearAuthCaches() {
  await Promise.all([
    caches.delete(DATA_CACHE),
    caches.delete(COVER_CACHE),
  ]);
}

function isAuthErrorStatus(status) {
  return status === 401 || status === 403;
}

async function load(url) {
  const resp = await fetch(url, { cache: 'no-cache', redirect: 'manual' }); // kit-ok: Service Worker
  if (!resp.ok) throw new Error(`${url}: Status ${resp.status}`);
  return resp;
}

/** Speichert eine Version ganz oder gar nicht: Aus dem Speicher startet die App, eine halbe Version wäre kaputt. */
async function fillShell() {
  const cache = await caches.open(SHELL_CACHE);
  // Die Seite kommt als Letztes hinein. Ist sie da, ist die Version vollständig.
  if (await cache.match('/app')) return;
  await Promise.all(SHELL_URLS.map(async (u) => cache.put(u, await load(u))));
  const page = await load('/app');
  // Während des Ladens kann der Server eine neue Version bekommen haben.
  if (!(await page.clone().text()).includes(VERSION)) throw new Error('Die Seite gehört nicht zu dieser Version.');
  await cache.put('/app', page);
}

/** Die Adresse eines Skripts trägt seine Version, darum passt auch ein Treffer aus der Version davor. */
async function storedShell(path) {
  const hit = await (await caches.open(SHELL_CACHE)).match(path);
  if (hit || !path.includes('?v=')) return hit;
  for (const key of await caches.keys()) {
    const old = key.startsWith(SHELLS) && await (await caches.open(key)).match(path);
    if (old) return old;
  }
  return undefined;
}

self.addEventListener('install', (event) => {
  event.waitUntil(fillShell().then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => {
        // Die Version davor bleibt: Eine noch offene Seite lädt daraus ihre restlichen Dateien.
        const before = keys.filter((k) => k.startsWith(SHELLS) && k !== SHELL_CACHE).pop();
        const valid = new Set([SHELL_CACHE, before, DATA_CACHE, COVER_CACHE, SPEECH_CACHE]);
        return Promise.all(keys.filter((k) => !valid.has(k)).map((k) => caches.delete(k)));
      })
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (event) => {
  if (!event.data) return;
  if (event.data.type === 'CLEAR_AUTH_CACHE') {
    event.waitUntil(clearAuthCaches());
  } else if (event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // 1. Covers & Fonts & Icons: Cache-First for instant offline viewing in bookstores/libraries.
  if (
    url.pathname.startsWith('/kit/fonts/')
    || url.pathname.startsWith('/icons/')
    || /^\/api\/(public\/)?(books\/[^/]+\/cover|covers\/[^/]+)/.test(url.pathname)
  ) {
    const isPrivateApi = url.pathname.startsWith('/api/') && !url.pathname.startsWith('/api/public/');
    const targetCache = url.pathname.startsWith('/api/') ? COVER_CACHE : SHELL_CACHE;
    event.respondWith(
      caches.open(targetCache).then(async (cache) => {
        const hit = await cache.match(req);
        if (hit) return hit;
        try {
          const resp = await fetch(req); // kit-ok: Service Worker
          if (isPrivateApi && isAuthErrorStatus(resp.status)) {
            await clearAuthCaches();
            return resp;
          }
          if (resp.ok) cache.put(req, resp.clone());
          return resp;
        } catch {
          return new Response('', { status: 503, statusText: 'Offline' });
        }
      }),
    );
    return;
  }

  // Dateien der Stimme: nur aus dem Speicher lesen, abgelegt werden sie von audiobook-engine.js.
  if (url.pathname.startsWith('/api/speech/')) {
    event.respondWith(
      caches.open(SPEECH_CACHE)
        .then((cache) => cache.match(url.pathname))
        .then((hit) => hit || fetch(req)), // kit-ok: Service Worker
    );
    return;
  }

  // 2. Read-only API JSON: Network-First with Offline Cache Fallback.
  if (url.pathname.startsWith('/api/')) {
    const isPublicApi = url.pathname.startsWith('/api/public/');
    const excluded = /^\/api\/books\/.*\/files\/.*\/(download|asset(\/|$))/.test(url.pathname)
      || url.pathname === '/api/admin/drops'
      || url.pathname.startsWith('/api/admin/drops/')
      || url.pathname.startsWith('/api/me/widget')
      || url.pathname.startsWith('/api/me/timer')
      || url.pathname === '/api/public/drops'
      || url.pathname.startsWith('/api/public/drops/');
    const cacheable = !excluded && [
      '/api/me',
      '/api/books',
      '/api/shelves',
      '/api/tags',
      '/api/quotes',
      '/api/stats',
      '/api/activity',
      '/api/goals',
      '/api/diary',
      '/api/top-ten',
      '/api/discover',
      '/api/public/',
    ].some((prefix) => url.pathname === prefix || url.pathname.startsWith(prefix));

    if (!cacheable) {
      if (excluded || url.pathname === '/api/circle/stream') return;
      event.respondWith(
        fetch(req).then(async (resp) => { // kit-ok: Service Worker
          if (!isPublicApi && isAuthErrorStatus(resp.status)) {
            await clearAuthCaches();
          }
          return resp;
        }),
      );
      return;
    }

    event.respondWith(
      caches.open(DATA_CACHE).then(async (cache) => {
        try {
          const resp = await fetch(req); // kit-ok: Service Worker
          if (!isPublicApi && isAuthErrorStatus(resp.status)) {
            await clearAuthCaches();
            return resp;
          }
          if (resp.ok) cache.put(req, resp.clone());
          return resp;
        } catch {
          const hit = await cache.match(req);
          if (hit) return hit;
          return new Response(
            JSON.stringify({ message: 'Offline: Daten sind noch nicht zwischengespeichert.' }),
            { status: 503, headers: { 'Content-Type': 'application/json; charset=utf-8' } },
          );
        }
      }),
    );
    return;
  }

  // 3. Dynamic SSR public pages (/u/*): Network-First without storing in SHELL_CACHE.
  if (url.pathname === '/u' || url.pathname.startsWith('/u/')) {
    event.respondWith(
      fetch(req).catch(async () => { // kit-ok: Service Worker
        if (req.mode === 'navigate') {
          const cache = await caches.open(SHELL_CACHE);
          const fallback = await cache.match('/app');
          if (fallback) return fallback;
        }
        return new Response('Offline', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
      }),
    );
    return;
  }

  // 4. Seite und Dateien der App: erst der Speicher, dann der Server. Neues holt der Browser nebenher, er prüft
  // sw.js bei jedem Öffnen. Die öffentliche Startseite „/“ und „/app?anmelden“ (Anmeldung am Proxy) kommen vom Server.
  const path = url.pathname + url.search;
  event.respondWith((async () => {
    const hit = await storedShell(path);
    if (hit) return hit;
    try {
      return await fetch(req); // kit-ok: Service Worker
    } catch {
      const page = await storedShell(path) || (req.mode === 'navigate' && await storedShell('/app'));
      return page || new Response('Offline', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    }
  })());
});
