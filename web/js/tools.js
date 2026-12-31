// Einstellungs-Abschnitte (T70). Jeder Abschnitt rendert in einen Host-Container und verdrahtet
// seine Elemente selbst. Genutzt von settings-pages.js (Profil- und Generelle Einstellungen).
import { html, render } from '/kit/js/dom.js';
import { api } from './api.js';
import { $, confirmDialog, fmtRelativeAgo, toast } from './ui.js';
import { setUserMenuLabel } from './user-menu.js';
import { booksText } from './stats-format.js';

// Abschnitt als Panel (Standard) oder einklappbar unter „Weitere Optionen“ bzw. für Admin-Felder.
function sectionHtml({ id, title, meta = '', open = false, bodyClass = '', body = '', collapsible = false }) {
  const inner = bodyClass ? html`<div class="${bodyClass}">${body}</div>` : body;
  if (collapsible) {
    return html`
    <details class="panel settings-panel settings-more" id="${id}"${open ? ' open' : ''}>
      <summary class="settings-more-sum"><span class="panel-title">${title}</span>${meta ? html`<span class="meta-label">${meta}</span>` : ''}</summary>
      <div class="settings-more-body">${inner}</div>
    </details>`;
  }
  return html`
    <section class="panel settings-panel" id="${id}">
      <h2 class="panel-title">${title}</h2>
      ${meta ? html`<p class="meta-label settings-meta">${meta}</p>` : ''}
      ${inner}
    </section>`;
}

// Einklappbarer Bereich innerhalb eines Abschnitts.
function moreHtml(body, label = 'Weitere Optionen') {
  return html`<details class="settings-more"><summary class="settings-more-sum"><span>${label}</span></summary><div class="settings-more-body">${body}</div></details>`;
}

