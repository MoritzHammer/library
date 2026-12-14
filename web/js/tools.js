// Tools & Settings modal (profile, circle sharing, OPDS/KOSync, nightly jobs, maintenance, CSV/JSON import & export).

import { api } from './api.js';
import { $, esc, fmtRelativeAgo, openModal, toast } from './ui.js';

export function createToolsModule({
  state,
  refreshLibrary,
  renderOverview,
  renderPublicDropsManager,
  renderJobsBackupPanel,
  renderAnnasStatusPanel,
  openDuplicatesModal,
  openQualityInboxModal,
  openImportManualModal,
}) {
  function openToolsModal(opts = {}) {
    const focusCircle = Boolean(opts && opts.focusCircle);
    openModal('Tools & Einstellungen', (body) => {
      const syncToken = state.me?.sync_token || '';
      const opdsUrl = syncToken
        ? `${location.origin}/opds/u/${encodeURIComponent(syncToken)}`
        : `${location.origin}/opds`;
      const koUrl = `${location.origin}/koreader`;
      const pubUrl = `${location.origin}/u/${encodeURIComponent(state.me?.username || '')}`;
      const hasOpenReqs = Boolean(state.me?.is_admin && (state.me?.open_public_requests || 0) > 0);
      const missingCovers = state.books.filter((b) => !b.has_cover).length;

      body.innerHTML = `
        <div class="tools-accordion">
          ${state.me?.is_admin ? `
            <details class="tools-section" id="tools-sec-drops">
              <summary class="tools-section-head">
                <span class="tools-section-title"><span class="tools-section-ico" aria-hidden="true"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/></svg></span>Öffentliche E-Book-Ablage &amp; Anfragen</span>
                <span class="tools-section-meta">
                  ${hasOpenReqs ? `<span class="badge badge--abandoned">${state.me.open_public_requests} offen</span>` : 'Admin · .mobi &amp; ZIP'}
                </span>
              </summary>
              <div class="tools-section-body" id="tools-public-drops-body"></div>
            </details>
          ` : ''}

          <details class="tools-section" id="tools-sec-jobs">
            <summary class="tools-section-head">
              <span class="tools-section-title"><span class="tools-section-ico" aria-hidden="true"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/></svg></span>Nacht-Jobs, EPUB-&gt;MOBI &amp; SQLite-Backups</span>
              <span class="tools-section-meta">Zeitplan · Konverter · Queue · Backups</span>
            </summary>
            <div class="tools-section-body" id="tools-jobs-body"></div>
          </details>

          ${(state.me?.features?.annas_search || state.me?.features?.annas_legacy_config) ? `
            <details class="tools-section" id="tools-sec-annas">
              <summary class="tools-section-head">
                <span class="tools-section-title"><span class="tools-section-ico" aria-hidden="true"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><line x1="3" y1="12" x2="21" y2="12"/><path d="M12 3a14 14 0 0 1 0 18"/><path d="M12 3a14 14 0 0 0 0 18"/></svg></span>Anna's Archive API &amp; Mirrors</span>
                <span class="tools-section-meta">${!state.me?.features?.annas_search ? 'Deaktiviert (Hinweis)' : (state.me?.features?.annas_download ? 'Member-Key aktiv' : 'Live-Mirrors')}</span>
              </summary>
              <div class="tools-section-body" id="tools-annas-body"></div>
            </details>
          ` : ''}

          <details class="tools-section" id="tools-sec-profile" ${focusCircle ? 'open' : ''}>
            <summary class="tools-section-head">
              <span class="tools-section-title"><span class="tools-section-ico" aria-hidden="true"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg></span>Profil &amp; Öffentliche Ansicht</span>
              <span class="tools-section-meta">${state.me?.active_users || 1} User · Freigaben</span>
            </summary>
            <div class="tools-section-body">
              <div class="file-row" style="margin-bottom:12px;">
                <code class="file-row-name">${esc(pubUrl)}</code>
                <div class="file-row-actions">
                  <button type="button" class="btn btn--outline btn--sm" id="btn-copy-pub" title="Öffentliche Bibliotheks-Adresse kopieren">Kopieren</button>
                  <a href="${esc(pubUrl)}" class="btn btn--outline btn--sm" aria-label="Öffentliche Ansicht öffnen" title="Öffentliche Ansicht öffnen"><span aria-hidden="true">↗</span></a>
                </div>
              </div>
              <form id="profile-settings-form" style="display:flex;flex-direction:column;gap:10px;">
                <div class="field">
                  <label for="prof-display-name">Anzeigename</label>
                  <input type="text" id="prof-display-name" class="input" maxlength="60" value="${esc(state.me?.display_name || '')}" placeholder="${esc(state.me?.username || '')}" />
                </div>
                <div class="tools-check-row">
                  <label class="checkbox-row">
                    <input type="checkbox" id="prof-public" ${state.me?.public_profile !== false ? 'checked' : ''} />
                    <span>Bibliothek öffentlich</span>
                  </label>
                  <label class="checkbox-row">
                    <input type="checkbox" id="prof-public-wishlist" ${state.me?.public_wishlist !== false ? 'checked' : ''} />
                    <span>Wunschliste öffentlich</span>
                  </label>
                  <label class="checkbox-row">
                    <input type="checkbox" id="prof-suggestions" ${state.me?.accept_suggestions !== false ? 'checked' : ''} />
                    <span>Buchvorschläge erlauben</span>
                  </label>
                </div>
                <p class="meta-label" id="prof-visibility-summary" style="margin-top:-2px;"></p>
                <div class="form-actions" style="justify-content:flex-start;">
                  <button type="submit" class="btn btn--primary btn--sm" title="Profileinstellungen speichern">Speichern</button>
                  <button type="button" class="btn btn--outline btn--sm" id="btn-clear-wl-res" title="Alle anonymen Wunschlisten-Reservierungen zurücksetzen">Reservierungen leeren</button>
                </div>
              </form>
              ${state.me?.auth_mode && state.me.auth_mode !== 'none' ? `
                <hr style="border:0;border-top:1px solid var(--border);margin:16px 0;" />
                <h4 class="shelf-title" style="font-size:15px;margin-bottom:8px;">Internes Sharing (Kreis)</h4>
                <form id="circle-settings-form" style="display:flex;flex-direction:column;gap:10px;">
                  <div class="field">
                    <label for="circle-catalog-mode">Katalog-Freigabe</label>
                    <select id="circle-catalog-mode" class="select" style="width:100%;">
                      <option value="private">Aus (Katalog privat)</option>
                      <option value="metadata">Nur Metadaten (Übernahme auf Anfrage)</option>
                      <option value="direct_clone">Metadaten + E-Book-Direktübernahme</option>
                    </select>
                  </div>
                  <div class="tools-check-row">
                    <label class="checkbox-row">
                      <input type="checkbox" id="circle-share-status" />
                      <span>Lesestatus &amp; Fortschritt teilen</span>
                    </label>
                    <label class="checkbox-row">
                      <input type="checkbox" id="circle-share-ratings" />
                      <span>Bewertungen &amp; Notizen teilen</span>
                    </label>
                    <label class="checkbox-row">
                      <input type="checkbox" id="circle-share-quotes" />
                      <span>Geteilte Zitate im Kreis anzeigen</span>
                    </label>
                    <label class="checkbox-row">
                      <input type="checkbox" id="circle-share-wishlist" />
                      <span>Wunschliste im Kreis anzeigen</span>
                    </label>
                  </div>
                  <div class="form-actions" style="justify-content:flex-start;">
                    <button type="submit" class="btn btn--primary btn--sm" title="Kreis-Freigaben speichern">Kreis-Einstellungen speichern</button>
                  </div>
                </form>
              ` : ''}
            </div>
          </details>

          <details class="tools-section" id="tools-sec-sync">
            <summary class="tools-section-head">
              <span class="tools-section-title"><span class="tools-section-ico" aria-hidden="true"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10"/><path d="M20.49 15a9 9 0 0 1-14.85 3.36L1 14"/></svg></span>E-Reader Sync (OPDS &amp; KOReader KOSync)</span>
              <span class="tools-section-meta">OPDS 1.2 · Fortschritt</span>
            </summary>
            <div class="tools-section-body tools-two-col">
              <div class="tools-subcard">
                <div class="panel-head" style="margin-bottom:10px;">
                  <h4 class="shelf-title" style="font-size:15px;">OPDS 1.2 Katalog</h4>
                  <div style="display:flex;gap:6px;align-items:center;">
                    <span class="conn-pill" id="tools-opds-status"><span class="conn-dot" aria-hidden="true"></span>Prüfe …</span>
                    <button type="button" class="btn btn--outline btn--sm" id="btn-refresh-sync-status" aria-label="Verbindungsstatus aktualisieren" title="Verbindungsstatus aktualisieren"><span aria-hidden="true">↻</span></button>
                  </div>
                </div>
                <div class="file-row" style="margin-bottom:10px;">
                  <code class="file-row-name" id="tools-opds-url">${esc(opdsUrl)}</code>
                  <div class="file-row-actions">
                    <button type="button" class="btn btn--outline btn--sm" id="btn-copy-opds" title="OPDS-Katalog-Adresse kopieren">Kopieren</button>
                    <a href="${esc(opdsUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn--outline btn--sm" id="link-open-opds" aria-label="OPDS-Katalog im neuen Tab öffnen" title="OPDS-Katalog im neuen Tab öffnen"><span aria-hidden="true">↗</span></a>
                  </div>
                </div>
                <button type="button" class="btn btn--outline btn--sm" id="btn-rotate-sync-token" title="Neuen Sync-Token für OPDS und KOReader erzeugen">Token erneuern</button>
              </div>

              <div class="tools-subcard">
                <div class="panel-head" style="margin-bottom:10px;">
                  <h4 class="shelf-title" style="font-size:15px;">KOReader Sync (KOSync)</h4>
                  <span class="conn-pill" id="tools-ko-status"><span class="conn-dot" aria-hidden="true"></span>Prüfe …</span>
                </div>
                <div class="file-row" style="margin-bottom:8px;">
                  <span class="meta-label">Server</span>
                  <code class="file-row-name">${esc(koUrl)}</code>
                  <button type="button" class="btn btn--outline btn--sm" id="btn-copy-ko" title="KOReader-Sync-URL kopieren">Kopieren</button>
                </div>
                <div class="file-row">
                  <span class="meta-label">Key</span>
                  <code class="file-row-name" id="tools-ko-key">${esc(state.me?.username || '')} · ${esc(syncToken || '–')}</code>
                  <button type="button" class="btn btn--outline btn--sm" id="btn-copy-ko-key" title="Persönlichen Sync-Key kopieren">Kopieren</button>
                </div>
                <div class="continent-chips" id="tools-ko-devices" style="margin-top:10px;" hidden></div>
                <div class="ko-plugin-box" style="margin-top:12px;padding-top:10px;border-top:1px solid var(--line);">
                  <div class="panel-head" style="margin-bottom:6px;">
                    <strong style="font-size:13px;">KOReader Markierungen automatisch syncen</strong>
                    <a href="${esc(api.koreaderPluginZipUrl())}" download="library-highlights.koplugin.zip" class="btn btn--primary btn--sm" title="KOReader-Plugin als ZIP herunterladen">Plugin (.zip)</a>
                  </div>
                  <p class="meta-label" style="margin:0;line-height:1.45;">
                    ZIP entpacken, Ordner <code>library-highlights.koplugin</code> nach <code>koreader/plugins/</code> kopieren und KOReader neu starten. Nutzt automatisch deine KOSync-Verbindung.
                  </p>
                </div>
              </div>
            </div>
          </details>

          <details class="tools-section" id="tools-sec-maint">
            <summary class="tools-section-head">
              <span class="tools-section-title"><span class="tools-section-ico" aria-hidden="true"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/></svg></span>Bibliothek &amp; Wartung</span>
              <span class="tools-section-meta" id="tools-maint-meta">Duplikate · Qualität · ${missingCovers} ohne Cover · Inbox</span>
            </summary>
            <div class="tools-section-body tools-two-col">
              <div class="tools-subcard">
                <div class="panel-head" style="margin-bottom:8px;">
                  <h4 class="shelf-title" style="font-size:15px;">Duplikate erkennen</h4>
                </div>
                <p class="meta-label" style="margin:0 0 10px;">Lockerer Titel-Vergleich mit „Kein Duplikat“ &amp; Zusammenführen.</p>
                <button type="button" class="btn btn--primary btn--sm" id="btn-tools-duplicates" title="Mögliche doppelte Bücher suchen und zusammenführen">Duplikate erkennen</button>
              </div>

              <div class="tools-subcard">
                <div class="panel-head" style="margin-bottom:8px;">
                  <h4 class="shelf-title" style="font-size:15px;">Metadaten-Qualität</h4>
                  <span class="meta-label" id="tools-quality-count">Prüfe …</span>
                </div>
                <p class="meta-label" style="margin:0 0 10px;">Platzhalter, Autoren-Varianten, Seitenzahlen &amp; Reihenkonflikte prüfen.</p>
                <button type="button" class="btn btn--primary btn--sm" id="btn-tools-quality" title="Metadaten-Qualitätsinbox öffnen">Metadaten-Qualität (<span id="tools-quality-btn-count">…</span>)</button>
              </div>

              <div class="tools-subcard">
                <div class="panel-head" style="margin-bottom:8px;">
                  <h4 class="shelf-title" style="font-size:15px;">Cover nachladen</h4>
                  <span class="meta-label">${missingCovers} offen</span>
                </div>
                <button type="button" class="btn btn--primary btn--sm" id="btn-backfill-covers" title="Fehlende oder defekte Buchcover prüfen und nachladen">Prüfen &amp; nachladen</button>
                <div id="backfill-result" style="margin-top:10px;"></div>
              </div>

              <div class="tools-subcard">
                <div class="panel-head" style="margin-bottom:8px;">
                  <h4 class="shelf-title" style="font-size:15px;">BookDrop / Inbox</h4>
                  <span class="meta-label">${state.me?.features?.inbox_watch ? 'Auto' : 'Manuell'}</span>
                </div>
                <button type="button" class="btn btn--primary btn--sm" id="btn-scan-inbox" title="BookDrop-/Inbox-Ordner nach neuen E-Books durchsuchen">Inbox scannen</button>
                <div id="inbox-result" style="margin-top:10px;"></div>
              </div>
            </div>
          </details>

          <details class="tools-section" id="tools-sec-transfer">
            <summary class="tools-section-head">
              <span class="tools-section-title"><span class="tools-section-ico" aria-hidden="true"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 14 8 18 12 14"/><line x1="8" y1="6" x2="8" y2="18"/><polyline points="12 10 16 6 20 10"/><line x1="16" y1="6" x2="16" y2="18"/></svg></span>Import &amp; Export</span>
              <span class="tools-section-meta">BookBuddy+ · Goodreads · CSV · JSON</span>
            </summary>
            <div class="tools-section-body tools-two-col">
              <div class="tools-subcard">
                <div class="panel-head" style="margin-bottom:10px;">
                  <h4 class="shelf-title" style="font-size:15px;">CSV-Import</h4>
                  <span class="meta-label">BookBuddy+ / Goodreads</span>
                </div>
                <form id="gr-form" style="display:flex;flex-wrap:wrap;gap:10px;align-items:flex-end;">
                  <div class="field" style="flex:1 1 200px;">
                    <label for="gr-file">CSV-Datei (BookBuddy+ / Goodreads)</label>
                    <input type="file" id="gr-file" accept=".csv,text/csv" class="input" required />
                  </div>
                  <button type="submit" class="btn btn--primary btn--sm" title="Ausgewählte CSV-Datei importieren">Importieren</button>
                  <div class="csv-phys-rule">
                    <label class="checkbox-row" style="margin:0;">
                      <input type="checkbox" id="gr-phys-unless" />
                      <span>Alle außer Tag/Regal als physisch markieren:</span>
                    </label>
                    <label for="gr-phys-tag" style="position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap;">Ausgenommenes Tag oder Regal</label>
                    <input type="text" id="gr-phys-tag" class="input input--sm" value="Kindle" placeholder="z. B. Kindle" aria-label="Ausgenommenes Tag oder Regal" />
                  </div>
                  <label class="checkbox-row" style="margin:0;flex:1 1 100%;">
                    <input type="checkbox" id="gr-only-existing" />
                    <span>Nur vorhandene Bücher aktualisieren (nicht gefundene am Ende manuell hinzufügen)</span>
                  </label>
                </form>
                <div id="gr-result" style="margin-top:10px;"></div>
              </div>

              <div class="tools-subcard">
                <div class="panel-head" style="margin-bottom:10px;">
                  <h4 class="shelf-title" style="font-size:15px;">Export</h4>
                </div>
                <p class="meta-label" style="margin:0 0 10px;">Vollständiger Datenexport deiner Bibliothek.</p>
                <div style="display:flex;flex-wrap:wrap;gap:8px;">
                  <a href="/api/export/bookbuddy.csv" class="btn btn--primary btn--sm" title="Bibliothek als BookBuddy+ CSV exportieren">BookBuddy+ CSV</a>
                  <a href="/api/export/csv" class="btn btn--outline btn--sm" title="Bibliothek als Standard-CSV exportieren">CSV</a>
                  <a href="/api/export/json" download="bibliothek-export.json" class="btn btn--outline btn--sm" title="Bibliothek als JSON-Datei herunterladen">JSON</a>
                </div>
              </div>
            </div>
          </details>
        </div>
        <div class="tools-logout-row" style="margin-top:16px;padding-top:14px;border-top:1px solid var(--line);display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
          <span class="meta-label">Angemeldet als <strong>${esc(state.me?.display_name || state.me?.username || '')}</strong></span>
          <button type="button" class="btn btn--danger btn--sm" id="btn-tools-logout" title="Von der aktuellen Sitzung abmelden">Abmelden</button>
        </div>
      `;

      function syncVisibilitySummary() {
        const el = $('#prof-visibility-summary', body);
        if (!el) return;
        const libPub = $('#prof-public', body).checked;
        const wlPub = $('#prof-public-wishlist', body).checked;
        const sugPub = $('#prof-suggestions', body).checked;
        el.textContent = `Aktuelle Sichtbarkeit: Bibliothek ${libPub ? 'Öffentlich' : 'Privat'} · Wunschliste ${wlPub ? 'Öffentlich' : 'Privat'} · Buchvorschläge ${sugPub ? 'Aktiv' : 'Aus'}`;
      }

      const adminDropsHost = $('#tools-public-drops-body', body);
      if (adminDropsHost && state.me?.is_admin) {
        let dropsLoaded = false;
        const loadDrops = () => {
          if (dropsLoaded) return;
          dropsLoaded = true;
          renderPublicDropsManager(adminDropsHost);
        };
        if (hasOpenReqs) loadDrops();
        $('#tools-sec-drops', body)?.addEventListener('toggle', (e) => {
          if (e.currentTarget.open) loadDrops();
        });
      }

      const jobsHost = $('#tools-jobs-body', body);
      if (jobsHost) renderJobsBackupPanel(jobsHost);

      const annasHost = $('#tools-annas-body', body);
      if (annasHost) {
        let annasLoaded = false;
        $('#tools-sec-annas', body)?.addEventListener('toggle', (e) => {
          if (e.currentTarget.open && !annasLoaded) {
            annasLoaded = true;
            renderAnnasStatusPanel(annasHost);
          }
        });
      }

      $('#btn-tools-duplicates', body)?.addEventListener('click', () => openDuplicatesModal());

      function updateQualityCount(count) {
        if (!document.body.contains(body)) return;
        const n = Number.isFinite(count) ? count : null;
        const labelEl = $('#tools-quality-count', body);
        const btnCountEl = $('#tools-quality-btn-count', body);
        const metaEl = $('#tools-maint-meta', body);
        if (labelEl) labelEl.textContent = n == null ? 'Abruf fehlgeschlagen' : `${n} offen`;
        if (btnCountEl) btnCountEl.textContent = n == null ? '?' : String(n);
        if (metaEl && n != null) {
          metaEl.textContent = `Duplikate · ${n} Qualität · ${missingCovers} ohne Cover · Inbox`;
        }
      }

      api.qualityIssues()
        .then((list) => updateQualityCount(Array.isArray(list) ? list.length : 0))
        .catch(() => updateQualityCount(null));

      $('#btn-tools-quality', body)?.addEventListener('click', () => {
        if (typeof openQualityInboxModal === 'function') {
          openQualityInboxModal({ onCountChange: updateQualityCount });
        }
      });

      syncVisibilitySummary();

      function fmtIsoAgo(iso) {
        if (!iso) return '';
        const ts = Math.floor(Date.parse(iso) / 1000);
        if (Number.isNaN(ts)) return '';
        return fmtRelativeAgo(ts);
      }

      function paintSyncStatus(meData) {
        const s = meData?.sync_status || {};
        const opdsEl = $('#tools-opds-status', body);
        const koEl = $('#tools-ko-status', body);
        const devWrap = $('#tools-ko-devices', body);
        if (opdsEl) {
          const ago = fmtIsoAgo(s.last_opds_at);
          opdsEl.className = `conn-pill ${s.opds_connected ? 'conn-pill--ok' : ''}`;
          opdsEl.innerHTML = s.opds_connected
            ? `<span class="conn-dot"></span>Verbunden · ${esc(s.last_opds_client || 'OPDS')}${ago ? ` (${esc(ago)})` : ''}`
            : '<span class="conn-dot"></span>Noch nicht verbunden';
        }
        if (koEl) {
          const ago = fmtIsoAgo(s.last_kosync_at);
          koEl.className = `conn-pill ${s.kosync_connected ? 'conn-pill--ok' : ''}`;
          koEl.innerHTML = s.kosync_connected
            ? `<span class="conn-dot"></span>Verbunden · ${esc(s.last_kosync_device || 'KOReader')}${ago ? ` (${esc(ago)})` : ''}`
            : '<span class="conn-dot"></span>Noch nicht verbunden';
        }
        if (devWrap) {
          const devs = s.kosync_devices || [];
          if (devs.length) {
            devWrap.hidden = false;
            devWrap.innerHTML = devs.map((d) => `
              <span class="continent-chip">
                <strong>${esc(d.device)}</strong>
                <span class="meta-label">${esc(fmtRelativeAgo(d.last_ts))}</span>
              </span>
            `).join('');
          } else {
            devWrap.hidden = true;
          }
        }
      }

      async function refreshSyncStatus(showToast = false) {
        try {
          const fresh = await api.me();
          state.me = fresh;
          paintSyncStatus(fresh);
          if (showToast) toast('Verbindungsstatus aktualisiert.', 'ok');
        } catch {
          paintSyncStatus(state.me);
        }
      }
      paintSyncStatus(state.me);
      refreshSyncStatus(false);
      $('#btn-refresh-sync-status', body)?.addEventListener('click', () => refreshSyncStatus(true));

      ['#prof-public', '#prof-public-wishlist', '#prof-suggestions'].forEach((sel) => {
        $(sel, body)?.addEventListener('change', syncVisibilitySummary);
      });

      $('#btn-copy-pub', body).addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(pubUrl);
          toast('Öffentliche Bibliotheks-Adresse kopiert.', 'ok');
        } catch {
          toast(pubUrl);
        }
      });
      $('#btn-clear-wl-res', body)?.addEventListener('click', async () => {
        if (!confirm('Alle anonymen Geschenk-Reservierungen deiner öffentlichen Wunschliste zurücksetzen?')) return;
        try {
          await api.clearWishlistReservations();
          toast('Wunschlisten-Reservierungen wurden zurückgesetzt.', 'ok');
        } catch (err) {
          toast(err.message, 'error');
        }
      });

      $('#profile-settings-form', body).addEventListener('submit', async (e) => {
        e.preventDefault();
        const btn = e.target.querySelector('button[type="submit"]');
        if (btn) btn.disabled = true;
        try {
          const updated = await api.updateMySettings({
            display_name: $('#prof-display-name', body).value.trim() || null,
            public_profile: $('#prof-public', body).checked,
            public_wishlist: $('#prof-public-wishlist', body).checked,
            accept_suggestions: $('#prof-suggestions', body).checked,
          });
          if (state.me) {
            state.me.display_name = updated.display_name;
            state.me.public_profile = updated.public_profile;
            state.me.public_wishlist = updated.public_wishlist;
            state.me.accept_suggestions = updated.accept_suggestions;
          }
          const newLabel = updated.display_name || state.me?.username || '';
          const pill = $('#user-pill');
          if (pill) pill.textContent = newLabel;
          const pillMob = $('#user-pill-mob');
          if (pillMob) pillMob.textContent = newLabel;
          if (!location.hash || location.hash === '#/') renderOverview();
          toast('Öffentliche Profileinstellungen gespeichert.', 'ok');
        } catch (err) {
          toast(err.message, 'error');
        } finally {
          if (btn) btn.disabled = false;
        }
      });

      const circleForm = $('#circle-settings-form', body);
      if (circleForm) {
        if (focusCircle) {
          requestAnimationFrame(() => circleForm.scrollIntoView({ behavior: 'smooth', block: 'nearest' }));
        }
        api.circleSettings().then((s) => {
          if (!s) return;
          const modeEl = $('#circle-catalog-mode', body);
          if (modeEl) modeEl.value = s.catalog_mode || 'private';
          const stEl = $('#circle-share-status', body);
          if (stEl) stEl.checked = Boolean(s.share_reading_status);
          const rtEl = $('#circle-share-ratings', body);
          if (rtEl) rtEl.checked = Boolean(s.share_ratings);
          const qtEl = $('#circle-share-quotes', body);
          if (qtEl) qtEl.checked = Boolean(s.share_quotes);
          const wlEl = $('#circle-share-wishlist', body);
          if (wlEl) wlEl.checked = Boolean(s.share_wishlist);
        }).catch(() => {});

        circleForm.addEventListener('submit', async (e) => {
          e.preventDefault();
          const btn = e.target.querySelector('button[type="submit"]');
          if (btn) btn.disabled = true;
          try {
            const saved = await api.updateCircleSettings({
              catalog_mode: $('#circle-catalog-mode', body).value,
              share_reading_status: $('#circle-share-status', body).checked,
              share_ratings: $('#circle-share-ratings', body).checked,
              share_quotes: $('#circle-share-quotes', body).checked,
              share_wishlist: $('#circle-share-wishlist', body).checked,
            });
            toast('Kreis-Einstellungen gespeichert.', 'ok');
            if (typeof opts?.onCircleSettingsSaved === 'function') {
              opts.onCircleSettingsSaved(saved);
            }
          } catch (err) {
            toast(err.message, 'error');
          } finally {
            if (btn) btn.disabled = false;
          }
        });
      }

      $('#btn-backfill-covers', body)?.addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        btn.disabled = true;
        const out = $('#backfill-result', body);
        out.innerHTML = '<p class="meta-label">Prüfe bestehende Cover und starte Nachladen …</p>';
        try {
          const res = await api.backfillCovers();
          const cleanedTxt = res.cleaned_placeholders > 0
            ? `${res.cleaned_placeholders} Platzhalter-Cover entfernt · `
            : '';
          if (res.queued > 0) {
            out.innerHTML = `<p class="meta-label">${cleanedTxt}${res.queued} ${res.queued === 1 ? 'Buch wird' : 'Bücher werden'} im Hintergrund nachgeladen. Die Übersicht aktualisiert sich automatisch.</p>`;
            toast(`Cover-Suche für ${res.queued} Bücher gestartet.`, 'ok');
            setTimeout(async () => {
              try {
                await refreshLibrary();
                if (!location.hash || location.hash === '#/') renderOverview();
              } catch {}
            }, 5000);
          } else {
            out.innerHTML = '<p class="meta-label">Alle Bücher haben bereits gültige Cover.</p>';
          }
        } catch (err) {
          out.innerHTML = `<div class="alert-box">${esc(err.message)}</div>`;
          btn.disabled = false;
        }
      });

      $('#btn-copy-opds', body).addEventListener('click', async () => {
        const cur = $('#tools-opds-url', body)?.textContent || opdsUrl;
        try {
          await navigator.clipboard.writeText(cur);
          toast('OPDS-Adresse kopiert.', 'ok');
        } catch {
          toast(cur);
        }
      });

      $('#btn-copy-ko', body).addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(koUrl);
          toast('KOReader-Sync-URL kopiert.', 'ok');
        } catch {
          toast(koUrl);
        }
      });

      $('#btn-copy-ko-key', body)?.addEventListener('click', async () => {
        const tok = state.me?.sync_token || '';
        if (!tok) return;
        try {
          await navigator.clipboard.writeText(tok);
          toast('Persönlicher Sync-Key kopiert.', 'ok');
        } catch {
          toast(tok);
        }
      });

      $('#btn-rotate-sync-token', body)?.addEventListener('click', async (e) => {
        if (!confirm('Neuen Sync-Token generieren? Bestehende OPDS- und KOReader-Verbindungen dieses Accounts müssen dann aktualisiert werden.')) return;
        const btn = e.currentTarget;
        btn.disabled = true;
        try {
          const res = await api.rotateSyncToken();
          if (state.me && res?.sync_token) {
            state.me.sync_token = res.sync_token;
            const nextOpds = `${location.origin}/opds/u/${encodeURIComponent(res.sync_token)}`;
            const urlEl = $('#tools-opds-url', body);
            if (urlEl) urlEl.textContent = nextOpds;
            const linkEl = $('#link-open-opds', body);
            if (linkEl) linkEl.setAttribute('href', nextOpds);
            const keyEl = $('#tools-ko-key', body);
            if (keyEl) keyEl.textContent = `${state.me.username || ''} · ${res.sync_token}`;
          }
          toast('Neuer Sync-Token erstellt.', 'ok');
        } catch (err) {
          toast(err.message, 'error');
        } finally {
          btn.disabled = false;
        }
      });

      function cleanFilenameGuess(name) {
        return String(name || '')
          .split('/').pop()
          .replace(/\.[^.]+$/, '')
          .replace(/[_]+/g, ' ')
          .trim();
      }

      $('#btn-scan-inbox', body).addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        btn.disabled = true;
        try {
          const rep = await api.scanInbox();
          const failedList = rep.failed || [];
          const inboxEl = $('#inbox-result', body);
          inboxEl.innerHTML = `
            <p class="meta-label">Geprüft: ${rep.scanned} · Importiert: ${rep.imported} · Duplikate: ${rep.duplicates}${failedList.length ? ` · Fehler: ${failedList.length}` : ''}</p>
            ${failedList.length ? `<button type="button" class="btn btn--primary btn--sm" id="btn-inbox-manual" title="Nicht erkannte Inbox-Dateien manuell anlegen" style="margin-top:8px;">Nicht erkannte manuell hinzufügen (${failedList.length})</button>` : ''}
          `;
          if (failedList.length) {
            const fallbackItems = failedList.map((entry) => {
              const [fname, ...rest] = String(entry).split(':');
              return {
                source: fname.trim(),
                title: cleanFilenameGuess(fname),
                reason: rest.join(':').trim() || 'Import fehlgeschlagen',
              };
            });
            $('#btn-inbox-manual', inboxEl)?.addEventListener('click', () => {
              openImportManualModal(fallbackItems, 'Inbox: Bücher manuell hinzufügen');
            });
          }
          if (rep.imported > 0) {
            await refreshLibrary();
            if (!location.hash || location.hash === '#/') renderOverview();
            toast(`${rep.imported} Buch/Bücher aus der Inbox importiert.`, 'ok');
          }
        } catch (err) {
          toast(err.message, 'error');
        } finally {
          btn.disabled = false;
        }
      });

      $('#gr-form', body).addEventListener('submit', async (e) => {
        e.preventDefault();
        const f = $('#gr-file', body).files?.[0];
        if (!f) return;
        const physEnabled = Boolean($('#gr-phys-unless', body)?.checked);
        const physTag = ($('#gr-phys-tag', body)?.value || '').trim() || 'Kindle';
        const onlyExisting = Boolean($('#gr-only-existing', body)?.checked);
        const out = $('#gr-result', body);
        out.innerHTML = '<p class="meta-label">Importiere CSV …</p>';
        try {
          const opts = {};
          if (physEnabled) opts.physicalUnlessTag = physTag;
          if (onlyExisting) opts.onlyExisting = true;
          const rep = await api.importCsv(f, opts);
          const fmtLabels = {
            bookbuddy: 'BookBuddy+',
            goodreads: 'Goodreads',
            library: 'Bibliothek-CSV',
            generic: 'CSV',
          };
          const fmt = fmtLabels[rep.format_detected] || rep.format_detected;
          const extras = [];
          if (rep.physical_updated > 0) extras.push(`Als physisch markiert: ${rep.physical_updated}`);
          if (rep.shelves_created > 0) extras.push(`Neue Regale: ${rep.shelves_created}`);
          if (rep.covers_queued > 0) extras.push(`Cover werden geladen: ${rep.covers_queued}`);
          const unresolved = rep.unresolved || [];
          out.innerHTML = `
            <p class="meta-label">Format: ${esc(fmt)} · Neu: ${rep.imported} · Aktualisiert: ${rep.updated} · Übersprungen: ${rep.skipped}${extras.length ? ` · ${extras.join(' · ')}` : ''}</p>
            ${unresolved.length ? `<button type="button" class="btn btn--primary btn--sm" id="btn-csv-manual-add" title="Nicht gefundene CSV-Einträge manuell hinzufügen" style="margin-top:8px;">Nicht gefundene Bücher manuell hinzufügen (${unresolved.length})</button>` : ''}
          `;
          await refreshLibrary();
          if (!location.hash || location.hash === '#/') renderOverview();
          toast(`${fmt}-Import abgeschlossen (${rep.imported} neu, ${rep.updated} aktualisiert${rep.physical_updated > 0 ? `, ${rep.physical_updated} physisch` : ''}).`, 'ok');
          if (unresolved.length) {
            const manualItems = unresolved.map((u) => ({
              ...u,
              source: `${fmt} · Zeile ${u.line}`,
              ownership: physEnabled ? 'physical' : 'none',
            }));
            $('#btn-csv-manual-add', out)?.addEventListener('click', () => {
              openImportManualModal(manualItems, `${fmt}: Nicht gefundene Bücher (${manualItems.length})`);
            });
            openImportManualModal(manualItems, `${fmt}: Nicht gefundene Bücher (${manualItems.length})`);
          }
          if (rep.covers_queued > 0) {
            setTimeout(async () => {
              try {
                await refreshLibrary();
                if (!location.hash || location.hash === '#/') renderOverview();
              } catch { /* ignore background refresh */ }
            }, 3500);
          }
        } catch (err) {
          out.innerHTML = `<div class="alert-box">${esc(err.message)}</div>`;
        }
      });

      $('#btn-tools-logout', body)?.addEventListener('click', () => {
        if (state.me?.auth_mode === 'none') {
          toast('Im Single-User-Modus (AUTH_MODE=none) ist keine Abmeldung erforderlich.', 'info');
          return;
        }
        const rd = encodeURIComponent(`${location.origin}/`);
        let target = state.me?.logout_url || '';
        if (target) {
          if (!/[?&]rd=/.test(target)) {
            target += (target.includes('?') ? '&' : '?') + `rd=${rd}`;
          }
        } else {
          const parts = location.hostname.split('.');
          if (parts.length >= 3) {
            target = `${location.protocol}//auth.${parts.slice(1).join('.')}/logout?rd=${rd}`;
          } else {
            target = `/authelia/logout?rd=${rd}`;
          }
        }
        window.location.assign(target);
      });
    }, { wide: true });
  }

  return { openToolsModal };
}
