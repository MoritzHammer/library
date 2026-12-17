// Einstellungs-Abschnitte (T70). Jeder Abschnitt rendert in einen Host-Container und verdrahtet
// seine Elemente selbst. Genutzt von settings-pages.js (Profil- und Generelle Einstellungen).

import { api } from './api.js';
import { $, esc, fmtRelativeAgo, toast } from './ui.js';
import { setUserMenuLabel } from './user-menu.js';

const ICO = {
  users: '<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
  sync: '<polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10"/><path d="M20.49 15a9 9 0 0 1-14.85 3.36L1 14"/>',
  wrench: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>',
  transfer: '<polyline points="4 14 8 18 12 14"/><line x1="8" y1="6" x2="8" y2="18"/><polyline points="12 10 16 6 20 10"/><line x1="16" y1="6" x2="16" y2="18"/>',
  drop: '<polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>',
  clock: '<circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/>',
  globe: '<circle cx="12" cy="12" r="9"/><line x1="3" y1="12" x2="21" y2="12"/><path d="M12 3a14 14 0 0 1 0 18"/><path d="M12 3a14 14 0 0 0 0 18"/>',
};

function icon(name) {
  return `<span class="tools-section-ico" aria-hidden="true"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICO[name]}</svg></span>`;
}

function sectionHtml({ id, iconName, title, meta = '', open = false, bodyClass = 'tools-section-body', body = '' }) {
  return `
    <details class="tools-section" id="${id}"${open ? ' open' : ''}>
      <summary class="tools-section-head">
        <span class="tools-section-title">${icon(iconName)}${title}</span>
        <span class="tools-section-meta">${meta}</span>
      </summary>
      <div class="${bodyClass}">${body}</div>
    </details>`;
}

