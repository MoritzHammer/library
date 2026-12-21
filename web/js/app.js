import { api, ApiError } from './api.js';
import { renderDashboardView } from './dashboard.js';
import { renderDiscoverView } from './discover.js';
import { createFeatureModals } from './modals.js';
import { initReadingTimer } from './reading-timer.js';
import { bootPublicView } from './public.js';
import { renderQuotesView } from './quotes.js';
import { renderCircleView } from './circle.js';
import { renderReadDetail } from './group-reads.js';
import { mountReader } from './reader.js';
import { renderStatsView } from './stats.js';
import { syncFavicon } from './brand.js';
import { formatDate, todayIso } from './dates.js';
import { startProgressSync } from './progress-sync.js';
import {
  $,
  ICO,
  bookAgeLabel as bookAgeLabelBase,
  closeModal,
  coverFallbackHtml,
  daysSince,
  daysUntilDue,
  esc,
  fmtDateDe,
  fmtSize,
  fmtStars,
  nextStarRating,
  openModal,
  priorityConfig,
  progressPercent,
  registerModalBeforeClose,
  renderCoverMarkup,
  renderDueBadge,
  renderHalfStars,
  renderPriorityOptions,
  statusLabel,
  toast,
} from './ui.js';
import { createBookDetailModule } from './book-detail.js';
import { syncModeButtons } from './bunt-mode.js';
import { initUserMenus, mountUserMenus } from './user-menu.js';
import { applyBackgroundPrefs, applyPageWidthPrefs } from './ui-prefs.js';
import { initSidebar, refreshSidebar } from './sidebar.js';
import { renderMoreView, syncMehrBadge } from './more.js';
import { renderSearchPage } from './search-page.js';
import { initNavMemory, beginRoute, finishRoute } from './nav-memory.js';
import { initShortcuts } from './shortcuts.js';
import { coverMetaHtml, coverTimeHtml, formatChipHtml } from './cover-badges.js';
import { totalMinutesForSort } from './reading-time.js';
import { createAddBookModule } from './add-book.js';
import { groupEditionsOn, setGroupEditionsOn, collapseEditions, workBadgeHtml } from './works.js';
import { openTagsModal, tagChipHtml } from './tags.js';
import { getCoverPrefs } from './cover-prefs.js';
import { getBooksDisplayMode, setBooksDisplayMode, renderSpineShelvesHtml, wireSpineShelves } from './bookshelf-spines.js';
import { applyServerUiPrefs, saveUiPref } from './ui-sync.js';

