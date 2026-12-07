import { api, ApiError } from './api.js';
import { renderDashboardView } from './dashboard.js';
import { renderDiscoverView } from './discover.js';
import { renderFeedsView } from './feeds.js';
import { bootPublicView } from './public.js';
import { renderQuotesView } from './quotes.js';
import { mountReader } from './reader.js';
import { createScanner } from './scanner.js';
import { renderStatsView } from './stats.js';

const state = {
  me: null,
  books: [],
  shelves: [],
  quotes: [],
  featuredQuoteIdx: 0,
  filter: { q: '', status: 'all', genre: 'all', shelf: 'all', files: 'all', sort: 'added_desc', view: 'shelves' },
  mobileFiltersOpen: false,
  stats: { year: String(new Date().getFullYear()), mode: 'finished', initialized: false },
  discoverMood: 'all',
  bulkMode: false,
  selectedIds: new Set(),
  activeScanner: null,
  cleanupView: null,
};

const $ = (sel, root = document) => root.querySelector(sel);
const viewRoot = $('#view-root');
const modalBackdrop = $('#modal-backdrop');
const modalTitle = $('#modal-title');
const modalBody = $('#modal-body');

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

function fmtStars(rating) {
  if (!rating) return '';
  return `${(rating / 2).toFixed(1).replace('.', ',')} ★`;
}

function fmtDateDe(ymd) {
  if (!ymd || ymd.length < 10) return '–';
  const [y, m, d] = ymd.slice(0, 10).split('-');
  return (y && m && d) ? `${d}.${m}.${y}` : ymd;
}

function fmtDateTimeDe(iso) {
  if (!iso) return '–';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return fmtDateDe(iso);
  return new Intl.DateTimeFormat('de-DE', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(dt);
}

function fmtSize(bytes) {
  if (!bytes) return '0 KB';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function statusLabel(s) {
  if (s === 'reading') return 'Wird gelesen';
  if (s === 'read') return 'Gelesen';
  if (s === 'abandoned') return 'Abgebrochen';
  return 'Ungelesen';
}

function accentFor(id) {
  const accents = ['red', 'blue', 'yellow', 'ink'];
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return accents[h % accents.length];
}

function toast(msg, kind = 'info') {
  const stack = $('#toast-stack');
  const el = document.createElement('div');
  el.className = `toast ${kind === 'error' ? 'toast--error' : kind === 'ok' ? 'toast--ok' : ''}`;
  el.textContent = msg;
  stack.appendChild(el);
  window.setTimeout(() => el.remove(), 4200);
}

// ─── THEME (SYNCED WITH MORITZHAMMER/INFO VIA localStorage.mh_theme) ───
function applyTheme(night) {
  document.body.classList.toggle('is-night', night);
  try { localStorage.setItem('mh_theme', night ? 'night' : 'day'); } catch {}
  for (const id of ['btn-day', 'btn-day-mob']) {
    const b = document.getElementById(id);
    if (b) b.setAttribute('aria-pressed', String(!night));
  }
  for (const id of ['btn-night', 'btn-night-mob']) {
    const b = document.getElementById(id);
    if (b) b.setAttribute('aria-pressed', String(night));
  }
}

function initTheme() {
  let saved = null;
  try { saved = localStorage.getItem('mh_theme'); } catch {}
  const night = saved ? saved === 'night' : window.matchMedia('(prefers-color-scheme: dark)').matches;
  applyTheme(night);
  for (const id of ['btn-day', 'btn-day-mob']) document.getElementById(id)?.addEventListener('click', () => applyTheme(false));
  for (const id of ['btn-night', 'btn-night-mob']) document.getElementById(id)?.addEventListener('click', () => applyTheme(true));
}

// ─── MODAL MANAGEMENT (WITH FOCUS TRAP & FOCUS RESTORE, R-32) ───
let lastFocusedEl = null;
const FOCUSABLE_SEL = 'a[href], button:not(:disabled), input:not(:disabled):not([hidden]), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

function handleModalTab(e) {
  if (e.key !== 'Tab' || modalBackdrop.hidden) return;
  const dialog = $('#modal-dialog');
  const items = [...dialog.querySelectorAll(FOCUSABLE_SEL)].filter((el) => el.offsetParent !== null);
  if (!items.length) return;
  const first = items[0];
  const last = items[items.length - 1];
  if (e.shiftKey && document.activeElement === first) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault();
    first.focus();
  }
}

function wireTablistKeys(container, selector, onSelect) {
  const tabs = [...container.querySelectorAll(selector)];
  tabs.forEach((tab, idx) => {
    tab.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      e.preventDefault();
      const next = tabs[(idx + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length];
      next.focus();
      onSelect(next);
    });
  });
}

function openModal(title, renderFn) {
  const prev = modalBackdrop.hidden ? document.activeElement : lastFocusedEl;
  closeModal(false);
  lastFocusedEl = prev instanceof HTMLElement ? prev : null;
  modalTitle.textContent = title;
  modalBody.innerHTML = '';
  renderFn(modalBody);
  modalBackdrop.hidden = false;
  document.body.style.overflow = 'hidden';
  document.addEventListener('keydown', handleModalTab);
  $('#modal-close').focus();
}

function closeModal(restoreFocus = true) {
  if (state.activeScanner) {
    state.activeScanner.stop();
    state.activeScanner = null;
  }
  document.removeEventListener('keydown', handleModalTab);
  modalBackdrop.hidden = true;
  modalBody.innerHTML = '';
  document.body.style.overflow = '';
  if (restoreFocus && lastFocusedEl && document.contains(lastFocusedEl)) {
    lastFocusedEl.focus();
    lastFocusedEl = null;
  }
}

// ─── BOOK CARD RENDERING ───
function renderCoverMarkup(book, thumb = true) {
  const author = (book.authors || [])[0] || '';
  if (book.has_cover) {
    return `<img class="book-cover-img" src="${api.coverUrl(book, thumb)}" alt="Cover von ${esc(book.title)}" data-title="${esc(book.title)}" data-author="${esc(author || 'Ohne Autor')}" data-accent="${accentFor(book.id)}" loading="lazy" width="360" height="540" />`;
  }
  return `
    <div class="cover-fallback" data-accent="${accentFor(book.id)}">
      <span class="cover-fallback-title">${esc(book.title)}</span>
      <span class="cover-fallback-author">${esc(author || 'Ohne Autor')}</span>
    </div>`;
}

function progressPercent(book) {
  if (book.status !== 'reading' || !book.current_page || !book.page_count || book.page_count <= 0) return null;
  return Math.min(100, Math.max(1, Math.round((book.current_page / book.page_count) * 100)));
}

function daysUntilDue(ymd) {
  if (!ymd || ymd.length < 10) return null;
  const [y, m, d] = ymd.slice(0, 10).split('-').map(Number);
  if (!y || !m || !d) return null;
  const now = new Date();
  const todayUtc = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const dueUtc = Date.UTC(y, m - 1, d);
  return Math.round((dueUtc - todayUtc) / 86400000);
}

function renderDueBadge(ymd) {
  const diff = daysUntilDue(ymd);
  if (diff === null) return '';
  if (diff < 0) return `<span class="badge badge--abandoned" title="Leihfrist abgelaufen am ${esc(fmtDateDe(ymd))}">Überfällig (${Math.abs(diff)} T.)</span>`;
  if (diff === 0) return `<span class="badge badge--abandoned" title="Heute fällig (${esc(fmtDateDe(ymd))})">Heute fällig</span>`;
  if (diff <= 3) return `<span class="badge badge--abandoned" title="Fällig am ${esc(fmtDateDe(ymd))}">Noch ${diff} T.</span>`;
  if (diff <= 14) return `<span class="badge badge--library" title="Fällig am ${esc(fmtDateDe(ymd))}">Noch ${diff} T.</span>`;
  return `<span class="badge badge--library" title="Fällig am ${esc(fmtDateDe(ymd))}">Bis ${esc(fmtDateDe(ymd).slice(0, 5))}</span>`;
}

function priorityConfig(status, ownership, onWishlist) {
  if (status === 'read') {
    return {
      mode: 'reread',
      label: 'Wann wieder lesen Priorität (1–10)',
      highHint: 'Bald wieder',
      lowHint: 'Irgendwann',
      showOnCover: false,
      badgePrefix: '',
      badgeTitlePrefix: 'Wann wieder lesen Priorität',
    };
  }
  if (ownership && ownership !== 'none') {
    return {
      mode: 'reading',
      label: 'Lesepriorität (1–10)',
      highHint: 'Als Nächstes',
      lowHint: 'Irgendwann',
      showOnCover: true,
      badgePrefix: 'Prio',
      badgeTitlePrefix: 'Lesepriorität',
    };
  }
  if (onWishlist) {
    return {
      mode: 'wishlist',
      label: 'Wunschlisten-Priorität (1–10)',
      highHint: 'Unbedingt',
      lowHint: 'Irgendwann',
      showOnCover: true,
      badgePrefix: 'Wunsch',
      badgeTitlePrefix: 'Wunsch-Priorität',
    };
  }
  return {
    mode: 'reading',
    label: 'Lesepriorität (1–10)',
    highHint: 'Als Nächstes',
    lowHint: 'Irgendwann',
    showOnCover: true,
    badgePrefix: 'Prio',
    badgeTitlePrefix: 'Lesepriorität',
  };
}

function renderPriorityOptions(selectedRank, cfg) {
  return `
    <option value="">Ohne Rang</option>
    ${Array.from({ length: 10 }, (_, idx) => 10 - idx).map((n) => {
      const hint = n === 10 ? ` (${cfg.highHint})` : n === 1 ? ` (${cfg.lowHint})` : '';
      return `<option value="${n}" ${selectedRank === n ? 'selected' : ''}>${n} / 10${hint}</option>`;
    }).join('')}
  `;
}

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
  const formatBadge = (book.formats && book.formats.length)
    ? `<span class="badge">${esc(book.ownership === 'both' ? 'Physisch + ' + book.formats.join('/') : book.formats.join(' / '))}</span>`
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
                  ? `<span class="badge badge--rank" title="${esc(prioCfg.badgeTitlePrefix)} ${book.wishlist_rank} von 10">Wunsch ${book.wishlist_rank}/10</span>`
                  : '<span class="badge badge--nofile">Wunsch</span>')
              : '<span class="badge badge--nofile">Ohne Datei</span>';
  const priorityBadge = (!isWishlistOnly && prioCfg.showOnCover && book.wishlist_rank)
    ? `<span class="badge badge--rank" title="${esc(prioCfg.badgeTitlePrefix)} ${book.wishlist_rank} von 10">${esc(prioCfg.badgePrefix)} ${book.wishlist_rank}/10</span>`
    : '';
  const privateBadge = book.is_private
    ? '<span class="badge badge--private" title="Privat (nicht öffentlich sichtbar)">Privat</span>'
    : '';
  const lentBadge = book.lent_to
    ? `<span class="badge badge--lent" title="Verliehen an ${esc(book.lent_to)}${book.lent_at ? ` seit ${fmtDateDe(book.lent_at)}` : ''}">Verliehen</span>`
    : '';
  const pct = progressPercent(book);
  const selected = state.bulkMode && state.selectedIds.has(book.id);
  const showAdded = state.filter.sort === 'added_desc' || state.filter.sort === 'added_asc';
  const footLeft = pct !== null
    ? `${pct}% · ${book.current_page}/${book.page_count} S.`
    : showAdded && book.added_at
      ? `${fmtDateDe(book.added_at)}${book.page_count ? ` · ${book.page_count} S.` : ''}`
      : (book.page_count ? `${book.page_count} S.` : '');

  return `
    <article class="book-card${selected ? ' is-selected' : ''}" data-card-id="${esc(book.id)}">
      <a class="book-card-link" href="#/book/${esc(book.id)}" data-card-link="${esc(book.id)}">
        <div class="book-cover-frame">
          ${renderCoverMarkup(book, true)}
          ${state.bulkMode ? `<span class="select-check" aria-hidden="true">${selected ? '✓' : ''}</span>` : ''}
          <div class="cover-badges">
            <span class="cover-badge-stack">${state.bulkMode ? '' : `${statusBadge}${priorityBadge}${privateBadge}${lentBadge}`}</span>
            <span>${formatBadge}</span>
          </div>
          ${!state.bulkMode ? `<button type="button" class="card-quick-btn" data-quick-rate="${esc(book.id)}" aria-label="Schnell bewerten oder Status ändern für ${esc(book.title)}" title="Schnell bewerten &amp; Status">${book.rating ? (book.rating / 2).toFixed(1).replace('.', ',') + '★' : '★'}</button>` : ''}
          ${pct !== null ? `<div class="cover-progress" title="${pct}% gelesen"><div class="cover-progress-fill" style="width:${pct}%"></div></div>` : ''}
        </div>
        <div class="book-title">${esc(book.title)}</div>
        <div class="book-author">${esc((book.authors || []).join(', ') || 'Unbekannter Autor')}</div>
        <div class="book-foot">
          <span>${esc(footLeft)}</span>
          <span class="star-inline">${fmtStars(book.rating)}</span>
        </div>
      </a>
    </article>`;
}

// ─── OVERVIEW TAB (NETFLIX SHELVES + PINNED SHELVES + FILTERABLE GRID + SERIES) ───
function allGenres() {
  const set = new Set();
  for (const b of state.books) for (const g of b.genres || []) set.add(g);
  return [...set].sort((a, b) => a.localeCompare(b, 'de'));
}

function todayIso() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function daysSince(iso) {
  if (!iso || typeof iso !== 'string') return null;
  const d = new Date(iso.slice(0, 10) + 'T12:00:00');
  if (Number.isNaN(d.getTime())) return null;
  return Math.max(0, Math.floor((Date.now() - d.getTime()) / 86400000));
}

function bookAgeLabel(book) {
  const wlId = state.me?.wishlist_shelf_id;
  const onWl = Boolean(wlId && (book.shelf_ids || []).includes(wlId));
  if (book.status === 'unread') {
    const days = daysSince(book.added_at || book.created_at);
    if (days == null || days < 7) return '';
    const dur = days >= 730
      ? `${Math.floor(days / 365)} Jahren`
      : days >= 365
        ? '1 Jahr'
        : `${days} Tagen`;
    return onWl && book.ownership === 'none'
      ? `Seit ${dur} auf Wunschliste`
      : `Seit ${dur} ungelesen`;
  }
  if (book.status === 'reading') {
    const days = daysSince(book.started_at || book.added_at || book.created_at);
    if (days == null || days < 14) return '';
    return `Seit ${days} Tagen am Lesen`;
  }
  return '';
}

function fmtRelativeAgo(epochSec) {
  if (!epochSec) return '';
  const diffSec = Math.max(0, Math.floor(Date.now() / 1000) - epochSec);
  if (diffSec < 60) return 'gerade eben';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `vor ${mins} Min.`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 48) return `vor ${hrs} Std.`;
  const days = Math.floor(hrs / 24);
  return `vor ${days} Tagen`;
}

