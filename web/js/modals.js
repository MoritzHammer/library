// Extracted feature modals (Paket 8 refactor):
// - Surprise Me random book picker (Paket 6)
// - Send to E-Reader & E-Reader Drop-Box / KOReader Plugin Manager (Paket 2)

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
}) {
  const $ = (sel, root = document) => root.querySelector(sel);

  async function refreshOpenDeviceRequests() {
    try {
      const me = await api.me();
      state.me = me;
    } catch { /* ignore */ }
  }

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

  function openSendToDeviceModal(book) {
    openModal(`An E-Reader senden: ${book.title}`, (body) => {
      body.innerHTML = '<div class="empty-state"><p>Lade E-Reader …</p></div>';
      let selectedFileId = book.files[0]?.id || null;

      async function loadAndRender() {
        let devices = [];
        try {
          devices = await api.listDevices();
        } catch (err) {
          body.innerHTML = `<div class="alert-box">${esc(err.message)}</div>`;
          return;
        }

        body.innerHTML = `
          ${book.files.length > 1 ? `
            <div class="field" style="margin-bottom:14px;">
              <label for="send-file-select">Datei</label>
              <select id="send-file-select" class="select">
                ${book.files.map((f) => `<option value="${esc(f.id)}" ${f.id === selectedFileId ? 'selected' : ''}>${esc(f.original_name)} (${esc(f.format.toUpperCase())} · ${fmtSize(f.file_size)})</option>`).join('')}
              </select>
            </div>
          ` : ''}

          ${devices.length ? `
            <div class="file-list" style="margin-bottom:16px;">
              ${devices.map(({ device, items }) => `
                <div class="file-row">
                  <div class="file-row-info">
                    <span class="file-row-name">${esc(device.name)}</span>
                    <span class="meta-label">${device.kind === 'own' ? 'Eigenes Gerät' : 'Drop-Box'} · ${items.length} bereit</span>
                  </div>
                  <div class="file-row-actions">
                    <button type="button" class="btn btn--primary btn--sm" data-send-dev="${esc(device.id)}">Senden</button>
                  </div>
                </div>
              `).join('')}
            </div>
          ` : `
            <p class="meta-label" style="margin-bottom:12px;">Noch kein E-Reader eingerichtet.</p>
          `}

          <form id="quick-dev-form" class="panel" style="display:flex;flex-wrap:wrap;gap:10px;align-items:flex-end;">
            <div class="field" style="flex:1 1 180px;">
              <label for="quick-dev-name">Neuer E-Reader</label>
              <input type="text" id="quick-dev-name" class="input" maxlength="60" placeholder="z. B. Mein Kobo" required />
            </div>
            <div class="field" style="flex:0 0 160px;">
              <label for="quick-dev-kind">Typ</label>
              <select id="quick-dev-kind" class="select">
                <option value="own">Eigenes Gerät</option>
                <option value="external">Fremdgerät (Drop-Box)</option>
              </select>
            </div>
            <button type="submit" class="btn btn--outline btn--sm">Anlegen &amp; senden</button>
          </form>

          <div class="form-actions" style="margin-top:12px;">
            <button type="button" class="btn btn--outline btn--sm" id="btn-open-all-devices">E-Reader verwalten</button>
          </div>
        `;

        $('#send-file-select', body)?.addEventListener('change', (e) => {
          selectedFileId = e.target.value;
        });

        body.querySelectorAll('[data-send-dev]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            btn.disabled = true;
            try {
              await api.sendBookToDevice(btn.dataset.sendDev, {
                book_id: book.id,
                file_id: selectedFileId,
              });
              toast('Für E-Reader bereitgestellt.', 'ok');
              closeModal();
            } catch (err) {
              toast(err.message, 'error');
              btn.disabled = false;
            }
          });
        });

        $('#quick-dev-form', body)?.addEventListener('submit', async (e) => {
          e.preventDefault();
          const name = $('#quick-dev-name', body).value.trim();
          const kind = $('#quick-dev-kind', body).value;
          if (!name) return;
          try {
            const created = await api.createDevice({ name, kind, allow_library: kind === 'own' });
            await api.sendBookToDevice(created.device.id, {
              book_id: book.id,
              file_id: selectedFileId,
            });
            toast(`„${name}“ angelegt und bereitgestellt.`, 'ok');
            closeModal();
          } catch (err) {
            toast(err.message, 'error');
          }
        });

        $('#btn-open-all-devices', body)?.addEventListener('click', () => openDevicesModal());
      }

      loadAndRender();
    });
  }

  function openDevicesModal() {
    openModal('E-Reader & KOReader Plugin', (body) => {
      body.innerHTML = '<div class="empty-state"><p>Lade E-Reader …</p></div>';

      async function loadAndRender() {
        let devices = [];
        try {
          devices = await api.listDevices();
        } catch (err) {
          body.innerHTML = `<div class="alert-box">${esc(err.message)}</div>`;
          return;
        }

        const openReqs = devices.flatMap(({ device, requests }) =>
          requests.filter((r) => r.status === 'open').map((r) => ({ ...r, deviceName: device.name, deviceId: device.id })),
        );

        body.innerHTML = `
          <section class="panel" style="margin-bottom:14px;">
            <div class="panel-head">
              <h3 class="shelf-title">Gerät anlegen</h3>
              <span class="meta-label">Drop-Box getrennt von Bibliothek</span>
            </div>
            <form id="create-device-form" style="display:flex;flex-wrap:wrap;gap:10px;align-items:flex-end;">
              <div class="field" style="flex:1 1 180px;">
                <label for="new-dev-name">Name</label>
                <input type="text" id="new-dev-name" class="input" maxlength="60" placeholder="z. B. Mamas Kobo" required />
              </div>
              <div class="field" style="flex:0 0 180px;">
                <label for="new-dev-kind">Typ</label>
                <select id="new-dev-kind" class="select">
                  <option value="external">Fremdgerät (Drop-Box)</option>
                  <option value="own">Eigenes Gerät</option>
                </select>
              </div>
              <button type="submit" class="btn btn--primary btn--sm">+ Anlegen</button>
            </form>
          </section>

          ${openReqs.length ? `
            <section class="panel" style="margin-bottom:14px;border-left:4px solid var(--red);">
              <div class="panel-head">
                <h3 class="shelf-title">Buchanfragen</h3>
                <span class="meta-label">${openReqs.length} offen</span>
              </div>
              <div class="file-list">
                ${openReqs.map((r) => `
                  <div class="file-row">
                    <div class="file-row-info">
                      <span class="file-row-name">${esc(r.title)}${r.author ? ` · ${esc(r.author)}` : ''}</span>
                      <span class="meta-label">${esc(r.deviceName)}${r.note ? ` · „${esc(r.note)}“` : ''}</span>
                    </div>
                    <div class="file-row-actions">
                      <label class="btn btn--primary btn--sm" for="fulfill-req-${esc(r.id)}">EPUB liefern</label>
                      <input type="file" id="fulfill-req-${esc(r.id)}" data-fulfill-req="${esc(r.id)}" data-fulfill-dev="${esc(r.deviceId)}" data-fulfill-title="${esc(r.title)}" data-fulfill-author="${esc(r.author || '')}" accept=".epub,.mobi,.azw3" hidden />
                      <button type="button" class="btn btn--outline btn--sm" data-dismiss-req="${esc(r.id)}">Erledigt</button>
                    </div>
                  </div>
                `).join('')}
              </div>
            </section>
          ` : ''}

          ${devices.length ? devices.map(({ device, opds_path, items, requests }) => {
            const fullOpds = `${location.origin}${opds_path}`;
            const agoIso = (iso) => {
              if (!iso) return null;
              const ts = Math.floor(Date.parse(iso) / 1000);
              if (Number.isNaN(ts)) return null;
              const diff = Math.max(0, Math.floor(Date.now() / 1000) - ts);
              if (diff < 60) return 'gerade eben';
              const m = Math.floor(diff / 60);
              if (m < 60) return `vor ${m} Min.`;
              const h = Math.floor(m / 60);
              if (h < 48) return `vor ${h} Std.`;
              return `vor ${Math.floor(h / 24)} T.`;
            };
            const opdsAgo = agoIso(device.last_opds_at);
            const plugAgo = agoIso(device.last_plugin_at);
            return `
              <section class="panel" style="margin-bottom:14px;">
                <div class="panel-head">
                  <div>
                    <h3 class="shelf-title">${esc(device.name)}</h3>
                    <div class="continent-chips" style="margin-top:4px;">
                      <span class="conn-pill ${opdsAgo ? 'conn-pill--ok' : ''}"><span class="conn-dot"></span>OPDS: ${opdsAgo ? esc(opdsAgo) : 'nicht verbunden'}</span>
                      <span class="conn-pill ${plugAgo ? 'conn-pill--ok' : ''}"><span class="conn-dot"></span>Plugin: ${plugAgo ? esc(plugAgo) : 'nicht verbunden'}</span>
                      <span class="conn-pill">${device.kind === 'own' ? '2-Wege · Regal Kindle' : 'Drop-Box isoliert'}</span>
                    </div>
                  </div>
                  <div style="display:flex;gap:8px;align-items:center;">
                    <a class="btn btn--primary btn--sm" href="${api.kopluginZipUrl(device.id)}" download="bibliothek.koplugin.zip">Plugin (.zip)</a>
                    <button type="button" class="icon-btn" data-del-dev="${esc(device.id)}" aria-label="Gerät löschen">✕</button>
                  </div>
                </div>

                <div class="file-row" style="margin-bottom:10px;">
                  <span class="meta-label">OPDS</span>
                  <code class="file-row-name">${esc(fullOpds)}</code>
                  <button type="button" class="btn btn--outline btn--sm" data-copy-opds="${esc(fullOpds)}">Kopieren</button>
                </div>

                <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:10px;">
                  <label class="btn btn--outline btn--sm" for="dev-upload-${esc(device.id)}">+ Drop-Box Upload</label>
                  <input type="file" id="dev-upload-${esc(device.id)}" data-dev-upload="${esc(device.id)}" accept=".epub,.mobi,.azw3" hidden />
                  <span class="meta-label">ohne Bibliothekseintrag</span>
                </div>

                ${items.length ? `
                  <div class="file-list">
                    ${items.map((it) => `
                      <div class="file-row">
                        <div class="file-row-info">
                          <span class="file-row-name">${esc(it.title)}${it.author ? ` · ${esc(it.author)}` : ''}</span>
                          <span class="meta-label">${esc(it.format.toUpperCase())} · ${fmtSize(it.file_size)} · ${it.downloaded_at ? 'Geladen' : 'Bereit'}</span>
                        </div>
                        <div class="file-row-actions">
                          <button type="button" class="icon-btn" data-del-item="${esc(it.id)}" data-del-item-dev="${esc(device.id)}" aria-label="Entfernen">✕</button>
                        </div>
                      </div>
                    `).join('')}
                  </div>
                ` : '<p class="meta-label">Keine Bücher bereitgestellt.</p>'}

                ${requests.filter((r) => r.status !== 'open').length ? `
                  <details style="margin-top:10px;">
                    <summary class="meta-label" style="cursor:pointer;">Erledigt (${requests.filter((r) => r.status !== 'open').length})</summary>
                    <div class="file-list" style="margin-top:8px;">
                      ${requests.filter((r) => r.status !== 'open').map((r) => `
                        <div class="file-row">
                          <div class="file-row-info">
                            <span class="file-row-name">${esc(r.title)}</span>
                            <span class="meta-label">${r.status === 'fulfilled' ? 'Geliefert' : 'Erledigt'}</span>
                          </div>
                          <button type="button" class="icon-btn" data-del-req="${esc(r.id)}" aria-label="Löschen">✕</button>
                        </div>
                      `).join('')}
                    </div>
                  </details>
                ` : ''}
              </section>
            `;
          }).join('') : `
            <div class="empty-state">
              <p class="meta-label">Noch keine E-Reader angelegt.</p>
            </div>
          `}
        `;

        $('#create-device-form', body)?.addEventListener('submit', async (e) => {
          e.preventDefault();
          const name = $('#new-dev-name', body).value.trim();
          const kind = $('#new-dev-kind', body).value;
          if (!name) return;
          try {
            await api.createDevice({ name, kind, allow_library: kind === 'own' });
            toast(`Gerät „${name}“ angelegt.`, 'ok');
            await loadAndRender();
          } catch (err) {
            toast(err.message, 'error');
          }
        });

        body.querySelectorAll('[data-copy-opds]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            try {
              await navigator.clipboard.writeText(btn.dataset.copyOpds);
              toast('OPDS-URL kopiert.', 'ok');
            } catch {
              toast(btn.dataset.copyOpds);
            }
          });
        });

        body.querySelectorAll('[data-dev-upload]').forEach((inp) => {
          inp.addEventListener('change', async (e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            toast(`Lade „${file.name}“ …`);
            try {
              await api.uploadDeviceBook(inp.dataset.devUpload, file);
              toast('In Drop-Box bereitgestellt.', 'ok');
              await loadAndRender();
            } catch (err) {
              toast(err.message, 'error');
            }
          });
        });

        body.querySelectorAll('[data-fulfill-req]').forEach((inp) => {
          inp.addEventListener('change', async (e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            toast(`Liefere „${inp.dataset.fulfillTitle}“ …`);
            try {
              await api.uploadDeviceBook(inp.dataset.fulfillDev, file, {
                title: inp.dataset.fulfillTitle,
                author: inp.dataset.fulfillAuthor,
                request_id: inp.dataset.fulfillReq,
              });
              toast('Anfrage erfüllt.', 'ok');
              await refreshOpenDeviceRequests();
              await loadAndRender();
            } catch (err) {
              toast(err.message, 'error');
            }
          });
        });

        body.querySelectorAll('[data-dismiss-req]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            try {
              await api.updateDeviceRequest(btn.dataset.dismissReq, 'dismissed');
              await refreshOpenDeviceRequests();
              await loadAndRender();
            } catch (err) {
              toast(err.message, 'error');
            }
          });
        });

        body.querySelectorAll('[data-del-req]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            try {
              await api.deleteDeviceRequest(btn.dataset.delReq);
              await loadAndRender();
            } catch (err) {
              toast(err.message, 'error');
            }
          });
        });

        body.querySelectorAll('[data-del-item]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            try {
              await api.deleteDeviceItem(btn.dataset.delItemDev, btn.dataset.delItem);
              await loadAndRender();
            } catch (err) {
              toast(err.message, 'error');
            }
          });
        });

        body.querySelectorAll('[data-del-dev]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            if (!confirm('E-Reader-Profil inkl. Drop-Box-Dateien löschen?')) return;
            try {
              await api.deleteDevice(btn.dataset.delDev);
              toast('E-Reader entfernt.', 'ok');
              await refreshOpenDeviceRequests();
              await loadAndRender();
            } catch (err) {
              toast(err.message, 'error');
            }
          });
        });
      }

      loadAndRender();
    });
  }

  return {
    openSurpriseModal,
    openSendToDeviceModal,
    openDevicesModal,
  };
}