export function createSettingsSections(deps) {
  const {
    state,
    refreshLibrary,
    renderOverview,
    renderPublicDropsManager,
    renderJobsBackupPanel,
    renderAnnasStatusPanel,
    openDuplicatesModal,
    openQualityInboxModal,
    openImportManualModal,
    onCircleSaved,
  } = deps;

  const refreshOverviewIfVisible = () => {
    if (!location.hash || location.hash === '#/') renderOverview();
  };

  // ─── PROFIL & ÖFFENTLICHE ANSICHT (inkl. Lesekreis-Freigaben) ───
  function renderProfileBlock(host, { open = true } = {}) {
    const pubUrl = `${location.origin}/u/${encodeURIComponent(state.me?.username || '')}`;
    const circleBody = (state.me?.auth_mode && state.me.auth_mode !== 'none') ? `
      <div id="sec-kreis" class="settings-subblock">
        <h4 class="shelf-title" style="font-size:0.9375rem;margin-bottom:8px;">Internes Sharing (Lesekreis)</h4>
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
              <span>Geteilte Zitate im Lesekreis anzeigen</span>
            </label>
            <label class="checkbox-row">
              <input type="checkbox" id="circle-share-wishlist" />
              <span>Wunschliste im Lesekreis anzeigen</span>
            </label>
          </div>
          <div class="form-actions" style="justify-content:flex-start;">
            <button type="submit" class="btn btn--primary btn--sm" title="Lesekreis-Freigaben speichern">Lesekreis-Einstellungen speichern</button>
          </div>
        </form>
      </div>` : '';
    host.innerHTML = sectionHtml({
      id: 'sec-profil',
      iconName: 'users',
      title: 'Profil &amp; Öffentliche Ansicht',
      meta: `${state.me?.active_users || 1} User · Freigaben`,
      open,
      body: `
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
              <input type="checkbox" id="prof-public-reading" ${state.me?.public_reading === true ? 'checked' : ''} />
              <span>Aktuell am Lesen öffentlich</span>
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
        ${circleBody ? `<hr style="border:0;border-top:1px solid var(--border);margin:16px 0;" />${circleBody}` : ''}
      `,
    });
    const root = host;

    function syncVisibilitySummary() {
      const el = $('#prof-visibility-summary', root);
      if (!el) return;
      const libPub = $('#prof-public', root).checked;
      const readPub = $('#prof-public-reading', root).checked;
      const wlPub = $('#prof-public-wishlist', root).checked;
      const sugPub = $('#prof-suggestions', root).checked;
      el.textContent = `Aktuelle Sichtbarkeit: Bibliothek ${libPub ? 'Öffentlich' : 'Privat'} · Aktuell am Lesen ${readPub ? 'Öffentlich' : 'Privat'} · Wunschliste ${wlPub ? 'Öffentlich' : 'Privat'} · Buchvorschläge ${sugPub ? 'Aktiv' : 'Aus'}`;
    }
    syncVisibilitySummary();
    ['#prof-public', '#prof-public-reading', '#prof-public-wishlist', '#prof-suggestions'].forEach((sel) => {
      $(sel, root)?.addEventListener('change', syncVisibilitySummary);
    });

    $('#btn-copy-pub', root)?.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(pubUrl);
        toast('Öffentliche Bibliotheks-Adresse kopiert.', 'ok');
      } catch {
        toast(pubUrl);
      }
    });
    $('#btn-clear-wl-res', root)?.addEventListener('click', async () => {
      if (!confirm('Alle anonymen Geschenk-Reservierungen deiner öffentlichen Wunschliste zurücksetzen?')) return;
      try {
        await api.clearWishlistReservations();
        toast('Wunschlisten-Reservierungen wurden zurückgesetzt.', 'ok');
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    $('#profile-settings-form', root)?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = e.target.querySelector('button[type="submit"]');
      if (btn) btn.disabled = true;
      try {
        const updated = await api.updateMySettings({
          display_name: $('#prof-display-name', root).value.trim() || null,
          public_profile: $('#prof-public', root).checked,
          public_reading: $('#prof-public-reading', root).checked,
          public_wishlist: $('#prof-public-wishlist', root).checked,
          accept_suggestions: $('#prof-suggestions', root).checked,
        });
        if (state.me) {
          state.me.display_name = updated.display_name;
          state.me.public_profile = updated.public_profile;
          state.me.public_reading = updated.public_reading;
          state.me.public_wishlist = updated.public_wishlist;
          state.me.accept_suggestions = updated.accept_suggestions;
        }
        setUserMenuLabel(updated.display_name || state.me?.username || '');
        refreshOverviewIfVisible();
        toast('Öffentliche Profileinstellungen gespeichert.', 'ok');
      } catch (err) {
        toast(err.message, 'error');
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    const circleForm = $('#circle-settings-form', root);
    if (circleForm) {
      api.circleSettings().then((s) => {
        if (!s) return;
        const modeEl = $('#circle-catalog-mode', root);
        if (modeEl) modeEl.value = s.catalog_mode || 'private';
        const stEl = $('#circle-share-status', root);
        if (stEl) stEl.checked = Boolean(s.share_reading_status);
        const rtEl = $('#circle-share-ratings', root);
        if (rtEl) rtEl.checked = Boolean(s.share_ratings);
        const qtEl = $('#circle-share-quotes', root);
        if (qtEl) qtEl.checked = Boolean(s.share_quotes);
        const wlEl = $('#circle-share-wishlist', root);
        if (wlEl) wlEl.checked = Boolean(s.share_wishlist);
      }).catch(() => {});

      circleForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const btn = e.target.querySelector('button[type="submit"]');
        if (btn) btn.disabled = true;
        try {
          const saved = await api.updateCircleSettings({
            catalog_mode: $('#circle-catalog-mode', root).value,
            share_reading_status: $('#circle-share-status', root).checked,
            share_ratings: $('#circle-share-ratings', root).checked,
            share_quotes: $('#circle-share-quotes', root).checked,
            share_wishlist: $('#circle-share-wishlist', root).checked,
          });
          toast('Lesekreis-Einstellungen gespeichert.', 'ok');
          if (typeof onCircleSaved === 'function') onCircleSaved(saved);
        } catch (err) {
          toast(err.message, 'error');
        } finally {
          if (btn) btn.disabled = false;
        }
      });
    }
  }

  // ─── E-READER SYNC (OPDS & KOSYNC) ───
  function renderSyncBlock(host, { open = false } = {}) {
    const syncToken = state.me?.sync_token || '';
    const opdsUrl = syncToken
      ? `${location.origin}/opds/u/${encodeURIComponent(syncToken)}`
      : `${location.origin}/opds`;
    const koUrl = `${location.origin}/koreader`;
    host.innerHTML = sectionHtml({
      id: 'sec-sync',
      iconName: 'sync',
      title: 'E-Reader Sync (OPDS &amp; KOReader KOSync)',
      meta: 'OPDS 1.2 · Fortschritt',
      open,
      bodyClass: 'tools-section-body tools-two-col',
      body: `
        <div class="tools-subcard">
          <div class="panel-head" style="margin-bottom:10px;">
            <h4 class="shelf-title" style="font-size:0.9375rem;">OPDS 1.2 Katalog</h4>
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
            <h4 class="shelf-title" style="font-size:0.9375rem;">KOReader Sync (KOSync)</h4>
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
              <strong style="font-size:0.8125rem;">KOReader Markierungen automatisch syncen</strong>
              <a href="${esc(api.koreaderPluginZipUrl())}" download="library-highlights.koplugin.zip" class="btn btn--primary btn--sm" title="KOReader-Plugin als ZIP herunterladen">Plugin (.zip)</a>
            </div>
            <p class="meta-label" style="margin:0;line-height:1.45;">
              ZIP entpacken, Ordner <code>library-highlights.koplugin</code> nach <code>koreader/plugins/</code> kopieren und KOReader neu starten. Nutzt automatisch deine KOSync-Verbindung.
            </p>
          </div>
        </div>`,
    });
    const root = host;

    function fmtIsoAgo(iso) {
      if (!iso) return '';
      const ts = Math.floor(Date.parse(iso) / 1000);
      if (Number.isNaN(ts)) return '';
      return fmtRelativeAgo(ts);
    }

    function paintSyncStatus(meData) {
      const s = meData?.sync_status || {};
      const opdsEl = $('#tools-opds-status', root);
      const koEl = $('#tools-ko-status', root);
      const devWrap = $('#tools-ko-devices', root);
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
    $('#btn-refresh-sync-status', root)?.addEventListener('click', () => refreshSyncStatus(true));

    $('#btn-copy-opds', root)?.addEventListener('click', async () => {
      const cur = $('#tools-opds-url', root)?.textContent || opdsUrl;
      try {
        await navigator.clipboard.writeText(cur);
        toast('OPDS-Adresse kopiert.', 'ok');
      } catch {
        toast(cur);
      }
    });
    $('#btn-copy-ko', root)?.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(koUrl);
        toast('KOReader-Sync-URL kopiert.', 'ok');
      } catch {
        toast(koUrl);
      }
    });
    $('#btn-copy-ko-key', root)?.addEventListener('click', async () => {
      const tok = state.me?.sync_token || '';
      if (!tok) return;
      try {
        await navigator.clipboard.writeText(tok);
        toast('Persönlicher Sync-Key kopiert.', 'ok');
      } catch {
        toast(tok);
      }
    });
    $('#btn-rotate-sync-token', root)?.addEventListener('click', async (e) => {
      if (!confirm('Neuen Sync-Token generieren? Bestehende OPDS- und KOReader-Verbindungen dieses Accounts müssen dann aktualisiert werden.')) return;
      const btn = e.currentTarget;
      btn.disabled = true;
      try {
        const res = await api.rotateSyncToken();
        if (state.me && res?.sync_token) {
          state.me.sync_token = res.sync_token;
          const nextOpds = `${location.origin}/opds/u/${encodeURIComponent(res.sync_token)}`;
          const urlEl = $('#tools-opds-url', root);
          if (urlEl) urlEl.textContent = nextOpds;
          const linkEl = $('#link-open-opds', root);
          if (linkEl) linkEl.setAttribute('href', nextOpds);
          const keyEl = $('#tools-ko-key', root);
          if (keyEl) keyEl.textContent = `${state.me.username || ''} · ${res.sync_token}`;
        }
        toast('Neuer Sync-Token erstellt.', 'ok');
      } catch (err) {
        toast(err.message, 'error');
      } finally {
        btn.disabled = false;
      }
    });
  }

  // ─── BIBLIOTHEK & WARTUNG ───
  function renderMaintenanceBlock(host, { open = false } = {}) {
    const missingCovers = state.books.filter((b) => !b.has_cover).length;
    host.innerHTML = sectionHtml({
      id: 'sec-wartung',
      iconName: 'wrench',
      title: 'Bibliothek &amp; Wartung',
      meta: `Duplikate · Qualität · ${missingCovers} ohne Cover · Inbox`,
      open,
      bodyClass: 'tools-section-body tools-two-col',
      body: `
        <div class="tools-subcard">
          <div class="panel-head" style="margin-bottom:8px;">
            <h4 class="shelf-title" style="font-size:0.9375rem;">Duplikate erkennen</h4>
          </div>
          <p class="meta-label" style="margin:0 0 10px;">Lockerer Titel-Vergleich mit „Kein Duplikat“ &amp; Zusammenführen.</p>
          <button type="button" class="btn btn--primary btn--sm" id="btn-tools-duplicates" title="Mögliche doppelte Bücher suchen und zusammenführen">Duplikate erkennen</button>
        </div>

        <div class="tools-subcard">
          <div class="panel-head" style="margin-bottom:8px;">
            <h4 class="shelf-title" style="font-size:0.9375rem;">Metadaten-Qualität</h4>
            <span class="meta-label" id="tools-quality-count">Prüfe …</span>
          </div>
          <p class="meta-label" style="margin:0 0 10px;">Platzhalter, Autoren-Varianten, Seitenzahlen &amp; Reihenkonflikte prüfen.</p>
          <button type="button" class="btn btn--primary btn--sm" id="btn-tools-quality" title="Metadaten-Qualitätsinbox öffnen">Metadaten-Qualität (<span id="tools-quality-btn-count">…</span>)</button>
        </div>

        <div class="tools-subcard">
          <div class="panel-head" style="margin-bottom:8px;">
            <h4 class="shelf-title" style="font-size:0.9375rem;">Cover nachladen</h4>
            <span class="meta-label">${missingCovers} offen</span>
          </div>
          <button type="button" class="btn btn--primary btn--sm" id="btn-backfill-covers" title="Fehlende oder defekte Buchcover prüfen und nachladen">Prüfen &amp; nachladen</button>
          <div id="backfill-result" style="margin-top:10px;"></div>
        </div>

        <div class="tools-subcard">
          <div class="panel-head" style="margin-bottom:8px;">
            <h4 class="shelf-title" style="font-size:0.9375rem;">BookDrop / Inbox</h4>
            <span class="meta-label">${state.me?.features?.inbox_watch ? 'Auto' : 'Manuell'}</span>
          </div>
          ${state.me?.is_admin ? `
            <button type="button" class="btn btn--primary btn--sm" id="btn-scan-inbox" title="BookDrop-/Inbox-Ordner nach neuen E-Books durchsuchen">Inbox scannen</button>
            <div id="inbox-result" style="margin-top:10px;"></div>` : '<p class="meta-label" style="margin:0;">Nur der Administrator scannt die gemeinsame Inbox.</p>'}
        </div>`,
    });
    const root = host;

    $('#btn-tools-duplicates', root)?.addEventListener('click', () => openDuplicatesModal());

    function updateQualityCount(count) {
      if (!document.body.contains(root)) return;
      const n = Number.isFinite(count) ? count : null;
      const labelEl = $('#tools-quality-count', root);
      const btnCountEl = $('#tools-quality-btn-count', root);
      if (labelEl) labelEl.textContent = n == null ? 'Abruf fehlgeschlagen' : `${n} offen`;
      if (btnCountEl) btnCountEl.textContent = n == null ? '?' : String(n);
    }
    api.qualityIssues()
      .then((list) => updateQualityCount(Array.isArray(list) ? list.length : 0))
      .catch(() => updateQualityCount(null));
    $('#btn-tools-quality', root)?.addEventListener('click', () => {
      if (typeof openQualityInboxModal === 'function') {
        openQualityInboxModal({ onCountChange: updateQualityCount });
      }
    });

    $('#btn-backfill-covers', root)?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      const out = $('#backfill-result', root);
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
              refreshOverviewIfVisible();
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

    function cleanFilenameGuess(name) {
      return String(name || '')
        .split('/').pop()
        .replace(/\.[^.]+$/, '')
        .replace(/[_]+/g, ' ')
        .trim();
    }

    $('#btn-scan-inbox', root)?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      try {
        const rep = await api.scanInbox();
        const failedList = rep.failed || [];
        const inboxEl = $('#inbox-result', root);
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
          refreshOverviewIfVisible();
          toast(`${rep.imported} Buch/Bücher aus der Inbox importiert.`, 'ok');
        }
      } catch (err) {
        toast(err.message, 'error');
      } finally {
        btn.disabled = false;
      }
    });
  }

  // ─── IMPORT & EXPORT ───
  function renderTransferBlock(host, { open = false } = {}) {
    host.innerHTML = sectionHtml({
      id: 'sec-import',
      iconName: 'transfer',
      title: 'Import &amp; Export',
      meta: 'BookBuddy+ · Goodreads · CSV · JSON',
      open,
      bodyClass: 'tools-section-body tools-two-col',
      body: `
        <div class="tools-subcard">
          <div class="panel-head" style="margin-bottom:10px;">
            <h4 class="shelf-title" style="font-size:0.9375rem;">CSV-Import</h4>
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
            <h4 class="shelf-title" style="font-size:0.9375rem;">Export</h4>
          </div>
          <p class="meta-label" style="margin:0 0 10px;">Vollständiger Datenexport deiner Bibliothek.</p>
          <div style="display:flex;flex-wrap:wrap;gap:8px;">
            <a href="/api/export/bookbuddy.csv" class="btn btn--primary btn--sm" title="Bibliothek als BookBuddy+ CSV exportieren">BookBuddy+ CSV</a>
            <a href="/api/export/csv" class="btn btn--outline btn--sm" title="Bibliothek als Standard-CSV exportieren">CSV</a>
            <a href="/api/export/json" download="bibliothek-export.json" class="btn btn--outline btn--sm" title="Bibliothek als JSON-Datei herunterladen">JSON</a>
          </div>
        </div>`,
    });
    const root = host;

    $('#gr-form', root)?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = $('#gr-file', root).files?.[0];
      if (!f) return;
      const physEnabled = Boolean($('#gr-phys-unless', root)?.checked);
      const physTag = ($('#gr-phys-tag', root)?.value || '').trim() || 'Kindle';
      const onlyExisting = Boolean($('#gr-only-existing', root)?.checked);
      const out = $('#gr-result', root);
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
        refreshOverviewIfVisible();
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
              refreshOverviewIfVisible();
            } catch { /* Hintergrund-Aktualisierung ignorieren */ }
          }, 3500);
        }
      } catch (err) {
        out.innerHTML = `<div class="alert-box">${esc(err.message)}</div>`;
      }
    });
  }

  // ─── ADMINISTRATION (nur Admin; Zugriff zusätzlich serverseitig geprüft) ───
  function renderAdminDropsBlock(host) {
    const hasOpenReqs = Boolean(state.me?.is_admin && (state.me?.open_public_requests || 0) > 0);
    host.innerHTML = sectionHtml({
      id: 'sec-admin-drops',
      iconName: 'drop',
      title: 'Öffentliche E-Book-Ablage &amp; Anfragen',
      meta: hasOpenReqs ? `<span class="badge badge--abandoned">${state.me.open_public_requests} offen</span>` : 'Admin · .mobi &amp; ZIP',
      body: '<div id="admin-drops-body"></div>',
    });
    const root = host;
    const body = $('#admin-drops-body', root);
    let loaded = false;
    const load = () => {
      if (loaded || !body) return;
      loaded = true;
      renderPublicDropsManager(body);
    };
    if (hasOpenReqs) load();
    $('#sec-admin-drops', root)?.addEventListener('toggle', (e) => {
      if (e.currentTarget.open) load();
    });
  }

  function renderAdminJobsBlock(host) {
    host.innerHTML = sectionHtml({
      id: 'sec-admin-jobs',
      iconName: 'clock',
      title: 'Nacht-Jobs, EPUB-&gt;MOBI &amp; SQLite-Backups',
      meta: 'Zeitplan · Konverter · Queue · Backups',
      body: '<div id="admin-jobs-body"></div>',
    });
    const root = host;
    const body = $('#admin-jobs-body', root);
    let loaded = false;
    const load = () => {
      if (loaded || !body) return;
      loaded = true;
      renderJobsBackupPanel(body);
    };
    $('#sec-admin-jobs', root)?.addEventListener('toggle', (e) => {
      if (e.currentTarget.open) load();
    });
  }

  function renderAdminAnnasBlock(host) {
    host.innerHTML = sectionHtml({
      id: 'sec-admin-annas',
      iconName: 'globe',
      title: "Anna's Archive API &amp; Mirrors",
      meta: !state.me?.features?.annas_search ? 'Deaktiviert (Hinweis)' : (state.me?.features?.annas_download ? 'Member-Key aktiv' : 'Live-Mirrors'),
      body: '<div id="admin-annas-body"></div>',
    });
    const root = host;
    const body = $('#admin-annas-body', root);
    let loaded = false;
    $('#sec-admin-annas', root)?.addEventListener('toggle', (e) => {
      if (e.currentTarget.open && !loaded && body) {
        loaded = true;
        renderAnnasStatusPanel(body);
      }
    });
  }

  return {
    renderProfileBlock,
    renderSyncBlock,
    renderMaintenanceBlock,
    renderTransferBlock,
    renderAdminDropsBlock,
    renderAdminJobsBlock,
    renderAdminAnnasBlock,
  };
}