const state = {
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

const SHELF_PREVIEW_LIMIT = 8;
const SHELF_GRID_INITIAL = 24;
const SHELF_GRID_STEP = 60;
const GRID_INITIAL = 120;
const GRID_STEP = 120;

// ─── T27: SCHNELL-HINZUFÜGEN-LEISTE (pro Nutzer im Browser gespeichert) ───
function quickAddKey() {
  return `mh_quickadd_hidden:${state.me?.username || '_'}`;
}

// Standard: auf dem Desktop ausgeblendet, auf dem Handy eingeblendet. Eine gespeicherte Wahl ('1' ausgeblendet, '0' eingeblendet) gewinnt immer.
const QUICK_ADD_PHONE_MQ = window.matchMedia('(max-width: 960px)');
function isQuickAddHidden() {
  if (state.quickAddHidden !== null) return state.quickAddHidden;
  let stored = null;
  try { stored = localStorage.getItem(quickAddKey()); } catch { /* Standard gilt */ }
  const hidden = stored === null ? !QUICK_ADD_PHONE_MQ.matches : stored === '1';
  // Erst nach dem Laden des Nutzers merken, sonst würde der Schlüssel ohne Namen gelten.
  if (state.me) state.quickAddHidden = hidden;
  return hidden;
}

function setQuickAddHidden(hidden) {
  state.quickAddHidden = hidden;
  try { localStorage.setItem(quickAddKey(), hidden ? '1' : '0'); } catch { /* nur für diese Sitzung */ }
}

// Wird bei jedem Seitenwechsel ersetzt (freshViewRoot). Wer nach einem await schreibt, merkt sich die eigene Instanz.
let viewRoot = $('#view-root');
const modalBackdrop = $('#modal-backdrop');

registerModalBeforeClose(() => {
  if (state.activeScanner) {
    state.activeScanner.stop();
    state.activeScanner = null;
  }
});

// ─── THEME (SYNCED WITH MORITZHAMMER/INFO VIA localStorage.mh_theme) ───
function applyTheme(night) {
  document.body.classList.toggle('is-night', night);
  syncFavicon(night);
  try { localStorage.setItem('mh_theme', night ? 'night' : 'day'); } catch {}
  syncModeButtons();
}

function initTheme() {
  let saved = null;
  try { saved = localStorage.getItem('mh_theme'); } catch {}
  const night = saved ? saved === 'night' : window.matchMedia('(prefers-color-scheme: dark)').matches;
  applyTheme(night);
  // Tag/Nacht-Umschalter überall (Header-Menü, mobiles Menü, Profileinstellungen) über data-mode-btn.
  document.addEventListener('click', (e) => {
    const btn = e.target instanceof Element ? e.target.closest('[data-mode-btn]') : null;
    if (!btn || btn.dataset.modeBtn === 'bunt') return;
    const nightMode = btn.dataset.modeBtn === 'night';
    applyTheme(nightMode);
    saveUiPref({ theme: nightMode ? 'night' : 'day' });
  });
}

// ─── BOOK CARD RENDERING ───

function renderBookCard(book) {
  const statusBadge = book.status === 'reading'
    ? '<span class="badge badge--reading">Liest</span>'
    : book.status === 'read'
      ? `<span class="badge badge--read">Gelesen${book.read_count > 1 ? ` ×${book.read_count}` : ''}</span>`
      : book.status === 'abandoned'
        ? '<span class="badge badge--abandoned">Abgebrochen</span>'
        : '';
  const wlId = state.me?.wishlist_shelf_id;
  const onWishlist = Boolean(wlId && (book.shelf_ids || []).includes(wlId));
  const prioCfg = priorityConfig(book.status, book.ownership, onWishlist);
  const dueBadge = book.ownership === 'library' && book.library_due_at ? renderDueBadge(book.library_due_at) : '';
  const isWishlistOnly = book.ownership === 'none' && !(book.formats && book.formats.length) && onWishlist;
  // Dateiformate stehen als Chip unten rechts (formatChipHtml); oben bleibt nur der Besitz-Badge ohne Dateien.
  const hasFormats = Boolean(book.formats && book.formats.length);
  const formatBadge = hasFormats
    ? ''
    : book.ownership === 'physical'
      ? '<span class="badge badge--nofile">Physisch</span>'
      : book.ownership === 'both'
        ? '<span class="badge badge--nofile">Beides</span>'
        : book.ownership === 'digital'
          ? '<span class="badge badge--nofile">Digital</span>'
          : book.ownership === 'library'
            ? (dueBadge || '<span class="badge badge--library" title="Geliehen aus der Bücherei">Bücherei</span>')
            : onWishlist
              ? (prioCfg.showOnCover && book.wishlist_rank
                  ? `<span class="badge badge--wish" title="${esc(prioCfg.badgeTitlePrefix)} ${book.wishlist_rank} von 10">Wunsch ${book.wishlist_rank}/10</span>`
                  : '<span class="badge badge--wish">Wunsch</span>')
              : '<span class="badge badge--nofile">Ohne Datei</span>';
  const priorityBadge = (!isWishlistOnly && prioCfg.showOnCover && book.wishlist_rank)
    ? `<span class="badge badge--prio" title="${esc(prioCfg.badgeTitlePrefix)} ${book.wishlist_rank} von 10">${esc(prioCfg.badgePrefix)} ${book.wishlist_rank}/10</span>`
    : '';
  const privateBadge = book.is_private
    ? '<span class="badge badge--private" title="Privat (nicht öffentlich sichtbar)">Privat</span>'
    : '';
  const sharedBadge = book.is_mine === false
    ? `<span class="badge badge--foreign" title="Freigegeben von ${esc(book.owner_name || 'einem anderen Nutzer')}">von ${esc(book.owner_name || 'anderem Nutzer')}</span>`
    : (book.is_shared
      ? '<span class="badge badge--shared" title="Für andere Nutzer freigegeben">Geteilt</span>'
      : '');
  const lentBadge = book.lent_to
    ? `<span class="badge badge--lent" title="Verliehen an ${esc(book.lent_to)}${book.lent_at ? ` seit ${fmtDateDe(book.lent_at)}` : ''}">Verliehen</span>`
    : '';
  const pct = progressPercent(book);
  const selected = state.bulkMode && state.selectedIds.has(book.id);
  const showAdded = state.filter.sort === 'added_desc' || state.filter.sort === 'added_asc';
  const footLeft = pct !== null
    ? `Seite ${book.current_page} von ${book.page_count}`
    : showAdded && book.added_at
      ? fmtDateDe(book.added_at)
      : (book.page_count ? `${book.page_count} Seiten` : '');

  return `
    <article class="book-card${selected ? ' is-selected' : ''}" data-card-id="${esc(book.id)}">
      <a class="book-card-link book-card-link--stretched" href="#/book/${esc(book.id)}" data-card-link="${esc(book.id)}">
        <div class="book-title">${esc(book.title)}</div>
        <div class="book-author">${esc((book.authors || []).join(', ') || 'Unbekannter Autor')}</div>
        <div class="book-foot">
          <span>${esc(footLeft)}</span>
          <span class="star-inline">${fmtStars(book.rating)}</span>
        </div>
      </a>
      <div class="book-cover-wrap">
        <div class="book-cover-frame">
          ${renderCoverMarkup(book, true)}
          ${formatChipHtml(book)}
          ${coverMetaHtml(book)}
          ${coverTimeHtml(book)}
          ${state.bulkMode ? `<span class="select-check" aria-hidden="true">${selected ? '✓' : ''}</span>` : ''}
          <div class="cover-badges">
            <span class="cover-badge-stack">${state.bulkMode ? '' : `${statusBadge}${priorityBadge}${privateBadge}${sharedBadge}${lentBadge}${workBadgeHtml(book, editionsGrouped())}`}</span>
          </div>
          ${hasFormats || !formatBadge ? '' : `<span class="cover-own">${formatBadge}</span>`}
          ${pct !== null ? `<div class="cover-progress" title="${pct}% gelesen"><div class="cover-progress-fill" style="width:${pct}%"></div></div>` : ''}
        </div>
      </div>
    </article>`;
}

// ─── OVERVIEW TAB (NETFLIX SHELVES + PINNED SHELVES + FILTERABLE GRID + SERIES) ───
function allGenres() {
  const set = new Set();
  for (const b of state.books) for (const g of b.genres || []) set.add(g);
  return [...set].sort((a, b) => a.localeCompare(b, 'de'));
}

function parseSmartRule(raw) {
  if (!raw) return null;
  if (typeof raw === 'object') return raw;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function matchesSmartRule(book, rule) {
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

function bookInShelf(book, shelf) {
  if (!shelf) return false;
  if (shelf.filter_rule) {
    if (book.is_mine === false) return false;
    const rule = parseSmartRule(shelf.filter_rule);
    if (rule) return matchesSmartRule(book, rule);
    return Array.isArray(shelf.book_ids) && shelf.book_ids.includes(book.id);
  }
  return (book.shelf_ids || []).includes(shelf.id);
}

function smartRuleSummary(raw) {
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

const bookAgeLabel = (book) => bookAgeLabelBase(book, state.me?.wishlist_shelf_id);

function firstTagName(book) {
  const names = (book.tags || []).map((t) => t.name).sort((x, y) => x.localeCompare(y, 'de'));
  return names.length ? names[0] : null;
}

function filteredBooks() {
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

// Besitzer-Auswahl für die Ansichten „Geteilt“ und „Alle“ (nur Besitzer, deren Bücher gerade sichtbar sind).
function ownerFilterHtml(f) {
  const owners = new Map();
  for (const b of state.books) {
    if (b.is_mine === false && b.owner_id != null) owners.set(String(b.owner_id), b.owner_name || `Nutzer ${b.owner_id}`);
  }
  if (f.owner !== 'all' && !owners.has(String(f.owner))) owners.set(String(f.owner), 'Gewählter Besitzer');
  return `
        <select id="filter-owner" class="select" aria-label="Nach Besitzer filtern">
          <option value="all">Alle Besitzer</option>
          ${[...owners.entries()].map(([id, name]) => `<option value="${esc(id)}" ${String(f.owner) === id ? 'selected' : ''}>${esc(name)}</option>`).join('')}
        </select>`;
}

function activeFilterCount() {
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

function hasActiveFilter() {
  const f = state.filter;
  return Boolean(f.q.trim() || f.status !== 'all' || f.genre !== 'all' || f.shelf !== 'all' || f.files !== 'all' || f.scope !== 'mine' || f.owner !== 'all' || f.tags.length);
}

function isShelvesOverview() {
  return state.filter.view === 'shelves' && !hasActiveFilter();
}

function defaultGridLimit() {
  return isShelvesOverview() ? SHELF_GRID_INITIAL : GRID_INITIAL;
}

function gridStepSize() {
  return isShelvesOverview() ? SHELF_GRID_STEP : GRID_STEP;
}

function resetGridLimit() {
  state.gridLimit = defaultGridLimit();
}

function gridMoreButtonHtml(shown, total, step) {
  if (shown >= total) return '';
  const next = Math.min(step, total - shown);
  return `<div class="pub-more" id="overview-grid-more-wrap"><button type="button" class="btn btn--outline btn--sm" id="overview-grid-more" title="Weitere Bücher im Raster laden">Weitere ${next} anzeigen <span class="meta-label">(${shown} von ${total})</span></button></div>`;
}

// Ausgaben zusammenfassen (T16): eine Karte je Werk; Zähler und „Weitere“ rechnen mit Karten.
function editionsGrouped() {
  return groupEditionsOn(state.me?.username);
}

function overviewGridHtml(list) {
  const limit = state.gridLimit ?? defaultGridLimit();
  const cards = collapseEditions(list, editionsGrouped());
  const shown = cards.slice(0, limit);
  return `<div class="book-grid" id="overview-book-grid">${shown.map(renderBookCard).join('')}</div>${gridMoreButtonHtml(shown.length, cards.length, gridStepSize())}`;
}

function renderShelf(title, subtitle, books, opts = {}) {
  if (!books.length) return '';
  const shown = opts.limit && books.length > opts.limit ? books.slice(0, opts.limit) : books;
  const allBtn = opts.openAll && books.length > shown.length
    ? `<button type="button" class="btn btn--outline btn--sm" data-shelf-open="${esc(opts.openAll.type)}" data-shelf-val="${esc(opts.openAll.value)}" title="Alle ${books.length} Bücher in diesem Bereich anzeigen">Alle ${books.length}</button>`
    : '';
  const pinBtn = opts.shelfId
    ? `<button type="button" class="btn btn--outline btn--sm shelf-pin-btn" data-toggle-pin="${esc(opts.shelfId)}" data-pinned="${opts.isPinned ? '1' : '0'}" aria-pressed="${opts.isPinned ? 'true' : 'false'}" title="${opts.isPinned ? 'Regal lösen' : 'Regal anpinnen'}">${opts.isPinned ? 'Angepinnt' : 'Anpinnen'}</button>`
    : '';
  const smartBadge = opts.isSmart
    ? '<span class="badge badge--reading">Intelligent</span>'
    : '';
  return `
    <section class="shelf-section">
      <div class="shelf-header">
        <div class="shelf-header-left">
          <h2 class="shelf-title">${esc(title)}</h2>
          ${smartBadge}
          <span class="meta-label">${esc(subtitle)}</span>
        </div>
        <div class="shelf-nav">
          ${allBtn}
          ${pinBtn}
          <button type="button" class="icon-btn" data-scroll="-1" aria-label="Nach links scrollen" title="Nach links scrollen"><span aria-hidden="true">←</span></button>
          <button type="button" class="icon-btn" data-scroll="1" aria-label="Nach rechts scrollen" title="Nach rechts scrollen"><span aria-hidden="true">→</span></button>
        </div>
      </div>
      <div class="shelf-row">
        ${shown.map(renderBookCard).join('')}
      </div>
    </section>`;
}

function renderSeriesTrackerHtml(list) {
  const groups = new Map();
  for (const b of list) {
    const raw = (b.series || '').trim();
    if (!raw) continue;
    const key = raw.toLowerCase();
    if (!groups.has(key)) groups.set(key, { name: raw, books: [] });
    groups.get(key).books.push(b);
  }
  const seriesList = [...groups.values()].sort((a, b) => a.name.localeCompare(b.name, 'de'));

  const headerBar = `
    <div class="shelf-header" style="margin-bottom:16px;">
      <div class="shelf-header-left">
        <h2 class="shelf-title">Buchserien</h2>
        <span class="meta-label">${seriesList.length} ${seriesList.length === 1 ? 'Serie' : 'Serien'}</span>
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:8px;">
        <button type="button" class="btn btn--primary btn--sm" id="btn-new-series-manual" title="Bücher manuell einer Serie zuordnen">+ Bücher zu Serie zuordnen</button>
      </div>
    </div>`;

  if (!seriesList.length) {
    return `
      ${headerBar}
      <div class="state-box">
        <h2 class="serif-heading">Noch keine Buchserien gepflegt.</h2>
        <p class="body-copy">Kein Buch in dieser Ansicht ist einer Serie zugeordnet. Ordne Bücher manuell einer Serie zu oder prüfe Serienteile im Buchdetail.</p>
        <div class="form-actions">
          <button type="button" class="btn btn--primary btn--sm" id="series-empty-assign" title="Bücher manuell einer Serie zuordnen">+ Bücher zu Serie zuordnen</button>
        </div>
      </div>`;
  }
  return `
    ${headerBar}
    <div class="series-tracker-list">
      ${seriesList.map((grp, idx) => {
        const sorted = [...grp.books].sort((a, b) => (a.series_index ?? 9999) - (b.series_index ?? 9999) || a.title.localeCompare(b.title, 'de'));
        const readCnt = sorted.filter((b) => b.status === 'read').length;
        const pct = Math.round((readCnt / sorted.length) * 100);
        const rated = sorted.filter((b) => b.rating);
        const avg = rated.length ? (rated.reduce((s, b) => s + b.rating, 0) / rated.length / 2).toFixed(1).replace('.', ',') : null;
        const primaryAuthor = sorted.find((b) => b.authors && b.authors.length)?.authors[0] || '';
        const seedBookId = sorted[0]?.id || '';

        const intVols = new Set(
          sorted
            .map((b) => b.series_index)
            .filter((n) => typeof n === 'number' && Number.isFinite(n) && n >= 1 && Math.abs(n - Math.round(n)) < 0.01)
            .map((n) => Math.round(n)),
        );
        const maxVol = intVols.size ? Math.max(...intVols) : 0;
        const missing = [];
        for (let i = 1; i <= Math.min(maxVol, 30); i += 1) {
          if (!intVols.has(i)) missing.push(i);
        }
        const nextVol = maxVol > 0 ? maxVol + 1 : sorted.length + 1;
        const nextUnread = sorted.find((b) => b.status === 'reading') || sorted.find((b) => b.status === 'unread');

        return `
          <section class="panel series-card" aria-label="Buchserie ${esc(grp.name)}">
            <div class="series-card-head">
              <div>
                <h2 class="shelf-title">${esc(grp.name)}</h2>
                <span class="meta-label">
                  ${readCnt} von ${sorted.length} gelesen (${pct}%)${avg ? `, Ø ${avg} ★` : ''}${primaryAuthor ? `, ${esc(primaryAuthor)}` : ''}
                </span>
              </div>
              <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
                ${nextUnread ? `<a href="#/book/${esc(nextUnread.id)}" class="btn btn--primary btn--sm" title="${esc(nextUnread.title)}">${nextUnread.status === 'reading' ? 'Weiterlesen' : 'Nächster Band'}${nextUnread.series_index != null ? ` #${esc(String(nextUnread.series_index).replace(/\.0$/, ''))}` : ''}</a>` : ''}
                ${missing.length ? `<span class="badge badge--abandoned">Fehlt: Band ${missing.join(', ')}</span>` : ''}
                <button type="button" class="btn btn--outline btn--sm" data-discover-series="${esc(grp.name)}" data-discover-book="${esc(seedBookId)}" data-discover-author="${esc(primaryAuthor)}" data-discover-idx="${idx}" title="Weitere Bände dieser Serie über API suchen">
                  Weitere Bände (API)
                </button>
                <button type="button" class="btn btn--outline btn--sm" data-edit-series="${esc(grp.name)}" title="Bücher dieser Serie bearbeiten">
                  Bücher auswählen
                </button>
                <button type="button" class="btn btn--outline btn--sm" data-search-series="${esc(`${grp.name} ${missing.length ? missing[0] : nextVol}`)}" title="Fehlenden Band online suchen">
                  Band ${missing.length ? missing[0] : nextVol} suchen
                </button>
              </div>
            </div>
            <div class="bar-track" style="margin-bottom:16px;">
              <div class="bar-fill bar-fill--blue" style="width:${pct}%"></div>
            </div>
            <div class="shelf-row">
              ${sorted.map((b) => `
                <div class="series-item-wrap">
                  ${b.series_index != null ? `<span class="meta-label series-vol-tag">Band ${esc(String(b.series_index).replace(/\.0$/, ''))}</span>` : ''}
                  ${renderBookCard(b)}
                </div>
              `).join('')}
            </div>
            <div class="series-discover-box" id="series-discover-${idx}" hidden style="margin-top:16px;padding-top:14px;border-top:1px solid var(--line);"></div>
          </section>`;
      }).join('')}
    </div>`;
}

function buildOverviewContentHtml(list) {
  const f = state.filter;
  const total = state.books.length;
  if (total === 0) {
    return `
      <div class="state-box">
        <h2 class="serif-heading">Deine Bibliothek ist noch leer.</h2>
        <p class="body-copy">Es sind noch keine Bücher hinterlegt. Lade EPUB/MOBI-Dateien hoch, scanne eine ISBN oder importiere bestehende Listen.</p>
        <div class="form-actions">
          <button type="button" class="btn btn--primary" id="empty-upload" title="E-Book-Dateien oder ZIP hochladen">Dateien hochladen</button>
          <button type="button" class="btn btn--outline" id="empty-search" title="Buch online suchen oder ISBN scannen">Buch suchen / ISBN scannen</button>
          <button type="button" class="btn btn--outline" id="empty-tools" title="BookBuddy+ oder CSV importieren">BookBuddy+ / CSV-Import</button>
        </div>
      </div>`;
  }
  if (list.length === 0) {
    return `
      <div class="state-box">
        <h2 class="serif-heading">Keine Treffer für diesen Filter.</h2>
        <p class="body-copy">Die gewählte Kombination aus Suchbegriff, Regal oder Status trifft auf kein Buch zu. Setze die Filter zurück, um wieder deinen Bestand zu sehen.</p>
        <button type="button" class="btn btn--outline" id="reset-filters" title="Alle Filter zurücksetzen">Filter zurücksetzen</button>
      </div>`;
  }
  if (f.view === 'series') {
    return renderSeriesTrackerHtml(list);
  }
  if (getBooksDisplayMode() === 'spines') {
    const activeShelves = f.shelf !== 'all'
      ? state.shelves.filter((s) => s.id === f.shelf)
      : state.shelves;
    return renderSpineShelvesHtml({
      books: list,
      shelves: activeShelves,
      placeholderStyle: getCoverPrefs().placeholderStyle,
      sort: f.sort,
    });
  }
  if (f.view === 'shelves' && !hasActiveFilter()) {
    const readingAll = state.books.filter((b) => b.status === 'reading');
    const upNextAll = state.books
      .filter((b) => b.status !== 'read' && b.status !== 'reading' && b.ownership !== 'none' && b.wishlist_rank != null)
      .sort((a, b) => (b.wishlist_rank || 0) - (a.wishlist_rank || 0) || (b.added_at || '').localeCompare(a.added_at || '') || b.created_at.localeCompare(a.created_at));
    const recent = [...state.books]
      .sort((a, b) => (b.added_at || '').localeCompare(a.added_at || '') || b.created_at.localeCompare(a.created_at))
      .slice(0, SHELF_PREVIEW_LIMIT);
    const topRated = state.books
      .filter((b) => (b.rating || 0) >= 8)
      .sort((a, b) => (b.rating || 0) - (a.rating || 0))
      .slice(0, SHELF_PREVIEW_LIMIT);
    const unreadAll = state.books
      .filter((b) => b.status === 'unread')
      .sort((a, b) => (b.wishlist_rank || 0) - (a.wishlist_rank || 0) || (b.added_at || '').localeCompare(a.added_at || '') || b.created_at.localeCompare(a.created_at));

    const pinnedShelves = state.shelves.filter((sh) => sh.is_pinned);
    const unpinnedShelves = state.shelves.filter((sh) => !sh.is_pinned && sh.book_count > 0);
    const pinnedRows = pinnedShelves.map((sh) => {
      let items = state.books.filter((b) => bookInShelf(b, sh));
      if (sh.is_default) {
        items = [...items].sort((a, b) => (b.wishlist_rank || 0) - (a.wishlist_rank || 0) || (b.added_at || '').localeCompare(a.added_at || ''));
      }
      const ruleHint = sh.filter_rule ? smartRuleSummary(sh.filter_rule) : '';
      const subtitle = sh.filter_rule
        ? `${items.length} Treffer${ruleHint ? `, ${ruleHint}` : ''}`
        : `${items.length}`;
      return renderShelf(sh.name, subtitle, items, {
        shelfId: sh.id,
        isPinned: true,
        isSmart: Boolean(sh.filter_rule),
        limit: SHELF_PREVIEW_LIMIT,
        openAll: { type: 'shelf', value: sh.id },
      });
    });

    const otherShelvesStrip = unpinnedShelves.length ? `
      <section class="shelf-section shelf-strip-section" aria-label="Weitere Regale">
        <div class="shelf-header">
          <div class="shelf-header-left">
            <h2 class="shelf-title">Weitere Regale</h2>
            <span class="meta-label">Anpinnen unter „Regale“</span>
          </div>
          <button type="button" class="btn btn--outline btn--sm" id="btn-strip-manage-shelves" title="Eigene Regale verwalten">Verwalten</button>
        </div>
        <div class="shelf-chip-group">
          ${unpinnedShelves.map((sh) => {
            const ruleHint = sh.filter_rule ? smartRuleSummary(sh.filter_rule) : '';
            const tip = sh.filter_rule
              ? `Intelligentes Regal${ruleHint ? `: ${ruleHint}` : ''}`
              : `Regal ${sh.name} filtern`;
            return `<button type="button" class="shelf-toggle" data-quick-shelf="${esc(sh.id)}" title="${esc(tip)}">${sh.filter_rule ? '[Auto] ' : ''}${esc(sh.name)} (${sh.book_count})</button>`;
          }).join('')}
        </div>
      </section>` : '';

    // Top 4 genres with at least 2 books.
    const genreCounts = new Map();
    for (const b of state.books) {
      for (const g of b.genres || []) genreCounts.set(g, (genreCounts.get(g) || 0) + 1);
    }
    const topGenres = [...genreCounts.entries()]
      .filter(([, cnt]) => cnt >= 2)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4);

    return [
      renderShelf('Wird gelesen', `${readingAll.length} aktiv`, readingAll, {
        limit: SHELF_PREVIEW_LIMIT,
        openAll: { type: 'status', value: 'reading' },
      }),
      renderShelf('Als Nächstes', `${upNextAll.length}`, upNextAll, {
        limit: SHELF_PREVIEW_LIMIT,
        openAll: { type: 'files', value: 'next' },
      }),
      ...pinnedRows,
      otherShelvesStrip,
      renderShelf('Zuletzt hinzugefügt', `${recent.length} Bücher`, recent),
      renderShelf('Bestbewertet', '4,0 ★ und höher', topRated),
      renderShelf('Ungelesen', `${unreadAll.length}`, unreadAll, {
        limit: SHELF_PREVIEW_LIMIT,
        openAll: { type: 'status', value: 'unread' },
      }),
      ...topGenres.map(([g, cnt]) => renderShelf(
        g,
        `${cnt} Bücher`,
        state.books.filter((b) => (b.genres || []).includes(g)),
        { limit: SHELF_PREVIEW_LIMIT, openAll: { type: 'genre', value: g } },
      )),
      `
      <section class="shelf-section">
        <div class="shelf-header">
          <div class="shelf-header-left">
            <h2 class="shelf-title">Alle Bücher</h2>
            <span class="meta-label">${list.length} Einträge</span>
          </div>
        </div>
        ${overviewGridHtml(list)}
      </section>`,
    ].join('');
  }

  const activeShelf = f.shelf !== 'all' ? state.shelves.find((s) => s.id === f.shelf) : null;
  const activeRuleHint = activeShelf?.filter_rule ? smartRuleSummary(activeShelf.filter_rule) : '';
  return `
    <div class="shelf-header">
      <div class="shelf-header-left">
        <h2 class="shelf-title">${activeShelf ? esc(activeShelf.name) : (hasActiveFilter() ? 'Suchergebnis' : 'Alle Bücher')}</h2>
        ${activeShelf?.filter_rule ? '<span class="badge badge--reading">Intelligent</span>' : ''}
        <span class="meta-label">${list.length} von ${total}${activeRuleHint ? `, ${esc(activeRuleHint)}` : ''}</span>
      </div>
      ${activeShelf ? `
        <button type="button" class="btn btn--outline btn--sm" data-toggle-pin="${esc(activeShelf.id)}" data-pinned="${activeShelf.is_pinned ? '1' : '0'}" aria-pressed="${activeShelf.is_pinned ? 'true' : 'false'}" title="${activeShelf.is_pinned ? 'Regal lösen' : 'Regal anpinnen'}">
          ${activeShelf.is_pinned ? 'Angepinnt' : 'Anpinnen'}
        </button>
      ` : ''}
    </div>
    ${overviewGridHtml(list)}`;
}

function recomputeShelfCounts() {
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

function upsertBookInState(bookObj) {
  if (!bookObj?.id) return null;
  const idx = state.books.findIndex((b) => b.id === bookObj.id);
  const next = normalizeBookSummary(bookObj, idx >= 0 ? state.books[idx] : null);
  if (idx >= 0) state.books[idx] = next;
  else state.books.unshift(next);
  recomputeShelfCounts();
  return next;
}

// Holt die Lesezeit nach einer Fortschrittsänderung neu (Restzeit und Fertig-Datum ändern sich).
async function refreshReadingTime(bookId) {
  try {
    const fresh = await api.getBook(bookId);
    const b = state.books.find((x) => x.id === bookId);
    if (b && fresh) b.reading_time = fresh.reading_time ?? null;
  } catch {
    // Ohne Netz bleibt die alte Schätzung stehen; sie wird beim nächsten Laden aktualisiert.
  }
}

function applyReadingStateToBook(bookId, saved) {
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

function applyShelvesToBook(bookId, appliedShelfIds) {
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

function applySeriesAssignToState(seriesName, items = [], removeIds = []) {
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

// Filter-Blatt auf dem Handy: schließen und den Fokus zurück zum Filter-Knopf geben.
function closeFilterSheet() {
  if (!state.mobileFiltersOpen) return;
  state.mobileFiltersOpen = false;
  renderOverview();
  requestAnimationFrame(() => $('#btn-mobile-filters')?.focus());
}

function closeMobileFilters() {
  state.mobileFiltersOpen = false;
}

// Alle Filter auf Ausgangswerte setzen (Leerzustand und Filter-Blatt).
async function resetAllFilters() {
  const needsReload = state.filter.scope !== 'mine' || state.filter.owner !== 'all';
  state.filter = { ...state.filter, q: '', status: 'all', genre: 'all', shelf: 'all', files: 'all', scope: 'mine', owner: 'all', tags: [] };
  resetGridLimit();
  if (needsReload) {
    try { await refreshLibrary(); } catch (err) { toast(err.message, 'error'); }
  }
  renderOverview();
}

// „Ausgaben zusammenfassen“ (Seitenleiste und Filter-Blatt).
function toggleEditionsAction() {
  setGroupEditionsOn(state.me?.username, !editionsGrouped());
  resetGridLimit();
  refreshSidebar();
  if (!location.hash || location.hash === '#/') renderOverview();
  else location.hash = '#/';
}

function updateOverviewHeaderMeta() {
  const metaEl = $('#overview-head-meta', viewRoot);
  if (metaEl) {
    metaEl.textContent = `${state.books.length} Bücher`;
  }
  refreshSidebar();
}

function patchOverviewBookCards(bookId) {
  const fresh = state.books.find((x) => x.id === bookId);
  if (!fresh) return false;
  const content = $('#overview-content', viewRoot);
  if (!content) return false;
  const cards = [...content.querySelectorAll(`.book-card[data-card-id="${CSS.escape(bookId)}"]`)];
  if (!cards.length) return false;
  const html = renderBookCard(fresh);
  for (const card of cards) {
    card.outerHTML = html;
  }
  return true;
}

let refreshOverviewSection = () => {
  if (!location.hash || location.hash === '#/') renderOverview();
};

async function refreshBooksAndShelves() {
  const [books, shelves, tags] = await Promise.all([
    api.listBooks({ scope: state.filter.scope, owner: state.filter.owner }),
    api.listShelves(),
    api.listTags().catch(() => []),
  ]);
  state.books = books;
  state.shelves = shelves;
  setTagState(tags);
}

// Tags der Nutzerin; entfernt Filter-Tags, die es nicht mehr gibt.
function setTagState(tags) {
  state.tags = Array.isArray(tags) ? tags : [];
  const known = new Set(state.tags.map((t) => t.id));
  if (state.filter.tags.some((id) => !known.has(id))) {
    state.filter.tags = state.filter.tags.filter((id) => known.has(id));
  }
}

async function runUndoGroup(undoGroupId) {
  try {
    const rep = await api.undoBooks(undoGroupId);
    const restored = Number(rep?.restored_count || 0);
    const conflicts = Array.isArray(rep?.conflicts) ? rep.conflicts : [];
    if (restored > 0) {
      await refreshBooksAndShelves();
      if (!location.hash || location.hash === '#/') renderOverview();
      else if (location.hash.startsWith('#/book/')) {
        const bid = decodeURIComponent(location.hash.slice('#/book/'.length));
        await renderBookDetail(bid);
      }
    }
    if (conflicts.length) {
      const details = conflicts
        .slice(0, 3)
        .map((c) => `${c.title || c.book_id}: ${c.reason}`)
        .join(' | ');
      const more = conflicts.length > 3 ? ` (+${conflicts.length - 3} weitere)` : '';
      toast(
        `${restored ? `${restored} wiederhergestellt, ` : ''}${conflicts.length} Konflikt(e): ${details}${more}`,
        'error',
        { duration: 9000 },
      );
    } else if (restored > 0) {
      toast(`${restored} ${restored === 1 ? 'Buch' : 'Bücher'} wiederhergestellt.`, 'ok');
    } else {
      toast('Keine Änderungen zum Rückgängigmachen gefunden.', 'info');
    }
  } catch (err) {
    toast(err.message || 'Rückgängig fehlgeschlagen.', 'error');
  }
}

function showBulkResultToast(msg, res, requestedCount) {
  const affected = Number(res?.affected || 0);
  if (affected === 0) {
    toast('Keine Bücher geändert.', 'info');
    return;
  }
  const fullMsg = requestedCount > affected
    ? `${msg} (${requestedCount - affected} übersprungen)`
    : msg;
  if (res?.undo_group_id) {
    toast(fullMsg, 'ok', {
      actionLabel: 'Rückgängig',
      actionTitle: 'Letzte Stapel-Aktion rückgängig machen',
      onAction: () => runUndoGroup(res.undo_group_id),
    });
  } else {
    toast(fullMsg, 'ok');
  }
}

// ─── LIEBLINGSZITAT (Übersicht) ───
function quotePool() {
  const favQuotes = (state.quotes || []).filter((q) => q.is_favorite);
  return favQuotes.length ? favQuotes : (state.quotes || []);
}

// Ab dieser Länge wird gekürzt; „Mehr“ klappt das ganze Zitat auf.
const LONG_QUOTE = 160;

function quoteSpotlightHtml() {
  const pool = quotePool();
  const featuredQuote = pool.length ? pool[state.featuredQuoteIdx % pool.length] : null;
  if (!featuredQuote) return '';
  const quotePoolLen = pool.length;
  const isLong = featuredQuote.quote_text.length > LONG_QUOTE;
  return `
      <aside class="quote-spotlight" aria-label="Lieblingszitat">
        <div class="quote-spotlight-head">
          <span class="meta-label">${featuredQuote.is_favorite ? '<span aria-hidden="true">★</span> Lieblingszitat' : 'Zitat'}</span>
          <div style="display:flex;gap:6px;align-items:center;">
            ${quotePoolLen > 1 ? `<button type="button" class="btn btn--outline btn--sm btn-icon-mob" id="btn-next-quote" aria-label="Nächstes Zitat" title="Nächstes Zitat">${ICO.refresh}<span class="btn-lbl">Weiter</span></button>` : ''}
            <a href="#/quotes" class="btn btn--outline btn--sm" title="Alle Zitate öffnen">Alle</a>
          </div>
        </div>
        <blockquote class="quote-spotlight-text${isLong ? ' is-long' : ''}">„${esc(featuredQuote.quote_text)}“</blockquote>
        ${isLong ? '<button type="button" class="dash-quote-more" id="btn-quote-more" aria-expanded="false" hidden>Ganzes Zitat</button>' : ''}
        <div class="quote-spotlight-meta">
          <a href="#/book/${esc(featuredQuote.book_id)}" style="font-weight:700;text-decoration:underline;text-underline-offset:0.2em;">${esc(featuredQuote.book_title)}</a>
          ${featuredQuote.book_authors?.length ? `<span class="meta-label">${esc(featuredQuote.book_authors.join(', '))}</span>` : ''}
          ${featuredQuote.page_ref ? `<span class="meta-label">${esc(featuredQuote.page_ref)}</span>` : ''}
        </div>
      </aside>
`;
}

// Nur das Zitat neu zeichnen, nicht die ganze Übersicht.
function wireQuoteSpotlight(host) {
  if (!host) return;
  // Der Knopf erscheint nur, wenn wirklich etwas fehlt.
  const showMore = () => {
    const text = $('.quote-spotlight-text', host);
    const btn = $('#btn-quote-more', host);
    if (btn && btn.getAttribute('aria-expanded') !== 'true') btn.hidden = text.scrollHeight <= text.clientHeight + 1;
  };
  requestAnimationFrame(showMore);
  new ResizeObserver(showMore).observe(host);
  host.addEventListener('click', (e) => {
    const more = e.target instanceof Element && e.target.closest('#btn-quote-more');
    if (more) {
      const open = $('.quote-spotlight-text', host).classList.toggle('is-open');
      more.setAttribute('aria-expanded', String(open));
      more.textContent = open ? 'Weniger' : 'Ganzes Zitat';
      return;
    }
    if (!(e.target instanceof Element) || !e.target.closest('#btn-next-quote')) return;
    state.featuredQuoteIdx = (state.featuredQuoteIdx + 1) % Math.max(1, quotePool().length);
    host.innerHTML = quoteSpotlightHtml();
    showMore();
    $('#btn-next-quote', host)?.focus();
  });
}

function renderOverview() {
  const f = state.filter;
  const displayMode = getBooksDisplayMode();
  refreshSidebar();
  const genres = allGenres();
  const list = filteredBooks();
  const total = state.books.length;
  const readCount = state.books.filter((b) => b.status === 'read').length;
  const readingCount = state.books.filter((b) => b.status === 'reading').length;
  const filterCnt = activeFilterCount();

  const dueSoonBooks = state.books
    .filter((b) => b.ownership === 'library' && b.library_due_at)
    .map((b) => ({ book: b, diff: daysUntilDue(b.library_due_at) }))
    .filter((x) => x.diff !== null && x.diff <= 7)
    .sort((a, b) => a.diff - b.diff);

  const overdueLentBooks = state.books
    .filter((b) => b.lent_to && b.lent_at)
    .map((b) => {
      const diff = daysUntilDue(b.lent_at);
      return { book: b, daysOut: diff !== null ? -diff : null };
    })
    .filter((x) => x.daysOut !== null && x.daysOut >= 60)
    .sort((a, b) => b.daysOut - a.daysOut);

  const contentHtml = buildOverviewContentHtml(list);

  const selCount = state.selectedIds.size;

  viewRoot.innerHTML = `
    <div class="page-head">
      <div>
        <p class="meta-label" id="overview-head-meta">${total} Bücher</p>
        <h1 class="section-title">BÜCHER</h1>
      </div>
      <div class="page-head-meta">
        <button type="button" class="btn btn--outline btn--sm btn-icon-only" id="btn-toggle-bulk" aria-pressed="${state.bulkMode}" aria-label="${state.bulkMode ? 'Auswahl beenden' : 'Bücher auswählen'}" title="${state.bulkMode ? 'Auswahl beenden' : 'Bücher auswählen'}">
          ${ICO.check}
        </button>
      </div>
    </div>


    ${(state.me?.pending_suggestions || 0) > 0 ? `
      <div class="panel" style="margin-bottom:16px;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;border-left:4px solid var(--red);padding:12px 14px;">
        <strong style="font-size:0.875rem;">${state.me.pending_suggestions} ${state.me.pending_suggestions === 1 ? 'neuer Buchvorschlag' : 'neue Buchvorschläge'}</strong>
        <button type="button" class="btn btn--primary btn--sm" id="btn-banner-suggestions" title="Offene Buchvorschläge ansehen">Ansehen</button>
      </div>
    ` : ''}

    ${(state.me?.is_admin && (state.me?.open_public_requests || 0) > 0) ? `
      <div class="panel" style="margin-bottom:16px;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;border-left:4px solid var(--blue, #1E4D8C);padding:12px 14px;">
        <strong style="font-size:0.875rem;">${state.me.open_public_requests} ${state.me.open_public_requests === 1 ? 'offene Buchanfrage zum Herunterladen' : 'offene Buchanfragen zum Herunterladen'}</strong>
        <button type="button" class="btn btn--primary btn--sm" id="btn-banner-public-requests" title="Offene Buchanfragen ansehen und ablegen">Ansehen &amp; ablegen</button>
      </div>
    ` : ''}

    ${dueSoonBooks.length ? `
      <div class="panel due-alert-strip" role="region" aria-label="Bücherei-Leihfristen">
        <div class="due-alert-left">
          <span class="badge badge--abandoned">Leihfrist</span>
          <div class="due-alert-items">
            ${dueSoonBooks.map(({ book, diff }) => `
              <a href="#/book/${esc(book.id)}" class="due-alert-link">
                <strong>${esc(book.title)}</strong>
                <span class="meta-label">
                  ${diff < 0 ? `überfällig (${Math.abs(diff)} T.)` : diff === 0 ? 'heute' : `noch ${diff} T.`} (${fmtDateDe(book.library_due_at)})
                </span>
              </a>
            `).join('')}
          </div>
        </div>
      </div>
    ` : ''}

    ${overdueLentBooks.length ? `
      <div class="panel due-alert-strip" role="region" aria-label="Lange verliehene Bücher" style="border-left:4px solid var(--yellow);">
        <div class="due-alert-left">
          <span class="badge badge--wish">Verliehen &gt; 60 T.</span>
          <div class="due-alert-items">
            ${overdueLentBooks.map(({ book, daysOut }) => `
              <a href="#/book/${esc(book.id)}" class="due-alert-link">
                <strong>${esc(book.title)}</strong>
                <span class="meta-label">an ${esc(book.lent_to)}, seit ${daysOut} Tagen</span>
              </a>
            `).join('')}
          </div>
        </div>
        <button type="button" class="btn btn--outline btn--sm" id="btn-filter-lent-banner" title="Alle verliehenen Bücher filtern">Alle verliehenen</button>
      </div>
    ` : ''}

    <div class="quick-add-bar" id="quick-add-bar" role="region" aria-label="Schnell hinzufügen"${isQuickAddHidden() ? ' hidden' : ''}>
      <form class="quick-add-form" id="quick-add-form">
        <input type="search" id="quick-add-input" class="input" placeholder="Titel, Autor oder ISBN …" aria-label="Buch oder ISBN suchen zum Hinzufügen" value="${esc(state.quickAddDraft)}" />
        <button type="submit" class="btn btn--outline btn--sm btn-icon-mob" aria-label="Suchen" title="Suchen">${ICO.search}<span class="btn-lbl">Suchen</span></button>
      </form>
      <div class="quick-add-btns">
        <button type="button" class="btn btn--outline btn--sm btn-icon-mob" id="btn-direct-upload" aria-label="Datei oder ZIP hochladen" title="Datei / ZIP hochladen">${ICO.upload}<span class="btn-lbl">Upload</span></button>
        <input type="file" id="direct-upload-input" accept=".epub,.mobi,.azw3,.azw,.prc,.zip" multiple hidden />
        <button type="button" class="btn btn--outline btn--sm btn-icon-mob" id="btn-quick-scan" aria-label="ISBN scannen" title="ISBN-Kamera">${ICO.scan}<span class="btn-lbl">Scan</span></button>
        <button type="button" class="btn btn--outline btn--sm btn-icon-mob" id="btn-quick-more" aria-label="Weitere Importoptionen" title="Mehr Optionen">${ICO.plus}<span class="btn-lbl">Mehr</span></button>
      </div>
    </div>

    <div class="toolbar${state.mobileFiltersOpen ? ' is-filters-open' : ''}">
      <div class="toolbar-primary">
        <div class="search-field">
          <input type="search" id="filter-q" class="input" placeholder="In deinen Büchern suchen …" value="${esc(f.q)}" aria-label="In deinen Büchern suchen" />
        </div>
        <button type="button" class="btn btn--outline btn--sm mobile-filter-toggle" id="btn-mobile-filters" aria-expanded="${state.mobileFiltersOpen}" title="Filter ein- oder ausblenden">
          Filter${filterCnt ? ` (${filterCnt})` : ''}
        </button>
        <div class="seg-group only-mobile mobile-display-toggle" role="group" aria-label="Darstellung der Bücher">
          <button type="button" data-display-mode="cover" aria-pressed="${displayMode === 'cover'}" title="Bücher als Cover anzeigen">Cover</button>
          <button type="button" data-display-mode="spines" aria-pressed="${displayMode === 'spines'}" title="Bücher als Buchrücken im Regal anzeigen">Buchrücken</button>
        </div>
        <button type="button" class="btn btn--outline btn--sm btn-icon-mob quick-add-toggle" id="btn-quick-add-toggle"
          aria-controls="quick-add-bar" aria-expanded="${!isQuickAddHidden()}" aria-label="Schnell hinzufügen"
          title="${isQuickAddHidden() ? 'Schnell hinzufügen einblenden' : 'Schnell hinzufügen ausblenden'}">
          ${ICO.plus}<span class="btn-lbl">Schnell hinzufügen</span>
        </button>
      </div>
      <div class="sheet-scrim" id="filter-sheet-scrim" aria-hidden="true"${state.mobileFiltersOpen ? '' : ' hidden'}></div>
      <div class="toolbar-filters" id="filter-sheet"${state.mobileFiltersOpen ? ' role="dialog" aria-modal="false" aria-label="Filter"' : ''}>
        <div class="sheet-head only-mobile">
          <h2 class="panel-title">Filter</h2>
          <button type="button" class="btn btn--outline btn--sm" id="btn-filter-sheet-close" title="Filter schließen">Fertig</button>
        </div>
        <div class="seg-group" role="group" aria-label="Bestand">
          ${[
            ['mine', 'Meine Bücher'],
            ['shared', 'Geteilt'],
            ['all', 'Alle'],
          ].map(([val, lbl]) => `<button type="button" data-scope="${val}" aria-pressed="${f.scope === val}" title="${val === 'mine' ? 'Nur deine eigenen Bücher' : val === 'shared' ? 'Von anderen Nutzern freigegebene Bücher' : 'Eigene und freigegebene Bücher'}">${lbl}</button>`).join('')}
        </div>
        ${f.scope !== 'mine' ? ownerFilterHtml(f) : ''}
        <div class="seg-group" role="group" aria-label="Statusfilter">
          ${[
            ['all', 'Alle', 'Alle Lesestatus anzeigen'],
            ['reading', 'Liest', 'Nur aktuell gelesene Bücher'],
            ['unread', 'Ungelesen', 'Nur ungelesene Bücher'],
            ['read', 'Gelesen', 'Nur gelesene Bücher'],
            ['abandoned', 'Abgebrochen', 'Nur abgebrochene Bücher'],
          ].map(([val, lbl, tip]) => `<button type="button" data-status="${val}" aria-pressed="${f.status === val}" title="${tip}">${lbl}</button>`).join('')}
        </div>
        ${state.shelves.length ? `
          <select id="filter-shelf" class="select" aria-label="Regal filtern">
            <option value="all">Alle Regale</option>
            ${state.shelves.map((s) => `<option value="${esc(s.id)}" ${f.shelf === s.id ? 'selected' : ''}>${s.is_pinned ? '★ ' : ''}${s.filter_rule ? '[Auto] ' : ''}${esc(s.name)} (${s.book_count})</option>`).join('')}
          </select>
        ` : ''}
        <select id="filter-genre" class="select" aria-label="Genre filtern">
          <option value="all">Alle Genres</option>
          ${genres.map((g) => `<option value="${esc(g)}" ${f.genre === g ? 'selected' : ''}>${esc(g)}</option>`).join('')}
        </select>
        ${(state.tags || []).length ? `
          <select id="filter-tag" class="select" aria-label="Nach Tag filtern">
            <option value="">Tag wählen …</option>
            ${state.tags.filter((t) => !f.tags.includes(t.id)).map((t) => `<option value="${esc(t.id)}">${esc(t.name)} (${t.book_count})</option>`).join('')}
          </select>
          ${f.tags.length ? `<div class="tag-filter-active" role="group" aria-label="Aktive Tag-Filter">
            ${f.tags.map((tid) => state.tags.find((t) => t.id === tid)).filter(Boolean).map((t) => tagChipHtml(t, {
              tag: 'button',
              extra: `data-tag-remove="${esc(t.id)}" title="Tag-Filter entfernen" aria-label="Tag-Filter ${esc(t.name)} entfernen"`,
              after: ' <span aria-hidden="true">×</span>',
            })).join('')}
          </div>` : ''}
        ` : ''}
        <select id="filter-files" class="select" aria-label="Besitz und Dateien">
          <option value="all" ${f.files === 'all' ? 'selected' : ''}>Alle Einträge</option>
          <option value="next" ${f.files === 'next' ? 'selected' : ''}>Als Nächstes (Lesepriorität)</option>
          <option value="physical" ${f.files === 'physical' ? 'selected' : ''}>Physisch im Besitz</option>
          <option value="digital" ${f.files === 'digital' ? 'selected' : ''}>Digital im Besitz</option>
          <option value="library" ${f.files === 'library' ? 'selected' : ''}>Bücherei (Geliehen)</option>
          <option value="due" ${f.files === 'due' ? 'selected' : ''}>Bücherei mit Leihfrist</option>
          <option value="lent" ${f.files === 'lent' ? 'selected' : ''}>Verliehene Bücher</option>
          <option value="wishlist" ${f.files === 'wishlist' ? 'selected' : ''}>Wunschliste</option>
          <option value="stale_unread" ${f.files === 'stale_unread' ? 'selected' : ''}>Ungelesen &gt; 1 Jahr</option>
          <option value="stale_wishlist" ${f.files === 'stale_wishlist' ? 'selected' : ''}>Wunschliste &gt; 6 Monate</option>
          <option value="stale_reading" ${f.files === 'stale_reading' ? 'selected' : ''}>Angefangen &gt; 90 Tage</option>
          <option value="private" ${f.files === 'private' ? 'selected' : ''}>Nur private Bücher</option>
          <option value="with" ${f.files === 'with' ? 'selected' : ''}>Mit E-Book-Datei</option>
          <option value="without" ${f.files === 'without' ? 'selected' : ''}>Ohne Datei</option>
        </select>
        <select id="filter-sort" class="select" aria-label="Sortierung">
          <option value="added_desc" ${f.sort === 'added_desc' ? 'selected' : ''}>Hinzugefügt (Neueste)</option>
          <option value="added_asc" ${f.sort === 'added_asc' ? 'selected' : ''}>Hinzugefügt (Älteste)</option>
          <option value="title" ${f.sort === 'title' ? 'selected' : ''}>Titel A–Z</option>
          <option value="rating" ${f.sort === 'rating' ? 'selected' : ''}>Beste Bewertung</option>
          <option value="finished" ${f.sort === 'finished' ? 'selected' : ''}>Zuletzt beendet</option>
          <option value="time_short" ${f.sort === 'time_short' ? 'selected' : ''}>Kurze Bücher zuerst</option>
          <option value="wishlist_rank" ${f.sort === 'wishlist_rank' ? 'selected' : ''}>Priorität (10 → 1)</option>
          <option value="tag" ${f.sort === 'tag' ? 'selected' : ''}>Tag (A–Z)</option>
        </select>
        <div class="seg-group view-toggle" role="group" aria-label="Ansicht">
          <button type="button" data-view="shelves" aria-pressed="${displayMode !== 'spines' && f.view === 'shelves'}" title="Als horizontale Regale anzeigen">Regale</button>
          <button type="button" data-view="grid" aria-pressed="${displayMode !== 'spines' && f.view === 'grid'}" title="Als Cover-Raster anzeigen">Raster</button>
          <button type="button" data-view="series" aria-pressed="${f.view === 'series'}" title="Nach Buchserien gruppiert anzeigen">Serien</button>
          <button type="button" data-view="spines" aria-pressed="${displayMode === 'spines' && f.view !== 'series'}" title="Bücher als Buchrücken im Regal anzeigen">Buchrücken</button>
        </div>
        <div class="sheet-actions only-mobile">
          <button type="button" class="btn btn--outline" id="btn-sheet-editions" aria-pressed="${editionsGrouped()}" title="Mehrere Ausgaben eines Werks als eine Karte zeigen">Ausgaben zusammenfassen</button>
          <button type="button" class="btn btn--outline" id="btn-sheet-bulk" title="Bücher für Sammelaktionen auswählen">Mehrere auswählen</button>
          <button type="button" class="btn btn--outline" id="btn-sheet-reset" title="Alle Filter zurücksetzen">Zurücksetzen</button>
        </div>
      </div>
    </div>

    <div id="overview-content">${contentHtml}</div>

    ${state.bulkMode ? `
      <div class="bulk-bar" role="region" aria-label="Mehrfachbearbeitung">
        <div class="bulk-bar-group">
          <strong>${selCount} ausgewählt</strong>
          <button type="button" class="btn btn--outline btn--sm" id="bulk-select-all" title="Alle aktuell gefilterten Bücher auswählen">Alle sichtbaren (${list.length})</button>
          ${selCount ? '<button type="button" class="btn btn--outline btn--sm" id="bulk-clear" title="Auswahl aufheben">Leeren</button>' : ''}
        </div>
        <div class="bulk-bar-group">
          <button type="button" class="btn btn--outline btn--sm" data-bulk-status="read" title="Ausgewählte Bücher als gelesen markieren" ${selCount ? '' : 'disabled'}>Gelesen</button>
          <button type="button" class="btn btn--outline btn--sm" data-bulk-status="reading" title="Ausgewählte Bücher als wird gelesen markieren" ${selCount ? '' : 'disabled'}>Liest</button>
          <button type="button" class="btn btn--outline btn--sm" data-bulk-status="unread" title="Ausgewählte Bücher als ungelesen markieren" ${selCount ? '' : 'disabled'}>Ungelesen</button>
          <button type="button" class="btn btn--outline btn--sm" data-bulk-status="abandoned" title="Ausgewählte Bücher als abgebrochen markieren" ${selCount ? '' : 'disabled'}>Abgebrochen</button>
          <button type="button" class="btn btn--outline btn--sm" data-bulk-own="physical" title="Besitzart auf Physisch setzen" ${selCount ? '' : 'disabled'}>Physisch</button>
          <button type="button" class="btn btn--outline btn--sm" data-bulk-own="digital" title="Besitzart auf Digital setzen" ${selCount ? '' : 'disabled'}>Digital</button>
          <button type="button" class="btn btn--outline btn--sm" data-bulk-own="library" title="Besitzart auf Bücherei setzen" ${selCount ? '' : 'disabled'}>Bücherei</button>
          <button type="button" class="btn btn--outline btn--sm" data-bulk-private="1" title="Ausgewählte Bücher als privat markieren" ${selCount ? '' : 'disabled'}>Privat</button>
          <button type="button" class="btn btn--outline btn--sm" data-bulk-private="0" title="Ausgewählte Bücher öffentlich sichtbar machen" ${selCount ? '' : 'disabled'}>Öffentlich</button>
          ${state.shelves.some((s) => !s.filter_rule) ? `
            <select id="bulk-shelf-sel" class="select" aria-label="Zu Regal hinzufügen" ${selCount ? '' : 'disabled'}>
              <option value="">In Regal …</option>
              ${state.shelves.filter((s) => !s.filter_rule).map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('')}
            </select>
          ` : ''}
          ${state.tags.length ? `
            <select id="bulk-tag-sel" class="select" aria-label="Tag zuweisen" ${selCount ? '' : 'disabled'}>
              <option value="">Tag zuweisen …</option>
              ${state.tags.map((t) => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join('')}
            </select>
          ` : ''}
          <button type="button" class="btn btn--danger btn--sm" id="bulk-delete" title="Ausgewählte Bücher endgültig löschen" ${selCount ? '' : 'disabled'}>Löschen</button>
        </div>
      </div>
    ` : ''}
  `;

  const overviewContent = $('#overview-content', viewRoot);

  function wireOverviewMore(container) {
    $('#overview-grid-more', container)?.addEventListener('click', () => {
      const currentList = collapseEditions(filteredBooks(), editionsGrouped());
      const grid = $('#overview-book-grid', container);
      if (!grid) return;
      const prev = Math.min(state.gridLimit ?? defaultGridLimit(), currentList.length);
      const step = gridStepSize();
      state.gridLimit = prev + step;
      const nextSlice = currentList.slice(prev, state.gridLimit);
      if (nextSlice.length) {
        grid.insertAdjacentHTML('beforeend', nextSlice.map(renderBookCard).join(''));
      }
      const wrap = $('#overview-grid-more-wrap', container);
      const shown = Math.min(state.gridLimit, currentList.length);
      if (shown >= currentList.length) {
        wrap?.remove();
      } else if (wrap) {
        wrap.outerHTML = gridMoreButtonHtml(shown, currentList.length, step);
        wireOverviewMore(container);
      }
      const target = grid.children[prev]?.querySelector('a, button');
      if (target) target.focus();
    });
  }

  function wireOverviewContent(container) {
    if (!container) return;
    $('#empty-upload', container)?.addEventListener('click', () => openAddModal('upload'));
    $('#empty-search', container)?.addEventListener('click', () => openAddModal('search'));
    $('#empty-tools', container)?.addEventListener('click', () => { location.hash = '#/settings/bibliothek?sec=sec-import'; });
    $('#btn-strip-manage-shelves', container)?.addEventListener('click', () => openShelvesModal());
    $('#reset-filters', container)?.addEventListener('click', () => resetAllFilters());

    container.querySelectorAll('[data-quick-shelf]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.filter.shelf = btn.dataset.quickShelf;
        resetGridLimit();
        renderOverview();
      });
    });

    container.querySelectorAll('[data-shelf-open]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const kind = btn.dataset.shelfOpen;
        const val = btn.dataset.shelfVal;
        if (kind === 'shelf') state.filter.shelf = val;
        else if (kind === 'genre') state.filter.genre = val;
        else if (kind === 'status') state.filter.status = val;
        else if (kind === 'files') state.filter.files = val;
        resetGridLimit();
        renderOverview();
      });
    });

    container.querySelectorAll('[data-toggle-pin]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const sid = btn.dataset.togglePin;
        const nextPin = btn.dataset.pinned !== '1';
        try {
          const updated = await api.pinShelf(sid, nextPin);
          const sh = state.shelves.find((s) => s.id === sid);
          if (sh) sh.is_pinned = updated?.is_pinned ?? nextPin;
          toast(nextPin ? 'Regal oben angepinnt.' : 'Regal von der Startseite gelöst.', 'ok');
          refreshOverviewSection();
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    });

    container.querySelectorAll('[data-search-series]').forEach((btn) => {
      btn.addEventListener('click', () => {
        openAddModal('search', { initialSearch: btn.dataset.searchSeries });
      });
    });

    $('#btn-new-series-manual', container)?.addEventListener('click', () => {
      openSeriesAssignModal('');
    });
    $('#series-empty-assign', container)?.addEventListener('click', () => {
      openSeriesAssignModal('');
    });
    container.querySelectorAll('[data-edit-series]').forEach((btn) => {
      btn.addEventListener('click', () => {
        openSeriesAssignModal(btn.dataset.editSeries || '');
      });
    });
    container.querySelectorAll('[data-discover-series]').forEach((btn) => {
      const runDiscover = async () => {
        const idx = btn.dataset.discoverIdx;
        const box = $(`#series-discover-${idx}`, container);
        if (!box) return;
        box.hidden = false;
        box.innerHTML = '<p class="meta-label" role="status" aria-live="polite">Suche weitere Bände dieser Serie über Wikidata &amp; OpenLibrary …</p>';
        btn.disabled = true;
        try {
          const res = await api.discoverSeries({
            series: btn.dataset.discoverSeries || undefined,
            book_id: btn.dataset.discoverBook || undefined,
            author: btn.dataset.discoverAuthor || undefined,
          });
          renderSeriesDiscoverContent(box, res, btn.dataset.discoverSeries || res.series_name, () => {
            refreshOverviewSection();
          });
        } catch (err) {
          box.innerHTML = `
            <div class="alert-box" role="alert">
              <strong>Serienabfrage fehlgeschlagen</strong>
              <span>Ursache: ${esc(err?.message || 'Externe Suche nicht erreichbar.')}</span>
              <div class="form-actions" style="justify-content:flex-start;padding-top:4px;">
                <button type="button" class="btn btn--outline btn--sm" data-retry-discover>Erneut versuchen</button>
                <button type="button" class="btn btn--outline btn--sm" data-manual-discover>Manuell zuordnen</button>
              </div>
            </div>`;
          box.querySelector('[data-retry-discover]')?.addEventListener('click', runDiscover);
          box.querySelector('[data-manual-discover]')?.addEventListener('click', () => {
            openSeriesAssignModal(btn.dataset.discoverSeries || '');
          });
        } finally {
          btn.disabled = false;
        }
      };
      btn.addEventListener('click', runDiscover);
    });

    container.querySelectorAll('.shelf-section').forEach((sec) => {
      const row = sec.querySelector('.shelf-row');
      sec.querySelectorAll('[data-scroll]').forEach((btn) => {
        btn.addEventListener('click', () => {
          if (!row) return;
          const dir = Number(btn.dataset.scroll);
          const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
          row.scrollBy({ left: dir * Math.max(360, row.clientWidth * 0.75), behavior: reduceMotion ? 'auto' : 'smooth' });
        });
      });
    });

    wireOverviewMore(container);
    if (getBooksDisplayMode() === 'spines' && state.filter.view !== 'series') {
      wireSpineShelves(container, { onRerender: () => renderOverview() });
    }
  }

  function updateOverviewContent() {
    if (!overviewContent || !document.contains(overviewContent)) {
      renderOverview();
      return;
    }
    const nextList = filteredBooks();
    overviewContent.innerHTML = buildOverviewContentHtml(nextList);
    wireOverviewContent(overviewContent);
    const selectAllBtn = $('#bulk-select-all', viewRoot);
    if (selectAllBtn) selectAllBtn.textContent = `Alle sichtbaren (${nextList.length})`;
  }

  refreshOverviewSection = () => {
    if (location.hash && location.hash !== '#/') return;
    updateOverviewContent();
    updateOverviewHeaderMeta();
  };

  function openBookLongPressModal(book) {
    const isReading = book.status === 'reading';
    const isRead = book.status === 'read';
    openModal(book.title, (body) => {
      body.innerHTML = `
        <div style="display:flex;flex-direction:column;gap:10px;">
          <p class="meta-label" style="margin:0 0 4px;">${esc((book.authors || []).join(', ') || 'Unbekannter Autor')}</p>
          <div class="longpress-actions">
            <a href="#/book/${esc(book.id)}" class="btn btn--primary" id="lp-open-detail" title="Buchdetails öffnen">Details öffnen</a>
            <button type="button" class="btn btn--outline" id="lp-quick-rate" title="Status, Besitzart, Regale und Bewertung ändern">Schnell bewerten &amp; Regale</button>
            ${!isReading ? `<button type="button" class="btn btn--outline" id="lp-mark-reading" title="Lesestatus auf Wird gelesen setzen">Als „Wird gelesen“ markieren</button>` : ''}
            ${!isRead ? `<button type="button" class="btn btn--outline" id="lp-mark-read" title="Lesestatus auf Gelesen setzen">Als „Gelesen“ markieren</button>` : ''}
            <button type="button" class="btn btn--outline" id="lp-select-bulk" title="Mehrfachauswahl mit diesem Buch starten">Für Mehrfachauswahl auswählen</button>
          </div>
        </div>
      `;
      $('#lp-open-detail', body)?.addEventListener('click', () => closeModal());
      $('#lp-quick-rate', body)?.addEventListener('click', () => {
        closeModal();
        openQuickRateModal(book);
      });
      const quickSetStatus = async (nextStatus, label) => {
        try {
          const payload = {
            status: nextStatus,
            started_at: nextStatus === 'reading' && !book.started_at ? todayIso() : book.started_at,
            finished_at: nextStatus === 'read' && !book.finished_at ? todayIso() : book.finished_at,
          };
          const updated = await api.updateReading(book.id, payload);
          applyReadingStateToBook(book.id, updated);
          closeModal();
          refreshOverviewSection();
          toast(`${book.title}: ${label}`, 'ok');
        } catch (err) {
          toast(err.message || 'Status konnte nicht geändert werden.', 'error');
        }
      };
      $('#lp-mark-reading', body)?.addEventListener('click', () => quickSetStatus('reading', 'Wird gelesen'));
      $('#lp-mark-read', body)?.addEventListener('click', () => quickSetStatus('read', 'Gelesen'));
      $('#lp-select-bulk', body)?.addEventListener('click', () => {
        state.bulkMode = true;
        state.selectedIds.add(book.id);
        closeModal();
        renderOverview();
      });
    });
  }

  let lpTimer = null;
  let lpStartX = 0;
  let lpStartY = 0;
  let suppressNextCardClick = false;
  const clearLpTimer = () => {
    if (lpTimer) {
      clearTimeout(lpTimer);
      lpTimer = null;
    }
  };

  overviewContent?.addEventListener('pointerdown', (e) => {
    if (e.button && e.button !== 0) return;
    const card = e.target.closest('.book-card[data-card-id], .spine-book[data-book-id]');
    if (!card) return;
    const bookId = card.dataset.cardId || card.dataset.bookId;
    const book = state.books.find((x) => x.id === bookId);
    if (!book) return;
    clearLpTimer();
    lpStartX = e.clientX;
    lpStartY = e.clientY;
    lpTimer = setTimeout(() => {
      lpTimer = null;
      suppressNextCardClick = true;
      try { navigator.vibrate?.(25); } catch {}
      openBookLongPressModal(book);
      setTimeout(() => { suppressNextCardClick = false; }, 400);
    }, 480);
  });
  overviewContent?.addEventListener('pointermove', (e) => {
    if (!lpTimer) return;
    if (Math.hypot(e.clientX - lpStartX, e.clientY - lpStartY) > 10) clearLpTimer();
  }, { passive: true });
  overviewContent?.addEventListener('pointerup', clearLpTimer);
  overviewContent?.addEventListener('pointercancel', clearLpTimer);
  overviewContent?.addEventListener('scroll', clearLpTimer, { passive: true, capture: true });
  overviewContent?.addEventListener('contextmenu', (e) => {
    const card = e.target.closest('.book-card[data-card-id], .spine-book[data-book-id]');
    if (!card) return;
    const bookId = card.dataset.cardId || card.dataset.bookId;
    const book = state.books.find((x) => x.id === bookId);
    if (!book) return;
    e.preventDefault();
    clearLpTimer();
    openBookLongPressModal(book);
  });

  overviewContent?.addEventListener('click', (e) => {
    if (suppressNextCardClick) {
      e.preventDefault();
      e.stopPropagation();
      suppressNextCardClick = false;
      return;
    }
    if (state.bulkMode) {
      const link = e.target.closest('[data-card-link]');
      if (link) {
        e.preventDefault();
        const id = link.dataset.cardLink;
        if (state.selectedIds.has(id)) state.selectedIds.delete(id);
        else state.selectedIds.add(id);
        renderOverview();
      }
    }
  });
  wireOverviewContent(overviewContent);


  // T27: Leiste ein-/ausblenden. Kein Neurendern, damit Eingaben und Fokus erhalten bleiben.
  $('#quick-add-input')?.addEventListener('input', (e) => { state.quickAddDraft = e.target.value; });
  $('#btn-quick-add-toggle')?.addEventListener('click', (e) => {
    const hidden = !isQuickAddHidden();
    setQuickAddHidden(hidden);
    const bar = $('#quick-add-bar');
    if (bar) bar.hidden = hidden;
    const btn = e.currentTarget;
    btn.setAttribute('aria-expanded', String(!hidden));
    btn.title = hidden ? 'Schnell hinzufügen einblenden' : 'Schnell hinzufügen ausblenden';
    if (!hidden) $('#quick-add-input')?.focus();
  });

  // Smart Quick-Add Bar: unified ISBN or title/author search in 1 step
  $('#quick-add-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const raw = $('#quick-add-input').value.trim();
    if (!raw) return openAddModal('search');
    const digits = raw.replace(/[^0-9Xx]/g, '');
    const isIsbn = digits.length === 10 || digits.length === 13;
    openAddModal('search', { initialSearch: raw, initialIsbn: isIsbn ? digits : '' });
  });

  $('#btn-direct-upload')?.addEventListener('click', () => $('#direct-upload-input')?.click());

  // 1-Click Direct Multi-File Upload without opening modal first
  $('#direct-upload-input')?.addEventListener('change', async (e) => {
    const files = [...(e.target.files || [])];
    e.target.value = '';
    if (!files.length) return;
    toast(`Lade ${files.length} E-Book(s) hoch …`);
    try {
      const res = await api.uploadBooks(files);
      const ok = res.filter((r) => r.ok).length;
      const fail = res.filter((r) => !r.ok);
      if (ok) toast(`${ok} Buch/Bücher hinzugefügt.`, 'ok');
      if (fail.length) toast(fail.map((x) => `${x.filename}: ${x.error}`).join(' | '), 'error');
      await refreshBooksAndShelves();
      renderOverview();
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  $('#btn-mobile-filters')?.addEventListener('click', () => {
    state.mobileFiltersOpen = !state.mobileFiltersOpen;
    renderOverview();
    if (state.mobileFiltersOpen) requestAnimationFrame(() => $('#btn-filter-sheet-close')?.focus());
  });
  $('#btn-filter-sheet-close')?.addEventListener('click', () => closeFilterSheet());
  $('#filter-sheet-scrim')?.addEventListener('click', () => closeFilterSheet());
  $('#btn-sheet-editions')?.addEventListener('click', () => toggleEditionsAction());
  $('#btn-sheet-bulk')?.addEventListener('click', () => {
    state.mobileFiltersOpen = false;
    state.bulkMode = !state.bulkMode;
    if (!state.bulkMode) state.selectedIds.clear();
    renderOverview();
  });
  $('#btn-sheet-reset')?.addEventListener('click', () => resetAllFilters());

  $('#btn-quick-scan')?.addEventListener('click', () => openAddModal('scan'));
  $('#btn-quick-more')?.addEventListener('click', () => openAddModal('upload'));
  $('#btn-banner-suggestions')?.addEventListener('click', () => openSuggestionsModal());
  $('#btn-banner-public-requests')?.addEventListener('click', () => openPublicDropsModal());
  $('#btn-filter-lent-banner')?.addEventListener('click', () => {
    state.filter.files = 'lent';
    state.filter.view = 'grid';
    resetGridLimit();
    renderOverview();
  });
  $('#btn-toggle-bulk')?.addEventListener('click', () => {
    state.bulkMode = !state.bulkMode;
    if (!state.bulkMode) state.selectedIds.clear();
    renderOverview();
  });

  // Bulk Multi-Select Card Toggles
  if (state.bulkMode) {
    $('#bulk-select-all')?.addEventListener('click', () => {
      for (const b of filteredBooks()) state.selectedIds.add(b.id);
      renderOverview();
    });
    $('#bulk-clear')?.addEventListener('click', () => {
      state.selectedIds.clear();
      renderOverview();
    });
    viewRoot.querySelectorAll('[data-bulk-status]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const ids = [...state.selectedIds];
        if (!ids.length) return;
        try {
          const res = await api.bulkBooks({ book_ids: ids, action: 'status', status: btn.dataset.bulkStatus });
          state.selectedIds.clear();
          state.bulkMode = false;
          if (res.affected > 0) await refreshBooksAndShelves();
          renderOverview();
          showBulkResultToast(`${res.affected} Bücher auf „${statusLabel(btn.dataset.bulkStatus)}“ gesetzt.`, res, ids.length);
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    });
    viewRoot.querySelectorAll('[data-bulk-own]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const ids = [...state.selectedIds];
        if (!ids.length) return;
        try {
          const res = await api.bulkBooks({ book_ids: ids, action: 'ownership', ownership: btn.dataset.bulkOwn });
          state.selectedIds.clear();
          state.bulkMode = false;
          if (res.affected > 0) await refreshBooksAndShelves();
          renderOverview();
          showBulkResultToast(`${res.affected} Bücher aktualisiert.`, res, ids.length);
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    });
    viewRoot.querySelectorAll('[data-bulk-private]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const ids = [...state.selectedIds];
        if (!ids.length) return;
        const priv = btn.dataset.bulkPrivate === '1';
        try {
          const res = await api.bulkBooks({ book_ids: ids, action: 'private', is_private: priv });
          if (res.affected > 0) {
            const idSet = new Set(ids);
            for (const b of state.books) {
              if (idSet.has(b.id)) b.is_private = priv;
            }
          }
          state.selectedIds.clear();
          state.bulkMode = false;
          renderOverview();
          showBulkResultToast(`${res.affected} Bücher als ${priv ? 'privat' : 'öffentlich'} markiert.`, res, ids.length);
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    });
    $('#bulk-shelf-sel')?.addEventListener('change', async (e) => {
      const sid = e.target.value;
      const ids = [...state.selectedIds];
      if (!sid || !ids.length) return;
      try {
        const res = await api.bulkBooks({ book_ids: ids, action: 'shelf', shelf_id: sid });
        state.selectedIds.clear();
        state.bulkMode = false;
        if (res.affected > 0) await refreshBooksAndShelves();
        renderOverview();
        showBulkResultToast(`${res.affected} Bücher zum Regal hinzugefügt.`, res, ids.length);
      } catch (err) {
        toast(err.message, 'error');
      }
    });
    $('#bulk-tag-sel')?.addEventListener('change', async (e) => {
      const tid = e.target.value;
      const ids = [...state.selectedIds];
      if (!tid || !ids.length) return;
      try {
        const res = await api.bulkBooks({ book_ids: ids, action: 'tag_add', tag_id: tid });
        state.selectedIds.clear();
        state.bulkMode = false;
        if (res.affected > 0) await refreshLibrary();
        renderOverview();
        showBulkResultToast(`Tag bei ${res.affected} Büchern gesetzt.`, res, ids.length);
      } catch (err) {
        toast(err.message, 'error');
      }
    });
    $('#bulk-delete')?.addEventListener('click', async () => {
      const ids = [...state.selectedIds];
      if (!ids.length) return;
      if (!confirm(`${ids.length} ausgewählte Bücher inklusive Dateien endgültig löschen?`)) return;
      try {
        const res = await api.bulkBooks({ book_ids: ids, action: 'delete' });
        if (res.affected > 0) {
          const idSet = new Set(ids);
          state.books = state.books.filter((b) => !(idSet.has(b.id) && b.is_mine !== false));
          recomputeShelfCounts();
        }
        state.selectedIds.clear();
        state.bulkMode = false;
        renderOverview();
        showBulkResultToast(`${res.affected} Bücher gelöscht.`, res, ids.length);
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  }

  const qInput = $('#filter-q');
  let filterTimer = null;
  qInput.addEventListener('input', (e) => {
    state.filter.q = e.target.value;
    clearTimeout(filterTimer);
    filterTimer = setTimeout(() => {
      resetGridLimit();
      updateOverviewContent();
    }, 150);
  });
  viewRoot.querySelectorAll('[data-status]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.filter.status = btn.dataset.status;
      resetGridLimit();
      renderOverview();
    });
  });
  // Bestand und Besitzer filtern serverseitig: Fremde Bücher werden nur auf ausdrückliche Wahl geladen.
  const reloadForScope = async () => {
    try {
      await refreshLibrary();
    } catch (err) {
      toast(err.message, 'error');
    }
    resetGridLimit();
    renderOverview();
  };
  viewRoot.querySelectorAll('[data-scope]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (state.filter.scope === btn.dataset.scope) return;
      state.filter.scope = btn.dataset.scope;
      state.filter.owner = 'all';
      reloadForScope();
    });
  });
  $('#filter-owner')?.addEventListener('change', (e) => { state.filter.owner = e.target.value; reloadForScope(); });
  $('#filter-shelf')?.addEventListener('change', (e) => { state.filter.shelf = e.target.value; resetGridLimit(); renderOverview(); });
  $('#filter-genre').addEventListener('change', (e) => { state.filter.genre = e.target.value; resetGridLimit(); renderOverview(); });
  $('#filter-tag')?.addEventListener('change', (e) => {
    const tid = e.target.value;
    if (tid && !state.filter.tags.includes(tid)) state.filter.tags = [...state.filter.tags, tid];
    resetGridLimit();
    renderOverview();
  });
  viewRoot.querySelectorAll('[data-tag-remove]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.filter.tags = state.filter.tags.filter((tid) => tid !== btn.dataset.tagRemove);
      resetGridLimit();
      renderOverview();
    });
  });
  $('#filter-files').addEventListener('change', (e) => { state.filter.files = e.target.value; resetGridLimit(); renderOverview(); });
  $('#filter-sort').addEventListener('change', (e) => { state.filter.sort = e.target.value; resetGridLimit(); renderOverview(); });
  viewRoot.querySelectorAll('[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const nextView = btn.dataset.view;
      if (!nextView) return;
      if (nextView === 'spines') {
        if (state.filter.view === 'series') state.filter.view = 'shelves';
        const changed = getBooksDisplayMode() !== 'spines';
        setBooksDisplayMode('spines');
        if (!changed) {
          resetGridLimit();
          renderOverview();
        }
        return;
      }
      state.filter.view = nextView;
      if (getBooksDisplayMode() === 'spines') {
        setBooksDisplayMode('cover');
        return;
      }
      resetGridLimit();
      renderOverview();
    });
  });
  viewRoot.querySelectorAll('[data-display-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.displayMode;
      if (!mode) return;
      if (mode === 'spines' && state.filter.view === 'series') {
        state.filter.view = 'shelves';
      }
      const changed = getBooksDisplayMode() !== mode;
      setBooksDisplayMode(mode);
      if (!changed && (!location.hash || location.hash === '#/')) {
        resetGridLimit();
        renderOverview();
      }
    });
  });
}

