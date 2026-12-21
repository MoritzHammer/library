// Interne Bibliotheks-Kreise & Sharing (#/circle):
// Feed (mit Live-SSE), Lesekreis (Mitglieder & Kataloge) und Anfragen.

import { api } from './api.js';
import { formatDate } from './dates.js';
import { $, confirmDialog, esc, ICO, statusLabel } from './ui.js';
import { bindReadsList, readsListHtml } from './group-reads.js';

function fmtStars(rating) {
  if (!rating) return '';
  const full = Math.floor(rating / 2);
  const half = rating % 2 === 1;
  return '★'.repeat(full) + (half ? '½' : '') + '☆'.repeat(Math.max(0, 5 - full - (half ? 1 : 0)));
}

function fmtTime(iso) {
  if (!iso) return '';
  const datePart = formatDate(iso, '');
  const timePart = iso.length >= 16 ? iso.slice(11, 16) : '';
  return timePart ? `${datePart} · ${timePart}` : datePart;
}

function userLabel(displayName, username) {
  return (displayName && displayName.trim()) ? displayName.trim() : (username || 'Nutzer');
}

function requestStatusLabel(st) {
  switch (st) {
    case 'pending': return 'Offen';
    case 'approved': return 'Genehmigt';
    case 'declined': return 'Abgelehnt';
    case 'returned': return 'Zurückgegeben';
    default: return st;
  }
}

function catalogModeBadge(mode) {
  switch (mode) {
    case 'direct_clone': return 'Direktübernahme';
    case 'metadata': return 'Katalog (Anfrage)';
    default: return 'Nur Aktivität';
  }
}

function eventActionText(ev) {
  switch (ev.event_type) {
    case 'started': return 'liest jetzt';
    case 'finished': return 'hat beendet';
    case 'rated': return 'hat bewertet';
    case 'quoted': return 'hat ein Zitat geteilt aus';
    case 'added': return 'hat hinzugefügt';
    default: return 'Aktivität zu';
  }
}

function ownEventActionText(ev) {
  switch (ev.event_type) {
    case 'started': return 'liest jetzt';
    case 'finished': return 'hast beendet';
    case 'rated': return 'hast bewertet';
    case 'quoted': return 'hast ein Zitat geteilt aus';
    case 'added': return 'hast hinzugefügt';
    default: return 'hast Aktivität zu';
  }
}

const circleState = {
  tab: 'feed', // 'feed' | 'members' | 'reads' | 'requests'
  reads: null,
  selectedMemberId: null,
  memberSearch: '',
  members: [],
  catalog: null,
  feed: [],
  nextCursor: null,
  requests: { incoming: [], outgoing: [], unread_count: 0 },
  mySettings: null,
};

