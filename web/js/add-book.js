// Add / Upload / Scan / Metadata Search / Gutenberg / Anna's Archive / Manual book modal.

import { api, ApiError } from './api.js';
import { todayIso } from './dates.js';
import { createScanner } from './scanner.js';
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

export function createAddBookModule({
  state,
  refreshLibrary,
  renderOverview,
  renderBookDetail,
  openQuickRateModal,
  openImportManualModal,
}) {
  function renderUploadTab(panel, targetBookId) {
    panel.innerHTML = `
      <div class="dropzone" id="modal-dropzone">
        <p class="serif-heading">${targetBookId ? 'E-Book hier ablegen' : 'E-Books, Ordner oder Kindle-ZIP'}</p>
        <p class="body-copy">${targetBookId
          ? '.epub, .mobi, .azw3 (wird direkt an dieses Buch angehängt).'
          : '.epub, .mobi, .azw3, ganze Ordner oder .zip (ZIPs werden direkt im Browser Buch für Buch entpackt & im Regal „Kindle“ abgelegt).'}</p>
        <div style="display:flex;flex-wrap:wrap;justify-content:center;gap:8px;">
          <button type="button" class="btn btn--primary" id="btn-modal-file" title="${targetBookId ? 'E-Book-Datei auswählen' : 'E-Book-Dateien oder Kindle-ZIP auswählen'}">${targetBookId ? 'Datei auswählen' : 'Dateien / .zip'}</button>
          ${targetBookId ? '' : '<button type="button" class="btn btn--outline" id="btn-modal-folder" title="Ganzen Ordner zum Import auswählen">Ordner auswählen</button>'}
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
              ${manualCandidates.length ? `<button type="button" class="btn btn--primary btn--sm" id="btn-upload-manual-all" title="Nicht erkannte Dateien manuell zur Bibliothek hinzufügen">Nicht erkannte manuell hinzufügen (${manualCandidates.length})</button>` : ''}
            </div>`
          : '';
        out.innerHTML = summaryHtml + results.map((r) => {
          if (r.ok && r.outcome) {
            const b = r.outcome.book;
            return `
              <div class="file-row">
                <div class="file-row-info">
                  <span class="file-row-name">${esc(b.title)}</span>
                  <span class="meta-label">${esc(r.filename)} · ${esc(String(r.outcome.format || '').toUpperCase())} · ${r.outcome.attached_to_existing ? 'an bestehendes Buch angehängt' : 'neu angelegt'}</span>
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
    $('#btn-modal-file', panel).addEventListener('click', () => $('#modal-file-input', panel)?.click());
    $('#btn-modal-folder', panel)?.addEventListener('click', () => $('#modal-folder-input', panel)?.click());
    $('#modal-file-input', panel).addEventListener('change', (e) => {
      doUpload([...(e.target.files || [])]);
      e.target.value = '';
    });
    $('#modal-folder-input', panel)?.addEventListener('change', (e) => {
      doUpload([...(e.target.files || [])], { shelf: 'Kindle', fromFolder: true });
      e.target.value = '';
    });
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
          btn.textContent = 'Auf Wunschliste';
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

  function renderScanTab(panel) {
    let batchMode = true;
    const queue = []; // { code, status: 'loading'|'found'|'not_found'|'error'|'saved', candidate, error, bookId }

    panel.innerHTML = `
      <div class="scanner-box">
        <video id="scan-video" width="480" height="360" playsinline muted></video>
        <div class="scanner-reticle" id="scan-reticle" aria-hidden="true"></div>
      </div>
      <p class="body-copy" id="scan-status" style="text-align:center;">Starte Kamera …</p>
      <div style="display:flex;flex-wrap:wrap;justify-content:center;gap:8px;align-items:center;">
        <button type="button" class="btn btn--outline btn--sm" id="btn-scan-mode" aria-pressed="true" title="Zwischen Serien-Scan (mehrere ISBNs) und Einzel-Scan wechseln">✓ Serien-Scan</button>
        <button type="button" class="btn btn--outline btn--sm" id="btn-restart-cam" title="Kamera neu starten">Kamera neu</button>
        <button type="button" class="btn btn--outline btn--sm" id="btn-scan-photo" title="Foto mit ISBN-Barcode auswählen">Foto</button>
        <input type="file" id="scan-photo-input" accept="image/*" capture="environment" hidden />
      </div>
      <form id="manual-isbn-form" class="form-grid" style="margin-top:8px;">
        <div class="field">
          <label for="scan-isbn-input">Oder ISBN direkt eingeben</label>
          <input id="scan-isbn-input" class="input" placeholder="978-3-…" inputmode="numeric" />
        </div>
        <div class="field" style="justify-content:flex-end;">
          <button type="submit" class="btn btn--primary" id="btn-isbn-submit" title="ISBN zur Scan-Liste hinzufügen oder direkt nachschlagen">+ Zur Liste</button>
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
            <button type="button" class="btn btn--primary btn--sm" id="btn-batch-add" title="Alle gefundenen Bücher zur Bibliothek hinzufügen" ${readyNew.length ? '' : 'disabled'}>Alle hinzufügen (${readyNew.length})</button>
            <button type="button" class="btn btn--outline btn--sm" id="btn-batch-wish" title="Alle gefundenen Bücher auf die Wunschliste setzen" ${readyNew.length ? '' : 'disabled'}>+ Wunschliste</button>
            <button type="button" class="btn btn--outline btn--sm" id="btn-batch-read" title="Alle gefundenen Bücher als gelesen markieren" ${readyNew.length ? '' : 'disabled'}>✓ Gelesen</button>
            <button type="button" class="btn btn--outline btn--sm" id="btn-batch-clear" title="Scan-Liste leeren">Leeren</button>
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
                <button type="button" class="icon-btn" data-q-del="${idx}" aria-label="Entfernen" title="Eintrag aus Liste entfernen"><span aria-hidden="true">✕</span></button>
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
                <button type="button" class="icon-btn" data-q-del="${idx}" aria-label="Entfernen" title="Eintrag aus Liste entfernen"><span aria-hidden="true">✕</span></button>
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
            ? ' <span class="badge badge--read">Gespeichert</span>'
            : (c?.existing_book_id ? ' <span class="badge badge--read">Bereits vorhanden</span>' : '');
          return `
            <div class="result-card">
              ${thumb}
              <div class="result-info">
                <div class="result-title">${esc(c?.title || it.code)}${badge}</div>
                <div class="result-meta">${esc(bits)}</div>
              </div>
              <div class="result-actions" style="display:flex;gap:6px;align-items:center;">
                ${it.status === 'found' && !c?.existing_book_id ? `<button type="button" class="btn btn--outline btn--sm" data-q-add="${idx}" aria-label="Buch hinzufügen" title="Dieses Buch direkt zur Bibliothek hinzufügen"><span aria-hidden="true">+</span></button>` : ''}
                ${it.bookId || c?.existing_book_id ? `<a href="#/book/${esc(it.bookId || c.existing_book_id)}" class="btn btn--outline btn--sm" data-close-modal>Öffnen</a>` : ''}
                <button type="button" class="icon-btn" data-q-del="${idx}" aria-label="Entfernen" title="Eintrag aus Liste entfernen"><span aria-hidden="true">✕</span></button>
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
      modeBtn.className = 'btn btn--outline btn--sm';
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
    $('#btn-scan-photo', panel).addEventListener('click', () => $('#scan-photo-input', panel)?.click());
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
        <div class="field ms-main"><label for="ms-q">Titel, Autor oder Stichwort</label><input id="ms-q" class="input" value="${esc(opts.initialIsbn ? '' : (opts.initialSearch || ''))}" placeholder="z. B. Momo Michael Ende" enterkeyhint="search" /></div>
        <details class="ms-more ms-main"${opts.initialIsbn ? ' open' : ''}>
          <summary class="quotes-fold-head">Genauer suchen</summary>
          <div class="form-grid">
        <div class="field"><label for="ms-title">Titel</label><input id="ms-title" class="input" placeholder="Genauer Titel" /></div>
        <div class="field"><label for="ms-author">Autor</label><input id="ms-author" class="input" placeholder="Nachname" /></div>
        <div class="field"><label for="ms-isbn">ISBN</label><input id="ms-isbn" class="input" value="${esc(opts.initialIsbn || '')}" placeholder="978…" /></div>
        <div class="field">
          <label for="ms-lang">Sprache</label>
          <select id="ms-lang" class="select" style="width:100%;">
            <option value="">Alle Sprachen</option>
            <option value="de">Deutsch</option>
            <option value="en">Englisch</option>
            <option value="fr">Französisch</option>
          </select>
        </div>
          </div>
        </details>
        <div class="field ms-main">
          <button type="submit" class="btn btn--primary" title="Metadaten bei Google Books, DNB, Hardcover und OpenLibrary suchen">Suchen</button>
        </div>
      </form>
      <div id="meta-search-results" class="result-list"></div>
    `;

    async function runSearch() {
      const box = $('#meta-search-results', panel);
      box.innerHTML = '<p class="meta-label">Suche läuft …</p>';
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

  function renderGutenbergTab(panel) {
    panel.innerHTML = `
      <p class="meta-label">Gemeinfreie Klassiker von Project Gutenberg.</p>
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
          </div>
        </details>
        <div class="field ms-main">
          <button type="submit" class="btn btn--primary" title="Project Gutenberg durchsuchen">Suchen</button>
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
          box.innerHTML = '<p class="body-copy">Keine gemeinfreien Werke zu diesem Suchbegriff gefunden. Prüfe die Schreibweise oder wähle „Alle Sprachen“.</p>';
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
              ${b.epub_url ? `<button type="button" class="btn btn--outline btn--sm" data-gt-imp="${idx}" title="EPUB direkt von Project Gutenberg importieren">EPUB importieren</button>` : '<span class="meta-label">Kein EPUB</span>'}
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
          </div>
        </details>
        <div class="field ms-main">
          <button type="submit" class="btn btn--primary" title="Auf Anna's Archive suchen">Suchen</button>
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
              <span>Keine Ergebnisse gefunden. Ändere Format oder Suchbegriff oder suche direkt im Browser:</span>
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
              ${data.fast_download_enabled ? `<button type="button" class="btn btn--outline btn--sm" data-aa-import="${idx}" title="Datei direkt in die Bibliothek importieren">Importieren</button>` : ''}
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

  function mobileTabOrder(list, opts) {
    if (opts.targetBookId || !window.matchMedia('(max-width: 960px)').matches) return list;
    const rank = ['scan', 'search', 'upload', 'gutenberg', 'annas', 'manual'];
    return [...list].sort((x, y) => rank.indexOf(x[0]) - rank.indexOf(y[0]));
  }

  function openAddModal(initialTab = 'upload', opts = {}) {
    // Auf dem Handy startet der Dialog mit der Suche, der Datei-Upload bleibt als Tab erreichbar.
    if (initialTab === 'upload' && !opts.targetBookId && window.matchMedia('(max-width: 960px)').matches) initialTab = 'search';
    openModal(opts.targetBookId ? 'Datei für Buch suchen' : 'Buch hinzufügen', (body) => {
      const annasEnabled = Boolean(state.me?.features?.annas_search);
      const tabTitles = {
        upload: 'E-Book-Dateien, Ordner oder ZIP hochladen',
        scan: 'ISBN-Barcode per Kamera scannen oder eingeben',
        search: 'Metadaten bei Google Books, DNB und Hardcover suchen',
        gutenberg: 'Gemeinfreie E-Books von Project Gutenberg suchen',
        annas: "E-Books auf Anna's Archive suchen",
        manual: 'Buch manuell mit eigenen Angaben anlegen',
      };
      const baseTabs = opts.targetBookId
        ? [
            ...(annasEnabled ? [['annas', "Anna's Archive"]] : []),
            ['upload', 'Datei hochladen'],
          ]
        : [
            ['upload', 'Datei'],
            ['scan', 'ISBN scannen'],
            ['search', 'Suchen'],
            ['gutenberg', 'Gratis-E-Books'],
            ...(annasEnabled ? [['annas', "Anna's Archive"]] : []),
            ['manual', 'Von Hand'],
          ];
      // Auf dem Handy steht „ISBN scannen“ vorn, danach die Suche nach Titel oder Autor.
      const tabs = mobileTabOrder(baseTabs, opts);
      const startTab = tabs.some(([id]) => id === initialTab) ? initialTab : tabs[0][0];

      body.innerHTML = `
        <div class="modal-tabs" role="tablist" aria-label="Hinzufügen-Modus">
          ${tabs.map(([id, lbl]) => `<button type="button" role="tab" class="modal-tab" data-atab="${id}" aria-selected="${id === startTab}" title="${esc(tabTitles[id] || lbl)}">${lbl}</button>`).join('')}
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

  return { openAddModal };
}
