// Seitenleiste der angemeldeten App (T75). Desktop: einblendbare Spalte links oder rechts.
// Mobil (<= 960 px): Off-Canvas-Drawer über #menu-btn mit Fokusfalle, Esc und Abdunklung.
// Nicht auf öffentlichen Seiten und nicht im Reader (CSS: body.is-reader-mode).
// Reihenfolge: Konto und Darstellung oben, dann Suche, Ansicht und Aktionen, unten die Schnelllinks.

import { $, esc } from './ui.js';
import { initGlobalSearch } from './global-search.js';
import { readPrefs, writePrefs, applySidebarPrefs } from './ui-prefs.js';
import { modeSegmentHtml, logoutButtonHtml, performLogout } from './user-menu.js';

const MOBILE_MQ = window.matchMedia('(max-width: 960px)');
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
let ctx = null;
let lastFocus = null;

const ICO = {
  dice: '<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8" cy="8" r="1.2" fill="currentColor"/><circle cx="16" cy="16" r="1.2" fill="currentColor"/><circle cx="12" cy="12" r="1.2" fill="currentColor"/>',
  inbox: '<polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>',
  tag: '<path d="M20.59 13.41 13.42 20.58a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><line x1="7" y1="7" x2="7.01" y2="7"/>',
  layers: '<polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/>',
  upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>',
  sliders: '<line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/>',
  user: '<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
  scan: '<path d="M3 7V5a2 2 0 0 1 2-2h2"/><path d="M17 3h2a2 2 0 0 1 2 2v2"/><path d="M21 17v2a2 2 0 0 1-2 2h-2"/><path d="M7 21H5a2 2 0 0 1-2-2v-2"/><line x1="7" y1="12" x2="17" y2="12"/>',
};
const svg = (name) => `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICO[name]}</svg>`;

function template(state) {
  const isAdmin = Boolean(state.me?.is_admin);
  const pubHref = `/u/${encodeURIComponent(state.me?.username || '')}`;
  const showLogout = state.me?.auth_mode !== 'none';
  return `
    <div class="app-sidebar-inner">
      <div class="sb-mobile-head sb-mobile-only">
        <span class="meta-label">Menü</span>
        <button type="button" class="btn btn--outline btn--sm" id="sb-close" aria-label="Menü schließen" title="Menü schließen">✕</button>
      </div>
      <section class="sb-section sb-account" id="sb-account" aria-label="Konto">
        <span class="meta-label sb-label">Konto</span>
        <span class="sb-account-name" data-um-name>${esc(state.me?.display_name || state.me?.username || '')}</span>
        <nav class="sb-links" aria-label="Konto und Einstellungen">
          <a href="#/settings/profile" class="sb-link">${svg('user')}Profileinstellungen</a>
          <a href="#/settings/general" class="sb-link" id="btn-open-tools">${svg('sliders')}Generelle Einstellungen</a>
          <button type="button" class="sb-link sb-link-btn" data-tour-start title="Funktionen in einer kurzen Tour zeigen">${svg('layers')}Funktionen kennenlernen</button>
        </nav>
        <span class="meta-label sb-label">Darstellung</span>
        ${modeSegmentHtml('sb-mode')}
        ${showLogout ? `<div class="sb-logout">${logoutButtonHtml('btn-sb-logout')}</div>` : ''}
      </section>
      <section class="sb-section sb-search" aria-label="Suche">
        <div id="gs-root"></div>
      </section>
      <section class="sb-section" aria-label="Ansicht">
        <span class="meta-label sb-label">Ansicht</span>
        <div class="seg-group sb-view" role="group" aria-label="Regale oder normale Ansicht">
          <button type="button" data-sb-view="shelves" aria-pressed="false" title="Als horizontale Regale anzeigen">Regale</button>
          <button type="button" data-sb-view="grid" aria-pressed="false" title="Normale Ansicht als Cover-Raster" aria-label="Normale Ansicht">Normal</button>
        </div>
        <nav class="sb-shelves" id="sb-shelves" aria-label="Regal auswählen" hidden></nav>
      </section>
      <section class="sb-section" aria-label="Aktionen">
        <span class="meta-label sb-label">Aktionen</span>
        <div class="sb-actions">
          <button type="button" class="btn btn--outline btn--sm sb-action" id="btn-surprise" data-sb-action="surprise" title="Zufallsauswahl">${svg('dice')}<span class="btn-lbl">Zufall</span></button>
          <button type="button" class="btn btn--outline btn--sm sb-action" id="btn-open-suggestions" data-sb-action="suggestions" title="Buchvorschläge">${svg('inbox')}<span class="btn-lbl">Vorschläge</span><span class="btn-badge" id="sb-sug-badge" hidden></span></button>
          <button type="button" class="btn btn--outline btn--sm sb-action" id="btn-manage-shelves" data-sb-action="shelves" title="Regale verwalten">${svg('layers')}<span class="btn-lbl">Regale (<span id="sb-shelf-count">0</span>)</span></button>
          <button type="button" class="btn btn--outline btn--sm sb-action" id="btn-manage-tags" data-sb-action="tags" title="Tags verwalten">${svg('tag')}<span class="btn-lbl">Tags (<span id="sb-tag-count">0</span>)</span></button>
          ${isAdmin ? `<button type="button" class="btn btn--outline btn--sm sb-action" id="btn-open-public-requests" data-sb-action="public-requests" title="Öffentliche Buchanfragen &amp; Ablage">${svg('upload')}<span class="btn-lbl">Anfragen</span><span class="btn-badge" id="sb-req-badge" hidden></span></button>` : ''}
        </div>
        <div class="sb-actions sb-mobile-only">
          <button type="button" class="btn btn--outline btn--sm sb-action" id="btn-open-scan-mob" data-sb-action="scan" title="ISBN mit Kamera scannen">${svg('scan')}<span class="btn-lbl">ISBN scannen</span></button>
        </div>
      </section>
      <nav class="sb-links sb-footer-links" aria-label="Schnellzugriff">
        <a href="${esc(pubHref)}" target="_blank" rel="noopener" class="sb-link" title="Öffentliche Seite im neuen Tab öffnen">Öffentliche Seite <span aria-hidden="true">↗</span></a>
        <a href="/" class="sb-link" title="Öffentliche Startseite der Bibliothek">Startseite</a>
      </nav>
    </div>`;
}

