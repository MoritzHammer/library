// Book detail view and its associated modals (cover picker, metadata edit, metadata enrich).

import { api } from './api.js';
import {
  $,
  ICO,
  bookAgeLabel,
  closeModal,
  esc,
  fmtDateDe,
  fmtRelativeAgo,
  fmtSize,
  fmtStars,
  nextStarRating,
  openModal,
  priorityConfig,
  readBookForm,
  renderBookFormHtml,
  renderCoverMarkup,
  renderHalfStars,
  renderMetaResultCard,
  renderPriorityOptions,
  renderRatingHistoryHtml,
  statusLabel,
  toast,
  wireTablistKeys,
} from './ui.js';

export function createBookDetailModule({
  state,
  viewRoot,
  renderBookCard,
  refreshLibrary,
  openShelvesModal,
  openSeriesAssignModal,
  openBookSeriesDiscoverModal,
  openAuthorModal,
  openAddModal,
}) {
  // ─── COVER CHANGER MODAL (WEB SEARCH, UPLOAD, URL, REMOVE) ───
  function openCoverModal(book) {
    openModal('Cover ändern', (body) => {
      body.innerHTML = `
        <div class="modal-tabs" role="tablist" aria-label="Cover-Quelle">
          <button type="button" role="tab" class="modal-tab" data-ctab="web" aria-selected="true" title="Cover im Internet suchen">Web-Suche</button>
          <button type="button" role="tab" class="modal-tab" data-ctab="upload" aria-selected="false" title="Eigenes Bild als Cover hochladen">Bild hochladen</button>
          <button type="button" role="tab" class="modal-tab" data-ctab="url" aria-selected="false" title="Cover über direkte Bild-URL laden">Bild-URL</button>
        </div>
        <div id="cover-tab-panel" role="tabpanel"></div>
        ${book.has_cover ? '<div class="form-actions"><button type="button" class="btn btn--danger btn--sm" id="btn-rm-cover" title="Aktuelles Cover entfernen">Aktuelles Cover entfernen</button></div>' : ''}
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
                <button type="submit" class="btn btn--primary" title="Cover-Suche starten">Cover suchen</button>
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
                    <button type="button" class="cover-option" data-cidx="${idx}" title="${esc(c.source)}: Dieses Cover übernehmen">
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
              <div class="form-actions"><button type="submit" class="btn btn--primary" title="Ausgewählte Bilddatei als Cover hochladen">Cover hochladen</button></div>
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
              <div class="form-actions"><button type="submit" class="btn btn--primary" title="Cover von dieser URL herunterladen">Cover laden</button></div>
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
          <div class="field" style="justify-content:flex-end;"><button type="submit" class="btn btn--primary" title="Metadaten erneut suchen">Suchen</button></div>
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

  // ─── BOOK DETAIL PAGE ───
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
            <button type="button" class="btn btn--outline" id="detail-retry" title="Buchdetails erneut laden">Erneut versuchen</button>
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
    const ageLabel = bookAgeLabel(book, wlId);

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
                ? book.authors.map((a) => `<button type="button" class="author-link" data-author="${esc(a)}" title="Alle Bücher von ${esc(a)} anzeigen">${esc(a)}</button>`).join(', ')
                : 'Unbekannter Autor'}
            </p>

            <div class="meta-strip">
              <div class="meta-cell">
                <span class="meta-label">Hinzugefügt am</span>
                <strong>${esc(fmtDateDe(book.added_at || book.created_at))}</strong>
                ${ageLabel ? `<span class="meta-label">${esc(ageLabel)}</span>` : ''}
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
                    <button type="button" data-st="unread" aria-pressed="${draftStatus === 'unread'}" title="Status auf Ungelesen setzen">Ungelesen</button>
                    <button type="button" data-st="reading" aria-pressed="${draftStatus === 'reading'}" title="Status auf Wird gelesen setzen">Wird gelesen</button>
                    <button type="button" data-st="read" aria-pressed="${draftStatus === 'read'}" title="Status auf Gelesen setzen">Gelesen</button>
                    <button type="button" data-st="abandoned" aria-pressed="${draftStatus === 'abandoned'}" title="Status auf Abgebrochen setzen">Abgebrochen</button>
                  </div>
                </fieldset>

                <fieldset class="field-group">
                  <legend class="field-legend">Besitzart</legend>
                  <div class="seg-group" id="ownership-seg" role="group" aria-label="Besitzart">
                    <button type="button" data-own="none" aria-pressed="${draftOwnership === 'none'}" title="Nicht im eigenen Besitz (z. B. Wunschliste)">Ohne</button>
                    <button type="button" data-own="physical" aria-pressed="${draftOwnership === 'physical'}" title="Gedrucktes Buch im eigenen Regal">Physisch</button>
                    <button type="button" data-own="digital" aria-pressed="${draftOwnership === 'digital'}" title="Als E-Book vorhanden">Digital</button>
                    <button type="button" data-own="both" aria-pressed="${draftOwnership === 'both'}" title="Physisch und als E-Book vorhanden">Beides</button>
                    <button type="button" data-own="library" aria-pressed="${draftOwnership === 'library'}" title="Aus der Bücherei ausgeliehen">Bücherei</button>
                  </div>
                </fieldset>
              </div>

              <div class="reading-grid">
                <fieldset class="field-group">
                  <legend class="field-legend">Bewertung (1 bis 5 Sterne, 0,5-Schritte)</legend>
                  <div class="rating-control">
                    <div class="star-picker" id="star-picker">${renderHalfStars(draftRating || 0)}</div>
                    <div class="star-stepper">
                      <button type="button" class="star-step-btn" id="btn-rate-minus" aria-label="Halben Stern weniger" title="Bewertung um einen halben Stern verringern">−0,5</button>
                      <button type="button" class="star-step-btn" id="btn-rate-plus" aria-label="Halben Stern mehr" title="Bewertung um einen halben Stern erhöhen">+0,5</button>
                    </div>
                    <span class="rating-value" id="rating-readout">${draftRating ? fmtStars(draftRating) : '–'}</span>
                    <button type="button" class="btn btn--outline btn--sm" id="btn-clear-rating" title="Bewertung entfernen" ${draftRating ? '' : 'hidden'}>Leeren</button>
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
                  <span>Direkt in der Bibliothek teilen (sonst siehst nur du dieses Buch; getrennt vom Kreis)</span>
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
                  <button type="button" class="btn btn--outline btn--sm" id="btn-return-lent" title="Buch als zurückerhalten markieren" ${book.lent_to ? '' : 'hidden'}>Zurückerhalten</button>
                </div>
              </div>

              <div class="field" style="margin-bottom:14px;">
                <label for="input-notes">Persönliche Notizen</label>
                <textarea id="input-notes" class="textarea" placeholder="Eindrücke, Zitate oder Gedanken zum Buch …">${esc(book.notes || '')}</textarea>
              </div>

              <div class="form-actions">
                <button type="submit" class="btn btn--outline btn--sm" title="Lesestatus und Notizen jetzt speichern">Notizen sichern</button>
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
                <button type="button" class="btn btn--outline btn--sm" id="btn-start-reread" title="Neuen Lesedurchgang für dieses Buch starten" ${draftStatus === 'read' ? '' : 'hidden'}>Erneut lesen (Re-Read)</button>
                <button type="button" class="btn btn--outline btn--sm" id="btn-toggle-add-session" title="Abgeschlossenen Lesedurchgang manuell eintragen">+ Durchgang</button>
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
                <button type="submit" class="btn btn--outline btn--sm" title="Lesedurchgang speichern">Durchgang speichern</button>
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
                  <label for="dq-category">Kategorie (optional)</label>
                  <input type="text" id="dq-category" class="input" list="dq-category-list" placeholder="z. B. Weisheit, Stil …" maxlength="48" />
                  <datalist id="dq-category-list">
                    <option value="Weisheit"></option>
                    <option value="Stil"></option>
                    <option value="Charakter"></option>
                    <option value="Weltbau"></option>
                    <option value="Humor"></option>
                    <option value="Merksatz"></option>
                    <option value="Kritik"></option>
                  </datalist>
                </div>
                <div class="field">
                  <label for="dq-rating">Bewertung (1 bis 10)</label>
                  <select id="dq-rating" class="select" style="width:100%;">
                    <option value="">Keine Bewertung</option>
                    <option value="10">10/10</option>
                    <option value="9">9/10</option>
                    <option value="8">8/10</option>
                    <option value="7">7/10</option>
                    <option value="6">6/10</option>
                    <option value="5">5/10</option>
                    <option value="4">4/10</option>
                    <option value="3">3/10</option>
                    <option value="2">2/10</option>
                    <option value="1">1/10</option>
                  </select>
                </div>
              </div>
              <div class="form-grid" style="align-items:end;">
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
                <button type="submit" class="btn btn--primary btn--sm" title="Neues Zitat für dieses Buch speichern">Zitat speichern</button>
              </div>
            </form>
            ${(book.quotes && book.quotes.length) ? `
              <div class="detail-quotes-list">
                ${book.quotes.map((q) => `
                  <article class="quote-card${q.is_favorite ? ' is-favorite' : ''}">
                    ${(q.category || q.rating != null) ? `
                      <div class="quote-meta-badges">
                        ${q.rating != null ? `<span class="quote-rating-badge" title="Bewertung ${q.rating} von 10">${q.rating}/10</span>` : ''}
                        ${q.category ? `<span class="quote-cat-chip">${esc(q.category)}</span>` : ''}
                      </div>
                    ` : ''}
                    <blockquote class="quote-blockquote">„${esc(q.quote_text)}“</blockquote>
                    ${q.note ? `<p class="quote-note">${esc(q.note)}</p>` : ''}
                    <div class="quote-card-foot">
                      <span class="meta-label">${[q.page_ref, q.source === 'koreader' ? 'KOReader' : (q.source === 'kindle' ? 'Kindle' : ''), fmtDateDe(q.created_at)].filter(Boolean).join(' · ')}</span>
                      <div style="display:flex;gap:8px;flex-wrap:wrap;">
                        <button type="button" class="btn btn--outline btn--sm quote-fav-btn" data-detail-fav-quote="${esc(q.id)}" data-cur-fav="${q.is_favorite ? '1' : '0'}" aria-pressed="${q.is_favorite ? 'true' : 'false'}" title="${q.is_favorite ? 'Aus Lieblingszitaten entfernen' : 'Als Lieblingszitat markieren'}">
                          ${q.is_favorite ? '★ Lieblingszitat' : '☆ Favorit'}
                        </button>
                        <button type="button" class="btn btn--danger btn--sm" data-detail-del-quote="${esc(q.id)}" title="Zitat dauerhaft löschen">Löschen</button>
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

          ${book.is_mine === false ? '' : `
          <section class="panel" aria-label="Buchaktionen">
            <div class="panel-head"><h2 class="shelf-title">Verwaltung</h2></div>
            <div style="display:flex;flex-wrap:wrap;gap:8px;">
              <button type="button" class="btn btn--outline btn--sm btn-icon-mob" id="btn-book-discover-series" aria-label="Serie prüfen" title="Serie per API prüfen">${ICO.search}<span class="btn-lbl">Serie prüfen</span></button>
              <button type="button" class="btn btn--outline btn--sm btn-icon-mob" id="btn-book-assign-series" aria-label="Serie zuordnen" title="Bücher zur Serie auswählen">${ICO.layers}<span class="btn-lbl">Serie wählen</span></button>
              <button type="button" class="btn btn--outline btn--sm btn-icon-mob" id="btn-enrich-meta" aria-label="Metadaten abgleichen" title="Metadaten aus Web abgleichen">${ICO.refresh}<span class="btn-lbl">Abgleichen</span></button>
              <button type="button" class="btn btn--danger btn--sm btn-icon-mob" id="btn-delete-book" aria-label="Buch löschen" title="Buch löschen">${ICO.trash}<span class="btn-lbl">Löschen</span></button>
            </div>
          </section>`}
        </div>

        <aside class="detail-aside">
          <div class="detail-cover-wrap">
            <div class="book-cover-frame">${renderCoverMarkup(book, false)}</div>
          </div>
          ${book.is_mine === false ? '' : `
          <div class="detail-cover-actions">
            <button type="button" class="btn btn--outline btn--sm btn-icon-mob" id="btn-change-cover" aria-label="Cover ändern" title="Cover ändern">${ICO.image}<span class="btn-lbl">Cover</span></button>
            <button type="button" class="btn btn--outline btn--sm btn-icon-mob" id="btn-edit-meta" aria-label="Metadaten bearbeiten" title="Metadaten">${ICO.edit}<span class="btn-lbl">Metadaten</span></button>
          </div>`}

          <section class="panel" aria-label="E-Book-Dateien">
            <div class="panel-head">
              <h2 class="shelf-title">Dateien</h2>
              <span class="meta-label">${book.files.length}</span>
            </div>
            ${book.files.length ? `
              <div class="file-list">
                ${book.files.map((f, fIdx) => {
                  const isFirstEpub = f.format === 'epub' && !book.files.slice(0, fIdx).some((x) => x.format === 'epub');
                  return `
                  <div class="file-row">
                    <div class="file-row-info">
                      <span class="file-row-name">${esc(f.original_name)}</span>
                      <span class="meta-label">${esc(f.format)} · ${fmtSize(f.file_size)}</span>
                    </div>
                    <div class="file-row-actions">
                      ${f.format === 'epub' ? `<a class="btn ${isFirstEpub ? 'btn--primary' : 'btn--outline'} btn--sm" href="#/read/${esc(book.id)}/${esc(f.id)}" title="EPUB im integrierten Browser-Reader öffnen">Lesen</a>` : ''}
                      <a class="btn btn--outline btn--sm" href="${api.fileDownloadUrl(book.id, f.id)}">DL</a>
                      ${book.is_mine === false ? '' : `<button type="button" class="icon-btn" data-del-file="${esc(f.id)}" aria-label="Datei löschen" title="Datei aus diesem Buch entfernen">✕</button>`}
                    </div>
                  </div>`;
                }).join('')}
              </div>
            ` : `
              <p class="meta-label" style="margin-bottom:10px;">Keine Datei hinterlegt.</p>
            `}
            <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:12px;">
              ${book.is_mine === false ? '' : `
                <label class="btn btn--outline btn--sm btn-icon-mob" for="attach-file-input" aria-label="Datei hochladen" title="Datei hochladen">${ICO.upload}<span class="btn-lbl">Datei</span></label>
                <input type="file" id="attach-file-input" multiple hidden />
                ${state.me?.features?.annas_search ? `
                  <button type="button" class="btn btn--outline btn--sm btn-icon-mob" id="btn-find-annas" aria-label="Auf Anna's Archive suchen" title="Anna's Archive">${ICO.search}<span class="btn-lbl">Anna's Archive</span></button>
                  ${!book.files.length ? `<button type="button" class="btn btn--outline btn--sm" id="btn-queue-annas-book" title="Über Nacht automatisch via Anna's Archive herunterladen">Nacht-Queue (Anna's)</button>` : ''}
                ` : ''}
              `}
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
                  <button type="button" class="shelf-toggle" data-sid="${esc(sh.id)}" aria-pressed="${assignedShelves.has(sh.id)}" title="Regal „${esc(sh.name)}“ zuordnen oder entfernen">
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
      if (book.is_mine === false) {
        parts.push(`Geteilt von ${book.owner_name || 'anderem Nutzer'}`);
      } else if (book.is_shared) {
        parts.push('Für andere freigegeben');
      }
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
      const ratingRaw = $('#dq-rating')?.value || '';
      const ratingNum = ratingRaw ? Number(ratingRaw) : null;
      try {
        await api.createQuote(book.id, {
          quote_text: txt,
          page_ref: $('#dq-page').value.trim() || null,
          note: $('#dq-note').value.trim() || null,
          category: $('#dq-category')?.value.trim() || null,
          rating: Number.isInteger(ratingNum) && ratingNum >= 1 && ratingNum <= 10 ? ratingNum : null,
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
        updateDetailEyebrow();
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

    $('#attach-file-input')?.addEventListener('change', async (e) => {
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

    $('#btn-change-cover')?.addEventListener('click', () => openCoverModal(book));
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

  return { renderBookDetail };
}