// ─── SERIES DISCOVERY & MANUAL LIBRARY BOOK PICKER ───
function renderSeriesDiscoverContent(container, res, fallbackSeriesName, onUpdated) {
  const seriesName = (res.series_name || fallbackSeriesName || '').trim();
  const vols = res.volumes || [];
  const suggested = res.suggested_library_books || [];
  const unlinkedMatched = vols.filter((v) => v.owned_book_id && !v.in_series_already);

  container.innerHTML = `
    <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;margin-bottom:12px;">
      <div>
        <strong style="font-size:0.9375rem;">${seriesName ? `Serie: ${esc(seriesName)}` : 'Serien-Ergebnis'}</strong>
        <span class="meta-label" style="margin-left:8px;">Quelle: ${esc(res.source || 'API')} · ${vols.length} ${vols.length === 1 ? 'Band' : 'Bände'} gefunden</span>
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:8px;">
        ${unlinkedMatched.length ? `<button type="button" class="btn btn--primary btn--sm" data-link-all-vols title="Alle passenden Bibliotheksbücher dieser Serie zuordnen">Alle ${unlinkedMatched.length} gefundenen Bibliotheksbücher zuordnen</button>` : ''}
        <button type="button" class="btn btn--outline btn--sm" data-open-manual-picker title="Bücher manuell aus der Bibliothek zur Serie hinzufügen">Manuell aus Bibliothek wählen</button>
      </div>
    </div>

    ${vols.length ? `
      <div class="result-list" style="margin-bottom:${suggested.length ? '14px' : '0'};">
        ${vols.map((v, idx) => {
          const volLabel = v.volume != null ? `Band ${String(v.volume).replace(/\.0$/, '')}` : `Eintrag ${idx + 1}`;
          const meta = [
            v.alt_title ? `Original: ${v.alt_title}` : '',
            (v.authors || []).join(', '),
            v.published_date || '',
          ].filter(Boolean).join(' · ');
          let statusHtml = '';
          let actionHtml = '';
          if (v.owned_book_id && v.in_series_already) {
            statusHtml = '<span class="badge badge--read">In Serie</span>';
            actionHtml = `<a href="#/book/${esc(v.owned_book_id)}" class="btn btn--outline btn--sm" title="Buchdetails öffnen">Öffnen</a>`;
          } else if (v.owned_book_id) {
            statusHtml = '<span class="badge badge--reading">In deiner Bibliothek</span>';
            actionHtml = `<button type="button" class="btn btn--primary btn--sm" data-link-vol="${idx}" title="Dieses Buch der Serie zuordnen">+ Zuordnen</button>`;
          } else {
            statusHtml = '<span class="badge badge--abandoned">Fehlt</span>';
            const searchQ = [v.title, (v.authors || [])[0] || ''].filter(Boolean).join(' ');
            actionHtml = `<button type="button" class="btn btn--outline btn--sm" data-search-missing="${esc(searchQ)}" title="Fehlenden Band suchen oder auf die Wunschliste setzen">Suchen / Wunschliste</button>`;
          }
          return `
            <div class="file-row">
              <div class="file-row-info">
                <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
                  <span class="meta-label">${esc(volLabel)}</span>
                  <span class="file-row-name">${esc(v.title)}</span>
                  ${statusHtml}
                </div>
                ${meta ? `<span class="meta-label">${esc(meta)}</span>` : ''}
                ${v.owned_title && v.owned_title !== v.title ? `<span class="meta-label">In Bibliothek als: „${esc(v.owned_title)}“</span>` : ''}
              </div>
              <div class="file-row-actions">${actionHtml}</div>
            </div>`;
        }).join('')}
      </div>
    ` : '<p class="body-copy" style="margin-bottom:12px;">Über die externen APIs wurden keine weiteren Bände gefunden. Du kannst Bücher jederzeit manuell aus deiner Bibliothek zuordnen.</p>'}

    ${suggested.length ? `
      <div style="padding-top:10px;border-top:1px dashed var(--line);">
        <p class="meta-label" style="margin-bottom:8px;">Weitere Bücher desselben Autors in deiner Bibliothek (noch nicht in dieser Serie):</p>
        <div class="result-list">
          ${suggested.map((sb) => `
            <div class="file-row">
              <div class="file-row-info">
                <span class="file-row-name">${esc(sb.title)}</span>
                <span class="meta-label">${esc((sb.authors || []).join(', '))}${sb.series ? ` · aktuell in „${esc(sb.series)}“` : ''}</span>
              </div>
              <button type="button" class="btn btn--outline btn--sm" data-link-suggested="${esc(sb.id)}" title="Dieses Buch zur Serie hinzufügen">+ Zur Serie</button>
            </div>
          `).join('')}
        </div>
      </div>
    ` : ''}
  `;

  container.querySelector('[data-open-manual-picker]')?.addEventListener('click', () => {
    openSeriesAssignModal(seriesName);
  });

  container.querySelector('[data-link-all-vols]')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    if (!seriesName) {
      openSeriesAssignModal('');
      return;
    }
    btn.disabled = true;
    try {
      const items = unlinkedMatched.map((v) => ({
        book_id: v.owned_book_id,
        series_index: v.volume ?? null,
      }));
      await api.assignSeries({ series_name: seriesName, items, remove_book_ids: [] });
      applySeriesAssignToState(seriesName, items, []);
      toast(`${items.length} Buch/Bücher der Serie „${seriesName}“ zugeordnet.`, 'ok');
      await onUpdated?.();
    } catch (err) {
      toast(err.message, 'error');
      btn.disabled = false;
    }
  });

  container.querySelectorAll('[data-link-vol]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const v = vols[Number(btn.dataset.linkVol)];
      if (!v || !v.owned_book_id) return;
      const targetName = seriesName || prompt('Name der Buchserie:', v.title);
      if (!targetName || !targetName.trim()) return;
      btn.disabled = true;
      try {
        const items = [{ book_id: v.owned_book_id, series_index: v.volume ?? null }];
        await api.assignSeries({
          series_name: targetName.trim(),
          items,
          remove_book_ids: [],
        });
        applySeriesAssignToState(targetName.trim(), items, []);
        toast(`„${v.owned_title || v.title}“ zugeordnet.`, 'ok');
        await onUpdated?.();
      } catch (err) {
        toast(err.message, 'error');
        btn.disabled = false;
      }
    });
  });

  container.querySelectorAll('[data-link-suggested]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const bid = btn.dataset.linkSuggested;
      const targetName = seriesName || prompt('Name der Buchserie:', '');
      if (!targetName || !targetName.trim()) return;
      btn.disabled = true;
      try {
        const items = [{ book_id: bid, series_index: null }];
        await api.assignSeries({
          series_name: targetName.trim(),
          items,
          remove_book_ids: [],
        });
        applySeriesAssignToState(targetName.trim(), items, []);
        toast(`Buch zur Serie „${targetName.trim()}“ hinzugefügt.`, 'ok');
        await onUpdated?.();
      } catch (err) {
        toast(err.message, 'error');
        btn.disabled = false;
      }
    });
  });

  container.querySelectorAll('[data-search-missing]').forEach((btn) => {
    btn.addEventListener('click', () => {
      openAddModal('search', { initialSearch: btn.dataset.searchMissing });
    });
  });
}

