// Extracted feature modals:
// - Surprise Me random book picker
// - Admin public E-Book drop-box & visitor book requests
// - Loose duplicate finder & merge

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

  function openSurpriseModal() {
    openModal('🎲 Überrasch mich', (body) => {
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
            <button type="button" class="btn btn--primary btn--sm" id="btn-surp-one">🎲 1 ziehen</button>
            <button type="button" class="btn btn--outline btn--sm" id="btn-surp-five">5 zur Auswahl</button>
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
          host.innerHTML = '<p class="meta-label">Keine passenden Bücher. Filter anpassen.</p>';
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
                    ${b.has_cover ? `<img src="${api.coverUrl(b, true)}" alt="" />` : `<div class="cover-fallback" style="font-size:10px;padding:6px;">${esc(b.title.slice(0, 24))}</div>`}
                  </a>
                  <div class="dash-reading-info">
                    <a class="dash-reading-title" href="#/book/${esc(b.id)}" data-close-surp>${esc(b.title)}</a>
                    <span class="meta-label">${esc((b.authors || []).join(', ') || 'Unbekannt')}${b.page_count ? ` · ${b.page_count} S.` : ''}</span>
                    ${age ? `<span class="meta-label">${esc(age)}</span>` : ''}
                    <div class="dash-reading-actions">
                      <button type="button" class="btn btn--primary btn--sm" data-surp-start="${esc(b.id)}">Jetzt lesen</button>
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

  function renderPublicDropsManager(container) {
    let lastWarnings = [];
    let lastError = '';

    async function loadAndRender() {
      container.innerHTML = '<p class="meta-label">Lade öffentliche Ablage &amp; Anfragen …</p>';
      let data = { requests: [], files: [] };
      try {
        data = await api.adminListDrops();
      } catch (err) {
        container.innerHTML = `<div class="alert-box">${esc(err.message)}</div>`;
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

      container.innerHTML = `
        <div class="pub-drop-admin-stack">
          <div class="drop-mobi-info">
            <strong>Format-Hinweis:</strong> Bitte möglichst <code>.mobi</code>-Dateien ablegen (für fremde Kindles). Abgelegte Dateien sind direkt auf der öffentlichen Startseite einzeln oder als ZIP abrufbar und landen nicht in deiner Bibliothek.
          </div>

          ${lastWarnings.length ? `
            <div class="drop-mobi-warn" role="alert">
              <strong>Warnung: Keine .mobi-Datei</strong>
              <div>${lastWarnings.map((w) => `<div>${esc(w)}</div>`).join('')}</div>
            </div>
          ` : ''}

          ${lastError ? `<div class="alert-box">${esc(lastError)}</div>` : ''}

          <div class="dropzone pub-drop-zone" id="admin-drop-zone" tabindex="0" role="button" aria-label="Dateien oder Ordner ablegen">
            <input type="file" id="admin-drop-files" multiple hidden />
            <input type="file" id="admin-drop-folder" webkitdirectory directory multiple hidden />
            <strong>.mobi-Dateien hier ablegen</strong>
            <span class="meta-label">Per Drag &amp; Drop hineinziehen, Dateien wählen oder ganzen Ordner auswählen</span>
            <div class="pub-drop-zone-actions">
              <button type="button" class="btn btn--primary btn--sm" id="btn-admin-pick-files">Dateien auswählen</button>
              <button type="button" class="btn btn--outline btn--sm" id="btn-admin-pick-folder">Ordner auswählen</button>
            </div>
            <div class="meta-label" id="admin-drop-progress" hidden></div>
          </div>

          <div class="pub-drop-subblock">
            <div class="panel-head" style="margin-bottom:8px;">
              <h4 class="shelf-title" style="font-size:14px;">Offene Buchanfragen (${openReqs.length})</h4>
              ${doneReqs.length ? `<span class="meta-label">${doneReqs.length} erledigt</span>` : ''}
            </div>
            ${requests.length ? `
              <div class="pub-req-admin-list">
                ${requests.map((r) => `
                  <div class="pub-req-admin-row ${r.status !== 'open' ? 'is-done' : ''}">
                    <div class="pub-req-admin-main">
                      <div>
                        <strong>${esc(r.title)}</strong>
                        ${r.author ? `<span class="meta-label"> · ${esc(r.author)}</span>` : ''}
                      </div>
                      <div class="meta-label">
                        ${r.requester_name ? `Von ${esc(r.requester_name)} · ` : ''}${esc((r.created_at || '').slice(0, 10))}
                        ${r.status === 'fulfilled' ? ' · Erledigt' : r.status === 'dismissed' ? ' · Verworfen' : ''}
                      </div>
                      ${r.note ? `<div class="meta-label">Notiz: „${esc(r.note)}“</div>` : ''}
                    </div>
                    <div class="pub-req-admin-actions">
                      ${r.status === 'open'
                        ? `<button type="button" class="btn btn--primary btn--sm" data-req-done="${esc(r.id)}">Erledigt</button>`
                        : `<button type="button" class="btn btn--outline btn--sm" data-req-reopen="${esc(r.id)}">Wieder öffnen</button>`}
                      <button type="button" class="btn btn--outline btn--sm" data-req-del="${esc(r.id)}" aria-label="Anfrage löschen">✕</button>
                    </div>
                  </div>
                `).join('')}
              </div>
            ` : '<p class="meta-label">Aktuell liegen keine offenen Buchanfragen vor.</p>'}
          </div>

          <div class="pub-drop-subblock">
            <div class="panel-head" style="margin-bottom:8px;">
              <h4 class="shelf-title" style="font-size:14px;">Öffentlich bereitgestellte Dateien (${files.length})</h4>
              <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
                ${files.length ? `<a href="${api.publicDropsZipUrl()}" download="bibliothek-ebooks.zip" class="btn btn--outline btn--sm">ZIP testen</a>` : ''}
                ${files.length ? `<button type="button" class="btn btn--danger btn--sm" id="btn-admin-clear-drops">Alle leeren</button>` : ''}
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
                      <button type="button" class="btn btn--outline btn--sm" data-drop-del="${esc(f.id)}" aria-label="Datei entfernen">Entfernen</button>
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

      $('#btn-admin-pick-files', container)?.addEventListener('click', (e) => {
        e.stopPropagation();
        fileInput?.click();
      });
      $('#btn-admin-pick-folder', container)?.addEventListener('click', (e) => {
        e.stopPropagation();
        folderInput?.click();
      });
      zone?.addEventListener('click', (e) => {
        if (e.target.closest('button')) return;
        fileInput?.click();
      });
      zone?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          fileInput?.click();
        }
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
        ? `<img class="dup-cover" src="${api.coverUrl(book, true)}" alt="Cover von ${esc(book.title)}" loading="lazy" />`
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
          <button type="button" class="btn btn--primary btn--sm dup-keep-btn" data-dup-keep="${esc(book.id)}" data-dup-drop="${esc(otherBook.id)}">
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
          body.innerHTML = `<div class="alert-box">${esc(err.message)}</div>`;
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
              <button type="button" class="btn btn--outline btn--sm" id="btn-dup-rescan" style="margin-top:10px;">Erneut prüfen</button>
            </div>
          `;
          $('#btn-dup-rescan', body)?.addEventListener('click', loadAndRender);
          return;
        }

        body.innerHTML = `
          <div class="dup-toolbar">
            <span class="meta-label">${esc(countLabel)}</span>
            <button type="button" class="btn btn--outline btn--sm" id="btn-dup-rescan">Neu prüfen</button>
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
                  <span class="meta-label">Dateien, Regale, Zitate &amp; Lesestatus werden beim Zusammenführen übernommen.</span>
                  <button type="button" class="btn btn--outline btn--sm" data-dup-dismiss-a="${esc(p.book_a.id)}" data-dup-dismiss-b="${esc(p.book_b.id)}">
                    Kein Duplikat
                  </button>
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

  return {
    openSurpriseModal,
    openPublicDropsModal,
    renderPublicDropsManager,
    openDuplicatesModal,
  };
}