function filteredBooks() {
  const f = state.filter;
  const q = f.q.trim().toLowerCase();
  const wlId = state.me?.wishlist_shelf_id;
  let list = state.books.filter((b) => {
    if (f.status !== 'all' && b.status !== f.status) return false;
    if (f.genre !== 'all' && !(b.genres || []).includes(f.genre)) return false;
    if (f.shelf !== 'all' && !(b.shelf_ids || []).includes(f.shelf)) return false;
    if (f.files === 'with' && !(b.formats && b.formats.length)) return false;
    if (f.files === 'without' && b.formats && b.formats.length) return false;
    if (f.files === 'physical' && b.ownership !== 'physical' && b.ownership !== 'both') return false;
    if (f.files === 'digital' && b.ownership !== 'digital' && b.ownership !== 'both') return false;
    if (f.files === 'library' && b.ownership !== 'library') return false;
    if (f.files === 'due' && !(b.ownership === 'library' && b.library_due_at)) return false;
    if (f.files === 'lent' && !b.lent_to) return false;
    if (f.files === 'private' && !b.is_private) return false;
    if (f.files === 'wishlist' && !(wlId && (b.shelf_ids || []).includes(wlId))) return false;
    if (f.files === 'next' && !(b.status !== 'read' && b.ownership !== 'none' && b.wishlist_rank != null)) return false;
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
      const hay = [b.title, b.subtitle, ...(b.authors || []), ...(b.genres || []), b.series, b.lent_to]
        .filter(Boolean).join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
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
    wishlist_rank: (a, b) => (b.wishlist_rank || 0) - (a.wishlist_rank || 0) || (b.added_at || '').localeCompare(a.added_at || '') || b.created_at.localeCompare(a.created_at),
  }[effectiveSort] || ((a, b) => 0);

  return [...list].sort(cmp);
}

function activeFilterCount() {
  const f = state.filter;
  let n = 0;
  if (f.status !== 'all') n += 1;
  if (f.genre !== 'all') n += 1;
  if (f.shelf !== 'all') n += 1;
  if (f.files !== 'all') n += 1;
  return n;
}

function hasActiveFilter() {
  const f = state.filter;
  return Boolean(f.q.trim() || f.status !== 'all' || f.genre !== 'all' || f.shelf !== 'all' || f.files !== 'all');
}

function renderShelf(title, subtitle, books, opts = {}) {
  if (!books.length) return '';
  const pinBtn = opts.shelfId
    ? `<button type="button" class="btn btn--outline btn--sm shelf-pin-btn" data-toggle-pin="${esc(opts.shelfId)}" data-pinned="${opts.isPinned ? '1' : '0'}" aria-pressed="${opts.isPinned ? 'true' : 'false'}" title="${opts.isPinned ? 'Regal lösen' : 'Regal anpinnen'}">${opts.isPinned ? 'Angepinnt' : 'Anpinnen'}</button>`
    : '';
  return `
    <section class="shelf-section">
      <div class="shelf-header">
        <div class="shelf-header-left">
          <h2 class="shelf-title">${esc(title)}</h2>
          <span class="meta-label">${esc(subtitle)}</span>
        </div>
        <div class="shelf-nav">
          ${pinBtn}
          <button type="button" class="icon-btn" data-scroll="-1" aria-label="Nach links scrollen"><span aria-hidden="true">←</span></button>
          <button type="button" class="icon-btn" data-scroll="1" aria-label="Nach rechts scrollen"><span aria-hidden="true">→</span></button>
        </div>
      </div>
      <div class="shelf-row">
        ${books.map(renderBookCard).join('')}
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
        <span class="meta-label">${seriesList.length} ${seriesList.length === 1 ? 'Serie' : 'Serien'} · fehlende Bände per API prüfen oder Bücher manuell zuordnen</span>
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:8px;">
        <button type="button" class="btn btn--primary btn--sm" id="btn-new-series-manual">+ Bücher zu Serie zuordnen</button>
      </div>
    </div>`;

  if (!seriesList.length) {
    return `
      ${headerBar}
      <div class="state-box">
        <h2 class="serif-heading">Noch keine Buchserien gepflegt.</h2>
        <p class="body-copy">Klicke oben auf <strong>+ Bücher zu Serie zuordnen</strong>, um Bücher aus deiner Bibliothek manuell zu einer Reihe zusammenzufassen, oder prüfe bei einem einzelnen Buch im Detail per API, zu welcher Serie es gehört.</p>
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

        return `
          <section class="panel series-card" aria-label="Buchserie ${esc(grp.name)}">
            <div class="series-card-head">
              <div>
                <h2 class="shelf-title">${esc(grp.name)}</h2>
                <span class="meta-label">
                  ${readCnt} von ${sorted.length} gelesen (${pct}%)${avg ? ` · Ø ${avg} ★` : ''}${primaryAuthor ? ` · ${esc(primaryAuthor)}` : ''}
                </span>
              </div>
              <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
                ${missing.length ? `<span class="badge badge--abandoned">Fehlt: Band ${missing.join(', ')}</span>` : ''}
                <button type="button" class="btn btn--outline btn--sm" data-discover-series="${esc(grp.name)}" data-discover-book="${esc(seedBookId)}" data-discover-author="${esc(primaryAuthor)}" data-discover-idx="${idx}">
                  Weitere Bände (API)
                </button>
                <button type="button" class="btn btn--outline btn--sm" data-edit-series="${esc(grp.name)}">
                  Bücher auswählen
                </button>
                <button type="button" class="btn btn--outline btn--sm" data-search-series="${esc(`${grp.name} ${missing.length ? missing[0] : nextVol}`)}">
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

function renderOverview() {
  const f = state.filter;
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

  const favQuotes = (state.quotes || []).filter((q) => q.is_favorite);
  const quotePool = favQuotes.length ? favQuotes : (state.quotes || []);
  const featuredQuote = quotePool.length
    ? quotePool[state.featuredQuoteIdx % quotePool.length]
    : null;

  let contentHtml = '';
  if (total === 0) {
    contentHtml = `
      <div class="state-box">
        <h2 class="serif-heading">Deine Bibliothek ist noch leer.</h2>
        <p class="body-copy">Lade eine oder mehrere .epub- oder .mobi-Dateien per Drag &amp; Drop hoch, scanne mobil einen ISBN-Barcode, suche bei Google/DNB/Anna's Archive oder importiere deinen BookBuddy+- oder Goodreads-CSV-Export.</p>
        <div class="form-actions">
          <button type="button" class="btn btn--primary" id="empty-upload">Dateien hochladen</button>
          <button type="button" class="btn btn--outline" id="empty-search">Buch suchen / ISBN scannen</button>
          <button type="button" class="btn btn--outline" id="empty-tools">BookBuddy+ / CSV-Import</button>
        </div>
      </div>`;
  } else if (list.length === 0) {
    contentHtml = `
      <div class="state-box">
        <p class="serif-heading">Keine Treffer für diesen Filter.</p>
        <button type="button" class="btn btn--outline" id="reset-filters">Filter zurücksetzen</button>
      </div>`;
  } else if (f.view === 'series') {
    contentHtml = renderSeriesTrackerHtml(list);
  } else if (f.view === 'shelves' && !hasActiveFilter()) {
    const reading = state.books.filter((b) => b.status === 'reading');
    const upNext = state.books
      .filter((b) => b.status !== 'read' && b.ownership !== 'none' && b.wishlist_rank != null)
      .sort((a, b) => (b.wishlist_rank || 0) - (a.wishlist_rank || 0) || (b.added_at || '').localeCompare(a.added_at || '') || b.created_at.localeCompare(a.created_at))
      .slice(0, 24);
    const recent = [...state.books]
      .sort((a, b) => (b.added_at || '').localeCompare(a.added_at || '') || b.created_at.localeCompare(a.created_at))
      .slice(0, 18);
    const topRated = state.books
      .filter((b) => (b.rating || 0) >= 8)
      .sort((a, b) => (b.rating || 0) - (a.rating || 0))
      .slice(0, 18);
    const unread = state.books
      .filter((b) => b.status === 'unread')
      .sort((a, b) => (b.wishlist_rank || 0) - (a.wishlist_rank || 0) || (b.added_at || '').localeCompare(a.added_at || '') || b.created_at.localeCompare(a.created_at))
      .slice(0, 18);

    // Pinned shelves (e.g. Favoriten, Kindle, plus any user-pinned shelf) appear prominently at the top.
    const pinnedShelves = state.shelves.filter((sh) => sh.is_pinned);
    const unpinnedShelves = state.shelves.filter((sh) => !sh.is_pinned && sh.book_count > 0);
    const pinnedRows = pinnedShelves.map((sh) => {
      let items = state.books.filter((b) => (b.shelf_ids || []).includes(sh.id));
      if (sh.is_default) {
        items = [...items].sort((a, b) => (b.wishlist_rank || 0) - (a.wishlist_rank || 0) || (b.added_at || '').localeCompare(a.added_at || ''));
      }
      return renderShelf(sh.name, `Angepinntes Regal · ${items.length}`, items, { shelfId: sh.id, isPinned: true });
    });

    const otherShelvesStrip = unpinnedShelves.length ? `
      <section class="shelf-section shelf-strip-section" aria-label="Weitere Regale">
        <div class="shelf-header">
          <div class="shelf-header-left">
            <h2 class="shelf-title">Weitere Regale</h2>
            <span class="meta-label">Anpinnen unter „Regale“</span>
          </div>
          <button type="button" class="btn btn--outline btn--sm" id="btn-strip-manage-shelves">Verwalten</button>
        </div>
        <div class="shelf-chip-group">
          ${unpinnedShelves.map((sh) => `
            <button type="button" class="shelf-toggle" data-quick-shelf="${esc(sh.id)}">${esc(sh.name)} (${sh.book_count})</button>
          `).join('')}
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

    contentHtml = [
      renderShelf('Wird gelesen', `${reading.length} aktiv`, reading),
      renderShelf('Als Nächstes', `Automatisch nach Lesepriorität · ${upNext.length}`, upNext),
      ...pinnedRows,
      otherShelvesStrip,
      renderShelf('Zuletzt hinzugefügt', `${recent.length} Bücher`, recent),
      renderShelf('Bestbewertet', '4,0 ★ und höher', topRated),
      renderShelf('Ungelesen', `Nach Lesepriorität · ${unread.length} auf dem Stapel`, unread),
      ...topGenres.map(([g, cnt]) => renderShelf(g, `${cnt} Bücher`, state.books.filter((b) => (b.genres || []).includes(g)))),
      `
      <section class="shelf-section">
        <div class="shelf-header">
          <div class="shelf-header-left">
            <h2 class="shelf-title">Alle Bücher</h2>
            <span class="meta-label">${list.length} Einträge</span>
          </div>
        </div>
        <div class="book-grid">${list.map(renderBookCard).join('')}</div>
      </section>`,
    ].join('');
  } else {
    const activeShelf = f.shelf !== 'all' ? state.shelves.find((s) => s.id === f.shelf) : null;
    contentHtml = `
      <div class="shelf-header">
        <div class="shelf-header-left">
          <h2 class="shelf-title">${activeShelf ? esc(activeShelf.name) : (hasActiveFilter() ? 'Suchergebnis' : 'Alle Bücher')}</h2>
          <span class="meta-label">${list.length} von ${total}</span>
        </div>
        ${activeShelf ? `
          <button type="button" class="btn btn--outline btn--sm" data-toggle-pin="${esc(activeShelf.id)}" data-pinned="${activeShelf.is_pinned ? '1' : '0'}" aria-pressed="${activeShelf.is_pinned ? 'true' : 'false'}">
            ${activeShelf.is_pinned ? 'Angepinnt' : 'Anpinnen'}
          </button>
        ` : ''}
      </div>
      <div class="book-grid">${list.map(renderBookCard).join('')}</div>`;
  }

  const selCount = state.selectedIds.size;

  const meName = state.me?.display_name || state.me?.username || '';
  viewRoot.innerHTML = `
    <div class="page-head">
      <div>
        <p class="meta-label">${meName ? `Angemeldet als ${esc(meName)} · ` : ''}${total} Bücher · ${readingCount} aktiv · ${readCount} gelesen</p>
        <h1 class="section-title">ÜBERSICHT</h1>
      </div>
      <div class="page-head-meta">
        <button type="button" class="btn btn--outline btn--sm" id="btn-surprise" title="Zufallsauswahl: Was lese ich als Nächstes?">🎲 Überrasch mich</button>
        <button type="button" class="btn ${(state.me?.pending_suggestions || 0) > 0 ? 'btn--primary' : 'btn--outline'} btn--sm" id="btn-open-suggestions">
          Vorschläge${(state.me?.pending_suggestions || 0) > 0 ? ` (${state.me.pending_suggestions})` : ''}
        </button>
        <button type="button" class="btn btn--outline btn--sm" id="btn-toggle-bulk" aria-pressed="${state.bulkMode}">${state.bulkMode ? 'Fertig' : 'Auswählen'}</button>
        <button type="button" class="btn btn--outline btn--sm" id="btn-manage-shelves">Regale (${state.shelves.length})</button>
        <button type="button" class="btn ${(state.me?.open_device_requests || 0) > 0 ? 'btn--primary' : 'btn--outline'} btn--sm" id="btn-open-devices">
          E-Reader${(state.me?.open_device_requests || 0) > 0 ? ` (${state.me.open_device_requests})` : ''}
        </button>
        <button type="button" class="btn btn--outline btn--sm" id="btn-open-tools">Tools / OPDS</button>
        <a href="/u/${encodeURIComponent(state.me?.username || '')}" class="btn btn--outline btn--sm" title="Eigene öffentliche Ansicht">Öffentlich <span aria-hidden="true">↗</span></a>
      </div>
    </div>

    ${(state.me?.pending_suggestions || 0) > 0 ? `
      <div class="panel" style="margin-bottom:20px;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;border-left:4px solid var(--red);padding:14px 18px;">
        <div>
          <strong style="font-size:15px;">${state.me.pending_suggestions} ${state.me.pending_suggestions === 1 ? 'neuer Buchvorschlag' : 'neue Buchvorschläge'}</strong>
          <p class="body-copy" style="margin-top:2px;">Besucher haben dir Bücher empfohlen. Du kannst sie mit einem Klick auf deine Wunschliste oder in die Bibliothek übernehmen.</p>
        </div>
        <button type="button" class="btn btn--primary btn--sm" id="btn-banner-suggestions">Vorschläge ansehen</button>
      </div>
    ` : ''}

    ${dueSoonBooks.length ? `
      <div class="panel due-alert-strip" role="region" aria-label="Bücherei-Leihfristen">
        <div class="due-alert-left">
          <span class="badge badge--abandoned">Bücherei-Leihfrist</span>
          <div class="due-alert-items">
            ${dueSoonBooks.map(({ book, diff }) => `
              <a href="#/book/${esc(book.id)}" class="due-alert-link">
                <strong>${esc(book.title)}</strong>
                <span class="meta-label">
                  ${diff < 0 ? `überfällig (${Math.abs(diff)} T.)` : diff === 0 ? 'heute fällig' : `noch ${diff} ${diff === 1 ? 'Tag' : 'Tage'}`} (${fmtDateDe(book.library_due_at)})
                </span>
              </a>
            `).join('')}
          </div>
        </div>
      </div>
    ` : ''}

    ${featuredQuote ? `
      <aside class="quote-spotlight" aria-label="Lieblingszitat">
        <div class="quote-spotlight-head">
          <span class="meta-label">${featuredQuote.is_favorite ? '★ Lieblingszitat' : 'Gespeichertes Zitat'}</span>
          <div style="display:flex;gap:8px;align-items:center;">
            ${quotePool.length > 1 ? '<button type="button" class="btn btn--outline btn--sm" id="btn-next-quote">Nächstes Zitat</button>' : ''}
            <a href="#/quotes" class="btn btn--outline btn--sm">Alle Zitate</a>
          </div>
        </div>
        <blockquote class="quote-spotlight-text">„${esc(featuredQuote.quote_text)}“</blockquote>
        <div class="quote-spotlight-meta">
          <a href="#/book/${esc(featuredQuote.book_id)}" style="font-weight:700;text-decoration:underline;text-underline-offset:0.2em;">${esc(featuredQuote.book_title)}</a>
          ${featuredQuote.book_authors?.length ? `<span class="meta-label">${esc(featuredQuote.book_authors.join(', '))}</span>` : ''}
          ${featuredQuote.page_ref ? `<span class="meta-label">${esc(featuredQuote.page_ref)}</span>` : ''}
        </div>
      </aside>
    ` : ''}

    <div class="quick-add-bar" aria-label="Schnell hinzufügen">
      <form class="quick-add-form" id="quick-add-form">
        <input type="search" id="quick-add-input" class="input" placeholder="Buch schnell hinzufügen: Titel, Autor oder ISBN …" aria-label="Buch oder ISBN suchen zum Hinzufügen" />
        <button type="submit" class="btn btn--primary btn--sm">Suchen</button>
      </form>
      <div class="quick-add-btns">
        <label class="btn btn--outline btn--sm" for="direct-upload-input">+ Datei / ZIP</label>
        <input type="file" id="direct-upload-input" accept=".epub,.mobi,.azw3,.azw,.prc,.zip" multiple hidden />
        <button type="button" class="btn btn--outline btn--sm" id="btn-quick-scan">ISBN-Kamera</button>
        <button type="button" class="btn btn--outline btn--sm" id="btn-quick-more">Mehr …</button>
      </div>
    </div>

    <div class="toolbar${state.mobileFiltersOpen ? ' is-filters-open' : ''}">
      <div class="toolbar-primary">
        <div class="search-field">
          <input type="search" id="filter-q" class="input" placeholder="Bibliothek filtern (/) …" value="${esc(f.q)}" aria-label="Bibliothek durchsuchen" />
        </div>
        <button type="button" class="btn btn--outline btn--sm mobile-filter-toggle" id="btn-mobile-filters" aria-expanded="${state.mobileFiltersOpen}">
          Filter${filterCnt ? ` (${filterCnt})` : ''}
        </button>
      </div>
      <div class="toolbar-filters">
        <div class="seg-group" role="group" aria-label="Statusfilter">
          ${[
            ['all', 'Alle'],
            ['reading', 'Liest'],
            ['unread', 'Ungelesen'],
            ['read', 'Gelesen'],
            ['abandoned', 'Abgebrochen'],
          ].map(([val, lbl]) => `<button type="button" data-status="${val}" aria-pressed="${f.status === val}">${lbl}</button>`).join('')}
        </div>
        ${state.shelves.length ? `
          <select id="filter-shelf" class="select" aria-label="Regal filtern">
            <option value="all">Alle Regale</option>
            ${state.shelves.map((s) => `<option value="${esc(s.id)}" ${f.shelf === s.id ? 'selected' : ''}>${s.is_pinned ? '★ ' : ''}${esc(s.name)} (${s.book_count})</option>`).join('')}
          </select>
        ` : ''}
        <select id="filter-genre" class="select" aria-label="Genre filtern">
          <option value="all">Alle Genres</option>
          ${genres.map((g) => `<option value="${esc(g)}" ${f.genre === g ? 'selected' : ''}>${esc(g)}</option>`).join('')}
        </select>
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
          <option value="wishlist_rank" ${f.sort === 'wishlist_rank' ? 'selected' : ''}>Priorität (10 → 1)</option>
        </select>
        <div class="seg-group view-toggle" role="group" aria-label="Ansicht">
          <button type="button" data-view="shelves" aria-pressed="${f.view === 'shelves'}">Regale</button>
          <button type="button" data-view="grid" aria-pressed="${f.view === 'grid'}">Raster</button>
          <button type="button" data-view="series" aria-pressed="${f.view === 'series'}">Serien</button>
        </div>
      </div>
    </div>

    <div id="overview-content">${contentHtml}</div>

    ${state.bulkMode ? `
      <div class="bulk-bar" role="region" aria-label="Mehrfachbearbeitung">
        <div class="bulk-bar-group">
          <strong>${selCount} ausgewählt</strong>
          <button type="button" class="btn btn--outline btn--sm" id="bulk-select-all">Alle sichtbaren (${list.length})</button>
          ${selCount ? '<button type="button" class="btn btn--outline btn--sm" id="bulk-clear">Leeren</button>' : ''}
        </div>
        <div class="bulk-bar-group">
          <button type="button" class="btn btn--outline btn--sm" data-bulk-status="read" ${selCount ? '' : 'disabled'}>Gelesen</button>
          <button type="button" class="btn btn--outline btn--sm" data-bulk-status="reading" ${selCount ? '' : 'disabled'}>Liest</button>
          <button type="button" class="btn btn--outline btn--sm" data-bulk-status="unread" ${selCount ? '' : 'disabled'}>Ungelesen</button>
          <button type="button" class="btn btn--outline btn--sm" data-bulk-status="abandoned" ${selCount ? '' : 'disabled'}>Abgebrochen</button>
          <button type="button" class="btn btn--outline btn--sm" data-bulk-own="physical" ${selCount ? '' : 'disabled'}>Physisch</button>
          <button type="button" class="btn btn--outline btn--sm" data-bulk-own="digital" ${selCount ? '' : 'disabled'}>Digital</button>
          <button type="button" class="btn btn--outline btn--sm" data-bulk-own="library" ${selCount ? '' : 'disabled'}>Bücherei</button>
          <button type="button" class="btn btn--outline btn--sm" data-bulk-private="1" ${selCount ? '' : 'disabled'}>Privat</button>
          <button type="button" class="btn btn--outline btn--sm" data-bulk-private="0" ${selCount ? '' : 'disabled'}>Öffentlich</button>
          ${state.shelves.length ? `
            <select id="bulk-shelf-sel" class="select" aria-label="Zu Regal hinzufügen" ${selCount ? '' : 'disabled'}>
              <option value="">In Regal …</option>
              ${state.shelves.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('')}
            </select>
          ` : ''}
          <button type="button" class="btn btn--danger btn--sm" id="bulk-delete" ${selCount ? '' : 'disabled'}>Löschen</button>
        </div>
      </div>
    ` : ''}
  `;

  $('#btn-next-quote')?.addEventListener('click', () => {
    state.featuredQuoteIdx = (state.featuredQuoteIdx + 1) % Math.max(1, quotePool.length);
    renderOverview();
  });

  viewRoot.querySelectorAll('[data-search-series]').forEach((btn) => {
    btn.addEventListener('click', () => {
      openAddModal('search', { initialSearch: btn.dataset.searchSeries });
    });
  });

  $('#btn-new-series-manual')?.addEventListener('click', () => {
    openSeriesAssignModal('');
  });
  viewRoot.querySelectorAll('[data-edit-series]').forEach((btn) => {
    btn.addEventListener('click', () => {
      openSeriesAssignModal(btn.dataset.editSeries || '');
    });
  });
  viewRoot.querySelectorAll('[data-discover-series]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const idx = btn.dataset.discoverIdx;
      const box = $(`#series-discover-${idx}`, viewRoot);
      if (!box) return;
      box.hidden = false;
      box.innerHTML = '<p class="meta-label">Suche weitere Bände dieser Serie über Wikidata &amp; OpenLibrary …</p>';
      btn.disabled = true;
      try {
        const res = await api.discoverSeries({
          series: btn.dataset.discoverSeries || undefined,
          book_id: btn.dataset.discoverBook || undefined,
          author: btn.dataset.discoverAuthor || undefined,
        });
        renderSeriesDiscoverContent(box, res, btn.dataset.discoverSeries || res.series_name, async () => {
          await refreshLibrary();
          renderOverview();
        });
      } catch (err) {
        box.innerHTML = `<div class="alert-box">${esc(err.message)}</div>`;
      } finally {
        btn.disabled = false;
      }
    });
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

  // 1-Click Direct Multi-File Upload without opening modal first
  $('#direct-upload-input')?.addEventListener('change', async (e) => {
    const files = [...(e.target.files || [])];
    if (!files.length) return;
    toast(`Lade ${files.length} E-Book(s) hoch …`);
    try {
      const res = await api.uploadBooks(files);
      const ok = res.filter((r) => r.ok).length;
      const fail = res.filter((r) => !r.ok);
      if (ok) toast(`${ok} Buch/Bücher hinzugefügt.`, 'ok');
      if (fail.length) toast(fail.map((x) => `${x.filename}: ${x.error}`).join(' | '), 'error');
      await refreshLibrary();
      renderOverview();
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  $('#btn-mobile-filters')?.addEventListener('click', () => {
    state.mobileFiltersOpen = !state.mobileFiltersOpen;
    renderOverview();
  });

  $('#btn-quick-scan')?.addEventListener('click', () => openAddModal('scan'));
  $('#btn-quick-more')?.addEventListener('click', () => openAddModal('upload'));
  $('#btn-surprise')?.addEventListener('click', () => openSurpriseModal());
  $('#btn-open-suggestions')?.addEventListener('click', () => openSuggestionsModal());
  $('#btn-banner-suggestions')?.addEventListener('click', () => openSuggestionsModal());
  $('#btn-open-devices')?.addEventListener('click', () => openDevicesModal());
  $('#btn-open-tools')?.addEventListener('click', () => openToolsModal());
  $('#btn-manage-shelves')?.addEventListener('click', () => openShelvesModal());
  $('#btn-strip-manage-shelves')?.addEventListener('click', () => openShelvesModal());
  $('#btn-toggle-bulk')?.addEventListener('click', () => {
    state.bulkMode = !state.bulkMode;
    if (!state.bulkMode) state.selectedIds.clear();
    renderOverview();
  });
  $('#empty-upload')?.addEventListener('click', () => openAddModal('upload'));
  $('#empty-search')?.addEventListener('click', () => openAddModal('search'));
  $('#empty-tools')?.addEventListener('click', () => openToolsModal());
  $('#reset-filters')?.addEventListener('click', () => {
    state.filter = { ...state.filter, q: '', status: 'all', genre: 'all', shelf: 'all', files: 'all' };
    renderOverview();
  });

  viewRoot.querySelectorAll('[data-quick-shelf]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.filter.shelf = btn.dataset.quickShelf;
      renderOverview();
    });
  });

  viewRoot.querySelectorAll('[data-toggle-pin]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const sid = btn.dataset.togglePin;
      const nextPin = btn.dataset.pinned !== '1';
      try {
        await api.pinShelf(sid, nextPin);
        await refreshLibrary();
        toast(nextPin ? 'Regal oben angepinnt.' : 'Regal von der Startseite gelöst.', 'ok');
        renderOverview();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  });

  // Card 1-Click Quick-Rate & Status buttons
  viewRoot.querySelectorAll('[data-quick-rate]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const b = state.books.find((x) => x.id === btn.dataset.quickRate);
      if (b) openQuickRateModal(b);
    });
  });

  // Bulk Multi-Select Card Toggles
  if (state.bulkMode) {
    viewRoot.querySelectorAll('[data-card-link]').forEach((link) => {
      link.addEventListener('click', (e) => {
        e.preventDefault();
        const id = link.dataset.cardLink;
        if (state.selectedIds.has(id)) state.selectedIds.delete(id);
        else state.selectedIds.add(id);
        renderOverview();
      });
    });

    $('#bulk-select-all')?.addEventListener('click', () => {
      for (const b of list) state.selectedIds.add(b.id);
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
          toast(`${res.affected} Bücher auf „${statusLabel(btn.dataset.bulkStatus)}“ gesetzt.`, 'ok');
          state.selectedIds.clear();
          state.bulkMode = false;
          await refreshLibrary();
          renderOverview();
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
          toast(`${res.affected} Bücher aktualisiert.`, 'ok');
          state.selectedIds.clear();
          state.bulkMode = false;
          await refreshLibrary();
          renderOverview();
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
          toast(`${res.affected} Bücher als ${priv ? 'privat' : 'öffentlich'} markiert.`, 'ok');
          state.selectedIds.clear();
          state.bulkMode = false;
          await refreshLibrary();
          renderOverview();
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
        toast(`${res.affected} Bücher zum Regal hinzugefügt.`, 'ok');
        state.selectedIds.clear();
        state.bulkMode = false;
        await refreshLibrary();
        renderOverview();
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
        toast(`${res.affected} Bücher gelöscht.`, 'ok');
        state.selectedIds.clear();
        state.bulkMode = false;
        await refreshLibrary();
        renderOverview();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  }

  const qInput = $('#filter-q');
  qInput.addEventListener('input', (e) => {
    state.filter.q = e.target.value;
    const pos = e.target.selectionStart;
    renderOverview();
    const again = $('#filter-q');
    if (again) { again.focus(); again.setSelectionRange(pos, pos); }
  });
  viewRoot.querySelectorAll('[data-status]').forEach((btn) => {
    btn.addEventListener('click', () => { state.filter.status = btn.dataset.status; renderOverview(); });
  });
  $('#filter-shelf')?.addEventListener('change', (e) => { state.filter.shelf = e.target.value; renderOverview(); });
  $('#filter-genre').addEventListener('change', (e) => { state.filter.genre = e.target.value; renderOverview(); });
  $('#filter-files').addEventListener('change', (e) => { state.filter.files = e.target.value; renderOverview(); });
  $('#filter-sort').addEventListener('change', (e) => { state.filter.sort = e.target.value; renderOverview(); });
  viewRoot.querySelectorAll('[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => { state.filter.view = btn.dataset.view; renderOverview(); });
  });

  viewRoot.querySelectorAll('.shelf-section').forEach((sec) => {
    const row = sec.querySelector('.shelf-row');
    sec.querySelectorAll('[data-scroll]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!row) return;
        const dir = Number(btn.dataset.scroll);
        row.scrollBy({ left: dir * Math.max(360, row.clientWidth * 0.75), behavior: 'smooth' });
      });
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
        <strong style="font-size:15px;">${seriesName ? `Serie: ${esc(seriesName)}` : 'Serien-Ergebnis'}</strong>
        <span class="meta-label" style="margin-left:8px;">Quelle: ${esc(res.source || 'API')} · ${vols.length} ${vols.length === 1 ? 'Band' : 'Bände'} gefunden</span>
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:8px;">
        ${unlinkedMatched.length ? `<button type="button" class="btn btn--primary btn--sm" data-link-all-vols>Alle ${unlinkedMatched.length} gefundenen Bibliotheksbücher zuordnen</button>` : ''}
        <button type="button" class="btn btn--outline btn--sm" data-open-manual-picker>Manuell aus Bibliothek wählen</button>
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
            actionHtml = `<a href="#/book/${esc(v.owned_book_id)}" class="btn btn--outline btn--sm">Öffnen</a>`;
          } else if (v.owned_book_id) {
            statusHtml = '<span class="badge badge--reading">In deiner Bibliothek</span>';
            actionHtml = `<button type="button" class="btn btn--primary btn--sm" data-link-vol="${idx}">+ Zuordnen</button>`;
          } else {
            statusHtml = '<span class="badge badge--abandoned">Fehlt</span>';
            const searchQ = [v.title, (v.authors || [])[0] || ''].filter(Boolean).join(' ');
            actionHtml = `<button type="button" class="btn btn--outline btn--sm" data-search-missing="${esc(searchQ)}">Suchen / Wunschliste</button>`;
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
              <button type="button" class="btn btn--outline btn--sm" data-link-suggested="${esc(sb.id)}">+ Zur Serie</button>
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
        await api.assignSeries({
          series_name: targetName.trim(),
          items: [{ book_id: v.owned_book_id, series_index: v.volume ?? null }],
          remove_book_ids: [],
        });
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
        await api.assignSeries({
          series_name: targetName.trim(),
          items: [{ book_id: bid, series_index: null }],
          remove_book_ids: [],
        });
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
                  <label style="display:flex;align-items:center;gap:10px;flex:1;min-width:0;cursor:pointer;">
                    <input type="checkbox" data-sa-check="${esc(b.id)}" ${st.selected ? 'checked' : ''} />
                    <span class="file-row-info" style="min-width:0;">
                      <span class="file-row-name">${esc(b.title)}</span>
                      <span class="meta-label">${esc((b.authors || []).join(', ') || 'Ohne Autor')}${b.series && b.series.toLowerCase() !== initKey ? ` · aktuell: ${esc(b.series)}` : ''}</span>
                    </span>
                  </label>
                  <input type="number" step="0.5" min="0.5" max="999" class="input" style="width:90px;padding:6px 8px;" placeholder="Band #" aria-label="Bandnummer für ${esc(b.title)}" data-sa-idx="${esc(b.id)}" value="${esc(st.index)}" />
                </div>`;
            }).join('') : '<p class="body-copy">Keine passenden Bücher in deiner Bibliothek gefunden.</p>'}
          </div>

          <div class="form-actions" style="justify-content:space-between;align-items:center;">
            <span class="meta-label">${selectedCount} ${selectedCount === 1 ? 'Buch' : 'Bücher'} ausgewählt</span>
            <div style="display:flex;gap:8px;">
              <button type="button" class="btn btn--outline btn--sm" id="sa-cancel">Abbrechen</button>
              <button type="submit" class="btn btn--primary btn--sm" id="sa-save">Serie speichern</button>
            </div>
          </div>
        </form>
      `;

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
          toast(`Serie „${name}“ gespeichert (${items.length} Bücher).`, 'ok');
          closeModal();
          await refreshLibrary();
          if (location.hash.startsWith('#/book/')) {
            const bid = decodeURIComponent(location.hash.slice('#/book/'.length));
            await renderBookDetail(bid);
          } else {
            renderOverview();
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
    body.innerHTML = '<p class="meta-label">Frage Wikidata &amp; OpenLibrary nach Serienteilen ab …</p>';
    try {
      const res = await api.discoverSeries({
        book_id: book.id,
        series: book.series || undefined,
        author: (book.authors || [])[0] || undefined,
      });
      renderSeriesDiscoverContent(body, res, book.series || res.series_name, async () => {
        closeModal();
        await refreshLibrary();
        await renderBookDetail(book.id);
      });
    } catch (err) {
      body.innerHTML = `<div class="alert-box">${esc(err.message)}</div>`;
    }
  });
}

