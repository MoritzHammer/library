// Offline-Verwaltung für vollständige EPUB-Bücher (T18).
// Speichert TOC, Kapitel und eingebettete Assets über die bestehende PWA-Cache-API
// (passend zu web/sw.js) und trennt Metadaten pro Nutzer in localStorage.

import { api } from './api.js';

const DEFAULT_DATA_CACHE = 'bibliothek-data-v53';
const ACTIVE_USER_KEY = 'mh_offline_active_user_v1';
const STORAGE_PREFIX = 'mh_offline_books_v1:';
const OFFLINE_SOFT_WARN_BYTES = 100 * 1024 * 1024;
const OFFLINE_MAX_BYTES = 250 * 1024 * 1024;
const ALLOWED_OFFLINE_IMAGE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/gif',
  'image/webp',
  'image/avif',
  'image/bmp',
  'image/x-icon',
]);

let currentUsername = '';
const inFlightDownloads = new Map();

function normalizeUsername(username) {
  return typeof username === 'string' ? username.trim() : '';
}

function storageKeyFor(username) {
  return `${STORAGE_PREFIX}${username}`;
}

function readStoredActiveUser() {
  try {
    return normalizeUsername(localStorage.getItem(ACTIVE_USER_KEY) || '');
  } catch {
    return '';
  }
}

function writeStoredActiveUser(username) {
  try {
    if (username) localStorage.setItem(ACTIVE_USER_KEY, username);
    else localStorage.removeItem(ACTIVE_USER_KEY);
  } catch {
    // Ignorieren, falls localStorage gesperrt ist.
  }
}

