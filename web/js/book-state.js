// Gemeinsame Hilfen der Buchseite: Teile (Umschalter), Adresse mit ?teil=, Zustand im Bücher-Cache.

import { html } from '/kit/js/dom.js';


export const BOOK_PARTS = [
  { id: 'ueberblick', label: 'Überblick' },
  { id: 'lesen', label: 'Lesen' },
  { id: 'zitate', label: 'Zitate' },
  { id: 'verwaltung', label: 'Verwaltung' },
];
export const DEFAULT_PART = 'ueberblick';

export function partFromQuery(query) {
  const p = new URLSearchParams(query || '').get('teil');
  return BOOK_PARTS.some((x) => x.id === p) ? p : null;
}

/** Teil aus der Adresse, aber nur, wenn die Adresse zu diesem Buch gehört. */
export function currentPartFor(bookId) {
  const raw = location.hash || '';
  const prefix = '#/book/';
  if (!raw.startsWith(prefix)) return DEFAULT_PART;
  const [path, query] = raw.slice(prefix.length).split('?');
  let decoded = path;
  try { decoded = decodeURIComponent(path); } catch { /* ungültige Kodierung: Standard */ }
  if (decoded !== bookId) return DEFAULT_PART;
  return partFromQuery(query) || DEFAULT_PART;
}

/** Ändert nur die Adresse (ohne neuen Verlaufseintrag, ohne neues Rendern). */
export function setPartInUrl(bookId, part) {
  const url = `#/book/${encodeURIComponent(bookId)}?teil=${part}`;
  if (location.hash === url) return;
  history.replaceState(history.state, '', url);
}

export function renderPartTabsHtml(active) {
  const tabs = BOOK_PARTS.map((p) => html`
      <button type="button" role="tab" class="book-tab" id="book-tab-${p.id}" data-part="${p.id}" aria-selected="${p.id === active ? 'true' : 'false'}" aria-controls="book-part-${p.id}" tabindex="${p.id === active ? '0' : '-1'}">${p.label}</button>`);
  return html`<div class="book-tabs" role="tablist" aria-label="Bereiche des Buches">${tabs}
    </div>`;
}

export function partPanelOpen(part, active) {
  return html`<div class="book-part" id="book-part-${part}" role="tabpanel" aria-labelledby="book-tab-${part}"${part === active ? '' : ' hidden'}>`;
}

// Schreibweise der Formate in Anzeigen: EPUB, MOBI, AZW3 usw.
export function formatName(format) {
  return String(format || '?').toUpperCase();
}

export function ownershipLabel(own) {
  if (own === 'physical') return 'Physisch';
  if (own === 'digital') return 'Digital';
  if (own === 'both') return 'Beides';
  if (own === 'library') return 'Bücherei';
  return 'Ohne';
}

export function syncBookInState(state, freshBook) {
  if (!freshBook || !freshBook.id || !Array.isArray(state.books)) return;
  const idx = state.books.findIndex((b) => b.id === freshBook.id);
  if (idx < 0) return;
  const prevShelves = new Set(state.books[idx].shelf_ids || []);
  const nextShelves = new Set(freshBook.shelf_ids || []);
  if (Array.isArray(state.shelves)) {
    for (const sh of state.shelves) {
      const had = prevShelves.has(sh.id);
      const has = nextShelves.has(sh.id);
      if (!had && has) sh.book_count = (sh.book_count || 0) + 1;
      else if (had && !has) sh.book_count = Math.max(0, (sh.book_count || 0) - 1);
    }
  }
  state.books[idx] = {
    ...state.books[idx],
    title: freshBook.title,
    subtitle: freshBook.subtitle,
    authors: freshBook.authors || [],
    genres: freshBook.genres || [],
    tags: freshBook.tags || state.books[idx].tags || [],
    page_count: freshBook.page_count,
    page_count_source: freshBook.page_count_source,
    isbn13: freshBook.isbn13,
    published_date: freshBook.published_date,
    language: freshBook.language,
    series: freshBook.series,
    series_index: freshBook.series_index,
    added_at: freshBook.added_at,
    created_at: freshBook.created_at,
    status: freshBook.status,
    ownership: freshBook.ownership,
    rating: freshBook.rating,
    current_page: freshBook.current_page,
    current_chapter: freshBook.current_chapter,
    started_at: freshBook.started_at,
    finished_at: freshBook.finished_at,
    is_private: freshBook.is_private,
    is_shared: freshBook.is_shared,
    is_mine: freshBook.is_mine,
    owner_id: freshBook.owner_id,
    owner_name: freshBook.owner_name,
    wishlist_rank: freshBook.wishlist_rank,
    library_due_at: freshBook.library_due_at,
    lent_to: freshBook.lent_to,
    lent_at: freshBook.lent_at,
    plan_target_date: freshBook.plan_target_date ?? null,
    plan_paused: Boolean(freshBook.plan_paused),
    has_cover: freshBook.has_cover,
    cover_version: freshBook.cover_version,
    formats: freshBook.formats || [],
    file_count: freshBook.file_count ?? (freshBook.files ? freshBook.files.length : 0),
    shelf_ids: freshBook.shelf_ids || [],
    read_count: freshBook.read_count ?? 0,
  };
}