// ─── 1-CLICK QUICK-RATE & STATUS POPOVER (ZERO-FRICTION AUTO-SAVE) ───
function nextStarRating(star, currentRating) {
  const full = star * 2;
  const half = star * 2 - 1;
  if (star === 1) return 2;
  return currentRating === full ? half : full;
}

function openQuickRateModal(book) {
  openModal(book.title, (body) => {
    let draftStatus = book.status || 'unread';
    let draftOwnership = book.ownership || 'none';
    let draftRating = book.rating || null;
    let draftPrivate = Boolean(book.is_private);
    let draftWishlistRank = book.wishlist_rank || null;
    let assignedShelves = new Set(book.shelf_ids || []);
    const wlId = state.me?.wishlist_shelf_id;
    const todayStr = new Date().toISOString().slice(0, 10);

    body.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;">
        <span class="meta-label">${esc((book.authors || []).join(', ') || 'Unbekannter Autor')}</span>
        <span class="meta-label" id="qr-save-status">Änderungen speichern sofort</span>
      </div>

      <fieldset class="field-group">
        <legend class="field-legend">Status</legend>
        <div class="seg-group" id="qr-status" role="group" aria-label="Lesestatus">
          <button type="button" data-st="unread" aria-pressed="${draftStatus === 'unread'}">Ungelesen</button>
          <button type="button" data-st="reading" aria-pressed="${draftStatus === 'reading'}">Wird gelesen</button>
          <button type="button" data-st="read" aria-pressed="${draftStatus === 'read'}">Gelesen</button>
          <button type="button" data-st="abandoned" aria-pressed="${draftStatus === 'abandoned'}">Abgebrochen</button>
        </div>
      </fieldset>

      <fieldset class="field-group">
        <legend class="field-legend">Besitzart</legend>
        <div class="seg-group" id="qr-ownership" role="group" aria-label="Besitzart">
          <button type="button" data-own="none" aria-pressed="${draftOwnership === 'none'}">Ohne</button>
          <button type="button" data-own="physical" aria-pressed="${draftOwnership === 'physical'}">Physisch</button>
          <button type="button" data-own="digital" aria-pressed="${draftOwnership === 'digital'}">Digital</button>
          <button type="button" data-own="both" aria-pressed="${draftOwnership === 'both'}">Beides</button>
          <button type="button" data-own="library" aria-pressed="${draftOwnership === 'library'}">Bücherei</button>
        </div>
      </fieldset>

      <fieldset class="field-group">
        <legend class="field-legend">Bewertung (1 bis 5 Sterne, 0,5-Schritte)</legend>
        <div class="rating-control">
          <div class="star-picker" id="qr-stars">${renderHalfStars(draftRating || 0)}</div>
          <div class="star-stepper">
            <button type="button" class="star-step-btn" id="qr-minus" aria-label="Halben Stern weniger">−0,5</button>
            <button type="button" class="star-step-btn" id="qr-plus" aria-label="Halben Stern mehr">+0,5</button>
          </div>
          <span class="rating-value" id="qr-readout">${draftRating ? fmtStars(draftRating) : '–'}</span>
          <button type="button" class="btn btn--outline btn--sm" id="qr-clear" ${draftRating ? '' : 'hidden'}>Leeren</button>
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
        <div class="field" id="qr-wl-rank-wrap">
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

      ${state.shelves.length ? `
        <fieldset class="field-group">
          <legend class="field-legend">Regale</legend>
          <div class="shelf-chip-group">
            ${state.shelves.map((sh) => `
              <button type="button" class="shelf-toggle" data-qr-sid="${esc(sh.id)}" aria-pressed="${assignedShelves.has(sh.id)}">${esc(sh.name)}</button>
            `).join('')}
          </div>
        </fieldset>
      ` : ''}

      <div class="form-actions" style="justify-content:space-between;">
        <a href="#/book/${esc(book.id)}" class="btn btn--outline btn--sm" id="qr-open-detail">Alle Details öffnen</a>
        <button type="button" class="btn btn--primary btn--sm" id="qr-done">Fertig</button>
      </div>
    `;

    const statusHint = $('#qr-save-status', body);
    const startedEl = $('#qr-started', body);
    const finishedEl = $('#qr-finished', body);
    const pageEl = $('#qr-page', body);
    const privEl = $('#qr-private', body);
    const rankEl = $('#qr-wishlist-rank', body);
    const rankLabelEl = $('#qr-wl-rank-label', body);

    function syncQuickPriorityUi() {
      const cfg = priorityConfig(draftStatus, draftOwnership, Boolean(wlId && assignedShelves.has(wlId)));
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
        await refreshLibrary();
        const fresh = state.books.find((x) => x.id === book.id);
        if (fresh) {
          assignedShelves = new Set(fresh.shelf_ids || []);
          body.querySelectorAll('[data-qr-sid]').forEach((b) => {
            b.setAttribute('aria-pressed', String(assignedShelves.has(b.dataset.qrSid)));
          });
          syncQuickPriorityUi();
        }
        if (!location.hash || location.hash === '#/') renderOverview();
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
        if (assignedShelves.has(sid)) assignedShelves.delete(sid);
        else assignedShelves.add(sid);
        btn.setAttribute('aria-pressed', String(assignedShelves.has(sid)));
        syncQuickPriorityUi();
        try {
          await api.setBookShelves(book.id, [...assignedShelves]);
          statusHint.textContent = 'Regal gespeichert ✓';
          await refreshLibrary();
          if (!location.hash || location.hash === '#/') renderOverview();
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    });

    $('#qr-open-detail', body).addEventListener('click', () => closeModal(false));
    $('#qr-done', body).addEventListener('click', () => closeModal());
  });
}

// ─── BOOK DETAIL PAGE ───
function renderHalfStars(currentRating) {
  let html = '';
  for (let star = 1; star <= 5; star++) {
    const leftVal = star * 2 - 1;
    const rightVal = star * 2;
    const fill = currentRating >= rightVal ? 'full' : currentRating === leftVal ? 'half' : 'empty';
    const gradId = `sg-${star}-${Math.random().toString(36).slice(2, 6)}`;
    const fillAttr = fill === 'full' ? 'var(--yellow)' : fill === 'half' ? `url(#${gradId})` : 'none';
    const nextVal = nextStarRating(star, currentRating);
    const label = `${(nextVal / 2).toFixed(1).replace('.', ',')} Sterne wählen`;
    html += `
      <button type="button" class="star-btn" data-star="${star}" aria-label="${label}" title="${label} (erneut klicken für halben Stern)">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          ${fill === 'half' ? `<defs><linearGradient id="${gradId}"><stop offset="50%" stop-color="var(--yellow)"/><stop offset="50%" stop-color="transparent"/></linearGradient></defs>` : ''}
          <path d="M12 2.4l2.9 6 6.6.9-4.8 4.6 1.2 6.6L12 17.3 6.1 20.5l1.2-6.6-4.8-4.6 6.6-.9L12 2.4z"
                fill="${fillAttr}" stroke="var(--ink)" stroke-width="1.6" stroke-linejoin="round"/>
        </svg>
      </button>`;
  }
  return html;
}

function renderRatingHistoryHtml(history) {
  if (!history || !history.length) {
    return '<p class="meta-label" style="margin-top:4px;">Noch keine Sternbewertungen protokolliert.</p>';
  }
  return `
    <ol class="rating-history-list">
      ${history.map((entry, idx) => {
        const prev = history[idx + 1];
        let deltaHtml = '';
        if (prev && entry.rating != null && prev.rating != null && entry.rating !== prev.rating) {
          const diff = (entry.rating - prev.rating) / 2;
          const sign = diff > 0 ? '+' : '−';
          const cls = diff > 0 ? 'rh-delta--up' : 'rh-delta--down';
          deltaHtml = `<span class="rh-delta ${cls}">${sign}${Math.abs(diff).toFixed(1).replace('.', ',')} ★</span>`;
        }
        return `
          <li class="rating-history-item">
            <span class="meta-label">${esc(fmtDateTimeDe(entry.changed_at))}</span>
            <span class="rating-history-val">
              ${entry.rating != null ? `<strong>${fmtStars(entry.rating)}</strong>` : '<span class="meta-label">Bewertung entfernt</span>'}
              ${deltaHtml}
            </span>
          </li>`;
      }).join('')}
    </ol>`;
}

async function renderBookDetail(bookId) {
  viewRoot.innerHTML = '<div class="state-box"><p class="meta-label">Lade Buchdetails …</p></div>';
  let book;
  try {
    book = await api.getBook(bookId);
  } catch (err) {
    viewRoot.innerHTML = `
      <div class="state-box">
        <h1 class="serif-heading">Buch nicht gefunden.</h1>
        <p class="body-copy">${esc(err.message)}</p>
        <div class="form-actions">
          <button type="button" class="btn btn--outline" id="detail-retry">Erneut versuchen</button>
          <a href="#/" class="btn btn--primary">Zurück zur Übersicht</a>
        </div>
      </div>`;
    $('#detail-retry')?.addEventListener('click', () => renderBookDetail(bookId));
    return;
  }

  let draftStatus = book.status;
  let draftOwnership = book.ownership || 'none';
  let draftRating = book.rating;
  let draftPrivate = Boolean(book.is_private);
  let draftWishlistRank = book.wishlist_rank || null;
  let assignedShelves = new Set(book.shelf_ids || []);
  const wlId = state.me?.wishlist_shelf_id;

  viewRoot.innerHTML = `
    <a href="#/" class="detail-back"><span aria-hidden="true">←</span> Zurück zur Übersicht</a>

    <div class="detail-layout">
      <div class="detail-main">
        <div class="detail-main-head">
          <p class="meta-label" id="detail-status-eyebrow">${esc(statusLabel(book.status))}${book.is_private ? ' · Privat' : ''}${book.series ? ` · Reihe: ${esc(book.series)}${book.series_index ? ' #' + book.series_index : ''}` : ''}</p>
          <h1 class="detail-title">${esc(book.title)}</h1>
          ${book.subtitle ? `<p class="detail-subtitle">${esc(book.subtitle)}</p>` : ''}
          <p class="detail-authors">
            ${(book.authors && book.authors.length)
              ? book.authors.map((a) => `<button type="button" class="author-link" data-author="${esc(a)}">${esc(a)}</button>`).join(', ')
              : 'Unbekannter Autor'}
          </p>

          <div class="meta-strip">
            <div class="meta-cell">
              <span class="meta-label">Hinzugefügt am</span>
              <strong>${esc(fmtDateDe(book.added_at || book.created_at))}</strong>
              ${bookAgeLabel(book) ? `<span class="meta-label">${esc(bookAgeLabel(book))}</span>` : ''}
            </div>
            <div class="meta-cell">
              <span class="meta-label">Seiten</span>
              <strong>${book.page_count ? `${book.page_count}${book.page_count_source === 'estimate' ? ' (geschätzt)' : ''}` : '–'}</strong>
            </div>
            <div class="meta-cell">
              <span class="meta-label">ISBN-13</span>
              <strong>${esc(book.isbn13 || '–')}</strong>
            </div>
            <div class="meta-cell">
              <span class="meta-label">Verlag</span>
              <strong>${esc(book.publisher || '–')}</strong>
            </div>
            <div class="meta-cell">
              <span class="meta-label">Erschienen</span>
              <strong>${esc(book.published_date || '–')}</strong>
            </div>
            <div class="meta-cell">
              <span class="meta-label">Sprache</span>
              <strong>${esc((book.language || '–').toUpperCase())}</strong>
            </div>
          </div>

          ${(book.genres && book.genres.length) ? `
            <div class="genre-list">
              ${book.genres.map((g) => `<span class="genre-chip">${esc(g)}</span>`).join('')}
            </div>
          ` : ''}
        </div>

        <section class="panel" aria-label="Lesestatus und Bewertung">
          <div class="panel-head">
            <h2 class="shelf-title">Lesestatus &amp; Bewertung</h2>
            <span class="meta-label" id="reading-saved-hint">Speichert automatisch</span>
          </div>

          <form id="reading-form">
            <div class="reading-grid">
              <fieldset class="field-group">
                <legend class="field-legend">Status</legend>
                <div class="seg-group" id="status-seg" role="group" aria-label="Lesestatus">
                  <button type="button" data-st="unread" aria-pressed="${draftStatus === 'unread'}">Ungelesen</button>
                  <button type="button" data-st="reading" aria-pressed="${draftStatus === 'reading'}">Wird gelesen</button>
                  <button type="button" data-st="read" aria-pressed="${draftStatus === 'read'}">Gelesen</button>
                  <button type="button" data-st="abandoned" aria-pressed="${draftStatus === 'abandoned'}">Abgebrochen</button>
                </div>
              </fieldset>

              <fieldset class="field-group">
                <legend class="field-legend">Besitzart</legend>
                <div class="seg-group" id="ownership-seg" role="group" aria-label="Besitzart">
                  <button type="button" data-own="none" aria-pressed="${draftOwnership === 'none'}">Ohne</button>
                  <button type="button" data-own="physical" aria-pressed="${draftOwnership === 'physical'}">Physisch</button>
                  <button type="button" data-own="digital" aria-pressed="${draftOwnership === 'digital'}">Digital</button>
                  <button type="button" data-own="both" aria-pressed="${draftOwnership === 'both'}">Beides</button>
                  <button type="button" data-own="library" aria-pressed="${draftOwnership === 'library'}">Bücherei</button>
                </div>
              </fieldset>
            </div>

            <div class="reading-grid">
              <fieldset class="field-group">
                <legend class="field-legend">Bewertung (1 bis 5 Sterne, 0,5-Schritte)</legend>
                <div class="rating-control">
                  <div class="star-picker" id="star-picker">${renderHalfStars(draftRating || 0)}</div>
                  <div class="star-stepper">
                    <button type="button" class="star-step-btn" id="btn-rate-minus" aria-label="Halben Stern weniger">−0,5</button>
                    <button type="button" class="star-step-btn" id="btn-rate-plus" aria-label="Halben Stern mehr">+0,5</button>
                  </div>
                  <span class="rating-value" id="rating-readout">${draftRating ? fmtStars(draftRating) : '–'}</span>
                  <button type="button" class="btn btn--outline btn--sm" id="btn-clear-rating" ${draftRating ? '' : 'hidden'}>Leeren</button>
                </div>
              </fieldset>
            </div>

            <div class="reading-grid">
              <div class="field">
                <label for="input-started">Begonnen am</label>
                <input type="date" id="input-started" class="input" value="${esc(book.started_at || '')}" />
              </div>
              <div class="field">
                <label for="input-finished">Beendet am</label>
                <input type="date" id="input-finished" class="input" value="${esc(book.finished_at || '')}" />
              </div>
              <div class="field">
                <label for="input-curpage">Aktuelle Seite${book.page_count ? ` (von ${book.page_count})` : ''}</label>
                <input type="number" id="input-curpage" class="input" min="0" max="${book.page_count || 100000}" value="${esc(book.current_page ?? '')}" placeholder="optional" />
              </div>
            </div>

            <div class="reading-grid" style="align-items:end;">
              <div class="field" id="detail-wl-rank-wrap">
                <label for="input-wishlist-rank" id="detail-wl-rank-label">${esc(priorityConfig(draftStatus, draftOwnership, Boolean(wlId && assignedShelves.has(wlId))).label)}</label>
                <select id="input-wishlist-rank" class="select" style="width:100%;">
                  ${renderPriorityOptions(draftWishlistRank, priorityConfig(draftStatus, draftOwnership, Boolean(wlId && assignedShelves.has(wlId))))}
                </select>
              </div>
              <label class="checkbox-row">
                <input type="checkbox" id="input-private" ${draftPrivate ? 'checked' : ''} />
                <span>Privat (nicht auf der öffentlichen Seite anzeigen)</span>
              </label>
            </div>

            <div class="reading-grid" id="detail-library-due-wrap" ${draftOwnership === 'library' || book.library_due_at ? '' : 'hidden'} style="align-items:end;">
              <div class="field">
                <label for="input-library-due">Bücherei-Leihfrist (Rückgabe bis)</label>
                <input type="date" id="input-library-due" class="input" value="${esc(book.library_due_at || '')}" />
              </div>
              <div style="display:flex;gap:8px;align-items:center;">
                <a href="${api.bookDueIcsUrl(book.id)}" class="btn btn--outline btn--sm" id="btn-due-ics" ${book.library_due_at ? '' : 'hidden'}>
                  Als Termin (.ics)
                </a>
              </div>
            </div>

            <div class="reading-grid" id="detail-lent-wrap" ${draftOwnership === 'physical' || draftOwnership === 'both' || book.lent_to ? '' : 'hidden'} style="align-items:end;">
              <div class="field">
                <label for="input-lent-to">Verliehen an</label>
                <input type="text" id="input-lent-to" class="input" maxlength="120" value="${esc(book.lent_to || '')}" placeholder="Name (leer = im eigenen Regal)" />
              </div>
              <div class="field">
                <label for="input-lent-at">Verliehen am</label>
                <input type="date" id="input-lent-at" class="input" value="${esc(book.lent_at || '')}" />
              </div>
              <div>
                <button type="button" class="btn btn--outline btn--sm" id="btn-return-lent" ${book.lent_to ? '' : 'hidden'}>Zurückerhalten</button>
              </div>
            </div>

            <div class="field" style="margin-bottom:14px;">
              <label for="input-notes">Persönliche Notizen</label>
              <textarea id="input-notes" class="textarea" placeholder="Eindrücke, Zitate oder Gedanken zum Buch …">${esc(book.notes || '')}</textarea>
            </div>

            <div class="form-actions">
              <button type="submit" class="btn btn--outline btn--sm">Notizen sichern</button>
            </div>
          </form>

          <div class="rating-history-block">
            <h3 class="meta-label">Bewertungsverlauf</h3>
            <div id="rating-history-box">${renderRatingHistoryHtml(book.rating_history)}</div>
          </div>
        </section>

        <section class="panel" aria-label="Lesedurchgänge und Re-Reads">
          <div class="panel-head">
            <h2 class="shelf-title">Lesedurchgänge (Re-Reads)</h2>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              <button type="button" class="btn btn--primary btn--sm" id="btn-start-reread" ${draftStatus === 'read' ? '' : 'hidden'}>Erneut lesen (Re-Read)</button>
              <button type="button" class="btn btn--outline btn--sm" id="btn-toggle-add-session">+ Durchgang</button>
            </div>
          </div>
          <form id="session-add-form" hidden style="margin-bottom:14px;padding:12px;background:var(--paper);border:1px solid var(--line);border-radius:var(--radius-sm);">
            <div class="form-grid" style="margin-bottom:10px;">
              <div class="field">
                <label for="ses-start">Begonnen am</label>
                <input type="date" id="ses-start" class="input" />
              </div>
              <div class="field">
                <label for="ses-end">Beendet am</label>
                <input type="date" id="ses-end" class="input" />
              </div>
              <div class="field">
                <label for="ses-rating">Bewertung (optional)</label>
                <select id="ses-rating" class="select" style="width:100%;">
                  <option value="">Ohne Bewertung</option>
                  ${[10, 9, 8, 7, 6, 5, 4, 3, 2].map((v) => `<option value="${v}">${(v / 2).toFixed(1).replace('.', ',')} ★</option>`).join('')}
                </select>
              </div>
            </div>
            <div class="field" style="margin-bottom:10px;">
              <label for="ses-notes">Notiz zum Durchgang (optional)</label>
              <input type="text" id="ses-notes" class="input" placeholder="z. B. Erstlektüre, Re-Read im Urlaub …" />
            </div>
            <div class="form-actions">
              <button type="submit" class="btn btn--primary btn--sm">Durchgang speichern</button>
            </div>
          </form>
          <div id="sessions-list-box">
          ${(book.sessions && book.sessions.length) ? `
            <ol class="rating-history-list">
              ${book.sessions.map((ses, idx) => `
                <li class="rating-history-item">
                  <div>
                    <strong>${book.sessions.length - idx}. Durchgang</strong>
                    <span class="meta-label" style="margin-left:8px;">
                      ${ses.started_at ? fmtDateDe(ses.started_at) : '?'} – ${ses.finished_at ? fmtDateDe(ses.finished_at) : 'offen'}
                    </span>
                    ${ses.notes ? `<p class="result-meta" style="margin-top:3px;">${esc(ses.notes)}</p>` : ''}
                  </div>
                  <div style="display:flex;align-items:center;gap:8px;">
                    ${ses.rating ? `<span class="star-inline">${fmtStars(ses.rating)}</span>` : ''}
                    <button type="button" class="icon-btn" data-del-session="${esc(ses.id)}" aria-label="Lesedurchgang löschen" title="Durchgang löschen">✕</button>
                  </div>
                </li>
              `).join('')}
            </ol>
          ` : '<p class="body-copy">Noch keine abgeschlossenen Lesedurchgänge verzeichnet. Sobald du ein Buch abschließt oder „Erneut lesen“ startest, wird der Verlauf hier festgehalten.</p>'}
          </div>
        </section>

        <section class="panel" aria-label="Zitate und Lieblingszitate">
          <div class="panel-head">
            <h2 class="shelf-title">Zitate &amp; Lieblingszitate</h2>
            <span class="meta-label">${(book.quotes || []).length} gespeichert · <a href="#/quotes" style="text-decoration:underline;">Alle Zitate</a></span>
          </div>
          <form id="detail-quote-form" style="display:flex;flex-direction:column;gap:10px;margin-bottom:16px;">
            <div class="field">
              <label for="dq-text">Neues Zitat aus diesem Buch</label>
              <textarea id="dq-text" class="textarea" style="min-height:76px;" required placeholder="Zitat oder Lieblingsstelle eintragen …"></textarea>
            </div>
            <div class="form-grid" style="align-items:end;">
              <div class="field">
                <label for="dq-page">Seite / Position</label>
                <input type="text" id="dq-page" class="input" placeholder="z. B. S. 84" maxlength="64" />
              </div>
              <div class="field">
                <label for="dq-note">Notiz (optional)</label>
                <input type="text" id="dq-note" class="input" placeholder="Kontext oder Gedanke …" />
              </div>
              <label class="checkbox-row">
                <input type="checkbox" id="dq-fav" checked />
                <span>Lieblingszitat (★)</span>
              </label>
            </div>
            <div class="form-actions">
              <button type="submit" class="btn btn--primary btn--sm">Zitat speichern</button>
            </div>
          </form>
          ${(book.quotes && book.quotes.length) ? `
            <div class="detail-quotes-list">
              ${book.quotes.map((q) => `
                <article class="quote-card${q.is_favorite ? ' is-favorite' : ''}">
                  <blockquote class="quote-blockquote">„${esc(q.quote_text)}“</blockquote>
                  ${q.note ? `<p class="quote-note">${esc(q.note)}</p>` : ''}
                  <div class="quote-card-foot">
                    <span class="meta-label">${[q.page_ref, fmtDateDe(q.created_at)].filter(Boolean).join(' · ')}</span>
                    <div style="display:flex;gap:8px;flex-wrap:wrap;">
                      <button type="button" class="btn btn--outline btn--sm quote-fav-btn" data-detail-fav-quote="${esc(q.id)}" data-cur-fav="${q.is_favorite ? '1' : '0'}" aria-pressed="${q.is_favorite ? 'true' : 'false'}">
                        ${q.is_favorite ? '★ Lieblingszitat' : '☆ Favorit'}
                      </button>
                      <button type="button" class="btn btn--danger btn--sm" data-detail-del-quote="${esc(q.id)}">Löschen</button>
                    </div>
                  </div>
                </article>
              `).join('')}
            </div>
          ` : '<p class="body-copy">Noch keine Zitate für dieses Buch gespeichert.</p>'}
        </section>

        ${book.description ? `
          <section class="panel" aria-label="Beschreibung">
            <div class="panel-head"><h2 class="shelf-title">Beschreibung</h2></div>
            <p class="body-copy">${esc(book.description)}</p>
          </section>
        ` : ''}

        ${book.series_books && book.series_books.length ? `
          <section class="panel" aria-label="Weitere Bände dieser Reihe">
            <div class="panel-head">
              <h2 class="shelf-title">Reihe: ${esc(book.series)}</h2>
              <span class="meta-label">${book.series_books.length} weitere</span>
            </div>
            <div class="shelf-row">${book.series_books.map(renderBookCard).join('')}</div>
          </section>
        ` : ''}

        <section class="panel" id="detail-kosync-panel" hidden aria-label="KOReader Geräte und Lesesessionen">
          <div class="panel-head">
            <h2 class="shelf-title">Geräte &amp; KOReader-Sessionen</h2>
            <span class="meta-label" id="detail-kosync-last"></span>
          </div>
          <div id="detail-kosync-body"></div>
        </section>

        <section class="panel" id="detail-enrichment-panel" aria-label="Book-Score, Auszeichnungen und Wikidata">
          <div class="panel-head">
            <h2 class="shelf-title">Score, Auszeichnungen &amp; Wikidata</h2>
            <button type="button" class="btn btn--outline btn--sm" id="btn-refresh-enrichment" title="Neu abfragen">↻</button>
          </div>
          <div id="detail-enrichment-body"><p class="meta-label">Lade Community-Score &amp; Wikidata …</p></div>
        </section>

        <section class="panel" aria-label="Buchaktionen">
          <div class="panel-head"><h2 class="shelf-title">Verwaltung</h2></div>
          <div style="display:flex;flex-wrap:wrap;gap:10px;">
            <button type="button" class="btn btn--outline btn--sm" id="btn-book-discover-series">Serie per API prüfen</button>
            <button type="button" class="btn btn--outline btn--sm" id="btn-book-assign-series">Bücher zur Serie auswählen</button>
            <button type="button" class="btn btn--outline btn--sm" id="btn-enrich-meta">Metadaten aus Web abgleichen</button>
            <button type="button" class="btn btn--danger btn--sm" id="btn-delete-book">Buch löschen</button>
          </div>
        </section>
      </div>

      <aside class="detail-aside">
        <div class="detail-cover-wrap">
          <div class="book-cover-frame">${renderCoverMarkup(book, false)}</div>
        </div>
        <div class="detail-cover-actions">
          <button type="button" class="btn btn--outline btn--sm" id="btn-change-cover">Cover ändern</button>
          <button type="button" class="btn btn--outline btn--sm" id="btn-edit-meta">Metadaten</button>
        </div>

        <section class="panel" aria-label="E-Book-Dateien">
          <div class="panel-head">
            <h2 class="shelf-title">Dateien</h2>
            <span class="meta-label">${book.files.length} ${book.files.length === 1 ? 'Datei' : 'Dateien'}</span>
          </div>
          ${book.files.length ? `
            <div class="file-list">
              ${book.files.map((f) => `
                <div class="file-row">
                  <div class="file-row-info">
                    <span class="file-row-name">${esc(f.original_name)}</span>
                    <span class="meta-label">${esc(f.format)} · ${fmtSize(f.file_size)}</span>
                  </div>
                  <div class="file-row-actions">
                    ${f.format === 'epub' ? `<a class="btn btn--primary btn--sm" href="#/read/${esc(book.id)}/${esc(f.id)}">Lesen</a>` : ''}
                    <a class="btn btn--outline btn--sm" href="${api.fileDownloadUrl(book.id, f.id)}">Download</a>
                    <button type="button" class="icon-btn" data-del-file="${esc(f.id)}" aria-label="Datei löschen">✕</button>
                  </div>
                </div>
              `).join('')}
            </div>
          ` : `
            <p class="body-copy" style="margin-bottom:12px;">Für dieses Buch ist noch keine .epub- oder .mobi-Datei hinterlegt.</p>
          `}
          <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:14px;">
            ${book.files.length ? '<button type="button" class="btn btn--primary btn--sm" id="btn-send-ereader">An E-Reader senden</button>' : ''}
            <label class="btn btn--outline btn--sm" for="attach-file-input">+ Datei hochladen</label>
            <input type="file" id="attach-file-input" multiple hidden />
            <button type="button" class="btn btn--outline btn--sm" id="btn-find-annas">Auf Anna's Archive suchen</button>
          </div>
        </section>

        <section class="panel" aria-label="Eigene Regale">
          <div class="panel-head">
            <h2 class="shelf-title">Regale</h2>
            <button type="button" class="btn btn--outline btn--sm" id="btn-new-shelf-inline">+ Neu</button>
          </div>
          ${state.shelves.length ? `
            <div class="shelf-chip-group" id="book-shelf-chips">
              ${state.shelves.map((sh) => `
                <button type="button" class="shelf-toggle" data-sid="${esc(sh.id)}" aria-pressed="${assignedShelves.has(sh.id)}">
                  ${esc(sh.name)}
                </button>
              `).join('')}
            </div>
          ` : '<p class="body-copy">Lege eigene Regale an (z. B. Favoriten, Wunschliste), um Bücher zu gruppieren.</p>'}
        </section>
      </aside>
    </div>
  `;

  const startedEl = $('#input-started');
  const finishedEl = $('#input-finished');
  const curPageEl = $('#input-curpage');
  const notesEl = $('#input-notes');
  const privEl = $('#input-private');
  const rankEl = $('#input-wishlist-rank');
  const rankLabelEl = $('#detail-wl-rank-label');
  const dueWrap = $('#detail-library-due-wrap');
  const dueEl = $('#input-library-due');
  const dueIcsBtn = $('#btn-due-ics');
  const lentWrap = $('#detail-lent-wrap');
  const lentToEl = $('#input-lent-to');
  const lentAtEl = $('#input-lent-at');
  const returnLentBtn = $('#btn-return-lent');
  const hintEl = $('#reading-saved-hint');
  const eyebrowEl = $('#detail-status-eyebrow');
  const rereadBtn = $('#btn-start-reread');
  const sessionsBox = $('#sessions-list-box');
  const nowDate = new Date();
  const todayStr = `${nowDate.getFullYear()}-${String(nowDate.getMonth() + 1).padStart(2, '0')}-${String(nowDate.getDate()).padStart(2, '0')}`;

  function syncDetailPriorityUi() {
    const cfg = priorityConfig(draftStatus, draftOwnership, Boolean(wlId && assignedShelves.has(wlId)));
    if (rankLabelEl) rankLabelEl.textContent = cfg.label;
    if (rankEl) rankEl.innerHTML = renderPriorityOptions(draftWishlistRank, cfg);
  }

  function updateDetailEyebrow() {
    if (!eyebrowEl) return;
    const parts = [statusLabel(draftStatus)];
    if (draftPrivate) parts.push('Privat');
    if (book.series) parts.push(`Reihe: ${book.series}${book.series_index ? ' #' + book.series_index : ''}`);
    eyebrowEl.textContent = parts.join(' · ');
    if (rereadBtn) rereadBtn.hidden = draftStatus !== 'read';
  }

  function renderSessionsBox(sessions) {
    if (!sessionsBox) return;
    sessionsBox.innerHTML = (sessions && sessions.length) ? `
      <ol class="rating-history-list">
        ${sessions.map((ses, idx) => `
          <li class="rating-history-item">
            <div>
              <strong>${sessions.length - idx}. Durchgang</strong>
              <span class="meta-label" style="margin-left:8px;">
                ${ses.started_at ? fmtDateDe(ses.started_at) : '?'} – ${ses.finished_at ? fmtDateDe(ses.finished_at) : 'offen'}
              </span>
              ${ses.notes ? `<p class="result-meta" style="margin-top:3px;">${esc(ses.notes)}</p>` : ''}
            </div>
            <div style="display:flex;align-items:center;gap:8px;">
              ${ses.rating ? `<span class="star-inline">${fmtStars(ses.rating)}</span>` : ''}
              <button type="button" class="icon-btn" data-del-session="${esc(ses.id)}" aria-label="Lesedurchgang löschen" title="Durchgang löschen">✕</button>
            </div>
          </li>
        `).join('')}
      </ol>
    ` : '<p class="body-copy">Noch keine abgeschlossenen Lesedurchgänge verzeichnet. Sobald du ein Buch abschließt oder „Erneut lesen“ startest, wird der Verlauf hier festgehalten.</p>';
    sessionsBox.querySelectorAll('[data-del-session]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!confirm('Diesen Lesedurchgang löschen?')) return;
        try {
          await api.deleteSession(book.id, btn.dataset.delSession);
          toast('Lesedurchgang entfernt.', 'ok');
          await refreshLibrary();
          await renderBookDetail(book.id);
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    });
  }

  function syncOwnershipSubfields() {
    if (dueWrap) dueWrap.hidden = !(draftOwnership === 'library' || Boolean(dueEl?.value));
    if (dueIcsBtn) dueIcsBtn.hidden = !dueEl?.value;
    if (lentWrap) lentWrap.hidden = !(draftOwnership === 'physical' || draftOwnership === 'both' || Boolean(lentToEl?.value.trim()));
    if (returnLentBtn) returnLentBtn.hidden = !lentToEl?.value.trim();
  }

  async function saveReadingState(silent = true, ratingChanged = false, statusChanged = false) {
    hintEl.textContent = 'Speichert …';
    try {
      const cpRaw = curPageEl.value.trim();
      const saved = await api.updateReading(book.id, {
        status: draftStatus,
        ownership: draftOwnership,
        rating: draftRating,
        current_page: cpRaw ? Number(cpRaw) : null,
        started_at: startedEl.value || null,
        finished_at: finishedEl.value || null,
        notes: notesEl.value,
        is_private: draftPrivate,
        wishlist_rank: draftWishlistRank,
        library_due_at: dueEl?.value || null,
        lent_to: lentToEl?.value.trim() || null,
        lent_at: lentAtEl?.value || null,
      });
      draftStatus = saved.status;
      draftPrivate = Boolean(saved.is_private);
      startedEl.value = saved.started_at || '';
      finishedEl.value = saved.finished_at || '';
      curPageEl.value = saved.current_page ?? '';
      if (dueEl) dueEl.value = saved.library_due_at || '';
      if (lentToEl) lentToEl.value = saved.lent_to || '';
      if (lentAtEl) lentAtEl.value = saved.lent_at || '';
      syncOwnershipSubfields();
      updateDetailEyebrow();
      syncDetailPriorityUi();
      hintEl.textContent = 'Gespeichert ✓';
      if (!silent) toast('Gespeichert.', 'ok');
      await refreshLibrary();

      // Sync shelves (e.g. automatic wishlist removal when marked physical/digital/both), rating history & sessions.
      const freshSummary = state.books.find((x) => x.id === book.id);
      if (freshSummary) {
        assignedShelves = new Set(freshSummary.shelf_ids || []);
        viewRoot.querySelectorAll('[data-sid]').forEach((b) => {
          b.setAttribute('aria-pressed', String(assignedShelves.has(b.dataset.sid)));
        });
        syncDetailPriorityUi();
      }
      if (ratingChanged || statusChanged) {
        try {
          const freshDetail = await api.getBook(book.id);
          const histBox = $('#rating-history-box');
          if (histBox) histBox.innerHTML = renderRatingHistoryHtml(freshDetail.rating_history);
          renderSessionsBox(freshDetail.sessions);
        } catch { /* ignore detail refresh error */ }
      }
    } catch (err) {
      hintEl.textContent = 'Fehler';
      toast(err.message, 'error');
    }
  }

  function bindStarPicker() {
    const picker = $('#star-picker');
    picker.innerHTML = renderHalfStars(draftRating || 0);
    $('#rating-readout').textContent = draftRating ? fmtStars(draftRating) : '–';
    $('#btn-clear-rating').hidden = !draftRating;
    picker.querySelectorAll('[data-star]').forEach((b) => {
      b.addEventListener('click', () => {
        draftRating = nextStarRating(Number(b.dataset.star), draftRating);
        bindStarPicker();
        saveReadingState(true, true);
      });
    });
  }
  bindStarPicker();

  $('#ownership-seg').querySelectorAll('[data-own]').forEach((btn) => {
    btn.addEventListener('click', () => {
      draftOwnership = btn.dataset.own;
      $('#ownership-seg').querySelectorAll('[data-own]').forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
      syncOwnershipSubfields();
      syncDetailPriorityUi();
      saveReadingState(true, false);
    });
  });

  dueEl?.addEventListener('change', () => {
    syncOwnershipSubfields();
    saveReadingState(true, false);
  });
  lentToEl?.addEventListener('blur', () => {
    if (lentToEl.value.trim() && lentAtEl && !lentAtEl.value) lentAtEl.value = todayStr;
    syncOwnershipSubfields();
    saveReadingState(true, false);
  });
  lentAtEl?.addEventListener('change', () => saveReadingState(true, false));
  returnLentBtn?.addEventListener('click', () => {
    if (lentToEl) lentToEl.value = '';
    if (lentAtEl) lentAtEl.value = '';
    syncOwnershipSubfields();
    saveReadingState(false, false);
  });

  // Re-Read & Sessions handlers
  $('#btn-start-reread')?.addEventListener('click', async () => {
    if (!confirm('Neuen Lesedurchgang (Re-Read) starten? Der abgeschlossene Durchgang bleibt im Verlauf gespeichert.')) return;
    try {
      await api.startReread(book.id);
      toast('Neuer Lesedurchgang gestartet.', 'ok');
      await refreshLibrary();
      await renderBookDetail(book.id);
    } catch (err) {
      toast(err.message, 'error');
    }
  });
  $('#btn-toggle-add-session')?.addEventListener('click', () => {
    const form = $('#session-add-form');
    if (form) form.hidden = !form.hidden;
  });
  $('#session-add-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const rVal = $('#ses-rating').value;
      await api.createSession(book.id, {
        started_at: $('#ses-start').value || null,
        finished_at: $('#ses-end').value || null,
        rating: rVal ? Number(rVal) : null,
        notes: $('#ses-notes').value.trim() || null,
      });
      toast('Lesedurchgang gespeichert.', 'ok');
      await refreshLibrary();
      await renderBookDetail(book.id);
    } catch (err) {
      toast(err.message, 'error');
    }
  });
  viewRoot.querySelectorAll('[data-del-session]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm('Diesen Lesedurchgang löschen?')) return;
      try {
        await api.deleteSession(book.id, btn.dataset.delSession);
        toast('Lesedurchgang entfernt.', 'ok');
        await refreshLibrary();
        await renderBookDetail(book.id);
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  });

  // Book Detail Quotes & Lieblingszitate handlers
  $('#detail-quote-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const txt = $('#dq-text').value.trim();
    if (!txt) return;
    try {
      await api.createQuote(book.id, {
        quote_text: txt,
        page_ref: $('#dq-page').value.trim() || null,
        note: $('#dq-note').value.trim() || null,
        is_favorite: $('#dq-fav').checked,
      });
      toast('Zitat gespeichert.', 'ok');
      await refreshLibrary();
      await renderBookDetail(book.id);
    } catch (err) {
      toast(err.message, 'error');
    }
  });
  viewRoot.querySelectorAll('[data-detail-fav-quote]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const qid = btn.dataset.detailFavQuote;
      const nextFav = btn.dataset.curFav !== '1';
      try {
        await api.updateQuote(qid, { is_favorite: nextFav });
        await refreshLibrary();
        await renderBookDetail(book.id);
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  });
  viewRoot.querySelectorAll('[data-detail-del-quote]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm('Dieses Zitat löschen?')) return;
      try {
        await api.deleteQuote(btn.dataset.detailDelQuote);
        toast('Zitat gelöscht.', 'ok');
        await refreshLibrary();
        await renderBookDetail(book.id);
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  });

  $('#btn-rate-minus').addEventListener('click', () => {
    draftRating = draftRating ? Math.max(2, draftRating - 1) : 2;
    bindStarPicker();
    saveReadingState(true, true);
  });
  $('#btn-rate-plus').addEventListener('click', () => {
    draftRating = draftRating ? Math.min(10, draftRating + 1) : 6;
    bindStarPicker();
    saveReadingState(true, true);
  });
  $('#btn-clear-rating').addEventListener('click', () => {
    draftRating = null;
    bindStarPicker();
    saveReadingState(true, true);
  });

  $('#status-seg').querySelectorAll('[data-st]').forEach((btn) => {
    btn.addEventListener('click', () => {
      draftStatus = btn.dataset.st;
      $('#status-seg').querySelectorAll('[data-st]').forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
      if (draftStatus === 'unread') {
        startedEl.value = '';
        finishedEl.value = '';
        curPageEl.value = '';
      } else if (draftStatus === 'reading') {
        if (!startedEl.value) startedEl.value = todayStr;
        finishedEl.value = '';
      } else if (draftStatus === 'read') {
        if (!finishedEl.value) finishedEl.value = todayStr;
        if (book.page_count) curPageEl.value = String(book.page_count);
      } else if (draftStatus === 'abandoned') {
        finishedEl.value = '';
      }
      updateDetailEyebrow();
      syncDetailPriorityUi();
      saveReadingState(true, false, true);
    });
  });

  startedEl.addEventListener('change', () => saveReadingState(true, false));
  finishedEl.addEventListener('change', () => saveReadingState(true, false));
  curPageEl.addEventListener('change', () => saveReadingState(true, false));
  notesEl.addEventListener('blur', () => saveReadingState(true, false));
  privEl.addEventListener('change', () => {
    draftPrivate = privEl.checked;
    updateDetailEyebrow();
    saveReadingState(true, false);
  });
  rankEl?.addEventListener('change', () => {
    draftWishlistRank = rankEl.value ? Number(rankEl.value) : null;
    saveReadingState(true, false);
  });

  $('#reading-form').addEventListener('submit', (e) => {
    e.preventDefault();
    saveReadingState(false, false);
  });

  // Custom shelf toggles
  viewRoot.querySelectorAll('[data-sid]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const sid = btn.dataset.sid;
      if (assignedShelves.has(sid)) assignedShelves.delete(sid);
      else assignedShelves.add(sid);
      btn.setAttribute('aria-pressed', String(assignedShelves.has(sid)));
      syncDetailPriorityUi();
      try {
        await api.setBookShelves(book.id, [...assignedShelves]);
        await refreshLibrary();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  });

  $('#btn-new-shelf-inline')?.addEventListener('click', () => openShelvesModal(() => renderBookDetail(book.id)));
  $('#btn-send-ereader')?.addEventListener('click', () => openSendToDeviceModal(book));

  // Lazy-load cached Community Score & Wikidata Enrichment (awards, adaptations, original title, pseudonyms)
  const enrichBody = $('#detail-enrichment-body');
  async function loadEnrichment(refresh = false) {
    if (!enrichBody) return;
    if (refresh) enrichBody.innerHTML = '<p class="meta-label">Aktualisiere über OpenLibrary &amp; Wikidata …</p>';
    try {
      const en = await api.bookEnrichment(book.id, refresh);
      if (!document.body.contains(enrichBody)) return;
      const parts = [];
      if (en.score_avg) {
        const avgStr = en.score_avg.toFixed(2).replace('.', ',');
        const cntStr = en.score_count ? ` · ${en.score_count.toLocaleString('de-DE')} Bewertungen` : '';
        parts.push(`
          <div class="hm-streak-pills" style="margin-bottom:10px;">
            <span class="hm-pill hm-pill--hot">Community-Score <strong>★ ${esc(avgStr)} / 5</strong></span>
            <span class="meta-label">${esc(en.score_source || 'API')}${esc(cntStr)}</span>
          </div>`);
      }
      if (en.awards?.length) {
        parts.push(`
          <div style="margin-bottom:10px;">
            <span class="meta-label" style="display:block;margin-bottom:6px;">Auszeichnungen</span>
            <div class="continent-chips" style="margin-top:0;">
              ${en.awards.map((a) => `<span class="continent-chip">🏆 ${esc(a)}</span>`).join('')}
            </div>
          </div>`);
      }
      if (en.adaptations?.length) {
        parts.push(`
          <div style="margin-bottom:10px;">
            <span class="meta-label" style="display:block;margin-bottom:6px;">Verfilmungen</span>
            <div class="file-list">
              ${en.adaptations.map((f) => `
                <div class="file-row">
                  <div class="file-row-info">
                    <span class="file-row-name">🎬 ${esc(f.title)}${f.year ? ` (${esc(f.year)})` : ''}</span>
                    ${f.director ? `<span class="meta-label">Regie: ${esc(f.director)}</span>` : ''}
                  </div>
                </div>
              `).join('')}
            </div>
          </div>`);
      }
      const metaCells = [];
      if (en.original_title && en.original_title.toLowerCase() !== book.title.toLowerCase()) {
        metaCells.push(`<div class="meta-cell"><span class="meta-label">Originaltitel</span><strong>${esc(en.original_title)}</strong></div>`);
      }
      if (en.original_language) {
        metaCells.push(`<div class="meta-cell"><span class="meta-label">Originalsprache</span><strong>${esc(en.original_language)}</strong></div>`);
      }
      if (en.author_pseudonyms?.length) {
        metaCells.push(`<div class="meta-cell"><span class="meta-label">Autoren-Pseudonyme</span><strong>${esc(en.author_pseudonyms.join(', '))}</strong></div>`);
      }
      if (metaCells.length) {
        parts.push(`<div class="meta-strip" style="margin-top:8px;">${metaCells.join('')}</div>`);
      }
      if (!parts.length) {
        enrichBody.innerHTML = '<p class="meta-label">Noch kein externer Score oder Wikidata-Eintrag gefunden.</p>';
      } else {
        enrichBody.innerHTML = parts.join('');
      }
    } catch {
      if (document.body.contains(enrichBody)) {
        enrichBody.innerHTML = '<p class="meta-label">Externe Daten derzeit nicht erreichbar.</p>';
      }
    }
  }
  loadEnrichment(false);
  $('#btn-refresh-enrichment')?.addEventListener('click', () => loadEnrichment(true));

  // Lazy-load KOSync Multi-Device history, Last Active Device & Auto Reading Sessions
  const koPanel = $('#detail-kosync-panel');
  const koLast = $('#detail-kosync-last');
  const koBody = $('#detail-kosync-body');
  if (koPanel && koBody) {
    api.bookSyncHistory(book.id)
      .then((hist) => {
        if (!document.body.contains(koPanel) || !hist?.last_device) return;
        koPanel.hidden = false;
        const ago = fmtRelativeAgo(hist.last_synced_at);
        if (koLast) {
          koLast.textContent = `Zuletzt auf ${hist.last_device}${ago ? ` · ${ago}` : ''}`;
        }
        const milestonesHtml = (hist.device_milestones || []).length
          ? `
            <div class="continent-chips" style="margin-top:0;margin-bottom:10px;">
              ${hist.device_milestones.map((m) => `
                <span class="continent-chip">
                  <strong>${Math.round(m.percentage)}%</strong>
                  <span class="meta-label">${esc(m.device)}</span>
                </span>
              `).join('')}
            </div>`
          : '';
        const sessionsHtml = (hist.sessions || []).length
          ? `
            <details open>
              <summary class="meta-label" style="cursor:pointer;font-weight:700;margin-bottom:8px;">
                Lesesessionen (${hist.total_sessions})
              </summary>
              <div class="file-list">
                ${hist.sessions.slice(0, 10).map((s) => `
                  <div class="file-row">
                    <div class="file-row-info">
                      <span class="file-row-name">${esc(fmtDateDe(s.date))} · ${esc(s.start_time)}–${esc(s.end_time)} (${s.duration_minutes} Min.)</span>
                      <span class="meta-label">${esc(s.device)} · ${Math.round(s.start_pct)}% → ${Math.round(s.end_pct)}%${s.pages_delta > 0 ? ` · +${s.pages_delta} S.` : ''}</span>
                    </div>
                  </div>
                `).join('')}
              </div>
            </details>`
          : '<p class="meta-label">Noch keine zusammenhängenden Lesesessionen protokolliert.</p>';
        koBody.innerHTML = milestonesHtml + sessionsHtml;
      })
      .catch(() => {});
  }

  $('#attach-file-input').addEventListener('change', async (e) => {
    const files = [...(e.target.files || [])];
    if (!files.length) return;
    try {
      const res = await api.uploadBooks(files, book.id);
      const okCount = res.filter((r) => r.ok).length;
      const errors = res.filter((r) => !r.ok).map((r) => `${r.filename}: ${r.error}`);
      if (okCount) toast(`${okCount} Datei(en) hinzugefügt.`, 'ok');
      if (errors.length) toast(errors.join(' | '), 'error');
      await refreshLibrary();
      renderBookDetail(book.id);
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  viewRoot.querySelectorAll('[data-del-file]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm('Diese Datei wirklich entfernen? Der Bucheintrag bleibt erhalten.')) return;
      try {
        await api.deleteFile(book.id, btn.dataset.delFile);
        toast('Datei entfernt.', 'ok');
        await refreshLibrary();
        renderBookDetail(book.id);
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  });

  $('#btn-change-cover').addEventListener('click', () => openCoverModal(book));
  $('#btn-edit-meta').addEventListener('click', () => openEditMetaModal(book));
  $('#btn-book-discover-series')?.addEventListener('click', () => openBookSeriesDiscoverModal(book));
  $('#btn-book-assign-series')?.addEventListener('click', () => openSeriesAssignModal(book.series || ''));
  $('#btn-enrich-meta').addEventListener('click', () => openEnrichModal(book));
  viewRoot.querySelectorAll('[data-author]').forEach((btn) => {
    btn.addEventListener('click', () => openAuthorModal(btn.dataset.author));
  });
  $('#btn-find-annas').addEventListener('click', () => openAddModal('annas', {
    targetBookId: book.id,
    initialQuery: [book.title, (book.authors || [])[0]].filter(Boolean).join(' '),
  }));

  $('#btn-delete-book').addEventListener('click', async () => {
    if (!confirm(`„${book.title}“ inklusive aller zugehörigen Dateien endgültig löschen?`)) return;
    try {
      await api.deleteBook(book.id);
      toast('Buch gelöscht.', 'ok');
      await refreshLibrary();
      location.hash = '#/';
    } catch (err) {
      toast(err.message, 'error');
    }
  });
}

// ─── CUSTOM SHELVES MANAGER MODAL ───
function openShelvesModal(onDone = null) {
  openModal('Eigene Regale verwalten', (body) => {
    function draw() {
      body.innerHTML = `
        <form id="shelf-create-form" class="form-grid">
          <div class="field">
            <label for="sh-name">Neues Regal</label>
            <input id="sh-name" class="input" placeholder="z. B. Favoriten, Urlaub 2026 …" maxlength="50" required />
          </div>
          <div class="field" style="justify-content:flex-end;">
            <button type="submit" class="btn btn--primary">Regal anlegen</button>
          </div>
        </form>
        <p class="body-copy">Angepinnte Regale erscheinen direkt oben auf deiner Startseite. „Favoriten“ und „Kindle“ werden beim Anlegen automatisch gepinnt.</p>
        <div class="file-list">
          ${state.shelves.length ? state.shelves.map((s) => `
            <div class="file-row">
              <div class="file-row-info">
                <span class="file-row-name">${esc(s.name)}${s.is_default ? ' <span class="badge badge--nofile" style="margin-left:6px;">Standard</span>' : ''}${s.is_pinned ? ' <span class="badge badge--reading" style="margin-left:6px;">Angepinnt</span>' : ''}</span>
                <span class="meta-label">${s.book_count} ${s.book_count === 1 ? 'Buch' : 'Bücher'}</span>
              </div>
              <div class="file-row-actions">
                <button type="button" class="btn btn--outline btn--sm" data-pin-shelf="${esc(s.id)}" data-pinned="${s.is_pinned ? '1' : '0'}" aria-pressed="${s.is_pinned ? 'true' : 'false'}">${s.is_pinned ? 'Lösen' : 'Anpinnen'}</button>
                ${s.is_default ? '' : `<button type="button" class="btn btn--danger btn--sm" data-del-shelf="${esc(s.id)}">Löschen</button>`}
              </div>
            </div>
          `).join('') : '<p class="body-copy">Noch keine eigenen Regale angelegt.</p>'}
        </div>
      `;

      $('#shelf-create-form', body).addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          await api.createShelf({ name: $('#sh-name', body).value });
          await refreshLibrary();
          toast('Regal angelegt.', 'ok');
          draw();
          if (onDone) onDone();
          else if (!location.hash || location.hash === '#/') renderOverview();
        } catch (err) {
          toast(err.message, 'error');
        }
      });

      body.querySelectorAll('[data-pin-shelf]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const nextPin = btn.dataset.pinned !== '1';
          try {
            await api.pinShelf(btn.dataset.pinShelf, nextPin);
            await refreshLibrary();
            toast(nextPin ? 'Regal angepinnt.' : 'Regal gelöst.', 'ok');
            draw();
            if (onDone) onDone();
            else if (!location.hash || location.hash === '#/') renderOverview();
          } catch (err) {
            toast(err.message, 'error');
          }
        });
      });

      body.querySelectorAll('[data-del-shelf]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          if (!confirm('Dieses Regal entfernen? Die Bücher selbst bleiben erhalten.')) return;
          try {
            await api.deleteShelf(btn.dataset.delShelf);
            if (state.filter.shelf === btn.dataset.delShelf) state.filter.shelf = 'all';
            await refreshLibrary();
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
      body.innerHTML = '<p class="meta-label">Lade Vorschläge …</p>';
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
              <a href="${esc(pubUrl)}" class="btn btn--outline btn--sm">Öffnen <span aria-hidden="true">↗</span></a>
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
                    <span class="meta-label">Von ${esc(s.suggester_name)} · ${esc((s.created_at || '').slice(0, 10))}</span>
                    <div style="display:flex;gap:6px;align-items:center;">
                      <span class="badge" data-sug-score="${esc(s.id)}" hidden></span>
                      ${badge}
                    </div>
                  </div>
                  <div class="result-title" style="font-size:17px;">${esc(s.title)}</div>
                  <div class="result-meta" style="margin-bottom:8px;">
                    ${esc(s.author || 'Unbekannter Autor')}${s.page_count ? ` · ${s.page_count} S.` : ''}${s.isbn13 ? ` · ISBN ${esc(s.isbn13)}` : ''}
                  </div>
                  ${s.message ? `<p class="body-copy" style="margin-bottom:12px;">„${esc(s.message)}“</p>` : ''}
                  <div style="display:flex;flex-wrap:wrap;gap:8px;">
                    ${s.status === 'pending' ? `
                      <button type="button" class="btn btn--primary btn--sm" data-sug-wish="${esc(s.id)}">+ Auf Wunschliste</button>
                      <button type="button" class="btn btn--outline btn--sm" data-sug-phys="${esc(s.id)}">+ Physisch</button>
                      <button type="button" class="btn btn--outline btn--sm" data-sug-dig="${esc(s.id)}">+ Digital</button>
                      <button type="button" class="btn btn--outline btn--sm" data-sug-dismiss="${esc(s.id)}">Verwerfen</button>
                    ` : ''}
                    ${s.accepted_book_id ? `<a href="#/book/${esc(s.accepted_book_id)}" class="btn btn--outline btn--sm" data-close-modal>Zum Buch</a>` : ''}
                    <button type="button" class="btn btn--danger btn--sm" data-sug-del="${esc(s.id)}">Löschen</button>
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

        body.querySelectorAll('[data-close-modal]').forEach((a) => a.addEventListener('click', closeModal));

        async function handleAccept(id, payload, label) {
          try {
            await api.acceptSuggestion(id, payload);
            await refreshLibrary();
            toast(`Vorschlag ${label}.`, 'ok');
            await loadAndDraw();
            if (!location.hash || location.hash === '#/') renderOverview();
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
        body.innerHTML = `<div class="alert-box">${esc(err.message)}</div>`;
      }
    }
    loadAndDraw();
  });
}

