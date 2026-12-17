// Extracted feature modals:
// - Surprise Me random book picker
// - Admin public E-Book drop-box & visitor book requests
// - Loose duplicate finder & merge

import { formatDate, formatDateTime } from './dates.js';
import { accentFor, coverFallbackHtml, registerModalBeforeClose } from './ui.js';

export function createFeatureModals({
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
  onLibraryChanged,
}) {
  const $ = (sel, root = document) => root.querySelector(sel);
  const activeModalTimers = new Set();

  function clearModalTimers() {
    for (const id of activeModalTimers) {
      window.clearTimeout(id);
    }
    activeModalTimers.clear();
  }

  function scheduleModalTimeout(container, fn, delayMs) {
    const id = window.setTimeout(() => {
      activeModalTimers.delete(id);
      if (container && !document.body.contains(container)) return;
      fn();
    }, delayMs);
    activeModalTimers.add(id);
    return id;
  }

  registerModalBeforeClose(clearModalTimers);

  function openSurpriseModal() {
    openModal('Überrasch mich', (body) => {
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
                <option value="250">Bis 250 S.</option>
                <option value="400">Bis 400 S.</option>
                <option value="600">Bis 600 S.</option>
              </select>
            </div>
          </div>
          <label class="checkbox-row" style="margin-bottom:12px;">
            <input type="checkbox" id="surp-owned" checked />
            <span>Nur verfügbare Bücher</span>
          </label>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button type="button" class="btn btn--primary btn--sm" id="btn-surp-one" title="Ein zufälliges passendes Buch ziehen">1 Buch ziehen</button>
            <button type="button" class="btn btn--outline btn--sm" id="btn-surp-five" title="Bis zu fünf zufällige passende Bücher anzeigen">5 zur Auswahl</button>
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
        if (countEl) countEl.textContent = `${pool.length} Treffer`;
        const host = $('#surprise-results', body);
        if (!pool.length) {
          host.innerHTML = '<p class="meta-label">Keine passenden Bücher gefunden. Ändere Status, Genre oder Seitenlimit.</p>';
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
                    ${b.has_cover ? `<img src="${api.coverUrl(b, true)}" alt="Cover von ${esc(b.title)}" loading="lazy" width="120" height="180" />` : coverFallbackHtml({ id: b.id, title: b.title, author: (b.authors || [])[0] || '', accent: accentFor(b.id) })}
                  </a>
                  <div class="dash-reading-info">
                    <a class="dash-reading-title" href="#/book/${esc(b.id)}" data-close-surp>${esc(b.title)}</a>
                    <span class="meta-label">${esc((b.authors || []).join(', ') || 'Unbekannt')}${b.page_count ? ` · ${b.page_count} S.` : ''}</span>
                    ${age ? `<span class="meta-label">${esc(age)}</span>` : ''}
                    <div class="dash-reading-actions">
                      <button type="button" class="btn btn--outline btn--sm" data-surp-start="${esc(b.id)}" title="Lesestatus dieses Buchs auf Wird gelesen setzen">Jetzt lesen</button>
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

  function isIgnoredDropSidecar(name) {
    const base = String(name || '').split('/').pop().toLowerCase();
    if (!base || base.startsWith('.') || base === 'thumbs.db' || base === 'desktop.ini') return true;
    const ext = base.includes('.') ? base.split('.').pop() : '';
    return ['sdr', 'mbp', 'mbp1', 'mbs', 'apnx', 'phl', 'tan', 'ea', 'han', 'yjr', 'yjf', 'jpg', 'jpeg', 'png', 'gif', 'webp', 'opf', 'ncx', 'nfo'].includes(ext);
  }

  async function extractDroppedFiles(dataTransfer) {
    const items = [...(dataTransfer?.items || [])];
    const hasEntries = items.some((it) => typeof it.webkitGetAsEntry === 'function');
    if (!hasEntries) {
      return [...(dataTransfer?.files || [])];
    }
    const collected = [];
    async function walkEntry(entry) {
      if (!entry) return;
      if (entry.isFile) {
        const f = await new Promise((resolve) => entry.file(resolve, () => resolve(null)));
        if (f) collected.push(f);
      } else if (entry.isDirectory) {
        const reader = entry.createReader();
        const readBatch = () => new Promise((resolve) => reader.readEntries(resolve, () => resolve([])));
        while (true) {
          const batch = await readBatch();
          if (!batch.length) break;
          for (const child of batch) {
            await walkEntry(child);
          }
        }
      }
    }
    for (const it of items) {
      const entry = it.webkitGetAsEntry?.();
      if (entry) await walkEntry(entry);
    }
    return collected.length ? collected : [...(dataTransfer?.files || [])];
  }

  function findLibraryMatchForRequest(title, author) {
    const norm = (s) => String(s || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
    const reqTitle = norm(title);
    if (!reqTitle || reqTitle.length < 3) return null;
    const reqAuthor = norm(author);
    const withFiles = (state.books || []).filter((b) => (b.file_count || 0) > 0);
    let best = null;
    let bestScore = 0;
    for (const b of withFiles) {
      const bt = norm(b.title);
      if (!bt) continue;
      let score = 0;
      if (bt === reqTitle) score = 100;
      else if (bt.includes(reqTitle) || reqTitle.includes(bt)) score = 70;
      else continue;
      if (reqAuthor) {
        const ba = norm((b.authors || []).join(' '));
        if (ba && (ba.includes(reqAuthor) || reqAuthor.includes(ba))) score += 25;
      }
      if (score > bestScore) {
        bestScore = score;
        best = b;
      }
    }
    return best;
  }

  function renderPublicDropsManager(container) {
    let lastWarnings = [];
    let lastError = '';
    let libPickerFilter = '';

    async function loadAndRender() {
      container.innerHTML = '<p class="meta-label">Lade öffentliche Ablage &amp; Anfragen …</p>';
      let data = { requests: [], files: [], pin_enabled: false, ttl_days: 7 };
      try {
        data = await api.adminListDrops();
      } catch (err) {
        container.innerHTML = `
          <div class="alert-box" role="alert">
            <strong>Ablage konnte nicht geladen werden</strong>
            <span>${esc(err.message)}</span>
            <button type="button" class="btn btn--outline btn--sm" id="btn-drops-retry" style="align-self:flex-start;" title="Ablage erneut laden">Erneut versuchen</button>
          </div>`;
        $('#btn-drops-retry', container)?.addEventListener('click', loadAndRender);
        return;
      }

      const requests = data.requests || [];
      const files = data.files || [];
      const openReqs = requests.filter((r) => r.status === 'open');
      const doneReqs = requests.filter((r) => r.status !== 'open');
      if (state.me) {
        state.me.open_public_requests = openReqs.length;
      }
      if (typeof onLibraryChanged === 'function') onLibraryChanged();

      const nonMobiStored = files.filter((f) => !f.is_mobi);
      const libraryFileBooks = [...(state.books || [])]
        .filter((b) => (b.file_count || 0) > 0)
        .sort((a, b) => a.title.localeCompare(b.title, 'de'));
      const qLow = libPickerFilter.trim().toLowerCase();
      const filteredLibBooks = qLow
        ? libraryFileBooks.filter((b) => `${b.title} ${(b.authors || []).join(' ')}`.toLowerCase().includes(qLow))
        : libraryFileBooks;

      const accessMode = data.public_access_mode || (data.pin_enabled ? 'pin' : (data.allow_anonymous ? 'open' : 'disabled'));
      const annasEnabled = Boolean(state.me?.features?.annas_search);
      const statusBits = [];
      if (accessMode === 'pin') statusBits.push('Öffentlich mit PIN');
      else if (accessMode === 'open') statusBits.push('Öffentlich ohne PIN (freigegeben)');
      else statusBits.push('Öffentlicher Zugriff deaktiviert');
      if (Number(data.ttl_days || 0) > 0) statusBits.push(`Auto-Löschung nach ${data.ttl_days} Tagen`);

      container.innerHTML = `
        <div class="pub-drop-admin-stack">
          ${accessMode === 'disabled' ? `
            <div class="alert-box" role="status">
              <strong>Öffentliche Ablage ohne Anmeldung deaktiviert</strong>
              <span>Besucher auf <code>/</code> sehen weder Dateien noch das Anfrageformular. Zum Freischalten <code>PUBLIC_DROPS_PIN</code> setzen oder <code>PUBLIC_DROPS_ALLOW_UNAUTHENTICATED=true</code> aktivieren.</span>
            </div>
          ` : ''}

          <div class="drop-mobi-info">
            <strong>Format-Hinweis:</strong> Bitte möglichst <code>.mobi</code>-Dateien ablegen (für fremde Kindles). EPUBs aus deiner Bibliothek werden auf Wunsch automatisch nach <code>.mobi</code> konvertiert und isoliert in der Ablage gespeichert.${statusBits.length ? `<div class="meta-label" style="margin-top:4px;">${esc(statusBits.join(' · '))}</div>` : ''}
          </div>

          ${lastWarnings.length ? `
            <div class="drop-mobi-warn" role="alert">
              <strong>Warnung: Keine .mobi-Datei</strong>
              <div>${lastWarnings.map((w) => `<div>${esc(w)}</div>`).join('')}</div>
            </div>
          ` : ''}

          ${lastError ? `<div class="alert-box">${esc(lastError)}</div>` : ''}

          <div class="dropzone pub-drop-zone" id="admin-drop-zone">
            <input type="file" id="admin-drop-files" multiple hidden />
            <input type="file" id="admin-drop-folder" webkitdirectory directory multiple hidden />
            <strong>.mobi-Dateien hier ablegen</strong>
            <span class="meta-label">Per Drag &amp; Drop hineinziehen, Dateien wählen oder ganzen Ordner auswählen</span>
            <div class="pub-drop-zone-actions">
              <button type="button" class="btn btn--primary btn--sm" id="btn-admin-pick-files" title="E-Book-Dateien für die öffentliche Ablage auswählen">Dateien auswählen</button>
              <button type="button" class="btn btn--outline btn--sm" id="btn-admin-pick-folder" title="Ganzen Ordner für die öffentliche Ablage auswählen">Ordner auswählen</button>
            </div>
            <div class="meta-label" id="admin-drop-progress" hidden></div>
          </div>

          ${libraryFileBooks.length ? `
            <div class="pub-drop-subblock">
              <div class="panel-head" style="margin-bottom:8px;">
                <h4 class="shelf-title" style="font-size:0.875rem;">Aus eigener Bibliothek bereitstellen</h4>
                <span class="meta-label">Kopiert .mobi oder konvertiert .epub -&gt; .mobi</span>
              </div>
              <div class="drop-lib-picker">
                <div style="min-width:0;">
                  <label for="drop-lib-filter" style="position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap;">Buch in Bibliothek filtern</label>
                  <input type="search" id="drop-lib-filter" class="input input--sm" value="${esc(libPickerFilter)}" placeholder="Bibliothek filtern …" aria-label="Buch in Bibliothek filtern" />
                </div>
                <div style="min-width:0;">
                  <label for="drop-lib-select" style="position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap;">Buch aus Bibliothek wählen</label>
                  <select id="drop-lib-select" class="select" style="width:100%;" aria-label="Buch aus Bibliothek wählen">
                    ${filteredLibBooks.slice(0, 120).map((b) => `
                      <option value="${esc(b.id)}">${esc(b.title)}${b.authors?.length ? ` (${esc(b.authors[0])})` : ''}</option>
                    `).join('') || '<option value="">Kein Treffer</option>'}
                  </select>
                </div>
                <div style="display:flex;gap:6px;flex-wrap:wrap;">
                  <button type="button" class="btn btn--outline btn--sm" id="btn-drop-lib-now" title="Ausgewähltes Buch sofort als .mobi in der Ablage bereitstellen">Sofort (.mobi)</button>
                  <button type="button" class="btn btn--outline btn--sm" id="btn-drop-lib-queue" title="Ausgewähltes Buch in die Nacht-Queue zur .mobi-Konvertierung einreihen">In Nacht-Queue</button>
                </div>
              </div>
            </div>
          ` : ''}

          <div class="pub-drop-subblock">
            <div class="panel-head" style="margin-bottom:8px;">
              <h4 class="shelf-title" style="font-size:0.875rem;">Offene Buchanfragen (${openReqs.length})</h4>
              ${doneReqs.length ? `<span class="meta-label">${doneReqs.length} erledigt</span>` : ''}
            </div>
            ${requests.length ? `
              <div class="pub-req-admin-list">
                ${requests.map((r) => {
                  const libMatch = r.status === 'open' ? findLibraryMatchForRequest(r.title, r.author) : null;
                  return `
                    <div class="pub-req-admin-row ${r.status !== 'open' ? 'is-done' : ''}">
                      <div class="pub-req-admin-main">
                        <div>
                          <strong>${esc(r.title)}</strong>
                          ${r.author ? `<span class="meta-label"> · ${esc(r.author)}</span>` : ''}
                        </div>
                        <div class="meta-label">
                          ${r.requester_name ? `Von ${esc(r.requester_name)} · ` : ''}${esc(formatDate(r.created_at))}
                          ${r.status === 'fulfilled' ? ' · Erledigt' : r.status === 'dismissed' ? ' · Verworfen' : ''}
                          ${libMatch ? ` · In Bibliothek gefunden` : ''}
                        </div>
                        ${r.note ? `<div class="meta-label">Notiz: „${esc(r.note)}“</div>` : ''}
                      </div>
                      <div class="pub-req-admin-actions">
                        ${r.status === 'open' ? `
                          ${libMatch ? `
                            <button type="button" class="btn btn--outline btn--sm" data-req-lib-now="${esc(r.id)}" data-book-id="${esc(libMatch.id)}" title="Sofort aus Bibliothek nach .mobi kopieren/konvertieren">Sofort (.mobi)</button>
                            <button type="button" class="btn btn--outline btn--sm" data-req-lib-queue="${esc(r.id)}" data-book-id="${esc(libMatch.id)}" title="Über Nacht nach .mobi konvertieren">Nacht-Queue</button>
                          ` : ''}
                          ${annasEnabled ? `<button type="button" class="btn btn--outline btn--sm" data-req-annas-queue="${esc(r.id)}" data-req-title="${esc(r.title)}" data-req-author="${esc(r.author || '')}" title="Über Nacht via Anna's Archive laden und als .mobi ablegen">Anna's Queue</button>` : ''}
                          <button type="button" class="btn btn--outline btn--sm" data-req-done="${esc(r.id)}" title="Anfrage als erledigt markieren">Erledigt</button>
                        ` : `
                          <button type="button" class="btn btn--outline btn--sm" data-req-reopen="${esc(r.id)}" title="Anfrage wieder öffnen">Wieder öffnen</button>
                        `}
                        <button type="button" class="btn btn--outline btn--sm" data-req-del="${esc(r.id)}" aria-label="Anfrage löschen" title="Anfrage löschen"><span aria-hidden="true">✕</span></button>
                      </div>
                    </div>`;
                }).join('')}
              </div>
            ` : '<p class="meta-label">Aktuell liegen keine offenen Buchanfragen vor.</p>'}
          </div>

          <div class="pub-drop-subblock">
            <div class="panel-head" style="margin-bottom:8px;">
              <h4 class="shelf-title" style="font-size:0.875rem;">Öffentlich bereitgestellte Dateien (${files.length})</h4>
              <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
                ${files.length ? `<a href="${api.adminDropsZipUrl()}" download="bibliothek-ebooks.zip" class="btn btn--outline btn--sm">ZIP testen</a>` : ''}
                ${files.length ? `<button type="button" class="btn btn--danger btn--sm" id="btn-admin-clear-drops" title="Alle öffentlich bereitgestellten Dateien entfernen">Alle leeren</button>` : ''}
              </div>
            </div>
            ${nonMobiStored.length ? `
              <div class="drop-mobi-warn" style="margin-bottom:8px;">
                <strong>Hinweis:</strong> ${nonMobiStored.length} ${nonMobiStored.length === 1 ? 'Datei ist keine .mobi-Datei' : 'Dateien sind keine .mobi-Dateien'}.
              </div>
            ` : ''}
            ${files.length ? `
              <div class="pub-drop-file-list">
                ${files.map((f) => `
                  <div class="file-row">
                    <div class="pub-drop-file-info">
                      <span class="file-row-name">${esc(f.title)}${f.author ? ` · ${esc(f.author)}` : ''}</span>
                      <span class="meta-label">${esc(f.original_name)} · ${fmtSize(f.file_size)}</span>
                    </div>
                    <div class="file-row-actions">
                      <span class="badge ${f.is_mobi ? '' : 'badge--abandoned'}">${esc((f.format || '?').toUpperCase())}${f.is_mobi ? '' : ' (kein .mobi)'}</span>
                      <button type="button" class="btn btn--outline btn--sm" data-drop-del="${esc(f.id)}" aria-label="Datei entfernen" title="Diese Datei aus der öffentlichen Ablage entfernen">Entfernen</button>
                    </div>
                  </div>
                `).join('')}
              </div>
            ` : '<p class="meta-label">Noch keine Dateien für den öffentlichen Download abgelegt.</p>'}
          </div>
        </div>
      `;

      async function handleUploadList(rawFiles) {
        const usable = [...rawFiles].filter((f) => f && f.name && !isIgnoredDropSidecar(f.webkitRelativePath || f.name));
        if (!usable.length) {
          toast('Keine verwertbaren Dateien gefunden.', 'error');
          return;
        }
        const prog = $('#admin-drop-progress', container);
        if (prog) {
          prog.hidden = false;
          prog.textContent = `Lade ${usable.length} Datei(en) hoch …`;
        }
        lastWarnings = [];
        lastError = '';
        try {
          const results = await api.adminUploadDrops(usable, ({ current, total, filename }) => {
            if (prog) prog.textContent = `Lade hoch (${current}/${total}): ${filename}`;
          });
          const okCount = results.filter((r) => r.ok).length;
          const warns = results.filter((r) => r.warning).map((r) => r.warning);
          const errs = results.filter((r) => !r.ok && r.error).map((r) => `${r.filename}: ${r.error}`);
          lastWarnings = warns;
          if (errs.length) lastError = errs.join(' · ');
          if (warns.length) {
            toast(`${okCount} Datei(en) abgelegt, aber ${warns.length} ohne .mobi-Format!`, 'error');
          } else if (okCount > 0) {
            toast(`${okCount} .mobi-Datei(en) öffentlich bereitgestellt.`, 'ok');
          }
          await loadAndRender();
        } catch (err) {
          lastError = err.message;
          await loadAndRender();
        }
      }

      const zone = $('#admin-drop-zone', container);
      const fileInput = $('#admin-drop-files', container);
      const folderInput = $('#admin-drop-folder', container);

      $('#btn-admin-pick-files', container)?.addEventListener('click', () => {
        fileInput?.click();
      });
      $('#btn-admin-pick-folder', container)?.addEventListener('click', () => {
        folderInput?.click();
      });
      fileInput?.addEventListener('change', (e) => {
        if (e.target.files?.length) handleUploadList(e.target.files);
      });
      folderInput?.addEventListener('change', (e) => {
        if (e.target.files?.length) handleUploadList(e.target.files);
      });
      zone?.addEventListener('dragover', (e) => {
        e.preventDefault();
        zone.classList.add('is-dragover');
      });
      zone?.addEventListener('dragleave', () => zone.classList.remove('is-dragover'));
      zone?.addEventListener('drop', async (e) => {
        e.preventDefault();
        zone.classList.remove('is-dragover');
        const filesDropped = await extractDroppedFiles(e.dataTransfer);
        if (filesDropped.length) handleUploadList(filesDropped);
      });

      const libFilterEl = $('#drop-lib-filter', container);
      libFilterEl?.addEventListener('input', (e) => {
        libPickerFilter = e.target.value;
        const sel = $('#drop-lib-select', container);
        if (!sel) return;
        const ql = libPickerFilter.trim().toLowerCase();
        const matches = ql
          ? libraryFileBooks.filter((b) => `${b.title} ${(b.authors || []).join(' ')}`.toLowerCase().includes(ql))
          : libraryFileBooks;
        sel.innerHTML = matches.slice(0, 120).map((b) => `
          <option value="${esc(b.id)}">${esc(b.title)}${b.authors?.length ? ` (${esc(b.authors[0])})` : ''}</option>
        `).join('') || '<option value="">Kein Treffer</option>';
      });

      async function sendFromLibrary(bookId, requestId, mode, triggerBtn) {
        if (!bookId) {
          toast('Bitte zuerst ein Buch auswählen.', 'error');
          return;
        }
        if (triggerBtn) triggerBtn.disabled = true;
        try {
          const res = await api.adminDropFromLibrary({ book_id: bookId, request_id: requestId || null, mode });
          if (res?.queued) {
            toast('Buch in die Nacht-Queue (.mobi-Konvertierung) eingereiht.', 'ok');
          } else {
            toast(res?.converted_from_epub ? 'EPUB nach .mobi konvertiert und bereitgestellt.' : '.mobi aus Bibliothek bereitgestellt.', 'ok');
          }
          await loadAndRender();
        } catch (err) {
          toast(err.message, 'error');
          if (triggerBtn) triggerBtn.disabled = false;
        }
      }

      $('#btn-drop-lib-now', container)?.addEventListener('click', (e) => {
        sendFromLibrary($('#drop-lib-select', container)?.value, null, 'now', e.currentTarget);
      });
      $('#btn-drop-lib-queue', container)?.addEventListener('click', (e) => {
        sendFromLibrary($('#drop-lib-select', container)?.value, null, 'queue', e.currentTarget);
      });

      container.querySelectorAll('[data-req-lib-now]').forEach((btn) => {
        btn.addEventListener('click', () => {
          sendFromLibrary(btn.dataset.bookId, btn.dataset.reqLibNow, 'now', btn);
        });
      });
      container.querySelectorAll('[data-req-lib-queue]').forEach((btn) => {
        btn.addEventListener('click', () => {
          sendFromLibrary(btn.dataset.bookId, btn.dataset.reqLibQueue, 'queue', btn);
        });
      });
      container.querySelectorAll('[data-req-annas-queue]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          btn.disabled = true;
          try {
            await api.enqueueJob({
              kind: 'annas_to_drop',
              request_id: btn.dataset.reqAnnasQueue,
              query_title: btn.dataset.reqTitle || null,
              query_author: btn.dataset.reqAuthor || null,
              preferred_format: 'mobi',
            });
            toast('Anfrage in die Anna\'s Archive Nacht-Queue (.mobi) eingereiht.', 'ok');
            btn.textContent = 'In Queue eingereiht';
          } catch (err) {
            toast(err.message, 'error');
            btn.disabled = false;
          }
        });
      });

      container.querySelectorAll('[data-req-done]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          btn.disabled = true;
          try {
            await api.adminUpdatePublicRequest(btn.dataset.reqDone, 'fulfilled');
            toast('Anfrage als erledigt markiert.', 'ok');
            await loadAndRender();
          } catch (err) {
            toast(err.message, 'error');
            btn.disabled = false;
          }
        });
      });

      container.querySelectorAll('[data-req-reopen]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          btn.disabled = true;
          try {
            await api.adminUpdatePublicRequest(btn.dataset.reqReopen, 'open');
            await loadAndRender();
          } catch (err) {
            toast(err.message, 'error');
            btn.disabled = false;
          }
        });
      });

      container.querySelectorAll('[data-req-del]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          btn.disabled = true;
          try {
            await api.adminDeletePublicRequest(btn.dataset.reqDel);
            await loadAndRender();
          } catch (err) {
            toast(err.message, 'error');
            btn.disabled = false;
          }
        });
      });

      container.querySelectorAll('[data-drop-del]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          btn.disabled = true;
          try {
            await api.adminDeleteDropFile(btn.dataset.dropDel);
            toast('Datei entfernt.', 'ok');
            await loadAndRender();
          } catch (err) {
            toast(err.message, 'error');
            btn.disabled = false;
          }
        });
      });

      $('#btn-admin-clear-drops', container)?.addEventListener('click', async () => {
        if (!confirm('Alle öffentlich bereitgestellten E-Book-Dateien entfernen?')) return;
        try {
          await api.adminClearDropFiles();
          toast('Öffentliche Ablage geleert.', 'ok');
          await loadAndRender();
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    }

    loadAndRender();
  }

  function openPublicDropsModal() {
    openModal('Buchanfragen & Öffentliche E-Book-Ablage', (body) => {
      renderPublicDropsManager(body);
    });
  }

  function openDuplicatesModal() {
    const statusLabels = {
      unread: 'Ungelesen',
      reading: 'Wird gelesen',
      read: 'Gelesen',
      abandoned: 'Abgebrochen',
    };
    const ownershipLabels = {
      physical: 'Physisch',
      digital: 'Digital',
      both: 'Physisch & Digital',
      library: 'Bücherei',
      none: 'Ohne Besitz',
    };

    function shelfNamesFor(book) {
      const ids = book.shelf_ids || [];
      if (!ids.length) return [];
      const map = new Map((state.shelves || []).map((s) => [s.id, s.name]));
      return ids.map((id) => map.get(id)).filter(Boolean);
    }

    function renderBookCol(book, otherBook) {
      const authors = (book.authors || []).join(', ') || 'Unbekannter Autor';
      const formats = (book.formats || []).length
        ? `<span class="badge">${esc(book.formats.join(' / '))}</span>`
        : '<span class="badge badge--nofile">Ohne Datei</span>';
      const own = `<span class="badge badge--nofile">${esc(ownershipLabels[book.ownership] || book.ownership || 'Ohne Besitz')}</span>`;
      const st = `<span class="badge badge--${esc(book.status || 'unread')}">${esc(statusLabels[book.status] || book.status || 'Ungelesen')}</span>`;
      const pages = book.page_count ? `<span class="meta-label">${book.page_count} S.</span>` : '';
      const isbn = book.isbn13 ? `<span class="meta-label">ISBN ${esc(book.isbn13)}</span>` : '';
      const shelves = shelfNamesFor(book);
      const shelfLine = shelves.length
        ? `<div class="dup-shelves">Regale: ${esc(shelves.join(', '))}</div>`
        : '';
      const cover = book.has_cover
        ? `<img class="dup-cover" src="${api.coverUrl(book, true)}" alt="Cover von ${esc(book.title)}" loading="lazy" width="52" height="78" />`
        : `<div class="dup-cover dup-cover--empty" aria-hidden="true">${esc((book.title || '?').slice(0, 1).toUpperCase())}</div>`;

      return `
        <div class="dup-book-col">
          <div class="dup-book-head">
            ${cover}
            <div class="dup-book-info">
              <a class="dup-book-title" href="#/book/${encodeURIComponent(book.id)}" data-dup-open="${esc(book.id)}">${esc(book.title)}</a>
              ${book.subtitle ? `<div class="dup-book-sub">${esc(book.subtitle)}</div>` : ''}
              <div class="meta-label">${esc(authors)}</div>
              <div class="dup-meta-pills">${st}${own}${formats}</div>
              ${(pages || isbn) ? `<div class="dup-meta-extra">${pages}${pages && isbn ? ' · ' : ''}${isbn}</div>` : ''}
              ${shelfLine}
            </div>
          </div>
          <button type="button" class="btn btn--outline btn--sm dup-keep-btn" data-dup-keep="${esc(book.id)}" data-dup-drop="${esc(otherBook.id)}" title="Dieses Buch behalten und das andere damit zusammenführen">
            Dieses behalten
          </button>
        </div>
      `;
    }

    openModal('Duplikate erkennen', (body) => {
      let pairs = [];
      let loading = true;

      async function loadAndRender() {
        loading = true;
        body.innerHTML = '<div class="empty-state">Suche nach möglichen Duplikaten …</div>';
        try {
          pairs = await api.listDuplicates();
        } catch (err) {
          body.innerHTML = `
            <div class="alert-box" role="alert">
              <strong>Duplikatprüfung fehlgeschlagen</strong>
              <span>${esc(err.message)}</span>
              <button type="button" class="btn btn--outline btn--sm" id="btn-dup-retry" style="align-self:flex-start;" title="Duplikatprüfung erneut starten">Erneut versuchen</button>
            </div>`;
          $('#btn-dup-retry', body)?.addEventListener('click', loadAndRender);
          return;
        }
        loading = false;
        renderList();
      }

      function renderList() {
        if (loading) return;
        const countLabel = pairs.length === 1
          ? '1 mögliches Duplikat gefunden'
          : `${pairs.length} mögliche Duplikate gefunden`;

        if (!pairs.length) {
          body.innerHTML = `
            <div class="empty-state">
              <strong>Keine möglichen Duplikate gefunden.</strong>
              <p class="meta-label" style="margin-top:6px;">Alle bekannten Paare wurden bereits geprüft oder zusammengeführt.</p>
              <button type="button" class="btn btn--outline btn--sm" id="btn-dup-rescan" style="margin-top:10px;" title="Bibliothek erneut auf Duplikate prüfen">Erneut prüfen</button>
            </div>
          `;
          $('#btn-dup-rescan', body)?.addEventListener('click', loadAndRender);
          return;
        }

        body.innerHTML = `
          <div class="dup-toolbar">
            <span class="meta-label">${esc(countLabel)}</span>
            <button type="button" class="btn btn--outline btn--sm" id="btn-dup-rescan" title="Bibliothek erneut auf Duplikate prüfen">Neu prüfen</button>
          </div>
          <div class="dup-pair-list">
            ${pairs.map((p, idx) => `
              <article class="panel dup-pair-card" data-dup-idx="${idx}">
                <div class="dup-pair-head">
                  <span class="meta-label">${esc(p.reason)}</span>
                  <span class="meta-label">Ähnlichkeit ${p.score}%</span>
                </div>
                <div class="dup-pair-grid">
                  ${renderBookCol(p.book_a, p.book_b)}
                  ${renderBookCol(p.book_b, p.book_a)}
                </div>
                <div class="dup-pair-foot">
                  <span class="meta-label">Zusammenführen löscht ein Buch. Als Ausgaben verbinden behält beide Bücher und ordnet sie demselben Werk zu.</span>
                  <div class="dup-pair-actions">
                    <button type="button" class="btn btn--outline btn--sm" data-dup-link-a="${esc(p.book_a.id)}" data-dup-link-b="${esc(p.book_b.id)}" title="Beide Bücher bleiben und werden als Ausgaben desselben Werks gruppiert">
                      Als Ausgaben verbinden
                    </button>
                    <button type="button" class="btn btn--outline btn--sm" data-dup-dismiss-a="${esc(p.book_a.id)}" data-dup-dismiss-b="${esc(p.book_b.id)}" title="Paar dauerhaft als kein Duplikat markieren">
                      Kein Duplikat
                    </button>
                  </div>
                </div>
              </article>
            `).join('')}
          </div>
        `;

        $('#btn-dup-rescan', body)?.addEventListener('click', loadAndRender);

        body.querySelectorAll('[data-dup-open]').forEach((link) => {
          link.addEventListener('click', () => closeModal());
        });

        body.querySelectorAll('[data-dup-dismiss-a]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const card = btn.closest('.dup-pair-card');
            const a = btn.dataset.dupDismissA;
            const b = btn.dataset.dupDismissB;
            card?.querySelectorAll('button').forEach((el) => { el.disabled = true; });
            try {
              await api.dismissDuplicate(a, b);
              pairs = pairs.filter((p) => !(
                (p.book_a.id === a && p.book_b.id === b)
                || (p.book_a.id === b && p.book_b.id === a)
              ));
              toast('Als kein Duplikat markiert.', 'ok');
              renderList();
            } catch (err) {
              toast(err.message, 'error');
              card?.querySelectorAll('button').forEach((el) => { el.disabled = false; });
            }
          });
        });

        body.querySelectorAll('[data-dup-link-a]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const card = btn.closest('.dup-pair-card');
            const a = btn.dataset.dupLinkA;
            const b = btn.dataset.dupLinkB;
            card?.querySelectorAll('button').forEach((el) => { el.disabled = true; });
            try {
              await api.linkEditions(a, b);
              pairs = pairs.filter((p) => !(
                (p.book_a.id === a && p.book_b.id === b)
                || (p.book_a.id === b && p.book_b.id === a)
              ));
              if (typeof onLibraryChanged === 'function') onLibraryChanged();
              toast('Als Ausgaben desselben Werks verbunden.', 'ok');
              renderList();
            } catch (err) {
              toast(err.message, 'error');
              card?.querySelectorAll('button').forEach((el) => { el.disabled = false; });
            }
          });
        });

        body.querySelectorAll('[data-dup-keep]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const card = btn.closest('.dup-pair-card');
            const keepId = btn.dataset.dupKeep;
            const dropId = btn.dataset.dupDrop;
            card?.querySelectorAll('button').forEach((el) => { el.disabled = true; });
            try {
              await api.mergeDuplicates(keepId, dropId);
              await refreshLibrary();
              if (typeof onLibraryChanged === 'function') onLibraryChanged();
              toast('Bücher zusammengeführt.', 'ok');
              await loadAndRender();
            } catch (err) {
              toast(err.message, 'error');
              card?.querySelectorAll('button').forEach((el) => { el.disabled = false; });
            }
          });
        });
      }

      loadAndRender();
    });
  }

  function openQualityInboxModal(opts = {}) {
    const RULE_INFO = {
      placeholder_title: {
        label: 'Platzhalter-Titel',
        explain: 'Der Buchtitel ist leer, zu kurz oder ein generischer Platzhalter.',
      },
      missing_author: {
        label: 'Fehlender Autor',
        explain: 'Es fehlt ein gültiger Autor oder es ist nur ein Platzhalter eingetragen.',
      },
      suspicious_pages: {
        label: 'Unplausible Seitenzahl',
        explain: 'Die Seitenzahl liegt bei 0 oder ist ungewöhnlich hoch (> 4000).',
      },
      author_variant: {
        label: 'Autoren-Variante',
        explain: 'Die Schreibweise weicht von der häufigsten Form in deiner Bibliothek ab.',
      },
      series_conflict: {
        label: 'Reihen-Konflikt',
        explain: 'Bandnummer fehlt in einer nummerierten Reihe oder ist doppelt vergeben.',
      },
    };
    const FIELD_LABELS = {
      title: 'Titel',
      authors: 'Autor(en)',
      page_count: 'Seitenzahl',
      series_index: 'Bandnummer',
    };
    const SOURCE_LABELS = {
      ebook: 'E-Book-Datei',
      library: 'Bibliotheks-Bestand',
      metadata: 'Metadaten-API',
      estimate: 'Schätzung',
      manual: 'Manuell',
    };

    function parseApplyValue(issue, rawText) {
      const trimmed = String(rawText ?? '').trim();
      if (!trimmed) return null;
      if (issue.field === 'page_count') {
        const n = Number(trimmed);
        if (!Number.isInteger(n) || n < 1 || n > 100000) {
          throw new Error('Bitte eine gültige Seitenzahl (1 bis 100000) eingeben.');
        }
        return n;
      }
      if (issue.field === 'series_index') {
        const n = Number(trimmed.replace(',', '.'));
        if (!Number.isFinite(n) || n < 0 || n > 100000) {
          throw new Error('Bitte eine gültige Bandnummer eingeben.');
        }
        return n;
      }
      return trimmed;
    }

    function syncUpdatedBookSummary(updatedBook) {
      if (!updatedBook?.id || !Array.isArray(state.books)) return;
      const idx = state.books.findIndex((b) => b.id === updatedBook.id);
      if (idx < 0) return;
      state.books[idx] = {
        ...state.books[idx],
        title: updatedBook.title,
        subtitle: updatedBook.subtitle,
        authors: updatedBook.authors || [],
        page_count: updatedBook.page_count,
        page_count_source: updatedBook.page_count_source,
        series: updatedBook.series,
        series_index: updatedBook.series_index,
      };
    }

    openModal('Metadaten-Qualität', (body) => {
      let issues = [];
      let loading = true;

      async function loadAndRender() {
        loading = true;
        body.innerHTML = '<div class="empty-state">Prüfe Metadaten-Qualität …</div>';
        try {
          const list = await api.qualityIssues();
          if (!document.body.contains(body)) return;
          issues = Array.isArray(list) ? list : [];
        } catch (err) {
          if (!document.body.contains(body)) return;
          body.innerHTML = `
            <div class="alert-box" role="alert">
              <strong>Qualitätsprüfung fehlgeschlagen</strong>
              <span>${esc(err.message)}</span>
              <button type="button" class="btn btn--outline btn--sm" id="btn-quality-retry" style="align-self:flex-start;" title="Qualitätsprüfung erneut starten">Erneut versuchen</button>
            </div>`;
          $('#btn-quality-retry', body)?.addEventListener('click', loadAndRender);
          return;
        }
        loading = false;
        if (typeof opts?.onCountChange === 'function') opts.onCountChange(issues.length);
        renderList();
      }

      function renderList() {
        if (loading || !document.body.contains(body)) return;
        if (typeof opts?.onCountChange === 'function') opts.onCountChange(issues.length);
        const countLabel = issues.length === 1
          ? '1 offener Hinweis'
          : `${issues.length} offene Hinweise`;

        if (!issues.length) {
          body.innerHTML = `
            <div class="empty-state">
              <strong>Keine offenen Qualitätsprobleme.</strong>
              <p class="meta-label" style="margin-top:6px;">Alle Regeln sind erfüllt oder bereits geprüft. Manuelle Korrekturen bleiben geschützt.</p>
              <button type="button" class="btn btn--outline btn--sm" id="btn-quality-rescan" style="margin-top:10px;" title="Metadaten-Qualität erneut prüfen">Erneut prüfen</button>
            </div>
          `;
          $('#btn-quality-rescan', body)?.addEventListener('click', loadAndRender);
          return;
        }

        body.innerHTML = `
          <div class="dup-toolbar">
            <span class="meta-label">${esc(countLabel)}</span>
            <button type="button" class="btn btn--outline btn--sm" id="btn-quality-rescan" title="Metadaten-Qualität erneut prüfen">Neu prüfen</button>
          </div>
          <div class="quality-list">
            ${issues.map((it, idx) => {
              const info = RULE_INFO[it.rule] || { label: it.rule, explain: '' };
              const fieldLabel = FIELD_LABELS[it.field] || it.field;
              const srcLabel = SOURCE_LABELS[it.source] || it.source || 'Unbekannt';
              const curText = (it.current_value != null && String(it.current_value).trim() !== '')
                ? String(it.current_value)
                : 'Nicht gesetzt';
              const hasSuggestion = it.suggested_value != null && String(it.suggested_value).trim() !== '';
              const inputId = `qi-input-${idx}`;
              const inputType = (it.field === 'page_count' || it.field === 'series_index') ? 'number' : 'text';
              const inputExtra = it.field === 'page_count'
                ? 'min="1" max="100000" step="1"'
                : it.field === 'series_index'
                  ? 'min="0" max="100000" step="0.5"'
                  : '';
              return `
                <article class="panel quality-card" data-qi-card="${idx}">
                  <div class="quality-card-head">
                    <div>
                      <a class="dup-book-title" href="#/book/${encodeURIComponent(it.book_id)}" data-qi-open>${esc(it.book_title || 'Unbenanntes Buch')}</a>
                      <div class="meta-label" style="margin-top:2px;">
                        ${esc(info.label)} · Feld: ${esc(fieldLabel)} · Herkunft: ${esc(srcLabel)}
                      </div>
                    </div>
                    <span class="badge badge--abandoned">${esc(info.label)}</span>
                  </div>
                  <p class="body-copy" style="font-size:0.875rem;margin:0;">
                    <strong>Hinweis:</strong> ${esc(it.reason || info.explain)}
                    ${info.explain && it.reason && info.explain !== it.reason ? `<span class="meta-label" style="display:block;margin-top:3px;">Regel: ${esc(info.explain)}</span>` : ''}
                  </p>
                  <div class="quality-meta-grid">
                    <div class="quality-meta-cell">
                      <span class="meta-label">Aktueller Wert</span>
                      <code>${esc(curText)}</code>
                    </div>
                    <div class="quality-meta-cell">
                      <span class="meta-label">Vorschlag</span>
                      ${hasSuggestion ? `<code>${esc(it.suggested_value)}</code>` : '<span class="meta-label">Kein automatischer Vorschlag</span>'}
                    </div>
                  </div>
                  <div class="quality-edit-row">
                    <div class="field" style="flex:1 1 220px;">
                      <label for="${inputId}">Korrigierter Wert (${esc(fieldLabel)})</label>
                      <input type="${inputType}" ${inputExtra} id="${inputId}" class="input input--sm" data-qi-val="${idx}" value="${esc(hasSuggestion ? it.suggested_value : '')}" placeholder="${hasSuggestion ? esc(it.suggested_value) : `${esc(fieldLabel)} eingeben …`}" />
                    </div>
                    <div class="quality-actions">
                      <button type="button" class="btn btn--primary btn--sm" data-qi-apply="${idx}" title="Vorschlag oder eingegebenen Wert übernehmen">Übernehmen</button>
                      <button type="button" class="btn btn--outline btn--sm" data-qi-dismiss="${idx}" title="Diesen Hinweis dauerhaft verwerfen">Verwerfen</button>
                    </div>
                  </div>
                </article>`;
            }).join('')}
          </div>
        `;

        $('#btn-quality-rescan', body)?.addEventListener('click', loadAndRender);
        body.querySelectorAll('[data-qi-open]').forEach((a) => {
          a.addEventListener('click', () => closeModal());
        });

        body.querySelectorAll('[data-qi-apply]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const idx = Number(btn.dataset.qiApply);
            const it = issues[idx];
            if (!it) return;
            const card = btn.closest('[data-qi-card]');
            const input = card?.querySelector('[data-qi-val]');
            let val;
            try {
              val = parseApplyValue(it, input ? input.value : it.suggested_value);
            } catch (err) {
              toast(err.message, 'error');
              input?.focus();
              return;
            }
            if (val === null && it.rule !== 'author_variant') {
              toast('Bitte zuerst einen korrigierten Wert eingeben.', 'error');
              input?.focus();
              return;
            }
            card?.querySelectorAll('button').forEach((el) => { el.disabled = true; });
            try {
              const updated = await api.qualityApply({
                book_id: it.book_id,
                rule: it.rule,
                field: it.field,
                ...(val !== null ? { value: val } : {}),
              });
              syncUpdatedBookSummary(updated);
              if (typeof onLibraryChanged === 'function') onLibraryChanged();
              toast('Korrektur übernommen.', 'ok');
              await loadAndRender();
            } catch (err) {
              toast(err.message, 'error');
              card?.querySelectorAll('button').forEach((el) => { el.disabled = false; });
            }
          });
        });

        body.querySelectorAll('[data-qi-dismiss]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const idx = Number(btn.dataset.qiDismiss);
            const it = issues[idx];
            if (!it) return;
            const card = btn.closest('[data-qi-card]');
            card?.querySelectorAll('button').forEach((el) => { el.disabled = true; });
            try {
              await api.qualityDismiss({ book_id: it.book_id, rule: it.rule });
              issues = issues.filter((_, i) => i !== idx);
              toast('Hinweis verworfen.', 'ok');
              renderList();
            } catch (err) {
              toast(err.message, 'error');
              card?.querySelectorAll('button').forEach((el) => { el.disabled = false; });
            }
          });
        });
      }

      loadAndRender();
    }, { wide: true });
  }

  function openImportManualModal(rawItems = [], heading = 'Nicht gefundene Bücher manuell hinzufügen') {
    const items = (rawItems || []).map((it, idx) => ({
      uid: `imp_${idx}`,
      source: it.source || (it.line ? `Zeile ${it.line}` : 'Import'),
      title: it.title || '',
      author: it.author || '',
      isbn: it.isbn || '',
      page_count: it.page_count ?? null,
      publisher: it.publisher || null,
      published_date: it.published_date || null,
      language: it.language || null,
      series: it.series || null,
      series_index: it.series_index ?? null,
      ownership: it.ownership || 'none',
      reason: it.reason || 'Nicht gefunden',
      addedBookId: null,
      addedTitle: '',
      dismissed: false,
      searchHits: null,
      searching: false,
    }));

    openModal(heading, (body) => {
      function syncCardInputs(it) {
        const card = body.querySelector(`[data-imp-card="${CSS.escape(it.uid)}"]`);
        if (!card) return;
        it.title = card.querySelector('[data-imp-title]')?.value.trim() || '';
        it.author = card.querySelector('[data-imp-author]')?.value.trim() || '';
        it.isbn = card.querySelector('[data-imp-isbn]')?.value.trim() || '';
        it.ownership = card.querySelector('[data-imp-own]')?.value || 'none';
      }

      function render() {
        const active = items.filter((x) => !x.dismissed);
        const remaining = active.filter((x) => !x.addedBookId).length;
        const addedCount = active.filter((x) => Boolean(x.addedBookId)).length;

        if (!active.length) {
          body.innerHTML = `
            <div class="empty-state">
              <strong>Alle Einträge bearbeitet.</strong>
              <p class="meta-label" style="margin-top:6px;">Keine offenen Bücher mehr in der Import-Nachbearbeitung.</p>
            </div>`;
          return;
        }

        body.innerHTML = `
          <div class="dup-toolbar">
            <span class="meta-label">${remaining} offen${addedCount ? ` · ${addedCount} hinzugefügt` : ''}</span>
            <button type="button" class="btn btn--outline btn--sm" id="btn-imp-close-all" title="Nachbearbeitung schließen">Fertig</button>
          </div>
          <div class="imp-manual-list">
            ${active.map((it) => {
              if (it.addedBookId) {
                return `
                  <article class="panel imp-manual-card is-added" data-imp-card="${esc(it.uid)}">
                    <div class="dup-pair-head" style="margin:0;padding:0;border:none;">
                      <div>
                        <strong>${esc(it.addedTitle || it.title)}</strong>
                        <span class="meta-label"> · erfolgreich angelegt</span>
                      </div>
                      <a href="#/book/${encodeURIComponent(it.addedBookId)}" class="btn btn--outline btn--sm" data-imp-open-book>Zum Buch</a>
                    </div>
                  </article>`;
              }
              return `
                <article class="panel imp-manual-card" data-imp-card="${esc(it.uid)}">
                  <div class="dup-pair-head">
                    <span class="meta-label">${esc(it.source)}</span>
                    <span class="badge badge--abandoned">${esc(it.reason)}</span>
                  </div>
                  <div class="imp-manual-grid">
                    <div class="field">
                      <label for="imp-title-${esc(it.uid)}">Titel *</label>
                      <input type="text" id="imp-title-${esc(it.uid)}" class="input" data-imp-title value="${esc(it.title)}" placeholder="Buchtitel eingeben …" />
                    </div>
                    <div class="field">
                      <label for="imp-author-${esc(it.uid)}">Autor</label>
                      <input type="text" id="imp-author-${esc(it.uid)}" class="input" data-imp-author value="${esc(it.author)}" placeholder="Autor" />
                    </div>
                    <div class="field">
                      <label for="imp-isbn-${esc(it.uid)}">ISBN</label>
                      <input type="text" id="imp-isbn-${esc(it.uid)}" class="input" data-imp-isbn value="${esc(it.isbn)}" placeholder="Optional" />
                    </div>
                    <div class="field">
                      <label for="imp-own-${esc(it.uid)}">Besitzart</label>
                      <select id="imp-own-${esc(it.uid)}" class="select" data-imp-own>
                        <option value="none" ${it.ownership === 'none' ? 'selected' : ''}>Ohne</option>
                        <option value="physical" ${it.ownership === 'physical' ? 'selected' : ''}>Physisch</option>
                        <option value="digital" ${it.ownership === 'digital' ? 'selected' : ''}>Digital</option>
                        <option value="both" ${it.ownership === 'both' ? 'selected' : ''}>Beides</option>
                        <option value="library" ${it.ownership === 'library' ? 'selected' : ''}>Bücherei</option>
                      </select>
                    </div>
                  </div>
                  <div class="imp-manual-actions">
                    <button type="button" class="btn btn--outline btn--sm" data-imp-search="${esc(it.uid)}" title="Passende Metadaten online suchen" ${it.searching ? 'disabled' : ''}>
                      ${it.searching ? 'Suche …' : 'Online suchen'}
                    </button>
                    <button type="button" class="btn btn--outline btn--sm" data-imp-create="${esc(it.uid)}" title="Buch mit den eingetragenen Angaben manuell anlegen">Manuell anlegen</button>
                    <button type="button" class="btn btn--outline btn--sm" data-imp-skip="${esc(it.uid)}" title="Diesen Eintrag überspringen">Überspringen</button>
                  </div>
                  ${Array.isArray(it.searchHits) ? `
                    <div class="imp-manual-search-hits">
                      ${it.searchHits.length ? it.searchHits.map((h, hIdx) => `
                        <div class="imp-manual-hit">
                          <div class="imp-manual-hit-info">
                            <strong>${esc(h.title)}</strong>
                            <span class="meta-label">${esc((h.authors || []).join(', ') || 'Unbekannter Autor')}${h.published_date ? ` · ${esc(h.published_date)}` : ''}${h.page_count ? ` · ${h.page_count} S.` : ''}</span>
                          </div>
                          <button type="button" class="btn btn--outline btn--sm" data-imp-pick="${esc(it.uid)}" data-imp-pick-idx="${hIdx}" title="Diesen Treffer übernehmen und Buch anlegen">Übernehmen</button>
                        </div>
                      `).join('') : '<p class="meta-label">Keine Online-Treffer gefunden. Du kannst das Buch direkt über „Manuell anlegen“ speichern.</p>'}
                    </div>
                  ` : ''}
                </article>`;
            }).join('')}
          </div>
        `;

        $('#btn-imp-close-all', body)?.addEventListener('click', closeModal);
        body.querySelectorAll('[data-imp-open-book]').forEach((a) => {
          a.addEventListener('click', () => closeModal());
        });

        body.querySelectorAll('[data-imp-skip]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const it = items.find((x) => x.uid === btn.dataset.impSkip);
            if (!it) return;
            it.dismissed = true;
            render();
          });
        });

        body.querySelectorAll('[data-imp-search]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const it = items.find((x) => x.uid === btn.dataset.impSearch);
            if (!it) return;
            syncCardInputs(it);
            const q = [it.title, it.author].filter(Boolean).join(' ').trim();
            if (!q && !it.isbn) {
              toast('Bitte zuerst Titel, Autor oder ISBN eintragen.', 'error');
              return;
            }
            it.searching = true;
            render();
            try {
              const res = await api.searchMetadata(it.isbn ? { isbn: it.isbn, q } : { q });
              it.searchHits = (Array.isArray(res) ? res : []).slice(0, 5);
            } catch (err) {
              it.searchHits = [];
              toast(err.message, 'error');
            } finally {
              it.searching = false;
              render();
            }
          });
        });

        body.querySelectorAll('[data-imp-pick]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const it = items.find((x) => x.uid === btn.dataset.impPick);
            if (!it || !Array.isArray(it.searchHits)) return;
            syncCardInputs(it);
            const hit = it.searchHits[Number(btn.dataset.impPickIdx)];
            if (!hit) return;
            btn.disabled = true;
            try {
              const created = await api.createBook({
                title: hit.title,
                subtitle: hit.subtitle || null,
                authors: hit.authors || [],
                isbn13: hit.isbn13 || null,
                isbn10: hit.isbn10 || null,
                publisher: hit.publisher || it.publisher || null,
                published_date: hit.published_date || it.published_date || null,
                language: hit.language || it.language || null,
                description: hit.description || null,
                page_count: hit.page_count || it.page_count || null,
                page_count_source: (hit.page_count || it.page_count) ? 'metadata' : null,
                series: it.series || null,
                series_index: it.series_index ?? null,
                genres: hit.genres || [],
                cover_url: hit.cover_url || null,
                ownership: it.ownership || 'none',
              });
              it.addedBookId = created.id;
              it.addedTitle = created.title;
              await refreshLibrary();
              if (typeof onLibraryChanged === 'function') onLibraryChanged();
              toast(`„${created.title}“ angelegt.`, 'ok');
              render();
            } catch (err) {
              toast(err.message, 'error');
              btn.disabled = false;
            }
          });
        });

        body.querySelectorAll('[data-imp-create]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const it = items.find((x) => x.uid === btn.dataset.impCreate);
            if (!it) return;
            syncCardInputs(it);
            if (!it.title) {
              toast('Bitte gib einen Buchtitel ein.', 'error');
              return;
            }
            btn.disabled = true;
            try {
              const authors = it.author
                ? it.author.split(',').map((s) => s.trim()).filter(Boolean)
                : [];
              const created = await api.createBook({
                title: it.title,
                authors,
                isbn13: it.isbn || null,
                page_count: it.page_count || null,
                page_count_source: it.page_count ? 'metadata' : null,
                publisher: it.publisher || null,
                published_date: it.published_date || null,
                language: it.language || null,
                series: it.series || null,
                series_index: it.series_index ?? null,
                ownership: it.ownership || 'none',
              });
              it.addedBookId = created.id;
              it.addedTitle = created.title;
              await refreshLibrary();
              if (typeof onLibraryChanged === 'function') onLibraryChanged();
              toast(`„${created.title}“ angelegt.`, 'ok');
              render();
            } catch (err) {
              toast(err.message, 'error');
              btn.disabled = false;
            }
          });
        });
      }

      render();
    });
  }

  function renderJobsBackupPanel(container) {
    const KIND_LABELS = {
      epub_to_mobi_drop: 'EPUB -> .mobi (Ablage)',
      annas_to_drop: 'Anna\'s -> .mobi (Ablage)',
      annas_to_library: 'Anna\'s -> Bibliothek',
    };
    const STATUS_LABELS = {
      queued: 'Wartet',
      running: 'Läuft',
      done: 'Erledigt',
      failed: 'Fehler',
    };

    async function loadAndRender() {
      container.innerHTML = '<p class="meta-label">Lade Nacht-Jobs &amp; Backups …</p>';
      let data;
      try {
        data = await api.listJobs();
      } catch (err) {
        container.innerHTML = `
          <div class="alert-box" role="alert">
            <strong>Nacht-Jobs konnten nicht geladen werden</strong>
            <span>${esc(err.message)}</span>
            <button type="button" class="btn btn--outline btn--sm" id="btn-jobs-retry" style="align-self:flex-start;" title="Nacht-Jobs erneut laden">Erneut versuchen</button>
          </div>`;
        $('#btn-jobs-retry', container)?.addEventListener('click', loadAndRender);
        return;
      }

      const s = data.settings || { nightly_job_time: '03:00', public_drops_ttl_days: 7, backup_keep_days: 7 };
      const jobs = data.jobs || [];
      const backups = data.backups || [];
      const queuedCount = jobs.filter((j) => j.status === 'queued' || j.status === 'running').length;
      const finishedCount = jobs.filter((j) => j.status === 'done' || j.status === 'failed').length;
      const missingPhys = Number(data.missing_physical_count || 0);
      const isAdmin = Boolean(data.is_admin);
      const annasEnabled = Boolean(data.annas_enabled);
      const annasLegacy = Boolean(data.annas_legacy_config);
      const isOff = String(s.nightly_job_time || '').toLowerCase() === 'off';

      container.innerHTML = `
        <div class="jobs-panel-stack">
          ${isAdmin ? `
            <form id="jobs-settings-form" class="jobs-settings-grid">
              <div class="field">
                <label for="job-time">Nachtlauf-Uhrzeit</label>
                <div style="display:flex;gap:6px;align-items:center;">
                  <input type="time" id="job-time" class="input input--sm" value="${isOff ? '03:00' : esc(s.nightly_job_time || '03:00')}" ${isOff ? 'disabled' : ''} />
                  <label class="checkbox-row" style="margin:0;white-space:nowrap;">
                    <input type="checkbox" id="job-time-off" ${isOff ? 'checked' : ''} />
                    <span>Aus</span>
                  </label>
                </div>
              </div>
              <div class="field">
                <label for="job-drops-ttl">Ablage-Ablauf (Tage)</label>
                <input type="number" id="job-drops-ttl" class="input input--sm" min="0" max="365" value="${Number(s.public_drops_ttl_days ?? 7)}" />
              </div>
              <div class="field">
                <label for="job-backup-keep">SQLite-Backups (Tage)</label>
                <input type="number" id="job-backup-keep" class="input input--sm" min="0" max="90" value="${Number(s.backup_keep_days ?? 7)}" />
              </div>
              <div class="field" style="justify-content:flex-end;">
                <button type="submit" class="btn btn--outline btn--sm" title="Zeitplan und Aufbewahrungsfristen speichern">Zeitplan speichern</button>
              </div>
            </form>
            ${s.last_run_date || s.last_run_summary || s.last_attempt_at ? `
              <p class="meta-label">Letzter erfolgreicher Tageslauf: ${s.last_run_date ? esc(formatDate(s.last_run_date)) : 'noch keiner'}${s.last_run_summary ? ` · ${esc(s.last_run_summary)}` : ''}</p>
              ${s.last_attempt_at ? `<p class="meta-label">Letzter Versuch: ${esc(formatDateTime(s.last_attempt_at))}${s.attempts_today > 1 ? ` · ${esc(String(s.attempts_today))} Versuche` : ''}</p>` : ''}
              ${s.last_error ? `<div class="alert-box" role="status"><strong>Letzter Versuch fehlgeschlagen</strong><span>${esc(s.last_error)}</span><span class="meta-label">Wird automatisch bis zu 3-mal pro Tag im Abstand von 30 Min. wiederholt.</span></div>` : ''}
            ` : ''}
          ` : ''}

          <div class="jobs-action-bar">
            ${annasEnabled ? `
              <button type="button" class="btn btn--outline btn--sm" id="btn-enqueue-missing-phys" title="Physische Bücher ohne Datei für die Nacht-Queue vormerken" ${missingPhys === 0 ? 'disabled' : ''}>
                Physische Bücher ohne Datei einreihen (${missingPhys})
              </button>
            ` : ''}
            ${isAdmin ? `
              <button type="button" class="btn btn--primary btn--sm" id="btn-jobs-run-now" title="Wartende Nacht-Jobs jetzt sofort ausführen" ${data.running || queuedCount === 0 ? 'disabled' : ''}>
                ${data.running ? 'Läuft …' : `Queue jetzt ausführen (${queuedCount})`}
              </button>
            ` : ''}
            ${finishedCount > 0 ? `<button type="button" class="btn btn--outline btn--sm" id="btn-jobs-clear-done" title="Abgeschlossene und fehlgeschlagene Jobs aus der Liste entfernen">Erledigte leeren (${finishedCount})</button>` : ''}
            <button type="button" class="btn btn--outline btn--sm" id="btn-jobs-refresh" aria-label="Status aktualisieren" title="Status aktualisieren"><span aria-hidden="true">↻</span></button>
          </div>

          ${annasLegacy ? `
            <div class="alert-box" role="status">
              <strong>Anna's Archive ist standardmäßig deaktiviert</strong>
              <span><code>ANNAS_SECRET_KEY</code> oder <code>ANNAS_BASE_URL</code> ist gesetzt, aber ohne <code>ANNAS_ENABLED=true</code> bleiben Suche und Nacht-Jobs inaktiv. Lokale EPUB-&gt;MOBI-Konvertierungen und Backups laufen unabhängig davon.</span>
            </div>
          ` : (annasEnabled && !data.annas_key_configured) ? `
            <p class="meta-label">Hinweis: Für automatische Anna's-Archive-Downloads muss <code>ANNAS_SECRET_KEY</code> gesetzt sein. Lokale EPUB-&gt;MOBI-Konvertierungen funktionieren immer.</p>
          ` : ''}

          <div class="pub-drop-subblock">
            <div class="panel-head" style="margin-bottom:8px;">
              <h4 class="shelf-title" style="font-size:0.875rem;">Warteschlange (${jobs.length})</h4>
              <span class="meta-label">${queuedCount} offen · sequentiell bei Nachtlauf</span>
            </div>
            ${jobs.length ? `
              <div class="jobs-list">
                ${jobs.map((j) => {
                  const statusClass = j.status === 'done'
                    ? 'badge--read'
                    : j.status === 'failed'
                      ? 'badge--abandoned'
                      : j.status === 'running'
                        ? 'badge--reading'
                        : 'badge--nofile';
                  return `
                    <div class="jobs-row">
                      <div class="jobs-row-main">
                        <div>
                          <strong>${esc(j.query_title || j.query_isbn || 'Buch-Job')}</strong>
                          ${j.query_author ? `<span class="meta-label"> · ${esc(j.query_author)}</span>` : ''}
                        </div>
                        <div class="meta-label">
                          ${esc(KIND_LABELS[j.kind] || j.kind)} · ${esc(formatDate(j.created_at))}
                          ${j.result_message ? ` · ${esc(j.result_message)}` : ''}
                        </div>
                      </div>
                      <div class="jobs-row-actions">
                        <span class="badge ${statusClass}">${esc(STATUS_LABELS[j.status] || j.status)}</span>
                        ${j.status !== 'running' ? `<button type="button" class="btn btn--outline btn--sm" data-job-del="${esc(j.id)}" aria-label="Job entfernen" title="Job aus der Warteschlange entfernen"><span aria-hidden="true">✕</span></button>` : ''}
                      </div>
                    </div>`;
                }).join('')}
              </div>
            ` : '<p class="meta-label">Die Nacht-Queue ist leer.</p>'}
          </div>

          ${isAdmin ? `
            <div class="pub-drop-subblock">
              <div class="panel-head" style="margin-bottom:8px;">
                <h4 class="shelf-title" style="font-size:0.875rem;">SQLite-Datenbank-Backups (${backups.length})</h4>
                <button type="button" class="btn btn--outline btn--sm" id="btn-backup-now" title="Datenbank-Backup jetzt sofort erstellen">Jetzt sichern</button>
              </div>
              ${backups.length ? `
                <div class="pub-drop-file-list">
                  ${backups.map((b) => `
                    <div class="file-row">
                      <div class="pub-drop-file-info">
                        <span class="file-row-name">${esc(b.filename)}</span>
                        <span class="meta-label">${fmtSize(b.size_bytes)}${b.modified_at ? ` · ${esc(formatDateTime(b.modified_at))}` : ''}</span>
                      </div>
                      <div class="file-row-actions">
                        <a href="${api.backupDownloadUrl(b.filename)}" download="${esc(b.filename)}" class="btn btn--outline btn--sm">Download</a>
                      </div>
                    </div>
                  `).join('')}
                </div>
              ` : '<p class="meta-label">Noch kein Backup in /data/backups vorhanden. Wird automatisch nachts oder per Klick erstellt.</p>'}
            </div>
          ` : ''}
        </div>
      `;

      const offChk = $('#job-time-off', container);
      const timeInput = $('#job-time', container);
      offChk?.addEventListener('change', () => {
        if (timeInput) timeInput.disabled = offChk.checked;
      });

      $('#jobs-settings-form', container)?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const btn = e.target.querySelector('button[type="submit"]');
        if (btn) btn.disabled = true;
        try {
          await api.saveJobSettings({
            nightly_job_time: offChk?.checked ? 'off' : (timeInput?.value || '03:00'),
            public_drops_ttl_days: Number($('#job-drops-ttl', container)?.value || 0),
            backup_keep_days: Number($('#job-backup-keep', container)?.value || 0),
          });
          toast('Nachtlauf-, Ablage- und Backup-Einstellungen gespeichert.', 'ok');
          await loadAndRender();
        } catch (err) {
          toast(err.message, 'error');
          if (btn) btn.disabled = false;
        }
      });

      $('#btn-enqueue-missing-phys', container)?.addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        btn.disabled = true;
        try {
          const res = await api.enqueueMissingPhysical();
          toast(`${res?.added || 0} physische Bücher in die Nacht-Queue eingereiht.`, 'ok');
          await loadAndRender();
        } catch (err) {
          toast(err.message, 'error');
          btn.disabled = false;
        }
      });

      $('#btn-jobs-run-now', container)?.addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        btn.disabled = true;
        try {
          await api.runJobsNow();
          toast('Queue-Lauf im Hintergrund gestartet.', 'ok');
          scheduleModalTimeout(container, () => loadAndRender(), 2000);
        } catch (err) {
          toast(err.message, 'error');
          btn.disabled = false;
        }
      });

      $('#btn-jobs-clear-done', container)?.addEventListener('click', async (e) => {
        e.currentTarget.disabled = true;
        try {
          await api.clearFinishedJobs();
          await loadAndRender();
        } catch (err) {
          toast(err.message, 'error');
        }
      });

      $('#btn-jobs-refresh', container)?.addEventListener('click', () => loadAndRender());

      container.querySelectorAll('[data-job-del]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          btn.disabled = true;
          try {
            await api.deleteJob(btn.dataset.jobDel);
            await loadAndRender();
          } catch (err) {
            toast(err.message, 'error');
            btn.disabled = false;
          }
        });
      });

      $('#btn-backup-now', container)?.addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        btn.disabled = true;
        btn.textContent = 'Sichere …';
        try {
          const info = await api.runBackupNow();
          toast(`SQLite-Backup erstellt (${info.filename}).`, 'ok');
          await loadAndRender();
        } catch (err) {
          toast(err.message, 'error');
          btn.disabled = false;
          btn.textContent = 'Jetzt sichern';
        }
      });
    }

    loadAndRender();
  }

  function renderAnnasStatusPanel(container) {
    async function load(forceRefresh = false) {
      container.innerHTML = '<p class="meta-label">Prüfe Anna\'s Archive Mirrors &amp; API-Status …</p>';
      let info;
      try {
        info = await api.annasStatus(forceRefresh);
      } catch (err) {
        container.innerHTML = `
          <div class="alert-box" role="alert">
            <strong>Anna's-Archive-Status konnte nicht geladen werden</strong>
            <span>${esc(err.message)}</span>
            <button type="button" class="btn btn--outline btn--sm" id="btn-annas-retry" style="align-self:flex-start;" title="Status erneut abrufen">Erneut versuchen</button>
          </div>`;
        $('#btn-annas-retry', container)?.addEventListener('click', () => load(forceRefresh));
        return;
      }

      if (!info.enabled) {
        container.innerHTML = `
          <div class="alert-box" role="status">
            <strong>Anna's Archive ist standardmäßig deaktiviert</strong>
            <span>${info.legacy_config
              ? 'Es sind bereits <code>ANNAS_SECRET_KEY</code> oder <code>ANNAS_BASE_URL</code> gesetzt. Zum Aktivieren zusätzlich <code>ANNAS_ENABLED=true</code> in der Container-Konfiguration setzen.'
              : 'Zum Aktivieren <code>ANNAS_ENABLED=true</code> in der Container-Konfiguration setzen.'}</span>
          </div>
        `;
        return;
      }

      const mirrors = info.mirrors || [];
      const quota = info.quota;
      const quotaText = quota && quota.downloads_left != null
        ? `${quota.downloads_left}${quota.downloads_per_day ? ` / ${quota.downloads_per_day}` : ''} Fast-Downloads heute übrig`
        : (info.fast_download_enabled ? 'Wird beim nächsten Fast-Download angezeigt' : 'ANNAS_SECRET_KEY nicht gesetzt');

      container.innerHTML = `
        <div class="annas-status-grid">
          <div class="file-row">
            <span class="meta-label">Member-API</span>
            <span class="conn-pill ${info.fast_download_enabled ? 'conn-pill--ok' : ''}">
              <span class="conn-dot" aria-hidden="true"></span>${info.fast_download_enabled ? 'Aktiv (ANNAS_SECRET_KEY gesetzt)' : 'Nicht konfiguriert'}
            </span>
          </div>
          <div class="file-row">
            <span class="meta-label">Aktiver Mirror</span>
            <code class="file-row-name">${esc(info.active_mirror || '–')}</code>
            <span class="meta-label">${esc(info.mirror_source || '')}</span>
          </div>
          <div class="file-row">
            <span class="meta-label">Tageskontingent</span>
            <span class="file-row-name">${esc(quotaText)}</span>
          </div>
          ${mirrors.length ? `
            <div class="continent-chips" style="margin-top:4px;">
              ${mirrors.map((m, idx) => `
                <a href="${esc(m)}" target="_blank" rel="noopener noreferrer" class="continent-chip">
                  <strong>${esc(m.replace(/^https?:\/\//, ''))}</strong>
                  ${idx === 0 ? '<span class="meta-label">aktiv</span>' : ''}
                </a>
              `).join('')}
            </div>
          ` : ''}
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:6px;">
            <button type="button" class="btn btn--outline btn--sm" id="btn-annas-refresh-mirrors" title="Mirror-Liste von Wikipedia neu abrufen">Mirrors neu von Wikipedia prüfen</button>
          </div>
        </div>
      `;

      $('#btn-annas-refresh-mirrors', container)?.addEventListener('click', () => load(true));
    }

    load(false);
  }

  return {
    openSurpriseModal,
    openPublicDropsModal,
    renderPublicDropsManager,
    renderJobsBackupPanel,
    renderAnnasStatusPanel,
    openDuplicatesModal,
    openQualityInboxModal,
    openImportManualModal,
  };
}