function setBadge(sel, n) {
  const el = $(sel);
  if (!el) return;
  el.hidden = !(n > 0);
  el.textContent = n > 0 ? String(n) : '';
}

// Aktualisiert nur Zähler und Umschalter, ohne das Suchfeld neu zu rendern.
export function refreshSidebar() {
  if (!ctx) return;
  const { state } = ctx;
  setBadge('#sb-sug-badge', state.me?.pending_suggestions || 0);
  setBadge('#sb-req-badge', state.me?.is_admin ? (state.me?.open_public_requests || 0) : 0);
  const shelfCount = $('#sb-shelf-count');
  if (shelfCount) shelfCount.textContent = String(state.shelves?.length || 0);
  const tagCount = $('#sb-tag-count');
  if (tagCount) tagCount.textContent = String(state.tags?.length || 0);
  const view = state.filter?.view;
  document.querySelectorAll('[data-sb-view]').forEach((b) => {
    const isShelves = b.dataset.sbView === 'shelves';
    b.setAttribute('aria-pressed', String(isShelves ? view === 'shelves' : view === 'grid'));
  });
  renderShelfList(state, view === 'shelves');
}

// Regalauswahl unter „Ansicht“, nur im Regale-Modus. Neu geschrieben wird nur bei geänderten Daten.
let shelfListKey = '';
function renderShelfList(state, visible) {
  const host = $('#sb-shelves');
  if (!host) return;
  host.hidden = !visible;
  if (!visible) return;
  const active = state.filter?.shelf || 'all';
  const shelves = state.shelves || [];
  const key = active + '|' + shelves.map((sh) => `${sh.id}:${sh.name}:${sh.book_count}:${sh.is_pinned ? 1 : 0}`).join(',');
  if (key === shelfListKey) return;
  shelfListKey = key;
  const item = (id, label, count, pinned) => `
    <button type="button" class="sb-shelf" data-sb-shelf="${esc(id)}" aria-pressed="${active === id}"${active === id ? ' aria-current="true"' : ''}>
      <span class="sb-shelf-name">${pinned ? '<span aria-hidden="true">★ </span>' : ''}${esc(label)}</span>
      ${count == null ? '' : `<span class="sb-shelf-count">${count}</span>`}
    </button>`;
  const total = (state.books || []).filter((b) => b.is_mine !== false).length;
  const sorted = [...shelves].sort((a, b) => (b.is_pinned ? 1 : 0) - (a.is_pinned ? 1 : 0));
  host.innerHTML = item('all', 'Alle Regale', total, false)
    + sorted.map((sh) => item(sh.id, sh.name || 'Regal', sh.book_count ?? 0, sh.is_pinned)).join('');
}

function isDrawerLayout() {
  return MOBILE_MQ.matches;
}

function isDesktopOpen() {
  return document.documentElement.dataset.sidebar !== 'closed';
}

function syncToggles() {
  const desk = $('#btn-sidebar-toggle');
  if (desk) {
    const open = isDesktopOpen();
    desk.setAttribute('aria-expanded', String(open));
    desk.setAttribute('aria-label', open ? 'Seitenleiste ausblenden' : 'Seitenleiste einblenden');
    desk.title = open ? 'Seitenleiste ausblenden' : 'Seitenleiste einblenden';
  }
  const menu = $('#menu-btn');
  if (menu) {
    const open = document.body.classList.contains('sb-drawer-open');
    menu.setAttribute('aria-expanded', String(open));
    menu.setAttribute('aria-label', open ? 'Menü schließen' : 'Menü öffnen');
    menu.title = open ? 'Menü schließen' : 'Menü öffnen';
  }
}