function openSeriesAssignModal(initialSeriesName = '') {
  const trimmedInit = initialSeriesName.trim();
  const initKey = trimmedInit.toLowerCase();

  // Map bookId -> { selected: bool, index: string }
  const selection = new Map();
  const originallyInSeries = new Set();
  for (const b of state.books) {
    const inThis = Boolean(initKey && (b.series || '').trim().toLowerCase() === initKey);
    if (inThis) originallyInSeries.add(b.id);
    selection.set(b.id, {
      selected: inThis,
      index: inThis && b.series_index != null ? String(b.series_index).replace(/\.0$/, '') : '',
    });
  }

  let query = '';
  let seriesNameVal = trimmedInit;

  openModal(trimmedInit ? `Serie bearbeiten: ${trimmedInit}` : 'Bücher zu einer Serie zuordnen', (body) => {
    function renderPicker() {
      const q = query.trim().toLowerCase();
      const filtered = state.books.filter((b) => {
        if (!q) return true;
        const hay = `${b.title} ${(b.authors || []).join(' ')} ${b.series || ''}`.toLowerCase();
        return hay.includes(q);
      });
      // Sort currently selected books first (by volume index), then remaining books alphabetically.
      filtered.sort((a, b) => {
        const sa = selection.get(a.id);
        const sb = selection.get(b.id);
        if (sa?.selected !== sb?.selected) return sa?.selected ? -1 : 1;
        if (sa?.selected && sb?.selected) {
          const na = parseFloat(sa.index) || 9999;
          const nb = parseFloat(sb.index) || 9999;
          if (na !== nb) return na - nb;
        }
        return a.title.localeCompare(b.title, 'de');
      });

      const selectedCount = [...selection.values()].filter((v) => v.selected).length;

      body.innerHTML = `
        <form id="series-assign-form" style="display:flex;flex-direction:column;gap:14px;">
          <div class="form-grid">
            <div class="field">
              <label for="sa-name">Serienname *</label>
              <input type="text" id="sa-name" class="input" required maxlength="120" value="${esc(seriesNameVal)}" placeholder="z. B. Dune" />
            </div>
            <div class="field">
              <label for="sa-filter">Bibliothek filtern (${selectedCount} ausgewählt)</label>
              <input type="search" id="sa-filter" class="input" value="${esc(query)}" placeholder="Titel oder Autor suchen …" />
            </div>
          </div>

          <div class="series-picker-list" style="max-height:360px;overflow-y:auto;display:flex;flex-direction:column;gap:8px;padding-right:4px;">
            ${filtered.length ? filtered.map((b) => {
              const st = selection.get(b.id) || { selected: false, index: '' };
              return `
                <div class="file-row" style="gap:10px;align-items:center;">
                  <label class="checkbox-row" style="flex:1;min-width:0;">
                    <input type="checkbox" data-sa-check="${esc(b.id)}" ${st.selected ? 'checked' : ''} />
                    <span class="file-row-info" style="min-width:0;">
                      <span class="file-row-name">${esc(b.title)}</span>
                      <span class="meta-label">${esc((b.authors || []).join(', ') || 'Ohne Autor')}${b.series && b.series.toLowerCase() !== initKey ? ` · aktuell: ${esc(b.series)}` : ''}</span>
                    </span>
                  </label>
                  <input type="number" step="0.5" min="0.5" max="999" class="input" style="width:90px;padding:6px 8px;" placeholder="Band #" aria-label="Bandnummer für ${esc(b.title)}" data-sa-idx="${esc(b.id)}" value="${esc(st.index)}" />
                </div>`;
            }).join('') : `
              <div class="empty-state">
                <strong>Keine passenden Bücher gefunden.</strong>
                <span class="meta-label">${query ? `Für „${esc(query)}“ gibt es keinen Treffer. Suchfeld leeren, um alle Bücher anzuzeigen.` : 'Noch keine Bücher in deiner Bibliothek vorhanden.'}</span>
                ${query ? '<button type="button" class="btn btn--outline btn--sm" id="sa-clear-filter" style="margin-top:6px;">Suchfeld leeren</button>' : ''}
              </div>`}
          </div>

          <div class="form-actions" style="justify-content:space-between;align-items:center;">
            <span class="meta-label">${selectedCount} ${selectedCount === 1 ? 'Buch' : 'Bücher'} ausgewählt</span>
            <div style="display:flex;gap:8px;">
              <button type="button" class="btn btn--outline btn--sm" id="sa-cancel" title="Ohne Speichern schließen">Abbrechen</button>
              <button type="submit" class="btn btn--primary btn--sm" id="sa-save" title="Serienzuordnung speichern">Serie speichern</button>
            </div>
          </div>
        </form>
      `;

      $('#sa-clear-filter', body)?.addEventListener('click', () => {
        query = '';
        renderPicker();
        $('#sa-filter', body)?.focus();
      });
      $('#sa-name', body)?.addEventListener('input', (e) => { seriesNameVal = e.target.value; });
      const filterEl = $('#sa-filter', body);
      filterEl?.addEventListener('input', (e) => {
        query = e.target.value;
        const pos = e.target.selectionStart;
        renderPicker();
        const again = $('#sa-filter', body);
        if (again) { again.focus(); again.setSelectionRange(pos, pos); }
      });

      body.querySelectorAll('[data-sa-check]').forEach((cb) => {
        cb.addEventListener('change', () => {
          const bid = cb.dataset.saCheck;
          const st = selection.get(bid) || { selected: false, index: '' };
          st.selected = cb.checked;
          if (st.selected && !st.index) {
            // Auto-suggest next sequential volume number.
            const maxNum = [...selection.values()]
              .filter((v) => v.selected && v.index)
              .map((v) => parseFloat(v.index))
              .filter((n) => Number.isFinite(n))
              .reduce((m, n) => Math.max(m, n), 0);
            st.index = String(Math.floor(maxNum) + 1);
          }
          selection.set(bid, st);
          renderPicker();
        });
      });

      body.querySelectorAll('[data-sa-idx]').forEach((inp) => {
        inp.addEventListener('input', () => {
          const bid = inp.dataset.saIdx;
          const st = selection.get(bid) || { selected: false, index: '' };
          st.index = inp.value;
          if (inp.value.trim() && !st.selected) {
            st.selected = true;
            const cb = body.querySelector(`[data-sa-check="${CSS.escape(bid)}"]`);
            if (cb) cb.checked = true;
          }
          selection.set(bid, st);
        });
      });

      $('#sa-cancel', body)?.addEventListener('click', () => closeModal());
      $('#series-assign-form', body)?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const name = seriesNameVal.trim();
        if (!name) {
          toast('Bitte einen Seriennamen eingeben.', 'error');
          $('#sa-name', body)?.focus();
          return;
        }
        const items = [];
        const removeIds = [];
        for (const [bid, st] of selection.entries()) {
          if (st.selected) {
            const num = st.index.trim() ? Number(st.index.replace(',', '.')) : null;
            items.push({ book_id: bid, series_index: Number.isFinite(num) && num > 0 ? num : null });
          } else if (originallyInSeries.has(bid)) {
            removeIds.push(bid);
          }
        }
        const saveBtn = $('#sa-save', body);
        if (saveBtn) saveBtn.disabled = true;
        try {
          await api.assignSeries({ series_name: name, items, remove_book_ids: removeIds });
          applySeriesAssignToState(name, items, removeIds);
          toast(`Serie „${name}“ gespeichert (${items.length} Bücher).`, 'ok');
          closeModal();
          if (location.hash.startsWith('#/book/')) {
            const bid = decodeURIComponent(location.hash.slice('#/book/'.length));
            await renderBookDetail(bid);
          } else {
            refreshOverviewSection();
          }
        } catch (err) {
          toast(err.message, 'error');
          if (saveBtn) saveBtn.disabled = false;
        }
      });
    }

    renderPicker();
  });
}

