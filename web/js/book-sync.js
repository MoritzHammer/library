// Sync-Diagnose und KOReader-Geräte der Buchseite (Teil „Verwaltung“). Lädt erst beim Öffnen.

import { api } from './api.js';
import { flushPending, onProgressStatus, pendingFor, resolveConflict } from './progress-sync.js';
import { $, esc, fmtDateTimeDe, fmtDateDe, fmtRelativeAgo, statusLabel, toast } from './ui.js';

export function renderSyncPanelsHtml(book, ctx) {
  const d = ctx.d;
  const showDiag = ((book.files && book.files.length > 0) || ['digital', 'both'].includes(d.ownership) || ['reading', 'read'].includes(d.status) || Boolean(pendingFor(book.id)));
  return `
    <section class="manage-sub" id="detail-sync-diag-panel" ${showDiag ? '' : 'hidden'} aria-label="Sync-Diagnose">
      <div class="panel-head">
        <h3 class="panel-title">Sync-Diagnose</h3>
        <div class="sync-head-actions">
          <span id="detail-sync-diag-badge"></span>
          <button type="button" class="btn btn--outline btn--sm" id="btn-refresh-sync-diag" title="Sync-Diagnose aktualisieren">Aktualisieren</button>
        </div>
      </div>
      <div id="detail-sync-diag-body"><p class="meta-label">Lade Sync-Diagnose …</p></div>
    </section>
    <section class="manage-sub" id="detail-kosync-panel" hidden aria-label="KOReader Geräte und Lesesessionen">
      <div class="panel-head">
        <h3 class="panel-title">Geräte &amp; KOReader-Sessionen</h3>
        <span class="meta-label" id="detail-kosync-last"></span>
      </div>
      <div id="detail-kosync-body"></div>
    </section>`;
}

function syncSourceLabel(source) {
  if (source === 'kosync_progress') return 'KOSync Live-Stand';
  if (source === 'kosync_history') return 'KOSync Verlauf';
  if (source === 'reading_state' || source === 'reader' || source === 'manual') return 'Bibliothek / Reader';
  return source || 'Unbekannt';
}

/** Bindet Sync-Diagnose und Geräte; gibt Lader für das Öffnen des Teils zurück. */
export function bindSyncPanels(ctx) {
  const { book } = ctx;
  const root = ctx.viewRoot;
  const isMounted = ctx.isMounted;
  const syncDiagPanel = $('#detail-sync-diag-panel', root);
  const syncDiagBody = $('#detail-sync-diag-body', root);
  const syncDiagBadge = $('#detail-sync-diag-badge', root);

  function shouldShowSyncDiag() {
    const d = ctx.d;
    return Boolean(
      (book.files && book.files.length > 0)
      || d.ownership === 'digital'
      || d.ownership === 'both'
      || d.status === 'reading'
      || d.status === 'read'
      || pendingFor(book.id),
    );
  }
  ctx.shouldShowSyncDiag = shouldShowSyncDiag;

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
      status: ctx.d.status,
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
          if (freshBook) ctx.applyResolvedReadingToForm(freshBook, null);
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
        if (freshBook) ctx.applyResolvedReadingToForm(freshBook, null);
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
          ctx.applyResolvedReadingToForm(freshBook, resolved?.reading_state);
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
      syncDiagBody.innerHTML = `<div class="alert-box" role="alert"><strong>Sync-Diagnose konnte nicht geladen werden</strong><span>${esc(err?.message || 'Unbekannter Fehler')}. Nutze „Aktualisieren“, um es erneut zu versuchen.</span></div>`;
    }
  }
  ctx.loadSyncDiagnosis = loadSyncDiagnosis;
  $('#btn-refresh-sync-diag', root)?.addEventListener('click', () => loadSyncDiagnosis());

  const offProgress = onProgressStatus((id) => {
    if (id === book.id && isMounted()) loadSyncDiagnosis();
  });
  ctx.addCleanup(offProgress);

  const koPanel = $('#detail-kosync-panel', root);
  const koLast = $('#detail-kosync-last', root);
  const koBody = $('#detail-kosync-body', root);
  let koLoaded = false;

  function loadKosyncHistory() {
    if (koLoaded || !koPanel || !koBody) return;
    koLoaded = true;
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

  return {
    /** Beim Öffnen des Teils „Verwaltung“. */
    onShow() {
      if (shouldShowSyncDiag()) loadSyncDiagnosis();
      loadKosyncHistory();
    },
  };
}
