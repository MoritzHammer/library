// Public unauthenticated storefront: shows what active users are currently reading,
// their physical & digital library, their wishlist, and lets visitors submit book suggestions
// (selecting any active user, required to provide their own name).

import { api } from './api.js';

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

function ownershipBadge(ownership) {
  if (ownership === 'both') return '<span class="badge">Physisch &amp; Digital</span>';
  if (ownership === 'digital') return '<span class="badge badge--nofile">Digital</span>';
  if (ownership === 'physical') return '<span class="badge badge--nofile">Physisch</span>';
  return '';
}

function renderPublicCard(book, mode = 'library') {
  const authors = (book.authors || []).join(', ') || 'Unbekannter Autor';
  const cover = book.has_cover
    ? `<img class="book-cover-img" src="${api.publicCoverUrl(book)}" alt="Cover von ${esc(book.title)}" loading="lazy" width="360" height="540" />`
    : `<div class="cover-fallback" data-accent="${accentFor(book.title)}">
         <div class="cover-fallback-title">${esc(book.title)}</div>
         <div class="cover-fallback-author">${esc(authors)}</div>
       </div>`;

  const leftBadge = mode === 'reading'
    ? '<span class="badge badge--reading">Liest</span>'
    : mode === 'wishlist'
      ? '<span class="badge badge--reading">Wunsch</span>'
      : book.status === 'read'
        ? '<span class="badge badge--read">Gelesen</span>'
        : book.status === 'reading'
          ? '<span class="badge badge--reading">Liest</span>'
          : '';
  const rightBadge = mode === 'wishlist' ? '' : ownershipBadge(book.ownership);

  const progressBar = (mode === 'reading' && book.progress_pct != null)
    ? `<div class="cover-progress" title="Lesefortschritt ${book.progress_pct}%" aria-label="Lesefortschritt ${book.progress_pct}%"><div class="cover-progress-fill" style="width:${book.progress_pct}%"></div></div>`
    : '';

  const footLeft = mode === 'reading' && book.current_page && book.page_count
    ? `${book.progress_pct}% · ${book.current_page}/${book.page_count} S.`
    : book.page_count
      ? `${book.page_count} S.`
      : '';
  const footRight = book.rating ? `<span class="star-inline">${(book.rating / 2).toFixed(1).replace('.', ',')} ★</span>` : '';

  return `
    <article class="book-card">
      <div class="book-cover-frame">
        ${cover}
        <div class="cover-badges">${leftBadge || '<span></span>'}${rightBadge}</div>
        ${progressBar}
      </div>
      <div class="book-title">${esc(book.title)}</div>
      <div class="book-author">${esc(authors)}</div>
      <div class="book-foot"><span>${esc(footLeft)}</span><span>${footRight}</span></div>
    </article>`;
}

