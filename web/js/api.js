// Thin API client for the Rust/Axum backend.
import { html } from '/kit/js/dom.js';
import { inspectZipEbooks, isCandidateEbookPath } from './zip.js';

export class ApiError extends Error {
  constructor(message, status, data = {}) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

export async function request(url, opts = {}) {
  const res = await fetch(url, { // kit-ok: eigene Regeln für öffentliche Pfade, Uploads und den Offline-Speicher
    credentials: 'same-origin',
    ...opts,
  });
  if (res.status === 204) return null;
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('application/json') ? await res.json() : await res.text();
  if (!res.ok) {
    let msg = (data && typeof data === 'object' && data.message) ? data.message : '';
    if (res.status === 401 && !url.startsWith('/api/public/')) {
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('bibliothek:unauthorized', { detail: { url } }));
      }
      if (typeof navigator !== 'undefined' && navigator.serviceWorker?.controller) {
        try {
          navigator.serviceWorker.controller.postMessage({ type: 'CLEAR_AUTH_CACHE' });
        } catch { /* ignore */ }
      }
      if (!msg) msg = 'Sitzung abgelaufen. Bitte neu anmelden.';
    }
    if (!msg) {
      if (res.status === 413) msg = 'Datei überschreitet das Upload-Limit des Servers/Reverse-Proxys (HTTP 413).';
      else if (res.status === 504 || res.status === 502) msg = `Zeitüberschreitung beim Server/Reverse-Proxy (HTTP ${res.status}).`;
      else msg = `Anfrage fehlgeschlagen (Status ${res.status}).`;
    }
    throw new ApiError(msg, res.status, typeof data === 'object' ? data : {});
  }
  return data;
}

