import { api, ApiError } from './api.js';
import { renderDashboardView } from './dashboard.js';
import { renderDiscoverView } from './discover.js';
import { createFeatureModals } from './modals.js';
import { bootPublicView } from './public.js';
import { renderQuotesView } from './quotes.js';
import { renderCircleView } from './circle.js';
import { mountReader } from './reader.js';
import { createScanner } from './scanner.js';
import { renderStatsView } from './stats.js';
import { syncFavicon } from './brand.js';
import { formatDate, formatDateTime, formatDayMonth, todayIso } from './dates.js';
import { startProgressSync } from './progress-sync.js';

const state = {
  me: null,
  books: [],
  shelves: [],
  quotes: [],
  featuredQuoteIdx: 0,
  // scope/owner wirken serverseitig: 'mine' ist Standard, fremde Bücher erscheinen nur bei freigegebenen Büchern und gewähltem Filter.
  filter: { q: '', status: 'all', genre: 'all', shelf: 'all', files: 'all', sort: 'added_desc', view: 'shelves', scope: 'mine', owner: 'all' },
  mobileFiltersOpen: false,
  // T27: Schnell-hinzufügen-Leiste; null = noch nicht geladen (Standard: sichtbar).
  quickAddHidden: null,
  quickAddDraft: '',
  stats: { year: String(new Date().getFullYear()), mode: 'finished', initialized: false },
  discoverMood: 'all',
  bulkMode: false,
  selectedIds: new Set(),
  activeScanner: null,
  cleanupView: null,
};

const $ = (sel, root = document) => root.querySelector(sel);

// ─── T27: SCHNELL-HINZUFÜGEN-LEISTE (pro Nutzer im Browser gespeichert) ───
function quickAddKey() {
  return `mh_quickadd_hidden:${state.me?.username || '_'}`;
}

function isQuickAddHidden() {
  if (state.quickAddHidden !== null) return state.quickAddHidden;
  let hidden = false;
  try { hidden = localStorage.getItem(quickAddKey()) === '1'; } catch { /* Standard: sichtbar */ }
  // Erst nach dem Laden des Nutzers merken, sonst würde der Schlüssel ohne Namen gelten.
  if (state.me) state.quickAddHidden = hidden;
  return hidden;
}

function setQuickAddHidden(hidden) {
  state.quickAddHidden = hidden;
  try { localStorage.setItem(quickAddKey(), hidden ? '1' : '0'); } catch { /* nur für diese Sitzung */ }
}

const ICO = {
  dice: '<svg class="btn-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8.5" cy="8.5" r="1.2" fill="currentColor"/><circle cx="15.5" cy="8.5" r="1.2" fill="currentColor"/><circle cx="12" cy="12" r="1.2" fill="currentColor"/><circle cx="8.5" cy="15.5" r="1.2" fill="currentColor"/><circle cx="15.5" cy="15.5" r="1.2" fill="currentColor"/></svg>',
  inbox: '<svg class="btn-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/></svg>',
  check: '<svg class="btn-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><polyline points="9 12 11 14 15 10"/></svg>',
  layers: '<svg class="btn-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/></svg>',
  tablet: '<svg class="btn-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="4" y="2" width="16" height="20" rx="2"/><line x1="12" y1="18" x2="12.01" y2="18"/></svg>',
  sliders: '<svg class="btn-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/></svg>',
  ext: '<svg class="btn-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>',
  upload: '<svg class="btn-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>',
  scan: '<svg class="btn-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M3 7V5a2 2 0 0 1 2-2h2"/><path d="M17 3h2a2 2 0 0 1 2 2v2"/><path d="M21 17v2a2 2 0 0 1-2 2h-2"/><path d="M7 21H5a2 2 0 0 1-2-2v-2"/><line x1="7" y1="12" x2="17" y2="12"/></svg>',
  plus: '<svg class="btn-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>',
  search: '<svg class="btn-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>',
  image: '<svg class="btn-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>',
  edit: '<svg class="btn-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z"/></svg>',
  send: '<svg class="btn-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>',
  trash: '<svg class="btn-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>',
  refresh: '<svg class="btn-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>',
};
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
  return formatDate(ymd, '–');
}