function openAuthorModal(authorName) {
  openModal(`Autor: ${authorName}`, (body) => {
    body.innerHTML = '<p class="meta-label">Lade Autorenprofil (Wikipedia) …</p>';
    api.authorInfo(authorName)
      .then((info) => {
        body.innerHTML = `
          <div style="display:flex;flex-wrap:wrap;gap:18px;align-items:flex-start;">
            ${info.image_url ? `<img src="${api.proxyCoverUrl(info.image_url)}" alt="${esc(info.name)}" width="120" height="160" style="width:120px;height:160px;object-fit:cover;border:1px solid var(--line-strong);border-radius:var(--radius-sm);" />` : ''}
            <div style="flex:1 1 260px;display:flex;flex-direction:column;gap:8px;">
              <h3 class="serif-heading" style="font-size:30px;">${esc(info.name)}</h3>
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
                    <span class="meta-label">${esc(statusLabel(b.status))}${b.rating ? ` · ${fmtStars(b.rating)}` : ''}</span>
                  </div>
                  <a href="#/book/${esc(b.id)}" class="btn btn--outline btn--sm" data-close-modal>Öffnen</a>
                </div>
              `).join('')}
            </div>
          </section>
        `;
        body.querySelectorAll('[data-close-modal]').forEach((a) => a.addEventListener('click', closeModal));
      })
      .catch((err) => {
        body.innerHTML = `<div class="alert-box">${esc(err.message)}</div>`;
      });
  });
}

// ─── SURPRISE ME / RANDOM BOOK PICKER (PAKET 6) ───
function openSurpriseModal() {
  openModal('🎲 Überrasch mich: Was lese ich als Nächstes?', (body) => {
    const genres = allGenres();
    const wlId = state.me?.wishlist_shelf_id;

    body.innerHTML = `
      <form id="surprise-form" class="panel" style="margin-bottom:14px;">
        <div class="form-grid" style="margin-bottom:12px;">
          <div class="field">
            <label for="surp-status">Status</label>
            <select id="surp-status" class="select">
              <option value="unread" selected>Ungelesen</option>
              <option value="wishlist">Wunschliste</option>
              <option value="all">Alle Status</option>
            </select>
          </div>
          <div class="field">
            <label for="surp-genre">Genre</label>
            <select id="surp-genre" class="select">
              <option value="all">Alle Genres</option>
              ${genres.map((g) => `<option value="${esc(g)}">${esc(g)}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label for="surp-pages">Max. Seiten</label>
            <select id="surp-pages" class="select">
              <option value="0">Egal</option>
              <option value="250">Bis 250 S. (Kurz)</option>
              <option value="400">Bis 400 S.</option>
              <option value="600">Bis 600 S.</option>
            </select>
          </div>
        </div>
        <label class="checkbox-row" style="margin-bottom:12px;">
          <input type="checkbox" id="surp-owned" checked />
          <span>Nur verfügbare Bücher (im Besitz oder Bücherei)</span>
        </label>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" class="btn btn--primary btn--sm" id="btn-surp-one">🎲 1 Buch ziehen</button>
          <button type="button" class="btn btn--outline btn--sm" id="btn-surp-five">5 zur Auswahl</button>
          <span class="meta-label" id="surp-pool-count" style="align-self:center;"></span>
        </div>
      </form>
      <div id="surprise-results"></div>
    `;

    function getPool() {
      const st = $('#surp-status', body).value;
      const g = $('#surp-genre', body).value;
      const maxP = Number($('#surp-pages', body).value || 0);
      const ownedOnly = $('#surp-owned', body).checked;
      return state.books.filter((b) => {
        if (st === 'unread' && b.status !== 'unread') return false;
        if (st === 'wishlist' && !(wlId && (b.shelf_ids || []).includes(wlId))) return false;
        if (g !== 'all' && !(b.genres || []).includes(g)) return false;
        if (maxP > 0 && b.page_count && b.page_count > maxP) return false;
        if (ownedOnly && st !== 'wishlist' && b.ownership === 'none') return false;
        return true;
      });
    }

    function draw(count) {
      const pool = getPool();
      const countEl = $('#surp-pool-count', body);
      if (countEl) countEl.textContent = `${pool.length} passende Bücher`;
      const host = $('#surprise-results', body);
      if (!pool.length) {
        host.innerHTML = '<p class="body-copy">Keine Bücher passen zu diesen Filtern. Locker einfach einen Filter.</p>';
        return;
      }
      const copy = [...pool];
      for (let i = copy.length - 1; i > 0; i -= 1) {
        const j = Math.floor(Math.random() * (i + 1));
        [copy[i], copy[j]] = [copy[j], copy[i]];
      }
      const picks = copy.slice(0, Math.min(count, copy.length));
      host.innerHTML = `
        <div class="dash-reading-grid">
          ${picks.map((b) => {
            const age = bookAgeLabel(b);
            return `
              <article class="dash-reading-card">
                <a class="dash-reading-thumb" href="#/book/${esc(b.id)}" data-close-surp>
                  ${b.has_cover ? `<img src="${api.coverUrl(b, true)}" alt="" />` : `<div class="cover-fallback" style="font-size:10px;padding:6px;">${esc(b.title.slice(0, 24))}</div>`}
                </a>
                <div class="dash-reading-info">
                  <a class="dash-reading-title" href="#/book/${esc(b.id)}" data-close-surp>${esc(b.title)}</a>
                  <span class="meta-label">${esc((b.authors || []).join(', ') || 'Unbekannt')}${b.page_count ? ` · ${b.page_count} S.` : ''}</span>
                  ${age ? `<span class="meta-label">${esc(age)}</span>` : ''}
                  <div class="dash-reading-actions">
                    <button type="button" class="btn btn--primary btn--sm" data-surp-start="${esc(b.id)}">Jetzt lesen</button>
                    <a href="#/book/${esc(b.id)}" class="btn btn--outline btn--sm" data-close-surp>Öffnen</a>
                  </div>
                </div>
              </article>`;
          }).join('')}
        </div>`;

      host.querySelectorAll('[data-close-surp]').forEach((el) => el.addEventListener('click', closeModal));
      host.querySelectorAll('[data-surp-start]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const bid = btn.dataset.surpStart;
          btn.disabled = true;
          try {
            await api.updateReading(bid, { status: 'reading', started_at: todayIso() });
            await refreshLibrary();
            toast('Lesestatus auf „Am Lesen“ gesetzt.', 'ok');
            closeModal();
            location.hash = `#/book/${bid}`;
          } catch (err) {
            toast(err.message, 'error');
            btn.disabled = false;
          }
        });
      });
    }

    $('#btn-surp-one', body).addEventListener('click', () => draw(1));
    $('#btn-surp-five', body).addEventListener('click', () => draw(5));
    ['#surp-status', '#surp-genre', '#surp-pages', '#surp-owned'].forEach((sel) => {
      $(sel, body)?.addEventListener('change', () => draw(1));
    });
    draw(1);
  });
}

