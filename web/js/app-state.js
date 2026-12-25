// Zustand der App, Regal-Regeln und Filter der Bücherseite.
import { bookAgeLabel as bookAgeLabelBase, daysSince, statusLabel } from './ui.js';
import { totalMinutesForSort } from './reading-time.js';
import { groupEditionsOn } from './works.js';

export const state = {
  me: null,
  books: [],
  shelves: [],
  tags: [],
  quotes: [],
  featuredQuoteIdx: 0,
  // scope/owner wirken serverseitig: 'mine' ist Standard, fremde Bücher erscheinen nur bei freigegebenen Büchern und gewähltem Filter.
  filter: { q: '', status: 'all', genre: 'all', shelf: 'all', files: 'all', sort: 'added_desc', view: 'shelves', scope: 'mine', owner: 'all', tags: [] },
  mobileFiltersOpen: false,
  // T27: Schnell-hinzufügen-Leiste; null = noch nicht geladen (Standard: sichtbar).
  quickAddHidden: null,
  quickAddDraft: '',
  stats: { year: String(new Date().getFullYear()), mode: 'finished', initialized: false },
  discoverMood: 'all',
  bulkMode: false,
  selectedIds: new Set(),
  gridLimit: null,
  activeScanner: null,
  cleanupView: null,
};

const SHELF_GRID_INITIAL = 24;
const SHELF_GRID_STEP = 60;
const GRID_INITIAL = 120;
const GRID_STEP = 120;

// ─── OVERVIEW TAB (NETFLIX SHELVES + PINNED SHELVES + FILTERABLE GRID + SERIES) ───
export function allGenres() {
  const set = new Set();
  for (const b of state.books) for (const g of b.genres || []) set.add(g);
  return [...set].sort((a, b) => a.localeCompare(b, 'de'));
}