function fmtDateTimeDe(iso) {
  return formatDateTime(iso, '–');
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
  syncFavicon(night);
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

function openModal(title, renderFn, opts = {}) {
  const prev = modalBackdrop.hidden ? document.activeElement : lastFocusedEl;
  closeModal(false);
  lastFocusedEl = prev instanceof HTMLElement ? prev : null;
  const dialog = modalBackdrop.querySelector('.modal-dialog');
  if (dialog) dialog.classList.toggle('modal-dialog--wide', Boolean(opts.wide));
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
  const dialog = modalBackdrop.querySelector('.modal-dialog');
  if (dialog) dialog.classList.remove('modal-dialog--wide');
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
  return `<span class="badge badge--library" title="Fällig am ${esc(fmtDateDe(ymd))}">Bis ${esc(formatDayMonth(ymd))}</span>`;
}

function priorityConfig(status, ownership, onWishlist) {
  if (status === 'reading') {
    return {
      mode: 'active',
      label: 'Lesepriorität (1–10)',
      highHint: 'Als Nächstes',
      lowHint: 'Irgendwann',
      showOnCover: false,
      hideField: true,
      badgePrefix: '',
      badgeTitlePrefix: 'Lesepriorität',
    };
  }
  if (status === 'read') {
    return {
      mode: 'reread',
      label: 'Wann wieder lesen Priorität (1–10)',
      highHint: 'Bald wieder',
      lowHint: 'Irgendwann',
      showOnCover: false,
      hideField: false,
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
      hideField: false,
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
      hideField: false,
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
    hideField: false,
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
            <span class="cover-badge-stack">${state.bulkMode ? '' : `${statusBadge}${priorityBadge}${privateBadge}${sharedBadge}${lentBadge}`}</span>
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
  return n;
}

function hasActiveFilter() {
  const f = state.filter;
  return Boolean(f.q.trim() || f.status !== 'all' || f.genre !== 'all' || f.shelf !== 'all' || f.files !== 'all' || f.scope !== 'mine' || f.owner !== 'all');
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
        <p class="body-copy">Bücher manuell zuordnen oder im Buchdetail per API prüfen.</p>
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
                  ${readCnt} von ${sorted.length} gelesen (${pct}%)${avg ? ` · Ø ${avg} ★` : ''}${primaryAuthor ? ` · ${esc(primaryAuthor)}` : ''}
                </span>
              </div>
              <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
                ${nextUnread ? `<a href="#/book/${esc(nextUnread.id)}" class="btn btn--primary btn--sm" title="${esc(nextUnread.title)}">${nextUnread.status === 'reading' ? 'Weiterlesen' : 'Nächster Band'}${nextUnread.series_index != null ? ` #${esc(String(nextUnread.series_index).replace(/\.0$/, ''))}` : ''}</a>` : ''}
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

  const overdueLentBooks = state.books
    .filter((b) => b.lent_to && b.lent_at)
    .map((b) => {
      const diff = daysUntilDue(b.lent_at);
      return { book: b, daysOut: diff !== null ? -diff : null };
    })
    .filter((x) => x.daysOut !== null && x.daysOut >= 60)
    .sort((a, b) => b.daysOut - a.daysOut);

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
        <p class="body-copy">EPUB/MOBI hochladen, ISBN scannen oder CSV importieren.</p>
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
      .filter((b) => b.status !== 'read' && b.status !== 'reading' && b.ownership !== 'none' && b.wishlist_rank != null)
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
        <button type="button" class="btn btn--outline btn--sm btn-icon-mob" id="btn-surprise" aria-label="Überrasch mich" title="Zufallsauswahl">
          ${ICO.dice}<span class="btn-lbl">Zufall</span>
        </button>
        <button type="button" class="btn ${(state.me?.pending_suggestions || 0) > 0 ? 'btn--primary' : 'btn--outline'} btn--sm btn-icon-mob" id="btn-open-suggestions" aria-label="Buchvorschläge" title="Buchvorschläge">
          ${ICO.inbox}<span class="btn-lbl">Vorschläge</span>${(state.me?.pending_suggestions || 0) > 0 ? `<span class="btn-badge">${state.me.pending_suggestions}</span>` : ''}
        </button>
        <button type="button" class="btn btn--outline btn--sm btn-icon-mob" id="btn-toggle-bulk" aria-pressed="${state.bulkMode}" aria-label="Mehrfachauswahl" title="Auswählen">
          ${ICO.check}<span class="btn-lbl">${state.bulkMode ? 'Fertig' : 'Auswählen'}</span>
        </button>
        <button type="button" class="btn btn--outline btn--sm btn-icon-mob" id="btn-manage-shelves" aria-label="Regale" title="Regale">
          ${ICO.layers}<span class="btn-lbl">Regale (${state.shelves.length})</span>
        </button>
        ${state.me?.is_admin ? `
          <button type="button" class="btn ${(state.me?.open_public_requests || 0) > 0 ? 'btn--primary' : 'btn--outline'} btn--sm btn-icon-mob" id="btn-open-public-requests" aria-label="Buchanfragen" title="Öffentliche Buchanfragen &amp; Ablage">
            ${ICO.upload}<span class="btn-lbl">Anfragen</span>${(state.me?.open_public_requests || 0) > 0 ? `<span class="btn-badge">${state.me.open_public_requests}</span>` : ''}
          </button>
        ` : ''}
        <button type="button" class="btn btn--outline btn--sm btn-icon-mob" id="btn-open-tools" aria-label="Tools und OPDS" title="Profil, OPDS &amp; Import">
          ${ICO.sliders}<span class="btn-lbl">Tools</span>
        </button>
        <a href="/u/${encodeURIComponent(state.me?.username || '')}" class="btn btn--outline btn--sm btn-icon-mob" aria-label="Öffentliche Ansicht" title="Öffentliche Ansicht">
          ${ICO.ext}<span class="btn-lbl">Öffentlich</span>
        </a>
      </div>
    </div>

    ${(state.me?.pending_suggestions || 0) > 0 ? `
      <div class="panel" style="margin-bottom:16px;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;border-left:4px solid var(--red);padding:12px 14px;">
        <strong style="font-size:14px;">${state.me.pending_suggestions} ${state.me.pending_suggestions === 1 ? 'neuer Buchvorschlag' : 'neue Buchvorschläge'}</strong>
        <button type="button" class="btn btn--primary btn--sm" id="btn-banner-suggestions">Ansehen</button>
      </div>
    ` : ''}

    ${(state.me?.is_admin && (state.me?.open_public_requests || 0) > 0) ? `
      <div class="panel" style="margin-bottom:16px;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;border-left:4px solid var(--blue, #1E4D8C);padding:12px 14px;">
        <strong style="font-size:14px;">${state.me.open_public_requests} ${state.me.open_public_requests === 1 ? 'offene Buchanfrage zum Herunterladen' : 'offene Buchanfragen zum Herunterladen'}</strong>
        <button type="button" class="btn btn--primary btn--sm" id="btn-banner-public-requests">Ansehen &amp; ablegen</button>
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
                <span class="meta-label">an ${esc(book.lent_to)} · seit ${daysOut} T. (${fmtDateDe(book.lent_at)})</span>
              </a>
            `).join('')}
          </div>
        </div>
        <button type="button" class="btn btn--outline btn--sm" id="btn-filter-lent-banner">Alle verliehenen</button>
      </div>
    ` : ''}

    ${featuredQuote ? `
      <aside class="quote-spotlight" aria-label="Lieblingszitat">
        <div class="quote-spotlight-head">
          <span class="meta-label">${featuredQuote.is_favorite ? '★ Lieblingszitat' : 'Zitat'}</span>
          <div style="display:flex;gap:6px;align-items:center;">
            ${quotePool.length > 1 ? `<button type="button" class="btn btn--outline btn--sm btn-icon-mob" id="btn-next-quote" aria-label="Nächstes Zitat" title="Nächstes Zitat">${ICO.refresh}<span class="btn-lbl">Weiter</span></button>` : ''}
            <a href="#/quotes" class="btn btn--outline btn--sm">Alle</a>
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

    <div class="quick-add-bar" id="quick-add-bar" role="region" aria-label="Schnell hinzufügen"${isQuickAddHidden() ? ' hidden' : ''}>
      <form class="quick-add-form" id="quick-add-form">
        <input type="search" id="quick-add-input" class="input" placeholder="Titel, Autor oder ISBN …" aria-label="Buch oder ISBN suchen zum Hinzufügen" value="${esc(state.quickAddDraft)}" />
        <button type="submit" class="btn btn--primary btn--sm btn-icon-mob" aria-label="Suchen" title="Suchen">${ICO.search}<span class="btn-lbl">Suchen</span></button>
      </form>
      <div class="quick-add-btns">
        <label class="btn btn--outline btn--sm btn-icon-mob" for="direct-upload-input" aria-label="Datei oder ZIP hochladen" title="Datei / ZIP hochladen">${ICO.upload}<span class="btn-lbl">Upload</span></label>
        <input type="file" id="direct-upload-input" accept=".epub,.mobi,.azw3,.azw,.prc,.zip" multiple hidden />
        <button type="button" class="btn btn--outline btn--sm btn-icon-mob" id="btn-quick-scan" aria-label="ISBN scannen" title="ISBN-Kamera">${ICO.scan}<span class="btn-lbl">Scan</span></button>
        <button type="button" class="btn btn--outline btn--sm btn-icon-mob" id="btn-quick-more" aria-label="Weitere Importoptionen" title="Mehr Optionen">${ICO.plus}<span class="btn-lbl">Mehr</span></button>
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
        <button type="button" class="btn btn--outline btn--sm btn-icon-mob quick-add-toggle" id="btn-quick-add-toggle"
          aria-controls="quick-add-bar" aria-expanded="${!isQuickAddHidden()}" aria-label="Schnell hinzufügen"
          title="${isQuickAddHidden() ? 'Schnell hinzufügen einblenden' : 'Schnell hinzufügen ausblenden'}">
          ${ICO.plus}<span class="btn-lbl">Schnell hinzufügen</span>
        </button>
      </div>
      <div class="toolbar-filters">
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
  $('#btn-open-public-requests')?.addEventListener('click', () => openPublicDropsModal());
  $('#btn-banner-public-requests')?.addEventListener('click', () => openPublicDropsModal());
  $('#btn-filter-lent-banner')?.addEventListener('click', () => {
    state.filter.files = 'lent';
    state.filter.view = 'grid';
    renderOverview();
  });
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
  $('#reset-filters')?.addEventListener('click', async () => {
    const needsReload = state.filter.scope !== 'mine' || state.filter.owner !== 'all';
    state.filter = { ...state.filter, q: '', status: 'all', genre: 'all', shelf: 'all', files: 'all', scope: 'mine', owner: 'all' };
    if (needsReload) {
      try { await refreshLibrary(); } catch (err) { toast(err.message, 'error'); }
    }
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
  // Bestand und Besitzer filtern serverseitig: Fremde Bücher werden nur auf ausdrückliche Wahl geladen.
  const reloadForScope = async () => {
    try {
      await refreshLibrary();
    } catch (err) {
      toast(err.message, 'error');
    }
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
    const todayStr = todayIso();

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
          <p class="meta-label" id="detail-status-eyebrow">${esc(statusLabel(book.status))}${book.is_private ? ' · Privat' : ''}${book.is_mine === false ? ` · Geteilt von ${esc(book.owner_name || 'anderem Nutzer')}` : (book.is_shared ? ' · Für andere freigegeben' : '')}${book.series ? ` · Reihe: ${esc(book.series)}${book.series_index ? ' #' + book.series_index : ''}` : ''}</p>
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

          ${(book.suggested_by && book.suggested_by.length) ? `
            <div class="suggestion-origin-box">
              ${book.suggested_by.map((sg) => `
                <div class="suggestion-origin-item">
                  <span class="meta-label">Vorgeschlagen von <strong>${esc(sg.suggester_name)}</strong>${sg.created_at ? ` · ${esc(fmtDateDe(sg.created_at))}` : ''}</span>
                  ${sg.message ? `<p class="suggestion-origin-msg">„${esc(sg.message)}“</p>` : ''}
                </div>
              `).join('')}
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
              <div class="field" id="detail-wl-rank-wrap" ${priorityConfig(draftStatus, draftOwnership, Boolean(wlId && assignedShelves.has(wlId))).hideField ? 'hidden' : ''}>
                <label for="input-wishlist-rank" id="detail-wl-rank-label">${esc(priorityConfig(draftStatus, draftOwnership, Boolean(wlId && assignedShelves.has(wlId))).label)}</label>
                <select id="input-wishlist-rank" class="select" style="width:100%;">
                  ${renderPriorityOptions(draftWishlistRank, priorityConfig(draftStatus, draftOwnership, Boolean(wlId && assignedShelves.has(wlId))))}
                </select>
              </div>
              <label class="checkbox-row">
                <input type="checkbox" id="input-private" ${draftPrivate ? 'checked' : ''} />
                <span>Privat (nicht auf der öffentlichen Seite anzeigen)</span>
              </label>
              ${book.is_mine === false ? '' : `
              <label class="checkbox-row">
                <input type="checkbox" id="input-shared" ${book.is_shared ? 'checked' : ''} />
                <span>Für andere Nutzer freigeben (sonst sieht nur du dieses Buch)</span>
              </label>
              ${state.me?.auth_mode && state.me.auth_mode !== 'none' ? `
              <div class="field">
                <label for="input-internal-vis">Sichtbarkeit im Kreis</label>
                <select id="input-internal-vis" class="select" style="width:100%;">
                  <option value="inherit" ${(book.internal_visibility || 'inherit') === 'inherit' ? 'selected' : ''}>Wie globale Kreis-Einstellung</option>
                  <option value="private" ${book.internal_visibility === 'private' ? 'selected' : ''}>Privat (im Kreis verbergen)</option>
                  <option value="internal" ${book.internal_visibility === 'internal' ? 'selected' : ''}>Im Kreis sichtbar</option>
                </select>
              </div>` : ''}`}
            </div>
            <div id="detail-circle-peers" class="circle-peers-row" hidden></div>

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
          ` : '<p class="meta-label">Noch keine Lesedurchgänge.</p>'}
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
          <div style="display:flex;flex-wrap:wrap;gap:8px;">
            <button type="button" class="btn btn--outline btn--sm btn-icon-mob" id="btn-book-discover-series" aria-label="Serie prüfen" title="Serie per API prüfen">${ICO.search}<span class="btn-lbl">Serie prüfen</span></button>
            ${book.is_mine === false ? '' : `<button type="button" class="btn btn--outline btn--sm btn-icon-mob" id="btn-book-assign-series" aria-label="Serie zuordnen" title="Bücher zur Serie auswählen">${ICO.layers}<span class="btn-lbl">Serie wählen</span></button>`}
            ${book.is_mine === false ? '' : `<button type="button" class="btn btn--outline btn--sm btn-icon-mob" id="btn-enrich-meta" aria-label="Metadaten abgleichen" title="Metadaten aus Web abgleichen">${ICO.refresh}<span class="btn-lbl">Abgleichen</span></button>`}
            ${book.is_mine === false ? '' : `<button type="button" class="btn btn--danger btn--sm btn-icon-mob" id="btn-delete-book" aria-label="Buch löschen" title="Buch löschen">${ICO.trash}<span class="btn-lbl">Löschen</span></button>`}
          </div>
        </section>
      </div>

      <aside class="detail-aside">
        <div class="detail-cover-wrap">
          <div class="book-cover-frame">${renderCoverMarkup(book, false)}</div>
        </div>
        <div class="detail-cover-actions">
          <button type="button" class="btn btn--outline btn--sm btn-icon-mob" id="btn-change-cover" aria-label="Cover ändern" title="Cover ändern">${ICO.image}<span class="btn-lbl">Cover</span></button>
          ${book.is_mine === false ? '' : `<button type="button" class="btn btn--outline btn--sm btn-icon-mob" id="btn-edit-meta" aria-label="Metadaten bearbeiten" title="Metadaten">${ICO.edit}<span class="btn-lbl">Metadaten</span></button>`}
        </div>

        <section class="panel" aria-label="E-Book-Dateien">
          <div class="panel-head">
            <h2 class="shelf-title">Dateien</h2>
            <span class="meta-label">${book.files.length}</span>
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
                    <a class="btn btn--outline btn--sm" href="${api.fileDownloadUrl(book.id, f.id)}">DL</a>
                    <button type="button" class="icon-btn" data-del-file="${esc(f.id)}" aria-label="Datei löschen">✕</button>
                  </div>
                </div>
              `).join('')}
            </div>
          ` : `
            <p class="meta-label" style="margin-bottom:10px;">Keine Datei hinterlegt.</p>
          `}
          <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:12px;">
            <label class="btn btn--outline btn--sm btn-icon-mob" for="attach-file-input" aria-label="Datei hochladen" title="Datei hochladen">${ICO.upload}<span class="btn-lbl">Datei</span></label>
            <input type="file" id="attach-file-input" multiple hidden />
            ${state.me?.features?.annas_search ? `
              <button type="button" class="btn btn--outline btn--sm btn-icon-mob" id="btn-find-annas" aria-label="Auf Anna's Archive suchen" title="Anna's Archive">${ICO.search}<span class="btn-lbl">Anna's Archive</span></button>
              ${!book.files.length ? `<button type="button" class="btn btn--outline btn--sm" id="btn-queue-annas-book" title="Über Nacht automatisch via Anna's Archive herunterladen">Nacht-Queue (Anna's)</button>` : ''}
            ` : ''}
            ${(state.me?.is_admin && book.files.some((f) => f.format === 'epub' || f.format === 'mobi'))
              ? `<button type="button" class="btn btn--outline btn--sm" id="btn-queue-drop-book" title="Über Nacht als .mobi in die öffentliche Ablage konvertieren">Ablage (.mobi Queue)</button>`
              : ''}
          </div>
        </section>

        <section class="panel" aria-label="Eigene Regale">
          <div class="panel-head">
            <h2 class="shelf-title">Regale</h2>
            <button type="button" class="btn btn--outline btn--sm btn-icon-mob" id="btn-new-shelf-inline" aria-label="Neues Regal" title="Neues Regal">${ICO.plus}<span class="btn-lbl">Neu</span></button>
          </div>
          ${state.shelves.length ? `
            <div class="shelf-chip-group" id="book-shelf-chips">
              ${state.shelves.map((sh) => `
                <button type="button" class="shelf-toggle" data-sid="${esc(sh.id)}" aria-pressed="${assignedShelves.has(sh.id)}">
                  ${esc(sh.name)}
                </button>
              `).join('')}
            </div>
          ` : '<p class="meta-label">Noch keine Regale.</p>'}
        </section>
      </aside>
    </div>
  `;

  const startedEl = $('#input-started');
  const finishedEl = $('#input-finished');
  const curPageEl = $('#input-curpage');
  const notesEl = $('#input-notes');
  const privEl = $('#input-private');
  const rankWrapEl = $('#detail-wl-rank-wrap');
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
    if (rankWrapEl) rankWrapEl.hidden = Boolean(cfg.hideField);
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
  $('#input-shared')?.addEventListener('change', async (e) => {
    const box = e.target;
    const want = box.checked;
    box.disabled = true;
    try {
      const saved = await api.setBookSharing(book.id, want);
      book.is_shared = Boolean(saved.is_shared);
      toast(book.is_shared ? 'Buch für andere Nutzer freigegeben.' : 'Buch ist wieder nur für dich sichtbar.', 'ok');
    } catch (err) {
      box.checked = !want;
      toast(err.message, 'error');
    } finally {
      box.disabled = false;
    }
  });

  $('#input-internal-vis')?.addEventListener('change', async (e) => {
    const sel = e.target;
    const prev = book.internal_visibility || 'inherit';
    const next = sel.value;
    sel.disabled = true;
    try {
      await api.setBookInternalVisibility(book.id, next);
      book.internal_visibility = next;
      toast('Kreis-Sichtbarkeit gespeichert.', 'ok');
    } catch (err) {
      sel.value = prev;
      toast(err.message, 'error');
    } finally {
      sel.disabled = false;
    }
  });

  if (state.me?.auth_mode && state.me.auth_mode !== 'none') {
    const peersBox = $('#detail-circle-peers');
    if (peersBox) {
      api.circleBookPeers(book.id).then((peers) => {
        if (!Array.isArray(peers) || !peers.length) return;
        peersBox.hidden = false;
        peersBox.innerHTML = `<span class="meta-label">Auch im Kreis bei</span>` + peers.map((p) => {
          const name = (p.display_name && p.display_name.trim()) ? p.display_name.trim() : p.username;
          const stars = p.rating ? ` (${fmtStars(p.rating)})` : '';
          return `<a href="#/circle" class="chip-meta">${esc(name)}${esc(stars)}</a>`;
        }).join('');
      }).catch(() => {});
    }
  }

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
  $('#btn-edit-meta')?.addEventListener('click', () => openEditMetaModal(book));
  $('#btn-book-discover-series')?.addEventListener('click', () => openBookSeriesDiscoverModal(book));
  $('#btn-book-assign-series')?.addEventListener('click', () => openSeriesAssignModal(book.series || ''));
  $('#btn-enrich-meta')?.addEventListener('click', () => openEnrichModal(book));
  viewRoot.querySelectorAll('[data-author]').forEach((btn) => {
    btn.addEventListener('click', () => openAuthorModal(btn.dataset.author));
  });
  $('#btn-find-annas')?.addEventListener('click', () => openAddModal('annas', {
    targetBookId: book.id,
    initialQuery: [book.title, (book.authors || [])[0]].filter(Boolean).join(' '),
  }));

  $('#btn-queue-annas-book')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      await api.enqueueJob({
        kind: 'annas_to_library',
        book_id: book.id,
        preferred_format: 'epub',
      });
      toast('Buch für die Nacht-Queue (Anna\'s Archive) eingereiht.', 'ok');
      btn.textContent = 'In Nacht-Queue ✓';
    } catch (err) {
      toast(err.message, 'error');
      btn.disabled = false;
    }
  });

  $('#btn-queue-drop-book')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      await api.adminDropFromLibrary({ book_id: book.id, mode: 'queue' });
      toast('Buch für die Nacht-Konvertierung (.mobi Ablage) eingereiht.', 'ok');
      btn.textContent = 'In Ablage-Queue ✓';
    } catch (err) {
      toast(err.message, 'error');
      btn.disabled = false;
    }
  });

  $('#btn-delete-book')?.addEventListener('click', async () => {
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
                    <span class="meta-label">Von ${esc(s.suggester_name)} · ${esc(formatDate(s.created_at))}</span>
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

// ─── EXTRACTED FEATURE MODALS (web/js/modals.js) ───
const {
  openSurpriseModal,
  openPublicDropsModal,
  renderPublicDropsManager,
  renderJobsBackupPanel,
  renderAnnasStatusPanel,
  openDuplicatesModal,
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

// ─── TOOLS MODAL (THEMATIC COLLAPSIBLE SETTINGS, NIGHTLY JOBS, ANNAS API, SYNC, IMPORT & EXPORT) ───
function openToolsModal() {
  openModal('Tools & Einstellungen', (body) => {
    const syncToken = state.me?.sync_token || '';
    const opdsUrl = syncToken
      ? `${location.origin}/opds/u/${encodeURIComponent(syncToken)}`
      : `${location.origin}/opds`;
    const koUrl = `${location.origin}/koreader`;
    const pubUrl = `${location.origin}/u/${encodeURIComponent(state.me?.username || '')}`;
    const hasOpenReqs = Boolean(state.me?.is_admin && (state.me?.open_public_requests || 0) > 0);
    const missingCovers = state.books.filter((b) => !b.has_cover).length;

    body.innerHTML = `
      <div class="tools-accordion">
        ${state.me?.is_admin ? `
          <details class="tools-section" id="tools-sec-drops" ${hasOpenReqs ? 'open' : ''}>
            <summary class="tools-section-head">
              <span class="tools-section-title">Öffentliche E-Book-Ablage &amp; Anfragen</span>
              <span class="tools-section-meta">
                ${hasOpenReqs ? `<span class="badge badge--abandoned">${state.me.open_public_requests} offen</span>` : 'Admin · .mobi &amp; ZIP'}
              </span>
            </summary>
            <div class="tools-section-body" id="tools-public-drops-body"></div>
          </details>
        ` : ''}

        <details class="tools-section" id="tools-sec-jobs" open>
          <summary class="tools-section-head">
            <span class="tools-section-title">Nacht-Jobs, EPUB-&gt;MOBI &amp; SQLite-Backups</span>
            <span class="tools-section-meta">Zeitplan · Konverter · Queue · Backups</span>
          </summary>
          <div class="tools-section-body" id="tools-jobs-body"></div>
        </details>

        ${(state.me?.features?.annas_search || state.me?.features?.annas_legacy_config) ? `
          <details class="tools-section" id="tools-sec-annas">
            <summary class="tools-section-head">
              <span class="tools-section-title">Anna's Archive API &amp; Mirrors</span>
              <span class="tools-section-meta">${!state.me?.features?.annas_search ? 'Deaktiviert (Hinweis)' : (state.me?.features?.annas_download ? 'Member-Key aktiv' : 'Live-Mirrors')}</span>
            </summary>
            <div class="tools-section-body" id="tools-annas-body"></div>
          </details>
        ` : ''}

        <details class="tools-section" id="tools-sec-profile">
          <summary class="tools-section-head">
            <span class="tools-section-title">Profil &amp; Öffentliche Ansicht</span>
            <span class="tools-section-meta">${state.me?.active_users || 1} User · Freigaben</span>
          </summary>
          <div class="tools-section-body">
            <div class="file-row" style="margin-bottom:12px;">
              <code class="file-row-name">${esc(pubUrl)}</code>
              <div class="file-row-actions">
                <button type="button" class="btn btn--outline btn--sm" id="btn-copy-pub">Kopieren</button>
                <a href="${esc(pubUrl)}" class="btn btn--outline btn--sm">↗</a>
              </div>
            </div>
            <form id="profile-settings-form" style="display:flex;flex-direction:column;gap:10px;">
              <div class="field">
                <label for="prof-display-name">Anzeigename</label>
                <input type="text" id="prof-display-name" class="input" maxlength="60" value="${esc(state.me?.display_name || '')}" placeholder="${esc(state.me?.username || '')}" />
              </div>
              <div class="tools-check-row">
                <label class="checkbox-row">
                  <input type="checkbox" id="prof-public" ${state.me?.public_profile !== false ? 'checked' : ''} />
                  <span>Bibliothek öffentlich</span>
                </label>
                <label class="checkbox-row">
                  <input type="checkbox" id="prof-public-wishlist" ${state.me?.public_wishlist !== false ? 'checked' : ''} />
                  <span>Wunschliste öffentlich</span>
                </label>
                <label class="checkbox-row">
                  <input type="checkbox" id="prof-suggestions" ${state.me?.accept_suggestions !== false ? 'checked' : ''} />
                  <span>Buchvorschläge erlauben</span>
                </label>
              </div>
              <p class="meta-label" id="prof-visibility-summary" style="margin-top:-2px;"></p>
              <div class="form-actions" style="justify-content:flex-start;">
                <button type="submit" class="btn btn--primary btn--sm">Speichern</button>
                <button type="button" class="btn btn--outline btn--sm" id="btn-clear-wl-res">Reservierungen leeren</button>
              </div>
            </form>
            ${state.me?.auth_mode && state.me.auth_mode !== 'none' ? `
              <hr style="border:0;border-top:1px solid var(--border);margin:16px 0;" />
              <h4 class="shelf-title" style="font-size:15px;margin-bottom:8px;">Internes Sharing (Kreis)</h4>
              <form id="circle-settings-form" style="display:flex;flex-direction:column;gap:10px;">
                <div class="field">
                  <label for="circle-catalog-mode">Katalog-Freigabe</label>
                  <select id="circle-catalog-mode" class="select" style="width:100%;">
                    <option value="private">Aus (Katalog privat)</option>
                    <option value="metadata">Nur Metadaten (Übernahme auf Anfrage)</option>
                    <option value="direct_clone">Metadaten + E-Book-Direktübernahme</option>
                  </select>
                </div>
                <div class="tools-check-row">
                  <label class="checkbox-row">
                    <input type="checkbox" id="circle-share-status" />
                    <span>Lesestatus &amp; Fortschritt teilen</span>
                  </label>
                  <label class="checkbox-row">
                    <input type="checkbox" id="circle-share-ratings" />
                    <span>Bewertungen &amp; Notizen teilen</span>
                  </label>
                  <label class="checkbox-row">
                    <input type="checkbox" id="circle-share-quotes" />
                    <span>Geteilte Zitate im Kreis anzeigen</span>
                  </label>
                  <label class="checkbox-row">
                    <input type="checkbox" id="circle-share-wishlist" />
                    <span>Wunschliste im Kreis anzeigen</span>
                  </label>
                </div>
                <div class="form-actions" style="justify-content:flex-start;">
                  <button type="submit" class="btn btn--primary btn--sm">Kreis-Einstellungen speichern</button>
                </div>
              </form>
            ` : ''}
          </div>
        </details>

        <details class="tools-section" id="tools-sec-sync">
          <summary class="tools-section-head">
            <span class="tools-section-title">E-Reader Sync (OPDS &amp; KOReader KOSync)</span>
            <span class="tools-section-meta">OPDS 1.2 · Fortschritt</span>
          </summary>
          <div class="tools-section-body tools-two-col">
            <div class="tools-subcard">
              <div class="panel-head" style="margin-bottom:10px;">
                <h4 class="shelf-title" style="font-size:15px;">OPDS 1.2 Katalog</h4>
                <div style="display:flex;gap:6px;align-items:center;">
                  <span class="conn-pill" id="tools-opds-status"><span class="conn-dot"></span>Prüfe …</span>
                  <button type="button" class="btn btn--outline btn--sm" id="btn-refresh-sync-status" title="Verbindungsstatus aktualisieren">↻</button>
                </div>
              </div>
              <div class="file-row" style="margin-bottom:10px;">
                <code class="file-row-name" id="tools-opds-url">${esc(opdsUrl)}</code>
                <div class="file-row-actions">
                  <button type="button" class="btn btn--outline btn--sm" id="btn-copy-opds">Kopieren</button>
                  <a href="${esc(opdsUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn--outline btn--sm" id="link-open-opds">↗</a>
                </div>
              </div>
              <button type="button" class="btn btn--outline btn--sm" id="btn-rotate-sync-token">Token erneuern</button>
            </div>

            <div class="tools-subcard">
              <div class="panel-head" style="margin-bottom:10px;">
                <h4 class="shelf-title" style="font-size:15px;">KOReader Sync (KOSync)</h4>
                <span class="conn-pill" id="tools-ko-status"><span class="conn-dot"></span>Prüfe …</span>
              </div>
              <div class="file-row" style="margin-bottom:8px;">
                <span class="meta-label">Server</span>
                <code class="file-row-name">${esc(koUrl)}</code>
                <button type="button" class="btn btn--outline btn--sm" id="btn-copy-ko">Kopieren</button>
              </div>
              <div class="file-row">
                <span class="meta-label">Key</span>
                <code class="file-row-name" id="tools-ko-key">${esc(state.me?.username || '')} · ${esc(syncToken || '–')}</code>
                <button type="button" class="btn btn--outline btn--sm" id="btn-copy-ko-key">Kopieren</button>
              </div>
              <div class="continent-chips" id="tools-ko-devices" style="margin-top:10px;" hidden></div>
            </div>
          </div>
        </details>

        <details class="tools-section" id="tools-sec-maint">
          <summary class="tools-section-head">
            <span class="tools-section-title">Bibliothek &amp; Wartung</span>
            <span class="tools-section-meta">Duplikate · ${missingCovers} ohne Cover · Inbox</span>
          </summary>
          <div class="tools-section-body tools-three-col">
            <div class="tools-subcard">
              <div class="panel-head" style="margin-bottom:8px;">
                <h4 class="shelf-title" style="font-size:15px;">Duplikate erkennen</h4>
              </div>
              <p class="meta-label" style="margin:0 0 10px;">Lockerer Titel-Vergleich mit „Kein Duplikat“ &amp; Zusammenführen.</p>
              <button type="button" class="btn btn--primary btn--sm" id="btn-tools-duplicates">Duplikate erkennen</button>
            </div>

            <div class="tools-subcard">
              <div class="panel-head" style="margin-bottom:8px;">
                <h4 class="shelf-title" style="font-size:15px;">Cover nachladen</h4>
                <span class="meta-label">${missingCovers} offen</span>
              </div>
              <button type="button" class="btn btn--primary btn--sm" id="btn-backfill-covers">Prüfen &amp; nachladen</button>
              <div id="backfill-result" style="margin-top:10px;"></div>
            </div>

            <div class="tools-subcard">
              <div class="panel-head" style="margin-bottom:8px;">
                <h4 class="shelf-title" style="font-size:15px;">BookDrop / Inbox</h4>
                <span class="meta-label">${state.me?.features?.inbox_watch ? 'Auto' : 'Manuell'}</span>
              </div>
              <button type="button" class="btn btn--primary btn--sm" id="btn-scan-inbox">Inbox scannen</button>
              <div id="inbox-result" style="margin-top:10px;"></div>
            </div>
          </div>
        </details>

        <details class="tools-section" id="tools-sec-transfer">
          <summary class="tools-section-head">
            <span class="tools-section-title">Import &amp; Export</span>
            <span class="tools-section-meta">BookBuddy+ · Goodreads · CSV · JSON</span>
          </summary>
          <div class="tools-section-body tools-two-col">
            <div class="tools-subcard">
              <div class="panel-head" style="margin-bottom:10px;">
                <h4 class="shelf-title" style="font-size:15px;">CSV-Import</h4>
                <span class="meta-label">BookBuddy+ / Goodreads</span>
              </div>
              <form id="gr-form" style="display:flex;flex-wrap:wrap;gap:10px;align-items:flex-end;">
                <div class="field" style="flex:1 1 200px;">
                  <input type="file" id="gr-file" accept=".csv,text/csv" class="input" required />
                </div>
                <button type="submit" class="btn btn--primary btn--sm">Importieren</button>
                <div class="csv-phys-rule">
                  <label class="checkbox-row" style="margin:0;">
                    <input type="checkbox" id="gr-phys-unless" />
                    <span>Alle außer Tag/Regal als physisch markieren:</span>
                  </label>
                  <input type="text" id="gr-phys-tag" class="input input--sm" value="Kindle" placeholder="z. B. Kindle" aria-label="Ausgenommenes Tag oder Regal" />
                </div>
                <label class="checkbox-row" style="margin:0;flex:1 1 100%;">
                  <input type="checkbox" id="gr-only-existing" />
                  <span>Nur vorhandene Bücher aktualisieren (nicht gefundene am Ende manuell hinzufügen)</span>
                </label>
              </form>
              <div id="gr-result" style="margin-top:10px;"></div>
            </div>

            <div class="tools-subcard">
              <div class="panel-head" style="margin-bottom:10px;">
                <h4 class="shelf-title" style="font-size:15px;">Export</h4>
              </div>
              <p class="meta-label" style="margin:0 0 10px;">Vollständiger Datenexport deiner Bibliothek.</p>
              <div style="display:flex;flex-wrap:wrap;gap:8px;">
                <a href="/api/export/bookbuddy.csv" class="btn btn--primary btn--sm">BookBuddy+ CSV</a>
                <a href="/api/export/csv" class="btn btn--outline btn--sm">CSV</a>
                <a href="/api/export/json" download="bibliothek-export.json" class="btn btn--outline btn--sm">JSON</a>
              </div>
            </div>
          </div>
        </details>
      </div>
    `;

    function syncVisibilitySummary() {
      const el = $('#prof-visibility-summary', body);
      if (!el) return;
      const libPub = $('#prof-public', body).checked;
      const wlPub = $('#prof-public-wishlist', body).checked;
      const sugPub = $('#prof-suggestions', body).checked;
      el.textContent = `Aktuelle Sichtbarkeit: Bibliothek ${libPub ? 'Öffentlich' : 'Privat'} · Wunschliste ${wlPub ? 'Öffentlich' : 'Privat'} · Buchvorschläge ${sugPub ? 'Aktiv' : 'Aus'}`;
    }

    const adminDropsHost = $('#tools-public-drops-body', body);
    if (adminDropsHost && state.me?.is_admin) {
      let dropsLoaded = false;
      const loadDrops = () => {
        if (dropsLoaded) return;
        dropsLoaded = true;
        renderPublicDropsManager(adminDropsHost);
      };
      if (hasOpenReqs) loadDrops();
      $('#tools-sec-drops', body)?.addEventListener('toggle', (e) => {
        if (e.currentTarget.open) loadDrops();
      });
    }

    const jobsHost = $('#tools-jobs-body', body);
    if (jobsHost) renderJobsBackupPanel(jobsHost);

    const annasHost = $('#tools-annas-body', body);
    if (annasHost) {
      let annasLoaded = false;
      $('#tools-sec-annas', body)?.addEventListener('toggle', (e) => {
        if (e.currentTarget.open && !annasLoaded) {
          annasLoaded = true;
          renderAnnasStatusPanel(annasHost);
        }
      });
    }

    $('#btn-tools-duplicates', body)?.addEventListener('click', () => openDuplicatesModal());
    syncVisibilitySummary();

    function fmtIsoAgo(iso) {
      if (!iso) return '';
      const ts = Math.floor(Date.parse(iso) / 1000);
      if (Number.isNaN(ts)) return '';
      return fmtRelativeAgo(ts);
    }

    function paintSyncStatus(meData) {
      const s = meData?.sync_status || {};
      const opdsEl = $('#tools-opds-status', body);
      const koEl = $('#tools-ko-status', body);
      const devWrap = $('#tools-ko-devices', body);
      if (opdsEl) {
        const ago = fmtIsoAgo(s.last_opds_at);
        opdsEl.className = `conn-pill ${s.opds_connected ? 'conn-pill--ok' : ''}`;
        opdsEl.innerHTML = s.opds_connected
          ? `<span class="conn-dot"></span>Verbunden · ${esc(s.last_opds_client || 'OPDS')}${ago ? ` (${esc(ago)})` : ''}`
          : '<span class="conn-dot"></span>Noch nicht verbunden';
      }
      if (koEl) {
        const ago = fmtIsoAgo(s.last_kosync_at);
        koEl.className = `conn-pill ${s.kosync_connected ? 'conn-pill--ok' : ''}`;
        koEl.innerHTML = s.kosync_connected
          ? `<span class="conn-dot"></span>Verbunden · ${esc(s.last_kosync_device || 'KOReader')}${ago ? ` (${esc(ago)})` : ''}`
          : '<span class="conn-dot"></span>Noch nicht verbunden';
      }
      if (devWrap) {
        const devs = s.kosync_devices || [];
        if (devs.length) {
          devWrap.hidden = false;
          devWrap.innerHTML = devs.map((d) => `
            <span class="continent-chip">
              <strong>${esc(d.device)}</strong>
              <span class="meta-label">${esc(fmtRelativeAgo(d.last_ts))}</span>
            </span>
          `).join('');
        } else {
          devWrap.hidden = true;
        }
      }
    }

    async function refreshSyncStatus(showToast = false) {
      try {
        const fresh = await api.me();
        state.me = fresh;
        paintSyncStatus(fresh);
        if (showToast) toast('Verbindungsstatus aktualisiert.', 'ok');
      } catch {
        paintSyncStatus(state.me);
      }
    }
    paintSyncStatus(state.me);
    refreshSyncStatus(false);
    $('#btn-refresh-sync-status', body)?.addEventListener('click', () => refreshSyncStatus(true));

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

    const circleForm = $('#circle-settings-form', body);
    if (circleForm) {
      api.circleSettings().then((s) => {
        if (!s) return;
        const modeEl = $('#circle-catalog-mode', body);
        if (modeEl) modeEl.value = s.catalog_mode || 'private';
        const stEl = $('#circle-share-status', body);
        if (stEl) stEl.checked = Boolean(s.share_reading_status);
        const rtEl = $('#circle-share-ratings', body);
        if (rtEl) rtEl.checked = Boolean(s.share_ratings);
        const qtEl = $('#circle-share-quotes', body);
        if (qtEl) qtEl.checked = Boolean(s.share_quotes);
        const wlEl = $('#circle-share-wishlist', body);
        if (wlEl) wlEl.checked = Boolean(s.share_wishlist);
      }).catch(() => {});

      circleForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const btn = e.target.querySelector('button[type="submit"]');
        if (btn) btn.disabled = true;
        try {
          await api.updateCircleSettings({
            catalog_mode: $('#circle-catalog-mode', body).value,
            share_reading_status: $('#circle-share-status', body).checked,
            share_ratings: $('#circle-share-ratings', body).checked,
            share_quotes: $('#circle-share-quotes', body).checked,
            share_wishlist: $('#circle-share-wishlist', body).checked,
          });
          toast('Kreis-Einstellungen gespeichert.', 'ok');
        } catch (err) {
          toast(err.message, 'error');
        } finally {
          if (btn) btn.disabled = false;
        }
      });
    }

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

    function cleanFilenameGuess(name) {
      return String(name || '')
        .split('/').pop()
        .replace(/\.[^.]+$/, '')
        .replace(/[_]+/g, ' ')
        .trim();
    }

    $('#btn-scan-inbox', body).addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      try {
        const rep = await api.scanInbox();
        const failedList = rep.failed || [];
        const inboxEl = $('#inbox-result', body);
        inboxEl.innerHTML = `
          <p class="meta-label">Geprüft: ${rep.scanned} · Importiert: ${rep.imported} · Duplikate: ${rep.duplicates}${failedList.length ? ` · Fehler: ${failedList.length}` : ''}</p>
          ${failedList.length ? `<button type="button" class="btn btn--primary btn--sm" id="btn-inbox-manual" style="margin-top:8px;">Nicht erkannte manuell hinzufügen (${failedList.length})</button>` : ''}
        `;
        if (failedList.length) {
          const fallbackItems = failedList.map((entry) => {
            const [fname, ...rest] = String(entry).split(':');
            return {
              source: fname.trim(),
              title: cleanFilenameGuess(fname),
              reason: rest.join(':').trim() || 'Import fehlgeschlagen',
            };
          });
          $('#btn-inbox-manual', inboxEl)?.addEventListener('click', () => {
            openImportManualModal(fallbackItems, 'Inbox: Bücher manuell hinzufügen');
          });
        }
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
      const physEnabled = Boolean($('#gr-phys-unless', body)?.checked);
      const physTag = ($('#gr-phys-tag', body)?.value || '').trim() || 'Kindle';
      const onlyExisting = Boolean($('#gr-only-existing', body)?.checked);
      const out = $('#gr-result', body);
      out.innerHTML = '<p class="meta-label">Importiere CSV …</p>';
      try {
        const opts = {};
        if (physEnabled) opts.physicalUnlessTag = physTag;
        if (onlyExisting) opts.onlyExisting = true;
        const rep = await api.importCsv(f, opts);
        const fmtLabels = {
          bookbuddy: 'BookBuddy+',
          goodreads: 'Goodreads',
          library: 'Bibliothek-CSV',
          generic: 'CSV',
        };
        const fmt = fmtLabels[rep.format_detected] || rep.format_detected;
        const extras = [];
        if (rep.physical_updated > 0) extras.push(`Als physisch markiert: ${rep.physical_updated}`);
        if (rep.shelves_created > 0) extras.push(`Neue Regale: ${rep.shelves_created}`);
        if (rep.covers_queued > 0) extras.push(`Cover werden geladen: ${rep.covers_queued}`);
        const unresolved = rep.unresolved || [];
        out.innerHTML = `
          <p class="meta-label">Format: ${esc(fmt)} · Neu: ${rep.imported} · Aktualisiert: ${rep.updated} · Übersprungen: ${rep.skipped}${extras.length ? ` · ${extras.join(' · ')}` : ''}</p>
          ${unresolved.length ? `<button type="button" class="btn btn--primary btn--sm" id="btn-csv-manual-add" style="margin-top:8px;">Nicht gefundene Bücher manuell hinzufügen (${unresolved.length})</button>` : ''}
        `;
        await refreshLibrary();
        if (!location.hash || location.hash === '#/') renderOverview();
        toast(`${fmt}-Import abgeschlossen (${rep.imported} neu, ${rep.updated} aktualisiert${rep.physical_updated > 0 ? `, ${rep.physical_updated} physisch` : ''}).`, 'ok');
        if (unresolved.length) {
          const manualItems = unresolved.map((u) => ({
            ...u,
            source: `${fmt} · Zeile ${u.line}`,
            ownership: physEnabled ? 'physical' : 'none',
          }));
          $('#btn-csv-manual-add', out)?.addEventListener('click', () => {
            openImportManualModal(manualItems, `${fmt}: Nicht gefundene Bücher (${manualItems.length})`);
          });
          openImportManualModal(manualItems, `${fmt}: Nicht gefundene Bücher (${manualItems.length})`);
        }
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
  }, { wide: true });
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
    const annasEnabled = Boolean(state.me?.features?.annas_search);
    const tabs = opts.targetBookId
      ? [
          ...(annasEnabled ? [['annas', "Anna's Archive"]] : []),
          ['upload', 'Datei hochladen'],
        ]
      : [
          ['upload', 'Dateien hochladen'],
          ['scan', 'ISBN scannen'],
          ['search', 'Google / DNB / Hardcover'],
          ['gutenberg', 'Gutenberg (Gratis-EPUB)'],
          ...(annasEnabled ? [['annas', "Anna's Archive"]] : []),
          ['manual', 'Manuell anlegen'],
        ];
    const startTab = tabs.some(([id]) => id === initialTab) ? initialTab : tabs[0][0];

    body.innerHTML = `
      <div class="modal-tabs" role="tablist" aria-label="Hinzufügen-Modus">
        ${tabs.map(([id, lbl]) => `<button type="button" role="tab" class="modal-tab" data-atab="${id}" aria-selected="${id === startTab}">${lbl}</button>`).join('')}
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
      else if (tab === 'annas' && annasEnabled) renderAnnasTab(panel, opts);
      else if (tab === 'manual') renderManualTab(panel);
    }

    body.querySelectorAll('[data-atab]').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.atab)));
    wireTablistKeys(body, '[data-atab]', (b) => showTab(b.dataset.atab));
    showTab(startTab);
  });
}

function renderUploadTab(panel, targetBookId) {
  panel.innerHTML = `
    <div class="dropzone" id="modal-dropzone">
      <p class="serif-heading">${targetBookId ? 'E-Book hier ablegen' : 'E-Books, Ordner oder Kindle-ZIP'}</p>
      <p class="body-copy">${targetBookId
        ? '.epub, .mobi, .azw3 (wird direkt an dieses Buch angehängt).'
        : '.epub, .mobi, .azw3, ganze Ordner oder .zip (ZIPs werden direkt im Browser Buch für Buch entpackt & im Regal „Kindle“ abgelegt).'}</p>
      <div style="display:flex;flex-wrap:wrap;justify-content:center;gap:8px;">
        <label class="btn btn--primary" for="modal-file-input">${targetBookId ? 'Datei auswählen' : 'Dateien / .zip'}</label>
        ${targetBookId ? '' : '<label class="btn btn--outline" for="modal-folder-input">Ordner auswählen</label>'}
      </div>
      <input type="file" id="modal-file-input" multiple hidden />
      ${targetBookId ? '' : '<input type="file" id="modal-folder-input" webkitdirectory directory multiple hidden />'}
    </div>
    <div id="upload-results" class="result-list"></div>
  `;

  async function doUpload(files, opts = {}) {
    if (!files.length) return;
    const out = $('#upload-results', panel);
    out.innerHTML = `<p class="meta-label">Starte Upload von ${files.length} Datei(en) …</p>`;
    try {
      const results = await api.uploadBooks(files, targetBookId, ({ current, total, filename, phase }) => {
        out.innerHTML = `<p class="meta-label">${esc(phase || 'Verarbeite')} ${current} / ${total}: ${esc(filename)} …</p>`;
      }, opts);
      const okCount = results.filter((r) => r.ok).length;
      const errCount = results.length - okCount;
      const manualCandidates = results
        .filter((r) => !r.ok && !r.existing_id && r.filename && !String(r.filename).endsWith('(Hinweis)'))
        .map((r) => {
          const cleanTitle = String(r.filename || '')
            .split('/').pop()
            .replace(/\.[^.]+$/, '')
            .replace(/[_]+/g, ' ')
            .trim();
          return {
            source: r.filename,
            title: cleanTitle,
            reason: r.error || 'Datei konnte nicht importiert werden',
            ownership: 'digital',
          };
        });
      const summaryHtml = (results.length > 1 || errCount > 0)
        ? `
          <div class="panel" style="padding:12px 14px;display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;">
            <p class="meta-label" style="margin:0;">Import abgeschlossen: ${okCount} importiert${errCount ? ` · ${errCount} übersprungen/Fehler (Rest fortgeführt)` : ''}</p>
            ${manualCandidates.length ? `<button type="button" class="btn btn--primary btn--sm" id="btn-upload-manual-all">Nicht erkannte manuell hinzufügen (${manualCandidates.length})</button>` : ''}
          </div>`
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
      $('#btn-upload-manual-all', out)?.addEventListener('click', () => {
        openImportManualModal(manualCandidates, `Upload: Nicht erkannte Bücher (${manualCandidates.length})`);
      });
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
  $('#modal-file-input', panel).addEventListener('change', (e) => {
    doUpload([...(e.target.files || [])]);
    e.target.value = '';
  });
  $('#modal-folder-input', panel)?.addEventListener('change', (e) => {
    doUpload([...(e.target.files || [])], { shelf: 'Kindle', fromFolder: true });
    e.target.value = '';
  });
}

function renderScanTab(panel) {
  let batchMode = true;
  const queue = []; // { code, status: 'loading'|'found'|'not_found'|'error'|'saved', candidate, error, bookId }

  panel.innerHTML = `
    <div class="scanner-box">
      <video id="scan-video" playsinline muted></video>
      <div class="scanner-reticle" id="scan-reticle" aria-hidden="true"></div>
    </div>
    <p class="body-copy" id="scan-status" style="text-align:center;">Starte Kamera …</p>
    <div style="display:flex;flex-wrap:wrap;justify-content:center;gap:8px;align-items:center;">
      <button type="button" class="btn btn--primary btn--sm" id="btn-scan-mode" aria-pressed="true">✓ Serien-Scan</button>
      <button type="button" class="btn btn--outline btn--sm" id="btn-restart-cam">Kamera neu</button>
      <label class="btn btn--outline btn--sm" for="scan-photo-input">Foto</label>
      <input type="file" id="scan-photo-input" accept="image/*" capture="environment" hidden />
    </div>
    <form id="manual-isbn-form" class="form-grid" style="margin-top:8px;">
      <div class="field">
        <label for="scan-isbn-input">Oder ISBN direkt eingeben</label>
        <input id="scan-isbn-input" class="input" placeholder="978-3-…" inputmode="numeric" />
      </div>
      <div class="field" style="justify-content:flex-end;">
        <button type="submit" class="btn btn--primary" id="btn-isbn-submit">+ Zur Liste</button>
      </div>
    </form>
    <div id="scan-results" class="result-list"></div>
  `;

  const videoEl = $('#scan-video', panel);
  const reticleEl = $('#scan-reticle', panel);
  const statusEl = $('#scan-status', panel);
  const isbnInput = $('#scan-isbn-input', panel);
  const resultsEl = $('#scan-results', panel);
  const modeBtn = $('#btn-scan-mode', panel);
  const submitBtn = $('#btn-isbn-submit', panel);

  async function saveCandidate(c, { markRead = false, wishlist = false } = {}) {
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
      await api.updateReading(created.id, { status: 'read', finished_at: todayIso() });
    }
    return created;
  }

  function renderQueue() {
    if (!queue.length) {
      resultsEl.innerHTML = '';
      return;
    }
    const readyNew = queue.filter((it) => it.status === 'found' && it.candidate && !it.candidate.existing_book_id);
    const loadingCount = queue.filter((it) => it.status === 'loading').length;

    resultsEl.innerHTML = `
      <div class="scan-batch-bar">
        <span class="meta-label"><strong>${queue.length}</strong> gescannt${loadingCount ? ` · ${loadingCount} lädt …` : ''}</span>
        <div style="display:flex;flex-wrap:wrap;gap:6px;">
          <button type="button" class="btn btn--primary btn--sm" id="btn-batch-add" ${readyNew.length ? '' : 'disabled'}>Alle hinzufügen (${readyNew.length})</button>
          <button type="button" class="btn btn--outline btn--sm" id="btn-batch-wish" ${readyNew.length ? '' : 'disabled'}>+ Wunschliste</button>
          <button type="button" class="btn btn--outline btn--sm" id="btn-batch-read" ${readyNew.length ? '' : 'disabled'}>✓ Gelesen</button>
          <button type="button" class="btn btn--outline btn--sm" id="btn-batch-clear">Leeren</button>
        </div>
      </div>
      ${queue.map((it, idx) => {
        const c = it.candidate;
        if (it.status === 'loading') {
          return `
            <div class="result-card">
              <div class="result-thumb"></div>
              <div class="result-info">
                <div class="result-title">ISBN ${esc(it.code)}</div>
                <div class="result-meta">Suche Metadaten …</div>
              </div>
              <button type="button" class="icon-btn" data-q-del="${idx}" aria-label="Entfernen">✕</button>
            </div>`;
        }
        if (it.status === 'not_found' || it.status === 'error') {
          return `
            <div class="result-card">
              <div class="result-thumb"></div>
              <div class="result-info">
                <div class="result-title">ISBN ${esc(it.code)}</div>
                <div class="result-meta">${esc(it.error || 'Kein Treffer gefunden')}</div>
              </div>
              <button type="button" class="icon-btn" data-q-del="${idx}" aria-label="Entfernen">✕</button>
            </div>`;
        }
        const thumb = c?.cover_url
          ? `<img class="result-thumb" src="${api.proxyCoverUrl(c.cover_url)}" alt="${esc(c.title)}" loading="lazy" width="64" height="96" />`
          : '<div class="result-thumb"></div>';
        const bits = [
          (c?.authors || []).join(', '),
          c?.published_date,
          c?.isbn13 || it.code,
        ].filter(Boolean).join(' · ');
        const badge = it.status === 'saved'
          ? ' <span class="badge badge--read">Gespeichert ✓</span>'
          : (c?.existing_book_id ? ' <span class="badge badge--read">Bereits vorhanden</span>' : '');
        return `
          <div class="result-card">
            ${thumb}
            <div class="result-info">
              <div class="result-title">${esc(c?.title || it.code)}${badge}</div>
              <div class="result-meta">${esc(bits)}</div>
            </div>
            <div class="result-actions" style="display:flex;gap:6px;align-items:center;">
              ${it.status === 'found' && !c?.existing_book_id ? `<button type="button" class="btn btn--primary btn--sm" data-q-add="${idx}">+</button>` : ''}
              ${it.bookId || c?.existing_book_id ? `<a href="#/book/${esc(it.bookId || c.existing_book_id)}" class="btn btn--outline btn--sm" data-close-modal>Öffnen</a>` : ''}
              <button type="button" class="icon-btn" data-q-del="${idx}" aria-label="Entfernen">✕</button>
            </div>
          </div>`;
      }).join('')}
    `;

    resultsEl.querySelectorAll('[data-close-modal]').forEach((a) => a.addEventListener('click', closeModal));
    resultsEl.querySelectorAll('[data-q-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        queue.splice(Number(btn.dataset.qDel), 1);
        renderQueue();
      });
    });
    resultsEl.querySelectorAll('[data-q-add]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const it = queue[Number(btn.dataset.qAdd)];
        if (!it?.candidate) return;
        btn.disabled = true;
        try {
          const created = await saveCandidate(it.candidate);
          it.status = 'saved';
          it.bookId = created.id;
          await refreshLibrary();
          toast(`„${created.title}“ aufgenommen.`, 'ok');
          renderQueue();
        } catch (err) {
          btn.disabled = false;
          toast(err.message, 'error');
        }
      });
    });

    async function runBatch(opts, btnEl) {
      const targets = queue.filter((it) => it.status === 'found' && it.candidate && !it.candidate.existing_book_id);
      if (!targets.length) return;
      if (btnEl) btnEl.disabled = true;
      let added = 0;
      let failed = 0;
      for (const it of targets) {
        try {
          const created = await saveCandidate(it.candidate, opts);
          it.status = 'saved';
          it.bookId = created.id;
          added += 1;
        } catch {
          failed += 1;
        }
      }
      await refreshLibrary();
      renderQueue();
      if (!location.hash || location.hash === '#/') renderOverview();
      const label = opts.wishlist ? 'auf Wunschliste' : (opts.markRead ? 'als gelesen' : 'hinzugefügt');
      toast(`${added} ${added === 1 ? 'Buch' : 'Bücher'} ${label}${failed ? ` (${failed} Fehler)` : ''}.`, added ? 'ok' : 'error');
    }

    $('#btn-batch-add', resultsEl)?.addEventListener('click', (e) => runBatch({}, e.currentTarget));
    $('#btn-batch-wish', resultsEl)?.addEventListener('click', (e) => runBatch({ wishlist: true }, e.currentTarget));
    $('#btn-batch-read', resultsEl)?.addEventListener('click', (e) => runBatch({ markRead: true }, e.currentTarget));
    $('#btn-batch-clear', resultsEl)?.addEventListener('click', () => {
      queue.length = 0;
      renderQueue();
    });
  }

  async function enqueueIsbn(rawCode) {
    const code = String(rawCode || '').replace(/[^0-9Xx]/g, '').toUpperCase();
    if (!code) return;
    isbnInput.value = '';
    if (queue.some((it) => it.code === code)) {
      statusEl.textContent = `Bereits in der Liste: ${code}`;
      return;
    }
    const entry = { code, status: 'loading', candidate: null, error: null, bookId: null };
    queue.unshift(entry);
    renderQueue();
    try {
      const list = await api.lookupIsbn(code);
      if (list && list.length) {
        entry.status = 'found';
        entry.candidate = list[0];
      } else {
        entry.status = 'not_found';
        entry.error = 'Keine Metadaten gefunden';
      }
    } catch (err) {
      entry.status = 'error';
      entry.error = err.message;
    }
    renderQueue();
  }

  async function lookupSingle(code) {
    isbnInput.value = code;
    resultsEl.innerHTML = `<p class="meta-label">Suche Metadaten für ISBN ${esc(code)} …</p>`;
    try {
      const list = await api.lookupIsbn(code);
      renderCandidateAdder(resultsEl, list);
    } catch (err) {
      resultsEl.innerHTML = `<div class="alert-box">${esc(err.message)}</div>`;
    }
  }

  function handleDetected(code) {
    if (batchMode) {
      enqueueIsbn(code);
    } else {
      lookupSingle(code);
    }
  }

  state.activeScanner = createScanner({
    videoEl,
    statusEl,
    reticleEl,
    continuous: batchMode,
    onDetected: handleDetected,
  });
  state.activeScanner.start();

  modeBtn.addEventListener('click', () => {
    batchMode = !batchMode;
    modeBtn.setAttribute('aria-pressed', String(batchMode));
    modeBtn.className = batchMode ? 'btn btn--primary btn--sm' : 'btn btn--outline btn--sm';
    modeBtn.textContent = batchMode ? '✓ Serien-Scan' : 'Einzel-Scan';
    submitBtn.textContent = batchMode ? '+ Zur Liste' : 'Nachschlagen';
    state.activeScanner?.setContinuous(batchMode);
    if (batchMode) {
      renderQueue();
      state.activeScanner?.start();
    } else {
      resultsEl.innerHTML = '';
    }
  });

  $('#btn-restart-cam', panel).addEventListener('click', () => state.activeScanner?.start());
  $('#scan-photo-input', panel).addEventListener('change', (e) => {
    const f = e.target.files?.[0];
    if (f) state.activeScanner?.scanPhotoFile(f);
    e.target.value = '';
  });
  $('#manual-isbn-form', panel).addEventListener('submit', (e) => {
    e.preventDefault();
    if (isbnInput.value.trim()) handleDetected(isbnInput.value.trim());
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
      await api.updateReading(created.id, { status: 'read', finished_at: todayIso() });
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
    <p class="meta-label">70.000+ gemeinfreie Klassiker (Project Gutenberg · 1-Klick-EPUB).</p>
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
  const dlEnabled = state.me?.features?.annas_download;
  panel.innerHTML = `
    ${!dlEnabled ? `
      <div class="alert-box alert-box--info">
        <span>Mirrors werden automatisch über Wikipedia bezogen. Für 1-Klick-Import zusätzlich <code>ANNAS_SECRET_KEY</code> setzen.</span>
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
      const mirrorHost = String(data.base_url || '').replace(/^https?:\/\//, '');
      const mirrorInfo = mirrorHost
        ? `<p class="meta-label" style="margin-bottom:6px;">Mirror: <strong>${esc(mirrorHost)}</strong>${data.mirror_source === 'wikipedia' ? ' (via Wikipedia)' : ''}</p>`
        : '';
      if (!data.results.length) {
        box.innerHTML = `
          ${mirrorInfo}
          <div class="alert-box alert-box--info">
            <span>Keine Ergebnisse gefunden.</span>
            <a href="${esc(data.search_url)}" target="_blank" rel="noopener noreferrer" class="btn btn--outline btn--sm" style="align-self:flex-start;">Direkt im Browser suchen <span aria-hidden="true">↗</span></a>
          </div>`;
        return;
      }
      box.innerHTML = mirrorInfo + data.results.map((r, idx) => `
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
  if (opts.initialQuery) runAnnas();
}

function renderBookFormHtml(b = {}, submitLabel = 'Buch anlegen', isNew = false) {
  const defaultAdded = (b.added_at || b.created_at || todayIso()).slice(0, 10);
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
    api.listBooks({ scope: state.filter.scope, owner: state.filter.owner }),
    api.listShelves(),
    api.listQuotes().catch(() => []),
  ]);
  state.books = books;
  state.shelves = shelves;
  state.quotes = quotes;
}

function updateCircleBadges(count) {
  const n = Number(count) || 0;
  ['#circle-badge', '#circle-badge-desk', '#circle-badge-mob'].forEach((sel) => {
    const el = $(sel);
    if (!el) return;
    el.hidden = n <= 0;
    if (sel !== '#circle-badge') el.textContent = n > 0 ? String(n) : '';
  });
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
      me: state.me,
      toast,
      onQuotesChanged: (items) => { state.quotes = items; },
    });
  } else if (hash.startsWith('#/circle')) {
    if (!state.me || state.me.auth_mode === 'none') {
      location.replace('#/');
      return;
    }
    updateNavActive('circle');
    state.cleanupView = await renderCircleView({
      viewRoot,
      me: state.me,
      toast,
      onRefreshLibrary: refreshLibrary,
      onUnreadChange: updateCircleBadges,
    });
  } else if (hash.startsWith('#/feeds')) {
    // T23: Feeds-Bereich entfernt. Alte Links und Lesezeichen führen zu Entdecken.
    toast('Der Feeds-Bereich wurde entfernt. Empfehlungen findest du unter Entdecken.');
    location.replace('#/discover');
    return;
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

  // Ein einziger Schalter öffnet und schließt das Mobilmenü (T29). Die
  // Beschriftung folgt dem Zustand; Escape schließt und gibt den Fokus zurück.
  const menuBtn = $('#menu-btn');
  const syncMenuBtn = () => {
    const open = !$('#mobile-menu').hidden;
    menuBtn.setAttribute('aria-expanded', String(open));
    menuBtn.setAttribute('aria-label', open ? 'Menü schließen' : 'Menü öffnen');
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

  // Unauthenticated public storefront on '/' and '/u/<username>';
  // authenticated library app runs under '/app' (behind Authelia ForwardAuth).
  if (!window.location.pathname.startsWith('/app')) {
    await bootPublicView({ viewRoot, toast });
    return;
  }

  initSessionAuthHandler();
  initGlobalDrop();
  startProgressSync();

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
    if (me.auth_mode !== 'none') {
      document.querySelectorAll('[data-circle-nav]').forEach((el) => { el.hidden = false; });
      updateCircleBadges(me.circle_unread || 0);
    }
    await route();
  } catch (err) {
    const isUnauth = err instanceof ApiError && err.status === 401;
    viewRoot.innerHTML = `
      <div class="alert-box">
        <strong>${isUnauth ? 'Sitzung abgelaufen' : 'Verbindung fehlgeschlagen'}</strong>
        <span>${esc(err.message)}</span>
        <button type="button" class="btn btn--outline btn--sm" id="${isUnauth ? 'boot-relogin' : 'boot-retry'}" style="align-self:flex-start;">${isUnauth ? 'Neu anmelden' : 'Erneut versuchen'}</button>
      </div>`;
    if (isUnauth) {
      $('#boot-relogin')?.addEventListener('click', () => window.location.assign('/app'));
    } else {
      $('#boot-retry')?.addEventListener('click', boot);
    }
  }
}

boot();