export function openDrawer() {
  if (!isDrawerLayout()) return;
  lastFocus = document.activeElement;
  document.body.classList.add('sb-drawer-open');
  const scrim = $('#app-scrim');
  if (scrim) scrim.hidden = false;
  syncToggles();
  requestAnimationFrame(() => $('#sb-close')?.focus());
}

export function closeDrawer(restoreFocus = true) {
  if (!document.body.classList.contains('sb-drawer-open')) return;
  document.body.classList.remove('sb-drawer-open');
  const scrim = $('#app-scrim');
  if (scrim) scrim.hidden = true;
  syncToggles();
  if (restoreFocus) {
    const target = lastFocus?.isConnected ? lastFocus : $('#menu-btn');
    target?.focus();
  }
}

function toggleDrawer() {
  if (document.body.classList.contains('sb-drawer-open')) closeDrawer(true);
  else openDrawer();
}

function toggleDesktop() {
  const open = !isDesktopOpen();
  document.documentElement.dataset.sidebar = open ? 'open' : 'closed';
  writePrefs({ sidebarOpen: open });
  syncToggles();
}

function onClick(e) {
  const t = e.target instanceof Element ? e.target : null;
  if (!t) return;
  if (t.closest('#btn-sb-logout')) {
    performLogout(ctx.state.me);
    return;
  }
  const shelf = t.closest('[data-sb-shelf]');
  if (shelf) {
    closeDrawer(false);
    ctx.setShelf?.(shelf.dataset.sbShelf);
    return;
  }
  const view = t.closest('[data-sb-view]');
  if (view) {
    ctx.setView(view.dataset.sbView === 'shelves' ? 'shelves' : 'grid');
    return;
  }
  const action = t.closest('[data-sb-action]');
  if (action) {
    const fn = ctx.actions[action.dataset.sbAction];
    closeDrawer(false);
    fn?.();
    return;
  }
  if (t.closest('a[href^="#"]')) closeDrawer(false);
}

function onKeydown(e) {
  if (document.body.classList.contains('is-guided')) return;
  if (!document.body.classList.contains('sb-drawer-open')) return;
  if (!document.getElementById('modal-backdrop')?.hidden) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    closeDrawer(true);
    return;
  }
  if (e.key !== 'Tab') return;
  // Fokusfalle im Drawer: Tab wandert nicht in die Seite darunter.
  const aside = $('#app-sidebar');
  const items = [...aside.querySelectorAll(FOCUSABLE)].filter((el) => el.offsetParent !== null);
  if (!items.length) return;
  const first = items[0];
  const last = items[items.length - 1];
  if (e.shiftKey && (document.activeElement === first || !aside.contains(document.activeElement))) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && (document.activeElement === last || !aside.contains(document.activeElement))) {
    e.preventDefault();
    first.focus();
  }
}

// Name im Header: Seitenleiste zeigen und zum Abschnitt „Konto“ springen.
export function revealAccount() {
  if (isDrawerLayout()) openDrawer();
  else if (!isDesktopOpen()) toggleDesktop();
  const sec = $('#sb-account');
  if (!sec) return;
  requestAnimationFrame(() => {
    sec.scrollIntoView({ block: 'nearest' });
    sec.querySelector('a, button')?.focus({ preventScroll: true });
  });
}

// Die Seitenleiste beginnt direkt unter dem Header. Dessen Höhe steht in --site-header-h.
function syncHeaderHeight() {
  const header = document.getElementById('site-header');
  if (!header) return;
  const set = () => document.documentElement.style.setProperty('--site-header-h', `${header.offsetHeight}px`);
  set();
  if (typeof ResizeObserver === 'function') new ResizeObserver(set).observe(header);
}

// Baut die Seitenleiste einmal nach dem Login und verdrahtet Umschalter und Drawer.
export function initSidebar(deps) {
  ctx = deps;
  const aside = $('#app-sidebar');
  if (!aside) return;
  document.body.classList.add('has-app-sidebar');
  aside.innerHTML = template(deps.state);
  aside.hidden = false;
  syncHeaderHeight();
  initGlobalSearch({
    root: $('#gs-root', aside),
    state: deps.state,
    go: deps.go,
    ensureVisible: () => {
      if (isDrawerLayout()) openDrawer();
      else if (!isDesktopOpen()) toggleDesktop();
    },
  });
  aside.addEventListener('click', onClick);
  $('#sb-close', aside)?.addEventListener('click', () => closeDrawer(true));
  $('#btn-sidebar-toggle')?.addEventListener('click', toggleDesktop);
  $('#menu-btn')?.addEventListener('click', toggleDrawer);
  $('#app-scrim')?.addEventListener('click', () => closeDrawer(true));
  document.addEventListener('keydown', onKeydown);
  window.addEventListener('bib:sidebar-changed', () => { applySidebarPrefs(readPrefs()); syncToggles(); });
  MOBILE_MQ.addEventListener?.('change', () => { closeDrawer(false); syncToggles(); });
  const desk = $('#btn-sidebar-toggle');
  if (desk) desk.hidden = false;
  applySidebarPrefs(readPrefs());
  syncToggles();
  refreshSidebar();
}