function openBookSeriesDiscoverModal(book) {
  openModal(`Serie prüfen: ${book.title}`, async (body) => {
    const load = async () => {
      body.innerHTML = '<p class="meta-label" role="status" aria-live="polite">Frage Wikidata &amp; OpenLibrary nach Serienteilen ab …</p>';
      try {
        const res = await api.discoverSeries({
          book_id: book.id,
          series: book.series || undefined,
          author: (book.authors || [])[0] || undefined,
        });
        renderSeriesDiscoverContent(body, res, book.series || res.series_name, async () => {
          closeModal();
          await renderBookDetail(book.id);
        });
      } catch (err) {
        body.innerHTML = `
          <div class="alert-box" role="alert">
            <strong>Serienabfrage fehlgeschlagen</strong>
            <span>Ursache: ${esc(err?.message || 'Externe Suche nicht erreichbar.')}</span>
            <div class="form-actions" style="justify-content:flex-start;padding-top:4px;">
              <button type="button" class="btn btn--outline btn--sm" id="bsd-retry">Erneut versuchen</button>
              <button type="button" class="btn btn--outline btn--sm" id="bsd-manual">Manuell zuordnen</button>
            </div>
          </div>`;
        $('#bsd-retry', body)?.addEventListener('click', load);
        $('#bsd-manual', body)?.addEventListener('click', () => openSeriesAssignModal(book.series || ''));
      }
    };
    await load();
  });
}

