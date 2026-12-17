// Dialoge der Buchseite: Teilen & QR-Code, Cover ändern, Metadaten bearbeiten und abgleichen.
// Die Aufrufer geben `ctx` mit `state` und `rerender()` weiter, damit die Seite nach dem Speichern neu zeichnet.

import { api } from './api.js';
import { syncBookInState } from './book-state.js';
import {
  $,
  closeModal,
  esc,
  openModal,
  readBookForm,
  renderBookFormHtml,
  renderMetaResultCard,
  toast,
  wireTablistKeys,
} from './ui.js';

/** Teilen: Link holen, dann Teilen-Dialog oder Zwischenablage. */
export async function shareBook(book) {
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
export async function showShareQr(book) {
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

// ─── COVER CHANGER MODAL (WEB SEARCH, UPLOAD, URL, REMOVE) ───
export function openCoverModal(book, ctx) {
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
                  ctx.rerender();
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
            ctx.rerender();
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
            ctx.rerender();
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
        ctx.rerender();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
    showTab('web');
  });
}

// ─── EDIT METADATA MODAL ───
export function openEditMetaModal(book, ctx) {
  openModal('Metadaten bearbeiten', (body) => {
    body.innerHTML = renderBookFormHtml(book, 'Änderungen speichern');
    $('#book-meta-form', body).addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const payload = readBookForm(e.target);
        const updated = await api.updateBook(book.id, payload);
        syncBookInState(ctx.state, updated);
        toast('Metadaten gespeichert.', 'ok');
        closeModal();
        ctx.rerender();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  });
}

// ─── ENRICH EXISTING BOOK FROM GOOGLE BOOKS / DNB / OPENLIBRARY ───
export function openEnrichModal(book, ctx) {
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
              syncBookInState(ctx.state, updated);
              if (!book.has_cover && c.cover_url) {
                try { await api.setCoverUrl(book.id, c.cover_url); } catch {}
              }
              toast('Metadaten übernommen.', 'ok');
              closeModal();
              ctx.rerender();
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