// ─── E-READER DELIVERY & KOREADER PLUGIN MODALS (PAKET 2) ───
async function refreshOpenDeviceRequests() {
  try {
    const me = await api.me();
    state.me = me;
  } catch { /* ignore */ }
}

function openSendToDeviceModal(book) {
  openModal(`An E-Reader senden: ${book.title}`, (body) => {
    body.innerHTML = '<div class="empty-state"><p>Lade E-Reader …</p></div>';
    let selectedFileId = book.files[0]?.id || null;

    async function loadAndRender() {
      let devices = [];
      try {
        devices = await api.listDevices();
      } catch (err) {
        body.innerHTML = `<div class="alert-box">${esc(err.message)}</div>`;
        return;
      }

      body.innerHTML = `
        ${book.files.length > 1 ? `
          <div class="field" style="margin-bottom:14px;">
            <label for="send-file-select">Datei</label>
            <select id="send-file-select" class="select">
              ${book.files.map((f) => `<option value="${esc(f.id)}" ${f.id === selectedFileId ? 'selected' : ''}>${esc(f.original_name)} (${esc(f.format.toUpperCase())} · ${fmtSize(f.file_size)})</option>`).join('')}
            </select>
          </div>
        ` : ''}

        ${devices.length ? `
          <div class="file-list" style="margin-bottom:16px;">
            ${devices.map(({ device, items }) => `
              <div class="file-row">
                <div class="file-row-info">
                  <span class="file-row-name">${esc(device.name)}</span>
                  <span class="meta-label">${device.kind === 'own' ? 'Eigenes Gerät' : 'Fremdgerät / Drop-Box'} · ${items.length} bereit</span>
                </div>
                <div class="file-row-actions">
                  <button type="button" class="btn btn--primary btn--sm" data-send-dev="${esc(device.id)}">Senden</button>
                </div>
              </div>
            `).join('')}
          </div>
        ` : `
          <p class="body-copy" style="margin-bottom:14px;">Noch kein E-Reader eingerichtet. Lege unten ein Gerät an.</p>
        `}

        <form id="quick-dev-form" class="panel" style="display:flex;flex-wrap:wrap;gap:10px;align-items:flex-end;">
          <div class="field" style="flex:1 1 180px;">
            <label for="quick-dev-name">Neuer E-Reader</label>
            <input type="text" id="quick-dev-name" class="input" maxlength="60" placeholder="z. B. Mein Kobo oder Mamas Tolino" required />
          </div>
          <div class="field" style="flex:0 0 160px;">
            <label for="quick-dev-kind">Typ</label>
            <select id="quick-dev-kind" class="select">
              <option value="own">Eigenes Gerät</option>
              <option value="external">Fremdgerät (Drop-Box)</option>
            </select>
          </div>
          <button type="submit" class="btn btn--outline btn--sm">Anlegen &amp; senden</button>
        </form>

        <div class="form-actions" style="margin-top:12px;">
          <button type="button" class="btn btn--outline btn--sm" id="btn-open-all-devices">E-Reader &amp; Plugin verwalten</button>
        </div>
      `;

      $('#send-file-select', body)?.addEventListener('change', (e) => {
        selectedFileId = e.target.value;
      });

      body.querySelectorAll('[data-send-dev]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          btn.disabled = true;
          try {
            await api.sendBookToDevice(btn.dataset.sendDev, {
              book_id: book.id,
              file_id: selectedFileId,
            });
            toast('Für E-Reader bereitgestellt (OPDS & KOReader Plugin).', 'ok');
            closeModal();
          } catch (err) {
            toast(err.message, 'error');
            btn.disabled = false;
          }
        });
      });

      $('#quick-dev-form', body)?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const name = $('#quick-dev-name', body).value.trim();
        const kind = $('#quick-dev-kind', body).value;
        if (!name) return;
        try {
          const created = await api.createDevice({ name, kind, allow_library: kind === 'own' });
          await api.sendBookToDevice(created.device.id, {
            book_id: book.id,
            file_id: selectedFileId,
          });
          toast(`„${name}“ angelegt und Buch bereitgestellt.`, 'ok');
          closeModal();
        } catch (err) {
          toast(err.message, 'error');
        }
      });

      $('#btn-open-all-devices', body)?.addEventListener('click', () => openDevicesModal());
    }

    loadAndRender();
  });
}