// ─── 1-CLICK QUICK-RATE & STATUS POPOVER (ZERO-FRICTION AUTO-SAVE) ───
function openQuickRateModal(book) {
  openModal(book.title, (body) => {
    let draftStatus = book.status || 'unread';
    let draftOwnership = book.ownership || 'none';
    let draftRating = book.rating || null;
    let draftPrivate = Boolean(book.is_private);
    let draftWishlistRank = book.wishlist_rank || null;
    let assignedShelves = new Set(book.shelf_ids || []);
    const wlId = state.me?.wishlist_shelf_id;
    const todayStr = todayIso();

    body.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;">
        <span class="meta-label">${esc((book.authors || []).join(', ') || 'Unbekannter Autor')}</span>
        <span class="meta-label" id="qr-save-status">Änderungen speichern sofort</span>
      </div>

      <fieldset class="field-group">
        <legend class="field-legend">Status</legend>
        <div class="seg-group" id="qr-status" role="group" aria-label="Lesestatus">
          <button type="button" data-st="unread" aria-pressed="${draftStatus === 'unread'}" title="Status auf Ungelesen setzen">Ungelesen</button>
          <button type="button" data-st="reading" aria-pressed="${draftStatus === 'reading'}" title="Status auf Wird gelesen setzen">Wird gelesen</button>
          <button type="button" data-st="read" aria-pressed="${draftStatus === 'read'}" title="Status auf Gelesen setzen">Gelesen</button>
          <button type="button" data-st="abandoned" aria-pressed="${draftStatus === 'abandoned'}" title="Status auf Abgebrochen setzen">Abgebrochen</button>
        </div>
      </fieldset>

      <fieldset class="field-group">
        <legend class="field-legend">Besitzart</legend>
        <div class="seg-group" id="qr-ownership" role="group" aria-label="Besitzart">
          <button type="button" data-own="none" aria-pressed="${draftOwnership === 'none'}" title="Ohne Besitzangabe">Ohne</button>
          <button type="button" data-own="physical" aria-pressed="${draftOwnership === 'physical'}" title="Physisch im Besitz">Physisch</button>
          <button type="button" data-own="digital" aria-pressed="${draftOwnership === 'digital'}" title="Digital im Besitz">Digital</button>
          <button type="button" data-own="both" aria-pressed="${draftOwnership === 'both'}" title="Physisch und digital im Besitz">Beides</button>
          <button type="button" data-own="library" aria-pressed="${draftOwnership === 'library'}" title="Aus der Bücherei geliehen">Bücherei</button>
        </div>
      </fieldset>

      <fieldset class="field-group">
        <legend class="field-legend">Bewertung (1 bis 5 Sterne, 0,5-Schritte)</legend>
        <div class="rating-control">
          <div class="star-picker" id="qr-stars">${renderHalfStars(draftRating || 0)}</div>
          <div class="star-stepper">
            <button type="button" class="star-step-btn" id="qr-minus" aria-label="Halben Stern weniger" title="Halben Stern abziehen">−0,5</button>
            <button type="button" class="star-step-btn" id="qr-plus" aria-label="Halben Stern mehr" title="Halben Stern hinzufügen">+0,5</button>
          </div>
          <span class="rating-value" id="qr-readout">${draftRating ? fmtStars(draftRating) : '–'}</span>
          <button type="button" class="btn btn--outline btn--sm" id="qr-clear" title="Bewertung entfernen" ${draftRating ? '' : 'hidden'}>Leeren</button>
        </div>
      </fieldset>

      <div class="reading-grid" style="margin-bottom:0;">
        <div class="field">
          <label for="qr-started">Begonnen am</label>
          <input type="date" id="qr-started" class="input" value="${esc(book.started_at || '')}" />
        </div>
        <div class="field">
          <label for="qr-finished">Beendet am</label>
          <input type="date" id="qr-finished" class="input" value="${esc(book.finished_at || '')}" />
        </div>
        <div class="field">
          <label for="qr-page">Aktuelle Seite${book.page_count ? ` / ${book.page_count}` : ''}</label>
          <input type="number" id="qr-page" class="input" min="0" max="${book.page_count || 100000}" value="${esc(book.current_page ?? '')}" placeholder="optional" />
        </div>
      </div>

      <div class="reading-grid" style="margin-bottom:0;align-items:end;">
        <div class="field" id="qr-wl-rank-wrap" ${priorityConfig(draftStatus, draftOwnership, Boolean(wlId && assignedShelves.has(wlId))).hideField ? 'hidden' : ''}>
          <label for="qr-wishlist-rank" id="qr-wl-rank-label">${esc(priorityConfig(draftStatus, draftOwnership, Boolean(wlId && assignedShelves.has(wlId))).label)}</label>
          <select id="qr-wishlist-rank" class="select" style="width:100%;">
            ${renderPriorityOptions(draftWishlistRank, priorityConfig(draftStatus, draftOwnership, Boolean(wlId && assignedShelves.has(wlId))))}
          </select>
        </div>
        <label class="checkbox-row">
          <input type="checkbox" id="qr-private" ${draftPrivate ? 'checked' : ''} />
          <span>Privat (nicht öffentlich sichtbar)</span>
        </label>
      </div>

      ${state.shelves.some((sh) => !sh.filter_rule) ? `
        <fieldset class="field-group">
          <legend class="field-legend">Regale</legend>
          <div class="shelf-chip-group">
            ${state.shelves.filter((sh) => !sh.filter_rule).map((sh) => `
              <button type="button" class="shelf-toggle" data-qr-sid="${esc(sh.id)}" aria-pressed="${assignedShelves.has(sh.id)}" title="Regal ${esc(sh.name)} umschalten">${esc(sh.name)}</button>
            `).join('')}
          </div>
        </fieldset>
      ` : ''}

      <div class="form-actions" style="justify-content:space-between;">
        <a href="#/book/${esc(book.id)}" class="btn btn--outline btn--sm" id="qr-open-detail" title="Buchdetailseite öffnen">Alle Details öffnen</a>
        <button type="button" class="btn btn--primary btn--sm" id="qr-done" title="Dialog schließen">Fertig</button>
      </div>
    `;

    const statusHint = $('#qr-save-status', body);
    const startedEl = $('#qr-started', body);
    const finishedEl = $('#qr-finished', body);
    const pageEl = $('#qr-page', body);
    const privEl = $('#qr-private', body);
    const rankWrapEl = $('#qr-wl-rank-wrap', body);
    const rankEl = $('#qr-wishlist-rank', body);
    const rankLabelEl = $('#qr-wl-rank-label', body);

    function syncQuickPriorityUi() {
      const cfg = priorityConfig(draftStatus, draftOwnership, Boolean(wlId && assignedShelves.has(wlId)));
      if (rankWrapEl) rankWrapEl.hidden = Boolean(cfg.hideField);
      if (rankLabelEl) rankLabelEl.textContent = cfg.label;
      if (rankEl) rankEl.innerHTML = renderPriorityOptions(draftWishlistRank, cfg);
    }

    async function persistNow() {
      statusHint.textContent = 'Speichert …';
      try {
        const cpRaw = pageEl.value.trim();
        const saved = await api.updateReading(book.id, {
          status: draftStatus,
          ownership: draftOwnership,
          rating: draftRating,
          current_page: cpRaw ? Number(cpRaw) : null,
          started_at: startedEl.value || null,
          finished_at: finishedEl.value || null,
          is_private: draftPrivate,
          wishlist_rank: draftWishlistRank,
        });
        startedEl.value = saved.started_at || '';
        finishedEl.value = saved.finished_at || '';
        pageEl.value = saved.current_page ?? '';
        statusHint.textContent = 'Gespeichert ✓';
        const prevBook = state.books.find((x) => x.id === book.id);
        const layoutAffected = !prevBook
          || prevBook.status !== saved.status
          || prevBook.ownership !== saved.ownership
          || prevBook.wishlist_rank !== saved.wishlist_rank;
        const fresh = applyReadingStateToBook(book.id, saved);
        if (fresh) {
          assignedShelves = new Set(fresh.shelf_ids || []);
          body.querySelectorAll('[data-qr-sid]').forEach((b) => {
            b.setAttribute('aria-pressed', String(assignedShelves.has(b.dataset.qrSid)));
          });
          syncQuickPriorityUi();
        }
        if (!location.hash || location.hash === '#/') {
          if (layoutAffected || !patchOverviewBookCards(book.id)) refreshOverviewSection();
          else updateOverviewHeaderMeta();
        }
      } catch (err) {
        statusHint.textContent = 'Fehler';
        toast(err.message, 'error');
      }
    }

    function drawStars() {
      const picker = $('#qr-stars', body);
      picker.innerHTML = renderHalfStars(draftRating || 0);
      $('#qr-readout', body).textContent = draftRating ? fmtStars(draftRating) : '–';
      $('#qr-clear', body).hidden = !draftRating;
      picker.querySelectorAll('[data-star]').forEach((b) => {
        b.addEventListener('click', () => {
          draftRating = nextStarRating(Number(b.dataset.star), draftRating);
          drawStars();
          persistNow();
        });
      });
    }
    drawStars();

    $('#qr-ownership', body).querySelectorAll('[data-own]').forEach((btn) => {
      btn.addEventListener('click', () => {
        draftOwnership = btn.dataset.own;
        $('#qr-ownership', body).querySelectorAll('[data-own]').forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
        syncQuickPriorityUi();
        persistNow();
      });
    });

    $('#qr-minus', body).addEventListener('click', () => {
      draftRating = draftRating ? Math.max(2, draftRating - 1) : 2;
      drawStars();
      persistNow();
    });
    $('#qr-plus', body).addEventListener('click', () => {
      draftRating = draftRating ? Math.min(10, draftRating + 1) : 6;
      drawStars();
      persistNow();
    });
    $('#qr-clear', body).addEventListener('click', () => {
      draftRating = null;
      drawStars();
      persistNow();
    });

    $('#qr-status', body).querySelectorAll('[data-st]').forEach((btn) => {
      btn.addEventListener('click', () => {
        draftStatus = btn.dataset.st;
        $('#qr-status', body).querySelectorAll('[data-st]').forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
        if (draftStatus === 'unread') {
          startedEl.value = '';
          finishedEl.value = '';
          pageEl.value = '';
        } else if (draftStatus === 'reading') {
          if (!startedEl.value) startedEl.value = todayStr;
          finishedEl.value = '';
        } else if (draftStatus === 'read') {
          if (!finishedEl.value) finishedEl.value = todayStr;
          if (book.page_count) pageEl.value = String(book.page_count);
        } else if (draftStatus === 'abandoned') {
          finishedEl.value = '';
        }
        syncQuickPriorityUi();
        persistNow();
      });
    });

    startedEl.addEventListener('change', persistNow);
    finishedEl.addEventListener('change', persistNow);
    pageEl.addEventListener('change', persistNow);
    privEl.addEventListener('change', () => {
      draftPrivate = privEl.checked;
      persistNow();
    });
    rankEl?.addEventListener('change', () => {
      draftWishlistRank = rankEl.value ? Number(rankEl.value) : null;
      persistNow();
    });

    body.querySelectorAll('[data-qr-sid]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const sid = btn.dataset.qrSid;
        const prevShelves = new Set(assignedShelves);
        if (assignedShelves.has(sid)) assignedShelves.delete(sid);
        else assignedShelves.add(sid);
        btn.setAttribute('aria-pressed', String(assignedShelves.has(sid)));
        syncQuickPriorityUi();
        try {
          const applied = await api.setBookShelves(book.id, [...assignedShelves]);
          assignedShelves = new Set(applied);
          applyShelvesToBook(book.id, applied);
          body.querySelectorAll('[data-qr-sid]').forEach((b) => {
            b.setAttribute('aria-pressed', String(assignedShelves.has(b.dataset.qrSid)));
          });
          syncQuickPriorityUi();
          statusHint.textContent = 'Regal gespeichert ✓';
          refreshOverviewSection();
        } catch (err) {
          assignedShelves = prevShelves;
          btn.setAttribute('aria-pressed', String(assignedShelves.has(sid)));
          syncQuickPriorityUi();
          toast(err.message, 'error');
        }
      });
    });

    $('#qr-open-detail', body).addEventListener('click', () => closeModal(false));
    $('#qr-done', body).addEventListener('click', () => closeModal());
  });
}

// ─── CUSTOM SHELVES MANAGER MODAL ───
function openShelvesModal(onDone = null) {
  openModal('Eigene Regale verwalten', (body) => {
    const genres = allGenres();

    function buildRuleFromInputs() {
      const rule = {};
      const status = $('#smart-sh-status', body)?.value || '';
      const ownership = $('#smart-sh-ownership', body)?.value || '';
      const maxPagesRaw = $('#smart-sh-max-pages', body)?.value.trim() || '';
      const minRatingRaw = $('#smart-sh-min-rating', body)?.value || '';
      const minRankRaw = $('#smart-sh-min-rank', body)?.value || '';
      const genre = $('#smart-sh-genre', body)?.value || '';
      const q = $('#smart-sh-q', body)?.value.trim() || '';
      if (status && status !== 'all') rule.status = status;
      if (ownership && ownership !== 'all') rule.ownership = ownership;
      if (maxPagesRaw) {
        const n = Number(maxPagesRaw);
        if (Number.isFinite(n) && n > 0) rule.max_pages = Math.floor(n);
      }
      if (minRatingRaw) {
        const n = Number(minRatingRaw);
        if (Number.isFinite(n) && n >= 1 && n <= 10) rule.min_rating = n;
      }
      if (minRankRaw) {
        const n = Number(minRankRaw);
        if (Number.isFinite(n) && n >= 1 && n <= 10) rule.min_wishlist_rank = n;
      }
      if (genre && genre !== 'all') rule.genre = genre;
      if (q) rule.q = q;
      return rule;
    }

    function updateSmartPreview() {
      const previewEl = $('#smart-sh-preview', body);
      if (!previewEl) return;
      const rule = buildRuleFromInputs();
      if (!Object.keys(rule).length) {
        previewEl.textContent = 'Vorschau: Mindestens eine Filterbedingung wählen';
        return;
      }
      const ownBooks = state.books.filter((b) => b.is_mine !== false);
      const count = ownBooks.filter((b) => matchesSmartRule(b, rule)).length;
      previewEl.textContent = `Vorschau: ${count} ${count === 1 ? 'Treffer' : 'Treffer'} in deiner Bibliothek`;
    }

    function draw() {
      body.innerHTML = `
        <form id="shelf-create-form" class="form-grid">
          <div class="field">
            <label for="sh-name">Neues Regal</label>
            <input id="sh-name" class="input" placeholder="z. B. Favoriten, Urlaub 2026 …" maxlength="50" required />
          </div>
          <div class="field" style="justify-content:flex-end;">
            <button type="submit" class="btn btn--primary" title="Neues Regal anlegen">Regal anlegen</button>
          </div>
        </form>
        <p class="body-copy">Angepinnte Regale erscheinen direkt oben auf deiner Startseite. „Favoriten“ und „Kindle“ werden beim Anlegen automatisch gepinnt.</p>

        <section class="panel" aria-label="Intelligentes Regal (aus Filterregel)" style="margin:14px 0 18px;padding:14px;">
          <div class="panel-head" style="margin-bottom:10px;">
            <div>
              <h3 class="shelf-title" style="font-size:0.9375rem;">Intelligentes Regal (aus Filterregel)</h3>
              <span class="meta-label">Aktualisiert sich automatisch bei Änderungen an deinen Büchern</span>
            </div>
            <button type="button" class="btn btn--outline btn--sm" id="btn-smart-from-current" title="Aktive Filter aus der Übersicht übernehmen">Aktuelle Filter als intelligentes Regal übernehmen</button>
          </div>
          <form id="smart-shelf-form" style="display:flex;flex-direction:column;gap:12px;">
            <div class="reading-grid" style="margin-bottom:0;">
              <div class="field">
                <label for="smart-sh-name">Regalname</label>
                <input id="smart-sh-name" class="input" placeholder="z. B. Kurze Ungelesene" maxlength="50" required />
              </div>
              <div class="field">
                <label for="smart-sh-status">Lesestatus</label>
                <select id="smart-sh-status" class="select">
                  <option value="all">Alle Status</option>
                  <option value="unread">Ungelesen</option>
                  <option value="reading">Wird gelesen</option>
                  <option value="read">Gelesen</option>
                  <option value="abandoned">Abgebrochen</option>
                </select>
              </div>
              <div class="field">
                <label for="smart-sh-ownership">Besitzart</label>
                <select id="smart-sh-ownership" class="select">
                  <option value="all">Alle Besitzarten</option>
                  <option value="digital">Digital</option>
                  <option value="physical">Physisch</option>
                  <option value="both">Digital + Physisch</option>
                  <option value="library">Bücherei</option>
                  <option value="none">Ohne Besitz</option>
                </select>
              </div>
              <div class="field">
                <label for="smart-sh-max-pages">Max. Seitenzahl</label>
                <input id="smart-sh-max-pages" type="number" min="1" max="100000" class="input" placeholder="z. B. 350" />
              </div>
              <div class="field">
                <label for="smart-sh-min-rating">Min. Bewertung</label>
                <select id="smart-sh-min-rating" class="select">
                  <option value="">Alle Bewertungen</option>
                  ${[2, 4, 5, 6, 7, 8, 9, 10].map((v) => `<option value="${v}">ab ${(v / 2).toFixed(1).replace('.', ',')} ★</option>`).join('')}
                </select>
              </div>
              <div class="field">
                <label for="smart-sh-min-rank">Min. Priorität</label>
                <select id="smart-sh-min-rank" class="select">
                  <option value="">Alle Prioritäten</option>
                  ${[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((v) => `<option value="${v}">ab ${v}/10</option>`).join('')}
                </select>
              </div>
              <div class="field">
                <label for="smart-sh-genre">Genre</label>
                <select id="smart-sh-genre" class="select">
                  <option value="all">Alle Genres</option>
                  ${genres.map((g) => `<option value="${esc(g)}">${esc(g)}</option>`).join('')}
                </select>
              </div>
              <div class="field">
                <label for="smart-sh-q">Suchbegriff</label>
                <input id="smart-sh-q" type="search" class="input" placeholder="Titel, Autor, Serie …" maxlength="100" />
              </div>
            </div>
            <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;">
              <span class="meta-label" id="smart-sh-preview" role="status" aria-live="polite">Vorschau: Mindestens eine Filterbedingung wählen</span>
              <button type="submit" class="btn btn--primary btn--sm" title="Intelligentes Regal speichern">Intelligentes Regal anlegen</button>
            </div>
          </form>
        </section>

        <div class="file-list">
          ${state.shelves.length ? state.shelves.map((s) => {
            const ruleHint = s.filter_rule ? smartRuleSummary(s.filter_rule) : '';
            return `
            <div class="file-row">
              <div class="file-row-info">
                <span class="file-row-name">${esc(s.name)}${s.is_default ? ' <span class="badge badge--nofile" style="margin-left:6px;">Standard</span>' : ''}${s.filter_rule ? ' <span class="badge badge--reading" style="margin-left:6px;">Intelligent</span>' : ''}${s.is_pinned ? ' <span class="badge badge--read" style="margin-left:6px;">Angepinnt</span>' : ''}</span>
                <span class="meta-label">${s.book_count} ${s.book_count === 1 ? 'Buch' : 'Bücher'}${ruleHint ? `, ${esc(ruleHint)}` : ''}</span>
              </div>
              <div class="file-row-actions">
                <button type="button" class="btn btn--outline btn--sm" data-pin-shelf="${esc(s.id)}" data-pinned="${s.is_pinned ? '1' : '0'}" aria-pressed="${s.is_pinned ? 'true' : 'false'}" title="${s.is_pinned ? 'Regal von der Startseite lösen' : 'Regal auf der Startseite anpinnen'}">${s.is_pinned ? 'Lösen' : 'Anpinnen'}</button>
                ${s.is_default ? '' : `<button type="button" class="btn btn--danger btn--sm" data-del-shelf="${esc(s.id)}" title="Regal löschen">Löschen</button>`}
              </div>
            </div>
          `;
          }).join('') : '<div class="empty-state"><strong>Noch keine eigenen Regale angelegt.</strong><span class="meta-label">Gib oben einen Namen ein, um dein erstes Regal anzulegen.</span></div>'}
        </div>
      `;

      $('#shelf-create-form', body).addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const created = await api.createShelf({ name: $('#sh-name', body).value });
          if (created) state.shelves.push(created);
          toast('Regal angelegt.', 'ok');
          draw();
          if (onDone) onDone();
          else if (!location.hash || location.hash === '#/') renderOverview();
        } catch (err) {
          toast(err.message, 'error');
        }
      });

      for (const id of [
        '#smart-sh-status',
        '#smart-sh-ownership',
        '#smart-sh-max-pages',
        '#smart-sh-min-rating',
        '#smart-sh-min-rank',
        '#smart-sh-genre',
        '#smart-sh-q',
      ]) {
        const el = $(id, body);
        el?.addEventListener('input', updateSmartPreview);
        el?.addEventListener('change', updateSmartPreview);
      }

      $('#btn-smart-from-current', body)?.addEventListener('click', () => {
        const f = state.filter;
        let adopted = false;
        const statusEl = $('#smart-sh-status', body);
        const ownEl = $('#smart-sh-ownership', body);
        const maxPagesEl = $('#smart-sh-max-pages', body);
        const minRatingEl = $('#smart-sh-min-rating', body);
        const minRankEl = $('#smart-sh-min-rank', body);
        const genreEl = $('#smart-sh-genre', body);
        const qEl = $('#smart-sh-q', body);

        if (statusEl) statusEl.value = 'all';
        if (ownEl) ownEl.value = 'all';
        if (maxPagesEl) maxPagesEl.value = '';
        if (minRatingEl) minRatingEl.value = '';
        if (minRankEl) minRankEl.value = '';
        if (genreEl) genreEl.value = 'all';
        if (qEl) qEl.value = '';

        const activeSmart = f.shelf !== 'all' ? state.shelves.find((s) => s.id === f.shelf && s.filter_rule) : null;
        if (activeSmart) {
          const r = parseSmartRule(activeSmart.filter_rule);
          if (r) {
            if (r.status && statusEl) { statusEl.value = r.status; adopted = true; }
            if (r.ownership && ownEl) { ownEl.value = r.ownership; adopted = true; }
            if (r.max_pages != null && maxPagesEl) { maxPagesEl.value = String(r.max_pages); adopted = true; }
            if (r.min_rating != null && minRatingEl) { minRatingEl.value = String(r.min_rating); adopted = true; }
            if (r.min_wishlist_rank != null && minRankEl) { minRankEl.value = String(r.min_wishlist_rank); adopted = true; }
            if (r.genre && genreEl) { genreEl.value = r.genre; adopted = true; }
            if (r.q && qEl) { qEl.value = r.q; adopted = true; }
          }
        }
        if (f.status && f.status !== 'all' && statusEl) {
          statusEl.value = f.status;
          adopted = true;
        }
        const filesMap = {
          physical: 'physical',
          digital: 'digital',
          with: 'digital',
          library: 'library',
          wishlist: 'none',
        };
        if (f.files && filesMap[f.files] && ownEl) {
          ownEl.value = filesMap[f.files];
          adopted = true;
        }
        if (f.genre && f.genre !== 'all' && genreEl) {
          genreEl.value = f.genre;
          adopted = true;
        }
        if (f.q && f.q.trim() && qEl) {
          qEl.value = f.q.trim();
          adopted = true;
        }

        updateSmartPreview();
        if (!adopted) {
          toast('Aktuell sind keine übernehmbaren Filter in der Übersicht gesetzt.', 'info');
          return;
        }
        const nameEl = $('#smart-sh-name', body);
        if (nameEl && !nameEl.value.trim()) {
          const summary = smartRuleSummary(buildRuleFromInputs());
          if (summary) nameEl.value = summary.slice(0, 50);
        }
        nameEl?.focus();
        toast('Aktuelle Filter übernommen.', 'ok');
      });

      $('#smart-shelf-form', body)?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const name = $('#smart-sh-name', body)?.value.trim() || '';
        const rule = buildRuleFromInputs();
        if (!Object.keys(rule).length) {
          toast('Bitte mindestens eine Filterbedingung für das intelligente Regal wählen.', 'error');
          return;
        }
        try {
          const created = await api.createShelf({
            name,
            filter_rule: JSON.stringify(rule),
          });
          if (created) state.shelves.push(created);
          toast('Intelligentes Regal angelegt.', 'ok');
          draw();
          if (onDone) onDone();
          else if (!location.hash || location.hash === '#/') renderOverview();
        } catch (err) {
          toast(err.message, 'error');
        }
      });

      body.querySelectorAll('[data-pin-shelf]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const sid = btn.dataset.pinShelf;
          const nextPin = btn.dataset.pinned !== '1';
          try {
            const updated = await api.pinShelf(sid, nextPin);
            const sh = state.shelves.find((s) => s.id === sid);
            if (sh) sh.is_pinned = updated?.is_pinned ?? nextPin;
            toast(nextPin ? 'Regal angepinnt.' : 'Regal gelöst.', 'ok');
            draw();
            if (onDone) onDone();
            else refreshOverviewSection();
          } catch (err) {
            toast(err.message, 'error');
          }
        });
      });

      body.querySelectorAll('[data-del-shelf]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const sid = btn.dataset.delShelf;
          if (!confirm('Dieses Regal entfernen? Die Bücher selbst bleiben erhalten.')) return;
          try {
            await api.deleteShelf(sid);
            state.shelves = state.shelves.filter((s) => s.id !== sid);
            for (const b of state.books) {
              if (Array.isArray(b.shelf_ids) && b.shelf_ids.includes(sid)) {
                b.shelf_ids = b.shelf_ids.filter((id) => id !== sid);
              }
            }
            if (state.filter.shelf === sid) state.filter.shelf = 'all';
            toast('Regal gelöscht.', 'ok');
            draw();
            if (onDone) onDone();
            else if (!location.hash || location.hash === '#/') renderOverview();
          } catch (err) {
            toast(err.message, 'error');
          }
        });
      });
    }
    draw();
  });
}

// ─── VISITOR SUGGESTIONS INBOX MODAL ───
function openSuggestionsModal() {
  openModal('Buchvorschläge von Besuchern', (body) => {
    async function loadAndDraw() {
      body.innerHTML = '<p class="meta-label" role="status" aria-live="polite">Lade Buchvorschläge …</p>';
      try {
        const items = await api.listSuggestions();
        if (state.me) {
          state.me.pending_suggestions = items.filter((x) => x.status === 'pending').length;
        }
        const pubUrl = `${location.origin}/u/${encodeURIComponent(state.me?.username || '')}`;
        if (!items.length) {
          body.innerHTML = `
            <p class="body-copy">Noch keine Buchvorschläge eingegangen. Teile deine öffentliche Seite, damit Freunde dir Bücher vorschlagen können:</p>
            <div class="file-row">
              <code class="file-row-name">${esc(pubUrl)}</code>
              <a href="${esc(pubUrl)}" class="btn btn--outline btn--sm" title="Öffentliche Seite öffnen">Öffnen <span aria-hidden="true">↗</span></a>
            </div>`;
          return;
        }
        body.innerHTML = `
          <div class="result-list">
            ${items.map((s) => {
              const badge = s.status === 'pending'
                ? '<span class="badge badge--reading">Offen</span>'
                : s.status === 'accepted'
                  ? '<span class="badge badge--read">Übernommen</span>'
                  : '<span class="badge badge--nofile">Verworfen</span>';
              return `
                <div class="panel" style="padding:16px;">
                  <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px;">
                    <span class="meta-label">Von ${esc(s.suggester_name)}, ${esc(formatDate(s.created_at))}</span>
                    <div style="display:flex;gap:6px;align-items:center;">
                      <span class="badge" data-sug-score="${esc(s.id)}" hidden></span>
                      ${badge}
                    </div>
                  </div>
                  <div class="result-title" style="font-size:1.0625rem;">${esc(s.title)}</div>
                  <div class="result-meta" style="margin-bottom:8px;">
                    ${esc(s.author || 'Unbekannter Autor')}${s.page_count ? `, ${s.page_count} Seiten` : ''}${s.isbn13 ? `, ISBN ${esc(s.isbn13)}` : ''}
                  </div>
                  ${s.message ? `<p class="body-copy" style="margin-bottom:12px;">„${esc(s.message)}“</p>` : ''}
                  <div style="display:flex;flex-wrap:wrap;gap:8px;">
                    ${s.status === 'pending' ? `
                      <button type="button" class="btn btn--primary btn--sm" data-sug-wish="${esc(s.id)}" title="Auf die Wunschliste übernehmen">+ Auf Wunschliste</button>
                      <button type="button" class="btn btn--outline btn--sm" data-sug-phys="${esc(s.id)}" title="Als physisches Buch hinzufügen">+ Physisch</button>
                      <button type="button" class="btn btn--outline btn--sm" data-sug-dig="${esc(s.id)}" title="Als digitales Buch hinzufügen">+ Digital</button>
                      <button type="button" class="btn btn--outline btn--sm" data-sug-dismiss="${esc(s.id)}" title="Vorschlag verwerfen">Verwerfen</button>
                    ` : ''}
                    ${s.accepted_book_id ? `<a href="#/book/${esc(s.accepted_book_id)}" class="btn btn--outline btn--sm" data-close-modal title="Übernommenes Buch öffnen">Zum Buch</a>` : ''}
                    <button type="button" class="btn btn--danger btn--sm" data-sug-del="${esc(s.id)}" title="Vorschlag löschen">Löschen</button>
                  </div>
                </div>`;
            }).join('')}
          </div>`;

        // Lazy-load cached external Book-Score for each suggestion without blocking modal render
        items.slice(0, 12).forEach((s) => {
          api.bookScore({ title: s.title, author: s.author, isbn: s.isbn13 })
            .then((sc) => {
              if (!sc || !sc.score_avg) return;
              const el = body.querySelector(`[data-sug-score="${CSS.escape(s.id)}"]`);
              if (!el) return;
              const avg = sc.score_avg.toFixed(1).replace('.', ',');
              el.textContent = `★ ${avg}${sc.score_count ? ` (${sc.score_count.toLocaleString('de-DE')})` : ''}`;
              el.title = `Community-Score (${sc.score_source || 'API'})`;
              el.hidden = false;
            })
            .catch(() => {});
        });

        body.querySelectorAll('[data-close-modal]').forEach((a) => a.addEventListener('click', () => closeModal(false)));

        async function handleAccept(id, payload, label) {
          try {
            const res = await api.acceptSuggestion(id, payload);
            if (res?.book_id) {
              const created = await api.getBook(res.book_id).catch(() => null);
              if (created) upsertBookInState(created);
              else await refreshBooksAndShelves();
            } else {
              await refreshBooksAndShelves();
            }
            toast(`Vorschlag ${label}.`, 'ok');
            await loadAndDraw();
            refreshOverviewSection();
          } catch (err) {
            toast(err.message, 'error');
          }
        }
        body.querySelectorAll('[data-sug-wish]').forEach((btn) => {
          btn.addEventListener('click', () => handleAccept(btn.dataset.sugWish, { add_to_wishlist: true, ownership: null }, 'auf die Wunschliste übernommen'));
        });
        body.querySelectorAll('[data-sug-phys]').forEach((btn) => {
          btn.addEventListener('click', () => handleAccept(btn.dataset.sugPhys, { add_to_wishlist: false, ownership: 'physical' }, 'als physisches Buch hinzugefügt'));
        });
        body.querySelectorAll('[data-sug-dig]').forEach((btn) => {
          btn.addEventListener('click', () => handleAccept(btn.dataset.sugDig, { add_to_wishlist: false, ownership: 'digital' }, 'als digitales Buch hinzugefügt'));
        });
        body.querySelectorAll('[data-sug-dismiss]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            try {
              await api.dismissSuggestion(btn.dataset.sugDismiss);
              await loadAndDraw();
              if (!location.hash || location.hash === '#/') renderOverview();
            } catch (err) {
              toast(err.message, 'error');
            }
          });
        });
        body.querySelectorAll('[data-sug-del]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            try {
              await api.deleteSuggestion(btn.dataset.sugDel);
              await loadAndDraw();
              if (!location.hash || location.hash === '#/') renderOverview();
            } catch (err) {
              toast(err.message, 'error');
            }
          });
        });
      } catch (err) {
        body.innerHTML = `
          <div class="alert-box" role="alert">
            <strong>Buchvorschläge konnten nicht geladen werden</strong>
            <span>Ursache: ${esc(err?.message || 'Verbindung zum Server fehlgeschlagen.')}</span>
            <button type="button" class="btn btn--outline btn--sm" id="sug-retry" style="align-self:flex-start;">Erneut versuchen</button>
          </div>`;
        $('#sug-retry', body)?.addEventListener('click', loadAndDraw);
      }
    }
    loadAndDraw();
  });
}

function openAuthorModal(authorName) {
  openModal(`Autor: ${authorName}`, (body) => {
    const loadAuthor = () => {
      body.innerHTML = '<p class="meta-label" role="status" aria-live="polite">Lade Autorenprofil (Wikipedia) …</p>';
      api.authorInfo(authorName)
        .then((info) => {
          body.innerHTML = `
            <div style="display:flex;flex-wrap:wrap;gap:18px;align-items:flex-start;">
              ${info.image_url ? `<img src="${api.proxyCoverUrl(info.image_url)}" alt="${esc(info.name)}" width="120" height="160" style="width:120px;height:160px;object-fit:cover;border:1px solid var(--line-strong);border-radius:var(--radius-sm);" />` : ''}
              <div style="flex:1 1 260px;display:flex;flex-direction:column;gap:8px;">
                <h3 class="serif-heading" style="font-size:1.875rem;">${esc(info.name)}</h3>
                ${info.description ? `<p class="meta-label">${esc(info.description)}</p>` : ''}
                <p class="body-copy">${esc(info.bio || 'Kein Wikipedia-Eintrag gefunden.')}</p>
                ${info.wikipedia_url ? `<a href="${esc(info.wikipedia_url)}" target="_blank" rel="noopener noreferrer" class="btn btn--outline btn--sm" style="align-self:flex-start;">Wikipedia (${esc((info.wikipedia_lang || 'de').toUpperCase())}) <span aria-hidden="true">↗</span></a>` : ''}
              </div>
            </div>
            <section class="panel" style="margin-top:8px;">
              <div class="panel-head">
                <h3 class="shelf-title">In deiner Bibliothek</h3>
                <span class="meta-label">${info.books.length} ${info.books.length === 1 ? 'Buch' : 'Bücher'}</span>
              </div>
              <div class="file-list">
                ${info.books.map((b) => `
                  <div class="file-row">
                    <div class="file-row-info">
                      <span class="file-row-name">${esc(b.title)}</span>
                      <span class="meta-label">${esc(statusLabel(b.status))}${b.rating ? `, ${fmtStars(b.rating)}` : ''}</span>
                    </div>
                    <a href="#/book/${esc(b.id)}" class="btn btn--outline btn--sm" data-close-modal>Öffnen</a>
                  </div>
                `).join('')}
              </div>
            </section>
          `;
          body.querySelectorAll('[data-close-modal]').forEach((a) => a.addEventListener('click', () => closeModal(false)));
        })
        .catch((err) => {
          body.innerHTML = `
            <div class="alert-box" role="alert">
              <strong>Autorenprofil konnte nicht geladen werden</strong>
              <span>Ursache: ${esc(err?.message || 'Wikipedia-Abfrage fehlgeschlagen.')}</span>
              <button type="button" class="btn btn--outline btn--sm" id="author-retry" style="align-self:flex-start;">Erneut versuchen</button>
            </div>`;
          $('#author-retry', body)?.addEventListener('click', loadAuthor);
        });
    };
    loadAuthor();
  });
}

// ─── EXTRACTED FEATURE MODALS (web/js/modals.js) ───
const {
  openSurpriseModal,
  openPublicDropsModal,
  renderPublicDropsManager,
  renderJobsBackupPanel,
  openDuplicatesModal,
  openQualityInboxModal,
  openImportManualModal,
} = createFeatureModals({
  api,
  state,
  openModal,
  closeModal,
  toast,
  esc,
  fmtSize,
  todayIso,
  bookAgeLabel,
  allGenres,
  refreshLibrary,
  onLibraryChanged: () => {
    if (!location.hash || location.hash === '#/') renderOverview();
  },
});

// ─── EXTRACTED VIEW & MODAL MODULES (book-detail.js, tools.js, add-book.js) ───
let renderBookDetail = async () => {};
let openAddModal = () => {};

({ openAddModal } = createAddBookModule({
  state,
  refreshLibrary,
  renderOverview,
  openQuickRateModal,
  openImportManualModal,
}));

({ renderBookDetail } = createBookDetailModule({
  state,
  getViewRoot: () => viewRoot,
  renderBookCard,
  refreshLibrary,
  openShelvesModal,
  openSeriesAssignModal,
  openBookSeriesDiscoverModal,
  openAuthorModal,
  openAddModal: (tab, opts) => openAddModal(tab, opts),
}));

// Einstellungsseiten (settings-pages.js) werden erst beim ersten Aufruf geladen.
let circleSettingsSavedCb = null;

// Gleicher Hash wird neu gerendert (z. B. Suche auf derselben Seite), sonst feuert hashchange nicht.
function navigateTo(hash) {
  if (location.hash === hash) window.dispatchEvent(new Event('hashchange'));
  else location.hash = hash;
}
const settingsDeps = {
  state,
  refreshLibrary,
  renderOverview,
  renderPublicDropsManager,
  renderJobsBackupPanel,
  openDuplicatesModal,
  openQualityInboxModal,
  openImportManualModal,
  onCircleSaved: (saved) => {
    const cb = circleSettingsSavedCb;
    circleSettingsSavedCb = null;
    cb?.(saved);
  },
};

// ─── READING GOAL MODAL (MULTI-GOALS) ───
function openGoalModal(year, existing) {
  openModal(`Leseziele ${year}`, (body) => {
    body.innerHTML = `
      <form id="goal-form">
        <div class="form-grid" style="margin-bottom:14px;">
          <div class="field">
            <label for="goal-books">Bücher (${year})</label>
            <input type="number" id="goal-books" class="input" min="0" max="5000" value="${esc(existing?.target_books ?? '')}" placeholder="z. B. 24" />
          </div>
          <div class="field">
            <label for="goal-pages">Seiten (${year})</label>
            <input type="number" id="goal-pages" class="input" min="0" max="1000000" value="${esc(existing?.target_pages ?? '')}" placeholder="z. B. 8000" />
          </div>
          <div class="field">
            <label for="goal-pages-day">Seiten pro Tag</label>
            <input type="number" id="goal-pages-day" class="input" min="0" max="5000" value="${esc(existing?.target_pages_per_day ?? '')}" placeholder="z. B. 30" />
          </div>
          <div class="field">
            <label for="goal-pages-month">Seiten pro Monat</label>
            <input type="number" id="goal-pages-month" class="input" min="0" max="100000" value="${esc(existing?.target_pages_per_month ?? '')}" placeholder="z. B. 800" />
          </div>
          <div class="field">
            <label for="goal-streak">Lesestreak (Tage)</label>
            <input type="number" id="goal-streak" class="input" min="0" max="3660" value="${esc(existing?.target_streak ?? '')}" placeholder="z. B. 14" />
          </div>
          <div class="field">
            <label for="goal-series">Serien beendet</label>
            <input type="number" id="goal-series" class="input" min="0" max="500" value="${esc(existing?.target_series ?? '')}" placeholder="z. B. 3" />
          </div>
          <div class="field">
            <label for="goal-backlog">Backlog abgearbeitet (Bücher)</label>
            <input type="number" id="goal-backlog" class="input" min="0" max="5000" value="${esc(existing?.target_backlog ?? '')}" placeholder="z. B. 5" />
          </div>
          <div class="field">
            <label for="goal-high-rated">Bücher über 4 Sterne</label>
            <input type="number" id="goal-high-rated" class="input" min="0" max="5000" value="${esc(existing?.target_high_rated ?? '')}" placeholder="z. B. 6" />
          </div>
          <div class="field">
            <label for="goal-authors">Verschiedene Autoren</label>
            <input type="number" id="goal-authors" class="input" min="0" max="5000" value="${esc(existing?.target_authors ?? '')}" placeholder="z. B. 15" />
          </div>
          <div class="field">
            <label for="goal-genres">Verschiedene Genres</label>
            <input type="number" id="goal-genres" class="input" min="0" max="200" value="${esc(existing?.target_genres ?? '')}" placeholder="z. B. 6" />
          </div>
          <div class="field">
            <label for="goal-continents">Kontinente (1–6)</label>
            <input type="number" id="goal-continents" class="input" min="0" max="6" value="${esc(existing?.target_continents ?? '')}" placeholder="z. B. 4" />
          </div>
        </div>
        <p class="body-copy" style="margin-bottom:14px;">Leere Felder bleiben inaktiv. Alle leer = Ziele für ${year} entfernen.</p>
        <div class="form-actions">
          <button type="submit" class="btn btn--primary" title="Leseziele speichern">Ziele speichern</button>
        </div>
      </form>
    `;
    $('#goal-form', body).addEventListener('submit', async (e) => {
      e.preventDefault();
      const numOrNull = (sel) => {
        const v = $(sel, body)?.value.trim();
        return v ? Number(v) : null;
      };
      try {
        await api.saveGoal(year, {
          target_books: numOrNull('#goal-books'),
          target_pages: numOrNull('#goal-pages'),
          target_pages_per_day: numOrNull('#goal-pages-day'),
          target_pages_per_month: numOrNull('#goal-pages-month'),
          target_streak: numOrNull('#goal-streak'),
          target_series: numOrNull('#goal-series'),
          target_backlog: numOrNull('#goal-backlog'),
          target_high_rated: numOrNull('#goal-high-rated'),
          target_authors: numOrNull('#goal-authors'),
          target_genres: numOrNull('#goal-genres'),
          target_continents: numOrNull('#goal-continents'),
        });
        toast(`Leseziele ${year} gespeichert.`, 'ok');
        closeModal();
        renderStatsRoute();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  });
}

// ─── STATISTICS TAB ───
async function renderStatsRoute(root = viewRoot) {
  if (!root.isConnected) return;
  root.innerHTML = '<div class="state-box" role="status" aria-live="polite"><p class="meta-label">Berechne Lesestatistik …</p></div>';
  try {
    let [data, activity] = await Promise.all([
      api.getStats(state.stats.year, state.stats.mode),
      api.getActivity(365, state.stats.year).catch(() => null),
    ]);
    if (!state.stats.initialized && data.totals.period_books_read === 0 && data.totals.read_books > 0) {
      state.stats.year = 'all';
      [data, activity] = await Promise.all([
        api.getStats('all', state.stats.mode),
        api.getActivity(365, 'all').catch(() => null),
      ]);
    }
    state.stats.initialized = true;
    renderStatsView(root, data, {
      year: state.stats.year,
      mode: state.stats.mode,
      activity,
      books: state.books,
      me: state.me,
      onFilterChange: ({ year, mode }) => {
        state.stats.year = year;
        state.stats.mode = mode;
        renderStatsRoute(root);
      },
      onEditGoal: (goalYear, existing) => openGoalModal(goalYear, existing),
      onLogActivity: async (payload) => {
        try {
          await api.logActivity(payload);
          toast('Lesetag gespeichert.', 'ok');
          await renderStatsRoute(root);
        } catch (err) {
          toast(err.message, 'error');
        }
      },
      onEnrichContinents: async () => {
        try {
          const rep = await api.enrichContinents();
          toast(
            `${rep.resolved} von ${rep.checked} Autoren zugeordnet${rep.remaining ? ` (${rep.remaining} offen)` : ''}.`,
            'ok',
          );
          await renderStatsRoute(root);
        } catch (err) {
          toast(err.message, 'error');
        }
      },
    });
  } catch (err) {
    root.innerHTML = `
      <div class="alert-box" role="alert">
        <strong>Statistik konnte nicht geladen werden</strong>
        <span>Ursache: ${esc(err?.message || 'Verbindung zum Server fehlgeschlagen.')}</span>
        <button type="button" class="btn btn--outline btn--sm" id="stats-retry" style="align-self:flex-start;" title="Statistik erneut laden">Erneut versuchen</button>
      </div>`;
    $('#stats-retry', root)?.addEventListener('click', () => renderStatsRoute(root));
  }
}

// ─── ROUTER & BOOTSTRAP ───
async function refreshLibrary() {
  let partialErr = false;
  const [books, shelves, quotes, tags] = await Promise.all([
    api.listBooks({ scope: state.filter.scope, owner: state.filter.owner }),
    api.listShelves(),
    api.listQuotes().catch(() => {
      partialErr = true;
      return state.quotes;
    }),
    api.listTags().catch(() => {
      partialErr = true;
      return state.tags;
    }),
  ]);
  state.books = books;
  state.shelves = shelves;
  state.quotes = quotes;
  setTagState(tags);
  if (partialErr) {
    toast('Zitate oder Tags konnten nicht aktualisiert werden.', 'error');
  }
}

function updateCircleBadges(count) {
  state.circleUnread = count;
  syncMehrBadge(state, count);
  const n = Number(count) || 0;
  ['#circle-badge', '#circle-badge-desk', '#circle-badge-mob'].forEach((sel) => {
    const el = $(sel);
    if (!el) return;
    el.hidden = n <= 0;
    if (sel !== '#circle-badge') el.textContent = n > 0 ? String(n) : '';
  });
}

// Auf dem Handy liegen Statistik, Zitate, Lesekreis und Einstellungen unter „Mehr“.
const MOBILE_TAB_OF = { quotes: 'mehr', stats: 'mehr', circle: 'mehr', settings: 'mehr', mehr: 'mehr', textsuche: 'suche', suche: 'suche' };

function updateNavActive(tab) {
  document.querySelectorAll('[data-tab]').forEach((a) => {
    const target = a.closest('#mobile-bottom-nav') ? (MOBILE_TAB_OF[tab] ?? tab) : tab;
    if (a.dataset.tab === target) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
}

let discoverRenderSeq = 0;

async function renderDiscoverRoute() {
  // Späte Antworten einer alten Ansicht dürfen eine neuere (z. B. Übersicht nach Sprung) nicht überschreiben.
  const seq = ++discoverRenderSeq;
  const stale = () => seq !== discoverRenderSeq || !(location.hash || '').startsWith('#/discover');
  viewRoot.innerHTML = '<div class="state-box" role="status" aria-live="polite"><p class="meta-label">Berechne Empfehlungen &amp; Buchuniversum …</p></div>';
  try {
    const [recs, universe] = await Promise.all([
      api.discoverRecommendations(state.discoverMood),
      api.discoverUniverse(),
    ]);
    if (stale()) return;
    renderDiscoverView(viewRoot, {
      recs,
      universe,
      mood: state.discoverMood,
      coverUrlFn: (b, thumb) => api.coverUrl(b, thumb),
      onMoodChange: (m) => {
        state.discoverMood = m;
        renderDiscoverRoute();
      },
      coverProxyFn: (url) => api.proxyCoverUrl(url),
      onLoadExternal: (m) => api.discoverExternal(m),
      onDrawSurprise: (source) => api.discoverSurprise(source),
      onAddWishlist: async (item) => {
        const wlId = state.me?.wishlist_shelf_id || null;
        const created = await api.createBook({
          title: item.title,
          authors: item.authors || [],
          isbn13: item.isbn13 || null,
          published_date: item.published_year ? String(item.published_year) : null,
          cover_url: item.cover_url || null,
          ownership: 'none',
          status: 'unread',
          shelf_ids: wlId ? [wlId] : [],
        });
        upsertBookInState(created);
        toast(`„${item.title}“ auf die Wunschliste gesetzt.`, 'ok');
      },
    });
    const linksHost = viewRoot.querySelector('#links-host');
    if (linksHost) {
      import('./link-collection.js')
        .then(({ mountLinkCollection }) => mountLinkCollection(linksHost))
        .catch(() => { linksHost.innerHTML = '<p class="meta-label">Linksammlung konnte nicht geladen werden.</p>'; });
    }
    // Bestenlisten laden erst nach dem Rendern des Entdecken-Bereichs (eigenes Modul, dynamisch).
    const booklistsHost = viewRoot.querySelector('#booklists-host');
    if (booklistsHost) {
      import('./booklists.js')
        .then(({ mountBooklists }) => mountBooklists(booklistsHost, {
          notify: toast,
          onBookCreated: (book) => upsertBookInState(book),
        }))
        .catch(() => {
          booklistsHost.innerHTML = '<p class="meta-label">Bestenlisten konnten nicht geladen werden.</p>';
        });
    }
  } catch (err) {
    if (stale()) return;
    viewRoot.innerHTML = `
      <div class="alert-box" role="alert">
        <strong>Entdecken konnte nicht geladen werden</strong>
        <span>Ursache: ${esc(err?.message || 'Verbindung zum Server fehlgeschlagen.')}</span>
        <button type="button" class="btn btn--outline btn--sm" id="disc-retry" style="align-self:flex-start;" title="Entdecken-Ansicht erneut laden">Erneut versuchen</button>
      </div>`;
    $('#disc-retry')?.addEventListener('click', renderDiscoverRoute);
  }
}

// Neue Version übernommen, während der Tab offen war: beim nächsten Seitenwechsel neu laden,
// sonst trifft der alte Code im Speicher auf neu geladene Module.
let reloadOnNextRoute = false;

async function route(event) {
  if (reloadOnNextRoute && event?.type === 'hashchange' && navigator.onLine !== false) {
    reloadOnNextRoute = false;
    location.reload();
    return;
  }
  const navPlan = beginRoute();
  const rendering = renderRoute();
  const root = viewRoot; // renderRoute() setzt den Bereich vor dem ersten await.
  try {
    await rendering;
  } catch (err) {
    if (root === viewRoot) showRouteError(err);
    throw err;
  } finally {
    if (root === viewRoot) finishRoute(navPlan);
  }
}

// Jede Adresse bekommt ihren eigenen Bereich. Späte Antworten einer verlassenen Ansicht schreiben
// dann in den alten, schon entfernten Bereich und überschreiben die neue Ansicht nicht.
let routedHash = null;
function freshViewRoot() {
  const next = viewRoot.cloneNode(false);
  viewRoot.replaceWith(next);
  viewRoot = next;
}

// Ein Klick darf nie folgenlos bleiben: Scheitert eine Ansicht, steht der Grund auf der Seite.
function showRouteError(err) {
  viewRoot.innerHTML = `
    <div class="alert-box" role="alert">
      <strong>Diese Seite konnte nicht geöffnet werden</strong>
      <span>Ursache: ${esc(err?.message || 'Unbekannter Fehler')}</span>
      <button type="button" class="btn btn--outline btn--sm" id="route-reload" style="align-self:flex-start;" title="Bibliothek neu laden">Neu laden</button>
    </div>`;
  $('#route-reload')?.addEventListener('click', () => location.reload());
}

async function renderRoute() {
  if (state.cleanupView) {
    state.cleanupView();
    state.cleanupView = null;
  }
  const hash = location.hash || '#/';
  if (hash !== routedHash) freshViewRoot();
  routedHash = hash;
  const root = viewRoot;
  // Lädt eine Ansicht länger als der Nutzer wartet, wird sie gleich wieder aufgeräumt.
  const keepCleanup = (fn) => {
    if (root === viewRoot) state.cleanupView = fn;
    else fn?.();
  };
  closeMobileFilters();
  syncMehrBadge(state, state.circleUnread || 0);
  refreshSidebar();

  if (hash.startsWith('#/dashboard')) {
    updateNavActive('dashboard');
    await renderDashboardView({
      viewRoot,
      books: state.books,
      me: state.me,
      shelves: state.shelves,
      tags: state.tags,
      toast,
      onRefresh: async () => {
        await refreshLibrary();
        await route();
      },
      onOpenAdd: () => openAddModal('upload'),
      quoteHtml: quoteSpotlightHtml(),
      quoteLong: quotePool().some((q) => q.quote_text.length > LONG_QUOTE),
      wireQuote: wireQuoteSpotlight,
    });
    if (root === viewRoot) showOnboardingResumeHint();
  } else if (hash.startsWith('#/booklist/')) {
    updateNavActive('discover');
    const { renderBooklistEntryPage } = await import('./booklists.js');
    await renderBooklistEntryPage({
      viewRoot: root,
      hash,
      notify: toast,
      onBookCreated: (book) => upsertBookInState(book),
    });
  } else if (hash.startsWith('#/discover')) {
    updateNavActive('discover');
    await renderDiscoverRoute();
  } else if (hash.startsWith('#/stats')) {
    updateNavActive('stats');
    await renderStatsRoute();
  } else if (hash.startsWith('#/mehr')) {
    updateNavActive('mehr');
    renderMoreView({
      viewRoot,
      state,
      actions: {
        suggestions: () => openSuggestionsModal(),
        'public-requests': () => openPublicDropsModal(),
        shelves: () => openShelvesModal(),
        tags: () => openTagsModal({
          state,
          onFilter: (tagId) => {
            state.filter.tags = [tagId];
            resetGridLimit();
            location.hash = '#/';
          },
          onChanged: async () => {
            await refreshLibrary();
          },
        }),
        surprise: () => openSurpriseModal(),
      },
    });
  } else if (hash.startsWith('#/suche')) {
    updateNavActive('suche');
    renderSearchPage({
      viewRoot,
      hash,
      state,
      go: navigateTo,
      openAdd: (term) => openAddModal('search', { initialSearch: term }),
    });
  } else if (hash.startsWith('#/textsuche')) {
    updateNavActive('textsuche');
    const { renderFulltextSearch } = await import('./fulltext-search.js');
    await renderFulltextSearch({ viewRoot: root, hash, toast });
  } else if (hash.startsWith('#/quotes')) {
    updateNavActive('quotes');
    await renderQuotesView({
      viewRoot,
      books: state.books,
      me: state.me,
      toast,
      onQuotesChanged: (items) => { state.quotes = items; },
    });
  } else if (hash.startsWith('#/circle/reads/') && /^#\/circle\/reads\/\d+$/.test(hash)) {
    if (!state.me || state.me.auth_mode === 'none') {
      location.replace('#/');
      return;
    }
    updateNavActive('circle');
    keepCleanup(await renderReadDetail(viewRoot, hash.slice('#/circle/reads/'.length), { toast }));
  } else if (hash.startsWith('#/circle')) {
    if (!state.me || state.me.auth_mode === 'none') {
      location.replace('#/');
      return;
    }
    updateNavActive('circle');
    keepCleanup(await renderCircleView({
      viewRoot,
      me: state.me,
      toast,
      onRefreshLibrary: refreshLibrary,
      onUnreadChange: updateCircleBadges,
      onOpenSettings: (onSaved) => {
        circleSettingsSavedCb = onSaved;
        location.hash = '#/settings/konto?sec=sec-kreis';
      },
    }));
  } else if (hash.startsWith('#/feeds')) {
    // T23: Feeds-Bereich entfernt. Alte Links und Lesezeichen führen zu Entdecken.
    toast('Der Feeds-Bereich wurde entfernt. Empfehlungen findest du unter Entdecken.');
    location.replace('#/discover');
    return;
  } else if (/^#\/settings(\/|\?|$)/.test(hash)) {
    updateNavActive('settings');
    const { renderSettingsRoute } = await import('./settings-pages.js');
    if (root !== viewRoot) return;
    renderSettingsRoute({ hash, viewRoot: root, state, deps: settingsDeps });
  } else if (hash.startsWith('#/read/')) {
    updateNavActive('overview');
    const [routePart, queryPart = ''] = hash.slice('#/read/'.length).split('?');
    const [bookId, fileId] = routePart.split('/').map(decodeURIComponent);
    const query = new URLSearchParams(queryPart);
    const openChapter = query.has('ch') ? Number(query.get('ch')) : null;
    const openHighlight = query.get('hl');
    const findMatch = /^(\d+)-(\d+)$/.exec(query.get('find') || '');
    keepCleanup(await mountReader(viewRoot, {
      bookId,
      fileId,
      openChapter: Number.isInteger(openChapter) ? openChapter : null,
      openHighlight,
      openFind: findMatch ? { start: Number(findMatch[1]), end: Number(findMatch[2]) } : null,
      onProgressSaved: () => {
        api.getBook(bookId).then((b) => upsertBookInState(b)).catch(() => {});
      },
    }));
  } else if (hash.startsWith('#/book/')) {
    updateNavActive('overview');
    const id = decodeURIComponent(hash.slice('#/book/'.length));
    keepCleanup(await renderBookDetail(id));
  } else {
    updateNavActive('overview');
    renderOverview();
    showOnboardingResumeHint();
  }
}

// Mitten in der Einrichtung verlassen: ruhiger Hinweis statt des vollen Assistenten (T87).
function showOnboardingResumeHint() {
  if (state.me?.onboarding_done !== false) return;
  import('./onboarding.js')
    .then((m) => m.mountResumeHint(viewRoot, { state, deps: settingsDeps, startTour: startTourFromApp }))
    .catch(() => {});
}

let sessionAuthHandlerWired = false;
let sessionExpiredShown = false;

function initSessionAuthHandler() {
  if (sessionAuthHandlerWired) return;
  sessionAuthHandlerWired = true;

  const relogin = () => {
    window.location.assign('/app');
  };

  const banner = $('#session-banner');
  $('#session-relogin-btn')?.addEventListener('click', relogin);

  window.addEventListener('bibliothek:unauthorized', () => {
    if (sessionExpiredShown) return;
    sessionExpiredShown = true;
    if (banner) {
      banner.hidden = false;
      return;
    }
    toast('Sitzung abgelaufen. Bitte neu anmelden.', 'error');
  });
}

function initOfflineSupport() {
  const banner = $('#offline-banner');
  const syncOnline = () => {
    if (banner) banner.hidden = navigator.onLine !== false;
  };
  window.addEventListener('online', () => {
    syncOnline();
    toast('Wieder online.', 'ok');
  });
  window.addEventListener('offline', syncOnline);
  syncOnline();

  if ('serviceWorker' in navigator) {
    const sw = navigator.serviceWorker;
    // Beim allerersten Besuch gibt es noch keinen Vorgänger, dann ist kein Neuladen nötig.
    let hadController = Boolean(sw.controller);
    let reloadNow = false;
    sw.addEventListener('controllerchange', () => {
      if (reloadNow) {
        location.reload();
        return;
      }
      if (hadController) reloadOnNextRoute = true;
      hadController = true;
    });

    const showSwUpdateBanner = (worker) => {
      if (!worker || document.getElementById('sw-update-banner')) return;
      const el = document.createElement('div');
      el.id = 'sw-update-banner';
      el.className = 'sw-update-banner';
      el.setAttribute('role', 'status');
      el.innerHTML = '<span>Neue Version verfügbar.</span>'
        + '<div class="sw-update-actions">'
        + '<button type="button" class="btn btn--primary btn--sm" data-sw-reload>Jetzt aktualisieren</button>'
        + '<button type="button" class="btn btn--outline btn--sm" data-sw-dismiss>Später</button>'
        + '</div>';
      el.querySelector('[data-sw-reload]')?.addEventListener('click', () => {
        reloadNow = true;
        worker.postMessage({ type: 'SKIP_WAITING' });
        el.remove();
      });
      el.querySelector('[data-sw-dismiss]')?.addEventListener('click', () => el.remove());
      document.body.appendChild(el);
    };

    sw.register('/sw.js', { scope: '/' }).then((reg) => {
      if (reg.waiting && sw.controller) showSwUpdateBanner(reg.waiting);
      reg.addEventListener('updatefound', () => {
        const next = reg.installing;
        if (!next) return;
        next.addEventListener('statechange', () => {
          if (next.state === 'installed' && sw.controller) {
            showSwUpdateBanner(next);
          }
        });
      });
      let lastCheck = Date.now();
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState !== 'visible' || Date.now() - lastCheck < 5 * 60 * 1000) return;
        lastCheck = Date.now();
        reg.update().catch(() => {});
      });
    }).catch(() => {});
  }
}

function initGlobalDrop() {
  let depth = 0;
  const overlay = $('#drop-overlay');
  window.addEventListener('dragenter', (e) => {
    if (e.dataTransfer?.types?.includes('Files')) {
      depth++;
      overlay.hidden = false;
    }
  });
  window.addEventListener('dragleave', () => {
    depth = Math.max(0, depth - 1);
    if (depth === 0) overlay.hidden = true;
  });
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', async (e) => {
    e.preventDefault();
    depth = 0;
    overlay.hidden = true;
    if (e.target instanceof Element && e.target.closest('#modal-dropzone')) return;
    const files = [...(e.dataTransfer?.files || [])];
    if (!files.length) return;
    toast(`Lade ${files.length} Datei(en) hoch …`);
    try {
      const res = await api.uploadBooks(files);
      const ok = res.filter((r) => r.ok).length;
      const fail = res.filter((r) => !r.ok);
      if (ok) toast(`${ok} Buch/Bücher hinzugefügt.`, 'ok');
      if (fail.length) toast(`${fail.length} Datei(en) übersprungen: ${fail.map((f) => `${f.filename}: ${f.error}`).join(' | ')}`, 'error');
      await refreshLibrary();
      if (!location.hash || location.hash === '#/') renderOverview();
    } catch (err) {
      toast(err.message, 'error');
    }
  });
}

// Platzhalter- und Vorschau-Optionen ändern das Markup: Katalog neu zeichnen, außer die Einstellungsseite ist offen
// (sie aktualisiert ihre Vorschau selbst und darf dabei nicht verloren gehen).
function initCoverPrefs() {
  document.addEventListener('bib:cover-prefs', (e) => {
    if (!e.detail?.markupChanged) return;
    if (document.querySelector('[data-cover-settings]')) return;
    if (getBooksDisplayMode() === 'spines' && (!location.hash || location.hash === '#/')) {
      renderOverview();
      return;
    }
    route();
  });
}

function initBooksDisplay() {
  document.addEventListener('bib:books-display', () => {
    refreshSidebar();
    if (!location.hash || location.hash === '#/') {
      resetGridLimit();
      renderOverview();
    }
  });
}

function initImageFallback() {
  document.addEventListener('error', (e) => {
    const img = e.target;
    if (!(img instanceof HTMLImageElement)) return;
    if (img.classList.contains('book-cover-img')) {
      // Platzhalter gemäß Cover-Einstellungen (T71); das Typografie-Cover bleibt der Standard.
      const tpl = document.createElement('template');
      tpl.innerHTML = coverFallbackHtml({
        id: img.dataset.bookId || '',
        title: img.dataset.title || img.alt.replace(/^Cover von\s+/i, '') || 'Buch',
        author: img.dataset.author || 'Ohne Autor',
        accent: img.dataset.accent || 'ink',
      });
      img.replaceWith(tpl.content);
    } else if (img.closest('.cover-option')) {
      // Remove broken external cover preview options from the cover picker grid.
      img.closest('.cover-option').remove();
    } else if (img.classList.contains('result-thumb')) {
      const fb = document.createElement('div');
      fb.className = 'result-thumb';
      fb.style.display = 'flex';
      fb.style.alignItems = 'center';
      fb.style.justifyContent = 'center';
      fb.style.fontFamily = 'var(--font-serif)';
      fb.style.fontSize = '22px';
      fb.style.color = 'var(--muted)';
      fb.textContent = (img.alt || '?').trim().slice(0, 1).toUpperCase() || '?';
      img.replaceWith(fb);
    }
  }, true);
}

// Mobiles Menü der öffentlichen Seite (#mobile-menu). In der App übernimmt die Seitenleiste.
function wirePublicMenu() {
  // Ein einziger Schalter öffnet und schließt das Mobilmenü (T29). Die
  // Beschriftung folgt dem Zustand; Escape schließt und gibt den Fokus zurück.
  const menuBtn = $('#menu-btn');
  const syncMenuBtn = () => {
    const open = !$('#mobile-menu').hidden;
    menuBtn.setAttribute('aria-expanded', String(open));
    menuBtn.setAttribute('aria-label', open ? 'Menü schließen' : 'Menü öffnen');
    menuBtn.title = open ? 'Menü schließen' : 'Menü öffnen';
  };
  new MutationObserver(syncMenuBtn).observe($('#mobile-menu'), { attributes: true, attributeFilter: ['hidden'] });

  menuBtn.addEventListener('click', () => {
    const mm = $('#mobile-menu');
    mm.hidden = !mm.hidden;
    syncMenuBtn();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const mm = $('#mobile-menu');
    if (mm.hidden) return;
    mm.hidden = true;
    syncMenuBtn();
    menuBtn.focus();
  });

}

// Klicks auf „Einrichtung starten“ und „Funktionen kennenlernen“ (Seitenleiste, Einstellungen).
document.addEventListener('click', (e) => {
  const t = e.target instanceof Element ? e.target.closest('[data-onb-start],[data-tour-start]') : null;
  if (!t) return;
  e.preventDefault();
  if (t.hasAttribute('data-onb-start')) {
    import('./onboarding.js')
      .then((m) => m.openOnboarding({ state, deps: settingsDeps, manual: true, startTour: startTourFromApp }))
      .catch(() => toast('Die Einrichtung konnte nicht geladen werden.', 'error'));
  } else {
    startTourFromApp();
  }
});

// Startet die Funktions-Tour (dynamisch geladen). Ohne Bibliothek, nur für angemeldete Nutzer.
function startTourFromApp() {
  import('./tour.js')
    .then((m) => m.startTour({ state }))
    .catch(() => toast('Die Tour konnte nicht geladen werden.', 'error'));
}

async function boot() {
  applyBackgroundPrefs();
  applyPageWidthPrefs();
  initUserMenus({ onOpen: () => { location.hash = '#/settings/konto'; } });
  initTheme();
  initImageFallback();
  initCoverPrefs();
  initBooksDisplay();
  initOfflineSupport();

  // Unauthenticated public storefront on '/' and '/u/<username>';
  // authenticated library app runs under '/app' (behind Authelia ForwardAuth).
  if (!window.location.pathname.startsWith('/app')) {
    wirePublicMenu();
    await bootPublicView({ viewRoot, toast });
    return;
  }

  initSessionAuthHandler();
  initGlobalDrop();
  startProgressSync();
  initNavMemory({
    getExtra: () => ({
      filter: state.filter,
      gridLimit: state.gridLimit,
      discoverMood: state.discoverMood,
      stats: state.stats,
    }),
    applyExtra: (x) => {
      if (!x) return;
      if (x.filter) Object.assign(state.filter, x.filter);
      if ('gridLimit' in x) state.gridLimit = x.gridLimit;
      if (x.discoverMood) state.discoverMood = x.discoverMood;
      if (x.stats) Object.assign(state.stats, x.stats);
    },
  });
  initShortcuts({
    addBook: () => openAddModal('upload'),
    surprise: () => openSurpriseModal(),
    getView: () => state.filter.view,
    setView: (view) => {
      state.filter.view = view;
      resetGridLimit();
      if (!location.hash || location.hash === '#/') renderOverview();
      else location.hash = '#/';
    },
  });

  const bottomNav = $('#mobile-bottom-nav');
  if (bottomNav) {
    bottomNav.hidden = false;
    document.body.classList.add('has-bottom-nav');
    // Ein Tipp auf das schon aktive Ziel führt nach oben.
    bottomNav.addEventListener('click', (e) => {
      const a = e.target instanceof Element ? e.target.closest('a[data-tab]') : null;
      if (a && a.getAttribute('href') === (location.hash || '#/')) window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  }

  $('#btn-open-add').addEventListener('click', () => openAddModal('upload'));

  $('#modal-close').addEventListener('click', () => closeModal());
  modalBackdrop.addEventListener('click', (e) => { if (e.target === modalBackdrop) closeModal(); });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (!modalBackdrop.hidden) { closeModal(); return; }
      if (state.mobileFiltersOpen) { closeFilterSheet(); return; }
      if (state.bulkMode) { state.bulkMode = false; state.selectedIds.clear(); renderOverview(); return; }
    }
    if (e.target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
    if (!modalBackdrop.hidden) return;
    if (document.body.classList.contains('is-guided')) return;
    if (e.key === 'u' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      openAddModal('upload');
    }
  });
  window.addEventListener('hashchange', route);

  try {
    const [me] = await Promise.all([api.me(), refreshLibrary()]);
    state.me = me;
    applyServerUiPrefs(me.ui_prefs, {
      onTheme: (night) => applyTheme(night),
    });
    initReadingTimer();
    initSidebar({
      state,
      go: navigateTo,
      setView: (view) => {
        state.filter.view = view;
        resetGridLimit();
        if (!location.hash || location.hash === '#/') renderOverview();
        else location.hash = '#/';
      },
      toggleEditions: () => toggleEditionsAction(),
      setShelf: (shelfId) => {
        state.filter.shelf = shelfId === 'all' || state.shelves.some((s) => s.id === shelfId) ? shelfId : 'all';
        resetGridLimit();
        if (!location.hash || location.hash === '#/') {
          renderOverview();
          window.scrollTo({ top: 0 });
        } else location.hash = '#/';
        refreshSidebar();
      },
      actions: {
        surprise: () => openSurpriseModal(),
        suggestions: () => openSuggestionsModal(),
        shelves: () => openShelvesModal(),
        tags: () => openTagsModal({
          state,
          onFilter: (tagId) => {
            state.filter.tags = [tagId];
            resetGridLimit();
            if (!location.hash || location.hash === '#/') {
              renderOverview();
              window.scrollTo({ top: 0 });
            } else location.hash = '#/';
          },
          onChanged: async () => {
            await refreshLibrary();
            if (!location.hash || location.hash === '#/') renderOverview();
          },
        }),
        'public-requests': () => openPublicDropsModal(),
        add: () => openAddModal('upload'),
        scan: () => openAddModal('scan'),
      },
    });
    mountUserMenus(me);
    $('#footer-status').textContent = '';
    if (me.auth_mode !== 'none') {
      document.querySelectorAll('[data-circle-nav]').forEach((el) => { el.hidden = false; });
      updateCircleBadges(me.circle_unread || 0);
    }
    syncMehrBadge(state, state.circleUnread || 0);
    try {
      await route();
    } catch (err) {
      // route() hat den Grund schon auf der Seite gezeigt. Nur Serverfehler (z. B. 401) behandelt der Start selbst.
      if (err instanceof ApiError) throw err;
      console.error(err);
    }
    // Einrichtung (T87): nur wenn der Server sie als offen meldet, nie im Reader.
    if (me.onboarding_done === false && !location.hash.startsWith('#/read/')) {
      import('./onboarding.js')
        .then((m) => m.startOnboardingIfDue({ state, deps: settingsDeps, startTour: startTourFromApp }))
        .catch(() => {});
    }
  } catch (err) {
    const isUnauth = err instanceof ApiError && err.status === 401;
    viewRoot.innerHTML = `
      <div class="alert-box" role="alert">
        <strong>${isUnauth ? 'Sitzung abgelaufen' : 'Verbindung fehlgeschlagen'}</strong>
        <span>Ursache: ${esc(err?.message || 'Bibliothek konnte nicht geladen werden.')}</span>
        <button type="button" class="btn btn--outline btn--sm" id="${isUnauth ? 'boot-relogin' : 'boot-retry'}" style="align-self:flex-start;" title="${isUnauth ? 'Neu anmelden' : 'Verbindung erneut versuchen'}">${isUnauth ? 'Neu anmelden' : 'Erneut versuchen'}</button>
      </div>`;
    if (isUnauth) {
      $('#boot-relogin')?.addEventListener('click', () => window.location.assign('/app'));
    } else {
      $('#boot-retry')?.addEventListener('click', boot);
    }
  }
}

boot();