function readUserBookMap(username) {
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

function writeUserBookMap(username, map) {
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

async function listDataCacheNames() {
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

async function openDataCache() {
  if (typeof caches === 'undefined') {
    throw new Error('Offline-Speicher (Cache-API) wird von diesem Browser nicht unterstützt.');
  }
  const name = await resolveDataCacheName();
  return caches.open(name);
}

async function deleteUrlsFromDataCaches(urls) {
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

function collectEntryUrls(entry) {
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

async function purgeUserOfflineData(username) {
  const user = normalizeUsername(username);
  if (!user) return;
  const map = readUserBookMap(user);
  const urls = [];
  for (const entry of Object.values(map)) {
    urls.push(...collectEntryUrls(entry));
  }
  try {
    localStorage.removeItem(storageKeyFor(user));
  } catch {
    // Ignorieren.
  }
  await deleteUrlsFromDataCaches(urls);
}

function activeUsername(explicitUsername = '') {
  const exp = normalizeUsername(explicitUsername);
  if (exp) return exp;
  if (currentUsername) return currentUsername;
  return readStoredActiveUser();
}

/**
 * Synchronisiert den aktiven Nutzer. Bei einem Nutzerwechsel werden die
 * bisherigen Offline-Einträge und Cache-Inhalte des vorigen Nutzers bereinigt.
 */
export function setOfflineUser(username) {
  const next = normalizeUsername(username);
  if (!next) return '';
  const prev = currentUsername || readStoredActiveUser();
  if (prev && prev !== next) {
    purgeUserOfflineData(prev).catch(() => {});
  }
  currentUsername = next;
  writeStoredActiveUser(next);
  return next;
}

/**
 * Bereinigt alle Offline-Daten des aktuellen Nutzers (z. B. bei Abmeldung / 401).
 */
export async function clearOfflineUserData() {
  const prev = currentUsername || readStoredActiveUser();
  currentUsername = '';
  writeStoredActiveUser('');
  if (prev) {
    await purgeUserOfflineData(prev);
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('bibliothek:unauthorized', () => {
    clearOfflineUserData().catch(() => {});
  });
}

async function resolveUsername(explicitUsername = '') {
  const known = normalizeUsername(explicitUsername);
  if (known) return setOfflineUser(known);
  if (currentUsername) return currentUsername;
  const stored = readStoredActiveUser();
  if (stored) {
    currentUsername = stored;
    return stored;
  }
  try {
    const me = await api.me();
    if (me?.username) return setOfflineUser(me.username);
  } catch {
    // Fallback nicht verfügbar.
  }
  return '';
}

function isQuotaError(err) {
  if (!err) return false;
  if (err.name === 'QuotaExceededError' || err.code === 22 || err.code === 1014) return true;
  const msg = String(err.message || '').toLowerCase();
  return msg.includes('quota');
}

function extractAssetUrls(html, bookId, fileId) {
  const urls = [];
  if (!html || typeof html !== 'string') return urls;
  const rawPrefix = `/api/books/${bookId}/files/${fileId}/asset/`;
  const encPrefix = `/api/books/${encodeURIComponent(bookId)}/files/${encodeURIComponent(fileId)}/asset/`;
  if (typeof DOMParser !== 'undefined') {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    for (const img of doc.querySelectorAll('img[src]')) {
      const src = (img.getAttribute('src') || '').trim();
      if (!src || src.startsWith('data:')) continue;
      if (
        src.startsWith(rawPrefix)
        || src.startsWith(encPrefix)
        || /^\/api\/books\/[^/]+\/files\/[^/]+\/asset\//.test(src)
      ) {
        urls.push(src);
      }
    }
    return urls;
  }
  const re = /<img\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi;
  let m = re.exec(html);
  while (m) {
    const src = m[1].trim();
    if (src && !src.startsWith('data:') && /^\/api\/books\/[^/]+\/files\/[^/]+\/asset\//.test(src)) {
      urls.push(src);
    }
    m = re.exec(html);
  }
  return urls;
}

async function fetchToCache(cache, url, { signal } = {}) {
  const resp = await fetch(url, { credentials: 'same-origin', signal }); // kit-ok: lädt Dateien für den Offline-Speicher
  if (!resp.ok) {
    if (resp.status === 401 && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('bibliothek:unauthorized', { detail: { url } }));
    }
    let detail = '';
    const ct = resp.headers.get('content-type') || '';
    if (ct.includes('application/json')) {
      try {
        const body = await resp.clone().json();
        if (body?.message) detail = body.message;
      } catch {
        // Ignorieren.
      }
    }
    throw new Error(detail || `Offline-Download fehlgeschlagen (Status ${resp.status}).`);
  }
  const buf = await resp.clone().arrayBuffer();
  await cache.put(url, resp);
  return { buf, byteLength: buf.byteLength };
}

/**
 * Liefert die Offline-Metadaten zu einem Buch für den aktuellen Nutzer oder null.
 */
export function getOfflineBookInfo(bookId, username = '') {
  if (!bookId) return null;
  const user = activeUsername(username);
  if (!user) return null;
  const map = readUserBookMap(user);
  const entry = map[String(bookId)];
  return entry ? { ...entry, urls: [...entry.urls] } : null;
}

/**
 * Liefert den gesamten Offline-Speicherbedarf (in Bytes) des aktuellen Nutzers.
 */
export function getTotalOfflineBytes(username = '') {
  const user = activeUsername(username);
  if (!user) return 0;
  const map = readUserBookMap(user);
  let total = 0;
  for (const entry of Object.values(map)) {
    total += Number(entry.bytes) || 0;
  }
  return total;
}

/**
 * Liefert eine Schätzung des verfügbaren Browser-Speichers und eventuelle Limit-Hinweise.
 */
export async function getOfflineStorageEstimate(username = '') {
  const offlineBytes = getTotalOfflineBytes(username);
  let quota = null;
  let usage = null;
  let remaining = null;
  if (typeof navigator !== 'undefined' && navigator.storage && typeof navigator.storage.estimate === 'function') {
    try {
      const est = await navigator.storage.estimate();
      if (Number.isFinite(est?.quota) && est.quota > 0) quota = est.quota;
      if (Number.isFinite(est?.usage) && est.usage >= 0) usage = est.usage;
      if (quota !== null && usage !== null) remaining = Math.max(0, quota - usage);
    } catch {
      // Speicher-Schätzung im Browser nicht verfügbar.
    }
  }

  let warning = null;
  if (quota !== null && usage !== null && ((usage / quota) >= 0.85 || remaining < 20 * 1024 * 1024)) {
    warning = 'Gerätespeicher im Browser wird knapp. Entferne bei Bedarf nicht mehr benötigte Offline-Bücher.';
  } else if (offlineBytes >= OFFLINE_SOFT_WARN_BYTES) {
    warning = 'Mehr als 100 MB durch Offline-Bücher belegt.';
  }

  return {
    offlineBytes,
    maxOfflineBytes: OFFLINE_MAX_BYTES,
    softWarnBytes: OFFLINE_SOFT_WARN_BYTES,
    quota,
    usage,
    remaining,
    nearLimit: Boolean(warning),
    warning,
  };
}

/**
 * Lädt TOC, alle Kapitel und alle eingebetteten Bilder eines EPUBs gezielt
 * in den PWA-Cache und speichert die Metadaten pro Nutzer in localStorage.
 */
export async function downloadBookOffline(bookId, fileId, onProgress = null, opts = {}) {
  const idStr = String(bookId || '').trim();
  const fileStr = String(fileId || '').trim();
  if (!idStr || !fileStr) {
    throw new Error('Buch-ID oder Datei-ID fehlt.');
  }
  if (inFlightDownloads.has(idStr)) {
    throw new Error('Offline-Download für dieses Buch läuft bereits.');
  }

  const run = (async () => {
    const user = await resolveUsername(opts.username);
    if (!user) {
      throw new Error('Aktiver Nutzer konnte nicht ermittelt werden. Bitte neu anmelden.');
    }

    const cache = await openDataCache();
    const existingMap = readUserBookMap(user);
    const previousEntry = existingMap[idStr] || null;
    const otherBytes = Object.values(existingMap)
      .filter((e) => e.bookId !== idStr)
      .reduce((acc, e) => acc + (Number(e.bytes) || 0), 0);

    const est = await getOfflineStorageEstimate(user);
    if (otherBytes >= OFFLINE_MAX_BYTES) {
      throw new Error('Offline-Speicherlimit (250 MB) erreicht. Bitte entferne zuerst ein anderes Offline-Buch.');
    }
    if (est.quota !== null && est.remaining !== null && est.remaining < 512 * 1024) {
      throw new Error('Zu wenig freier Browserspeicher für den Offline-Download.');
    }

    const signal = opts.signal;
    const writtenUrls = [];
    let totalBytes = 0;

    const emitProgress = (payload) => {
      if (typeof onProgress === 'function') {
        try {
          onProgress(payload);
        } catch {
          // Listener-Fehler ignorieren.
        }
      }
    };

    const checkBudget = () => {
      if (otherBytes + totalBytes > OFFLINE_MAX_BYTES) {
        throw new Error('Offline-Speicherlimit (250 MB) überschritten. Teilweise geladene Daten wurden entfernt.');
      }
    };

    try {
      if (signal?.aborted) {
        const abortErr = new Error('Abgebrochen');
        abortErr.name = 'AbortError';
        throw abortErr;
      }

      const bEnc = encodeURIComponent(idStr);
      const fEnc = encodeURIComponent(fileStr);

      let title = typeof opts.title === 'string' ? opts.title.trim() : '';
      const bookUrl = `/api/books/${bEnc}`;
      try {
        const { buf: bookBuf } = await fetchToCache(cache, bookUrl, { signal });
        if (!title) {
          const parsedBook = JSON.parse(new TextDecoder().decode(bookBuf));
          if (parsedBook?.title) title = String(parsedBook.title);
        }
      } catch (err) {
        if (err?.name === 'AbortError' || isQuotaError(err)) throw err;
        // Wenn nur opts.title vorhanden ist oder Buch-Metadaten separat scheitern,
        // bricht spätestens TOC ab, falls Server/Netzwerk nicht erreichbar ist.
        throw err;
      }

      const tocUrl = `/api/books/${bEnc}/files/${fEnc}/toc`;
      const { buf: tocBuf, byteLength: tocBytes } = await fetchToCache(cache, tocUrl, { signal });
      writtenUrls.push(tocUrl);
      totalBytes += tocBytes;
      checkBudget();

      const toc = JSON.parse(new TextDecoder().decode(tocBuf));
      if (!toc || !Array.isArray(toc.chapters)) {
        throw new Error('Inhaltsverzeichnis des EPUBs ist ungültig.');
      }
      if (!title && toc.book_title) title = String(toc.book_title);

      const totalChapters = Number.isInteger(toc.total_chapters)
        ? toc.total_chapters
        : toc.chapters.length;

      emitProgress({
        phase: 'toc',
        current: 0,
        total: totalChapters,
        chaptersDone: 0,
        chaptersTotal: totalChapters,
        assetsDone: 0,
        assetsTotal: 0,
        bytes: totalBytes,
        percent: totalChapters === 0 ? 100 : 0,
      });

      const assetUrls = new Set();
      for (let idx = 0; idx < totalChapters; idx += 1) {
        if (signal?.aborted) {
          const abortErr = new Error('Abgebrochen');
          abortErr.name = 'AbortError';
          throw abortErr;
        }
        const chUrl = `/api/books/${bEnc}/files/${fEnc}/chapter/${idx}`;
        const { buf: chBuf, byteLength: chBytes } = await fetchToCache(cache, chUrl, { signal });
        writtenUrls.push(chUrl);
        totalBytes += chBytes;
        checkBudget();

        const chData = JSON.parse(new TextDecoder().decode(chBuf));
        for (const assetUrl of extractAssetUrls(chData?.html || '', idStr, fileStr)) {
          assetUrls.add(assetUrl);
        }

        const totalSteps = Math.max(1, totalChapters + assetUrls.size);
        emitProgress({
          phase: 'chapters',
          current: idx + 1,
          total: totalChapters + assetUrls.size,
          chaptersDone: idx + 1,
          chaptersTotal: totalChapters,
          assetsDone: 0,
          assetsTotal: assetUrls.size,
          bytes: totalBytes,
          percent: Math.round(((idx + 1) / totalSteps) * 100),
        });
      }

      const assetList = [...assetUrls];
      for (let i = 0; i < assetList.length; i += 1) {
        if (signal?.aborted) {
          const abortErr = new Error('Abgebrochen');
          abortErr.name = 'AbortError';
          throw abortErr;
        }
        const assetUrl = assetList[i];
        const { byteLength: assetBytes } = await fetchToCache(cache, assetUrl, { signal });
        writtenUrls.push(assetUrl);
        totalBytes += assetBytes;
        checkBudget();

        const totalSteps = Math.max(1, totalChapters + assetList.length);
        emitProgress({
          phase: 'assets',
          current: totalChapters + i + 1,
          total: totalChapters + assetList.length,
          chaptersDone: totalChapters,
          chaptersTotal: totalChapters,
          assetsDone: i + 1,
          assetsTotal: assetList.length,
          bytes: totalBytes,
          percent: Math.round(((totalChapters + i + 1) / totalSteps) * 100),
        });
      }

      const entry = {
        bookId: idStr,
        fileId: fileStr,
        title: title || 'Unbekanntes Buch',
        bytes: totalBytes,
        chapterCount: totalChapters,
        assetCount: assetList.length,
        username: user,
        urls: writtenUrls,
        savedAt: new Date().toISOString(),
      };

      // Falls zuvor eine andere Datei dieses Buchs offline war, deren Cache-Einträge bereinigen.
      if (previousEntry && previousEntry.fileId && previousEntry.fileId !== fileStr) {
        const writtenSet = new Set(writtenUrls);
        const obsolete = collectEntryUrls(previousEntry).filter((u) => !writtenSet.has(u));
        await deleteUrlsFromDataCaches(obsolete);
      }

      const nextMap = readUserBookMap(user);
      nextMap[idStr] = entry;
      writeUserBookMap(user, nextMap);

      const postEst = await getOfflineStorageEstimate(user);
      return {
        ...entry,
        urls: [...entry.urls],
        storageWarning: postEst.warning,
      };
    } catch (err) {
      await Promise.allSettled(writtenUrls.map((u) => cache.delete(u)));
      if (err?.name === 'AbortError') {
        throw new Error('Offline-Download abgebrochen. Teilweise geladene Daten wurden entfernt.');
      }
      if (isQuotaError(err)) {
        throw new Error('Speicherlimit im Browser erreicht. Teilweise geladene Daten wurden entfernt.');
      }
      throw err;
    }
  })();

  inFlightDownloads.set(idStr, run);
  try {
    return await run;
  } finally {
    inFlightDownloads.delete(idStr);
  }
}

/**
 * Entfernt ein offline gespeichertes Buch aus dem Browser-Cache und aus localStorage.
 */
export async function removeBookOffline(bookId, opts = {}) {
  const idStr = String(bookId || '').trim();
  if (!idStr) return false;
  const user = activeUsername(opts.username);
  if (!user) return false;
  const map = readUserBookMap(user);
  const entry = map[idStr];
  if (!entry) return false;

  const urls = collectEntryUrls(entry);
  delete map[idStr];
  try {
    writeUserBookMap(user, map);
  } catch {
    // Ignorieren.
  }
  await deleteUrlsFromDataCaches(urls);
  return true;
}

/**
 * Liest zwischengespeichertes JSON aus dem PWA-Cache als Offline-Fallback.
 */
export async function readOfflineCachedJson(url) {
  if (typeof caches === 'undefined' || !url) return null;
  const names = await listDataCacheNames();
  if (!names.includes(DEFAULT_DATA_CACHE)) names.push(DEFAULT_DATA_CACHE);
  for (const name of names) {
    try {
      const cache = await caches.open(name);
      const hit = await cache.match(url);
      if (hit && hit.ok) {
        return await hit.json();
      }
    } catch {
      // Nächsten Cache prüfen.
    }
  }
  return null;
}

async function readOfflineAssetDataUri(url) {
  if (typeof caches === 'undefined' || !url) return null;
  const names = await listDataCacheNames();
  if (!names.includes(DEFAULT_DATA_CACHE)) names.push(DEFAULT_DATA_CACHE);
  for (const name of names) {
    try {
      const cache = await caches.open(name);
      const hit = await cache.match(url);
      if (!hit || !hit.ok) continue;
      const mime = (hit.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      if (!ALLOWED_OFFLINE_IMAGE_MIMES.has(mime)) return null;
      const buf = await hit.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let binary = '';
      const chunk = 0x8000;
      for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
      }
      return `data:${mime};base64,${btoa(binary)}`;
    } catch {
      // Ignorieren.
    }
  }
  return null;
}

/**
 * Ersetzt eingebettete /asset/-Bilder im Offline-Modus aus dem PWA-Cache,
 * falls kein aktiver Service Worker sie direkt ausliefern kann.
 */
export async function hydrateOfflineChapterAssets(html, bookId, fileId) {
  if (!html || typeof DOMParser === 'undefined') return html || '';
  const urls = extractAssetUrls(html, bookId, fileId);
  if (!urls.length) return html;

  const unique = [...new Set(urls)];
  const replacements = new Map();
  await Promise.all(
    unique.map(async (u) => {
      const dataUri = await readOfflineAssetDataUri(u);
      if (dataUri) replacements.set(u, dataUri);
    }),
  );
  if (!replacements.size) return html;

  const doc = new DOMParser().parseFromString(`<div>${html}</div>`, 'text/html');
  const root = doc.body.firstElementChild;
  if (!root) return html;
  for (const img of root.querySelectorAll('img[src]')) {
    const src = (img.getAttribute('src') || '').trim();
    const uri = replacements.get(src);
    if (uri) img.setAttribute('src', uri);
  }
  return root.innerHTML;
}