function openDevicesModal() {
  openModal('E-Reader, Drop-Box & KOReader Plugin', (body) => {
    body.innerHTML = '<div class="empty-state"><p>Lade E-Reader …</p></div>';

    async function loadAndRender() {
      let devices = [];
      try {
        devices = await api.listDevices();
      } catch (err) {
        body.innerHTML = `<div class="alert-box">${esc(err.message)}</div>`;
        return;
      }

      const openReqs = devices.flatMap(({ device, requests }) =>
        requests.filter((r) => r.status === 'open').map((r) => ({ ...r, deviceName: device.name, deviceId: device.id })),
      );

      body.innerHTML = `
        <section class="panel" style="margin-bottom:14px;">
          <div class="panel-head">
            <h3 class="shelf-title">Neuen E-Reader anlegen</h3>
          </div>
          <p class="body-copy" style="margin-bottom:10px;">
            Fremdgeräte (z. B. Familie) haben eine eigene Drop-Box &amp; OPDS-URL. Hochgeladene Dateien landen <strong>nicht</strong> in deiner Bibliothek.
          </p>
          <form id="create-device-form" style="display:flex;flex-wrap:wrap;gap:10px;align-items:flex-end;">
            <div class="field" style="flex:1 1 200px;">
              <label for="new-dev-name">Gerätename</label>
              <input type="text" id="new-dev-name" class="input" maxlength="60" placeholder="z. B. Mamas Kobo" required />
            </div>
            <div class="field" style="flex:0 0 190px;">
              <label for="new-dev-kind">Profiltyp</label>
              <select id="new-dev-kind" class="select">
                <option value="external">Fremdgerät (Drop-Box)</option>
                <option value="own">Eigenes Gerät</option>
              </select>
            </div>
            <button type="submit" class="btn btn--primary btn--sm">+ Anlegen</button>
          </form>
        </section>

        ${openReqs.length ? `
          <section class="panel" style="margin-bottom:14px;border-left:4px solid var(--red);">
            <div class="panel-head">
              <h3 class="shelf-title">Offene Buchanfragen vom E-Reader</h3>
              <span class="meta-label">${openReqs.length} offen</span>
            </div>
            <div class="file-list">
              ${openReqs.map((r) => `
                <div class="file-row">
                  <div class="file-row-info">
                    <span class="file-row-name">${esc(r.title)}${r.author ? ` · ${esc(r.author)}` : ''}</span>
                    <span class="meta-label">${esc(r.deviceName)}${r.note ? ` · „${esc(r.note)}“` : ''}</span>
                  </div>
                  <div class="file-row-actions">
                    <label class="btn btn--primary btn--sm" for="fulfill-req-${esc(r.id)}">EPUB liefern</label>
                    <input type="file" id="fulfill-req-${esc(r.id)}" data-fulfill-req="${esc(r.id)}" data-fulfill-dev="${esc(r.deviceId)}" data-fulfill-title="${esc(r.title)}" data-fulfill-author="${esc(r.author || '')}" accept=".epub,.mobi,.azw3" hidden />
                    <button type="button" class="btn btn--outline btn--sm" data-dismiss-req="${esc(r.id)}">Erledigt</button>
                  </div>
                </div>
              `).join('')}
            </div>
          </section>
        ` : ''}

        ${devices.length ? devices.map(({ device, opds_path, items, requests }) => {
          const fullOpds = `${location.origin}${opds_path}`;
          return `
            <section class="panel" style="margin-bottom:14px;">
              <div class="panel-head">
                <div>
                  <h3 class="shelf-title">${esc(device.name)}</h3>
                  <span class="meta-label">${device.kind === 'own' ? 'Eigenes Gerät' : 'Fremdgerät / Drop-Box (getrennt von Bibliothek)'}</span>
                </div>
                <div style="display:flex;gap:8px;align-items:center;">
                  <a class="btn btn--primary btn--sm" href="${api.kopluginZipUrl(device.id)}" download="bibliothek.koplugin.zip">KOReader Plugin (.zip)</a>
                  <button type="button" class="icon-btn" data-del-dev="${esc(device.id)}" aria-label="Gerät löschen">✕</button>
                </div>
              </div>

              <div class="file-row" style="margin-bottom:10px;">
                <span class="meta-label">OPDS</span>
                <code class="file-row-name">${esc(fullOpds)}</code>
                <button type="button" class="btn btn--outline btn--sm" data-copy-opds="${esc(fullOpds)}">Kopieren</button>
              </div>

              <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:10px;">
                <label class="btn btn--outline btn--sm" for="dev-upload-${esc(device.id)}">+ E-Book direkt in Drop-Box laden</label>
                <input type="file" id="dev-upload-${esc(device.id)}" data-dev-upload="${esc(device.id)}" accept=".epub,.mobi,.azw3" hidden />
                <span class="meta-label">ohne Eintrag in eigener Bibliothek</span>
              </div>

              ${items.length ? `
                <div class="file-list">
                  ${items.map((it) => `
                    <div class="file-row">
                      <div class="file-row-info">
                        <span class="file-row-name">${esc(it.title)}${it.author ? ` · ${esc(it.author)}` : ''}</span>
                        <span class="meta-label">${esc(it.format.toUpperCase())} · ${fmtSize(it.file_size)} · ${it.downloaded_at ? 'Geladen' : 'Bereit'}</span>
                      </div>
                      <div class="file-row-actions">
                        <button type="button" class="icon-btn" data-del-item="${esc(it.id)}" data-del-item-dev="${esc(device.id)}" aria-label="Aus Warteschlange entfernen">✕</button>
                      </div>
                    </div>
                  `).join('')}
                </div>
              ` : '<p class="meta-label">Noch keine Bücher bereitgestellt.</p>'}

              ${requests.filter((r) => r.status !== 'open').length ? `
                <details style="margin-top:10px;">
                  <summary class="meta-label" style="cursor:pointer;">Erledigte Anfragen (${requests.filter((r) => r.status !== 'open').length})</summary>
                  <div class="file-list" style="margin-top:8px;">
                    ${requests.filter((r) => r.status !== 'open').map((r) => `
                      <div class="file-row">
                        <div class="file-row-info">
                          <span class="file-row-name">${esc(r.title)}</span>
                          <span class="meta-label">${r.status === 'fulfilled' ? 'Geliefert' : 'Erledigt'}</span>
                        </div>
                        <button type="button" class="icon-btn" data-del-req="${esc(r.id)}" aria-label="Anfrage löschen">✕</button>
                      </div>
                    `).join('')}
                  </div>
                </details>
              ` : ''}
            </section>
          `;
        }).join('') : `
          <div class="empty-state">
            <p>Noch keine E-Reader angelegt. Erstelle ein Profil, um Bücher per OPDS oder vorkonfiguriertem KOReader-Plugin auszuliefern.</p>
          </div>
        `}
      `;

      $('#create-device-form', body)?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const name = $('#new-dev-name', body).value.trim();
        const kind = $('#new-dev-kind', body).value;
        if (!name) return;
        try {
          await api.createDevice({ name, kind, allow_library: kind === 'own' });
          toast(`Gerät „${name}“ angelegt.`, 'ok');
          await loadAndRender();
        } catch (err) {
          toast(err.message, 'error');
        }
      });

      body.querySelectorAll('[data-copy-opds]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          try {
            await navigator.clipboard.writeText(btn.dataset.copyOpds);
            toast('Geräte-OPDS-URL kopiert.', 'ok');
          } catch {
            toast(btn.dataset.copyOpds);
          }
        });
      });

      body.querySelectorAll('[data-dev-upload]').forEach((inp) => {
        inp.addEventListener('change', async (e) => {
          const file = e.target.files?.[0];
          if (!file) return;
          toast(`Lade „${file.name}“ in Drop-Box …`);
          try {
            await api.uploadDeviceBook(inp.dataset.devUpload, file);
            toast('E-Book in Drop-Box bereitgestellt.', 'ok');
            await loadAndRender();
          } catch (err) {
            toast(err.message, 'error');
          }
        });
      });

      body.querySelectorAll('[data-fulfill-req]').forEach((inp) => {
        inp.addEventListener('change', async (e) => {
          const file = e.target.files?.[0];
          if (!file) return;
          toast(`Liefere „${inp.dataset.fulfillTitle}“ …`);
          try {
            await api.uploadDeviceBook(inp.dataset.fulfillDev, file, {
              title: inp.dataset.fulfillTitle,
              author: inp.dataset.fulfillAuthor,
              request_id: inp.dataset.fulfillReq,
            });
            toast('Anfrage erfüllt und auf E-Reader bereitgestellt.', 'ok');
            await refreshOpenDeviceRequests();
            await loadAndRender();
          } catch (err) {
            toast(err.message, 'error');
          }
        });
      });

      body.querySelectorAll('[data-dismiss-req]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          try {
            await api.updateDeviceRequest(btn.dataset.dismissReq, 'dismissed');
            await refreshOpenDeviceRequests();
            await loadAndRender();
          } catch (err) {
            toast(err.message, 'error');
          }
        });
      });

      body.querySelectorAll('[data-del-req]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          try {
            await api.deleteDeviceRequest(btn.dataset.delReq);
            await loadAndRender();
          } catch (err) {
            toast(err.message, 'error');
          }
        });
      });

      body.querySelectorAll('[data-del-item]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          try {
            await api.deleteDeviceItem(btn.dataset.delItemDev, btn.dataset.delItem);
            await loadAndRender();
          } catch (err) {
            toast(err.message, 'error');
          }
        });
      });

      body.querySelectorAll('[data-del-dev]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          if (!confirm('Dieses E-Reader-Profil inkl. Drop-Box-Dateien löschen?')) return;
          try {
            await api.deleteDevice(btn.dataset.delDev);
            toast('E-Reader entfernt.', 'ok');
            await refreshOpenDeviceRequests();
            await loadAndRender();
          } catch (err) {
            toast(err.message, 'error');
          }
        });
      });
    }

    loadAndRender();
  });
}

// ─── TOOLS MODAL (PUBLIC PROFILE, BOOKBUDDY+/GOODREADS IMPORT, EXPORT, BOOKDROP, OPDS, KOREADER) ───
function openToolsModal() {
  openModal('Profil, Sync, Import & Export', (body) => {
    const syncToken = state.me?.sync_token || '';
    const opdsUrl = syncToken
      ? `${location.origin}/opds/u/${encodeURIComponent(syncToken)}`
      : `${location.origin}/opds`;
    const koUrl = `${location.origin}/koreader`;
    const pubUrl = `${location.origin}/u/${encodeURIComponent(state.me?.username || '')}`;
    body.innerHTML = `
      <section class="panel">
        <div class="panel-head">
          <h3 class="shelf-title">E-Reader Auslieferung &amp; KOReader Plugin</h3>
          ${(state.me?.open_device_requests || 0) > 0 ? `<span class="badge badge--abandoned">${state.me.open_device_requests} offen</span>` : '<span class="meta-label">Drop-Box &amp; OPDS</span>'}
        </div>
        <p class="body-copy" style="margin-bottom:10px;">
          Eigene oder fremde E-Reader verwalten, E-Books ohne Bibliothekseintrag ausliefern und das vorkonfigurierte <code>bibliothek.koplugin.zip</code> herunterladen.
        </p>
        <button type="button" class="btn btn--primary btn--sm" id="btn-tools-devices">E-Reader verwalten</button>
      </section>

      <section class="panel">
        <div class="panel-head">
          <h3 class="shelf-title">Öffentliche Ansicht &amp; Multi-User</h3>
          <span class="meta-label">${state.me?.active_users || 1} ${(state.me?.active_users || 1) === 1 ? 'aktiver User' : 'aktive User'}</span>
        </div>
        <p class="body-copy" style="margin-bottom:12px;">
          Besucher wählen unter <code>/</code> zuerst explizit einen Benutzer aus (oder öffnen direkt deinen Link) und sehen dann deine freigegebenen Bereiche. Private Bücher bleiben immer verborgen.
        </p>
        <div class="file-row" style="margin-bottom:12px;">
          <code class="file-row-name">${esc(pubUrl)}</code>
          <div class="file-row-actions">
            <button type="button" class="btn btn--outline btn--sm" id="btn-copy-pub">Kopieren</button>
            <a href="${esc(pubUrl)}" class="btn btn--outline btn--sm">Öffnen <span aria-hidden="true">↗</span></a>
          </div>
        </div>
        <form id="profile-settings-form" style="display:flex;flex-direction:column;gap:12px;">
          <div class="field">
            <label for="prof-display-name">Öffentlicher Anzeigename</label>
            <input type="text" id="prof-display-name" class="input" maxlength="60" value="${esc(state.me?.display_name || '')}" placeholder="${esc(state.me?.username || '')}" />
          </div>
          <label class="checkbox-row">
            <input type="checkbox" id="prof-public" ${state.me?.public_profile !== false ? 'checked' : ''} />
            <span>Öffentliche Bibliothek freigeben (deaktiviert = Bibliothek privat)</span>
          </label>
          <label class="checkbox-row">
            <input type="checkbox" id="prof-public-wishlist" ${state.me?.public_wishlist !== false ? 'checked' : ''} />
            <span>Wunschliste öffentlich anzeigen (auch bei privater Bibliothek eigenständig einstellbar, inkl. Priorität 1–10 &amp; Thalia-Link)</span>
          </label>
          <label class="checkbox-row">
            <input type="checkbox" id="prof-suggestions" ${state.me?.accept_suggestions !== false ? 'checked' : ''} />
            <span>Buchvorschläge von Besuchern annehmen</span>
          </label>
          <p class="meta-label" id="prof-visibility-summary" style="margin-top:-4px;"></p>
          <div class="form-actions" style="justify-content:flex-start;">
            <button type="submit" class="btn btn--primary btn--sm">Profil speichern</button>
            <button type="button" class="btn btn--outline btn--sm" id="btn-clear-wl-res" title="Setzt alle anonymen Geschenk-Reservierungen deiner Wunschliste zurück (z. B. nach Geburtstag oder Weihnachten)">Geschenk-Reservierungen zurücksetzen</button>
          </div>
        </form>
      </section>

      <section class="panel">
        <div class="panel-head">
          <h3 class="shelf-title">Persönlicher OPDS 1.2 Katalog</h3>
          <span class="meta-label">User-basiert</span>
        </div>
        <p class="body-copy" style="margin-bottom:10px;">
          Persönliche OPDS-URL für KOReader, Panels oder Moon+ Reader inkl. <strong>Aktuell am Lesen</strong> und <strong>Als Nächstes</strong>:
        </p>
        <div class="file-row" style="margin-bottom:10px;">
          <code class="file-row-name" id="tools-opds-url">${esc(opdsUrl)}</code>
          <div class="file-row-actions">
            <button type="button" class="btn btn--outline btn--sm" id="btn-copy-opds">Kopieren</button>
            <a href="${esc(opdsUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn--outline btn--sm" id="link-open-opds">Öffnen <span aria-hidden="true">↗</span></a>
          </div>
        </div>
        <button type="button" class="btn btn--outline btn--sm" id="btn-rotate-sync-token">Sync-Token neu generieren</button>
      </section>

      <section class="panel">
        <div class="panel-head">
          <h3 class="shelf-title">KOReader Progress Sync (KOSync)</h3>
          <span class="meta-label">Aktiv (${esc(state.me?.username || '')})</span>
        </div>
        <p class="body-copy" style="margin-bottom:10px;">
          User-basierter Fortschrittssync. Trage in KOReader unter <em>Progress Sync → Custom sync server</em> ein:
        </p>
        <div class="file-row" style="margin-bottom:8px;">
          <span class="meta-label">Server</span>
          <code class="file-row-name">${esc(koUrl)}</code>
          <button type="button" class="btn btn--outline btn--sm" id="btn-copy-ko">Kopieren</button>
        </div>
        <div class="file-row">
          <span class="meta-label">User / Key</span>
          <code class="file-row-name" id="tools-ko-key">${esc(state.me?.username || '')} · ${esc(syncToken || '–')}</code>
          <button type="button" class="btn btn--outline btn--sm" id="btn-copy-ko-key">Key kopieren</button>
        </div>
      </section>

      <section class="panel">
        <div class="panel-head">
          <h3 class="shelf-title">Buchcover automatisch nachladen &amp; bereinigen</h3>
          <span class="meta-label">${state.books.filter((b) => !b.has_cover).length} ohne Cover</span>
        </div>
        <p class="body-copy" style="margin-bottom:12px;">
          Entfernt automatisch fehlerhafte „image not available“-Platzhalter und lädt fehlende Cover über <strong>DNB / VLB</strong>, <strong>Goodreads</strong>, <strong>Apple Books</strong> und <strong>OpenLibrary</strong> nach.
        </p>
        <button type="button" class="btn btn--primary btn--sm" id="btn-backfill-covers">Cover prüfen &amp; nachladen</button>
        <div id="backfill-result" style="margin-top:10px;"></div>
      </section>

      <section class="panel">
        <div class="panel-head">
          <h3 class="shelf-title">BookDrop / Inbox-Ordner</h3>
          <span class="meta-label">${state.me?.features?.inbox_watch ? 'Auto-Watch aktiv' : 'Manuell'}</span>
        </div>
        <p class="body-copy" style="margin-bottom:12px;">
          Lege <code>.epub</code>-, <code>.mobi</code>- oder <code>.azw3</code>-Dateien direkt in <code>/data/inbox</code> (Docker-Volume) ab und importiere sie automatisch.
        </p>
        <button type="button" class="btn btn--primary btn--sm" id="btn-scan-inbox">Inbox jetzt scannen</button>
        <div id="inbox-result" style="margin-top:10px;"></div>
      </section>

      <section class="panel">
        <div class="panel-head">
          <h3 class="shelf-title">BookBuddy+ &amp; Goodreads CSV-Import</h3>
          <span class="meta-label">Auto-Erkennung (DE &amp; EN)</span>
        </div>
        <p class="body-copy" style="margin-bottom:10px;">
          In <strong>BookBuddy+</strong>: <em>Einstellungen → Exportieren → CSV</em> (alle Felder einschließen) und die Datei hier hochladen. Übernimmt Titel, Autoren, ISBN, Seitenzahlen, Serie/Band, Lesestatus, Halb-Sterne-Bewertung, Start-/Enddatum, aktuelle Seite, Notizen, Kategorien/Tags/Favoriten/Wunschliste als Regale und lädt fehlende Cover automatisch nach. Funktioniert ebenso für Goodreads-CSVs.
        </p>
        <form id="gr-form" style="display:flex;flex-wrap:wrap;gap:10px;align-items:flex-end;">
          <div class="field" style="flex:1 1 240px;">
            <label for="gr-file">CSV-Datei (BookBuddy+ / Goodreads)</label>
            <input type="file" id="gr-file" accept=".csv,text/csv" class="input" required />
          </div>
          <button type="submit" class="btn btn--primary btn--sm">CSV importieren</button>
        </form>
        <div id="gr-result" style="margin-top:10px;"></div>
      </section>

      <section class="panel">
        <div class="panel-head">
          <h3 class="shelf-title">Export &amp; Backup</h3>
        </div>
        <p class="body-copy" style="margin-bottom:10px;">
          Exportiere deine Bibliothek im nativen <strong>BookBuddy+-CSV-Format</strong> (direkt über <em>BookBuddy+ → Einstellungen → Importieren</em> einlesbar) oder als allgemeines Backup.
        </p>
        <div style="display:flex;flex-wrap:wrap;gap:10px;">
          <a href="/api/export/bookbuddy.csv" class="btn btn--primary btn--sm">Für BookBuddy+ (CSV)</a>
          <a href="/api/export/csv" class="btn btn--outline btn--sm">Bibliothek als CSV</a>
          <a href="/api/export/json" download="bibliothek-export.json" class="btn btn--outline btn--sm">Bibliothek als JSON</a>
        </div>
      </section>
    `;

    function syncVisibilitySummary() {
      const el = $('#prof-visibility-summary', body);
      if (!el) return;
      const libPub = $('#prof-public', body).checked;
      const wlPub = $('#prof-public-wishlist', body).checked;
      const sugPub = $('#prof-suggestions', body).checked;
      el.textContent = `Aktuelle Sichtbarkeit: Bibliothek ${libPub ? 'Öffentlich' : 'Privat'} · Wunschliste ${wlPub ? 'Öffentlich' : 'Privat'} · Buchvorschläge ${sugPub ? 'Aktiv' : 'Aus'}`;
    }
    $('#btn-tools-devices', body)?.addEventListener('click', () => openDevicesModal());
    syncVisibilitySummary();
    ['#prof-public', '#prof-public-wishlist', '#prof-suggestions'].forEach((sel) => {
      $(sel, body)?.addEventListener('change', syncVisibilitySummary);
    });

    $('#btn-copy-pub', body).addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(pubUrl);
        toast('Öffentliche Bibliotheks-Adresse kopiert.', 'ok');
      } catch {
        toast(pubUrl);
      }
    });
    $('#btn-clear-wl-res', body)?.addEventListener('click', async () => {
      if (!confirm('Alle anonymen Geschenk-Reservierungen deiner öffentlichen Wunschliste zurücksetzen?')) return;
      try {
        await api.clearWishlistReservations();
        toast('Wunschlisten-Reservierungen wurden zurückgesetzt.', 'ok');
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    $('#profile-settings-form', body).addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = e.target.querySelector('button[type="submit"]');
      if (btn) btn.disabled = true;
      try {
        const updated = await api.updateMySettings({
          display_name: $('#prof-display-name', body).value.trim() || null,
          public_profile: $('#prof-public', body).checked,
          public_wishlist: $('#prof-public-wishlist', body).checked,
          accept_suggestions: $('#prof-suggestions', body).checked,
        });
        if (state.me) {
          state.me.display_name = updated.display_name;
          state.me.public_profile = updated.public_profile;
          state.me.public_wishlist = updated.public_wishlist;
          state.me.accept_suggestions = updated.accept_suggestions;
        }
        const newLabel = updated.display_name || state.me?.username || '';
        const pill = $('#user-pill');
        if (pill) pill.textContent = newLabel;
        const pillMob = $('#user-pill-mob');
        if (pillMob) pillMob.textContent = newLabel;
        if (!location.hash || location.hash === '#/') renderOverview();
        toast('Öffentliche Profileinstellungen gespeichert.', 'ok');
      } catch (err) {
        toast(err.message, 'error');
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    $('#btn-backfill-covers', body)?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      const out = $('#backfill-result', body);
      out.innerHTML = '<p class="meta-label">Prüfe bestehende Cover und starte Nachladen …</p>';
      try {
        const res = await api.backfillCovers();
        const cleanedTxt = res.cleaned_placeholders > 0
          ? `${res.cleaned_placeholders} Platzhalter-Cover entfernt · `
          : '';
        if (res.queued > 0) {
          out.innerHTML = `<p class="meta-label">${cleanedTxt}${res.queued} ${res.queued === 1 ? 'Buch wird' : 'Bücher werden'} im Hintergrund nachgeladen. Die Übersicht aktualisiert sich automatisch.</p>`;
          toast(`Cover-Suche für ${res.queued} Bücher gestartet.`, 'ok');
          setTimeout(async () => {
            try {
              await refreshLibrary();
              if (!location.hash || location.hash === '#/') renderOverview();
            } catch {}
          }, 5000);
        } else {
          out.innerHTML = '<p class="meta-label">Alle Bücher haben bereits gültige Cover.</p>';
        }
      } catch (err) {
        out.innerHTML = `<div class="alert-box">${esc(err.message)}</div>`;
        btn.disabled = false;
      }
    });

    $('#btn-copy-opds', body).addEventListener('click', async () => {
      const cur = $('#tools-opds-url', body)?.textContent || opdsUrl;
      try {
        await navigator.clipboard.writeText(cur);
        toast('OPDS-Adresse kopiert.', 'ok');
      } catch {
        toast(cur);
      }
    });

    $('#btn-copy-ko', body).addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(koUrl);
        toast('KOReader-Sync-URL kopiert.', 'ok');
      } catch {
        toast(koUrl);
      }
    });

    $('#btn-copy-ko-key', body)?.addEventListener('click', async () => {
      const tok = state.me?.sync_token || '';
      if (!tok) return;
      try {
        await navigator.clipboard.writeText(tok);
        toast('Persönlicher Sync-Key kopiert.', 'ok');
      } catch {
        toast(tok);
      }
    });

    $('#btn-rotate-sync-token', body)?.addEventListener('click', async (e) => {
      if (!confirm('Neuen Sync-Token generieren? Bestehende OPDS- und KOReader-Verbindungen dieses Accounts müssen dann aktualisiert werden.')) return;
      const btn = e.currentTarget;
      btn.disabled = true;
      try {
        const res = await api.rotateSyncToken();
        if (state.me && res?.sync_token) {
          state.me.sync_token = res.sync_token;
          const nextOpds = `${location.origin}/opds/u/${encodeURIComponent(res.sync_token)}`;
          const urlEl = $('#tools-opds-url', body);
          if (urlEl) urlEl.textContent = nextOpds;
          const linkEl = $('#link-open-opds', body);
          if (linkEl) linkEl.setAttribute('href', nextOpds);
          const keyEl = $('#tools-ko-key', body);
          if (keyEl) keyEl.textContent = `${state.me.username || ''} · ${res.sync_token}`;
        }
        toast('Neuer Sync-Token erstellt.', 'ok');
      } catch (err) {
        toast(err.message, 'error');
      } finally {
        btn.disabled = false;
      }
    });

    $('#btn-scan-inbox', body).addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      try {
        const rep = await api.scanInbox();
        $('#inbox-result', body).innerHTML = `<p class="meta-label">Geprüft: ${rep.scanned} · Importiert: ${rep.imported} · Duplikate: ${rep.duplicates}${rep.failed.length ? ` · Fehler: ${rep.failed.length}` : ''}</p>`;
        if (rep.imported > 0) {
          await refreshLibrary();
          if (!location.hash || location.hash === '#/') renderOverview();
          toast(`${rep.imported} Buch/Bücher aus der Inbox importiert.`, 'ok');
        }
      } catch (err) {
        toast(err.message, 'error');
      } finally {
        btn.disabled = false;
      }
    });

    $('#gr-form', body).addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = $('#gr-file', body).files?.[0];
      if (!f) return;
      const out = $('#gr-result', body);
      out.innerHTML = '<p class="meta-label">Importiere CSV …</p>';
      try {
        const rep = await api.importCsv(f);
        const fmtLabels = {
          bookbuddy: 'BookBuddy+',
          goodreads: 'Goodreads',
          library: 'Bibliothek-CSV',
          generic: 'CSV',
        };
        const fmt = fmtLabels[rep.format_detected] || rep.format_detected;
        const extras = [];
        if (rep.shelves_created > 0) extras.push(`Neue Regale: ${rep.shelves_created}`);
        if (rep.covers_queued > 0) extras.push(`Cover werden geladen: ${rep.covers_queued}`);
        out.innerHTML = `<p class="meta-label">Format: ${esc(fmt)} · Neu: ${rep.imported} · Aktualisiert: ${rep.updated} · Übersprungen: ${rep.skipped}${extras.length ? ` · ${extras.join(' · ')}` : ''}</p>`;
        await refreshLibrary();
        if (!location.hash || location.hash === '#/') renderOverview();
        toast(`${fmt}-Import abgeschlossen (${rep.imported} neu, ${rep.updated} aktualisiert).`, 'ok');
        if (rep.covers_queued > 0) {
          setTimeout(async () => {
            try {
              await refreshLibrary();
              if (!location.hash || location.hash === '#/') renderOverview();
            } catch { /* ignore background refresh */ }
          }, 3500);
        }
      } catch (err) {
        out.innerHTML = `<div class="alert-box">${esc(err.message)}</div>`;
      }
    });
  });
}

