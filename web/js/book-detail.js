// Book detail view and its associated modals (cover picker, metadata edit, metadata enrich).

import { api } from './api.js';
import { readingTimeSummary } from './reading-time.js';
import { mountTimerButton } from './reading-timer.js';
import { navBack } from './nav-memory.js';
import { mountEditionsPanel } from './works.js';
import { mountBookReadEntry } from './group-reads.js';
import { safeTagColor, tagChipHtml, tagPaletteHtml, TAG_PALETTE } from './tags.js';

// Schlichte Strichsymbole für die beiden Teilen-Buttons (unbeschriftet, mit title und aria-label).
const SHARE_ICON = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true" focusable="false"><path d="M12 3v12"/><path d="M7 8l5-5 5 5"/><path d="M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6"/></svg>';
const QR_ICON = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true" focusable="false"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><path d="M14 14h3v3h-3zM20 14v0M14 20h3M20 17v4M17 20h3"/></svg>';
import {
  downloadBookOffline,
  getOfflineBookInfo,
  getOfflineStorageEstimate,
  getTotalOfflineBytes,
  removeBookOffline,
  setOfflineUser,
} from './offline-books.js';
import {
  flushPending,
  onProgressStatus,
  pendingFor,
  resolveConflict,
} from './progress-sync.js';
import {
  $,
  ICO,
  bookAgeLabel,
  closeModal,
  daysUntilDue,
  esc,
  fmtDateDe,
  fmtDateTimeDe,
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
  let activeDetailToken = 0;
  let activeDetailCleanup = null;

  /** Teilen: Link holen (oder den aktiven wiederverwenden), dann Teilen-Dialog oder Zwischenablage. */
  async function shareBook(book) {
    try {
      const res = await api.createBookShare(book.id);
      const url = new URL(res.path, location.origin).href;
      if (navigator.share) {
        try {
          await navigator.share({ title: book.title, url });
          return;
        } catch (err) {
          if (err?.name === 'AbortError') return;
        }
      }
      try {
        await navigator.clipboard.writeText(url);
        toast('Link kopiert', 'ok');
      } catch {
        window.prompt('Link zum Kopieren:', url);
      }
    } catch (err) {
      toast(err.message || 'Teilen ist fehlgeschlagen.', 'error');
    }
  }

  /** QR-Code der öffentlichen Buchseite, mit Link und Widerruf. */
  async function showShareQr(book) {
    try {
      const res = await api.createBookShare(book.id);
      const url = new URL(res.path, location.origin).href;
      openModal('QR-Code zum Teilen', (body) => {
        body.innerHTML = `
          <div class="share-qr-modal">
            <img class="share-qr-img" src="/s/${encodeURIComponent(res.token)}/qr.svg" width="320" height="320" alt="QR-Code zur Buchseite von ${esc(book.title)}" decoding="async" />
            <p class="meta-label share-qr-url">${esc(url)}</p>
            <div class="form-actions">
              <a class="btn btn--outline btn--sm" href="${esc(url)}" target="_blank" rel="noopener noreferrer">Seite öffnen <span aria-hidden="true">↗</span></a>
              <button type="button" class="btn btn--danger btn--sm" id="btn-share-revoke" title="Link und QR-Code ungültig machen">Freigabe widerrufen</button>
            </div>
          </div>`;
        body.querySelector('#btn-share-revoke')?.addEventListener('click', async () => {
          if (!confirm('Freigabe widerrufen? Der Link und der QR-Code funktionieren danach nicht mehr.')) return;
          try {
            await api.revokeBookShare(book.id);
            closeModal();
            toast('Freigabe widerrufen.', 'ok');
          } catch (err) {
            toast(err.message, 'error');
          }
        });
      });
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  /** „In Bestenlisten: …“ nur bei Treffern; Modul und Daten werden erst hier geladen. */
  async function loadBookLists(bookId) {
    try {
      const [{ bookListsSummary }, hits] = await Promise.all([
        import('./booklists.js'),
        api.bookBooklists(bookId),
      ]);
      const el = viewRoot.querySelector(`#detail-booklists[data-book="${CSS.escape(bookId)}"]`);
      if (el && hits.length) {
        el.hidden = false;
        el.innerHTML = `In Bestenlisten: ${bookListsSummary(hits)}`;
      }
    } catch {
      // Der Hinweis ist optional.
    }
  }

  function ownershipLabel(own) {
    if (own === 'physical') return 'Physisch';
    if (own === 'digital') return 'Digital';
    if (own === 'both') return 'Beides';
    if (own === 'library') return 'Bücherei';
    return 'Ohne';
  }

  function syncBookInState(freshBook) {
    if (!freshBook || !freshBook.id || !Array.isArray(state.books)) return;
    const idx = state.books.findIndex((b) => b.id === freshBook.id);
    if (idx < 0) return;
    const prevShelves = new Set(state.books[idx].shelf_ids || []);
    const nextShelves = new Set(freshBook.shelf_ids || []);
    if (Array.isArray(state.shelves)) {
      for (const sh of state.shelves) {
        const had = prevShelves.has(sh.id);
        const has = nextShelves.has(sh.id);
        if (!had && has) sh.book_count = (sh.book_count || 0) + 1;
        else if (had && !has) sh.book_count = Math.max(0, (sh.book_count || 0) - 1);
      }
    }
    state.books[idx] = {
      ...state.books[idx],
      title: freshBook.title,
      subtitle: freshBook.subtitle,
      authors: freshBook.authors || [],
      genres: freshBook.genres || [],
      tags: freshBook.tags || state.books[idx].tags || [],
      page_count: freshBook.page_count,
      page_count_source: freshBook.page_count_source,
      isbn13: freshBook.isbn13,
      published_date: freshBook.published_date,
      language: freshBook.language,
      series: freshBook.series,
      series_index: freshBook.series_index,
      added_at: freshBook.added_at,
      created_at: freshBook.created_at,
      status: freshBook.status,
      ownership: freshBook.ownership,
      rating: freshBook.rating,
      current_page: freshBook.current_page,
      current_chapter: freshBook.current_chapter,
      started_at: freshBook.started_at,
      finished_at: freshBook.finished_at,
      is_private: freshBook.is_private,
      is_shared: freshBook.is_shared,
      is_mine: freshBook.is_mine,
      owner_id: freshBook.owner_id,
      owner_name: freshBook.owner_name,
      wishlist_rank: freshBook.wishlist_rank,
      library_due_at: freshBook.library_due_at,
      lent_to: freshBook.lent_to,
      lent_at: freshBook.lent_at,
      plan_target_date: freshBook.plan_target_date ?? null,
      plan_paused: Boolean(freshBook.plan_paused),
      has_cover: freshBook.has_cover,
      cover_version: freshBook.cover_version,
      formats: freshBook.formats || [],
      file_count: freshBook.file_count ?? (freshBook.files ? freshBook.files.length : 0),
      shelf_ids: freshBook.shelf_ids || [],
      read_count: freshBook.read_count ?? 0,
    };
  }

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
          const updated = await api.updateBook(book.id, payload);
          syncBookInState(updated);
          toast('Metadaten gespeichert.', 'ok');
          closeModal();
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
            box.innerHTML = '<p class="body-copy">Keine Treffer gefunden. Passe Titel, Autor oder ISBN in den Suchfeldern oben an.</p>';
            return;
          }
          box.innerHTML = list.map((c, idx) => renderMetaResultCard(c, idx, 'Übernehmen', false)).join('');
          box.querySelectorAll('[data-midx]').forEach((btn) => {
            btn.addEventListener('click', async () => {
              const c = list[Number(btn.dataset.midx)];
              try {
                const updated = await api.updateBook(book.id, {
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
                syncBookInState(updated);
                if (!book.has_cover && c.cover_url) {
                  try { await api.setCoverUrl(book.id, c.cover_url); } catch {}
                }
                toast('Metadaten übernommen.', 'ok');
                closeModal();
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
    if (activeDetailCleanup) {
      activeDetailCleanup();
      activeDetailCleanup = null;
    }
    const navToken = ++activeDetailToken;
    let offProgress = null;
    const cleanup = () => {
      if (navToken === activeDetailToken) activeDetailToken += 1;
      if (offProgress) {
        offProgress();
        offProgress = null;
      }
    };
    activeDetailCleanup = cleanup;

    viewRoot.innerHTML = '<div class="state-box"><p class="meta-label">Lade Buchdetails …</p></div>';
    let book;
    try {
      book = await api.getBook(bookId);
    } catch (err) {
      if (navToken !== activeDetailToken) return cleanup;
      viewRoot.innerHTML = `
        <div class="state-box">
          <h1 class="serif-heading">Buch nicht gefunden.</h1>
          <p class="body-copy">${esc(err.message)}</p>
          <div class="form-actions">
            <button type="button" class="btn btn--outline" id="detail-retry" title="Buchdetails erneut laden">Erneut versuchen</button>
            <a href="${esc(navBack().href)}" class="btn btn--primary" data-nav-back>${esc(navBack().label)}</a>
          </div>
        </div>`;
      $('#detail-retry')?.addEventListener('click', () => renderBookDetail(bookId));
      return cleanup;
    }
    if (navToken !== activeDetailToken) return cleanup;
    syncBookInState(book);
    const currentUsername = state.me?.username || '';
    if (currentUsername) setOfflineUser(currentUsername);

    function renderFileRowsHtml() {
      const offlineInfo = getOfflineBookInfo(book.id, currentUsername);
      return book.files.map((f, fIdx) => {
        const isFirstEpub = f.format === 'epub' && !book.files.slice(0, fIdx).some((x) => x.format === 'epub');
        const isFileOffline = Boolean(offlineInfo && offlineInfo.fileId === f.id);
        const offlineBtnHtml = f.format === 'epub'
          ? (isFileOffline
            ? `<button type="button" class="btn btn--outline btn--sm" data-offline-remove="${esc(f.id)}" title="Offline gespeichertes Buch (${esc(fmtSize(offlineInfo.bytes))}) entfernen">Offline verfügbar (${esc(fmtSize(offlineInfo.bytes))}) · Entfernen</button>`
            : `<button type="button" class="btn btn--outline btn--sm" data-offline-save="${esc(f.id)}" title="Alle Kapitel und Bilder dieses EPUBs für die Offline-Nutzung speichern">Offline speichern</button>`)
          : '';
        return `
        <div class="file-row">
          <div class="file-row-info">
            <span class="file-row-name">${esc(f.original_name)}</span>
            <span class="meta-label">${esc(f.format)} · ${fmtSize(f.file_size)}</span>
          </div>
          <div class="file-row-actions">
            ${f.format === 'epub' ? `<a class="btn ${isFirstEpub ? 'btn--primary' : 'btn--outline'} btn--sm" href="#/read/${esc(book.id)}/${esc(f.id)}" title="EPUB im integrierten Browser-Reader öffnen">Lesen</a>` : ''}
            ${offlineBtnHtml}
            <a class="btn btn--outline btn--sm" href="${api.fileDownloadUrl(book.id, f.id)}" aria-label="Datei ${esc(f.original_name)} herunterladen" title="Datei herunterladen">Herunterladen</a>
            ${f.format === 'epub' && book.is_mine !== false ? `
              <button type="button" class="btn btn--outline btn--sm" data-write-meta="${esc(f.id)}" title="Titel, Autoren, Serie, Sprache, ISBN, Beschreibung und Cover in die Datei schreiben">In Datei schreiben</button>
              <button type="button" class="btn btn--outline btn--sm" data-repair-check="${esc(f.id)}" title="EPUB auf typische Fehler prüfen, ändert nichts">Prüfen</button>
              ${f.has_original ? `<button type="button" class="btn btn--outline btn--sm" data-restore-orig="${esc(f.id)}" title="Die gesicherte Originaldatei zurückholen">Original wiederherstellen</button>` : ''}
            ` : ''}
            ${book.is_mine === false ? '' : `<button type="button" class="icon-btn" data-del-file="${esc(f.id)}" aria-label="Datei löschen" title="Datei aus diesem Buch entfernen"><span aria-hidden="true">✕</span></button>`}
          </div>
        </div>`;
      }).join('');
    }

    let draftStatus = book.status;
    let draftOwnership = book.ownership || 'none';
    let draftRating = book.rating;
    let draftPrivate = Boolean(book.is_private);
    let draftWishlistRank = book.wishlist_rank || null;
    let planTargetDate = book.plan_target_date || '';
    let planPaused = Boolean(book.plan_paused);
    let assignedShelves = new Set(book.shelf_ids || []);
    let assignedTagIds = new Set((book.tags || []).map((t) => t.id));
    let newTagColor = TAG_PALETTE[0];
    const wlId = state.me?.wishlist_shelf_id;
    const ageLabel = bookAgeLabel(book, wlId);

    const back = navBack();
    viewRoot.innerHTML = `
      <a href="${esc(back.href)}" class="detail-back" data-nav-back><span aria-hidden="true">←</span> ${esc(back.label)}</a>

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
            ${book.is_mine === false ? '' : `
              <div class="detail-share-row">
                <button type="button" class="btn btn--outline btn--sm btn-icon-only" id="btn-share-book" aria-label="Teilen" title="Teilen">${SHARE_ICON}</button>
                <button type="button" class="btn btn--outline btn--sm btn-icon-only" id="btn-share-qr" aria-label="QR-Code" title="QR-Code">${QR_ICON}</button>
              </div>`}
            <p class="meta-label detail-booklists" id="detail-booklists" data-book="${esc(book.id)}" hidden></p>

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
              ${book.reading_time ? `<div class="meta-cell">
                <span class="meta-label">Lesezeit</span>
                <strong>${esc(readingTimeSummary(book.reading_time))}</strong>
              </div>` : ''}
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

            <div class="genre-list" id="book-genre-list" ${(book.genres?.length || book.tags?.length) ? '' : 'hidden'}>
              ${(book.genres || []).map((g) => `<span class="genre-chip">${esc(g)}</span>`).join('')}
              ${(book.tags || []).map((t) => tagChipHtml(t, { tag: 'button', extra: `data-tag-filter="${esc(t.id)}" title="Alle Bücher mit „${esc(t.name)}“ anzeigen"` })).join('')}
            </div>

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

              <div class="form-actions rt-book-start">
                <button type="button" class="btn btn--outline btn--sm" id="btn-timer-start" title="Lesezeit mit Timer erfassen">Lesen starten</button>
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
                  <span>Direkt in der Bibliothek teilen (sonst siehst nur du dieses Buch; getrennt vom Lesekreis)</span>
                </label>
                ${state.me?.auth_mode && state.me.auth_mode !== 'none' ? `
                <div class="field">
                  <label for="input-internal-vis">Sichtbarkeit im Lesekreis</label>
                  <select id="input-internal-vis" class="select" style="width:100%;">
                    <option value="inherit" ${(book.internal_visibility || 'inherit') === 'inherit' ? 'selected' : ''}>Wie globale Lesekreis-Einstellung</option>
                    <option value="private" ${book.internal_visibility === 'private' ? 'selected' : ''}>Privat (im Lesekreis verbergen)</option>
                    <option value="internal" ${book.internal_visibility === 'internal' ? 'selected' : ''}>Im Lesekreis sichtbar</option>
                  </select>
                </div>` : ''}`}
              </div>
              <div id="detail-circle-peers" class="circle-peers-row" hidden></div>
              <div id="detail-group-read" class="group-read-entry" hidden></div>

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

            <div class="alert-box" id="detail-undo-alert" role="alert" hidden style="margin-top:12px;"></div>

            <div class="rating-history-block">
              <h3 class="meta-label">Bewertungsverlauf</h3>
              <div id="rating-history-box">${renderRatingHistoryHtml(book.rating_history)}</div>
            </div>
          </section>

          <section class="panel" id="detail-plan-panel" aria-label="Leseplan" ${draftStatus === 'unread' || draftStatus === 'reading' ? '' : 'hidden'}>
            <div class="panel-head">
              <h2 class="shelf-title">Leseplan</h2>
              <span id="detail-plan-badge"></span>
            </div>
            <div class="reading-grid" style="align-items:end;margin-bottom:10px;">
              <div class="field">
                <label for="input-plan-target">Zieldatum (optional)</label>
                <input type="date" id="input-plan-target" class="input" value="${esc(planTargetDate)}" />
              </div>
              <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
                <button type="button" class="btn btn--outline btn--sm" id="btn-plan-pause" aria-pressed="${planPaused ? 'true' : 'false'}" title="${planPaused ? 'Pausierten Leseplan fortsetzen' : 'Leseplan pausieren'}" ${planTargetDate ? '' : 'hidden'}>${planPaused ? 'Fortsetzen' : 'Pausieren'}</button>
                <button type="button" class="btn btn--outline btn--sm" id="btn-plan-remove" title="Leseplan für dieses Buch entfernen" ${planTargetDate ? '' : 'hidden'}>Plan entfernen</button>
              </div>
            </div>
            <p class="meta-label" id="detail-plan-summary" style="text-transform:none;letter-spacing:0;"></p>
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
                      <button type="button" class="icon-btn" data-del-session="${esc(ses.id)}" aria-label="Lesedurchgang löschen" title="Durchgang löschen"><span aria-hidden="true">✕</span></button>
                    </div>
                  </li>
                `).join('')}
              </ol>
            ` : '<p class="meta-label">Noch keine abgeschlossenen Lesedurchgänge verzeichnet. Klicke auf „+ Durchgang“ oder starte ein Re-Read.</p>'}
            </div>
          </section>

          <section class="panel" aria-label="Zitate und Lieblingszitate">
            <div class="panel-head">
              <h2 class="shelf-title">Zitate &amp; Lieblingszitate</h2>
              <span class="meta-label">${(book.quotes || []).length} gespeichert · <a href="#/quotes" class="dash-inline-link">Alle Zitate</a></span>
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
                          <span aria-hidden="true">${q.is_favorite ? '★' : '☆'}</span> ${q.is_favorite ? 'Lieblingszitat' : 'Favorit'}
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

          ${book.is_mine !== false ? '<section class="panel" id="detail-editions-panel" aria-label="Weitere Ausgaben"></section>' : ''}

          ${book.series_books && book.series_books.length ? `
            <section class="panel" aria-label="Weitere Bände dieser Reihe">
              <div class="panel-head">
                <h2 class="shelf-title">Reihe: ${esc(book.series)}</h2>
                <span class="meta-label">${book.series_books.length} weitere</span>
              </div>
              <div class="shelf-row">${book.series_books.map(renderBookCard).join('')}</div>
            </section>
          ` : ''}

          <section class="panel" id="detail-sync-diag-panel" ${((book.files && book.files.length > 0) || ['digital', 'both'].includes(draftOwnership) || ['reading', 'read'].includes(draftStatus) || Boolean(pendingFor(book.id))) ? '' : 'hidden'} aria-label="Sync-Diagnose">
            <div class="panel-head">
              <h2 class="shelf-title">Sync-Diagnose</h2>
              <div style="display:flex;gap:8px;align-items:center;">
                <span id="detail-sync-diag-badge"></span>
                <button type="button" class="btn btn--outline btn--sm" id="btn-refresh-sync-diag" aria-label="Sync-Diagnose aktualisieren" title="Sync-Diagnose aktualisieren"><span aria-hidden="true">↻</span></button>
              </div>
            </div>
            <div id="detail-sync-diag-body"><p class="meta-label">Lade Sync-Diagnose …</p></div>
          </section>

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
              <button type="button" class="btn btn--outline btn--sm" id="btn-refresh-enrichment" aria-label="Score und Wikidata neu abfragen" title="Neu abfragen"><span aria-hidden="true">↻</span></button>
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
              <div class="file-list" id="detail-files-list">
                ${renderFileRowsHtml()}
              </div>
              <p class="meta-label" id="detail-offline-summary" style="margin-top:8px;" hidden></p>
            ` : `
              <p class="meta-label" style="margin-bottom:10px;">Noch keine E-Book-Datei hinterlegt. Lade über „Datei“ eine EPUB-, MOBI- oder AZW3-Datei hoch.</p>
            `}
            <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:12px;">
              ${book.is_mine === false ? '' : `
                <button type="button" class="btn btn--outline btn--sm btn-icon-mob" id="btn-attach-file" aria-label="Datei hochladen" title="Datei hochladen">${ICO.upload}<span class="btn-lbl">Datei</span></button>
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
            ${state.shelves.some((sh) => !sh.filter_rule) ? `
              <div class="shelf-chip-group" id="book-shelf-chips">
                ${state.shelves.filter((sh) => !sh.filter_rule).map((sh) => `
                  <button type="button" class="shelf-toggle" data-sid="${esc(sh.id)}" aria-pressed="${assignedShelves.has(sh.id)}" title="Regal „${esc(sh.name)}“ zuordnen oder entfernen">
                    ${esc(sh.name)}
                  </button>
                `).join('')}
              </div>
            ` : '<p class="meta-label">Noch keine eigenen Regale angelegt. Erstelle über „Neu“ dein erstes Regal.</p>'}
          </section>

          <section class="panel" aria-label="Tags" id="book-tag-card">
            <div class="panel-head">
              <h2 class="shelf-title">Tags</h2>
              <span class="meta-label">Nur für dich sichtbar</span>
            </div>
            ${(state.tags || []).length ? `
              <div class="shelf-chip-group" id="book-tag-toggles">
                ${state.tags.map((t) => `
                  <button type="button" class="shelf-toggle tag-toggle" data-tag-toggle="${esc(t.id)}" aria-pressed="${assignedTagIds.has(t.id)}" title="Tag „${esc(t.name)}“ zuordnen oder entfernen">
                    <span class="tag-dot" style="--tag-bg:${safeTagColor(t.color)}" aria-hidden="true"></span>${esc(t.name)}
                  </button>
                `).join('')}
              </div>
            ` : '<p class="meta-label">Noch keine Tags angelegt. Lege unten einen neuen an.</p>'}
            <form id="book-tag-form" class="tag-inline-form">
              <div class="field">
                <label for="book-tag-new">Neuer Tag</label>
                <input id="book-tag-new" class="input" maxlength="40" placeholder="z. B. Sommerlektüre" />
              </div>
              <div class="field">
                <span class="meta-label">Farbe</span>
                ${tagPaletteHtml('neuen Tag', newTagColor)}
              </div>
              <button type="submit" class="btn btn--outline btn--sm" title="Tag anlegen und diesem Buch zuweisen">Anlegen &amp; zuweisen</button>
            </form>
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
    const undoAlertEl = $('#detail-undo-alert');
    const readingFormEl = $('#reading-form');
    mountTimerButton($('#btn-timer-start'), { bookId: book.id });
    const nowDate = new Date();
    const todayStr = `${nowDate.getFullYear()}-${String(nowDate.getMonth() + 1).padStart(2, '0')}-${String(nowDate.getDate()).padStart(2, '0')}`;

    const isMounted = () => navToken === activeDetailToken && Boolean(readingFormEl) && document.body.contains(readingFormEl);

    let lastSavedState = {
      status: book.status,
      ownership: book.ownership || 'none',
      current_page: book.current_page ?? null,
    };

    function clearUndoAlert() {
      if (!undoAlertEl) return;
      undoAlertEl.hidden = true;
      undoAlertEl.innerHTML = '';
    }

    function showUndoAlert(message) {
      if (!undoAlertEl || !isMounted()) return;
      undoAlertEl.hidden = false;
      undoAlertEl.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;width:100%;">
          <div>
            <strong>Rückgängig nicht möglich</strong>
            <div class="meta-label" style="margin-top:4px;text-transform:none;letter-spacing:0;">${esc(message)}</div>
          </div>
          <button type="button" class="icon-btn" id="btn-close-undo-alert" aria-label="Hinweis schließen" title="Hinweis schließen"><span aria-hidden="true">✕</span></button>
        </div>`;
      $('#btn-close-undo-alert', undoAlertEl)?.addEventListener('click', clearUndoAlert);
    }

    function showUndoToast(message) {
      toast(message, {
        kind: 'ok',
        actionLabel: 'Rückgängig',
        actionTitle: 'Letzte Änderung rückgängig machen',
        onAction: async () => {
          clearUndoAlert();
          try {
            const rep = await api.undoBooks();
            if (rep?.conflicts && rep.conflicts.length > 0) {
              const conflictText = rep.conflicts
                .map((c) => `${c.title ? `${c.title}: ` : ''}${c.reason}`)
                .join(' · ');
              if (isMounted()) showUndoAlert(conflictText);
              toast(`Rückgängig blockiert: ${conflictText}`, 'error', { duration: 8000 });
              return;
            }
            if (!rep || rep.restored_count === 0) {
              toast('Keine Änderung zum Rückgängigmachen gefunden.', 'info');
              return;
            }
            toast('Änderung rückgängig gemacht.', 'ok');
            if (isMounted()) {
              await renderBookDetail(book.id);
            }
          } catch (err) {
            const errMsg = err?.message || 'Rückgängig fehlgeschlagen.';
            if (isMounted()) showUndoAlert(errMsg);
            toast(errMsg, 'error', { duration: 8000 });
          }
        },
      });
    }

    function shouldShowSyncDiag() {
      return Boolean(
        (book.files && book.files.length > 0)
        || draftOwnership === 'digital'
        || draftOwnership === 'both'
        || draftStatus === 'reading'
        || draftStatus === 'read'
        || pendingFor(book.id),
      );
    }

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
                <button type="button" class="icon-btn" data-del-session="${esc(ses.id)}" aria-label="Lesedurchgang löschen" title="Durchgang löschen"><span aria-hidden="true">✕</span></button>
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
            if (isMounted()) await renderBookDetail(book.id);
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

    // ─── T26: OPTIONALER LESEPLAN PRO BUCH ───
    const planPanel = $('#detail-plan-panel');
    const planBadgeEl = $('#detail-plan-badge');
    const planTargetEl = $('#input-plan-target');
    const planPauseBtn = $('#btn-plan-pause');
    const planRemoveBtn = $('#btn-plan-remove');
    const planSummaryEl = $('#detail-plan-summary');

    function renderReadingPlan() {
      if (!planPanel || !isMounted()) return;
      const showPlan = draftStatus === 'unread' || draftStatus === 'reading';
      planPanel.hidden = !showPlan;
      if (!showPlan) return;

      const hasPlan = Boolean(planTargetDate);
      if (planTargetEl && planTargetEl.value !== planTargetDate) {
        planTargetEl.value = planTargetDate;
      }
      if (planPauseBtn) {
        planPauseBtn.hidden = !hasPlan;
        planPauseBtn.textContent = planPaused ? 'Fortsetzen' : 'Pausieren';
        planPauseBtn.setAttribute('aria-pressed', String(planPaused));
        planPauseBtn.title = planPaused ? 'Pausierten Leseplan fortsetzen' : 'Leseplan pausieren';
      }
      if (planRemoveBtn) {
        planRemoveBtn.hidden = !hasPlan;
      }

      if (!hasPlan) {
        if (planBadgeEl) planBadgeEl.innerHTML = '';
        if (planSummaryEl) {
          planSummaryEl.textContent = 'Kein Leseplan hinterlegt. Wähle ein Zieldatum, um einen groben Tagesbedarf zu sehen.';
        }
        return;
      }

      const totalPages = Number.isFinite(book.page_count) && book.page_count > 0 ? book.page_count : null;
      const curRaw = curPageEl?.value.trim() ?? '';
      const parsedCur = curRaw !== '' ? Number(curRaw) : (book.current_page ?? 0);
      const curPage = Number.isFinite(parsedCur) && parsedCur > 0 ? parsedCur : 0;
      const remainingPages = totalPages !== null ? Math.max(0, totalPages - curPage) : null;
      const diff = daysUntilDue(planTargetDate);

      if (planPaused) {
        if (planBadgeEl) planBadgeEl.innerHTML = '<span class="badge badge--nofile">Pausiert</span>';
        if (planSummaryEl) {
          planSummaryEl.textContent = remainingPages !== null
            ? `Leseplan pausiert · Ziel: ${fmtDateDe(planTargetDate)} · noch ${remainingPages} ${remainingPages === 1 ? 'Seite' : 'Seiten'} offen.`
            : `Leseplan pausiert · Ziel: ${fmtDateDe(planTargetDate)}.`;
        }
        return;
      }

      if (diff === null) {
        if (planBadgeEl) planBadgeEl.innerHTML = '';
        if (planSummaryEl) planSummaryEl.textContent = `Ziel: ${fmtDateDe(planTargetDate)}.`;
        return;
      }

      if (diff < 0) {
        if (planBadgeEl) planBadgeEl.innerHTML = '<span class="badge badge--abandoned">Überschritten</span>';
        if (planSummaryEl) {
          planSummaryEl.textContent = remainingPages !== null
            ? `Zieldatum am ${fmtDateDe(planTargetDate)} überschritten (${remainingPages} Restseiten). Datum oben einfach verschieben.`
            : `Zieldatum am ${fmtDateDe(planTargetDate)} überschritten. Datum oben einfach verschieben.`;
        }
        return;
      }

      if (diff === 0) {
        if (planBadgeEl) planBadgeEl.innerHTML = '<span class="badge badge--library">Heute</span>';
        if (planSummaryEl) {
          if (remainingPages === 0) {
            planSummaryEl.textContent = `Zieldatum heute (${fmtDateDe(planTargetDate)}) · alle Seiten erreicht.`;
          } else if (remainingPages !== null) {
            planSummaryEl.textContent = `Zieldatum heute (${fmtDateDe(planTargetDate)}) · noch ${remainingPages} ${remainingPages === 1 ? 'Seite' : 'Seiten'}.`;
          } else {
            planSummaryEl.textContent = `Zieldatum ist heute (${fmtDateDe(planTargetDate)}).`;
          }
        }
        return;
      }

      if (planBadgeEl) planBadgeEl.innerHTML = '<span class="badge badge--reading">Aktiv</span>';
      if (planSummaryEl) {
        if (remainingPages === 0) {
          planSummaryEl.textContent = `Alle Seiten erreicht · Ziel: ${fmtDateDe(planTargetDate)} (noch ${diff} ${diff === 1 ? 'Tag' : 'Tage'}).`;
        } else if (remainingPages !== null) {
          const perDay = Math.ceil(remainingPages / diff);
          planSummaryEl.textContent = `Richtwert: ca. ${perDay} ${perDay === 1 ? 'Seite' : 'Seiten'}/Tag (${remainingPages} Restseiten in ${diff} ${diff === 1 ? 'Tag' : 'Tagen'} bis ${fmtDateDe(planTargetDate)}).`;
        } else {
          planSummaryEl.textContent = `Noch ${diff} ${diff === 1 ? 'Tag' : 'Tage'} bis ${fmtDateDe(planTargetDate)} (Seitenzahl fehlt für Tagesbedarf).`;
        }
      }
    }

    async function savePlanUpdate(payload, feedbackMsg) {
      if (!isMounted()) return;
      const controls = [planTargetEl, planPauseBtn, planRemoveBtn].filter(Boolean);
      controls.forEach((el) => { el.disabled = true; });
      try {
        const saved = await api.setReadingPlan(book.id, payload);
        if (!isMounted()) return;
        planTargetDate = saved.plan_target_date || '';
        planPaused = Boolean(saved.plan_paused);
        book.plan_target_date = saved.plan_target_date ?? null;
        book.plan_paused = planPaused;
        const idx = (state.books || []).findIndex((x) => x.id === book.id);
        if (idx >= 0) {
          state.books[idx] = {
            ...state.books[idx],
            plan_target_date: book.plan_target_date,
            plan_paused: planPaused,
          };
        }
        renderReadingPlan();
        if (feedbackMsg) toast(feedbackMsg, 'ok');
      } catch (err) {
        if (isMounted()) {
          if (planTargetEl) planTargetEl.value = planTargetDate;
          renderReadingPlan();
          toast(err?.message || 'Leseplan konnte nicht gespeichert werden.', 'error');
        }
      } finally {
        controls.forEach((el) => { el.disabled = false; });
      }
    }

    renderReadingPlan();

    planTargetEl?.addEventListener('change', () => {
      const nextDate = planTargetEl.value.trim();
      if (!nextDate) {
        savePlanUpdate({ target_date: null, paused: false }, 'Leseplan entfernt.');
      } else {
        savePlanUpdate({ target_date: nextDate, paused: planPaused }, 'Zieldatum gespeichert.');
      }
    });

    planPauseBtn?.addEventListener('click', () => {
      if (!planTargetDate) return;
      const nextPaused = !planPaused;
      savePlanUpdate(
        { target_date: planTargetDate, paused: nextPaused },
        nextPaused ? 'Leseplan pausiert.' : 'Leseplan fortgesetzt.',
      );
    });

    planRemoveBtn?.addEventListener('click', () => {
      savePlanUpdate({ target_date: null, paused: false }, 'Leseplan entfernt.');
    });

    // ─── T25: SYNC-DIAGNOSE & EXPLIZITE KONFLIKTAUFLÖSUNG ───
    const syncDiagPanel = $('#detail-sync-diag-panel');
    const syncDiagBadge = $('#detail-sync-diag-badge');
    const syncDiagBody = $('#detail-sync-diag-body');

    function syncSourceLabel(source) {
      if (source === 'kosync_progress') return 'KOSync Live-Stand';
      if (source === 'kosync_history') return 'KOSync Verlauf';
      if (source === 'reading_state' || source === 'reader' || source === 'manual') return 'Bibliothek / Reader';
      return source || 'Unbekannt';
    }

    function applyResolvedReadingToForm(freshBook, rs) {
      if (!isMounted()) return;
      if (freshBook) {
        syncBookInState(freshBook);
        draftStatus = freshBook.status;
        draftOwnership = freshBook.ownership || 'none';
        startedEl.value = freshBook.started_at || '';
        finishedEl.value = freshBook.finished_at || '';
        curPageEl.value = freshBook.current_page ?? '';
        planTargetDate = freshBook.plan_target_date || '';
        planPaused = Boolean(freshBook.plan_paused);
        renderSessionsBox(freshBook.sessions);
      } else if (rs) {
        draftStatus = rs.status || draftStatus;
        curPageEl.value = rs.current_page ?? '';
        if ('plan_target_date' in rs) planTargetDate = rs.plan_target_date || '';
        if ('plan_paused' in rs) planPaused = Boolean(rs.plan_paused);
      }
      lastSavedState = {
        status: draftStatus,
        ownership: draftOwnership,
        current_page: curPageEl.value.trim() ? Number(curPageEl.value.trim()) : null,
      };
      $('#status-seg')?.querySelectorAll('[data-st]').forEach((b) => {
        b.setAttribute('aria-pressed', String(b.dataset.st === draftStatus));
      });
      syncOwnershipSubfields();
      updateDetailEyebrow();
      syncDetailPriorityUi();
      renderReadingPlan();
    }

    function renderSyncDiagnosis(diag) {
      if (!syncDiagPanel || !syncDiagBody || !isMounted()) return;
      const pending = pendingFor(book.id);
      if (syncDiagBadge) {
        if (pending?.conflict || diag?.has_conflict) {
          syncDiagBadge.innerHTML = '<span class="badge badge--abandoned">Sync-Konflikt</span>';
        } else if (pending) {
          syncDiagBadge.innerHTML = '<span class="badge badge--reading">Offline vorgemerkt</span>';
        } else if (diag?.entries?.length) {
          syncDiagBadge.innerHTML = '<span class="badge badge--read">Synchron</span>';
        } else {
          syncDiagBadge.innerHTML = '';
        }
      }

      const pendingHtml = pending ? (pending.conflict ? `
        <div class="alert-box" role="alert" style="margin-bottom:12px;">
          <strong>Offline-Konflikt im Browser-Reader</strong>
          <span>Lokal vorgemerkt: Kapitel ${pending.chapter + 1}${pending.totalChapters ? ` / ${pending.totalChapters}` : ''} (${esc(fmtDateTimeDe(pending.clientUpdatedAt))}).${Number.isInteger(pending.conflict.current_chapter) ? ` Server: Kapitel ${pending.conflict.current_chapter + 1}.` : ''}</span>
          <div class="form-actions" style="margin-top:6px;">
            <button type="button" class="btn btn--primary btn--sm" id="btn-diag-offline-keep" title="Vorgemerkte lokale Reader-Position auf dem Server übernehmen">Position übernehmen</button>
            <button type="button" class="btn btn--outline btn--sm" id="btn-diag-offline-server" title="Lokalen Offline-Stand verwerfen und Serverstand behalten">Serverstand behalten</button>
          </div>
        </div>
      ` : `
        <div class="alert-box alert-box--info" role="status" style="margin-bottom:12px;">
          <strong>Ausstehendes Offline-Update (Browser-Reader)</strong>
          <span>Kapitel ${pending.chapter + 1}${pending.totalChapters ? ` / ${pending.totalChapters}` : ''} vorgemerkt am ${esc(fmtDateTimeDe(pending.clientUpdatedAt))}, wartet auf Übertragung.</span>
          <div class="form-actions" style="margin-top:6px;">
            <button type="button" class="btn btn--outline btn--sm" id="btn-diag-offline-flush" title="Ausstehendes Offline-Update jetzt an den Server senden">Jetzt synchronisieren</button>
          </div>
        </div>
      `) : '';

      const rs = diag?.reading_state || {
        status: draftStatus,
        current_page: book.current_page ?? null,
        current_chapter: book.current_chapter ?? null,
        updated_at: book.updated_at || null,
        last_device: null,
      };
      const hasRsPos = rs.current_page != null || rs.current_chapter != null;
      const rsHtml = `
        <div class="sync-diag-summary">
          <div class="meta-strip" style="margin:0;">
            <div class="meta-cell">
              <span class="meta-label">Aktueller Stand</span>
              <strong>${esc(statusLabel(rs.status))}</strong>
            </div>
            <div class="meta-cell">
              <span class="meta-label">Seite</span>
              <strong>${rs.current_page != null ? `${rs.current_page}${diag?.page_count ? ` / ${diag.page_count}` : ''} S.` : '–'}</strong>
            </div>
            <div class="meta-cell">
              <span class="meta-label">Kapitel</span>
              <strong>${rs.current_chapter != null ? `Kap. ${rs.current_chapter + 1}${diag?.total_chapters ? ` / ${diag.total_chapters}` : ''}` : '–'}</strong>
            </div>
            <div class="meta-cell">
              <span class="meta-label">Aktualisiert</span>
              <strong>${rs.updated_at ? esc(fmtDateTimeDe(rs.updated_at)) : '–'}</strong>
            </div>
            <div class="meta-cell">
              <span class="meta-label">Letztes Gerät</span>
              <strong>${esc(rs.last_device || '–')}</strong>
            </div>
          </div>
          ${(diag?.has_conflict && hasRsPos) ? `
            <div style="margin-top:10px;display:flex;justify-content:flex-end;">
              <button type="button" class="btn btn--outline btn--sm" id="btn-diag-keep-rs" title="Aktuellen Lesestand der Bibliothek bestätigen und mit KOSync abgleichen">Position übernehmen (aktueller Stand)</button>
            </div>
          ` : ''}
        </div>
      `;

      const entries = diag?.entries || [];
      const entriesHtml = entries.length ? `
        <div class="sync-diag-list">
          ${entries.map((entry, idx) => {
            const pct = Math.round((entry.percentage || 0) * 100);
            const whenIso = entry.timestamp ? new Date(entry.timestamp * 1000).toISOString() : '';
            const whenText = entry.timestamp
              ? `${fmtDateTimeDe(whenIso)} (${fmtRelativeAgo(entry.timestamp)})`
              : '–';
            const estBits = [
              `${pct}%`,
              entry.page_estimate != null ? `ca. S. ${entry.page_estimate}` : null,
              entry.chapter_estimate != null ? `ca. Kap. ${entry.chapter_estimate + 1}` : null,
            ].filter(Boolean).join(' · ');
            return `
              <div class="file-row sync-diag-row">
                <div class="file-row-info">
                  <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
                    <strong class="file-row-name">${esc(entry.device)}</strong>
                    <span class="badge ${entry.confirmed ? 'badge--read' : 'badge--abandoned'}">${entry.confirmed ? 'Bestätigt' : 'Unbestätigt'}</span>
                  </div>
                  <span class="meta-label">${esc(syncSourceLabel(entry.source))} · ${esc(whenText)}</span>
                  <span class="meta-label">Schätzung: ${esc(estBits)}</span>
                </div>
                <div class="file-row-actions">
                  <button type="button" class="btn btn--outline btn--sm" data-sync-resolve-idx="${idx}" title="Position dieses Geräts als aktuellen Lesestand übernehmen">Position übernehmen</button>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      ` : '<p class="meta-label" style="margin-top:10px;">Noch keine externen Sync-Geräte für dieses Buch protokolliert.</p>';

      syncDiagBody.innerHTML = pendingHtml + rsHtml + entriesHtml;

      $('#btn-diag-offline-keep', syncDiagBody)?.addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        btn.disabled = true;
        try {
          const outcome = await resolveConflict(book.id, 'keep-local');
          if (outcome === 'saved') {
            toast('Lokale Reader-Position übernommen.', 'ok');
            const freshBook = await api.getBook(book.id).catch(() => null);
            if (freshBook) applyResolvedReadingToForm(freshBook, null);
          }
          await loadSyncDiagnosis();
        } catch (err) {
          toast(err?.message || 'Übernahme fehlgeschlagen.', 'error');
          btn.disabled = false;
        }
      });

      $('#btn-diag-offline-server', syncDiagBody)?.addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        btn.disabled = true;
        try {
          await resolveConflict(book.id, 'use-server');
          toast('Lokales Offline-Update verworfen.', 'ok');
          await loadSyncDiagnosis();
        } catch (err) {
          toast(err?.message || 'Aktion fehlgeschlagen.', 'error');
          btn.disabled = false;
        }
      });

      $('#btn-diag-offline-flush', syncDiagBody)?.addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        btn.disabled = true;
        try {
          await flushPending();
          const freshBook = await api.getBook(book.id).catch(() => null);
          if (freshBook) applyResolvedReadingToForm(freshBook, null);
          await loadSyncDiagnosis();
        } catch (err) {
          toast(err?.message || 'Synchronisation fehlgeschlagen.', 'error');
          btn.disabled = false;
        }
      });

      $('#btn-diag-keep-rs', syncDiagBody)?.addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        btn.disabled = true;
        try {
          const resolved = await api.syncResolve(book.id, {
            target_source: 'reading_state',
            current_page: rs.current_page ?? null,
            current_chapter: rs.current_chapter ?? null,
          });
          if (!isMounted()) return;
          toast('Aktueller Lesestand bestätigt.', 'ok');
          renderSyncDiagnosis(resolved);
        } catch (err) {
          toast(err?.message || 'Bestätigung fehlgeschlagen.', 'error');
          btn.disabled = false;
        }
      });

      syncDiagBody.querySelectorAll('[data-sync-resolve-idx]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const entry = entries[Number(btn.dataset.syncResolveIdx)];
          if (!entry) return;
          btn.disabled = true;
          try {
            const resolved = await api.syncResolve(book.id, {
              target_source: entry.source,
              percentage: entry.percentage,
              current_page: entry.page_estimate ?? null,
              current_chapter: entry.chapter_estimate ?? null,
            });
            if (!isMounted()) return;
            const freshBook = await api.getBook(book.id).catch(() => null);
            applyResolvedReadingToForm(freshBook, resolved?.reading_state);
            toast(`Position von ${entry.device} übernommen.`, 'ok');
            renderSyncDiagnosis(resolved);
          } catch (err) {
            toast(err?.message || 'Position konnte nicht übernommen werden.', 'error');
            btn.disabled = false;
          }
        });
      });
    }

    async function loadSyncDiagnosis() {
      if (!syncDiagPanel || !syncDiagBody || !isMounted()) return;
      if (!shouldShowSyncDiag()) {
        syncDiagPanel.hidden = true;
        return;
      }
      syncDiagPanel.hidden = false;
      try {
        const diag = await api.syncDiagnosis(book.id);
        if (!isMounted()) return;
        renderSyncDiagnosis(diag);
      } catch (err) {
        if (!isMounted()) return;
        syncDiagBody.innerHTML = `<div class="alert-box" role="alert"><strong>Sync-Diagnose konnte nicht geladen werden</strong><span>${esc(err?.message || 'Unbekannter Fehler')}. Nutze das Aktualisieren-Symbol, um es erneut zu versuchen.</span></div>`;
      }
    }

    if (shouldShowSyncDiag()) {
      loadSyncDiagnosis();
    }
    $('#btn-refresh-sync-diag')?.addEventListener('click', () => loadSyncDiagnosis());
    const editionsRoot = $('#detail-editions-panel');
    if (editionsRoot) {
      mountEditionsPanel(editionsRoot, book.id, {
        isMounted,
        onChange: () => refreshLibrary(),
      }).catch(() => { editionsRoot.hidden = true; });
    }
    offProgress = onProgressStatus((id) => {
      if (id === book.id && isMounted()) loadSyncDiagnosis();
    });

    async function saveReadingState(silent = true, ratingChanged = false, statusChanged = false) {
      if (!isMounted()) return;
      hintEl.textContent = 'Speichert …';
      clearUndoAlert();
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
        if (!isMounted()) return;

        const didStatusChange = saved.status !== lastSavedState.status;
        const didOwnershipChange = (saved.ownership || 'none') !== lastSavedState.ownership;
        const didPageChange = (saved.current_page ?? null) !== lastSavedState.current_page;
        lastSavedState = {
          status: saved.status,
          ownership: saved.ownership || 'none',
          current_page: saved.current_page ?? null,
        };

        draftStatus = saved.status;
        draftOwnership = saved.ownership || draftOwnership;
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
        if ('plan_target_date' in saved) planTargetDate = saved.plan_target_date || '';
        if ('plan_paused' in saved) planPaused = Boolean(saved.plan_paused);
        book.current_page = saved.current_page;
        book.plan_target_date = saved.plan_target_date ?? null;
        book.plan_paused = Boolean(saved.plan_paused);
        renderReadingPlan();
        hintEl.textContent = 'Gespeichert';

        const stateBookIdx = (state.books || []).findIndex((x) => x.id === book.id);
        if (stateBookIdx >= 0) {
          state.books[stateBookIdx] = {
            ...state.books[stateBookIdx],
            status: saved.status,
            ownership: saved.ownership,
            rating: saved.rating,
            current_page: saved.current_page,
            current_chapter: saved.current_chapter,
            started_at: saved.started_at,
            finished_at: saved.finished_at,
            is_private: saved.is_private,
            wishlist_rank: saved.wishlist_rank,
            library_due_at: saved.library_due_at,
            lent_to: saved.lent_to,
            lent_at: saved.lent_at,
            plan_target_date: saved.plan_target_date ?? null,
            plan_paused: Boolean(saved.plan_paused),
          };
        }

        if (didStatusChange || didOwnershipChange || didPageChange) {
          const undoMsg = didStatusChange
            ? `Status auf „${statusLabel(saved.status)}“ geändert.`
            : didOwnershipChange
              ? `Besitzart auf „${ownershipLabel(saved.ownership)}“ geändert.`
              : `Lesefortschritt gespeichert${saved.current_page != null ? ` (S. ${saved.current_page})` : ''}.`;
          showUndoToast(undoMsg);
        } else if (!silent) {
          toast('Gespeichert.', 'ok');
        }

        if (ratingChanged || statusChanged || didStatusChange || didOwnershipChange) {
          try {
            const freshDetail = await api.getBook(book.id);
            if (!isMounted()) return;
            syncBookInState(freshDetail);
            assignedShelves = new Set(freshDetail.shelf_ids || []);
            viewRoot.querySelectorAll('[data-sid]').forEach((b) => {
              b.setAttribute('aria-pressed', String(assignedShelves.has(b.dataset.sid)));
            });
            syncDetailPriorityUi();
            const histBox = $('#rating-history-box');
            if (histBox) histBox.innerHTML = renderRatingHistoryHtml(freshDetail.rating_history);
            renderSessionsBox(freshDetail.sessions);
          } catch { /* ignore detail refresh error */ }
        }

        if (shouldShowSyncDiag()) {
          loadSyncDiagnosis();
        }
      } catch (err) {
        if (!isMounted()) return;
        hintEl.textContent = 'Speichern fehlgeschlagen';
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
        if (isMounted()) await renderBookDetail(book.id);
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
        if (isMounted()) await renderBookDetail(book.id);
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
          if (isMounted()) await renderBookDetail(book.id);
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
        const created = await api.createQuote(book.id, {
          quote_text: txt,
          page_ref: $('#dq-page').value.trim() || null,
          note: $('#dq-note').value.trim() || null,
          category: $('#dq-category')?.value.trim() || null,
          rating: Number.isInteger(ratingNum) && ratingNum >= 1 && ratingNum <= 10 ? ratingNum : null,
          is_favorite: $('#dq-fav').checked,
        });
        if (Array.isArray(state.quotes) && created) {
          state.quotes.unshift({
            ...created,
            book_title: book.title,
            book_authors: book.authors || [],
          });
        }
        toast('Zitat gespeichert.', 'ok');
        if (isMounted()) await renderBookDetail(book.id);
      } catch (err) {
        toast(err.message, 'error');
      }
    });
    viewRoot.querySelectorAll('[data-detail-fav-quote]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const qid = btn.dataset.detailFavQuote;
        const nextFav = btn.dataset.curFav !== '1';
        try {
          const updated = await api.updateQuote(qid, { is_favorite: nextFav });
          if (Array.isArray(state.quotes) && updated) {
            const qi = state.quotes.findIndex((q) => q.id === qid);
            if (qi >= 0) state.quotes[qi] = { ...state.quotes[qi], ...updated };
          }
          if (isMounted()) await renderBookDetail(book.id);
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    });
    viewRoot.querySelectorAll('[data-detail-del-quote]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!confirm('Dieses Zitat löschen?')) return;
        const qid = btn.dataset.detailDelQuote;
        try {
          await api.deleteQuote(qid);
          if (Array.isArray(state.quotes)) {
            state.quotes = state.quotes.filter((q) => q.id !== qid);
          }
          toast('Zitat gelöscht.', 'ok');
          if (isMounted()) await renderBookDetail(book.id);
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
        renderReadingPlan();
        saveReadingState(true, false, true);
      });
    });

    startedEl.addEventListener('change', () => saveReadingState(true, false));
    finishedEl.addEventListener('change', () => saveReadingState(true, false));
    curPageEl.addEventListener('input', () => renderReadingPlan());
    curPageEl.addEventListener('change', () => {
      renderReadingPlan();
      saveReadingState(true, false);
    });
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
        if (!isMounted()) return;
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
        if (!isMounted()) return;
        book.internal_visibility = next;
        toast('Lesekreis-Sichtbarkeit gespeichert.', 'ok');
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
          if (!isMounted() || !Array.isArray(peers) || !peers.length) return;
          peersBox.hidden = false;
          peersBox.innerHTML = `<span class="meta-label">Auch im Lesekreis bei</span>` + peers.map((p) => {
            const name = (p.display_name && p.display_name.trim()) ? p.display_name.trim() : p.username;
            const stars = p.rating ? ` (${fmtStars(p.rating)})` : '';
            return `<a href="#/circle" class="chip-meta">${esc(name)}${esc(stars)}</a>`;
          }).join('');
        }).catch(() => {});
      }
    }

    if (state.me?.auth_mode && state.me.auth_mode !== 'none') {
      mountBookReadEntry($('#detail-group-read'), book, { toast, isMounted }).catch(() => {});
    }

    $('#reading-form').addEventListener('submit', (e) => {
      e.preventDefault();
      saveReadingState(false, false);
    });

    // Custom shelf toggles
    viewRoot.querySelectorAll('[data-sid]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const sid = btn.dataset.sid;
        const prevIds = new Set(assignedShelves);
        if (assignedShelves.has(sid)) assignedShelves.delete(sid);
        else assignedShelves.add(sid);
        btn.setAttribute('aria-pressed', String(assignedShelves.has(sid)));
        syncDetailPriorityUi();
        clearUndoAlert();
        try {
          const applied = await api.setBookShelves(book.id, [...assignedShelves]);
          if (!isMounted()) return;
          assignedShelves = new Set(Array.isArray(applied) ? applied : [...assignedShelves]);
          viewRoot.querySelectorAll('[data-sid]').forEach((b) => {
            b.setAttribute('aria-pressed', String(assignedShelves.has(b.dataset.sid)));
          });
          const freshDetail = await api.getBook(book.id).catch(() => null);
          if (!isMounted()) return;
          if (freshDetail) {
            syncBookInState(freshDetail);
            draftOwnership = freshDetail.ownership || draftOwnership;
            lastSavedState.ownership = draftOwnership;
            $('#ownership-seg')?.querySelectorAll('[data-own]').forEach((b) => {
              b.setAttribute('aria-pressed', String(b.dataset.own === draftOwnership));
            });
            syncOwnershipSubfields();
          } else {
            syncBookInState({ ...book, shelf_ids: [...assignedShelves] });
          }
          syncDetailPriorityUi();
          showUndoToast('Regal-Zuordnung geändert.');
        } catch (err) {
          assignedShelves = prevIds;
          btn.setAttribute('aria-pressed', String(assignedShelves.has(sid)));
          syncDetailPriorityUi();
          toast(err.message, 'error');
        }
      });
    });

    $('#btn-new-shelf-inline')?.addEventListener('click', () => openShelvesModal(() => renderBookDetail(book.id)));

    // Tags: Chips oben und Karte unten teilen sich `assignedTagIds`; Änderungen werden sofort gespeichert.
    const tagsNow = () => (state.tags || []).filter((t) => assignedTagIds.has(t.id));
    const genreChipsHtml = (book.genres || []).map((g) => `<span class="genre-chip">${esc(g)}</span>`).join('');
    function refreshDetailTagChips() {
      const host = $('#book-genre-list');
      if (!host) return;
      const tags = tagsNow();
      host.hidden = !((book.genres || []).length || tags.length);
      host.innerHTML = genreChipsHtml + tags.map((t) => tagChipHtml(t, { tag: 'button', extra: `data-tag-filter="${esc(t.id)}" title="Alle Bücher mit „${esc(t.name)}“ anzeigen"` })).join('');
    }
    function updateTagToggles() {
      viewRoot.querySelectorAll('[data-tag-toggle]').forEach((b) => {
        b.setAttribute('aria-pressed', String(assignedTagIds.has(b.dataset.tagToggle)));
      });
    }
    async function saveBookTags(nextIds) {
      const prev = new Set(assignedTagIds);
      assignedTagIds = new Set(nextIds);
      updateTagToggles();
      refreshDetailTagChips();
      try {
        const saved = await api.setBookTags(book.id, [...assignedTagIds]);
        if (!isMounted()) return;
        assignedTagIds = new Set(saved.map((t) => t.id));
        const entry = state.books.find((x) => x.id === book.id);
        if (entry) entry.tags = saved;
        updateTagToggles();
        refreshDetailTagChips();
      } catch (err) {
        if (!isMounted()) return;
        assignedTagIds = prev;
        updateTagToggles();
        refreshDetailTagChips();
        toast(err.message, 'error');
      }
    }
    $('#book-genre-list')?.addEventListener('click', (e) => {
      const chip = e.target instanceof Element ? e.target.closest('[data-tag-filter]') : null;
      if (!chip) return;
      state.filter.tags = [chip.dataset.tagFilter];
      state.gridLimit = null;
      location.hash = '#/';
    });
    viewRoot.querySelectorAll('[data-tag-toggle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.tagToggle;
        const next = new Set(assignedTagIds);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        saveBookTags([...next]);
      });
    });
    const tagForm = $('#book-tag-form');
    tagForm?.addEventListener('click', (e) => {
      const sw = e.target instanceof Element ? e.target.closest('[data-tag-color]') : null;
      if (!sw) return;
      newTagColor = sw.dataset.tagColor;
      tagForm.querySelectorAll('[data-tag-color]').forEach((b) => b.setAttribute('aria-checked', String(b === sw)));
    });
    tagForm?.querySelector('[data-tag-free]')?.addEventListener('change', (e) => {
      newTagColor = safeTagColor(e.target.value);
    });
    tagForm?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const input = $('#book-tag-new');
      const name = input?.value.trim() || '';
      if (!name) return;
      try {
        const created = await api.createTag({ name, color: newTagColor });
        if (!isMounted()) return;
        state.tags = await api.listTags();
        input.value = '';
        await saveBookTags([...assignedTagIds, created.id]);
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    // Lazy-load cached Community Score & Wikidata Enrichment (awards, adaptations, original title, pseudonyms)
    const enrichBody = $('#detail-enrichment-body');
    async function loadEnrichment(refresh = false) {
      if (!enrichBody || !isMounted()) return;
      if (refresh) enrichBody.innerHTML = '<p class="meta-label">Aktualisiere über OpenLibrary &amp; Wikidata …</p>';
      try {
        const en = await api.bookEnrichment(book.id, refresh);
        if (!isMounted() || !document.body.contains(enrichBody)) return;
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
                ${en.awards.map((a) => `<span class="continent-chip">${esc(a)}</span>`).join('')}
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
                      <span class="file-row-name">${esc(f.title)}${f.year ? ` (${esc(f.year)})` : ''}</span>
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
          enrichBody.innerHTML = '<p class="meta-label">Noch kein externer Score oder Wikidata-Eintrag gefunden. Nutze das Aktualisieren-Symbol für eine erneute Abfrage oder prüfe Titel/ISBN.</p>';
        } else {
          enrichBody.innerHTML = parts.join('');
        }
      } catch {
        if (isMounted() && document.body.contains(enrichBody)) {
          enrichBody.innerHTML = '<p class="meta-label">Externe Daten derzeit nicht erreichbar. Prüfe die Verbindung und versuche es über das Aktualisieren-Symbol erneut.</p>';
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
          if (!isMounted() || !document.body.contains(koPanel) || !hist?.last_device) return;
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
                        <span class="meta-label">${esc(s.device)} · ${Math.round(s.start_pct)}% <span aria-hidden="true">→</span> ${Math.round(s.end_pct)}%${s.pages_delta > 0 ? ` · +${s.pages_delta} S.` : ''}</span>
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

    $('#btn-attach-file')?.addEventListener('click', () => {
      $('#attach-file-input')?.click();
    });
    $('#attach-file-input')?.addEventListener('change', async (e) => {
      const files = [...(e.target.files || [])];
      e.target.value = '';
      if (!files.length) return;
      try {
        const res = await api.uploadBooks(files, book.id);
        const okCount = res.filter((r) => r.ok).length;
        const errors = res.filter((r) => !r.ok).map((r) => `${r.filename}: ${r.error}`);
        if (okCount) toast(`${okCount} Datei(en) hinzugefügt.`, 'ok');
        if (errors.length) toast(errors.join(' | '), 'error');
        if (isMounted()) renderBookDetail(book.id);
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    async function updateOfflineSummary() {
      const summaryEl = $('#detail-offline-summary');
      if (!summaryEl || !isMounted()) return;
      const totalBytes = getTotalOfflineBytes(currentUsername);
      const est = await getOfflineStorageEstimate(currentUsername);
      if (!isMounted()) return;
      if (totalBytes <= 0 && !est.warning) {
        summaryEl.hidden = true;
        summaryEl.textContent = '';
        return;
      }
      const parts = [];
      if (totalBytes > 0) parts.push(`Offline-Speicher belegt: ${fmtSize(totalBytes)}`);
      if (est.warning) parts.push(est.warning);
      summaryEl.hidden = false;
      summaryEl.textContent = parts.join(' · ');
    }

    // Ergebnis der Prüfung unter der Datei. „Reparieren“ erscheint nur bei behebbaren Befunden.
    function showRepairReport(rowEl, fileId, rep) {
      if (!rowEl) return;
      rowEl.nextElementSibling?.classList.contains('file-repair-report') && rowEl.nextElementSibling.remove();
      const items = rep.issues.length
        ? rep.issues.map((i) => `<li>${i.fixed ? 'Behebbar' : 'Nicht automatisch behebbar'}: ${esc(i.detail)}</li>`).join('')
        : '<li>Keine Probleme gefunden.</li>';
      const box = document.createElement('div');
      box.className = 'file-repair-report';
      box.innerHTML = `
        <p class="meta-label">${rep.fixable} ${rep.fixable === 1 ? 'Problem' : 'Probleme'} behebbar, ${rep.unfixable} nicht automatisch behebbar</p>
        <ul class="meta-label" style="margin:6px 0 8px 18px;">${items}</ul>
        ${rep.fixable ? `<button type="button" class="btn btn--primary btn--sm" data-repair-apply="${esc(fileId)}" title="Behebbare Probleme korrigieren, das Original bleibt als Sicherung erhalten">Reparieren</button>` : ''}`;
      rowEl.after(box);
      box.querySelector('[data-repair-apply]')?.addEventListener('click', async (ev) => {
        ev.currentTarget.disabled = true;
        try {
          const res = await api.applyFileRepair(book.id, fileId);
          toast(res.message, 'ok');
          if (isMounted()) renderBookDetail(book.id);
        } catch (err) {
          ev.currentTarget.disabled = false;
          toast(err.message, 'error');
        }
      });
    }

    function refreshFileList() {
      const listEl = $('#detail-files-list');
      if (!listEl || !isMounted()) return;
      listEl.innerHTML = renderFileRowsHtml();
      bindFileListHandlers();
      updateOfflineSummary();
    }

    function bindFileListHandlers() {
      const listEl = $('#detail-files-list');
      if (!listEl) return;

      listEl.querySelectorAll('[data-write-meta]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          if (!confirm('Metadaten in die EPUB-Datei schreiben? Das Original bleibt als Sicherung erhalten.')) return;
          btn.disabled = true;
          try {
            const res = await api.writeFileMetadata(book.id, btn.dataset.writeMeta);
            toast(res.message, 'ok');
            if (isMounted()) renderBookDetail(book.id);
          } catch (err) {
            btn.disabled = false;
            toast(err.message, 'error');
          }
        });
      });

      listEl.querySelectorAll('[data-restore-orig]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          if (!confirm('Die Datei auf das gesicherte Original zurücksetzen? Änderungen aus der Bibliothek in der Datei gehen dabei verloren.')) return;
          try {
            await api.restoreFileOriginal(book.id, btn.dataset.restoreOrig);
            toast('Original wiederhergestellt.', 'ok');
            if (isMounted()) renderBookDetail(book.id);
          } catch (err) {
            toast(err.message, 'error');
          }
        });
      });

      listEl.querySelectorAll('[data-repair-check]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          try {
            const rep = await api.checkFileRepair(book.id, btn.dataset.repairCheck);
            showRepairReport(btn.closest('.file-row'), btn.dataset.repairCheck, rep);
          } catch (err) {
            toast(err.message, 'error');
          }
        });
      });

      listEl.querySelectorAll('[data-del-file]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          if (!confirm('Diese Datei wirklich entfernen? Der Bucheintrag bleibt erhalten.')) return;
          const delId = btn.dataset.delFile;
          try {
            await api.deleteFile(book.id, delId);
            const curOff = getOfflineBookInfo(book.id, currentUsername);
            if (curOff && curOff.fileId === delId) {
              await removeBookOffline(book.id, { username: currentUsername }).catch(() => {});
            }
            toast('Datei entfernt.', 'ok');
            if (isMounted()) renderBookDetail(book.id);
          } catch (err) {
            toast(err.message, 'error');
          }
        });
      });

      listEl.querySelectorAll('[data-offline-save]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const fileId = btn.dataset.offlineSave;
          const actionsEl = btn.closest('.file-row-actions');
          const controller = new AbortController();
          btn.disabled = true;
          btn.textContent = 'Speichere … 0%';
          const cancelBtn = document.createElement('button');
          cancelBtn.type = 'button';
          cancelBtn.className = 'btn btn--outline btn--sm';
          cancelBtn.textContent = 'Abbrechen';
          cancelBtn.title = 'Laufenden Offline-Download abbrechen';
          cancelBtn.addEventListener('click', () => {
            cancelBtn.disabled = true;
            controller.abort();
          });
          if (actionsEl) actionsEl.insertBefore(cancelBtn, btn.nextSibling);

          try {
            const info = await downloadBookOffline(
              book.id,
              fileId,
              (p) => {
                if (!isMounted()) return;
                if (p.chaptersTotal > 0 && p.phase === 'chapters') {
                  btn.textContent = `Speichere … ${p.percent}% (${p.chaptersDone}/${p.chaptersTotal})`;
                } else if (p.assetsTotal > 0 && p.phase === 'assets') {
                  btn.textContent = `Speichere … ${p.percent}% (Bilder ${p.assetsDone}/${p.assetsTotal})`;
                } else {
                  btn.textContent = `Speichere … ${p.percent}%`;
                }
              },
              { title: book.title, username: currentUsername, signal: controller.signal },
            );
            if (!isMounted()) return;
            refreshFileList();
            toast(`„${book.title}“ offline gespeichert (${fmtSize(info.bytes)}).`, 'ok');
            if (info.storageWarning) {
              toast(info.storageWarning, 'info', { duration: 7000 });
            }
          } catch (err) {
            if (!isMounted()) return;
            cancelBtn.remove();
            btn.disabled = false;
            btn.textContent = 'Offline speichern';
            toast(err?.message || 'Offline-Download fehlgeschlagen.', controller.signal.aborted ? 'info' : 'error');
          }
        });
      });

      listEl.querySelectorAll('[data-offline-remove]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          btn.disabled = true;
          try {
            await removeBookOffline(book.id, { username: currentUsername });
            if (!isMounted()) return;
            refreshFileList();
            toast(`Offline-Daten für „${book.title}“ entfernt.`, 'ok');
          } catch (err) {
            if (!isMounted()) return;
            btn.disabled = false;
            toast(err?.message || 'Offline-Daten konnten nicht entfernt werden.', 'error');
          }
        });
      });
    }

    bindFileListHandlers();
    updateOfflineSummary();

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
        btn.textContent = 'In Nacht-Queue';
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
        btn.textContent = 'In Ablage-Queue';
      } catch (err) {
        toast(err.message, 'error');
        btn.disabled = false;
      }
    });

    $('#btn-share-book')?.addEventListener('click', () => shareBook(book));
    $('#btn-share-qr')?.addEventListener('click', () => showShareQr(book));
    if (book.is_mine !== false) loadBookLists(book.id);

    $('#btn-delete-book')?.addEventListener('click', async () => {
      if (!confirm(`„${book.title}“ inklusive aller zugehörigen Dateien endgültig löschen?`)) return;
      try {
        await api.deleteBook(book.id);
        await removeBookOffline(book.id, { username: currentUsername }).catch(() => {});
        toast('Buch gelöscht.', 'ok');
        await refreshLibrary();
        location.hash = '#/';
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    return cleanup;
  }

  return { renderBookDetail };
}