export function parseSmartRule(raw) {
  if (!raw) return null;
  if (typeof raw === 'object') return raw;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export function matchesSmartRule(book, rule) {
  if (!book || !rule) return false;
  if (book.is_mine === false) return false;
  if (rule.status && String(book.status || '').toLowerCase() !== String(rule.status).toLowerCase()) return false;
  if (rule.ownership) {
    const own = book.ownership || 'none';
    const req = String(rule.ownership).toLowerCase();
    if (req === 'physical' && own !== 'physical' && own !== 'both') return false;
    if (req === 'digital' && own !== 'digital' && own !== 'both') return false;
    if (req === 'both' && own !== 'both') return false;
    if (req === 'library' && own !== 'library') return false;
    if (req === 'none' && own !== 'none') return false;
  }
  if (rule.max_pages != null) {
    if (!(book.page_count > 0 && book.page_count <= Number(rule.max_pages))) return false;
  }
  if (rule.min_rating != null) {
    if (!(book.rating != null && book.rating >= Number(rule.min_rating))) return false;
  }
  if (rule.min_wishlist_rank != null) {
    if (!(book.wishlist_rank != null && book.wishlist_rank >= Number(rule.min_wishlist_rank))) return false;
  }
  if (rule.genre) {
    const gTarget = String(rule.genre).trim().toLowerCase();
    if (!(book.genres || []).some((g) => String(g).trim().toLowerCase() === gTarget)) return false;
  }
  if (rule.q) {
    const needle = String(rule.q).trim().toLowerCase();
    if (needle) {
      const hay = [book.title, book.subtitle, ...(book.authors || []), ...(book.genres || []), book.series]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (!hay.includes(needle)) return false;
    }
  }
  return true;
}

export function bookInShelf(book, shelf) {
  if (!shelf) return false;
  if (shelf.filter_rule) {
    if (book.is_mine === false) return false;
    const rule = parseSmartRule(shelf.filter_rule);
    if (rule) return matchesSmartRule(book, rule);
    return Array.isArray(shelf.book_ids) && shelf.book_ids.includes(book.id);
  }
  return (book.shelf_ids || []).includes(shelf.id);
}

export function smartRuleSummary(raw) {
  const r = parseSmartRule(raw);
  if (!r) return '';
  const parts = [];
  if (r.status) parts.push(statusLabel(r.status));
  if (r.ownership) {
    const ownMap = {
      digital: 'Digital',
      physical: 'Physisch',
      both: 'Digital + Physisch',
      library: 'Bücherei',
      none: 'Ohne Besitz',
    };
    parts.push(ownMap[r.ownership] || r.ownership);
  }
  if (r.max_pages != null) parts.push(`max. ${r.max_pages} S.`);
  if (r.min_rating != null) parts.push(`ab ${(r.min_rating / 2).toFixed(1).replace('.', ',')} ★`);
  if (r.min_wishlist_rank != null) parts.push(`Prio ab ${r.min_wishlist_rank}`);
  if (r.genre) parts.push(r.genre);
  if (r.q) parts.push(`„${r.q}“`);
  return parts.join(' · ');
}

export const bookAgeLabel = (book) => bookAgeLabelBase(book, state.me?.wishlist_shelf_id);

function firstTagName(book) {
  const names = (book.tags || []).map((t) => t.name).sort((x, y) => x.localeCompare(y, 'de'));
  return names.length ? names[0] : null;
}

export function filteredBooks() {
  const f = state.filter;
  const q = f.q.trim().toLowerCase();
  const wlId = state.me?.wishlist_shelf_id;
  const activeShelf = f.shelf !== 'all' ? state.shelves.find((s) => s.id === f.shelf) : null;
  let list = state.books.filter((b) => {
    if (f.status !== 'all' && b.status !== f.status) return false;
    if (f.genre !== 'all' && !(b.genres || []).includes(f.genre)) return false;
    if (f.shelf !== 'all' && (!activeShelf || !bookInShelf(b, activeShelf))) return false;
    // Mehrere Tags wirken als UND: das Buch braucht alle gewählten Tags.
    if (f.tags.length && !f.tags.every((tid) => (b.tags || []).some((t) => t.id === tid))) return false;
    if (f.files === 'with' && !(b.formats && b.formats.length)) return false;
    if (f.files === 'without' && b.formats && b.formats.length) return false;
    if (f.files === 'physical' && b.ownership !== 'physical' && b.ownership !== 'both') return false;
    if (f.files === 'digital' && b.ownership !== 'digital' && b.ownership !== 'both') return false;
    if (f.files === 'library' && b.ownership !== 'library') return false;
    if (f.files === 'due' && !(b.ownership === 'library' && b.library_due_at)) return false;
    if (f.files === 'lent' && !b.lent_to) return false;
    if (f.files === 'private' && !b.is_private) return false;
    if (f.files === 'wishlist' && !(wlId && (b.shelf_ids || []).includes(wlId))) return false;
    if (f.files === 'next' && !(b.status !== 'read' && b.status !== 'reading' && b.ownership !== 'none' && b.wishlist_rank != null)) return false;
    if (f.files === 'stale_unread') {
      const d = daysSince(b.added_at || b.created_at);
      if (!(b.status === 'unread' && b.ownership !== 'none' && d != null && d >= 365)) return false;
    }
    if (f.files === 'stale_wishlist') {
      const d = daysSince(b.added_at || b.created_at);
      if (!(wlId && (b.shelf_ids || []).includes(wlId) && d != null && d >= 180)) return false;
    }
    if (f.files === 'stale_reading') {
      const d = daysSince(b.started_at || b.added_at || b.created_at);
      if (!(b.status === 'reading' && d != null && d >= 90)) return false;
    }
    if (q) {
      const tagNames = (b.tags || []).map((t) => t.name);
      if (q.startsWith('#')) {
        // "#name" sucht nur in den Tags
        const needle = q.slice(1).trim();
        if (!needle || !tagNames.some((n) => n.toLowerCase().includes(needle))) return false;
      } else {
        const hay = [b.title, b.subtitle, ...(b.authors || []), ...(b.genres || []), b.series, b.lent_to, ...tagNames]
          .filter(Boolean).join(' ').toLowerCase();
        if (!hay.includes(q)) return false;
      }
    }
    return true;
  });

  const isWishlistFilter = f.files === 'wishlist' || f.files === 'next' || (wlId && f.shelf === wlId);
  const isUnreadFilter = f.status === 'unread';
  const effectiveSort = (isWishlistFilter || isUnreadFilter) && f.sort === 'added_desc'
    ? 'wishlist_rank'
    : f.sort;
  const cmp = {
    added_desc: (a, b) => (b.added_at || '').localeCompare(a.added_at || '') || b.created_at.localeCompare(a.created_at),
    added_asc: (a, b) => (a.added_at || '').localeCompare(b.added_at || '') || a.created_at.localeCompare(b.created_at),
    title: (a, b) => a.title.localeCompare(b.title, 'de'),
    rating: (a, b) => (b.rating || 0) - (a.rating || 0) || a.title.localeCompare(b.title, 'de'),
    finished: (a, b) => (b.finished_at || '').localeCompare(a.finished_at || '') || b.created_at.localeCompare(a.created_at),
    // Kurze Bücher zuerst (nach Gesamtlesezeit); ohne Seitenzahl ans Ende.
    time_short: (a, b) => totalMinutesForSort(a) - totalMinutesForSort(b) || a.title.localeCompare(b.title, 'de'),
    wishlist_rank: (a, b) => (b.wishlist_rank || 0) - (a.wishlist_rank || 0) || (b.added_at || '').localeCompare(a.added_at || '') || b.created_at.localeCompare(a.created_at),
    // Alphabetisch nach dem ersten Tag; Bücher ohne Tag ans Ende.
    tag: (a, b) => {
      const ta = firstTagName(a);
      const tb = firstTagName(b);
      if (ta === null && tb === null) return a.title.localeCompare(b.title, 'de');
      if (ta === null) return 1;
      if (tb === null) return -1;
      return ta.localeCompare(tb, 'de') || a.title.localeCompare(b.title, 'de');
    },
  }[effectiveSort] || ((a, b) => 0);

  return [...list].sort(cmp);
}

export function activeFilterCount() {
  const f = state.filter;
  let n = 0;
  if (f.scope !== 'mine') n += 1;
  if (f.owner !== 'all') n += 1;
  if (f.status !== 'all') n += 1;
  if (f.genre !== 'all') n += 1;
  if (f.shelf !== 'all') n += 1;
  if (f.files !== 'all') n += 1;
  if (f.tags.length) n += 1;
  return n;
}

export function hasActiveFilter() {
  const f = state.filter;
  return Boolean(f.q.trim() || f.status !== 'all' || f.genre !== 'all' || f.shelf !== 'all' || f.files !== 'all' || f.scope !== 'mine' || f.owner !== 'all' || f.tags.length);
}

function isShelvesOverview() {
  return state.filter.view === 'shelves' && !hasActiveFilter();
}

export function defaultGridLimit() {
  return isShelvesOverview() ? SHELF_GRID_INITIAL : GRID_INITIAL;
}

export function gridStepSize() {
  return isShelvesOverview() ? SHELF_GRID_STEP : GRID_STEP;
}

export function resetGridLimit() {
  state.gridLimit = defaultGridLimit();
}

// Ausgaben zusammenfassen (T16): eine Karte je Werk; Zähler und „Weitere“ rechnen mit Karten.
export function editionsGrouped() {
  return groupEditionsOn(state.me?.username);
}