export function createSettingsSections(deps) {
  const {
    state,
    refreshLibrary,
    renderOverview,
    renderPublicDropsManager,
    renderJobsBackupPanel,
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
    const circleBody = (state.me?.auth_mode && state.me.auth_mode !== 'none') ? html`
      <div id="sec-kreis" class="settings-subblock">
        <h3 class="panel-title">Lesekreis-Freigaben</h3>
        <form class="u-flex u-col u-gap-s2" id="circle-settings-form">
          <div class="field">
            <label for="circle-catalog-mode">Katalog-Freigabe</label>
            <select id="circle-catalog-mode" class="select u-w-full">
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
          <div class="form-actions u-justify-start">
            <button type="submit" class="btn btn--outline btn--sm" title="Lesekreis-Freigaben speichern">Lesekreis-Einstellungen speichern</button>
          </div>
        </form>
      </div>` : '';
    render(host, html`${sectionHtml({
      id: 'sec-profil',
      title: 'Profil',
      open,
      body: html`
        <div class="file-row u-mb-s3">
          <code class="file-row-name">${pubUrl}</code>
          <div class="file-row-actions">
            <button type="button" class="btn btn--outline btn--sm" id="btn-copy-pub" title="Öffentliche Bibliotheks-Adresse kopieren">Kopieren</button>
            <a href="${pubUrl}" class="btn btn--outline btn--sm" aria-label="Öffentliche Ansicht öffnen" title="Öffentliche Ansicht öffnen"><span aria-hidden="true">↗</span></a>
          </div>
        </div>
        <form class="u-flex u-col u-gap-s2" id="profile-settings-form">
          <div class="field">
            <label for="prof-display-name">Anzeigename</label>
            <input type="text" id="prof-display-name" class="input" maxlength="60" value="${state.me?.display_name || ''}" placeholder="${state.me?.username || ''}" />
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
          <div class="form-actions u-justify-start">
            <button type="submit" class="btn btn--primary btn--sm" title="Profil speichern">Speichern</button>
          </div>
        </form>
        ${moreHtml(html`<button type="button" class="btn btn--outline btn--sm" id="btn-clear-wl-res" title="Alle anonymen Wunschlisten-Reservierungen zurücksetzen">Reservierungen leeren</button>`)}
        ${circleBody ? html`${circleBody}` : ''}
      `,
    })}`);
    const root = host;

    $('#btn-copy-pub', root)?.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(pubUrl);
        toast('Öffentliche Bibliotheks-Adresse kopiert.', 'ok');
      } catch {
        toast(pubUrl);
      }
    });
    $('#btn-clear-wl-res', root)?.addEventListener('click', async () => {
      const ok = await confirmDialog({
        title: 'Reservierungen zurücksetzen',
        message: 'Alle anonymen Geschenk-Reservierungen deiner öffentlichen Wunschliste werden zurückgesetzt.',
        confirmLabel: 'Zurücksetzen',
        danger: true,
      });
      if (!ok) return;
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
        toast('Profil gespeichert.', 'ok');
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
    render(host, html`${sectionHtml({
      id: 'sec-sync',
      title: 'E-Reader (OPDS und KOReader)',
      open,
      bodyClass: 'settings-cols',
      body: html`
        <div class="settings-sub">
          <div class="panel-head u-mb-s2">
            <h3 class="panel-title">OPDS 1.2 Katalog</h3>
            <div class="u-flex u-gap-s2 u-items-center">
              <span class="conn-pill" id="tools-opds-status"><span class="conn-dot" aria-hidden="true"></span>Prüfe …</span>
              <button type="button" class="btn btn--outline btn--sm" id="btn-refresh-sync-status" aria-label="Verbindungsstatus aktualisieren" title="Verbindungsstatus aktualisieren"><span aria-hidden="true">↻</span></button>
            </div>
          </div>
          <div class="file-row u-mb-s2">
            <code class="file-row-name" id="tools-opds-url">${opdsUrl}</code>
            <div class="file-row-actions">
              <button type="button" class="btn btn--outline btn--sm" id="btn-copy-opds" title="OPDS-Katalog-Adresse kopieren">Kopieren</button>
              <a href="${opdsUrl}" target="_blank" rel="noopener noreferrer" class="btn btn--outline btn--sm" id="link-open-opds" aria-label="OPDS-Katalog im neuen Tab öffnen" title="OPDS-Katalog im neuen Tab öffnen"><span aria-hidden="true">↗</span></a>
            </div>
          </div>
          ${moreHtml(html`
          <button type="button" class="btn btn--outline btn--sm" id="btn-rotate-sync-token" title="Neuen Sync-Token für OPDS und KOReader erzeugen">Token erneuern</button>`)}
        </div>

        <div class="settings-sub">
          <div class="panel-head u-mb-s2">
            <h3 class="panel-title">KOReader Sync (KOSync)</h3>
            <span class="conn-pill" id="tools-ko-status"><span class="conn-dot" aria-hidden="true"></span>Prüfe …</span>
          </div>
          <div class="file-row u-mb-s2">
            <span class="meta-label">Server</span>
            <code class="file-row-name">${koUrl}</code>
            <button type="button" class="btn btn--outline btn--sm" id="btn-copy-ko" title="KOReader-Sync-URL kopieren">Kopieren</button>
          </div>
          <div class="file-row">
            <span class="meta-label">Key</span>
            <code class="file-row-name" id="tools-ko-key">${state.me?.username || ''} · ${syncToken || '–'}</code>
            <button type="button" class="btn btn--outline btn--sm" id="btn-copy-ko-key" title="Persönlichen Sync-Key kopieren">Kopieren</button>
          </div>
          <div class="continent-chips u-mt-s2" id="tools-ko-devices" hidden></div>
          <div class="u-mt-s3 u-split-top ko-plugin-box">
            <div class="panel-head u-mb-s2">
              <strong class="u-text-sm">KOReader Markierungen automatisch syncen</strong>
              <a href="${api.koreaderPluginZipUrl()}" download="library-highlights.koplugin.zip" class="btn btn--outline btn--sm" title="KOReader-Plugin als ZIP herunterladen">Plugin (.zip)</a>
            </div>
            <p class="u-m-0 meta-label">
              ZIP entpacken, Ordner <code>library-highlights.koplugin</code> nach <code>koreader/plugins/</code> kopieren und KOReader neu starten. Nutzt automatisch deine KOSync-Verbindung. Spätere Versionen installierst du direkt in KOReader unter Werkzeuge, Bibliothek.
            </p>
          </div>
        </div>`,
    })}`);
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
        render(opdsEl, html`${s.opds_connected
          ? html`<span class="conn-dot"></span>Verbunden: ${s.last_opds_client || 'OPDS'}${ago ? ` (${ago})` : ''}`
          : html`<span class="conn-dot"></span>Noch nicht verbunden`}`);
      }
      if (koEl) {
        const ago = fmtIsoAgo(s.last_kosync_at);
        koEl.className = `conn-pill ${s.kosync_connected ? 'conn-pill--ok' : ''}`;
        render(koEl, html`${s.kosync_connected
          ? html`<span class="conn-dot"></span>Verbunden: ${s.last_kosync_device || 'KOReader'}${ago ? ` (${ago})` : ''}`
          : html`<span class="conn-dot"></span>Noch nicht verbunden`}`);
      }
      if (devWrap) {
        const devs = s.kosync_devices || [];
        if (devs.length) {
          devWrap.hidden = false;
          render(devWrap, html`${devs.map((d) => html`
            <span class="continent-chip">
              <strong>${d.device}</strong>
              <span class="meta-label">${fmtRelativeAgo(d.last_ts)}</span>
            </span>
          `)}`);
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
      const ok = await confirmDialog({
        title: 'Sync-Token erneuern',
        message: 'Bestehende OPDS- und KOReader-Verbindungen dieses Accounts müssen danach aktualisiert werden.',
        confirmLabel: 'Token erneuern',
        danger: true,
      });
      if (!ok) return;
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
    render(host, html`${sectionHtml({
      id: 'sec-wartung',
      title: 'Wartung',
      open,
      body: html`
        <ul class="tool-list">
          <li class="tool-row">
            <div class="tool-row-main"><h3 class="panel-title">Duplikate</h3><p class="tool-sub">Vergleicht Titel und führt doppelte Bücher zusammen.</p></div>
            <button type="button" class="btn btn--outline btn--sm" id="btn-tools-duplicates" title="Mögliche doppelte Bücher suchen und zusammenführen">Suchen</button>
          </li>
          <li class="tool-row">
            <div class="tool-row-main"><h3 class="panel-title">Metadaten</h3><p class="tool-sub">Platzhalter, Autoren-Varianten, Seitenzahlen und Reihenkonflikte. <span id="tools-quality-count">Prüfe …</span></p></div>
            <button type="button" class="btn btn--outline btn--sm" id="btn-tools-quality" title="Metadaten-Qualitätsinbox öffnen">Ansehen (<span id="tools-quality-btn-count">…</span>)</button>
          </li>
          <li class="tool-row">
            <div class="tool-row-main"><h3 class="panel-title">Cover</h3><p class="tool-sub">${missingCovers ? `${missingCovers} ${missingCovers === 1 ? 'Buch' : 'Bücher'} ohne Cover.` : 'Alle Bücher haben ein Cover.'}</p></div>
            <button type="button" class="btn btn--outline btn--sm" id="btn-backfill-covers" title="Fehlende oder defekte Buchcover prüfen und nachladen">Nachladen</button>
            <div class="tool-row-result" id="backfill-result"></div>
          </li>
          <li class="tool-row">
            <div class="tool-row-main"><h3 class="panel-title">Inbox (BookDrop)</h3><p class="tool-sub">${state.me?.is_admin ? (state.me?.features?.inbox_watch ? 'Wird automatisch überwacht.' : 'Wird nur auf Knopfdruck gelesen.') : 'Nur der Administrator scannt die gemeinsame Inbox.'}</p></div>
            ${state.me?.is_admin ? html`<button type="button" class="btn btn--outline btn--sm" id="btn-scan-inbox" title="BookDrop-/Inbox-Ordner nach neuen E-Books durchsuchen">Scannen</button>
            <div class="tool-row-result" id="inbox-result"></div>` : ''}
          </li>
        </ul>`,
    })}`);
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
      render(out, html`<p class="meta-label">Prüfe bestehende Cover und starte Nachladen …</p>`);
      try {
        const res = await api.backfillCovers();
        const cleanedTxt = res.cleaned_placeholders > 0
          ? `${res.cleaned_placeholders} Platzhalter-Cover entfernt · `
          : '';
        if (res.queued > 0) {
          render(out, html`<p class="meta-label">${cleanedTxt}${res.queued} ${res.queued === 1 ? 'Buch wird' : 'Bücher werden'} im Hintergrund nachgeladen. Die Übersicht aktualisiert sich automatisch.</p>`);
          toast(`Cover-Suche für ${booksText(res.queued)} gestartet.`, 'ok');
          setTimeout(async () => {
            try {
              await refreshLibrary();
              refreshOverviewIfVisible();
            } catch {}
          }, 5000);
        } else {
          render(out, html`<p class="meta-label">Alle Bücher haben bereits gültige Cover.</p>`);
        }
      } catch (err) {
        render(out, html`<div class="alert-box">${err.message}</div>`);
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
        render(inboxEl, html`
          <p class="meta-label">Geprüft: ${rep.scanned} · Importiert: ${rep.imported} · Duplikate: ${rep.duplicates}${rep.waiting ? ` · Wird noch kopiert: ${rep.waiting}` : ''}${failedList.length ? ` · Fehler: ${failedList.length}` : ''}</p>
          ${failedList.length ? html`<button type="button" class="btn btn--primary btn--sm u-mt-s2" id="btn-inbox-manual" title="Nicht erkannte Inbox-Dateien manuell anlegen">Nicht erkannte manuell hinzufügen (${failedList.length})</button>` : ''}
        `);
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
    render(host, html`${sectionHtml({
      id: 'sec-import',
      title: 'Import und Export',
      open,
      bodyClass: 'settings-cols',
      body: html`
        <div class="settings-sub">
          <div class="panel-head u-mb-s2">
            <h3 class="panel-title">CSV-Import</h3>
            <span class="meta-label">BookBuddy+ / Goodreads</span>
          </div>
          <form class="u-flex u-wrap u-gap-s2 u-items-end" id="gr-form">
            <div class="u-grow field">
              <label for="gr-file">CSV-Datei (BookBuddy+ / Goodreads)</label>
              <input type="file" id="gr-file" accept=".csv,text/csv" class="input" required />
            </div>
            <button type="submit" class="btn btn--outline btn--sm" title="Ausgewählte CSV-Datei importieren">Importieren</button>
            ${moreHtml(html`<div class="csv-phys-rule">
              <label class="checkbox-row u-m-0">
                <input type="checkbox" id="gr-phys-unless" />
                <span>Alle außer Tag/Regal als physisch markieren:</span>
              </label>
              <label class="sr-only" for="gr-phys-tag">Ausgenommenes Tag oder Regal</label>
              <input type="text" id="gr-phys-tag" class="input input--sm" value="Kindle" placeholder="z. B. Kindle" aria-label="Ausgenommenes Tag oder Regal" />
            </div>
            <label class="u-m-0 u-w-full checkbox-row">
              <input type="checkbox" id="gr-only-existing" />
              <span>Nur vorhandene Bücher aktualisieren (nicht gefundene am Ende manuell hinzufügen)</span>
            </label>
`)}
          </form>
          <div class="u-mt-s2" id="gr-result"></div>
        </div>

        <div class="settings-sub">
          <div class="panel-head u-mb-s2">
            <h3 class="panel-title">Export</h3>
          </div>
          <p class="meta-label u-m-0 u-mb-s2">Vollständiger Datenexport deiner Bibliothek.</p>
          <div class="u-flex u-wrap u-gap-s2">
            <a href="/api/export/bookbuddy.csv" class="btn btn--outline btn--sm" title="Bibliothek als BookBuddy+ CSV exportieren">BookBuddy+ CSV</a>
            <a href="/api/export/csv" class="btn btn--outline btn--sm" title="Bibliothek als Standard-CSV exportieren">CSV</a>
            <a href="/api/export/json" download="bibliothek-export.json" class="btn btn--outline btn--sm" title="Bibliothek als JSON-Datei herunterladen">JSON</a>
          </div>
        </div>`,
    })}`);
    const root = host;

    $('#gr-form', root)?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = $('#gr-file', root).files?.[0];
      if (!f) return;
      const physEnabled = Boolean($('#gr-phys-unless', root)?.checked);
      const physTag = ($('#gr-phys-tag', root)?.value || '').trim() || 'Kindle';
      const onlyExisting = Boolean($('#gr-only-existing', root)?.checked);
      const out = $('#gr-result', root);
      render(out, html`<p class="meta-label">Importiere CSV …</p>`);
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
        render(out, html`
          <p class="meta-label">Format: ${fmt} · Neu: ${rep.imported} · Aktualisiert: ${rep.updated} · Übersprungen: ${rep.skipped}${extras.length ? ` · ${extras.join(' · ')}` : ''}</p>
          ${unresolved.length ? html`<button type="button" class="btn btn--primary btn--sm u-mt-s2" id="btn-csv-manual-add" title="Nicht gefundene CSV-Einträge manuell hinzufügen">Nicht gefundene Bücher manuell hinzufügen (${unresolved.length})</button>` : ''}
        `);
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
        render(out, html`<div class="alert-box">${err.message}</div>`);
      }
    });
  }

  // ─── ADMINISTRATION (nur Admin; Zugriff zusätzlich serverseitig geprüft) ───
  function renderAdminDropsBlock(host) {
    const hasOpenReqs = Boolean(state.me?.is_admin && (state.me?.open_public_requests || 0) > 0);
    render(host, html`${sectionHtml({
      id: 'sec-admin-drops',
      title: 'Ablage und Anfragen',
      collapsible: true,
      meta: hasOpenReqs ? html`<span class="badge badge--abandoned">${state.me.open_public_requests} offen</span>` : html`Admin · .mobi &amp; ZIP`,
      body: html`<div id="admin-drops-body"></div>`,
    })}`);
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
    render(host, html`${sectionHtml({
      id: 'sec-admin-jobs',
      title: 'Nacht-Jobs und Backups',
      collapsible: true,
      body: html`<div id="admin-jobs-body"></div>`,
    })}`);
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

  return {
    renderProfileBlock,
    renderSyncBlock,
    renderMaintenanceBlock,
    renderTransferBlock,
    renderAdminDropsBlock,
    renderAdminJobsBlock,
  };
}
