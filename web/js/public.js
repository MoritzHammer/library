// Public unauthenticated storefront: requires visitors to explicitly select a user
// (unless opened directly via /u/<username> or ?user=<username>), then displays their
// currently reading list, public library, public wishlist (ranked 1-10 with Thalia buy links),
// and book suggestion form.

import { api } from './api.js';
import { brandMarkGridSvg, brandMarkSvg } from './brand.js';
import { formatDate } from './dates.js';
import { coverFallbackHtml } from './ui.js';
import { getCoverPrefs } from './cover-prefs.js';

const $ = (sel, root = document) => root.querySelector(sel);

function esc(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function accentFor(str) {
  let h = 0;
  for (let i = 0; i < str.length; i += 1) h = (h * 31 + str.charCodeAt(i)) >>> 0;
  return ['red', 'blue', 'yellow', 'ink'][h % 4];
}

function fmtDateDe(ymd) {
  return formatDate(ymd, '');
}

function thaliaUrlFor(book) {
  const q = book.isbn13
    ? book.isbn13
    : [book.title, (book.authors || [])[0]].filter(Boolean).join(' ');
  return `https://www.thalia.de/suche?sq=${encodeURIComponent(q)}`;
}

function ownershipBadge(ownership) {
  if (ownership === 'both') return '<span class="badge badge--nofile">Beides</span>';
  if (ownership === 'digital') return '<span class="badge badge--nofile">Digital</span>';
  if (ownership === 'physical') return '<span class="badge badge--nofile">Physisch</span>';
  if (ownership === 'library') return '<span class="badge badge--library" title="Geliehen aus der Bücherei">Bücherei</span>';
  return '';
}

function reservationStorageKey(username, bookId) {
  return `lib_wl_res_${String(username || '').toLowerCase()}_${bookId}`;
}

function getOwnReserveToken(username, bookId) {
  try {
    return localStorage.getItem(reservationStorageKey(username, bookId)) || '';
  } catch {
    return '';
  }
}

function setOwnReserveToken(username, bookId, token) {
  try {
    const k = reservationStorageKey(username, bookId);
    if (token) localStorage.setItem(k, token);
    else localStorage.removeItem(k);
  } catch { /* ignore */ }
}

function renderPublicCard(book, mode = 'library', sortKey = 'added_desc', username = '') {
  const authors = (book.authors || []).join(', ') || 'Unbekannter Autor';
  const cover = book.has_cover && !getCoverPrefs().placeholdersForAll
    ? `<img class="book-cover-img" src="${api.publicCoverUrl(book)}" alt="Cover von ${esc(book.title)}" data-book-id="${esc(book.id)}" data-title="${esc(book.title)}" data-author="${esc(authors)}" data-accent="${accentFor(book.title)}" loading="lazy" width="360" height="540" />`
    : coverFallbackHtml({ id: book.id, title: book.title, author: authors, accent: accentFor(book.title) });

  const leftBadge = mode === 'reading'
    ? '<span class="badge badge--reading">Liest</span>'
    : mode === 'wishlist'
      ? (book.wishlist_rank
          ? `<span class="badge badge--wish" title="Wunsch-Priorität ${book.wishlist_rank} von 10">Wunsch ${book.wishlist_rank}/10</span>`
          : '<span class="badge badge--wish">Wunsch</span>')
      : book.status === 'read'
        ? '<span class="badge badge--read">Gelesen</span>'
        : book.status === 'reading'
          ? '<span class="badge badge--reading">Liest</span>'
          : book.status === 'abandoned'
            ? '<span class="badge badge--abandoned">Abgebrochen</span>'
            : '';
  const ownToken = mode === 'wishlist' ? getOwnReserveToken(username, book.id) : '';
  const rightBadge = mode === 'wishlist'
    ? (book.wishlist_reserved
        ? `<span class="badge badge--read" title="Bereits als Geschenk reserviert">${ownToken ? 'Reserviert (Du)' : 'Reserviert'}</span>`
        : '')
    : ownershipBadge(book.ownership);

  const progressBar = (mode === 'reading' && book.progress_pct != null)
    ? `<div class="cover-progress" title="Lesefortschritt ${book.progress_pct}%" aria-label="Lesefortschritt ${book.progress_pct}%"><div class="cover-progress-fill" style="width:${book.progress_pct}%"></div></div>`
    : '';

  const showAdded = mode === 'library' && (sortKey === 'added_desc' || sortKey === 'added_asc') && book.added_at;
  const footLeft = mode === 'reading' && book.current_page && book.page_count
    ? `${book.progress_pct}% · ${book.current_page}/${book.page_count} S.`
    : showAdded
      ? `${fmtDateDe(book.added_at)}${book.page_count ? ` · ${book.page_count} S.` : ''}`
      : book.page_count
        ? `${book.page_count} S.`
        : '';
  const footRight = book.rating ? `<span class="star-inline">${(book.rating / 2).toFixed(1).replace('.', ',')} ★</span>` : '';

  let wishlistActions = '';
  if (mode === 'wishlist') {
    const reserveBtn = book.wishlist_reserved
      ? (ownToken
          ? `<button type="button" class="btn btn--outline btn--sm wishlist-buy-btn" data-unreserve-wl="${esc(book.id)}" aria-label="Reservierung aufheben" title="Geschenk-Reservierung wieder aufheben">Freigeben</button>`
          : `<span class="wishlist-reserved-note">Bereits besorgt</span>`)
      : `<button type="button" class="btn btn--outline btn--sm wishlist-buy-btn" data-reserve-wl="${esc(book.id)}" data-reserve-title="${esc(book.title)}" aria-label="Als Geschenk reservieren" title="Dieses Buch spoilerfrei als Geschenk reservieren">Reservieren</button>`;
    wishlistActions = `
      <div class="wishlist-card-actions">
        <a href="${esc(thaliaUrlFor(book))}" target="_blank" rel="noopener noreferrer" class="btn btn--outline btn--sm wishlist-buy-btn" aria-label="Bei Thalia ansehen">Thalia <span aria-hidden="true">↗</span></a>
        ${reserveBtn}
      </div>`;
  }

  const detailHref = username
    ? `/u/${encodeURIComponent(username)}/book/${encodeURIComponent(book.id)}`
    : `#book-${encodeURIComponent(book.id)}`;

  if (mode === 'wishlist') {
    return `
      <article class="book-card book-card--wishlist${book.wishlist_reserved ? ' is-reserved' : ''}">
        <a class="book-card-link wishlist-card-main" href="${esc(detailHref)}" data-pub-book="${esc(book.id)}">
          <div class="book-cover-frame">
            ${cover}
            <div class="cover-badges">${leftBadge || '<span></span>'}${rightBadge}</div>
          </div>
          <div class="wishlist-card-body">
            <div class="book-title">${esc(book.title)}</div>
            <div class="book-author">${esc(authors)}</div>
            <div class="book-foot"><span>${esc(footLeft)}</span><span>${footRight}</span></div>
          </div>
        </a>
        ${wishlistActions}
      </article>`;
  }

  return `
    <article class="book-card">
      <a class="book-card-link" href="${esc(detailHref)}" data-pub-book="${esc(book.id)}">
        <div class="book-cover-frame">
          ${cover}
          <div class="cover-badges">${leftBadge || '<span></span>'}${rightBadge}</div>
          ${progressBar}
        </div>
        <div class="book-title">${esc(book.title)}</div>
        <div class="book-author">${esc(authors)}</div>
        <div class="book-foot"><span>${esc(footLeft)}</span><span>${footRight}</span></div>
      </a>
    </article>`;
}

// Anzahl Karten, die zuerst gerendert werden (T08). Suche und Zähler arbeiten
// immer auf dem vollständigen freigegebenen Bestand.
const LIBRARY_PAGE = 24;
const WISHLIST_PAGE = 8;

export async function bootPublicView({ viewRoot, toast }) {
  document.body.classList.add('is-public-view');
  $('#menu-btn')?.setAttribute('aria-controls', 'mobile-menu');
  const logoLink = $('.logo');
  if (logoLink) logoLink.setAttribute('href', '/');

  const bottomNav = $('#mobile-bottom-nav');
  if (bottomNav) bottomNav.hidden = true;

  // Höhe des klebenden Headers für die klebende Bereichsnavigation (T08).
  const siteHeader = $('#site-header');
  const syncHeaderHeight = () => {
    if (siteHeader) document.documentElement.style.setProperty('--site-header-h', `${siteHeader.offsetHeight}px`);
  };
  syncHeaderHeight();
  window.addEventListener('resize', syncHeaderHeight);

  function scrollToSection(id, focusId = null) {
    const target = document.getElementById(id);
    if (!target) return;
    target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    if (focusId) {
      setTimeout(() => {
        const el = document.getElementById(focusId);
        if (el) el.focus({ preventScroll: true });
      }, 250);
    }
  }

  function wirePublicAnchor(el, targetId, focusId = null) {
    if (!el) return;
    el.addEventListener('click', (e) => {
      if (!document.getElementById(targetId)) return;
      e.preventDefault();
      scrollToSection(targetId, focusId);
    });
  }

  const navTabs = $('.nav-tabs');
  if (navTabs) {
    navTabs.hidden = true;
    navTabs.style.display = 'none';
    navTabs.innerHTML = '';
  }
  const addBtn = $('#btn-open-add');
  if (addBtn) {
    const loginLink = document.createElement('a');
    loginLink.href = '/app';
    loginLink.className = 'btn btn--primary btn--sm';
    loginLink.id = 'btn-public-login';
    loginLink.textContent = 'Anmelden';
    addBtn.replaceWith(loginLink);
  }
  const mobileLinks = $('.mobile-links');
  if (mobileLinks) {
    mobileLinks.innerHTML = `
      <a href="#public-catalog" id="pub-mob-catalog">Bibliothek</a>
      <a href="#suggest-section" id="pub-mob-suggest" hidden>Buch vorschlagen</a>
    `;
    wirePublicAnchor($('#pub-mob-catalog'), 'public-catalog');
    wirePublicAnchor($('#pub-mob-suggest'), 'suggest-section', 'pub-sug-name');
    mobileLinks.querySelectorAll('a').forEach((a) => {
      a.addEventListener('click', () => {
        const mm = $('#mobile-menu');
        if (mm) mm.hidden = true;
        $('#menu-btn')?.setAttribute('aria-expanded', 'false');
      });
    });
  }
  const mobileActions = $('.mobile-menu-actions');
  if (mobileActions) {
    mobileActions.innerHTML = '<a href="/app" class="btn btn--primary">Anmelden (Verwaltung)</a>';
  }
  const footerStatus = $('#footer-status');
  if (footerStatus) footerStatus.textContent = 'Öffentliche Ansicht';

  const pubState = {
    users: [],
    drops: [],
    dropsEnabled: false,
    dropsPinRequired: false,
    dropsUnlocked: false,
    dropsTtlDays: 0,
    dropsPin: (() => {
      try { return sessionStorage.getItem('lib_drops_pin') || ''; } catch { return ''; }
    })(),
    dropsPinError: '',
    requestFormOpen: false,
    requestRows: [{ title: '', author: '' }, { title: '', author: '' }],
    requestName: '',
    requestNote: '',
    requestSuccessMsg: '',
    selectedUsername: null,
    selectedBookId: null,
    bookDetail: null,
    data: null,
    ownershipFilter: 'all', // all | physical | digital | library
    // T08: begrenzte Startmenge, weitere Karten per Schaltfläche.
    libraryLimit: LIBRARY_PAGE,
    wishlistLimit: WISHLIST_PAGE,
    sort: 'added_desc',
    query: '',
    userSearch: '',
  };

  function fmtSizeDe(bytes) {
    const n = Number(bytes || 0);
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
    return `${(n / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`;
  }

  async function refreshPublicDrops(explicitPin = null) {
    const pinToUse = explicitPin !== null ? String(explicitPin).trim() : pubState.dropsPin;
    try {
      if (explicitPin !== null && pinToUse) {
        try {
          await api.unlockPublicDrops(pinToUse);
        } catch (err) {
          pubState.dropsUnlocked = false;
          pubState.drops = [];
          pubState.dropsPinError = err?.status === 403
            ? 'PIN ist nicht korrekt.'
            : (err?.message || 'PIN konnte nicht geprüft werden.');
          return;
        }
      } else if (pinToUse) {
        try {
          await api.unlockPublicDrops(pinToUse);
        } catch {
          // Ignore stale sessionStorage PIN; GET /api/public/drops reflects current lock state.
        }
      }
      const res = await api.publicDrops(pinToUse);
      pubState.dropsEnabled = res?.enabled !== false;
      pubState.dropsPinRequired = pubState.dropsEnabled && Boolean(res?.pin_required);
      pubState.dropsUnlocked = pubState.dropsEnabled && res?.unlocked !== false;
      pubState.dropsTtlDays = Number(res?.ttl_days || 0);
      pubState.drops = pubState.dropsEnabled && Array.isArray(res?.files) ? res.files : [];
      if (!pubState.dropsEnabled) {
        pubState.requestFormOpen = false;
        pubState.dropsPinError = '';
      } else if (pubState.dropsUnlocked && pinToUse) {
        pubState.dropsPin = pinToUse;
        pubState.dropsPinError = '';
        try { sessionStorage.setItem('lib_drops_pin', pinToUse); } catch {}
      } else if (explicitPin !== null && pubState.dropsPinRequired && !pubState.dropsUnlocked) {
        pubState.dropsPinError = 'PIN ist nicht korrekt.';
      }
    } catch {
      pubState.dropsEnabled = false;
      pubState.dropsUnlocked = false;
      pubState.drops = [];
    }
  }

  function urlUsername() {
    const pathMatch = location.pathname.match(/^\/u\/([^/]+)/);
    return pathMatch ? decodeURIComponent(pathMatch[1]) : new URLSearchParams(location.search).get('user');
  }

  function urlBookId() {
    const pathMatch = location.pathname.match(/^\/u\/[^/]+\/book\/([^/]+)/);
    return pathMatch ? decodeURIComponent(pathMatch[1]) : null;
  }

  function updateSuggestNavVisibility() {
    const show = Boolean(pubState.data && pubState.data.user.accept_suggestions && !pubState.selectedBookId);
    const navSug = $('#pub-nav-suggest');
    const mobSug = $('#pub-mob-suggest');
    if (navSug) navSug.hidden = !show;
    if (mobSug) mobSug.hidden = !show;
  }

  async function loadUsersAndInitial() {
    viewRoot.innerHTML = '<div class="state-box"><p class="meta-label">Lade öffentliche Übersicht …</p></div>';
    try {
      const [users] = await Promise.all([api.publicUsers(), refreshPublicDrops()]);
      pubState.users = users;
      const selectable = pubState.users.filter((u) => u.public_profile || u.public_wishlist || u.accept_suggestions);

      // Only load a user automatically when explicitly specified in the URL (/u/<username> or ?user=<username>).
      const explicitUser = urlUsername();
      const explicitBookId = urlBookId();
      if (explicitUser) {
        const matched = selectable.find((u) => u.username.toLowerCase() === explicitUser.toLowerCase());
        if (matched) {
          pubState.selectedUsername = matched.username;
          pubState.data = await api.publicLibrary(matched.username);
          if (explicitBookId) {
            try {
              pubState.bookDetail = await api.publicBook(matched.username, explicitBookId);
              pubState.selectedBookId = explicitBookId;
            } catch {
              pubState.bookDetail = null;
              pubState.selectedBookId = null;
              toast('Dieses Buch ist nicht öffentlich verfügbar.', 'error');
            }
          }
        } else {
          pubState.selectedUsername = null;
          pubState.selectedBookId = null;
          pubState.bookDetail = null;
          pubState.data = null;
          toast(`Benutzer „${explicitUser}“ wurde nicht gefunden oder ist nicht öffentlich.`, 'error');
        }
      } else {
        pubState.selectedUsername = null;
        pubState.selectedBookId = null;
        pubState.bookDetail = null;
        pubState.data = null;
      }
      render();
    } catch (err) {
      viewRoot.innerHTML = `
        <div class="state-box">
          <div class="alert-box">${esc(err.message)}</div>
          <div class="form-actions"><button type="button" class="btn btn--primary" id="pub-retry" title="Öffentliche Ansicht erneut laden">Erneut versuchen</button></div>
        </div>`;
      $('#pub-retry', viewRoot)?.addEventListener('click', loadUsersAndInitial);
    }
  }

  async function selectUser(username, pushUrl = true) {
    pubState.selectedBookId = null;
    pubState.bookDetail = null;
    if (!username) {
      pubState.selectedUsername = null;
      pubState.data = null;
      if (pushUrl && location.pathname !== '/') {
        history.pushState(null, '', '/');
      }
      await refreshPublicDrops();
      render();
      return;
    }
    pubState.selectedUsername = username;
    pubState.ownershipFilter = 'all';
    pubState.sort = 'added_desc';
    pubState.query = '';
    pubState.libraryLimit = LIBRARY_PAGE;
    pubState.wishlistLimit = WISHLIST_PAGE;
    viewRoot.innerHTML = '<div class="state-box"><p class="meta-label">Lade Bibliothek …</p></div>';
    try {
      pubState.data = await api.publicLibrary(username);
      if (pushUrl) {
        history.pushState(null, '', `/u/${encodeURIComponent(username)}`);
      }
      render();
    } catch (err) {
      pubState.selectedUsername = null;
      pubState.data = null;
      toast(err.message, 'error');
      render();
    }
  }

  async function openPublicBook(bookId, pushUrl = true) {
    const username = pubState.selectedUsername;
    if (!username || !bookId) return;
    viewRoot.innerHTML = '<div class="state-box"><p class="meta-label">Lade Buchübersicht …</p></div>';
    try {
      pubState.bookDetail = await api.publicBook(username, bookId);
      pubState.selectedBookId = bookId;
      if (pushUrl) {
        history.pushState(null, '', `/u/${encodeURIComponent(username)}/book/${encodeURIComponent(bookId)}`);
      }
      window.scrollTo({ top: 0, behavior: 'instant' });
      render();
    } catch (err) {
      pubState.selectedBookId = null;
      pubState.bookDetail = null;
      toast(err.message || 'Buchübersicht konnte nicht geladen werden.', 'error');
      render();
    }
  }

  function closePublicBook(pushUrl = true) {
    pubState.selectedBookId = null;
    pubState.bookDetail = null;
    if (pushUrl && pubState.selectedUsername) {
      history.pushState(null, '', `/u/${encodeURIComponent(pubState.selectedUsername)}`);
    }
    window.scrollTo({ top: 0, behavior: 'instant' });
    render();
  }

  window.addEventListener('popstate', () => {
    const u = urlUsername();
    const bid = urlBookId();
    const sameUser = (u || null)?.toLowerCase() === (pubState.selectedUsername || null)?.toLowerCase();
    const sameBook = (bid || null) === (pubState.selectedBookId || null);
    // Ignore same-page anchor/hash jumps (e.g. #suggest-section) so scrolling is never reset.
    if (sameUser && sameBook) {
      return;
    }
    if (!u) {
      selectUser(null, false);
    } else if (sameUser && bid) {
      openPublicBook(bid, false);
    } else if (sameUser && !bid) {
      closePublicBook(false);
    } else {
      selectUser(u, false).then(() => {
        if (bid) openPublicBook(bid, false);
      });
    }
  });

  function filteredLibrary() {
    const list = pubState.data?.library || [];
    const q = pubState.query.trim().toLowerCase();
    const filtered = list.filter((b) => {
      if (pubState.ownershipFilter === 'physical' && b.ownership !== 'physical' && b.ownership !== 'both') return false;
      if (pubState.ownershipFilter === 'digital' && b.ownership !== 'digital' && b.ownership !== 'both') return false;
      if (pubState.ownershipFilter === 'library' && b.ownership !== 'library') return false;
      if (q) {
        const hay = `${b.title} ${(b.authors || []).join(' ')} ${(b.genres || []).join(' ')} ${b.series || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    const cmp = {
      added_desc: (a, b) => (b.added_at || '').localeCompare(a.added_at || '') || a.title.localeCompare(b.title, 'de'),
      added_asc: (a, b) => (a.added_at || '').localeCompare(b.added_at || '') || a.title.localeCompare(b.title, 'de'),
      title: (a, b) => a.title.localeCompare(b.title, 'de'),
      rating: (a, b) => (b.rating || 0) - (a.rating || 0) || a.title.localeCompare(b.title, 'de'),
    }[pubState.sort] || (() => 0);
    return [...filtered].sort(cmp);
  }

  function libraryCountText(shown, total) {
    return `${shown} von ${total}`;
  }

  function moreButtonHtml(id, shown, total, step) {
    if (shown >= total) return '';
    const next = Math.min(step, total - shown);
    return `<div class="pub-more"><button type="button" class="btn btn--outline btn--sm" id="${id}" title="Weitere Bücher in dieser Ansicht laden">Weitere ${next} anzeigen <span class="meta-label">(${shown} von ${total})</span></button></div>`;
  }

  function libraryGridHtml(list, username) {
    if (!list.length) {
      return '<div class="state-box" style="padding:24px;"><p class="body-copy">Keine Bücher für diesen Filter vorhanden. Setze Suche oder Besitzfilter zurück, um den gesamten Bestand zu sehen.</p></div>';
    }
    const shown = list.slice(0, pubState.libraryLimit);
    return `<div class="book-grid">${shown.map((b) => renderPublicCard(b, 'library', pubState.sort, username)).join('')}</div>`
      + moreButtonHtml('pub-library-more', shown.length, list.length, LIBRARY_PAGE);
  }

  function wishlistGridHtml(d) {
    if (!d.wishlist.length) {
      return `<div class="state-box" style="padding:24px;"><p class="body-copy">Die Wunschliste von ${esc(d.user.display_name)} ist aktuell leer.</p></div>`;
    }
    const shown = d.wishlist.slice(0, pubState.wishlistLimit);
    return `<div class="book-grid book-grid--wishlist">${shown.map((b) => renderPublicCard(b, 'wishlist', pubState.sort, d.user.username)).join('')}</div>`
      + moreButtonHtml('pub-wishlist-more', shown.length, d.wishlist.length, WISHLIST_PAGE);
  }

  // Nach "Weitere anzeigen" den Fokus auf die erste neue Karte setzen (Tastatur).
  function focusCardAt(container, index) {
    const cards = container.querySelectorAll('.book-grid > *');
    const target = cards[index]?.querySelector('a, button');
    if (target) target.focus();
  }

  function wireReserveButtons(container) {
    const d = pubState.data;
    if (!d) return;
    container.querySelectorAll('[data-reserve-wl]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const bookId = btn.dataset.reserveWl;
        const title = btn.dataset.reserveTitle || 'dieses Buch';
        if (!confirm(`„${title}“ als Geschenk reservieren?\n\nAndere Besucher sehen, dass es schon besorgt wird. ${d.user.display_name} selbst sieht davon nichts, damit die Überraschung bleibt.`)) {
          return;
        }
        btn.disabled = true;
        try {
          const res = await api.reserveWishlist(d.user.username, bookId, {});
          if (res?.cancel_token) {
            setOwnReserveToken(d.user.username, bookId, res.cancel_token);
          }
          const target = pubState.data?.wishlist?.find((x) => x.id === bookId);
          if (target) target.wishlist_reserved = true;
          toast('Als Geschenk reserviert (spoilerfrei).', 'ok');
          render();
        } catch (err) {
          toast(err.message, 'error');
          btn.disabled = false;
        }
      });
    });

    container.querySelectorAll('[data-unreserve-wl]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const bookId = btn.dataset.unreserveWl;
        const token = getOwnReserveToken(d.user.username, bookId);
        if (!token) return;
        btn.disabled = true;
        try {
          await api.cancelWishlistReservation(d.user.username, bookId, token);
          setOwnReserveToken(d.user.username, bookId, '');
          const target = pubState.data?.wishlist?.find((x) => x.id === bookId);
          if (target) target.wishlist_reserved = false;
          toast('Reservierung aufgehoben.', 'ok');
          render();
        } catch (err) {
          toast(err.message, 'error');
          btn.disabled = false;
        }
      });
    });
  }

  function wireLibraryMore() {
    $('#pub-library-more', viewRoot)?.addEventListener('click', () => {
      const prev = pubState.libraryLimit;
      pubState.libraryLimit += LIBRARY_PAGE;
      updateLibraryResults();
      focusCardAt($('#pub-library-grid', viewRoot), prev);
    });
  }

  function wireWishlistMore() {
    const d = pubState.data;
    $('#pub-wishlist-more', viewRoot)?.addEventListener('click', () => {
      const prev = pubState.wishlistLimit;
      pubState.wishlistLimit += WISHLIST_PAGE;
      const el = $('#pub-wishlist-grid', viewRoot);
      if (!el || !d) return;
      el.innerHTML = wishlistGridHtml(d);
      bindPublicBookLinks(el);
      wireReserveButtons(el);
      wireWishlistMore();
      focusCardAt(el, prev);
    });
  }

  // Einziger Aktualisierungspfad für Suche, Besitzfilter und Sortierung:
  // Trefferzahl, Raster und Leerzustand bleiben so immer konsistent und
  // der Fokus im Suchfeld bleibt erhalten, weil nicht neu gerendert wird.
  function updateLibraryResults() {
    const d = pubState.data;
    if (!d) return;
    const list = filteredLibrary();
    const countEl = $('#pub-library-count', viewRoot);
    if (countEl) countEl.textContent = libraryCountText(list.length, d.library.length);
    const gridEl = $('#pub-library-grid', viewRoot);
    if (gridEl) {
      gridEl.innerHTML = libraryGridHtml(list, d.user.username);
      bindPublicBookLinks(gridEl);
      wireLibraryMore();
    }
  }

  const DEFAULT_PUBLIC_TITLE = 'Bibliothek · E-Book-Archiv & Lesestatistik';

  /** Regale aus den Bestenlisten (T67): Daten einmal laden, dann im Speicher wiederverwenden. */
  async function mountFeaturedShelves(root) {
    try {
      if (!pubState.featured) {
        const res = await api.featuredShelves();
        pubState.featured = res.shelves || [];
      }
      const { renderFeaturedShelves } = await import('./booklists.js');
      const host = root.querySelector('#pub-featured-host');
      if (host) renderFeaturedShelves(host, pubState.featured);
    } catch {
      // Regale sind optional: ohne sie bleibt die Auswahl vollständig nutzbar.
    }
  }

  function renderUserPicker() {
    document.title = DEFAULT_PUBLIC_TITLE;
    const selectable = pubState.users.filter((u) => u.public_profile || u.public_wishlist || u.accept_suggestions);
    const q = pubState.userSearch.trim().toLowerCase();
    const visible = q
      ? selectable.filter((u) => u.display_name.toLowerCase().includes(q) || u.username.toLowerCase().includes(q))
      : selectable;
    const drops = pubState.drops || [];

    function syncRequestDraft() {
      const nameEl = $('#pub-req-name', viewRoot);
      const noteEl = $('#pub-req-note', viewRoot);
      if (nameEl) pubState.requestName = nameEl.value;
      if (noteEl) pubState.requestNote = noteEl.value;
      const rows = [...viewRoot.querySelectorAll('[data-req-row]')];
      if (rows.length) {
        pubState.requestRows = rows.map((row) => ({
          title: row.querySelector('[data-req-title]')?.value || '',
          author: row.querySelector('[data-req-author]')?.value || '',
        }));
      }
    }

    const dropsEnabled = pubState.dropsEnabled;
    const dropsLocked = !dropsEnabled || (pubState.dropsPinRequired && !pubState.dropsUnlocked);
    const pinParam = pubState.dropsPinRequired ? pubState.dropsPin : '';

    viewRoot.innerHTML = `
      <section id="public-catalog" class="pub-picker-shell">
        <div class="page-head">
          <div class="pub-hero">
            ${brandMarkGridSvg({ animated: true })}
            <div class="page-head-titles">
              <p class="meta-label">Öffentliche Ansicht</p>
              <h1 class="section-title">BIBLIOTHEK AUSWÄHLEN</h1>
            </div>
          </div>
          <div class="page-head-meta">
            ${dropsEnabled && !dropsLocked ? `
              <button type="button" class="btn btn--outline btn--sm" id="btn-pub-toggle-req" aria-expanded="${pubState.requestFormOpen}" title="${pubState.requestFormOpen ? 'Anfrageformular schließen' : 'Formular für Buchanfragen öffnen'}">
                ${pubState.requestFormOpen ? 'Anfrage schließen' : 'Bücher anfragen'}
              </button>
            ` : ''}
          </div>
        </div>

        <div id="pub-featured-host" class="pub-featured"></div>
        <div class="pub-picker-foot">
          <a href="/app" class="btn btn--outline btn--sm">Zur eigenen Verwaltung</a>
        </div>

        ${(dropsEnabled && !dropsLocked && pubState.requestFormOpen) ? `
          <section class="panel pub-req-panel" id="pub-req-section" aria-label="Bücher anfragen">
            <div class="panel-head">
              <h2 class="shelf-title">Bücher anfragen</h2>
            </div>
            <p class="meta-label" style="margin:0 0 12px;">Trage einen oder mehrere Buchtitel mit Autor ein. Nach dem Bereitstellen erscheinen die Dateien unten zum Download.</p>
            ${pubState.requestSuccessMsg ? `<div class="pub-req-ok">${esc(pubState.requestSuccessMsg)}</div>` : ''}
            <form id="pub-req-form" novalidate>
              <input type="text" name="website" id="pub-req-hp" tabindex="-1" autocomplete="off" style="position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);opacity:0;pointer-events:none;" aria-hidden="true" />
              <div class="pub-req-rows" id="pub-req-rows">
                ${pubState.requestRows.map((r, idx) => `
                  <div class="pub-req-row" data-req-row="${idx}">
                    <div class="field">
                      <label for="pub-req-title-${idx}">Buchtitel ${idx + 1} *</label>
                      <input type="text" id="pub-req-title-${idx}" class="input" data-req-title value="${esc(r.title)}" placeholder="Buchtitel ${idx + 1} *" />
                    </div>
                    <div class="field">
                      <label for="pub-req-author-${idx}">Autor ${idx + 1}</label>
                      <input type="text" id="pub-req-author-${idx}" class="input" data-req-author value="${esc(r.author)}" placeholder="Autor" />
                    </div>
                    ${pubState.requestRows.length > 1
                      ? `<button type="button" class="btn btn--outline btn--sm pub-req-rm" style="align-self:end;" data-req-remove="${idx}" aria-label="Buchtitel ${idx + 1} entfernen" title="Diese Buchzeile entfernen"><span aria-hidden="true">✕</span><span class="pub-req-rm-lbl" aria-hidden="true">Entfernen</span></button>`
                      : ''}
                  </div>
                `).join('')}
              </div>
              <div style="margin:10px 0 14px;">
                <button type="button" class="btn btn--outline btn--sm" id="btn-pub-req-add" title="Weiteres Buch zur Anfrage hinzufügen">+ Weiteres Buch</button>
              </div>
              <div class="form-grid" style="margin-bottom:12px;">
                <div class="field">
                  <label for="pub-req-name">Dein Name (optional)</label>
                  <input type="text" id="pub-req-name" class="input" maxlength="80" value="${esc(pubState.requestName)}" placeholder="z. B. Lisa" />
                </div>
                <div class="field">
                  <label for="pub-req-note">Hinweis (optional)</label>
                  <input type="text" id="pub-req-note" class="input" maxlength="500" value="${esc(pubState.requestNote)}" placeholder="z. B. Sprache oder Ausgabe" />
                </div>
              </div>
              <div id="pub-req-error" class="alert-box" hidden style="margin-bottom:10px;"></div>
              <button type="submit" class="btn btn--primary btn--sm" id="btn-pub-req-submit" title="Buchanfrage absenden">Anfrage absenden</button>
            </form>
          </section>
        ` : ''}

        ${dropsEnabled ? `
          <section class="panel" id="pub-drops-section" aria-label="Bereitgestellte E-Books">
            <div class="panel-head">
              <div>
                <h2 class="shelf-title">Bereitgestellte Bücher</h2>
                <span class="meta-label">
                  ${dropsLocked
                    ? 'PIN-geschützte Ablage &amp; Buchanfragen'
                    : `${drops.length === 1 ? '1 Datei verfügbar' : `${drops.length} Dateien verfügbar`}${pubState.dropsTtlDays > 0 ? ` · Ablauf nach ${pubState.dropsTtlDays} T.` : ''}`}
                </span>
              </div>
              <div style="display:flex;gap:8px;flex-wrap:wrap;">
                ${(!dropsLocked && drops.length) ? `<a href="${api.publicDropsZipUrl()}" download="bibliothek-ebooks.zip" class="btn btn--outline btn--sm" title="Alle bereitgestellten E-Books als ZIP herunterladen">Alle als ZIP herunterladen</a>` : ''}
              </div>
            </div>
            ${dropsLocked ? `
              <form id="pub-drops-pin-form" style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;">
                <label for="pub-drops-pin-input" class="meta-label">PIN</label>
                <input type="password" id="pub-drops-pin-input" class="input" style="flex:0 1 220px;" placeholder="PIN eingeben …" autocomplete="off" required />
                <button type="submit" class="btn btn--primary btn--sm" title="Öffentliche Ablage mit PIN freischalten">Freischalten</button>
                ${pubState.dropsPinError ? `<span class="meta-label" style="color:var(--red);">${esc(pubState.dropsPinError)}</span>` : ''}
              </form>
            ` : drops.length ? `
              <div class="pub-drop-list">
                ${drops.map((f) => `
                  <div class="pub-drop-row">
                    <div class="pub-drop-row-main">
                      <strong>${esc(f.title)}</strong>
                      ${f.author ? `<span class="meta-label">${esc(f.author)}</span>` : ''}
                      <span class="meta-label">${esc(f.original_name)} · ${fmtSizeDe(f.file_size)}</span>
                    </div>
                    <div class="pub-drop-row-actions">
                      <span class="badge ${f.is_mobi ? '' : 'badge--nofile'}">${esc((f.format || '?').toUpperCase())}</span>
                      <a href="${api.publicDropDownloadUrl(f.id)}" download="${esc(f.original_name)}" class="btn btn--outline btn--sm">Download</a>
                    </div>
                  </div>
                `).join('')}
              </div>
            ` : '<p class="meta-label">Aktuell sind keine Bücher zum Herunterladen hinterlegt. Über „Bücher anfragen“ kannst du dir Titel wünschen.</p>'}
          </section>
        ` : ''}

        <section class="panel">
          <div class="panel-head">
            <h2 class="shelf-title">Nutzer suchen &amp; auswählen</h2>
            <span class="meta-label">${selectable.length} ${selectable.length === 1 ? 'Profil' : 'Profile'} verfügbar</span>
          </div>
          ${selectable.length ? `
            <p class="body-copy" style="margin-bottom:16px;">
              Wähle explizit einen Benutzer aus, um dessen freigegebene Bibliothek oder Wunschliste anzusehen.
            </p>

            <form id="pub-user-lookup-form" style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin-bottom:16px;">
              <label for="pub-user-search" style="position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap;">Benutzer suchen</label>
              <input type="search" id="pub-user-search" class="input" style="flex:1 1 220px;" value="${esc(pubState.userSearch)}" placeholder="Nach Name oder Benutzername filtern …" aria-label="Benutzer suchen" />
              <button type="submit" class="btn btn--outline btn--sm" title="Ausgewählte oder gesuchte Bibliothek öffnen">Öffnen</button>
            </form>

            <div class="pub-user-list">
              ${visible.length ? visible.map((u) => {
                const parts = [];
                if (u.public_profile) parts.push(`${u.library_count} im Bestand`);
                if (u.public_wishlist) parts.push(`${u.wishlist_count} Wunschliste`);
                if (u.accept_suggestions) parts.push('Vorschläge aktiv');
                return `
                  <button type="button" class="pub-user-card" data-pick-user="${esc(u.username)}" title="Bibliothek von ${esc(u.display_name)} öffnen">
                    <span class="pub-user-card-main">
                      <strong>${esc(u.display_name)}</strong>
                      <span class="meta-label">@${esc(u.username)}</span>
                    </span>
                    <span class="meta-label">${esc(parts.join(' · ') || 'Öffentliches Profil')}</span>
                  </button>`;
              }).join('') : '<p class="body-copy">Kein passender Benutzer gefunden. Prüfe die Schreibweise oder leere das Suchfeld.</p>'}
            </div>
          ` : '<p class="meta-label">Noch keine öffentliche Bibliothek freigegeben. Sobald ein Nutzer sein Profil oder seine Wunschliste freigibt, erscheint es hier.</p>'}
        </section>
      </section>
    `;

    $('#pub-drops-pin-form', viewRoot)?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const val = $('#pub-drops-pin-input', viewRoot)?.value.trim() || '';
      if (!val) return;
      await refreshPublicDrops(val);
      renderUserPicker();
    });

    $('#btn-pub-toggle-req', viewRoot)?.addEventListener('click', () => {
      if (pubState.requestFormOpen) syncRequestDraft();
      pubState.requestFormOpen = !pubState.requestFormOpen;
      pubState.requestSuccessMsg = '';
      renderUserPicker();
      if (pubState.requestFormOpen) {
        const firstTitle = viewRoot.querySelector('[data-req-title]');
        firstTitle?.focus();
      }
    });

    $('#btn-pub-req-add', viewRoot)?.addEventListener('click', () => {
      syncRequestDraft();
      if (pubState.requestRows.length < 20) {
        pubState.requestRows.push({ title: '', author: '' });
        renderUserPicker();
        const inputs = viewRoot.querySelectorAll('[data-req-title]');
        inputs[inputs.length - 1]?.focus();
      }
    });

    viewRoot.querySelectorAll('[data-req-remove]').forEach((btn) => {
      btn.addEventListener('click', () => {
        syncRequestDraft();
        const idx = Number(btn.dataset.reqRemove);
        if (pubState.requestRows.length > 1) {
          pubState.requestRows.splice(idx, 1);
          renderUserPicker();
        }
      });
    });

    $('#pub-req-form', viewRoot)?.addEventListener('submit', async (e) => {
      e.preventDefault();
      syncRequestDraft();
      const errBox = $('#pub-req-error', viewRoot);
      const books = pubState.requestRows
        .map((r) => ({ title: r.title.trim(), author: r.author.trim() || null }))
        .filter((r) => r.title.length > 0);
      if (!books.length) {
        if (errBox) {
          errBox.textContent = 'Bitte gib mindestens einen Buchtitel ein.';
          errBox.hidden = false;
        }
        return;
      }
      const btn = $('#btn-pub-req-submit', viewRoot);
      if (btn) btn.disabled = true;
      if (errBox) errBox.hidden = true;
      try {
        const res = await api.submitPublicRequests({
          requester_name: pubState.requestName.trim() || null,
          note: pubState.requestNote.trim() || null,
          website: $('#pub-req-hp', viewRoot)?.value || '',
          books,
        }, pinParam);
        const count = res?.created || books.length;
        pubState.requestRows = [{ title: '', author: '' }, { title: '', author: '' }];
        pubState.requestNote = '';
        pubState.requestSuccessMsg = count === 1
          ? '1 Buch wurde angefragt.'
          : `${count} Bücher wurden angefragt.`;
        toast(pubState.requestSuccessMsg, 'ok');
        renderUserPicker();
      } catch (err) {
        if (errBox) {
          errBox.textContent = err.message;
          errBox.hidden = false;
        }
        if (btn) btn.disabled = false;
      }
    });

    const searchEl = $('#pub-user-search', viewRoot);
    searchEl?.addEventListener('input', (e) => {
      if (pubState.requestFormOpen) syncRequestDraft();
      pubState.userSearch = e.target.value;
      const pos = e.target.selectionStart;
      renderUserPicker();
      const again = $('#pub-user-search', viewRoot);
      if (again) { again.focus(); again.setSelectionRange(pos, pos); }
    });

    $('#pub-user-lookup-form', viewRoot)?.addEventListener('submit', (e) => {
      e.preventDefault();
      const qVal = pubState.userSearch.trim().toLowerCase();
      const exact = selectable.find((u) => u.username.toLowerCase() === qVal || u.display_name.toLowerCase() === qVal);
      if (exact) {
        selectUser(exact.username);
      } else if (visible.length === 1) {
        selectUser(visible[0].username);
      } else {
        toast('Bitte wähle einen Benutzer aus der Liste aus.', 'info');
      }
    });

    viewRoot.querySelectorAll('[data-pick-user]').forEach((btn) => {
      btn.addEventListener('click', () => selectUser(btn.dataset.pickUser));
    });
  }

  function bindPublicBookLinks(container) {
    container.querySelectorAll('[data-pub-book]').forEach((link) => {
      link.addEventListener('click', (e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        openPublicBook(link.dataset.pubBook);
      });
    });
  }

  function statusTextDe(status) {
    if (status === 'read') return 'Gelesen';
    if (status === 'reading') return 'Wird gerade gelesen';
    if (status === 'abandoned') return 'Abgebrochen';
    return 'Ungelesen';
  }

  function ownershipTextDe(ownership, onWishlist) {
    if (onWishlist && ownership === 'none') return 'Wunschliste';
    if (ownership === 'both') return 'Physisch & Digital';
    if (ownership === 'physical') return 'Physisch im Regal';
    if (ownership === 'digital') return 'Digitales E-Book';
    if (ownership === 'library') return 'Aus der Bücherei geliehen';
    return '';
  }

  function renderPublicBookDetail(book) {
    const rawAuthors = (book.authors || []).map((a) => String(a || '').trim()).filter(Boolean);
    const titleAuthors = rawAuthors.join(', ');
    document.title = [book.title, titleAuthors, book.user.display_name, 'Bibliothek'].filter(Boolean).join(' · ');
    const authors = titleAuthors || 'Unbekannter Autor';
    const coverHtml = book.has_cover && !getCoverPrefs().placeholdersForAll
      ? `<img class="book-cover-img" src="${api.publicCoverUrl(book, true)}" alt="Cover von ${esc(book.title)}" data-book-id="${esc(book.id)}" data-title="${esc(book.title)}" data-author="${esc(authors)}" data-accent="${accentFor(book.title)}" width="360" height="540" />`
      : coverFallbackHtml({ id: book.id, title: book.title, author: authors, accent: accentFor(book.title) });

    const eyebrowParts = [statusTextDe(book.status)];
    const ownLabel = ownershipTextDe(book.ownership, book.on_wishlist);
    if (ownLabel) eyebrowParts.push(ownLabel);
    if (book.series) {
      eyebrowParts.push(`Reihe: ${book.series}${book.series_index ? ' #' + String(book.series_index).replace(/\.0$/, '') : ''}`);
    }

    const ownToken = book.on_wishlist ? getOwnReserveToken(book.user.username, book.id) : '';
    let wishlistPanelHtml = '';
    if (book.on_wishlist) {
      const reserveControl = book.wishlist_reserved
        ? (ownToken
            ? `<button type="button" class="btn btn--outline btn--sm" id="pub-detail-unreserve" title="Geschenk-Reservierung aufheben">Reservierung aufheben</button>`
            : `<span class="badge badge--read">Bereits als Geschenk besorgt</span>`)
        : `<button type="button" class="btn btn--primary btn--sm" id="pub-detail-reserve" title="Dieses Buch spoilerfrei als Geschenk reservieren">Als Geschenk reservieren</button>`;
      wishlistPanelHtml = `
        <section class="panel" aria-label="Wunschliste und Geschenkoption">
          <div class="panel-head">
            <h2 class="shelf-title">Auf der Wunschliste</h2>
            ${book.wishlist_rank ? `<span class="badge badge--wish">Wunsch ${book.wishlist_rank}/10</span>` : ''}
          </div>
          <p class="body-copy" style="margin-bottom:14px;">
            Dieses Buch steht auf der Wunschliste von ${esc(book.user.display_name)}. Reservierungen bleiben für ${esc(book.user.display_name)} unsichtbar.
          </p>
          <div style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;">
            <a href="${esc(thaliaUrlFor(book))}" target="_blank" rel="noopener noreferrer" class="btn btn--outline btn--sm">Bei Thalia ansehen <span aria-hidden="true">↗</span></a>
            ${reserveControl}
          </div>
        </section>`;
    }

    viewRoot.innerHTML = `
      <section id="public-book-detail" aria-label="Buchübersicht">
        <a href="/u/${esc(encodeURIComponent(book.user.username))}" class="detail-back" id="pub-detail-back">
          <span aria-hidden="true">←</span> Zurück zur Übersicht von ${esc(book.user.display_name)}
        </a>

        <div class="detail-layout">
          <div class="detail-main">
            <div class="detail-main-head">
              <p class="meta-label">${esc(eyebrowParts.join(' · '))}</p>
              <h1 class="detail-title">${esc(book.title)}</h1>
              ${book.subtitle ? `<p class="detail-subtitle">${esc(book.subtitle)}</p>` : ''}
              <p class="detail-authors">${esc(authors)}</p>

              ${book.rating || (book.status === 'reading' && book.progress_pct != null) ? `
                <div style="display:flex;flex-wrap:wrap;gap:12px;align-items:center;margin-bottom:18px;">
                  ${book.rating ? `<span class="badge badge--read" title="Bewertung von ${esc(book.user.display_name)}">${(book.rating / 2).toFixed(1).replace('.', ',')} ★ Bewertung</span>` : ''}
                  ${book.status === 'reading' && book.progress_pct != null ? `<span class="badge badge--reading">Lesefortschritt: ${book.progress_pct}%${book.current_page && book.page_count ? ` (${book.current_page}/${book.page_count} S.)` : ''}</span>` : ''}
                </div>
              ` : ''}

              <div class="meta-strip">
                <div class="meta-cell">
                  <span class="meta-label">Seiten</span>
                  <strong>${book.page_count ? `${book.page_count}` : '–'}</strong>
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
                <div class="meta-cell">
                  <span class="meta-label">ISBN-13</span>
                  <strong>${esc(book.isbn13 || '–')}</strong>
                </div>
              </div>

              ${(book.genres && book.genres.length) ? `
                <div class="genre-list" aria-label="Genres">
                  ${book.genres.map((g) => `<span class="genre-chip">${esc(g)}</span>`).join('')}
                </div>
              ` : ''}
            </div>

            <section class="panel" aria-label="Inhalt und Beschreibung">
              <div class="panel-head"><h2 class="shelf-title">Inhalt</h2></div>
              <p class="body-copy">${book.description ? esc(book.description) : 'Für dieses Buch ist noch keine Beschreibung hinterlegt.'}</p>
            </section>

            ${wishlistPanelHtml}

            ${(book.series_books && book.series_books.length) ? `
              <section class="panel" aria-label="Weitere Bände dieser Reihe">
                <div class="panel-head">
                  <h2 class="shelf-title">Reihe: ${esc(book.series)}</h2>
                  <span class="meta-label">${book.series_books.length} weitere</span>
                </div>
                <div class="shelf-row">
                  ${book.series_books.map((sb) => renderPublicCard(sb, 'library', 'title', book.user.username)).join('')}
                </div>
              </section>
            ` : ''}
          </div>

          <aside class="detail-aside">
            <div class="detail-cover-wrap">
              <div class="book-cover-frame">${coverHtml}</div>
            </div>
          </aside>
        </div>
      </section>
    `;

    $('#pub-detail-back', viewRoot)?.addEventListener('click', (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      closePublicBook(true);
    });
    bindPublicBookLinks(viewRoot);

    $('#pub-detail-reserve', viewRoot)?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      if (!confirm(`„${book.title}“ als Geschenk reservieren?\n\nAndere Besucher sehen, dass es schon besorgt wird. ${book.user.display_name} selbst sieht davon nichts, damit die Überraschung bleibt.`)) {
        return;
      }
      btn.disabled = true;
      try {
        const res = await api.reserveWishlist(book.user.username, book.id, {});
        if (res?.cancel_token) setOwnReserveToken(book.user.username, book.id, res.cancel_token);
        book.wishlist_reserved = true;
        const wlItem = pubState.data?.wishlist?.find((x) => x.id === book.id);
        if (wlItem) wlItem.wishlist_reserved = true;
        toast('Als Geschenk reserviert (spoilerfrei).', 'ok');
        renderPublicBookDetail(book);
      } catch (err) {
        toast(err.message, 'error');
        btn.disabled = false;
      }
    });

    $('#pub-detail-unreserve', viewRoot)?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      const token = getOwnReserveToken(book.user.username, book.id);
      if (!token) return;
      btn.disabled = true;
      try {
        await api.cancelWishlistReservation(book.user.username, book.id, token);
        setOwnReserveToken(book.user.username, book.id, '');
        book.wishlist_reserved = false;
        const wlItem = pubState.data?.wishlist?.find((x) => x.id === book.id);
        if (wlItem) wlItem.wishlist_reserved = false;
        toast('Reservierung aufgehoben.', 'ok');
        renderPublicBookDetail(book);
      } catch (err) {
        toast(err.message, 'error');
        btn.disabled = false;
      }
    });
  }

  // Direkter Zugang zu den Bereichen (T08). Echte Anker: Tastatur, Direktlinks
  // (/u/name#public-library-section) und Zurück-Navigation funktionieren nativ.
  function sectionNavHtml(d) {
    const items = [];
    if (d.user.public_profile) items.push(['public-library-section', 'Bestand', d.library.length]);
    if (d.user.public_wishlist) items.push(['wishlist', 'Wunschliste', d.wishlist.length]);
    if (d.user.public_profile) items.push(['reading', 'Liest gerade', d.currently_reading.length]);
    if (items.length < 2) return '';
    return `<nav class="pub-section-nav" aria-label="Bereiche">
      ${items.map(([id, label, n]) => `<a href="#${id}" class="pub-section-link" data-section="${id}">${label} <span class="pub-section-count">${n}</span></a>`).join('')}
    </nav>`;
  }

  function focusHashSection() {
    const id = decodeURIComponent((location.hash || '').slice(1));
    if (!id) return;
    const el = document.getElementById(id);
    if (!el || !el.classList.contains('pub-section')) return;
    el.scrollIntoView({ block: 'start' });
    el.focus({ preventScroll: true });
  }
  window.addEventListener('hashchange', focusHashSection);

  function render() {
    updateSuggestNavVisibility();
    const d = pubState.data;
    if (!d) {
      renderUserPicker();
      mountFeaturedShelves(viewRoot);
      return;
    }
    if (pubState.selectedBookId && pubState.bookDetail) {
      renderPublicBookDetail(pubState.bookDetail);
      return;
    }

    document.title = d.user?.display_name ? `${d.user.display_name} · Bibliothek` : DEFAULT_PUBLIC_TITLE;

    const selectable = pubState.users.filter((u) => u.public_profile || u.public_wishlist || u.accept_suggestions);
    const filtered = filteredLibrary();

    const userSelectHtml = selectable.length > 1 ? `
      <label for="pub-user-select" class="meta-label">Nutzer</label>
      <select id="pub-user-select" class="select">
        ${selectable.map((u) => `<option value="${esc(u.username)}" ${u.username === pubState.selectedUsername ? 'selected' : ''}>${esc(u.display_name)}</option>`).join('')}
      </select>` : '';

    const metaParts = [];
    if (d.user.public_wishlist) {
      metaParts.push(`${d.wishlist.length} Wunschliste`);
    }
    if (d.user.public_profile) {
      metaParts.push(`${d.currently_reading.length} aktiv`, `${d.library.length} im Bestand`);
    } else {
      metaParts.push('Bibliothek privat');
    }

    viewRoot.innerHTML = `
      <section id="public-catalog">
        <div class="page-head">
          <div class="page-head-brand">
            ${brandMarkGridSvg({ className: 'brand-mark--user' })}
            <div class="page-head-titles">
              <p class="meta-label">Öffentliche Ansicht${metaParts.length ? ` · ${metaParts.join(' · ')}` : ''}</p>
              <h1 class="section-title">${esc(d.user.display_name)}</h1>
            </div>
          </div>
          <div class="page-head-meta">
            ${userSelectHtml}
            <button type="button" class="btn btn--outline btn--sm btn-icon-only" id="pub-change-user" aria-label="Auswahl aufheben" title="Auswahl aufheben">✕</button>
            ${d.user.accept_suggestions ? '<a href="#suggest-section" id="btn-pub-suggest" class="btn btn--outline btn--sm" title="Zum Vorschlagsformular springen">Buch vorschlagen</a>' : ''}
          </div>
        </div>

        ${sectionNavHtml(d)}

        ${d.user.public_wishlist ? `
          <section class="shelf-section pub-section" id="wishlist" aria-label="Wunschliste" tabindex="-1">
            <div class="shelf-header">
              <div class="shelf-header-left">
                <h2 class="shelf-title">Wunschliste</h2>
                <span class="meta-label">${d.wishlist.length} ${d.wishlist.length === 1 ? 'Buch' : 'Bücher'} · nach Priorität sortiert · Reservierungen bleiben für ${esc(d.user.display_name)} unsichtbar</span>
              </div>
            </div>
            <div id="pub-wishlist-grid">${wishlistGridHtml(d)}</div>
          </section>
        ` : ''}

        ${d.user.public_profile ? `
          <section class="shelf-section pub-section" id="reading" aria-label="Aktuell am Lesen" tabindex="-1">
            <div class="shelf-header">
              <div class="shelf-header-left">
                <h2 class="shelf-title">Aktuell am Lesen</h2>
                <span class="meta-label">${d.currently_reading.length} ${d.currently_reading.length === 1 ? 'Buch' : 'Bücher'}</span>
              </div>
            </div>
            ${d.currently_reading.length
              ? `<div class="book-grid">${d.currently_reading.map((b) => renderPublicCard(b, 'reading', pubState.sort, d.user.username)).join('')}</div>`
              : `<div class="state-box" style="padding:24px;"><p class="body-copy">${esc(d.user.display_name)} liest gerade kein Buch aktiv.</p></div>`}
          </section>

          <section class="shelf-section pub-section" id="public-library-section" aria-label="In der Bibliothek" tabindex="-1">
            <div class="shelf-header">
              <div class="shelf-header-left">
                <h2 class="shelf-title">In der Bibliothek</h2>
                <span class="meta-label" id="pub-library-count" aria-live="polite">${libraryCountText(filtered.length, d.library.length)}</span>
              </div>
            </div>
            <div class="toolbar">
              <div class="search-field">
                <label for="pub-filter-q" style="position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap;">Öffentliche Bibliothek durchsuchen</label>
                <input type="search" id="pub-filter-q" class="input" placeholder="Bibliothek durchsuchen …" value="${esc(pubState.query)}" aria-label="Öffentliche Bibliothek durchsuchen" />
              </div>
              <div class="seg-group" role="group" aria-label="Besitzart filtern">
                <button type="button" data-pub-own="all" aria-pressed="${pubState.ownershipFilter === 'all'}" title="Alle Bücher anzeigen">Alle</button>
                <button type="button" data-pub-own="physical" aria-pressed="${pubState.ownershipFilter === 'physical'}" title="Nur physische Bücher anzeigen">Physisch</button>
                <button type="button" data-pub-own="digital" aria-pressed="${pubState.ownershipFilter === 'digital'}" title="Nur digitale E-Books anzeigen">Digital</button>
                <button type="button" data-pub-own="library" aria-pressed="${pubState.ownershipFilter === 'library'}" title="Nur Bücher aus der Bücherei anzeigen">Bücherei</button>
              </div>
              <label for="pub-sort" style="position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap;">Sortierung</label>
              <select id="pub-sort" class="select" aria-label="Sortierung">
                <option value="added_desc" ${pubState.sort === 'added_desc' ? 'selected' : ''}>Hinzugefügt (Neueste)</option>
                <option value="added_asc" ${pubState.sort === 'added_asc' ? 'selected' : ''}>Hinzugefügt (Älteste)</option>
                <option value="title" ${pubState.sort === 'title' ? 'selected' : ''}>Titel A–Z</option>
                <option value="rating" ${pubState.sort === 'rating' ? 'selected' : ''}>Beste Bewertung</option>
              </select>
            </div>
            <div id="pub-library-grid">${libraryGridHtml(filtered, d.user.username)}</div>
          </section>
        ` : ''}
      </section>

      ${d.user.accept_suggestions ? `
        <section class="panel" id="suggest-section" aria-label="Buchvorschlag einreichen" style="margin-top:32px;">
          <div class="panel-head">
            <h2 class="shelf-title">Buch vorschlagen</h2>
            <span class="meta-label">Für ${esc(d.user.display_name)} · Name erforderlich</span>
          </div>
          <p class="body-copy" style="margin-bottom:16px;">
            Du kennst ein Buch, das in die Bibliothek von ${esc(d.user.display_name)} gehört? Suche es optional kurz heraus oder trage Titel und Autor direkt ein.
          </p>

          <form id="pub-search-form" style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin-bottom:14px;">
            <label for="pub-search-q" style="position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap;">Buch für Vorschlag suchen</label>
            <input type="search" id="pub-search-q" class="input" style="flex:1 1 240px;" placeholder="Optional: Buch online suchen (Titel, Autor oder ISBN) …" aria-label="Buch für Vorschlag suchen" />
            <button type="submit" class="btn btn--outline btn--sm" title="Buch online suchen, um Felder auszufüllen">Suchen</button>
          </form>
          <div id="pub-search-results" style="margin-bottom:16px;"></div>

          <form id="pub-suggest-form" novalidate>
            <input type="text" name="website" id="pub-sug-hp" tabindex="-1" autocomplete="off" style="position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);opacity:0;pointer-events:none;" aria-hidden="true" />
            <input type="hidden" id="pub-sug-target" value="${esc(d.user.username)}" />
            <div class="form-grid" style="margin-bottom:14px;">
              <div class="field">
                <label for="pub-sug-name">Dein Name *</label>
                <input type="text" id="pub-sug-name" class="input" required minlength="2" maxlength="80" placeholder="z. B. Lukas" autocomplete="name" />
              </div>
              <div class="field">
                <label for="pub-sug-title">Buchtitel *</label>
                <input type="text" id="pub-sug-title" class="input" required maxlength="200" placeholder="z. B. Hyperion" />
              </div>
              <div class="field">
                <label for="pub-sug-author">Autor</label>
                <input type="text" id="pub-sug-author" class="input" maxlength="160" placeholder="z. B. Dan Simmons" />
              </div>
              <div class="field">
                <label for="pub-sug-isbn">ISBN (optional)</label>
                <input type="text" id="pub-sug-isbn" class="input" maxlength="32" placeholder="978-…" />
              </div>
              <div class="field">
                <label for="pub-sug-pages">Seiten (optional)</label>
                <input type="number" id="pub-sug-pages" class="input" min="1" max="50000" />
              </div>
            </div>
            <input type="hidden" id="pub-sug-cover" />
            <input type="hidden" id="pub-sug-publisher" />
            <input type="hidden" id="pub-sug-pubdate" />

            <div class="field" style="margin-bottom:14px;">
              <label for="pub-sug-msg">Warum empfiehlst du dieses Buch? (optional)</label>
              <textarea id="pub-sug-msg" class="textarea" maxlength="600" placeholder="Kurze Nachricht oder Begründung …"></textarea>
            </div>
            <div class="form-actions">
              <button type="submit" class="btn btn--primary" id="pub-sug-submit" title="Buchvorschlag absenden">Vorschlag einreichen</button>
            </div>
            <div id="pub-sug-status" style="margin-top:12px;"></div>
          </form>
        </section>
      ` : ''}
    `;

    bindPublicBookLinks(viewRoot);
    // Direktlink mit Bereichsanker: nach dem ersten Rendern dorthin springen.
    if (!pubState.initialHashDone) {
      pubState.initialHashDone = true;
      focusHashSection();
    }

    $('#pub-user-select', viewRoot)?.addEventListener('change', (e) => {
      selectUser(e.target.value);
    });
    $('#pub-change-user', viewRoot)?.addEventListener('click', () => {
      selectUser(null);
    });
    wirePublicAnchor($('#btn-pub-suggest', viewRoot), 'suggest-section', 'pub-sug-name');

    const filterInput = $('#pub-filter-q', viewRoot);
    if (filterInput) {
      filterInput.addEventListener('input', (e) => {
        pubState.query = e.target.value;
        pubState.libraryLimit = LIBRARY_PAGE;
        updateLibraryResults();
      });
    }

    $('#pub-sort', viewRoot)?.addEventListener('change', (e) => {
      pubState.sort = e.target.value;
      pubState.libraryLimit = LIBRARY_PAGE;
      updateLibraryResults();
    });

    viewRoot.querySelectorAll('[data-pub-own]').forEach((btn) => {
      btn.addEventListener('click', () => {
        pubState.ownershipFilter = btn.dataset.pubOwn;
        pubState.libraryLimit = LIBRARY_PAGE;
        viewRoot.querySelectorAll('[data-pub-own]').forEach((b) => {
          b.setAttribute('aria-pressed', String(b.dataset.pubOwn === pubState.ownershipFilter));
        });
        updateLibraryResults();
      });
    });

    wireReserveButtons(viewRoot);
    wireLibraryMore();
    wireWishlistMore();

    $('#pub-search-form', viewRoot)?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const q = $('#pub-search-q', viewRoot).value.trim();
      const box = $('#pub-search-results', viewRoot);
      if (q.length < 2) {
        box.innerHTML = '<div class="alert-box">Bitte mindestens 2 Zeichen eingeben.</div>';
        return;
      }
      box.innerHTML = '<p class="meta-label">Suche Bücher …</p>';
      try {
        const res = await api.publicSearch(q);
        const items = res.items || [];
        if (!items.length) {
          box.innerHTML = '<p class="meta-label">Keine Treffer gefunden. Du kannst Titel und Autor einfach unten direkt eintragen.</p>';
          return;
        }
        box.innerHTML = `<div class="result-list">${items.map((it, idx) => `
          <div class="result-card">
            <div class="result-thumb" style="display:flex;align-items:center;justify-content:center;font-family:var(--font-serif);font-size:22px;color:var(--muted);" aria-hidden="true">${esc((it.title || '?').slice(0, 1).toUpperCase())}</div>
            <div class="result-info">
              <div class="result-title">${esc(it.title)}</div>
              <div class="result-meta">${esc((it.authors || []).join(', ') || 'Unbekannter Autor')}${it.page_count ? ` · ${it.page_count} S.` : ''}</div>
            </div>
            <div class="result-actions">
              <button type="button" class="btn btn--outline btn--sm" data-pick-sug="${idx}" title="Buchdaten in das Vorschlagsformular übernehmen">Übernehmen</button>
            </div>
          </div>`).join('')}</div>`;
        box.querySelectorAll('[data-pick-sug]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const it = items[Number(btn.dataset.pickSug)];
            $('#pub-sug-title', viewRoot).value = it.title || '';
            $('#pub-sug-author', viewRoot).value = (it.authors || []).join(', ');
            $('#pub-sug-isbn', viewRoot).value = it.isbn13 || '';
            $('#pub-sug-pages', viewRoot).value = it.page_count || '';
            $('#pub-sug-cover', viewRoot).value = it.cover_url || '';
            $('#pub-sug-publisher', viewRoot).value = it.publisher || '';
            $('#pub-sug-pubdate', viewRoot).value = it.published_date || '';
            box.innerHTML = `<p class="meta-label">Übernommen: ${esc(it.title)} – gib jetzt noch deinen Namen ein und sende den Vorschlag ab.</p>`;
            $('#pub-sug-name', viewRoot).focus();
          });
        });
      } catch (err) {
        box.innerHTML = `<div class="alert-box">${esc(err.message)}</div>`;
      }
    });

    $('#pub-suggest-form', viewRoot)?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const statusBox = $('#pub-sug-status', viewRoot);
      const suggesterName = $('#pub-sug-name', viewRoot).value.trim();
      const title = $('#pub-sug-title', viewRoot).value.trim();
      if (suggesterName.length < 2) {
        statusBox.innerHTML = '<div class="alert-box">Bitte gib deinen Namen an (mindestens 2 Zeichen), um einen Vorschlag einzureichen.</div>';
        $('#pub-sug-name', viewRoot).focus();
        return;
      }
      if (!title) {
        statusBox.innerHTML = '<div class="alert-box">Bitte gib einen Buchtitel an.</div>';
        $('#pub-sug-title', viewRoot).focus();
        return;
      }
      const btn = $('#pub-sug-submit', viewRoot);
      btn.disabled = true;
      statusBox.innerHTML = '<p class="meta-label">Sende Vorschlag …</p>';
      try {
        const target = $('#pub-sug-target', viewRoot).value;
        const pagesRaw = $('#pub-sug-pages', viewRoot).value.trim();
        await api.submitSuggestion({
          target_username: target,
          suggester_name: suggesterName,
          title,
          author: $('#pub-sug-author', viewRoot).value.trim() || null,
          isbn: $('#pub-sug-isbn', viewRoot).value.trim() || null,
          page_count: pagesRaw ? Number(pagesRaw) : null,
          cover_url: $('#pub-sug-cover', viewRoot).value.trim() || null,
          publisher: $('#pub-sug-publisher', viewRoot).value.trim() || null,
          published_date: $('#pub-sug-pubdate', viewRoot).value.trim() || null,
          message: $('#pub-sug-msg', viewRoot).value.trim() || null,
          website: $('#pub-sug-hp', viewRoot).value,
        });
        $('#pub-suggest-form', viewRoot).reset();
        $('#pub-search-results', viewRoot).innerHTML = '';
        statusBox.innerHTML = `<div class="panel" style="border-color:var(--green);padding:14px;"><p class="body-copy"><strong>Vielen Dank, ${esc(suggesterName)}!</strong> Dein Vorschlag „${esc(title)}“ wurde eingereicht.</p></div>`;
        toast('Buchvorschlag eingereicht.', 'ok');
      } catch (err) {
        statusBox.innerHTML = `<div class="alert-box">${esc(err.message)}</div>`;
      } finally {
        btn.disabled = false;
      }
    });
  }

  await loadUsersAndInitial();
}
