// Service Worker for Offline-PWA support (App Shell + Covers + Read-Only API Cache).
const SHELL_CACHE = 'bibliothek-shell-v35';
const DATA_CACHE = 'bibliothek-data-v35';
const COVER_CACHE = 'bibliothek-covers-v35';

const SHELL_URLS = [
  '/app',
  '/',
  '/css/style.css',
  '/js/api.js',
  '/js/brand.js',
  '/js/ui.js',
  '/js/app.js',
  '/js/add-book.js',
  '/js/book-detail.js',
  '/js/circle.js',
  '/js/dashboard.js',
  '/js/dates.js',
  '/js/discover.js',
  '/js/goals.js',
  '/js/modals.js',
  '/js/progress-sync.js',
  '/js/public.js',
  '/js/stats.js',
  '/js/tools.js',
  '/js/quotes.js',
  '/js/reader.js',
  '/js/scanner.js',
  '/js/zip.js',
  '/manifest.webmanifest',
  '/favicon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE)
      .then((cache) => Promise.allSettled(SHELL_URLS.map((u) => cache.add(u))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  const valid = new Set([SHELL_CACHE, DATA_CACHE, COVER_CACHE]);
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => !valid.has(k)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // 1. Covers & Fonts & Icons: Cache-First for instant offline viewing in bookstores/libraries.
  if (
    url.pathname.startsWith('/fonts/')
    || url.pathname.startsWith('/icons/')
    || /^\/api\/(public\/)?(books\/[^/]+\/cover|covers\/[^/]+)/.test(url.pathname)
  ) {
    const targetCache = url.pathname.startsWith('/api/') ? COVER_CACHE : SHELL_CACHE;
    event.respondWith(
      caches.open(targetCache).then(async (cache) => {
        const hit = await cache.match(req);
        if (hit) return hit;
        try {
          const resp = await fetch(req);
          if (resp.ok) cache.put(req, resp.clone());
          return resp;
        } catch {
          return new Response('', { status: 503, statusText: 'Offline' });
        }
      }),
    );
    return;
  }

  // 2. Read-only API JSON: Network-First with Offline Cache Fallback.
  if (url.pathname.startsWith('/api/')) {
    const cacheable = [
      '/api/me',
      '/api/books',
      '/api/shelves',
      '/api/quotes',
      '/api/stats',
      '/api/public/',
    ].some((prefix) => url.pathname === prefix || url.pathname.startsWith(prefix));
    if (!cacheable) return;

    event.respondWith(
      caches.open(DATA_CACHE).then(async (cache) => {
        try {
          const resp = await fetch(req);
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

  // 3. App Shell & Navigation: Network-First with Cache Fallback so fresh deploys load immediately.
  event.respondWith(
    caches.open(SHELL_CACHE).then(async (cache) => {
      try {
        const resp = await fetch(req);
        if (resp.ok) cache.put(req, resp.clone());
        return resp;
      } catch {
        const hit = await cache.match(req);
        if (hit) return hit;
        if (req.mode === 'navigate') {
          const fallback = await cache.match('/app') || await cache.match('/');
          if (fallback) return fallback;
        }
        return new Response('Offline', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
      }
    }),
  );
});