// ─── READING GOAL MODAL (MULTI-GOALS: BOOKS, PAGES, AUTHORS, GENRES, CONTINENTS) ───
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
          <button type="submit" class="btn btn--primary">Ziele speichern</button>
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

// ─── COVER CHANGER MODAL (WEB SEARCH, UPLOAD, URL, REMOVE) ───
function openCoverModal(book) {
  openModal('Cover ändern', (body) => {
    body.innerHTML = `
      <div class="modal-tabs" role="tablist" aria-label="Cover-Quelle">
        <button type="button" role="tab" class="modal-tab" data-ctab="web" aria-selected="true">Web-Suche</button>
        <button type="button" role="tab" class="modal-tab" data-ctab="upload" aria-selected="false">Bild hochladen</button>
        <button type="button" role="tab" class="modal-tab" data-ctab="url" aria-selected="false">Bild-URL</button>
      </div>
      <div id="cover-tab-panel" role="tabpanel"></div>
      ${book.has_cover ? '<div class="form-actions"><button type="button" class="btn btn--danger btn--sm" id="btn-rm-cover">Aktuelles Cover entfernen</button></div>' : ''}
    `;

    const panel = $('#cover-tab-panel', body);

    function showTab(tab) {
      body.querySelectorAll('[data-ctab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.ctab === tab)));
      if (tab === 'web') {
        panel.innerHTML = `
          <form id="cover-search-form" class="form-grid" style="margin-bottom:16px;">
            <div class="field">
              <label for="cs-q">Titel / Suchbegriff</label>
              <input id="cs-q" class="input" value="${esc(book.title)}" required />
            </div>
            <div class="field">
              <label for="cs-author">Autor (optional)</label>
              <input id="cs-author" class="input" value="${esc((book.authors || [])[0] || '')}" />
            </div>
            <div class="field" style="justify-content:flex-end;">
              <button type="submit" class="btn btn--primary">Cover suchen</button>
            </div>
          </form>
          <div id="cover-results"><p class="meta-label">Suche nach Covern …</p></div>
        `;
        async function runSearch() {
          const resBox = $('#cover-results', panel);
          resBox.innerHTML = '<p class="meta-label">Suche läuft (Goodreads, Apple Books, Hardcover, Google Books, OpenLibrary) …</p>';
          try {
            const list = await api.searchCovers({
              q: $('#cs-q', panel).value,
              author: $('#cs-author', panel).value,
              isbn: book.isbn13 || '',
            });
            if (!list.length) {
              resBox.innerHTML = '<p class="body-copy">Keine Cover gefunden. Passe den Suchbegriff an oder lade ein eigenes Bild hoch.</p>';
              return;
            }
            resBox.innerHTML = `
              <div class="cover-picker-grid">
                ${list.map((c, idx) => `
                  <button type="button" class="cover-option" data-cidx="${idx}">
                    <img src="${api.proxyCoverUrl(c.thumb_url)}" alt="${esc(c.title)}" loading="lazy" width="240" height="360" />
                    <span>${esc(c.source)}</span>
                  </button>
                `).join('')}
              </div>`;
            resBox.querySelectorAll('[data-cidx]').forEach((btn) => {
              btn.addEventListener('click', async () => {
                const chosen = list[Number(btn.dataset.cidx)];
                btn.disabled = true;
                try {
                  await api.setCoverUrl(book.id, chosen.url);
                  toast('Cover übernommen.', 'ok');
                  closeModal();
                  await refreshLibrary();
                  renderBookDetail(book.id);
                } catch (err) {
                  btn.disabled = false;
                  toast(err.message, 'error');
                }
              });
            });
          } catch (err) {
            resBox.innerHTML = `<div class="alert-box">${esc(err.message)}</div>`;
          }
        }
        $('#cover-search-form', panel).addEventListener('submit', (e) => { e.preventDefault(); runSearch(); });
        runSearch();
      } else if (tab === 'upload') {
        panel.innerHTML = `
          <form id="cover-upload-form" class="field">
            <label for="cu-file">Bilddatei (JPEG, PNG, WebP)</label>
            <input type="file" id="cu-file" accept="image/*" class="input" required />
            <div class="form-actions"><button type="submit" class="btn btn--primary">Cover hochladen</button></div>
          </form>`;
        $('#cover-upload-form', panel).addEventListener('submit', async (e) => {
          e.preventDefault();
          const file = $('#cu-file', panel).files?.[0];
          if (!file) return;
          try {
            await api.uploadCover(book.id, file);
            toast('Cover hochgeladen.', 'ok');
            closeModal();
            await refreshLibrary();
            renderBookDetail(book.id);
          } catch (err) {
            toast(err.message, 'error');
          }
        });
      } else if (tab === 'url') {
        panel.innerHTML = `
          <form id="cover-url-form" class="field">
            <label for="curl-input">Direkte Bild-URL</label>
            <input type="url" id="curl-input" class="input" placeholder="https://…" required />
            <div class="form-actions"><button type="submit" class="btn btn--primary">Cover laden</button></div>
          </form>`;
        $('#cover-url-form', panel).addEventListener('submit', async (e) => {
          e.preventDefault();
          try {
            await api.setCoverUrl(book.id, $('#curl-input', panel).value);
            toast('Cover gespeichert.', 'ok');
            closeModal();
            await refreshLibrary();
            renderBookDetail(book.id);
          } catch (err) {
            toast(err.message, 'error');
          }
        });
      }
    }

    body.querySelectorAll('[data-ctab]').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.ctab)));
    wireTablistKeys(body, '[data-ctab]', (b) => showTab(b.dataset.ctab));
    $('#btn-rm-cover', body)?.addEventListener('click', async () => {
      try {
        await api.deleteCover(book.id);
        toast('Cover entfernt.', 'ok');
        closeModal();
        await refreshLibrary();
        renderBookDetail(book.id);
      } catch (err) {
        toast(err.message, 'error');
      }
    });
    showTab('web');
  });
}

// ─── EDIT METADATA MODAL ───
function openEditMetaModal(book) {
  openModal('Metadaten bearbeiten', (body) => {
    body.innerHTML = renderBookFormHtml(book, 'Änderungen speichern');
    $('#book-meta-form', body).addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const payload = readBookForm(e.target);
        await api.updateBook(book.id, payload);
        toast('Metadaten gespeichert.', 'ok');
        closeModal();
        await refreshLibrary();
        renderBookDetail(book.id);
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  });
}

// ─── ENRICH EXISTING BOOK FROM GOOGLE BOOKS / DNB / OPENLIBRARY ───
function openEnrichModal(book) {
  openModal('Metadaten abgleichen (Google · DNB · OpenLibrary)', (body) => {
    body.innerHTML = `
      <form id="enrich-form" class="form-grid">
        <div class="field"><label for="en-title">Titel</label><input id="en-title" class="input" value="${esc(book.title)}" /></div>
        <div class="field"><label for="en-author">Autor</label><input id="en-author" class="input" value="${esc((book.authors || [])[0] || '')}" /></div>
        <div class="field"><label for="en-isbn">ISBN</label><input id="en-isbn" class="input" value="${esc(book.isbn13 || '')}" /></div>
        <div class="field" style="justify-content:flex-end;"><button type="submit" class="btn btn--primary">Suchen</button></div>
      </form>
      <div id="enrich-results" class="result-list"><p class="meta-label">Suche läuft …</p></div>
    `;
    async function run() {
      const box = $('#enrich-results', body);
      box.innerHTML = '<p class="meta-label">Abfrage läuft …</p>';
      try {
        const list = await api.searchMetadata({
          title: $('#en-title', body).value,
          author: $('#en-author', body).value,
          isbn: $('#en-isbn', body).value,
        });
        if (!list.length) {
          box.innerHTML = '<p class="body-copy">Keine Treffer gefunden.</p>';
          return;
        }
        box.innerHTML = list.map((c, idx) => renderMetaResultCard(c, idx, 'Übernehmen', false)).join('');
        box.querySelectorAll('[data-midx]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const c = list[Number(btn.dataset.midx)];
            try {
              await api.updateBook(book.id, {
                title: c.title || book.title,
                subtitle: c.subtitle || book.subtitle,
                authors: c.authors.length ? c.authors : book.authors,
                isbn13: c.isbn13 || book.isbn13,
                isbn10: c.isbn10 || book.isbn10,
                publisher: c.publisher || book.publisher,
                published_date: c.published_date || book.published_date,
                language: c.language || book.language,
                description: c.description || book.description,
                page_count: c.page_count || book.page_count,
                page_count_source: c.page_count ? 'metadata' : book.page_count_source,
                series: book.series,
                series_index: book.series_index,
                genres: c.genres.length ? c.genres : book.genres,
              });
              if (!book.has_cover && c.cover_url) {
                try { await api.setCoverUrl(book.id, c.cover_url); } catch {}
              }
              toast('Metadaten übernommen.', 'ok');
              closeModal();
              await refreshLibrary();
              renderBookDetail(book.id);
            } catch (err) {
              toast(err.message, 'error');
            }
          });
        });
      } catch (err) {
        box.innerHTML = `<div class="alert-box">${esc(err.message)}</div>`;
      }
    }
    $('#enrich-form', body).addEventListener('submit', (e) => { e.preventDefault(); run(); });
    run();
  });
}

// ─── ADD / UPLOAD / SCAN / SEARCH MODAL ───
function openAddModal(initialTab = 'upload', opts = {}) {
  openModal(opts.targetBookId ? 'Datei für Buch suchen' : 'Buch hinzufügen', (body) => {
    const tabs = opts.targetBookId
      ? [['annas', "Anna's Archive"], ['upload', 'Datei hochladen']]
      : [
          ['upload', 'Dateien hochladen'],
          ['scan', 'ISBN scannen'],
          ['search', 'Google / DNB / Hardcover'],
          ['gutenberg', 'Gutenberg (Gratis-EPUB)'],
          ['annas', "Anna's Archive"],
          ['manual', 'Manuell anlegen'],
        ];

    body.innerHTML = `
      <div class="modal-tabs" role="tablist" aria-label="Hinzufügen-Modus">
        ${tabs.map(([id, lbl]) => `<button type="button" role="tab" class="modal-tab" data-atab="${id}" aria-selected="${id === initialTab}">${lbl}</button>`).join('')}
      </div>
      <div id="add-tab-panel" role="tabpanel"></div>
    `;

    const panel = $('#add-tab-panel', body);

    function showTab(tab) {
      if (state.activeScanner) {
        state.activeScanner.stop();
        state.activeScanner = null;
      }
      body.querySelectorAll('[data-atab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.atab === tab)));

      if (tab === 'upload') renderUploadTab(panel, opts.targetBookId || null);
      else if (tab === 'scan') renderScanTab(panel);
      else if (tab === 'search') renderMetaSearchTab(panel, opts);
      else if (tab === 'gutenberg') renderGutenbergTab(panel);
      else if (tab === 'annas') renderAnnasTab(panel, opts);
      else if (tab === 'manual') renderManualTab(panel);
    }

    body.querySelectorAll('[data-atab]').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.atab)));
    wireTablistKeys(body, '[data-atab]', (b) => showTab(b.dataset.atab));
    showTab(initialTab);
  });
}

function renderUploadTab(panel, targetBookId) {
  panel.innerHTML = `
    <div class="dropzone" id="modal-dropzone">
      <p class="serif-heading">${targetBookId ? 'E-Book hier ablegen' : 'E-Books oder Kindle-ZIP ablegen'}</p>
      <p class="body-copy">${targetBookId
        ? 'Unterstützt .epub-, .mobi- und .azw3-Dateien (auch ohne Dateiendung per Inhalterkennung). Die Datei wird direkt an dieses Buch angehängt.'
        : 'Unterstützt .epub-, .mobi-, .azw3-Dateien (auch ohne Dateiendung) sowie gezippte Ordner (.zip). Bei fehlerhaften oder unpassenden Dateien wird der Rest trotzdem automatisch weiterverarbeitet.'}</p>
      <label class="btn btn--primary" for="modal-file-input">${targetBookId ? 'Datei auswählen' : 'Dateien oder .zip auswählen'}</label>
      <input type="file" id="modal-file-input" multiple hidden />
    </div>
    <div id="upload-results" class="result-list"></div>
  `;

  async function doUpload(files) {
    if (!files.length) return;
    const out = $('#upload-results', panel);
    out.innerHTML = `<p class="meta-label">Starte Upload von ${files.length} Datei(en) …</p>`;
    try {
      const results = await api.uploadBooks(files, targetBookId, ({ current, total, filename }) => {
        out.innerHTML = `<p class="meta-label">Verarbeite Datei ${current} von ${total}: ${esc(filename)} …</p>`;
      });
      const okCount = results.filter((r) => r.ok).length;
      const errCount = results.length - okCount;
      const summaryHtml = (results.length > 1 || errCount > 0)
        ? `<div class="panel" style="padding:12px 14px;"><p class="meta-label">Import abgeschlossen: ${okCount} importiert${errCount ? ` · ${errCount} übersprungen/Fehler (Rest fortgeführt)` : ''}</p></div>`
        : '';
      out.innerHTML = summaryHtml + results.map((r) => {
        if (r.ok && r.outcome) {
          const b = r.outcome.book;
          return `
            <div class="file-row">
              <div class="file-row-info">
                <span class="file-row-name">${esc(b.title)}</span>
                <span class="meta-label">${esc(r.filename)} · ${esc(r.outcome.format)} · ${r.outcome.attached_to_existing ? 'an bestehendes Buch angehängt' : 'neu angelegt'}</span>
              </div>
              <a href="#/book/${esc(b.id)}" class="btn btn--outline btn--sm" data-close-modal>Öffnen</a>
            </div>`;
        }
        return `
          <div class="alert-box">
            <strong>${esc(r.filename)}</strong>
            <span>${esc(r.error)}</span>
            ${r.existing_id ? `<a href="#/book/${esc(r.existing_id)}" class="btn btn--outline btn--sm" data-close-modal style="align-self:flex-start;">Bestehendes Buch öffnen</a>` : ''}
          </div>`;
      }).join('');
      out.querySelectorAll('[data-close-modal]').forEach((a) => a.addEventListener('click', closeModal));
      await refreshLibrary();
      if (targetBookId) renderBookDetail(targetBookId);
      else if (location.hash === '' || location.hash === '#/') renderOverview();
    } catch (err) {
      out.innerHTML = `<div class="alert-box">${esc(err.message)}</div>`;
    }
  }

  const dz = $('#modal-dropzone', panel);
  dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('is-over'); });
  dz.addEventListener('dragleave', () => dz.classList.remove('is-over'));
  dz.addEventListener('drop', (e) => {
    e.preventDefault();
    e.stopPropagation();
    dz.classList.remove('is-over');
    const ov = $('#drop-overlay');
    if (ov) ov.hidden = true;
    doUpload([...(e.dataTransfer?.files || [])]);
  });
  $('#modal-file-input', panel).addEventListener('change', (e) => doUpload([...(e.target.files || [])]));
}

function renderScanTab(panel) {
  panel.innerHTML = `
    <div class="scanner-box">
      <video id="scan-video" playsinline muted></video>
      <div class="scanner-reticle" aria-hidden="true"></div>
    </div>
    <p class="body-copy" id="scan-status" style="text-align:center;">Starte Kamera …</p>
    <div style="display:flex;flex-wrap:wrap;justify-content:center;gap:10px;">
      <button type="button" class="btn btn--outline btn--sm" id="btn-restart-cam">Kamera neu starten</button>
      <label class="btn btn--outline btn--sm" for="scan-photo-input">Foto vom Barcode aufnehmen</label>
      <input type="file" id="scan-photo-input" accept="image/*" capture="environment" hidden />
    </div>
    <form id="manual-isbn-form" class="form-grid" style="margin-top:8px;">
      <div class="field">
        <label for="scan-isbn-input">Oder ISBN direkt eingeben</label>
        <input id="scan-isbn-input" class="input" placeholder="978-3-…" inputmode="numeric" />
      </div>
      <div class="field" style="justify-content:flex-end;">
        <button type="submit" class="btn btn--primary">ISBN nachschlagen</button>
      </div>
    </form>
    <div id="scan-results" class="result-list"></div>
  `;

  const videoEl = $('#scan-video', panel);
  const statusEl = $('#scan-status', panel);
  const isbnInput = $('#scan-isbn-input', panel);
  const resultsEl = $('#scan-results', panel);

  async function lookup(code) {
    isbnInput.value = code;
    resultsEl.innerHTML = `<p class="meta-label">Suche Metadaten für ISBN ${esc(code)} (Google Books, DNB, OpenLibrary) …</p>`;
    try {
      const list = await api.lookupIsbn(code);
      renderCandidateAdder(resultsEl, list);
    } catch (err) {
      resultsEl.innerHTML = `<div class="alert-box">${esc(err.message)}</div>`;
    }
  }

  state.activeScanner = createScanner({ videoEl, statusEl, onDetected: lookup });
  state.activeScanner.start();

  $('#btn-restart-cam', panel).addEventListener('click', () => state.activeScanner?.start());
  $('#scan-photo-input', panel).addEventListener('change', (e) => {
    const f = e.target.files?.[0];
    if (f) state.activeScanner?.scanPhotoFile(f);
  });
  $('#manual-isbn-form', panel).addEventListener('submit', (e) => {
    e.preventDefault();
    if (isbnInput.value.trim()) lookup(isbnInput.value.trim());
  });
}

function renderMetaSearchTab(panel, opts = {}) {
  panel.innerHTML = `
    <form id="meta-search-form" class="form-grid">
      <div class="field"><label for="ms-q">Freitext</label><input id="ms-q" class="input" value="${esc(opts.initialIsbn ? '' : (opts.initialSearch || ''))}" placeholder="Titel, Stichwort …" /></div>
      <div class="field"><label for="ms-title">Titel (intitle)</label><input id="ms-title" class="input" placeholder="Exakter Titel" /></div>
      <div class="field"><label for="ms-author">Autor (inauthor)</label><input id="ms-author" class="input" placeholder="Nachname" /></div>
      <div class="field"><label for="ms-isbn">ISBN</label><input id="ms-isbn" class="input" value="${esc(opts.initialIsbn || '')}" placeholder="978…" /></div>
      <div class="field">
        <label for="ms-lang">Sprache</label>
        <select id="ms-lang" class="select" style="width:100%;">
          <option value="">Alle Sprachen</option>
          <option value="de">Deutsch (+ DNB)</option>
          <option value="en">Englisch</option>
          <option value="fr">Französisch</option>
        </select>
      </div>
      <div class="field" style="justify-content:flex-end;">
        <button type="submit" class="btn btn--primary">Suchen</button>
      </div>
    </form>
    <div id="meta-search-results" class="result-list"></div>
  `;

  async function runSearch() {
    const box = $('#meta-search-results', panel);
    box.innerHTML = '<p class="meta-label">Suche bei Google Books, DNB, Hardcover &amp; OpenLibrary …</p>';
    try {
      const list = await api.searchMetadata({
        q: $('#ms-q', panel).value,
        title: $('#ms-title', panel).value,
        author: $('#ms-author', panel).value,
        isbn: $('#ms-isbn', panel).value,
        lang: $('#ms-lang', panel).value,
      });
      renderCandidateAdder(box, list);
    } catch (err) {
      box.innerHTML = `<div class="alert-box">${esc(err.message)}</div>`;
    }
  }

  $('#meta-search-form', panel).addEventListener('submit', (e) => { e.preventDefault(); runSearch(); });
  if (opts.initialSearch || opts.initialIsbn) runSearch();
}

function renderMetaResultCard(c, idx, actionLabel, showOwned = true, showQuickRead = false) {
  const thumb = c.cover_url
    ? `<img class="result-thumb" src="${api.proxyCoverUrl(c.cover_url)}" alt="${esc(c.title)}" loading="lazy" width="64" height="96" />`
    : '<div class="result-thumb"></div>';
  const bits = [
    c.source,
    (c.authors || []).join(', '),
    c.published_date,
    c.page_count ? `${c.page_count} S.` : null,
    c.isbn13,
  ].filter(Boolean).join(' · ');

  return `
    <div class="result-card">
      ${thumb}
      <div class="result-info">
        <div class="result-title">
          ${esc(c.title)}
          ${showOwned && c.existing_book_id ? ' <span class="badge badge--read">Bereits vorhanden</span>' : ''}
        </div>
        <div class="result-meta">${esc(bits)}</div>
        ${c.genres?.length ? `<div class="result-meta">Genres: ${esc(c.genres.join(', '))}</div>` : ''}
      </div>
      <div class="result-actions" style="display:flex;gap:8px;flex-wrap:wrap;">
        ${showOwned && c.existing_book_id ? `<a href="#/book/${esc(c.existing_book_id)}" class="btn btn--outline btn--sm" data-close-modal>Öffnen</a>` : ''}
        ${showQuickRead ? `<button type="button" class="btn btn--outline btn--sm" data-mwish="${idx}">+ Wunschliste</button>` : ''}
        ${showQuickRead ? `<button type="button" class="btn btn--outline btn--sm" data-mread="${idx}">✓ Gelesen</button>` : ''}
        <button type="button" class="btn btn--primary btn--sm" data-midx="${idx}">${esc(actionLabel)}</button>
      </div>
    </div>`;
}

function renderCandidateAdder(box, list) {
  if (!list.length) {
    box.innerHTML = '<p class="body-copy">Keine Treffer gefunden. Versuche einen anderen Suchbegriff.</p>';
    return;
  }
  box.innerHTML = list.map((c, idx) => renderMetaResultCard(c, idx, '+ Hinzufügen', true, true)).join('');
  box.querySelectorAll('[data-close-modal]').forEach((a) => a.addEventListener('click', closeModal));

  async function addCandidate(c, { markRead = false, wishlist = false } = {}) {
    const created = await api.createBook({
      title: c.title,
      subtitle: c.subtitle,
      authors: c.authors,
      isbn13: c.isbn13,
      isbn10: c.isbn10,
      publisher: c.publisher,
      published_date: c.published_date,
      language: c.language,
      description: c.description,
      page_count: c.page_count,
      page_count_source: c.page_count ? 'metadata' : null,
      genres: c.genres,
      cover_url: c.cover_url,
      add_to_wishlist: wishlist,
    });
    if (markRead) {
      await api.updateReading(created.id, { status: 'read', finished_at: new Date().toISOString().slice(0, 10) });
    }
    await refreshLibrary();
    return state.books.find((b) => b.id === created.id) || created;
  }

  box.querySelectorAll('[data-midx]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const c = list[Number(btn.dataset.midx)];
      btn.disabled = true;
      btn.textContent = 'Speichert …';
      try {
        const added = await addCandidate(c);
        toast(`„${added.title}“ aufgenommen.`, 'ok');
        closeModal();
        location.hash = `#/book/${added.id}`;
      } catch (err) {
        btn.disabled = false;
        btn.textContent = '+ Hinzufügen';
        toast(err.message, 'error');
      }
    });
  });

  box.querySelectorAll('[data-mwish]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const c = list[Number(btn.dataset.mwish)];
      btn.disabled = true;
      btn.textContent = 'Speichert …';
      try {
        const added = await addCandidate(c, { wishlist: true });
        toast(`„${added.title}“ auf deine Wunschliste gesetzt.`, 'ok');
        if (!location.hash || location.hash === '#/') renderOverview();
        btn.textContent = '✓ Wunschliste';
      } catch (err) {
        btn.disabled = false;
        btn.textContent = '+ Wunschliste';
        toast(err.message, 'error');
      }
    });
  });

  box.querySelectorAll('[data-mread]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const c = list[Number(btn.dataset.mread)];
      btn.disabled = true;
      btn.textContent = 'Speichert …';
      try {
        const added = await addCandidate(c, { markRead: true });
        toast(`„${added.title}“ als gelesen eingetragen: jetzt direkt bewerten.`, 'ok');
        if (!location.hash || location.hash === '#/') renderOverview();
        openQuickRateModal(added);
      } catch (err) {
        btn.disabled = false;
        btn.textContent = '✓ Gelesen';
        toast(err.message, 'error');
      }
    });
  });
}