export async function renderCircleView({ viewRoot, me, toast, onRefreshLibrary, onUnreadChange, onOpenSettings }) {
  let disposed = false;
  let sse = null;
  let searchTimer = null;

  viewRoot.innerHTML = `
    <div class="page-head">
      <div>
        <h1 class="section-title">Lesekreis</h1>
      </div>
    </div>
    <div class="state-box"><p class="meta-label">Lade Lesekreis …</p></div>
  `;

  async function loadInitial() {
    const [feedRes, membersRes, reqRes, settingsRes] = await Promise.all([
      api.circleFeed(),
      api.circleMembers(),
      api.circleRequests(),
      api.circleSettings().catch(() => null),
    ]);
    circleState.feed = feedRes.items || [];
    circleState.nextCursor = feedRes.next_cursor ?? null;
    circleState.members = membersRes || [];
    circleState.requests = reqRes || { incoming: [], outgoing: [], unread_count: 0 };
    circleState.mySettings = settingsRes;
    if (typeof onUnreadChange === 'function') {
      onUnreadChange(circleState.requests.unread_count || 0);
    }
  }

  try {
    await loadInitial();
  } catch (err) {
    if (disposed) return () => {};
    const offline = (typeof navigator !== 'undefined' && navigator.onLine === false)
      || !err?.status
      || err?.status === 503;
    const msg = offline
      ? 'Der Lesekreis ist offline nicht verfügbar. Bitte Verbindung prüfen.'
      : (err?.message || 'Unbekannter Fehler.');
    viewRoot.innerHTML = `
      <div class="page-head">
        <div>
          <h1 class="section-title">Lesekreis</h1>
        </div>
      </div>
      <div class="alert-box" role="alert">
        <strong>${offline ? 'Offline' : 'Der Lesekreis konnte nicht geladen werden'}</strong>
        <span>${esc(msg)}</span>
      </div>
    `;
    return () => {};
  }

  if (disposed) return () => {};

  function connectSse() {
    if (typeof EventSource === 'undefined' || disposed) return;
    try {
      sse = new EventSource('/api/circle/stream', { withCredentials: true });
      sse.addEventListener('activity', (evt) => {
        if (disposed) return;
        try {
          const item = JSON.parse(evt.data);
          if (!circleState.feed.some((f) => f.id === item.id)) {
            circleState.feed.unshift(item);
            if (circleState.tab === 'feed') paint();
          }
        } catch { /* ignore parse error */ }
      });
      sse.addEventListener('activity-deleted', (evt) => {
        if (disposed) return;
        try {
          const { id } = JSON.parse(evt.data);
          const before = circleState.feed.length;
          circleState.feed = circleState.feed.filter((f) => f.id !== id);
          if (circleState.feed.length !== before && circleState.tab === 'feed') paint();
        } catch { /* ignore parse error */ }
      });
      sse.addEventListener('notification', async (evt) => {
        if (disposed) return;
        try {
          const data = JSON.parse(evt.data);
          if (typeof data.unread_count === 'number' && typeof onUnreadChange === 'function') {
            onUnreadChange(data.unread_count);
          }
          circleState.requests = await api.circleRequests();
          if (circleState.tab === 'reads') circleState.reads = await api.circleReads().catch(() => circleState.reads);
          if (circleState.tab === 'requests' || circleState.tab === 'reads') paint();
          else updateSubtabBadges();
        } catch { /* ignore */ }
      });
      sse.onerror = () => {
        if (!sse) return;
        if (disposed || sse.readyState === EventSource.CLOSED) {
          try { sse.close(); } catch { /* ignore */ }
          sse = null;
        }
      };
    } catch { /* EventSource optional */ }
  }

  function updateSubtabBadges() {
    const pendingIn = (circleState.requests.incoming || []).filter((r) => r.status === 'pending').length;
    const reqBadge = $('#circle-subtab-req-badge', viewRoot);
    if (reqBadge) {
      reqBadge.textContent = pendingIn > 0 ? String(pendingIn) : '';
      reqBadge.hidden = pendingIn === 0;
    }
  }

  async function addToWishlist(title, authors, isbn13) {
    const wlId = me?.wishlist_shelf_id || null;
    await api.createBook({
      title,
      authors: authors || [],
      isbn13: isbn13 || null,
      ownership: 'none',
      add_to_wishlist: true,
    });
    if (wlId) {
      // createBook already adds to default wishlist via add_to_wishlist: true
    }
    if (typeof onRefreshLibrary === 'function') await onRefreshLibrary();
    toast(`„${title}“ auf deine Wunschliste gesetzt.`, 'ok');
  }

  async function handleClone(bookId, title) {
    try {
      const res = await api.circleCloneBook(bookId);
      if (typeof onRefreshLibrary === 'function') await onRefreshLibrary();
      toast(`„${res.title || title}“ übernommen (${res.files_cloned} Datei${res.files_cloned === 1 ? '' : 'en'}).`, 'ok');
      if (circleState.selectedMemberId) {
        circleState.catalog = await api.circleMemberBooks(circleState.selectedMemberId, circleState.memberSearch);
      }
      const feedRes = await api.circleFeed();
      circleState.feed = feedRes.items || [];
      circleState.nextCursor = feedRes.next_cursor ?? null;
      paint();
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  function hasPendingOutgoing(bookId, requestType) {
    if (!bookId) return false;
    return (circleState.requests?.outgoing || []).some(
      (r) => r.book_id === bookId && r.request_type === requestType && r.status === 'pending',
    );
  }

  async function handleCreateRequest(bookId, requestType, title) {
    try {
      await api.circleCreateRequest({ book_id: bookId, request_type: requestType });
      toast(
        requestType === 'ebook_copy'
          ? `E-Book-Anfrage für „${title}“ gesendet.`
          : `Ausleih-Anfrage für „${title}“ gesendet.`,
        'ok',
      );
      circleState.requests = await api.circleRequests();
      updateSubtabBadges();
      paint();
    } catch (err) {
      toast(err.message, 'error');
      try {
        circleState.requests = await api.circleRequests();
        if (circleState.selectedMemberId != null) {
          circleState.catalog = await api.circleMemberBooks(circleState.selectedMemberId, circleState.memberSearch);
        } else if (circleState.tab === 'feed') {
          const feedRes = await api.circleFeed();
          circleState.feed = feedRes.items || [];
          circleState.nextCursor = feedRes.next_cursor ?? null;
        }
        paint();
      } catch { /* ignore refresh error */ }
    }
  }

  async function openMemberCatalog(userId) {
    circleState.selectedMemberId = userId;
    circleState.memberSearch = '';
    circleState.catalog = null;
    paint();
    try {
      circleState.catalog = await api.circleMemberBooks(userId, '');
    } catch (err) {
      toast(err.message, 'error');
      circleState.selectedMemberId = null;
    }
    if (!disposed) paint();
  }

  function renderFeedHtml() {
    if (!circleState.feed.length) {
      return `
        <div class="state-box">
          <h2 class="serif-heading">Noch keine Aktivitäten im Feed</h2>
          <p class="meta-label">Folge anderen Nutzern im Tab „Lesekreis“, um ihre Lektüre, Bewertungen und Zitate hier live zu sehen.</p>
          <button type="button" class="btn btn--outline btn--sm" id="circle-goto-members" style="margin-top:12px;" title="Zur Mitgliederliste im Lesekreis wechseln">Nutzer entdecken</button>
        </div>
      `;
    }
    return `
      <div class="circle-feed-grid">
        ${circleState.feed.map((ev) => {
          const actor = ev.is_own ? 'Du' : userLabel(ev.actor_display_name, ev.actor_username);
          const p = ev.payload || {};
          const title = p.title || 'Unbekanntes Buch';
          const authors = Array.isArray(p.authors) ? p.authors : [];
          const rating = p.rating ? fmtStars(p.rating) : '';
          const quoteText = p.quote_text || '';
          const pendingLoan = hasPendingOutgoing(ev.book_id, 'physical_loan');
          const pendingEbook = hasPendingOutgoing(ev.book_id, 'ebook_copy');
          const coverHtml = (ev.book_id && ev.has_cover)
            ? `<img class="circle-feed-cover" src="${esc(api.circleCoverUrl(ev.book_id, ev.cover_version, true))}" alt="" loading="lazy" width="56" height="84" />`
            : `<div class="circle-feed-cover circle-feed-cover--empty" aria-hidden="true">${esc(title.slice(0, 1).toUpperCase())}</div>`;

          return `
            <article class="circle-card${ev.is_own ? ' circle-card--own' : ''}">
              <div class="circle-card-top">
                ${coverHtml}
                <div class="circle-card-body">
                  <div class="circle-card-meta">
                    <strong>${esc(actor)}</strong>
                    <span>${esc(ev.is_own ? ownEventActionText(ev) : eventActionText(ev))}</span>
                    <span class="meta-label">${esc(fmtTime(ev.created_at))}</span>
                  </div>
                  <h3 class="circle-book-title">${esc(title)}</h3>
                  ${authors.length ? `<p class="meta-label">${esc(authors.join(', '))}</p>` : ''}
                  ${(ev.is_lent || pendingLoan) ? `
                    <div class="circle-pill-row">
                      ${ev.is_lent ? '<span class="chip-meta">Aktuell verliehen</span>' : ''}
                      ${!ev.is_lent && pendingLoan ? '<span class="chip-meta">Leihanfrage offen</span>' : ''}
                    </div>
                  ` : ''}
                  ${rating ? `<p class="circle-stars" aria-label="Bewertung ${(p.rating / 2).toFixed(1).replace('.', ',')} von 5 Sternen">${esc(rating)}</p>` : ''}
                  ${quoteText ? `<blockquote class="circle-quote">„${esc(quoteText)}“</blockquote>` : ''}
                </div>
              </div>
              ${ev.is_own ? `
                <div class="circle-card-actions">
                  <button type="button" class="btn btn--danger btn--sm btn-icon-only" data-feed-delete="${esc(ev.id)}" aria-label="Beitrag löschen" title="Beitrag löschen">${ICO.trash}</button>
                </div>
              ` : ''}
              ${ev.book_id && !ev.is_own ? `
                <div class="circle-card-actions">
                  ${ev.can_direct_clone ? `<button type="button" class="btn btn--outline btn--sm circle-touch-btn" data-clone-book="${esc(ev.book_id)}" data-book-title="${esc(title)}" title="Buch inklusive Datei direkt in eigene Bibliothek übernehmen">Übernehmen</button>` : ''}
                  ${ev.can_request_ebook ? (pendingEbook
                    ? '<button type="button" class="btn btn--outline btn--sm circle-touch-btn" disabled title="Deine Kopier-Anfrage ist noch offen">Kopie angefragt</button>'
                    : `<button type="button" class="btn btn--outline btn--sm circle-touch-btn" data-req-ebook="${esc(ev.book_id)}" data-book-title="${esc(title)}" title="E-Book-Kopie beim Besitzer anfragen">Kopie anfragen</button>`) : ''}
                  ${ev.can_request_loan ? (ev.is_lent
                    ? '<button type="button" class="btn btn--outline btn--sm circle-touch-btn" disabled title="Dieses Buch ist aktuell bereits verliehen">Aktuell verliehen</button>'
                    : (pendingLoan
                      ? '<button type="button" class="btn btn--outline btn--sm circle-touch-btn" disabled title="Deine Ausleih-Anfrage ist noch offen">Ausleihe angefragt</button>'
                      : `<button type="button" class="btn btn--outline btn--sm circle-touch-btn" data-req-loan="${esc(ev.book_id)}" data-book-title="${esc(title)}" title="Physische Ausleihe beim Besitzer anfragen">Ausleihe anfragen</button>`)) : ''}
                  ${(!ev.already_owned && !ev.is_own) ? `<button type="button" class="btn btn--outline btn--sm circle-touch-btn" data-wl-title="${esc(title)}" data-wl-authors="${esc(JSON.stringify(authors))}" title="Buch auf deine Wunschliste setzen">+ Wunschliste</button>` : '<span class="meta-label">Bereits in deiner Bibliothek</span>'}
                </div>
              ` : ''}
            </article>
          `;
        }).join('')}
      </div>
      ${circleState.nextCursor ? `
        <div class="circle-load-more">
          <button type="button" class="btn btn--outline" id="circle-feed-more" title="Weitere Aktivitäten aus dem Lesekreis laden">Ältere Aktivitäten laden</button>
        </div>
      ` : ''}
    `;
  }

  function renderMembersHtml() {
    if (circleState.selectedMemberId !== null) {
      if (!circleState.catalog) {
        return '<div class="state-box"><p class="meta-label">Lade Katalog …</p></div>';
      }
      const c = circleState.catalog;
      const name = userLabel(c.display_name, c.username);
      return `
        <div class="circle-catalog-head">
          <button type="button" class="btn btn--outline btn--sm circle-touch-btn" id="circle-back-members" title="Zurück zur Mitgliederübersicht"><span aria-hidden="true">←</span> Zurück zum Lesekreis</button>
          <div>
            <h2 class="shelf-title">${esc(name)}</h2>
            <span class="meta-label">${c.books.length} Bücher, ${esc(catalogModeBadge(c.catalog_mode))}</span>
          </div>
          <button type="button" class="btn ${c.is_following ? 'btn--outline' : 'btn--primary'} btn--sm circle-touch-btn" data-toggle-follow="${c.user_id}" data-following="${c.is_following ? '1' : '0'}" title="${c.is_following ? 'Diesem Nutzer nicht mehr folgen' : 'Diesem Nutzer folgen'}">
            ${c.is_following ? 'Entfolgen' : 'Folgen'}
          </button>
        </div>
        <div class="toolbar" style="margin-bottom:18px;">
          <div class="search-field">
            <label for="circle-catalog-search" style="position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap;">Katalog durchsuchen</label>
            <input type="search" id="circle-catalog-search" class="input" value="${esc(circleState.memberSearch)}" placeholder="Katalog von ${esc(name)} durchsuchen …" aria-label="Katalog durchsuchen" />
          </div>
        </div>
        ${c.books.length ? `
          <div class="circle-catalog-grid">
            ${c.books.map((b) => {
              const pendingLoan = hasPendingOutgoing(b.id, 'physical_loan');
              const pendingEbook = hasPendingOutgoing(b.id, 'ebook_copy');
              const cover = b.has_cover
                ? `<img class="circle-feed-cover" src="${esc(api.circleCoverUrl(b.id, b.cover_version, true))}" alt="" loading="lazy" width="56" height="84" />`
                : `<div class="circle-feed-cover circle-feed-cover--empty" aria-hidden="true">${esc(b.title.slice(0, 1).toUpperCase())}</div>`;
              return `
                <article class="circle-card">
                  <div class="circle-card-top">
                    ${cover}
                    <div class="circle-card-body">
                      <h3 class="circle-book-title">${esc(b.title)}</h3>
                      ${b.authors?.length ? `<p class="meta-label">${esc(b.authors.join(', '))}</p>` : ''}
                      <div class="circle-pill-row">
                        ${b.status ? `<span class="chip-meta">${esc(statusLabel(b.status))}${b.progress_percent != null && b.status === 'reading' ? ` · ${b.progress_percent}%` : ''}</span>` : ''}
                        ${b.rating ? `<span class="circle-stars" aria-label="Bewertung ${(b.rating / 2).toFixed(1).replace('.', ',')} von 5 Sternen">${esc(fmtStars(b.rating))}</span>` : ''}
                        ${b.formats?.length ? `<span class="chip-meta">${esc(b.formats.join(' / ').toUpperCase())}</span>` : ''}
                        ${b.ownership === 'physical' || b.ownership === 'both' ? '<span class="chip-meta">Physisch</span>' : ''}
                        ${b.is_lent ? '<span class="chip-meta">Aktuell verliehen</span>' : ''}
                        ${!b.is_lent && pendingLoan ? '<span class="chip-meta">Leihanfrage offen</span>' : ''}
                      </div>
                      ${b.notes ? `<p class="quote-note">${esc(b.notes)}</p>` : ''}
                    </div>
                  </div>
                  <div class="circle-card-actions">
                    ${b.can_direct_clone ? `<button type="button" class="btn btn--outline btn--sm circle-touch-btn" data-clone-book="${esc(b.id)}" data-book-title="${esc(b.title)}" title="Buch inklusive Datei direkt in eigene Bibliothek übernehmen">Übernehmen</button>` : ''}
                    ${b.can_request_ebook ? (pendingEbook
                      ? '<button type="button" class="btn btn--outline btn--sm circle-touch-btn" disabled title="Deine E-Book-Anfrage ist noch offen">E-Book angefragt</button>'
                      : `<button type="button" class="btn btn--outline btn--sm circle-touch-btn" data-req-ebook="${esc(b.id)}" data-book-title="${esc(b.title)}" title="E-Book-Kopie beim Besitzer anfragen">E-Book anfragen</button>`) : ''}
                    ${b.can_request_loan ? (b.is_lent
                      ? '<button type="button" class="btn btn--outline btn--sm circle-touch-btn" disabled title="Dieses Buch ist aktuell bereits verliehen">Aktuell verliehen</button>'
                      : (pendingLoan
                        ? '<button type="button" class="btn btn--outline btn--sm circle-touch-btn" disabled title="Deine Ausleih-Anfrage ist noch offen">Ausleihe angefragt</button>'
                        : `<button type="button" class="btn btn--outline btn--sm circle-touch-btn" data-req-loan="${esc(b.id)}" data-book-title="${esc(b.title)}" title="Physische Ausleihe beim Besitzer anfragen">Ausleihe anfragen</button>`)) : ''}
                    ${!b.already_owned ? `<button type="button" class="btn btn--outline btn--sm circle-touch-btn" data-wl-title="${esc(b.title)}" data-wl-authors="${esc(JSON.stringify(b.authors || []))}" data-wl-isbn="${esc(b.isbn13 || '')}" title="Buch auf deine Wunschliste setzen">+ Wunschliste</button>` : '<span class="meta-label">Bereits in deiner Bibliothek</span>'}
                  </div>
                </article>
              `;
            }).join('')}
          </div>
        ` : '<div class="state-box"><p class="meta-label">Keine passenden Bücher gefunden. Passe den Suchbegriff an oder leere das Suchfeld.</p></div>'}
      `;
    }

    if (!circleState.members.length) {
      return `
        <div class="state-box">
          <h2 class="serif-heading">Noch niemand im Lesekreis aktiv</h2>
          <p class="meta-label">Sobald andere Nutzer dieser Instanz in den Einstellungen unter „Internes Sharing“ Freigaben aktivieren, erscheinen sie hier.</p>
        </div>
      `;
    }

    return `
      <div class="circle-members-grid">
        ${circleState.members.map((m) => {
          const name = userLabel(m.display_name, m.username);
          const cur = m.currently_reading;
          const canOpenCatalog = m.catalog_mode !== 'private';
          return `
            <article class="circle-member-card">
              <div class="circle-member-head">
                <div>
                  <h3 class="shelf-title">${esc(name)}</h3>
                  <span class="meta-label">@${esc(m.username)} · ${esc(catalogModeBadge(m.catalog_mode))}${canOpenCatalog ? ` · ${m.book_count} Bücher` : ''}</span>
                </div>
                <button type="button" class="btn btn--outline btn--sm circle-touch-btn" data-toggle-follow="${m.user_id}" data-following="${m.is_following ? '1' : '0'}" title="${m.is_following ? 'Diesem Nutzer nicht mehr folgen' : 'Diesem Nutzer folgen'}">
                  ${m.is_following ? 'Entfolgen' : 'Folgen'}
                </button>
              </div>
              ${cur ? `
                <div class="circle-reading-now">
                  <span class="meta-label">Liest gerade</span>
                  <strong>${esc(cur.title)}${cur.progress_percent != null ? ` · ${cur.progress_percent}%` : ''}</strong>
                </div>
              ` : ''}
              <div class="circle-member-foot">
                ${canOpenCatalog ? `<button type="button" class="btn btn--outline btn--sm circle-touch-btn" data-open-catalog="${m.user_id}" title="Freigegebenen Katalog von ${esc(name)} öffnen">Katalog ansehen</button>` : '<span class="meta-label">Katalog privat</span>'}
              </div>
            </article>
          `;
        }).join('')}
      </div>
    `;
  }

  function renderRequestsHtml() {
    const incoming = circleState.requests.incoming || [];
    const outgoing = circleState.requests.outgoing || [];
    return `
      <div class="circle-requests-layout">
        <section class="panel">
          <div class="panel-head">
            <h2 class="shelf-title">Eingehende Anfragen (${incoming.length})</h2>
          </div>
          ${incoming.length ? `
            <div class="circle-req-list">
              ${incoming.map((r) => {
                const blockedByLoan = r.status === 'pending' && r.request_type === 'physical_loan' && r.book_is_lent;
                return `
                <div class="circle-req-item">
                  <div class="circle-req-info">
                    <strong>${esc(r.book_title)}</strong>
                    <span class="meta-label">
                      ${esc(userLabel(r.requester_display_name, r.requester_username))} ·
                      ${r.request_type === 'ebook_copy' ? 'E-Book-Kopie' : 'Physische Ausleihe'} ·
                      ${esc(requestStatusLabel(r.status))} · ${esc(fmtTime(r.created_at))}
                    </span>
                    ${blockedByLoan ? '<span class="chip-meta">Aktuell verliehen</span>' : ''}
                    ${r.note ? `<p class="quote-note">${esc(r.note)}</p>` : ''}
                  </div>
                  <div class="circle-req-actions">
                    ${r.status === 'pending' ? `
                      <button type="button" class="btn btn--outline btn--sm circle-touch-btn" data-req-respond="${r.id}" data-req-action="approve" ${blockedByLoan ? 'disabled title="Dieses Buch ist aktuell bereits verliehen"' : 'title="Anfrage annehmen"'}>Annehmen</button>
                      <button type="button" class="btn btn--outline btn--sm circle-touch-btn" data-req-respond="${r.id}" data-req-action="decline" title="Anfrage ablehnen">Ablehnen</button>
                    ` : ''}
                    ${r.status === 'approved' && r.request_type === 'physical_loan' ? `
                      <button type="button" class="btn btn--outline btn--sm circle-touch-btn" data-req-respond="${r.id}" data-req-action="return" title="Physische Ausleihe als zurückgegeben markieren">Zurückgegeben</button>
                    ` : ''}
                  </div>
                </div>
              `;
              }).join('')}
            </div>
          ` : '<p class="meta-label">Keine eingehenden Anfragen. Wenn andere Mitglieder im Lesekreis ein Buch von dir anfragen, erscheint es hier.</p>'}
        </section>

        <section class="panel">
          <div class="panel-head">
            <h2 class="shelf-title">Ausgehende Anfragen (${outgoing.length})</h2>
          </div>
          ${outgoing.length ? `
            <div class="circle-req-list">
              ${outgoing.map((r) => `
                <div class="circle-req-item">
                  <div class="circle-req-info">
                    <strong>${esc(r.book_title)}</strong>
                    <span class="meta-label">
                      An ${esc(userLabel(r.owner_display_name, r.owner_username))} ·
                      ${r.request_type === 'ebook_copy' ? 'E-Book-Kopie' : 'Physische Ausleihe'} ·
                      ${esc(fmtTime(r.created_at))}
                    </span>
                  </div>
                  <span class="chip-meta circle-status-${esc(r.status)}">${esc(requestStatusLabel(r.status))}</span>
                </div>
              `).join('')}
            </div>
          ` : '<p class="meta-label">Du hast noch keine Anfragen gestellt. Im Tab „Lesekreis“ kannst du Kopien oder Ausleihen anfragen.</p>'}
        </section>
      </div>
    `;
  }

  function paint() {
    if (disposed) return;
    const activeEl = document.activeElement;
    const searchElBefore = $('#circle-catalog-search', viewRoot);
    const searchWasFocused = Boolean(searchElBefore && activeEl === searchElBefore);
    let searchSelStart = null;
    let searchSelEnd = null;
    if (searchElBefore) {
      circleState.memberSearch = searchElBefore.value;
      if (searchWasFocused) {
        searchSelStart = searchElBefore.selectionStart;
        searchSelEnd = searchElBefore.selectionEnd;
      }
    }

    const pendingIn = (circleState.requests.incoming || []).filter((r) => r.status === 'pending').length;
    const isPrivateCatalog = circleState.mySettings?.catalog_mode === 'private';
    viewRoot.innerHTML = `
      <div class="page-head">
        <div>
          <h1 class="section-title">Lesekreis</h1>
        </div>
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
          <div class="seg-group" role="tablist" aria-label="Lesekreis-Ansichten">
            <button type="button" role="tab" data-circle-tab="feed" aria-selected="${circleState.tab === 'feed'}" aria-pressed="${circleState.tab === 'feed'}" title="Aktivitäten der gefolgten Nutzer anzeigen">Feed</button>
            <button type="button" role="tab" data-circle-tab="members" aria-selected="${circleState.tab === 'members'}" aria-pressed="${circleState.tab === 'members'}" title="Mitglieder und freigegebene Kataloge ansehen">Lesekreis (${circleState.members.length})</button>
            <button type="button" role="tab" data-circle-tab="reads" aria-selected="${circleState.tab === 'reads'}" aria-pressed="${circleState.tab === 'reads'}" title="Gemeinsame Leserunden mit Buch, Fortschritt und Kommentaren">Gemeinsam lesen</button>
            <button type="button" role="tab" data-circle-tab="requests" aria-selected="${circleState.tab === 'requests'}" aria-pressed="${circleState.tab === 'requests'}" title="Eingehende und ausgehende Leih- und Kopieranfragen">
              Anfragen <span class="nav-badge" id="circle-subtab-req-badge" ${pendingIn > 0 ? '' : 'hidden'}>${pendingIn > 0 ? pendingIn : ''}</span>
            </button>
          </div>
          ${typeof onOpenSettings === 'function' ? '<button type="button" class="btn btn--outline btn--sm circle-touch-btn" id="circle-open-settings" data-circle-open-settings title="Lesekreis-Freigaben und Sichtbarkeit einstellen">Einstellungen</button>' : ''}
        </div>
      </div>

      ${isPrivateCatalog ? `
        <div class="circle-privacy-hint" style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:10px 14px;margin-bottom:16px;border:1px solid var(--line);border-radius:var(--radius-sm);background:var(--surface);">
          <span class="meta-label">Dein eigener Katalog ist im Lesekreis auf <strong>Privat</strong> gestellt. Andere sehen deine Bücher erst nach Freigabe.</span>
          ${typeof onOpenSettings === 'function' ? '<button type="button" class="btn btn--outline btn--sm" data-circle-open-settings title="Lesekreis-Freigaben und Sichtbarkeit einstellen">Freigabe anpassen</button>' : ''}
        </div>
      ` : ''}

      <div id="circle-body">
        ${circleState.tab === 'feed' ? renderFeedHtml() : ''}
        ${circleState.tab === 'members' ? renderMembersHtml() : ''}
        ${circleState.tab === 'reads' ? (circleState.reads ? readsListHtml(circleState.reads) : '<div class="state-box"><p class="meta-label">Lade gemeinsame Runden …</p></div>') : ''}
        ${circleState.tab === 'requests' ? renderRequestsHtml() : ''}
      </div>
    `;

    viewRoot.querySelectorAll('[data-circle-open-settings]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (typeof onOpenSettings === 'function') {
          onOpenSettings((saved) => {
            if (disposed) return;
            circleState.mySettings = saved;
            paint();
          });
        }
      });
    });

    // Bind sub-tabs
    viewRoot.querySelectorAll('[data-circle-tab]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const nextTab = btn.dataset.circleTab;
        circleState.tab = nextTab;
        if (nextTab === 'members') {
          circleState.selectedMemberId = null;
          circleState.members = await api.circleMembers().catch(() => circleState.members);
        } else if (nextTab === 'reads') {
          circleState.reads = await api.circleReads().catch(() => circleState.reads || []);
        } else if (nextTab === 'requests') {
          await api.circleMarkNotificationsRead().catch(() => {});
          circleState.requests = await api.circleRequests().catch(() => circleState.requests);
          if (typeof onUnreadChange === 'function') onUnreadChange(0);
        } else if (nextTab === 'feed') {
          const feedRes = await api.circleFeed().catch(() => null);
          if (feedRes) {
            circleState.feed = feedRes.items || [];
            circleState.nextCursor = feedRes.next_cursor ?? null;
          }
        }
        paint();
      });
    });

    if (circleState.tab === 'reads') {
      bindReadsList(viewRoot, {
        toast,
        onCreated: (created) => { location.hash = `#/circle/reads/${created.round.id}`; },
      });
    }

    $('#circle-goto-members', viewRoot)?.addEventListener('click', () => {
      circleState.tab = 'members';
      paint();
    });

    viewRoot.querySelectorAll('[data-feed-delete]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = Number(btn.dataset.feedDelete);
        const ok = await confirmDialog({
          title: 'Beitrag entfernen',
          message: 'Diesen Beitrag aus dem Lesekreis entfernen?',
          confirmLabel: 'Beitrag entfernen',
          danger: true,
        });
        if (!ok) return;
        btn.disabled = true;
        try {
          await api.circleDeleteFeedEvent(id);
          circleState.feed = circleState.feed.filter((f) => f.id !== id);
          toast('Beitrag gelöscht.', 'ok');
          paint();
        } catch (err) {
          toast(err.message, 'error');
          btn.disabled = false;
        }
      });
    });

    $('#circle-feed-more', viewRoot)?.addEventListener('click', async (e) => {
      e.target.disabled = true;
      try {
        const more = await api.circleFeed(circleState.nextCursor);
        circleState.feed.push(...(more.items || []));
        circleState.nextCursor = more.next_cursor ?? null;
        paint();
      } catch (err) {
        toast(err.message, 'error');
        e.target.disabled = false;
      }
    });

    $('#circle-back-members', viewRoot)?.addEventListener('click', () => {
      circleState.selectedMemberId = null;
      circleState.catalog = null;
      paint();
    });

    $('#circle-catalog-search', viewRoot)?.addEventListener('input', (e) => {
      circleState.memberSearch = e.target.value;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(async () => {
        if (circleState.selectedMemberId == null || disposed) return;
        try {
          circleState.catalog = await api.circleMemberBooks(circleState.selectedMemberId, circleState.memberSearch);
          paint();
        } catch (err) {
          toast(err.message, 'error');
        }
      }, 220);
    });

    viewRoot.querySelectorAll('[data-open-catalog]').forEach((btn) => {
      btn.addEventListener('click', () => openMemberCatalog(Number(btn.dataset.openCatalog)));
    });

    viewRoot.querySelectorAll('[data-toggle-follow]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const uid = Number(btn.dataset.toggleFollow);
        const following = btn.dataset.following === '1';
        btn.disabled = true;
        try {
          if (following) await api.circleUnfollow(uid);
          else await api.circleFollow(uid);
          circleState.members = await api.circleMembers();
          if (circleState.catalog && circleState.catalog.user_id === uid) {
            circleState.catalog.is_following = !following;
          }
          const feedRes = await api.circleFeed();
          circleState.feed = feedRes.items || [];
          circleState.nextCursor = feedRes.next_cursor ?? null;
          toast(following ? 'Entfolgt.' : 'Du folgst jetzt diesem Nutzer.', 'ok');
          paint();
        } catch (err) {
          toast(err.message, 'error');
          btn.disabled = false;
        }
      });
    });

    viewRoot.querySelectorAll('[data-clone-book]').forEach((btn) => {
      btn.addEventListener('click', () => handleClone(btn.dataset.cloneBook, btn.dataset.bookTitle));
    });

    viewRoot.querySelectorAll('[data-req-ebook]').forEach((btn) => {
      btn.addEventListener('click', () => handleCreateRequest(btn.dataset.reqEbook, 'ebook_copy', btn.dataset.bookTitle));
    });

    viewRoot.querySelectorAll('[data-req-loan]').forEach((btn) => {
      btn.addEventListener('click', () => handleCreateRequest(btn.dataset.reqLoan, 'physical_loan', btn.dataset.bookTitle));
    });

    viewRoot.querySelectorAll('[data-wl-title]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          const authors = JSON.parse(btn.dataset.wlAuthors || '[]');
          await addToWishlist(btn.dataset.wlTitle, authors, btn.dataset.wlIsbn || null);
        } catch (err) {
          toast(err.message, 'error');
        } finally {
          btn.disabled = false;
        }
      });
    });

    viewRoot.querySelectorAll('[data-req-respond]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const reqId = Number(btn.dataset.reqRespond);
        const action = btn.dataset.reqAction;
        btn.disabled = true;
        try {
          await api.circleRespondRequest(reqId, action);
          if (typeof onRefreshLibrary === 'function') await onRefreshLibrary();
          circleState.requests = await api.circleRequests();
          const msg = action === 'approve'
            ? 'Anfrage angenommen.'
            : (action === 'decline' ? 'Anfrage abgelehnt.' : 'Rückgabe vermerkt.');
          toast(msg, 'ok');
          paint();
        } catch (err) {
          toast(err.message, 'error');
          btn.disabled = false;
        }
      });
    });

    if (searchWasFocused) {
      const searchElAfter = $('#circle-catalog-search', viewRoot);
      if (searchElAfter) {
        searchElAfter.focus();
        if (searchSelStart != null && searchSelEnd != null) {
          try { searchElAfter.setSelectionRange(searchSelStart, searchSelEnd); } catch { /* ignore */ }
        }
      }
    }
  }

  paint();
  connectSse();

  return () => {
    disposed = true;
    clearTimeout(searchTimer);
    if (sse) {
      try { sse.close(); } catch { /* ignore */ }
      sse = null;
    }
  };
}
