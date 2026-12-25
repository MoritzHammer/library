// Bretter der Buchrücken-Ansicht: Reihenfolge, Sortierung und Gruppen.
import { saveUiPref } from './ui-sync.js';

const ORDER_KEY = 'bib_spine_board_order';

const COLLAPSED_KEY = 'bib_spine_collapsed';

function readBoardOrder() {
  try {
    const raw = localStorage.getItem(ORDER_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function writeBoardOrder(order) {
  try {
    localStorage.setItem(ORDER_KEY, JSON.stringify(order));
  } catch {
    // Ignorieren, falls Speicher gesperrt ist.
  }
  saveUiPref({ spineBoardOrder: order });
}

export function readCollapsedSet() {
  try {
    const raw = localStorage.getItem(COLLAPSED_KEY);
    if (raw == null) return new Set(['unread']);
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? new Set(parsed.filter((x) => typeof x === 'string'))
      : new Set(['unread']);
  } catch {
    return new Set(['unread']);
  }
}

export function writeCollapsedSet(set) {
  const arr = [...set];
  try {
    localStorage.setItem(COLLAPSED_KEY, JSON.stringify(arr));
  } catch {
    // Ignorieren, falls Speicher gesperrt ist.
  }
  saveUiPref({ spineCollapsed: arr });
}


function seriesNumValue(book) {
  const raw = book.series_index ?? book.series_number;
  if (raw == null || raw === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

export function formatSeriesNum(book) {
  const raw = book.series_index ?? book.series_number;
  if (raw == null || raw === '') return '';
  return String(raw).replace(/\.0$/, '');
}

function compareByTitle(a, b) {
  return String(a.title || '').localeCompare(String(b.title || ''), 'de');
}

// Hält Bücher derselben Serie direkt beieinander (innerhalb der Serie aufsteigend nach Band).
function groupSeriesInOrder(list, baseCompare) {
  const sorted = [...list].sort(baseCompare);
  const bySeries = new Map();
  for (const b of sorted) {
    const s = String(b.series || '').trim();
    if (!s) continue;
    if (!bySeries.has(s)) bySeries.set(s, []);
    bySeries.get(s).push(b);
  }
  for (const group of bySeries.values()) {
    group.sort((a, b) => {
      const na = seriesNumValue(a) ?? 9999;
      const nb = seriesNumValue(b) ?? 9999;
      return na - nb || compareByTitle(a, b);
    });
  }
  const seenSeries = new Set();
  const out = [];
  for (const b of sorted) {
    const s = String(b.series || '').trim();
    if (!s) {
      out.push(b);
    } else if (!seenSeries.has(s)) {
      seenSeries.add(s);
      out.push(...bySeries.get(s));
    }
  }
  return out;
}

export function bookInShelf(book, shelf) {
  if (Array.isArray(shelf.book_ids) && shelf.book_ids.includes(book.id)) return true;
  return Array.isArray(book.shelf_ids) && book.shelf_ids.includes(shelf.id);
}

function compareBooksBySort(a, b, sort) {
  switch (sort) {
    case 'added_asc':
      return String(a.added_at || a.created_at || '').localeCompare(String(b.added_at || b.created_at || '')) || compareByTitle(a, b);
    case 'rating':
      return (Number(b.rating) || 0) - (Number(a.rating) || 0) || compareByTitle(a, b);
    case 'finished':
      return String(b.finished_at || b.updated_at || '').localeCompare(String(a.finished_at || a.updated_at || '')) || compareByTitle(a, b);
    case 'time_short':
      return (Number(a.page_count) || 99999) - (Number(b.page_count) || 99999) || compareByTitle(a, b);
    case 'wishlist_rank':
      return (Number(b.wishlist_rank) || 0) - (Number(a.wishlist_rank) || 0) || compareByTitle(a, b);
    case 'tag': {
      const ta = String(a.tags?.[0]?.name || '\uffff');
      const tb = String(b.tags?.[0]?.name || '\uffff');
      return ta.localeCompare(tb, 'de') || compareByTitle(a, b);
    }
    case 'added_desc':
      return String(b.added_at || b.created_at || '').localeCompare(String(a.added_at || a.created_at || '')) || compareByTitle(a, b);
    case 'title':
    default:
      return compareByTitle(a, b);
  }
}

function sortBoardBooks(list, sort, defaultSortFn, groupSeries = true) {
  if (sort && sort !== 'added_desc' && sort !== 'title') {
    return [...list].sort((a, b) => compareBooksBySort(a, b, sort));
  }
  if (sort === 'added_desc' && !groupSeries) {
    return [...list].sort((a, b) => compareBooksBySort(a, b, 'added_desc'));
  }
  if (groupSeries) {
    return groupSeriesInOrder(list, defaultSortFn);
  }
  return [...list].sort(defaultSortFn);
}

export function buildBoards(books, shelves, sort = '') {
  const boards = [];
  const collapsedSet = readCollapsedSet();

  const reading = sortBoardBooks(
    books.filter((b) => b.status === 'reading'),
    sort,
    compareByTitle,
    true,
  );
  if (reading.length > 0) {
    boards.push({ id: 'reading', title: 'Wird gelesen', books: reading, collapsed: collapsedSet.has('reading') });
  }

  const waitlist = sortBoardBooks(
    books.filter((b) => b.status !== 'read' && b.status !== 'reading' && b.ownership !== 'none' && b.wishlist_rank != null),
    sort,
    (a, b) => (Number(b.wishlist_rank) - Number(a.wishlist_rank)) || compareByTitle(a, b),
    true,
  );
  if (waitlist.length > 0) {
    boards.push({ id: 'waitlist', title: 'Warteliste & Lesepriorität', books: waitlist, collapsed: collapsedSet.has('waitlist') });
  }

  const read = sortBoardBooks(
    books.filter((b) => b.status === 'read'),
    sort,
    (a, b) => {
      const da = String(a.finished_at || a.updated_at || a.created_at || '');
      const db = String(b.finished_at || b.updated_at || b.created_at || '');
      return db.localeCompare(da) || compareByTitle(a, b);
    },
    false,
  );
  if (read.length > 0) {
    boards.push({ id: 'read', title: 'Gelesen', books: read, collapsed: collapsedSet.has('read') });
  }

  for (const sh of shelves || []) {
    const id = `shelf:${sh.id}`;
    const shelfBooks = sortBoardBooks(
      books.filter((b) => bookInShelf(b, sh)),
      sort,
      compareByTitle,
      true,
    );
    if (shelfBooks.length > 0) {
      boards.push({ id, title: sh.name || 'Regal', books: shelfBooks, collapsed: collapsedSet.has(id) });
    }
  }

  const unread = sortBoardBooks(
    books.filter((b) => b.status === 'unread'),
    sort,
    compareByTitle,
    true,
  );
  if (unread.length > 0) {
    boards.push({ id: 'unread', title: 'Ungelesen', books: unread, collapsed: collapsedSet.has('unread') });
  }

  return sortBoardsBySavedOrder(boards);
}

function sortBoardsBySavedOrder(defaultBoards) {
  const saved = readBoardOrder();
  if (!saved.length) return defaultBoards;
  const orderMap = new Map(saved.map((id, idx) => [id, idx]));
  const known = defaultBoards
    .filter((b) => orderMap.has(b.id))
    .sort((a, b) => orderMap.get(a.id) - orderMap.get(b.id));
  const result = [...known];
  defaultBoards.forEach((b, defaultIdx) => {
    if (!orderMap.has(b.id)) {
      result.splice(Math.min(defaultIdx, result.length), 0, b);
    }
  });
  return result;
}
