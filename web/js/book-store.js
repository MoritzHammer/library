// Hält den Bücherbestand im Zustand aktuell, ohne alles neu zu laden.
import { api } from './api.js';
import { matchesSmartRule, parseSmartRule, state } from './app-state.js';

export function recomputeShelfCounts() {
  if (state.filter.scope === 'shared') return;
  const counts = new Map();
  for (const b of state.books) {
    if (b.is_mine === false) continue;
    for (const sid of b.shelf_ids || []) {
      counts.set(sid, (counts.get(sid) || 0) + 1);
    }
  }
  for (const sh of state.shelves) {
    if (sh.filter_rule) {
      const rule = parseSmartRule(sh.filter_rule);
      if (rule) {
        const ids = state.books.filter((b) => b.is_mine !== false && matchesSmartRule(b, rule)).map((b) => b.id);
        sh.book_ids = ids;
        sh.book_count = ids.length;
      } else {
        sh.book_count = Array.isArray(sh.book_ids) ? sh.book_ids.length : 0;
      }
    } else {
      sh.book_count = counts.get(sh.id) || 0;
    }
  }
}

function normalizeBookSummary(bookObj, prev = null) {
  const formats = Array.isArray(bookObj.formats)
    ? bookObj.formats
    : Array.isArray(bookObj.files)
      ? [...new Set(bookObj.files.map((f) => String(f.format || '').toUpperCase()).filter(Boolean))]
      : (prev?.formats || []);
  const shelfIds = Array.isArray(bookObj.shelf_ids)
    ? bookObj.shelf_ids
    : Array.isArray(bookObj.shelves)
      ? bookObj.shelves.map((s) => s.id)
      : (prev?.shelf_ids || []);
  const tags = Array.isArray(bookObj.tags) ? bookObj.tags : (prev?.tags || []);
  // Lesezeit ist nicht in jeder Antwort enthalten; ohne Angabe bleibt der bekannte Wert.
  const readingTime = bookObj.reading_time !== undefined ? bookObj.reading_time : (prev?.reading_time ?? null);
  return { ...(prev || {}), ...bookObj, formats, shelf_ids: shelfIds, tags, reading_time: readingTime };
}

export function upsertBookInState(bookObj) {
  if (!bookObj?.id) return null;
  const idx = state.books.findIndex((b) => b.id === bookObj.id);
  const next = normalizeBookSummary(bookObj, idx >= 0 ? state.books[idx] : null);
  if (idx >= 0) state.books[idx] = next;
  else state.books.unshift(next);
  recomputeShelfCounts();
  return next;
}

// Holt die Lesezeit nach einer Fortschrittsänderung neu (Restzeit und Fertig-Datum ändern sich).
export async function refreshReadingTime(bookId) {
  try {
    const fresh = await api.getBook(bookId);
    const b = state.books.find((x) => x.id === bookId);
    if (b && fresh) b.reading_time = fresh.reading_time ?? null;
  } catch {
    // Ohne Netz bleibt die alte Schätzung stehen; sie wird beim nächsten Laden aktualisiert.
  }
}

export function applyReadingStateToBook(bookId, saved) {
  const b = state.books.find((x) => x.id === bookId);
  if (!b || !saved) return null;
  const prevStatus = b.status;
  b.status = saved.status;
  b.ownership = saved.ownership;
  b.rating = saved.rating;
  b.current_page = saved.current_page;
  b.started_at = saved.started_at;
  b.finished_at = saved.finished_at;
  b.is_private = Boolean(saved.is_private);
  b.wishlist_rank = saved.wishlist_rank;
  b.library_due_at = saved.library_due_at;
  b.lent_to = saved.lent_to;
  b.lent_at = saved.lent_at;
  refreshReadingTime(bookId);
  if (saved.status === 'read' && prevStatus !== 'read') {
    b.read_count = (b.read_count || 0) + 1;
  }
  const wlId = state.me?.wishlist_shelf_id;
  if (wlId && saved.ownership && saved.ownership !== 'none') {
    b.shelf_ids = (b.shelf_ids || []).filter((id) => id !== wlId);
  }
  if (saved.status === 'reading' || saved.status === 'read') {
    const upNextIds = new Set(
      state.shelves
        .filter((s) => /^(als\s*nächstes|up\s*next)$/i.test(String(s.name || '').trim()))
        .map((s) => s.id),
    );
    if (upNextIds.size) {
      b.shelf_ids = (b.shelf_ids || []).filter((id) => !upNextIds.has(id));
    }
  }
  recomputeShelfCounts();
  return b;
}

export function applyShelvesToBook(bookId, appliedShelfIds) {
  const b = state.books.find((x) => x.id === bookId);
  if (!b) return null;
  b.shelf_ids = [...appliedShelfIds];
  for (const sid of appliedShelfIds) {
    const sh = state.shelves.find((s) => s.id === sid);
    if (!sh) continue;
    const name = String(sh.name || '').trim().toLowerCase();
    if (name === 'kindle') {
      if (b.ownership === 'physical') b.ownership = 'both';
      else if (!b.ownership || b.ownership === 'none') b.ownership = 'digital';
      const wlId = state.me?.wishlist_shelf_id;
      if (wlId) b.shelf_ids = b.shelf_ids.filter((id) => id !== wlId);
    } else if (name === 'physisch' || name === 'regal') {
      if (b.ownership === 'digital') b.ownership = 'both';
      else if (!b.ownership || b.ownership === 'none') b.ownership = 'physical';
      const wlId = state.me?.wishlist_shelf_id;
      if (wlId) b.shelf_ids = b.shelf_ids.filter((id) => id !== wlId);
    }
  }
  recomputeShelfCounts();
  return b;
}

export function applySeriesAssignToState(seriesName, items = [], removeIds = []) {
  const byId = new Map(items.map((it) => [it.book_id, it.series_index ?? null]));
  const removeSet = new Set(removeIds);
  for (const b of state.books) {
    if (byId.has(b.id)) {
      b.series = seriesName;
      b.series_index = byId.get(b.id);
    } else if (removeSet.has(b.id)) {
      b.series = null;
      b.series_index = null;
    }
  }
}