function renderGutenbergTab(panel) {
  panel.innerHTML = `
    <p class="body-copy">Durchsuche über 70.000 gemeinfreie Klassiker von Project Gutenberg (über die Gutendex-API, ohne API-Key) und importiere das EPUB mit einem Klick direkt in deine Bibliothek.</p>
    <form id="gt-form" class="form-grid">
      <div class="field"><label for="gt-q">Titel oder Autor</label><input id="gt-q" class="input" placeholder="z. B. Kafka, Goethe, Verne …" required /></div>
      <div class="field">
        <label for="gt-lang">Sprache</label>
        <select id="gt-lang" class="select" style="width:100%;">
          <option value="de" selected>Deutsch</option>
          <option value="en">Englisch</option>
          <option value="">Alle Sprachen</option>
        </select>
      </div>
      <div class="field" style="justify-content:flex-end;">
        <button type="submit" class="btn btn--primary">Suchen</button>
      </div>
    </form>
    <div id="gt-results" class="result-list"></div>
  `;

  $('#gt-form', panel).addEventListener('submit', async (e) => {
    e.preventDefault();
    const box = $('#gt-results', panel);
    box.innerHTML = '<p class="meta-label">Suche bei Project Gutenberg (Gutendex) …</p>';
    try {
      const list = await api.searchGutenberg({
        q: $('#gt-q', panel).value,
        lang: $('#gt-lang', panel).value,
      });
      if (!list.length) {
        box.innerHTML = '<p class="body-copy">Keine gemeinfreien Werke zu diesem Suchbegriff gefunden.</p>';
        return;
      }
      box.innerHTML = list.map((b, idx) => `
        <div class="result-card">
          ${b.cover_url ? `<img class="result-thumb" src="${api.proxyCoverUrl(b.cover_url)}" alt="${esc(b.title)}" loading="lazy" width="64" height="96" />` : '<div class="result-thumb"></div>'}
          <div class="result-info">
            <div class="result-title">
              ${esc(b.title)}
              ${b.existing_book_id ? ' <span class="badge badge--read">Bereits vorhanden</span>' : ''}
            </div>
            <div class="result-meta">${esc([(b.authors || []).join(', '), (b.languages || []).join('/').toUpperCase(), `${b.download_count} Downloads`].filter(Boolean).join(' · '))}</div>
          </div>
          <div class="result-actions" style="display:flex;gap:8px;flex-wrap:wrap;">
            ${b.existing_book_id ? `<a href="#/book/${esc(b.existing_book_id)}" class="btn btn--outline btn--sm" data-close-modal>Zum Buch</a>` : ''}
            ${b.epub_url ? `<button type="button" class="btn btn--primary btn--sm" data-gt-imp="${idx}">EPUB importieren</button>` : '<span class="meta-label">Kein EPUB</span>'}
          </div>
        </div>
      `).join('');

      box.querySelectorAll('[data-close-modal]').forEach((a) => a.addEventListener('click', closeModal));
      box.querySelectorAll('[data-gt-imp]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const item = list[Number(btn.dataset.gtImp)];
          btn.disabled = true;
          btn.textContent = 'Lädt …';
          try {
            const outcome = await api.importGutenberg({ epub_url: item.epub_url, title: item.title });
            toast(`„${outcome.book.title}“ direkt importiert.`, 'ok');
            closeModal();
            await refreshLibrary();
            location.hash = `#/book/${outcome.book.id}`;
          } catch (err) {
            btn.disabled = false;
            btn.textContent = 'EPUB importieren';
            toast(err.message, 'error');
          }
        });
      });
    } catch (err) {
      box.innerHTML = `<div class="alert-box">${esc(err.message)}</div>`;
    }
  });
}

function renderAnnasTab(panel, opts = {}) {
  const configured = state.me?.features?.annas_search;
  const dlEnabled = state.me?.features?.annas_download;
  panel.innerHTML = `
    ${!configured ? `
      <div class="alert-box alert-box--info">
        <strong>Anna's Archive ist noch nicht konfiguriert.</strong>
        <span>Setze <code>ANNAS_BASE_URL</code> (und optional <code>ANNAS_SECRET_KEY</code> für den Fast-Download) in der <code>docker-compose.yml</code>.</span>
      </div>
    ` : !dlEnabled ? `
      <div class="alert-box alert-box--info">
        <span>Direkter Download in die Bibliothek benötigt <code>ANNAS_SECRET_KEY</code>. Die Suche und Links zu den Detailseiten funktionieren auch ohne Key (sofern kein Browser-Check greift).</span>
      </div>
    ` : ''}
    <form id="annas-form" class="form-grid">
      <div class="field"><label for="aa-q">Suchbegriff / ISBN</label><input id="aa-q" class="input" value="${esc(opts.initialQuery || '')}" placeholder="Titel, Autor oder ISBN …" required /></div>
      <div class="field">
        <label for="aa-ext">Format</label>
        <select id="aa-ext" class="select" style="width:100%;">
          <option value="">Alle (EPUB / MOBI)</option>
          <option value="epub" selected>EPUB</option>
          <option value="mobi">MOBI</option>
          <option value="azw3">AZW3</option>
        </select>
      </div>
      <div class="field">
        <label for="aa-lang">Sprache</label>
        <select id="aa-lang" class="select" style="width:100%;">
          <option value="">Alle</option>
          <option value="de">Deutsch</option>
          <option value="en">Englisch</option>
        </select>
      </div>
      <div class="field" style="justify-content:flex-end;">
        <button type="submit" class="btn btn--primary">Suchen</button>
      </div>
    </form>
    <div id="annas-results" class="result-list"></div>
  `;

  async function runAnnas() {
    const q = $('#aa-q', panel).value.trim();
    if (!q) return;
    const box = $('#annas-results', panel);
    box.innerHTML = '<p class="meta-label">Suche auf Anna\'s Archive …</p>';
    try {
      const data = await api.searchAnnas({
        q,
        ext: $('#aa-ext', panel).value,
        lang: $('#aa-lang', panel).value,
      });
      if (!data.results.length) {
        box.innerHTML = `
          <div class="alert-box alert-box--info">
            <span>Keine Ergebnisse gefunden.</span>
            <a href="${esc(data.search_url)}" target="_blank" rel="noopener noreferrer" class="btn btn--outline btn--sm" style="align-self:flex-start;">Direkt im Browser suchen <span aria-hidden="true">↗</span></a>
          </div>`;
        return;
      }
      box.innerHTML = data.results.map((r, idx) => `
        <div class="result-card">
          ${r.cover_url ? `<img class="result-thumb" src="${api.proxyCoverUrl(r.cover_url)}" alt="${esc(r.title)}" loading="lazy" width="64" height="96" />` : '<div class="result-thumb"></div>'}
          <div class="result-info">
            <div class="result-title">
              ${esc(r.title)}
              ${r.existing_book_id ? ' <span class="badge badge--read">Bereits vorhanden</span>' : ''}
            </div>
            <div class="result-meta">${esc([r.author, r.format?.toUpperCase(), r.size, r.language].filter(Boolean).join(' · ') || r.meta)}</div>
          </div>
          <div class="result-actions" style="display:flex;gap:8px;flex-wrap:wrap;">
            ${r.existing_book_id ? `<a href="#/book/${esc(r.existing_book_id)}" class="btn btn--outline btn--sm" data-close-modal>Zum Buch</a>` : ''}
            ${data.fast_download_enabled ? `<button type="button" class="btn btn--primary btn--sm" data-aa-import="${idx}">Importieren</button>` : ''}
            <a href="${esc(r.detail_url)}" target="_blank" rel="noopener noreferrer" class="btn btn--outline btn--sm">Öffnen <span aria-hidden="true">↗</span></a>
          </div>
        </div>
      `).join('');

      box.querySelectorAll('[data-close-modal]').forEach((a) => a.addEventListener('click', closeModal));
      box.querySelectorAll('[data-aa-import]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const item = data.results[Number(btn.dataset.aaImport)];
          btn.disabled = true;
          btn.textContent = 'Lädt …';
          try {
            const ext = item.format || 'epub';
            const outcome = await api.importAnnas({
              md5: item.md5,
              book_id: opts.targetBookId || null,
              filename: `${item.title}.${ext}`,
            });
            toast(`„${outcome.book.title}“ importiert.`, 'ok');
            closeModal();
            await refreshLibrary();
            location.hash = `#/book/${outcome.book.id}`;
          } catch (err) {
            btn.disabled = false;
            btn.textContent = 'Importieren';
            toast(err.message, 'error');
          }
        });
      });
    } catch (err) {
      const link = err instanceof ApiError && err.data?.url
        ? `<a href="${esc(err.data.url)}" target="_blank" rel="noopener noreferrer" class="btn btn--outline btn--sm" style="align-self:flex-start;">Suche im Browser öffnen <span aria-hidden="true">↗</span></a>`
        : '';
      box.innerHTML = `<div class="alert-box"><span>${esc(err.message)}</span>${link}</div>`;
    }
  }

  $('#annas-form', panel).addEventListener('submit', (e) => { e.preventDefault(); runAnnas(); });
  if (opts.initialQuery && configured) runAnnas();
}

function renderBookFormHtml(b = {}, submitLabel = 'Buch anlegen', isNew = false) {
  const defaultAdded = (b.added_at || b.created_at || new Date().toISOString()).slice(0, 10);
  return `
    <form id="book-meta-form">
      <div class="form-grid" style="margin-bottom:14px;">
        <div class="field"><label for="bf-title">Titel *</label><input id="bf-title" name="title" class="input" value="${esc(b.title || '')}" required /></div>
        <div class="field"><label for="bf-sub">Untertitel</label><input id="bf-sub" name="subtitle" class="input" value="${esc(b.subtitle || '')}" /></div>
        <div class="field"><label for="bf-authors">Autoren (kommagetrennt)</label><input id="bf-authors" name="authors" class="input" value="${esc((b.authors || []).join(', '))}" /></div>
        <div class="field"><label for="bf-genres">Genres (kommagetrennt)</label><input id="bf-genres" name="genres" class="input" value="${esc((b.genres || []).join(', '))}" placeholder="z. B. Sci-Fi, Sachbuch" /></div>
        <div class="field"><label for="bf-pages">Seitenzahl</label><input id="bf-pages" name="page_count" type="number" min="0" max="100000" class="input" value="${esc(b.page_count ?? '')}" /></div>
        <div class="field"><label for="bf-isbn">ISBN-10 / ISBN-13</label><input id="bf-isbn" name="isbn13" class="input" value="${esc(b.isbn13 || b.isbn10 || '')}" /></div>
        <div class="field"><label for="bf-pub">Verlag</label><input id="bf-pub" name="publisher" class="input" value="${esc(b.publisher || '')}" /></div>
        <div class="field"><label for="bf-date">Erscheinungsjahr / -datum</label><input id="bf-date" name="published_date" class="input" value="${esc(b.published_date || '')}" placeholder="2024" /></div>
        <div class="field"><label for="bf-added">Hinzugefügt am</label><input id="bf-added" name="added_at" type="date" class="input" value="${esc(defaultAdded)}" /></div>
        <div class="field"><label for="bf-lang">Sprache (z. B. de, en)</label><input id="bf-lang" name="language" class="input" value="${esc(b.language || '')}" /></div>
        <div class="field"><label for="bf-series">Reihe</label><input id="bf-series" name="series" class="input" value="${esc(b.series || '')}" /></div>
        <div class="field"><label for="bf-sidx">Band-Nr.</label><input id="bf-sidx" name="series_index" type="number" step="0.5" class="input" value="${esc(b.series_index ?? '')}" /></div>
        ${isNew ? `
          <div class="field">
            <label for="bf-ownership">Besitzart</label>
            <select id="bf-ownership" name="ownership" class="select" style="width:100%;">
              <option value="none">Ohne Angabe</option>
              <option value="physical">Physisch (Buch im Regal)</option>
              <option value="digital">Digital (E-Book)</option>
              <option value="both">Physisch &amp; Digital</option>
              <option value="library">Bücherei (Geliehen)</option>
            </select>
          </div>
        ` : ''}
      </div>
      ${isNew ? `
        <label class="checkbox-row" style="margin-bottom:10px;">
          <input type="checkbox" id="bf-wishlist" name="add_to_wishlist" value="1" />
          <span>Direkt auf meine Standard-Wunschliste setzen</span>
        </label>
      ` : ''}
      <div class="field" style="margin-bottom:14px;">
        <label for="bf-desc">Beschreibung</label>
        <textarea id="bf-desc" name="description" class="textarea">${esc(b.description || '')}</textarea>
      </div>
      <div class="form-actions">
        <button type="submit" class="btn btn--primary">${esc(submitLabel)}</button>
      </div>
    </form>`;
}

function readBookForm(form) {
  const fd = new FormData(form);
  const splitList = (key) => String(fd.get(key) || '').split(',').map((s) => s.trim()).filter(Boolean);
  const pagesRaw = String(fd.get('page_count') || '').trim();
  const sidxRaw = String(fd.get('series_index') || '').trim();
  const ownership = fd.has('ownership') ? String(fd.get('ownership') || 'none') : undefined;
  return {
    title: String(fd.get('title') || ''),
    subtitle: String(fd.get('subtitle') || '') || null,
    authors: splitList('authors'),
    genres: splitList('genres'),
    page_count: pagesRaw ? Number(pagesRaw) : null,
    page_count_source: pagesRaw ? 'manual' : null,
    isbn13: String(fd.get('isbn13') || '') || null,
    publisher: String(fd.get('publisher') || '') || null,
    published_date: String(fd.get('published_date') || '') || null,
    added_at: String(fd.get('added_at') || '').trim() || null,
    language: String(fd.get('language') || '') || null,
    series: String(fd.get('series') || '') || null,
    series_index: sidxRaw ? Number(sidxRaw) : null,
    description: String(fd.get('description') || '') || null,
    ...(ownership !== undefined ? { ownership } : {}),
    ...(form.querySelector('#bf-wishlist') ? { add_to_wishlist: form.querySelector('#bf-wishlist').checked } : {}),
  };
}

function renderManualTab(panel) {
  panel.innerHTML = renderBookFormHtml({}, 'Buch anlegen', true);
  $('#book-meta-form', panel).addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const created = await api.createBook(readBookForm(e.target));
      toast(`„${created.title}“ angelegt.`, 'ok');
      closeModal();
      await refreshLibrary();
      location.hash = `#/book/${created.id}`;
    } catch (err) {
      toast(err.message, 'error');
    }
  });
}

// ─── STATISTICS TAB ───
async function renderStatsRoute() {
  viewRoot.innerHTML = '<div class="state-box"><p class="meta-label">Berechne Lesestatistik …</p></div>';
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
    renderStatsView(viewRoot, data, {
      year: state.stats.year,
      mode: state.stats.mode,
      activity,
      books: state.books,
      onFilterChange: ({ year, mode }) => {
        state.stats.year = year;
        state.stats.mode = mode;
        renderStatsRoute();
      },
      onEditGoal: (goalYear, existing) => openGoalModal(goalYear, existing),
      onLogActivity: async (payload) => {
        try {
          await api.logActivity(payload);
          toast('Lesetag gespeichert.', 'ok');
          await renderStatsRoute();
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
          await renderStatsRoute();
        } catch (err) {
          toast(err.message, 'error');
        }
      },
    });
  } catch (err) {
    viewRoot.innerHTML = `
      <div class="alert-box">
        <strong>Statistik konnte nicht geladen werden</strong>
        <span>${esc(err.message)}</span>
        <button type="button" class="btn btn--outline btn--sm" id="stats-retry" style="align-self:flex-start;">Erneut versuchen</button>
      </div>`;
    $('#stats-retry')?.addEventListener('click', renderStatsRoute);
  }
}

// ─── ROUTER & BOOTSTRAP ───
async function refreshLibrary() {
  const [books, shelves, quotes] = await Promise.all([
    api.listBooks(),
    api.listShelves(),
    api.listQuotes().catch(() => []),
  ]);
  state.books = books;
  state.shelves = shelves;
  state.quotes = quotes;
}

function updateNavActive(tab) {
  document.querySelectorAll('[data-tab]').forEach((a) => {
    if (a.dataset.tab === tab) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
}

async function renderDiscoverRoute() {
  viewRoot.innerHTML = '<div class="state-box"><p class="meta-label">Berechne Empfehlungen &amp; Buchuniversum …</p></div>';
  try {
    const [recs, universe] = await Promise.all([
      api.discoverRecommendations(state.discoverMood),
      api.discoverUniverse(),
    ]);
    renderDiscoverView(viewRoot, {
      recs,
      universe,
      mood: state.discoverMood,
      coverUrlFn: (b, thumb) => api.coverUrl(b, thumb),
      onMoodChange: (m) => {
        state.discoverMood = m;
        renderDiscoverRoute();
      },
      onLoadExternal: (m) => api.discoverExternal(m),
      onAddWishlist: async (item) => {
        const wlId = state.me?.wishlist_shelf_id || null;
        await api.createBook({
          title: item.title,
          authors: item.authors || [],
          isbn13: item.isbn13 || null,
          published_date: item.published_year ? String(item.published_year) : null,
          cover_url: item.cover_url || null,
          ownership: 'none',
          status: 'unread',
          shelf_ids: wlId ? [wlId] : [],
        });
        await refreshLibrary();
        toast(`„${item.title}“ auf die Wunschliste gesetzt.`, 'ok');
      },
    });
  } catch (err) {
    viewRoot.innerHTML = `
      <div class="alert-box">
        <strong>Entdecken konnte nicht geladen werden</strong>
        <span>${esc(err.message)}</span>
        <button type="button" class="btn btn--outline btn--sm" id="disc-retry" style="align-self:flex-start;">Erneut versuchen</button>
      </div>`;
    $('#disc-retry')?.addEventListener('click', renderDiscoverRoute);
  }
}

async function route() {
  if (state.cleanupView) {
    state.cleanupView();
    state.cleanupView = null;
  }
  const hash = location.hash || '#/';
  $('#mobile-menu').hidden = true;
  $('#menu-btn').setAttribute('aria-expanded', 'false');

  if (hash.startsWith('#/dashboard')) {
    updateNavActive('dashboard');
    await renderDashboardView({
      viewRoot,
      books: state.books,
      me: state.me,
      toast,
      onRefresh: async () => {
        await refreshLibrary();
        await route();
      },
      onOpenAdd: () => openAddModal('upload'),
    });
  } else if (hash.startsWith('#/discover')) {
    updateNavActive('discover');
    await renderDiscoverRoute();
  } else if (hash.startsWith('#/stats')) {
    updateNavActive('stats');
    await renderStatsRoute();
  } else if (hash.startsWith('#/quotes')) {
    updateNavActive('quotes');
    await renderQuotesView({
      viewRoot,
      books: state.books,
      toast,
      onQuotesChanged: (items) => { state.quotes = items; },
    });
  } else if (hash.startsWith('#/feeds')) {
    updateNavActive('feeds');
    await renderFeedsView({
      viewRoot,
      toast,
      onOpenWishlistSearch: (hint) => {
        const digits = String(hint || '').replace(/[^0-9Xx]/g, '');
        const isIsbn = digits.length === 10 || digits.length === 13;
        openAddModal('search', { initialSearch: hint, initialIsbn: isIsbn ? digits : '' });
      },
    });
  } else if (hash.startsWith('#/read/')) {
    updateNavActive('overview');
    const [bookId, fileId] = hash.slice('#/read/'.length).split('/').map(decodeURIComponent);
    state.cleanupView = await mountReader(viewRoot, {
      bookId,
      fileId,
      onProgressSaved: () => { refreshLibrary().catch(() => {}); },
    });
  } else if (hash.startsWith('#/book/')) {
    updateNavActive('overview');
    const id = decodeURIComponent(hash.slice('#/book/'.length));
    await renderBookDetail(id);
  } else {
    updateNavActive('overview');
    renderOverview();
  }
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
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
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

function initImageFallback() {
  document.addEventListener('error', (e) => {
    const img = e.target;
    if (!(img instanceof HTMLImageElement)) return;
    if (img.classList.contains('book-cover-img')) {
      const fb = document.createElement('div');
      fb.className = 'cover-fallback';
      fb.dataset.accent = img.dataset.accent || 'ink';
      const titleEl = document.createElement('span');
      titleEl.className = 'cover-fallback-title';
      titleEl.textContent = img.dataset.title || img.alt.replace(/^Cover von\s+/i, '') || 'Buch';
      const authorEl = document.createElement('span');
      authorEl.className = 'cover-fallback-author';
      authorEl.textContent = img.dataset.author || 'Ohne Autor';
      fb.append(titleEl, authorEl);
      img.replaceWith(fb);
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

async function boot() {
  initTheme();
  initImageFallback();
  initOfflineSupport();

  $('#menu-btn').addEventListener('click', () => {
    const mm = $('#mobile-menu');
    const open = mm.hidden;
    mm.hidden = !open;
    $('#menu-btn').setAttribute('aria-expanded', String(open));
  });

  // Unauthenticated public storefront on '/' and '/u/<username>';
  // authenticated library app runs under '/app' (behind Authelia ForwardAuth).
  if (!window.location.pathname.startsWith('/app')) {
    await bootPublicView({ viewRoot, toast });
    return;
  }

  initGlobalDrop();

  const bottomNav = $('#mobile-bottom-nav');
  if (bottomNav) {
    bottomNav.hidden = false;
    document.body.classList.add('has-bottom-nav');
    $('#mbn-add')?.addEventListener('click', () => {
      $('#mobile-menu').hidden = true;
      $('#menu-btn').setAttribute('aria-expanded', 'false');
      openAddModal('upload');
    });
  }

  $('#btn-open-add').addEventListener('click', () => openAddModal('upload'));
  $('#btn-open-add-mob').addEventListener('click', () => {
    $('#mobile-menu').hidden = true;
    openAddModal('upload');
  });
  $('#btn-open-scan-mob').addEventListener('click', () => {
    $('#mobile-menu').hidden = true;
    openAddModal('scan');
  });

  $('#modal-close').addEventListener('click', closeModal);
  modalBackdrop.addEventListener('click', (e) => { if (e.target === modalBackdrop) closeModal(); });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (!modalBackdrop.hidden) { closeModal(); return; }
      if (state.bulkMode) { state.bulkMode = false; state.selectedIds.clear(); renderOverview(); return; }
    }
    if (e.target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
    if (!modalBackdrop.hidden) return;
    if (e.key === '/') {
      const qEl = $('#filter-q');
      if (qEl) { e.preventDefault(); qEl.focus(); }
    } else if (e.key === 'u' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      openAddModal('upload');
    }
  });
  window.addEventListener('hashchange', route);

  try {
    const [me] = await Promise.all([api.me(), refreshLibrary()]);
    state.me = me;
    const label = me.display_name || me.username;
    const pill = $('#user-pill');
    pill.textContent = label;
    pill.hidden = false;
    pill.onclick = () => openToolsModal();
    const pillMob = $('#user-pill-mob');
    const rowMob = $('#mobile-user-row');
    if (pillMob && rowMob) {
      pillMob.textContent = label;
      rowMob.hidden = false;
      pillMob.onclick = () => {
        $('#mobile-menu').hidden = true;
        $('#menu-btn').setAttribute('aria-expanded', 'false');
        openToolsModal();
      };
    }
    $('#footer-status').textContent = `AUTH: ${me.auth_mode.toUpperCase()} · USER: ${me.username.toUpperCase()}`;
    await route();
  } catch (err) {
    viewRoot.innerHTML = `
      <div class="alert-box">
        <strong>Verbindung fehlgeschlagen</strong>
        <span>${esc(err.message)}</span>
        <button type="button" class="btn btn--outline btn--sm" id="boot-retry" style="align-self:flex-start;">Erneut versuchen</button>
      </div>`;
    $('#boot-retry')?.addEventListener('click', boot);
  }
}

boot();