export async function bootPublicView({ viewRoot, toast }) {
  // Adapt sticky header & mobile menu cleanly for unauthenticated visitors.
  const logoLink = $('.logo');
  if (logoLink) logoLink.setAttribute('href', '/');

  const navTabs = $('.nav-tabs');
  if (navTabs) {
    navTabs.innerHTML = `
      <a href="#public-catalog" class="nav-tab" aria-current="page">Bibliothek</a>
      <a href="#suggest-section" class="nav-tab">Buch vorschlagen</a>
    `;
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
      <a href="#public-catalog">Bibliothek</a>
      <a href="#suggest-section">Buch vorschlagen</a>
    `;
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
    mobileActions.innerHTML = `<a href="/app" class="btn btn--primary">Anmelden (Verwaltung)</a>`;
  }
  const footerStatus = $('#footer-status');
  if (footerStatus) footerStatus.textContent = 'Öffentliche Ansicht';

  const pubState = {
    users: [],
    selectedUsername: null,
    data: null,
    ownershipFilter: 'all', // all | physical | digital
    query: '',
  };

  // Optional pre-selected username via URL /u/<name> or ?user=<name>
  const pathMatch = location.pathname.match(/^\/u\/([^/]+)/);
  const urlUser = pathMatch ? decodeURIComponent(pathMatch[1]) : new URLSearchParams(location.search).get('user');

  async function loadUsersAndInitial() {
    viewRoot.innerHTML = '<div class="state-box"><p class="meta-label">Lade öffentliche Bibliothek …</p></div>';
    try {
      pubState.users = await api.publicUsers();
      const publicProfiles = pubState.users.filter((u) => u.public_profile);
      if (!publicProfiles.length && !pubState.users.length) {
        viewRoot.innerHTML = `
          <div class="state-box">
            <h1 class="serif-heading">Noch keine öffentliche Bibliothek freigegeben.</h1>
            <p class="body-copy">Melde dich an, um deine Bibliothek einzurichten und sie für Besucher sichtbar zu machen.</p>
            <div class="form-actions"><a href="/app" class="btn btn--primary">Anmelden</a></div>
          </div>`;
        return;
      }

      const matched = urlUser
        ? publicProfiles.find((u) => u.username.toLowerCase() === urlUser.toLowerCase())
        : null;
      pubState.selectedUsername = matched?.username || publicProfiles[0]?.username || null;
      if (pubState.selectedUsername) {
        pubState.data = await api.publicLibrary(pubState.selectedUsername);
      } else {
        pubState.data = null;
      }
      render();
    } catch (err) {
      viewRoot.innerHTML = `
        <div class="state-box">
          <div class="alert-box">${esc(err.message)}</div>
          <div class="form-actions"><button type="button" class="btn btn--primary" id="pub-retry">Erneut versuchen</button></div>
        </div>`;
      $('#pub-retry', viewRoot)?.addEventListener('click', loadUsersAndInitial);
    }
  }

  async function switchUser(username) {
    pubState.selectedUsername = username;
    pubState.ownershipFilter = 'all';
    pubState.query = '';
    try {
      pubState.data = await api.publicLibrary(username);
      render();
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  function filteredLibrary() {
    const list = pubState.data?.library || [];
    const q = pubState.query.trim().toLowerCase();
    return list.filter((b) => {
      if (pubState.ownershipFilter === 'physical' && b.ownership !== 'physical' && b.ownership !== 'both') return false;
      if (pubState.ownershipFilter === 'digital' && b.ownership !== 'digital' && b.ownership !== 'both') return false;
      if (q) {
        const hay = `${b.title} ${(b.authors || []).join(' ')} ${(b.genres || []).join(' ')} ${b.series || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function render() {
    const d = pubState.data;
    const publicProfiles = pubState.users.filter((u) => u.public_profile);
    const suggestionTargets = pubState.users.filter((u) => u.accept_suggestions);
    const filtered = filteredLibrary();

    const userSelectHtml = publicProfiles.length > 1 ? `
      <div class="field" style="min-width:190px;">
        <label for="pub-user-select">Bibliothek anzeigen</label>
        <select id="pub-user-select" class="select" style="width:100%;">
          ${publicProfiles.map((u) => `<option value="${esc(u.username)}" ${u.username === pubState.selectedUsername ? 'selected' : ''}>${esc(u.display_name)} (${u.library_count})</option>`).join('')}
        </select>
      </div>` : '';

    viewRoot.innerHTML = `
      <section id="public-catalog">
        <div class="page-head">
          <div>
            <p class="meta-label">${d
              ? `Öffentliche Bibliothek · ${d.currently_reading.length} aktiv · ${d.library.length} im Bestand · ${d.wishlist.length} Wunschliste`
              : 'Öffentliche Bibliothek'}</p>
            <h1 class="section-title">${d ? esc(d.user.display_name) : 'BIBLIOTHEK'}</h1>
          </div>
          <div class="page-head-meta">
            ${userSelectHtml}
            ${suggestionTargets.length ? '<a href="#suggest-section" class="btn btn--primary btn--sm">Buch vorschlagen</a>' : ''}
            <a href="/app" class="btn btn--outline btn--sm">Anmelden</a>
          </div>
        </div>

        ${d ? `
          <section class="shelf-section" aria-label="Aktuell am Lesen">
            <div class="shelf-header">
              <div class="shelf-header-left">
                <h2 class="shelf-title">Aktuell am Lesen</h2>
                <span class="meta-label">${d.currently_reading.length} ${d.currently_reading.length === 1 ? 'Buch' : 'Bücher'}</span>
              </div>
            </div>
            ${d.currently_reading.length
              ? `<div class="book-grid">${d.currently_reading.map((b) => renderPublicCard(b, 'reading')).join('')}</div>`
              : `<div class="state-box" style="padding:24px;"><p class="body-copy">${esc(d.user.display_name)} liest gerade kein Buch aktiv. Unten kannst du direkt eine Empfehlung einreichen.</p></div>`}
          </section>

          <section class="shelf-section" aria-label="In der Bibliothek">
            <div class="shelf-header">
              <div class="shelf-header-left">
                <h2 class="shelf-title">In der Bibliothek</h2>
                <span class="meta-label">${filtered.length} von ${d.library.length}</span>
              </div>
            </div>
            <div class="toolbar">
              <div class="search-field">
                <input type="search" id="pub-filter-q" class="input" placeholder="Bibliothek durchsuchen …" value="${esc(pubState.query)}" aria-label="Öffentliche Bibliothek durchsuchen" />
              </div>
              <div class="seg-group" role="group" aria-label="Besitzart filtern">
                <button type="button" data-pub-own="all" aria-pressed="${pubState.ownershipFilter === 'all'}">Alle</button>
                <button type="button" data-pub-own="physical" aria-pressed="${pubState.ownershipFilter === 'physical'}">Physisch</button>
                <button type="button" data-pub-own="digital" aria-pressed="${pubState.ownershipFilter === 'digital'}">Digital</button>
              </div>
            </div>
            <div id="pub-library-grid">
              ${filtered.length
                ? `<div class="book-grid">${filtered.map((b) => renderPublicCard(b, 'library')).join('')}</div>`
                : '<div class="state-box" style="padding:24px;"><p class="body-copy">Keine Bücher für diesen Filter vorhanden.</p></div>'}
            </div>
          </section>

          ${d.wishlist.length ? `
            <section class="shelf-section" aria-label="Wunschliste">
              <div class="shelf-header">
                <div class="shelf-header-left">
                  <h2 class="shelf-title">Wunschliste</h2>
                  <span class="meta-label">${d.wishlist.length} ${d.wishlist.length === 1 ? 'Buch' : 'Bücher'}</span>
                </div>
              </div>
              <div class="book-grid">${d.wishlist.map((b) => renderPublicCard(b, 'wishlist')).join('')}</div>
            </section>
          ` : ''}
        ` : ''}
      </section>

      ${suggestionTargets.length ? `
        <section class="panel" id="suggest-section" aria-label="Buchvorschlag einreichen" style="margin-top:32px;">
          <div class="panel-head">
            <h2 class="shelf-title">Buch vorschlagen</h2>
            <span class="meta-label">Name erforderlich</span>
          </div>
          <p class="body-copy" style="margin-bottom:16px;">
            Du kennst ein Buch, das in diese Bibliothek gehört? Suche es optional kurz heraus oder trage Titel und Autor direkt ein. Wähle aus, für wen der Vorschlag gedacht ist, und gib deinen Namen an.
          </p>

          <form id="pub-search-form" style="display:flex;flex-wrap:wrap;gap:10px;margin-bottom:14px;">
            <input type="search" id="pub-search-q" class="input" style="flex:1 1 240px;" placeholder="Optional: Buch online suchen (Titel, Autor oder ISBN) …" aria-label="Buch für Vorschlag suchen" />
            <button type="submit" class="btn btn--outline btn--sm">Suchen</button>
          </form>
          <div id="pub-search-results" style="margin-bottom:16px;"></div>

          <form id="pub-suggest-form" novalidate>
            <input type="text" name="website" id="pub-sug-hp" tabindex="-1" autocomplete="off" style="position:absolute;left:-9999px;width:1px;height:1px;" aria-hidden="true" />
            <div class="form-grid" style="margin-bottom:14px;">
              <div class="field">
                <label for="pub-sug-target">Vorschlag für</label>
                <select id="pub-sug-target" class="select" style="width:100%;" required>
                  ${suggestionTargets.map((u) => `<option value="${esc(u.username)}" ${u.username === pubState.selectedUsername ? 'selected' : ''}>${esc(u.display_name)} (@${esc(u.username)})</option>`).join('')}
                </select>
              </div>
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
              <button type="submit" class="btn btn--primary" id="pub-sug-submit">Vorschlag einreichen</button>
            </div>
            <div id="pub-sug-status" style="margin-top:12px;"></div>
          </form>
        </section>
      ` : ''}
    `;

    $('#pub-user-select', viewRoot)?.addEventListener('change', (e) => {
      switchUser(e.target.value);
    });

    const filterInput = $('#pub-filter-q', viewRoot);
    if (filterInput) {
      filterInput.addEventListener('input', (e) => {
        pubState.query = e.target.value;
        const gridEl = $('#pub-library-grid', viewRoot);
        const list = filteredLibrary();
        if (gridEl) {
          gridEl.innerHTML = list.length
            ? `<div class="book-grid">${list.map((b) => renderPublicCard(b, 'library')).join('')}</div>`
            : '<div class="state-box" style="padding:24px;"><p class="body-copy">Keine Bücher für diesen Filter vorhanden.</p></div>';
        }
      });
    }

    viewRoot.querySelectorAll('[data-pub-own]').forEach((btn) => {
      btn.addEventListener('click', () => {
        pubState.ownershipFilter = btn.dataset.pubOwn;
        render();
      });
    });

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
              <button type="button" class="btn btn--outline btn--sm" data-pick-sug="${idx}">Übernehmen</button>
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
        $('#pub-sug-target', viewRoot).value = target;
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