export const api = {
  me: () => request('/api/me'),
  // Volltextsuche in den eigenen EPUBs (Treffer nur für sichtbare Bücher).
  fulltextSearch: (q, { offset = 0, limit = 10 } = {}) => {
    const p = new URLSearchParams({ q, offset: String(offset), limit: String(limit) });
    return request(`/api/search/fulltext?${p.toString()}`);
  },
  fulltextStatus: () => request('/api/search/fulltext/status'),
  fulltextSetEnabled: (enabled) => request('/api/search/fulltext/enabled', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled: Boolean(enabled) }),
  }),
  fulltextRebuild: () => request('/api/search/fulltext/rebuild', { method: 'POST' }),
  // scope: 'mine' (Standard) | 'shared' (freigegebene Bücher anderer) | 'all'; owner: Nutzer-ID des Besitzers.
  listBooks: ({ scope = 'mine', owner = null } = {}) => {
    const p = new URLSearchParams();
    if (scope && scope !== 'mine') p.set('scope', scope);
    if (owner != null && owner !== 'all') p.set('owner', String(owner));
    const qs = p.toString();
    return request(`/api/books${qs ? `?${qs}` : ''}`);
  },
  // Gibt ein eigenes Buch für andere Nutzer frei (shared = true) oder macht es wieder privat.
  setBookSharing: (id, shared) => request(`/api/books/${encodeURIComponent(id)}/sharing`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ shared: Boolean(shared) }),
  }),
  getWidgets: () => request('/api/me/widgets'),
  // layout = null setzt die Übersicht auf die Standardanordnung zurück.
  putWidgets: (layout) => request('/api/me/widgets', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ layout }),
  }),
  getWidgetKey: () => request('/api/me/widget-key'),
  createWidgetKey: () => request('/api/me/widget-key', { method: 'POST' }),
  revokeWidgetKey: () => request('/api/me/widget-key', { method: 'DELETE' }),
  getQuickKey: () => request('/api/me/quick-key'),
  createQuickKey: () => request('/api/me/quick-key', { method: 'POST' }),
  revokeQuickKey: () => request('/api/me/quick-key', { method: 'DELETE' }),
  getTimer: () => request('/api/me/timer'),
  startTimer: (bookId) => request('/api/me/timer', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ book_id: bookId }),
  }),
  // action: 'pause' | 'resume'
  timerAction: (action) => request(`/api/me/timer/${action}`, { method: 'POST' }),
  stopTimer: (payload) => request('/api/me/timer/stop', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload || {}),
  }),
  discardTimer: () => request('/api/me/timer', { method: 'DELETE' }),
  getBook: (id) => request(`/api/books/${encodeURIComponent(id)}`),
  createBook: (payload) => request('/api/books', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }),
  updateBook: (id, payload) => request(`/api/books/${encodeURIComponent(id)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }),
  deleteBook: (id) => request(`/api/books/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  bulkBooks: (payload) => request('/api/books/bulk', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }),
  undoBooks: (groupId = null) => request('/api/books/undo', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(groupId ? { group_id: groupId } : {}),
  }),
  updateReading: (id, payload) => request(`/api/books/${encodeURIComponent(id)}/reading`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }),
  setReadingPlan: (id, payload) => request(`/api/books/${encodeURIComponent(id)}/plan`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }),
  listTags: () => request('/api/tags'),
  createTag: (payload) => request('/api/tags', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }),
  updateTag: (id, payload) => request(`/api/tags/${encodeURIComponent(id)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }),
  deleteTag: (id) => request(`/api/tags/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  setBookTags: (bookId, tagIds) => request(`/api/books/${encodeURIComponent(bookId)}/tags`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tag_ids: tagIds }),
  }),
  listShelves: () => request('/api/shelves'),
  createShelf: (payload) => request('/api/shelves', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(
      payload && typeof payload.filter_rule === 'object' && payload.filter_rule !== null
        ? { ...payload, filter_rule: JSON.stringify(payload.filter_rule) }
        : payload,
    ),
  }),
  deleteShelf: (id) => request(`/api/shelves/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  pinShelf: (id, isPinned) => request(`/api/shelves/${encodeURIComponent(id)}/pin`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ is_pinned: Boolean(isPinned) }),
  }),
  setBookShelves: (bookId, shelfIds) => request(`/api/books/${encodeURIComponent(bookId)}/shelves`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ shelf_ids: shelfIds }),
  }),
  saveGoal: (year, payload) => request(`/api/goals/${encodeURIComponent(year)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }),
  getGoalBooks: (year) => request(`/api/goals/${encodeURIComponent(year)}/books`),
  addGoalBook: (year, bookId) => request(`/api/goals/${encodeURIComponent(year)}/books`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ book_id: bookId }),
  }),
  removeGoalBook: (year, bookId) => request(
    `/api/goals/${encodeURIComponent(year)}/books/${encodeURIComponent(bookId)}`,
    { method: 'DELETE' },
  ),
  bookGoalYears: (bookId) => request(`/api/books/${encodeURIComponent(bookId)}/goal-years`),
  uploadBooks: async (files, bookId = null, onProgress = null, opts = {}) => {
    const baseUrl = bookId ? `/api/books/${encodeURIComponent(bookId)}/files` : '/api/books/upload';
    const buildUrl = (shelf) => (!bookId && shelf)
      ? `${baseUrl}?shelf=${encodeURIComponent(shelf)}`
      : baseUrl;

    async function sendOne(fileObj, shelf) {
      try {
        const fd = new FormData();
        fd.append('file', fileObj, fileObj.name);
        const res = await request(buildUrl(shelf), { method: 'POST', body: fd });
        if (Array.isArray(res)) return res;
        if (res && typeof res === 'object') return [res];
        return [];
      } catch (err) {
        return [{
          filename: fileObj.name,
          ok: false,
          error: err?.message || 'Upload fehlgeschlagen.',
          outcome: null,
          existing_id: null,
        }];
      }
    }

    const list = [...files];
    const allResults = [];
    let folderSkippedKfx = 0;

    // Filter folder uploads (webkitdirectory) to skip Kindle sidecar files (.sdr, .mbp, .apnx, .jpg, ...).
    const filtered = opts.fromFolder
      ? list.filter((f) => {
          const check = isCandidateEbookPath(f.webkitRelativePath || f.name);
          if (check.kind === 'kfx') folderSkippedKfx += 1;
          return check.kind === 'ebook' || check.kind === 'probe';
        })
      : list;

    if (opts.fromFolder && filtered.length === 0) {
      return [{
        filename: 'Ordner-Auswahl',
        ok: false,
        outcome: null,
        existing_id: null,
        error: folderSkippedKfx > 0
          ? `Im Ordner wurden ${folderSkippedKfx} Amazon-.kfx-Dateien gefunden, aber keine .epub-, .mobi- oder .azw3-Dateien (KFX wird nicht unterstützt).`
          : 'Im ausgewählten Ordner wurden keine .epub-, .mobi- oder .azw3-Dateien gefunden.',
      }];
    }

    for (let i = 0; i < filtered.length; i += 1) {
      const f = filtered[i];
      const isZip = !bookId && f.name.toLowerCase().endsWith('.zip');

      if (isZip) {
        if (typeof onProgress === 'function') {
          onProgress({ current: i + 1, total: filtered.length, filename: f.name, phase: 'Öffne ZIP' });
        }
        let clientHandled = false;
        try {
          const { entries, skippedKfx, unsupportedMethod } = await inspectZipEbooks(f);
          if (entries.length === 0 && unsupportedMethod === 0) {
            allResults.push({
              filename: f.name,
              ok: false,
              outcome: null,
              existing_id: null,
              error: skippedKfx > 0
                ? `Im ZIP wurden ${skippedKfx} Amazon-.kfx-Dateien gefunden, aber keine .epub-, .mobi- oder .azw3-Dateien (KFX wird nicht unterstützt).`
                : 'Im ZIP-Archiv wurden keine .epub-, .mobi-, .azw3-, .azw- oder .prc-Dateien gefunden.',
            });
            clientHandled = true;
          } else if (entries.length > 0) {
            clientHandled = true;
            let uploadedFromZip = 0;
            for (let j = 0; j < entries.length; j += 1) {
              const entry = entries[j];
              if (typeof onProgress === 'function') {
                onProgress({
                  current: j + 1,
                  total: entries.length,
                  filename: entry.basename,
                  phase: `ZIP (${f.name})`,
                });
              }
              try {
                const extracted = await entry.extractFile();
                if (!extracted) continue;
                uploadedFromZip += 1;
                const res = await sendOne(extracted, opts.shelf || 'Kindle');
                allResults.push(...res);
              } catch (err) {
                if (err?.message === 'NO_DECOMPRESSION_STREAM') {
                  clientHandled = false;
                  break;
                }
                allResults.push({
                  filename: entry.basename,
                  ok: false,
                  error: `ZIP-Eintrag konnte nicht entpackt werden: ${err?.message || 'Fehler'}`,
                  outcome: null,
                  existing_id: null,
                });
              }
            }
            if (clientHandled && uploadedFromZip === 0) {
              allResults.push({
                filename: f.name,
                ok: false,
                outcome: null,
                existing_id: null,
                error: skippedKfx > 0
                  ? `Im ZIP wurden nur ${skippedKfx} Amazon-.kfx-Dateien gefunden (KFX wird nicht unterstützt).`
                  : 'Im ZIP-Archiv wurden keine gültigen E-Books (.epub, .mobi, .azw3) erkannt.',
              });
            }
            if (clientHandled && skippedKfx > 0 && uploadedFromZip > 0) {
              allResults.push({
                filename: `${f.name} (Hinweis)`,
                ok: false,
                outcome: null,
                existing_id: null,
                error: `${skippedKfx} Amazon-.kfx-Datei(en) im ZIP wurden übersprungen (KFX wird nicht unterstützt).`,
              });
            }
          }
        } catch {
          // Fall back to server-side ZIP upload if browser cannot read this archive variant.
          clientHandled = false;
        }
        if (clientHandled) continue;
      }

      if (typeof onProgress === 'function') {
        onProgress({
          current: i + 1,
          total: filtered.length,
          filename: f.name,
          phase: opts.fromFolder ? 'Ordner-Import' : 'Verarbeite',
        });
      }
      const res = await sendOne(f, opts.shelf || null);
      allResults.push(...res);
    }
    return allResults;
  },
  deleteFile: (bookId, fileId) => request(
    `/api/books/${encodeURIComponent(bookId)}/files/${encodeURIComponent(fileId)}`,
    { method: 'DELETE' },
  ),
  readerToc: (bookId, fileId) => request(
    `/api/books/${encodeURIComponent(bookId)}/files/${encodeURIComponent(fileId)}/toc`,
  ),
  readerChapter: (bookId, fileId, idx) => request(
    `/api/books/${encodeURIComponent(bookId)}/files/${encodeURIComponent(fileId)}/chapter/${idx}`,
  ),
  readerChapterText: (bookId, fileId, idx) => request(
    `/api/books/${encodeURIComponent(bookId)}/files/${encodeURIComponent(fileId)}/chapter/${idx}/text`,
  ),
  readerHighlights: (bookId, fileId) => request(
    `/api/books/${encodeURIComponent(bookId)}/reader-highlights?file_id=${encodeURIComponent(fileId)}`,
  ),
  createReaderHighlight: (bookId, payload) => request(`/api/books/${encodeURIComponent(bookId)}/reader-highlights`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }),
  saveReaderProgress: (bookId, payload) => request(`/api/books/${encodeURIComponent(bookId)}/reader-progress`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }),
  setCoverUrl: (bookId, url) => request(`/api/books/${encodeURIComponent(bookId)}/cover`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url }),
  }),
  uploadCover: (bookId, file) => {
    const fd = new FormData();
    fd.append('cover', file, file.name);
    return request(`/api/books/${encodeURIComponent(bookId)}/cover`, { method: 'POST', body: fd });
  },
  deleteCover: (bookId) => request(`/api/books/${encodeURIComponent(bookId)}/cover`, { method: 'DELETE' }),
  backfillCovers: () => request('/api/covers/backfill', { method: 'POST' }),
  getStats: (year, mode) => {
    const p = new URLSearchParams();
    if (year && year !== 'all') p.set('year', String(year));
    if (mode) p.set('mode', mode);
    return request(`/api/stats?${p.toString()}`);
  },
  enrichContinents: () => request('/api/stats/enrich-continents', { method: 'POST' }),
  discoverRecommendations: (mood = 'all') => request(
    `/api/discover/recommendations?mood=${encodeURIComponent(mood)}`,
  ),
  discoverExternal: (mood = 'all') => request(
    `/api/discover/external?mood=${encodeURIComponent(mood)}`,
  ),
  discoverUniverse: () => request('/api/discover/universe'),
  discoverSurprise: (source = 'zufall') => request(`/api/discover/surprise?quelle=${encodeURIComponent(source)}`),
  booklists: () => request('/api/booklists'),
  booklist: (id) => request(`/api/booklists/${encodeURIComponent(id)}`),
  booklistEntry: (id, index) => request(`/api/booklists/${encodeURIComponent(id)}/entries/${encodeURIComponent(index)}`),
  bookBooklists: (bookId) => request(`/api/books/${encodeURIComponent(bookId)}/booklists`),
  createBookShare: (bookId, expiresDays = undefined) => request(`/api/books/${encodeURIComponent(bookId)}/share`, {
    method: 'POST',
    ...(expiresDays !== undefined ? { body: JSON.stringify({ expires_days: expiresDays }) } : {}),
  }),
  revokeBookShare: (bookId) => request(`/api/books/${encodeURIComponent(bookId)}/share`, { method: 'DELETE' }),
  importCsv: (file, opts = {}) => {
    const fd = new FormData();
    fd.append('csv', file, file.name);
    if (opts.physicalUnlessTag && String(opts.physicalUnlessTag).trim()) {
      fd.append('physical_unless_tag', String(opts.physicalUnlessTag).trim());
    }
    if (opts.onlyExisting) {
      fd.append('only_existing', '1');
    }
    return request('/api/import/csv', { method: 'POST', body: fd });
  },
  importGoodreads: (file, opts = {}) => {
    const fd = new FormData();
    fd.append('csv', file, file.name);
    if (opts.physicalUnlessTag && String(opts.physicalUnlessTag).trim()) {
      fd.append('physical_unless_tag', String(opts.physicalUnlessTag).trim());
    }
    if (opts.onlyExisting) {
      fd.append('only_existing', '1');
    }
    return request('/api/import/csv', { method: 'POST', body: fd });
  },
  listDuplicates: () => request('/api/duplicates'),
  dismissDuplicate: (bookA, bookB) => request('/api/duplicates/dismiss', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ book_a: bookA, book_b: bookB }),
  }),
  // Werke (T16): Ausgaben derselben Gruppe, Vorschläge und Trennen.
  getWorkView: (id) => request(`/api/books/${encodeURIComponent(id)}/editions`),
  linkEditions: (id, otherId) => request(`/api/books/${encodeURIComponent(id)}/editions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ book_id: otherId }),
  }),
  detachEdition: (id) => request(`/api/books/${encodeURIComponent(id)}/editions`, { method: 'DELETE' }),
  rejectWorkSuggestion: (bookA, bookB) => request('/api/works/rejections', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ book_a: bookA, book_b: bookB }),
  }),
  mergeDuplicates: (keepId, dropId) => request('/api/duplicates/merge', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ keep_id: keepId, drop_id: dropId }),
  }),
  // Papierkorb: gelöschte und zusammengeführte Bücher (30 Tage).
  listTrash: () => request('/api/trash'),
  restoreTrash: (id) => request(`/api/trash/${encodeURIComponent(id)}/restore`, { method: 'POST' }),
  restoreTrashedBook: (bookId) => request(`/api/trash/books/${encodeURIComponent(bookId)}/restore`, { method: 'POST' }),
  purgeTrash: (id) => request(`/api/trash/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  emptyTrash: () => request('/api/trash', { method: 'DELETE' }),
  // Werkzeuge: Namen aufräumen (kind: author, genre, series), Speicher, Buch aufteilen.
  listNames: (kind) => request(`/api/manage/names?kind=${encodeURIComponent(kind)}`),
  renameNames: (kind, from, to) => request('/api/manage/names/rename', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind, from, to }),
  }),
  storageReport: () => request('/api/manage/storage'),
  fileMeta: (bookId, fileId) => request(`/api/books/${encodeURIComponent(bookId)}/files/${encodeURIComponent(fileId)}/meta`),
  splitBook: (bookId, body) => request(`/api/books/${encodeURIComponent(bookId)}/split`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }),
  qualityIssues: () => request('/api/quality/issues'),
  qualityDismiss: (body) => request('/api/quality/dismiss', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }),
  qualityApply: (body) => request('/api/quality/apply', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }),
  scanInbox: () => request('/api/inbox/scan', { method: 'POST' }),
  searchMetadata: (params) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v && String(v).trim()) p.set(k, String(v).trim());
    }
    return request(`/api/search/metadata?${p.toString()}`);
  },
  lookupIsbn: (isbn) => request(`/api/search/isbn/${encodeURIComponent(isbn)}`),
  searchCovers: (params) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v && String(v).trim()) p.set(k, String(v).trim());
    }
    return request(`/api/search/covers?${p.toString()}`);
  },
  searchGutenberg: (params) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v && String(v).trim()) p.set(k, String(v).trim());
    }
    return request(`/api/search/gutenberg?${p.toString()}`);
  },
  importGutenberg: (payload) => request('/api/search/gutenberg/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }),
  authorInfo: (name) => request(`/api/authors/${encodeURIComponent(name)}`),
  discoverSeries: (params = {}) => {
    const p = new URLSearchParams();
    if (params.book_id) p.set('book_id', params.book_id);
    if (params.series) p.set('series', params.series);
    if (params.author) p.set('author', params.author);
    return request(`/api/series/discover?${p.toString()}`);
  },
  assignSeries: (payload) => request('/api/series/assign', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }),
  bookEnrichment: (bookId, refresh = false) => request(
    `/api/books/${encodeURIComponent(bookId)}/enrichment${refresh ? '?refresh=true' : ''}`,
  ),
  bookSyncHistory: (bookId) => request(`/api/books/${encodeURIComponent(bookId)}/sync-history`),
  syncDiagnosis: (bookId) => request(`/api/books/${encodeURIComponent(bookId)}/sync-diagnosis`),
  syncResolve: (bookId, body) => request(`/api/books/${encodeURIComponent(bookId)}/sync-resolve`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }),
  bookScore: ({ title, author, isbn, refresh = false } = {}) => {
    const p = new URLSearchParams();
    if (title) p.set('title', title);
    if (author) p.set('author', author);
    if (isbn) p.set('isbn', isbn);
    if (refresh) p.set('refresh', 'true');
    return request(`/api/score?${p.toString()}`);
  },
  setOnboarding: (payload) => request('/api/me/onboarding', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }),
  // EPUB-Rückschreiben und Reparatur (nur Eigentümer).
  writeFileMetadata: (bookId, fileId) => request(`/api/books/${encodeURIComponent(bookId)}/files/${encodeURIComponent(fileId)}/write-metadata`, { method: 'POST' }),
  restoreFileOriginal: (bookId, fileId) => request(`/api/books/${encodeURIComponent(bookId)}/files/${encodeURIComponent(fileId)}/restore-original`, { method: 'POST' }),
  checkFileRepair: (bookId, fileId) => request(`/api/books/${encodeURIComponent(bookId)}/files/${encodeURIComponent(fileId)}/repair-check`),
  applyFileRepair: (bookId, fileId) => request(`/api/books/${encodeURIComponent(bookId)}/files/${encodeURIComponent(fileId)}/repair`, { method: 'POST' }),
  updateMySettings: (payload) => request('/api/me/settings', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }),
  getTierlist: (year) => request(`/api/tierlist?year=${encodeURIComponent(year)}`),
  saveTierlist: (payload) => request('/api/tierlist', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }),
  rotateSyncToken: () => request('/api/me/sync-token/rotate', { method: 'POST' }),
  getActivity: (days = 365, year = null) => {
    const p = new URLSearchParams({ days: String(days) });
    if (year && year !== 'all') p.set('year', String(year));
    return request(`/api/activity?${p.toString()}`);
  },
  logActivity: (payload) => request('/api/activity', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }),
  getActivityDay: (date) => request(`/api/activity/day/${encodeURIComponent(date)}`),
  updateActivity: (id, payload) => request(`/api/activity/${encodeURIComponent(id)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }),
  setBookPage: (id, payload) => request(`/api/books/${encodeURIComponent(id)}/page`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }),
  deleteActivity: (id) => request(`/api/activity/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  listSuggestions: () => request('/api/suggestions'),
  acceptSuggestion: (id, payload) => request(`/api/suggestions/${encodeURIComponent(id)}/accept`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }),
  dismissSuggestion: (id) => request(`/api/suggestions/${encodeURIComponent(id)}/dismiss`, {
    method: 'POST',
  }),
  deleteSuggestion: (id) => request(`/api/suggestions/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  }),
  publicUsers: () => request('/api/public/users'),
  publicLibrary: (username) => request(`/api/public/users/${encodeURIComponent(username)}/library`),
  publicBook: (username, bookId) => request(
    `/api/public/users/${encodeURIComponent(username)}/books/${encodeURIComponent(bookId)}`,
  ),
  publicCoverUrl: (book, full = false) =>
    html`/api/public/covers/${encodeURIComponent(book.id)}?v=${book.cover_version}${full ? html`&size=full` : ''}`,
  publicSearch: (q) => request(`/api/public/search?q=${encodeURIComponent(q)}`),
  submitSuggestion: (payload) => request('/api/public/suggestions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }),
  reserveWishlist: (username, bookId, payload = {}) => request(
    `/api/public/users/${encodeURIComponent(username)}/wishlist/${encodeURIComponent(bookId)}/reserve`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
  ),
  cancelWishlistReservation: (username, bookId, token) => request(
    `/api/public/users/${encodeURIComponent(username)}/wishlist/${encodeURIComponent(bookId)}/reserve?token=${encodeURIComponent(token)}`,
    { method: 'DELETE' },
  ),
  clearWishlistReservations: () => request('/api/wishlist/reservations', { method: 'DELETE' }),
  bookDueIcsUrl: (bookId) => `/api/books/${encodeURIComponent(bookId)}/due.ics`,
  createSession: (bookId, payload) => request(`/api/books/${encodeURIComponent(bookId)}/sessions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }),
  deleteSession: (bookId, sessionId) => request(
    `/api/books/${encodeURIComponent(bookId)}/sessions/${encodeURIComponent(sessionId)}`,
    { method: 'DELETE' },
  ),
  startReread: (bookId) => request(`/api/books/${encodeURIComponent(bookId)}/reread`, { method: 'POST' }),
  listQuotes: (params = {}) => {
    const p = new URLSearchParams();
    if (params.book_id) p.set('book_id', params.book_id);
    if (params.favorite) p.set('favorite', 'true');
    if (params.q) p.set('q', params.q);
    if (params.category) p.set('category', params.category);
    if (params.min_rating) p.set('min_rating', String(params.min_rating));
    if (params.sort) p.set('sort', params.sort);
    const qs = p.toString();
    return request(`/api/quotes${qs ? `?${qs}` : ''}`);
  },
  listQuoteCategories: () => request('/api/quotes/categories'),
  addQuoteCategories: (names) => request('/api/quotes/categories', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ names }),
  }),
  renameQuoteCategory: (id, name) => request(`/api/quotes/categories/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  }),
  deleteQuoteCategory: (id) => request(`/api/quotes/categories/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  createQuoteShare: (quoteId, expiresDays = undefined) => request(`/api/quotes/${encodeURIComponent(quoteId)}/share`, {
    method: 'POST',
    ...(expiresDays !== undefined ? { body: JSON.stringify({ expires_days: expiresDays }) } : {}),
  }),
  revokeQuoteShare: (quoteId) => request(`/api/quotes/${encodeURIComponent(quoteId)}/share`, { method: 'DELETE' }),
  createQuote: (bookId, payload) => request(`/api/books/${encodeURIComponent(bookId)}/quotes`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }),
  updateQuote: (quoteId, payload) => request(`/api/quotes/${encodeURIComponent(quoteId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }),
  deleteQuote: (quoteId) => request(`/api/quotes/${encodeURIComponent(quoteId)}`, { method: 'DELETE' }),
  quoteReviewQueue: () => request('/api/quotes/review'),
  recordQuoteReview: (quoteId, result) => request(`/api/quotes/${encodeURIComponent(quoteId)}/review`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ result }),
  }),
  importClippings: (file, createMissing = false) => {
    const fd = new FormData();
    fd.append('file', file, file.name);
    fd.append('create_missing', createMissing ? 'true' : 'false');
    return request('/api/quotes/import-clippings', { method: 'POST', body: fd });
  },
  importKoreaderHighlights: (file, createMissing = false) => {
    const fd = new FormData();
    fd.append('file', file, file.name);
    fd.append('create_missing', createMissing ? 'true' : 'false');
    return request('/api/quotes/import-koreader', { method: 'POST', body: fd });
  },
  koreaderPluginZipUrl: () => '/api/koreader/plugin.zip',
  listJobs: () => request('/api/jobs'),
  saveJobSettings: (payload) => request('/api/jobs/settings', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }),
  enqueueJob: (payload) => request('/api/jobs', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }),
  runJobsNow: () => request('/api/jobs/run', { method: 'POST' }),
  deleteJob: (id) => request(`/api/jobs/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  clearFinishedJobs: () => request('/api/jobs/finished', { method: 'DELETE' }),
  runBackupNow: () => request('/api/admin/backups/run', { method: 'POST' }),
  backupDownloadUrl: (filename) => `/api/admin/backups/${encodeURIComponent(filename)}`,
  unlockPublicDrops: (pin) => request('/api/public/drops/unlock', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pin }),
  }),
  publicDrops: (pin = '') => request('/api/public/drops', pin ? { headers: { 'X-Drops-Pin': pin } } : {}),
  publicDropDownloadUrl: (id) =>
    `/api/public/drops/${encodeURIComponent(id)}/download`,
  publicDropsZipUrl: () => '/api/public/drops/zip',
  submitPublicRequests: (payload, pin = '') => request('/api/public/requests', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(pin ? { 'X-Drops-Pin': pin } : {}),
    },
    body: JSON.stringify(payload),
  }),
  adminListDrops: () => request('/api/admin/drops'),
  adminDropsZipUrl: () => '/api/admin/drops/zip',
  adminDropDownloadUrl: (id) => `/api/admin/drops/${encodeURIComponent(id)}/download`,
  adminDropFromLibrary: (payload) => request('/api/admin/drops/from-library', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }),
  adminUploadDrops: async (files, onProgress = null) => {
    const list = [...files].filter((f) => f && f.name);
    const allResults = [];
    for (let i = 0; i < list.length; i += 1) {
      const f = list[i];
      if (typeof onProgress === 'function') {
        onProgress({ current: i + 1, total: list.length, filename: f.name });
      }
      try {
        const fd = new FormData();
        fd.append('file', f, f.name);
        const res = await request('/api/admin/drops/upload', { method: 'POST', body: fd });
        if (Array.isArray(res)) allResults.push(...res);
      } catch (err) {
        allResults.push({
          filename: f.name,
          ok: false,
          is_mobi: false,
          warning: null,
          error: err?.message || 'Upload fehlgeschlagen.',
          file: null,
        });
      }
    }
    return allResults;
  },
  adminDeleteDropFile: (id) => request(`/api/admin/drops/files/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  adminClearDropFiles: () => request('/api/admin/drops/files', { method: 'DELETE' }),
  adminUpdatePublicRequest: (id, status) => request(`/api/admin/drops/requests/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status }),
  }),
  adminDeletePublicRequest: (id) => request(`/api/admin/drops/requests/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  coverUrl: (book, thumb = true) =>
    html`/api/books/${encodeURIComponent(book.id)}/cover?v=${book.cover_version}${thumb ? html`&size=thumb` : ''}`,
  proxyCoverUrl: (url) => `/api/covers/proxy?url=${encodeURIComponent(url)}`,
  fileDownloadUrl: (bookId, fileId) =>
    `/api/books/${encodeURIComponent(bookId)}/files/${encodeURIComponent(fileId)}/download`,
  // Interne Bibliotheks-Kreise (#/circle)
  circleSettings: () => request('/api/circle/settings'),
  updateCircleSettings: (payload) => request('/api/circle/settings', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }),
  setBookInternalVisibility: (id, internalVisibility) => request(`/api/books/${encodeURIComponent(id)}/internal-visibility`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ internal_visibility: internalVisibility }),
  }),
  circleMembers: () => request('/api/circle/members'),
  circleFollow: (userId) => request(`/api/circle/follow/${encodeURIComponent(userId)}`, { method: 'POST' }),
  circleUnfollow: (userId) => request(`/api/circle/follow/${encodeURIComponent(userId)}`, { method: 'DELETE' }),
  circleMemberBooks: (userId, q = '') => {
    const qs = q && q.trim() ? `?q=${encodeURIComponent(q.trim())}` : '';
    return request(`/api/circle/members/${encodeURIComponent(userId)}/books${qs}`);
  },
  circleCloneBook: (bookId) => request(`/api/circle/books/${encodeURIComponent(bookId)}/clone`, { method: 'POST' }),
  circleBookPeers: (bookId) => request(`/api/circle/books/${encodeURIComponent(bookId)}/peers`),
  circleCoverUrl: (bookId, coverVersion = 0, thumb = true) =>
    `/api/circle/covers/${encodeURIComponent(bookId)}?v=${coverVersion || 0}${thumb ? '&thumb=1' : ''}`,
  circleRequests: () => request('/api/circle/requests'),
  circleCreateRequest: (payload) => request('/api/circle/requests', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }),
  circleRespondRequest: (id, action) => request(`/api/circle/requests/${encodeURIComponent(id)}/respond`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action }),
  }),
  circleMarkNotificationsRead: () => request('/api/circle/notifications/read', { method: 'POST' }),
  circleFeed: (cursor = null) => request(`/api/circle/feed${cursor != null ? `?cursor=${encodeURIComponent(cursor)}` : ''}`),
  circleDeleteFeedEvent: (id) => request(`/api/circle/feed/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  // Gemeinsam lesen (Lesekreis-Runden)
  circleReads: () => request('/api/circle/reads'),
  circleRead: (id) => request(`/api/circle/reads/${encodeURIComponent(id)}`),
  circleReadCreate: (payload) => request('/api/circle/reads', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }),
  circleReadUpdate: (id, payload) => request(`/api/circle/reads/${encodeURIComponent(id)}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }),
  circleReadEnd: (id) => request(`/api/circle/reads/${encodeURIComponent(id)}/end`, { method: 'POST' }),
  circleReadDelete: (id) => request(`/api/circle/reads/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  circleReadInvite: (id, userId) => request(`/api/circle/reads/${encodeURIComponent(id)}/invite`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ user_id: userId }) }),
  circleReadAccept: (id, payload = {}) => request(`/api/circle/reads/${encodeURIComponent(id)}/accept`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }),
  circleReadLeave: (id) => request(`/api/circle/reads/${encodeURIComponent(id)}/membership`, { method: 'DELETE' }),
  circleReadProgress: (id, payload) => request(`/api/circle/reads/${encodeURIComponent(id)}/progress`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }),
  circleReadSuggestions: (id) => request(`/api/circle/reads/${encodeURIComponent(id)}/suggestions`),
  circleReadComment: (id, payload) => request(`/api/circle/reads/${encodeURIComponent(id)}/comments`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }),
  circleReadCommentDelete: (id, cid) => request(`/api/circle/reads/${encodeURIComponent(id)}/comments/${encodeURIComponent(cid)}`, { method: 'DELETE' }),
  circleReadReveal: (id, cid) => request(`/api/circle/reads/${encodeURIComponent(id)}/comments/${encodeURIComponent(cid)}/reveal`, { method: 'POST' }),
  // Benachrichtigungen (T81)
  getNotificationSettings: () => request('/api/me/notifications'),
  putNotificationSettings: (payload) => request('/api/me/notifications', {
    method: 'PUT',
    body: JSON.stringify(payload),
  }),
  sendNotificationTest: () => request('/api/me/notifications/test', { method: 'POST' }),
};
