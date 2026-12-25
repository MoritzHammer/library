// Offline-Bücher: Speicherort je Nutzer und Zugriff auf den Daten-Speicher des Browsers.

export const DEFAULT_DATA_CACHE = 'bibliothek-data-v53';
const ACTIVE_USER_KEY = 'mh_offline_active_user_v1';
const STORAGE_PREFIX = 'mh_offline_books_v1:';

export function normalizeUsername(username) {
  return typeof username === 'string' ? username.trim() : '';
}

export function storageKeyFor(username) {
  return `${STORAGE_PREFIX}${username}`;
}

export function readStoredActiveUser() {
  try {
    return normalizeUsername(localStorage.getItem(ACTIVE_USER_KEY) || '');
  } catch {
    return '';
  }
}

export function writeStoredActiveUser(username) {
  try {
    if (username) localStorage.setItem(ACTIVE_USER_KEY, username);
    else localStorage.removeItem(ACTIVE_USER_KEY);
  } catch {
    // Ignorieren, falls localStorage gesperrt ist.
  }
}

export function readUserBookMap(username) {
  const user = normalizeUsername(username);
  if (!user) return {};
  try {
    const raw = localStorage.getItem(storageKeyFor(user));
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const cleaned = {};
    for (const [id, entry] of Object.entries(parsed)) {
      if (!entry || typeof entry !== 'object') continue;
      if (normalizeUsername(entry.username) && normalizeUsername(entry.username) !== user) continue;
      cleaned[id] = {
        bookId: String(entry.bookId || id),
        fileId: String(entry.fileId || ''),
        title: String(entry.title || 'Unbekanntes Buch'),
        bytes: Number.isFinite(Number(entry.bytes)) && Number(entry.bytes) >= 0 ? Number(entry.bytes) : 0,
        chapterCount: Number.isFinite(Number(entry.chapterCount)) && Number(entry.chapterCount) >= 0
          ? Number(entry.chapterCount)
          : 0,
        assetCount: Number.isFinite(Number(entry.assetCount)) && Number(entry.assetCount) >= 0
          ? Number(entry.assetCount)
          : 0,
        username: user,
        urls: Array.isArray(entry.urls) ? entry.urls.filter((u) => typeof u === 'string') : [],
        savedAt: typeof entry.savedAt === 'string' ? entry.savedAt : '',
      };
    }
    return cleaned;
  } catch {
    return {};
  }
}

export function writeUserBookMap(username, map) {
  const user = normalizeUsername(username);
  if (!user) return false;
  const key = storageKeyFor(user);
  const entries = Object.entries(map || {});
  if (entries.length === 0) {
    localStorage.removeItem(key);
    return true;
  }
  localStorage.setItem(key, JSON.stringify(map));
  return true;
}

export async function listDataCacheNames() {
  if (typeof caches === 'undefined') return [];
  try {
    const keys = await caches.keys();
    const dataCaches = keys.filter((k) => /^bibliothek-data-v\d+$/.test(k));
    dataCaches.sort((a, b) => {
      const va = Number(a.replace('bibliothek-data-v', '')) || 0;
      const vb = Number(b.replace('bibliothek-data-v', '')) || 0;
      return vb - va;
    });
    return dataCaches;
  } catch {
    return [];
  }
}

async function resolveDataCacheName() {
  const dataCaches = await listDataCacheNames();
  return dataCaches[0] || DEFAULT_DATA_CACHE;
}

export async function openDataCache() {
  if (typeof caches === 'undefined') {
    throw new Error('Offline-Speicher (Cache-API) wird von diesem Browser nicht unterstützt.');
  }
  const name = await resolveDataCacheName();
  return caches.open(name);
}

export async function deleteUrlsFromDataCaches(urls) {
  if (typeof caches === 'undefined' || !urls || !urls.length) return;
  const names = await listDataCacheNames();
  if (!names.includes(DEFAULT_DATA_CACHE)) names.push(DEFAULT_DATA_CACHE);
  await Promise.allSettled(
    names.map(async (name) => {
      const cache = await caches.open(name);
      await Promise.allSettled(urls.map((u) => cache.delete(u)));
    }),
  );
}

export function collectEntryUrls(entry) {
  const urls = new Set(Array.isArray(entry?.urls) ? entry.urls : []);
  if (entry?.bookId && entry?.fileId) {
    const b = encodeURIComponent(entry.bookId);
    const f = encodeURIComponent(entry.fileId);
    urls.add(`/api/books/${b}/files/${f}/toc`);
    const count = Number(entry.chapterCount) || 0;
    for (let i = 0; i < count; i += 1) {
      urls.add(`/api/books/${b}/files/${f}/chapter/${i}`);
    }
  }
  return [...urls];
}
