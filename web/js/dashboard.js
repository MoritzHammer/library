// Minimalist BookOrbit-inspired reading dashboard ("Heute") with 1-click "Heute gelesen" quick-action,
// live reading cards, reading streak status, and "Als Nächstes" priority queue.

import { coverFallbackHtml } from './ui.js';
import { api } from './api.js';
import { goalProgress } from './goals.js';
import { formatDate, todayIso } from './dates.js';

const $ = (sel, root = document) => root.querySelector(sel);

function esc(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function fmtDateDe(ymd) {
  return formatDate(ymd, '');
}

function accentFor(str) {
  let h = 0;
  for (let i = 0; i < str.length; i += 1) h = (h * 31 + str.charCodeAt(i)) >>> 0;
  return ['red', 'blue', 'yellow', 'ink'][h % 4];
}

function coverThumb(book) {
  const author = (book.authors || [])[0] || '';
  if (book.has_cover) {
    return `<img class="book-cover-img" src="${api.coverUrl(book, true)}" alt="Cover von ${esc(book.title)}" data-title="${esc(book.title)}" data-author="${esc(author || 'Ohne Autor')}" data-accent="${accentFor(book.title)}" loading="lazy" width="84" height="126" />`;
  }
  return coverFallbackHtml({ id: book.id, title: book.title, author, accent: accentFor(book.title) });
}

export async function renderDashboardView({ viewRoot, books, me, toast, onRefresh, onOpenAdd, quoteHtml = '', wireQuote = null }) {
  viewRoot.innerHTML = `
    <div class="page-head">
      <div>
        <span class="meta-label">Lese-Dashboard</span>
        <h1 class="section-title">ÜBERSICHT</h1>
      </div>
    </div>
    <div class="state-box" role="status" aria-live="polite"><p class="meta-label">Lade Lese-Dashboard, Aktivität und Ziele …</p></div>
  `;

  const reading = books.filter((b) => b.status === 'reading');
  const epubFileIds = new Map();
  const needDetailIds = [];
  for (const b of reading) {
    const directId = b.epub_file_id
      || (Array.isArray(b.files) ? b.files.find((f) => String(f.format || '').toLowerCase() === 'epub')?.id : null);
    if (directId) {
      epubFileIds.set(b.id, directId);
    } else if ((b.formats || []).some((fmt) => String(fmt).toLowerCase() === 'epub')) {
      needDetailIds.push(b.id);
    }
  }

  const year = new Date().getFullYear();
  let activity = null;
  let stats = null;
  let freshMe = me;
  let details = [];
  try {
    [activity, stats, freshMe, ...details] = await Promise.all([
      api.getActivity(365),
      api.getStats(year, 'finished').catch(() => null),
      api.me().catch(() => me),
      ...needDetailIds.map((id) => api.getBook(id).catch(() => null)),
    ]);
  } catch (err) {
    viewRoot.innerHTML = `
      <div class="alert-box" role="alert">
        <strong>Dashboard konnte nicht geladen werden</strong>
        <span>Ursache: ${esc(err?.message || 'Verbindung zum Server fehlgeschlagen.')}</span>
        <div class="form-actions" style="justify-content:flex-start;padding-top:4px;">
          <button type="button" class="btn btn--outline btn--sm" id="dash-retry" title="Dashboard erneut laden">Erneut versuchen</button>
          <a href="#/" class="btn btn--outline btn--sm" title="Zur Bücher-Übersicht wechseln">Zur Übersicht</a>
        </div>
      </div>`;
    $('#dash-retry', viewRoot)?.addEventListener('click', async () => {
      try {
        if (onRefresh) await onRefresh();
        else await renderDashboardView({ viewRoot, books, me, toast, onRefresh, onOpenAdd });
      } catch (retryErr) {
        toast?.(retryErr?.message || 'Erneuter Versuch fehlgeschlagen.', 'error');
      }
    });
    return;
  }

  for (const d of details) {
    if (!d || !d.id) continue;
    const epubId = Array.isArray(d.files)
      ? d.files.find((f) => String(f.format || '').toLowerCase() === 'epub')?.id
      : null;
    if (epubId) epubFileIds.set(d.id, epubId);
  }

  const upNext = books
    .filter((b) => b.status !== 'read' && b.status !== 'reading' && b.ownership !== 'none' && b.wishlist_rank != null)
    .sort((a, b) => (b.wishlist_rank || 0) - (a.wishlist_rank || 0) || (b.added_at || '').localeCompare(a.added_at || ''))
    .slice(0, 8);

  const progress = goalProgress(stats, year);
  const goalBooks = progress.targetBooks;
  const readYear = progress.booksRead;
  const goalPct = progress.booksPct;

  const todayDone = (activity.today_pages > 0 || activity.today_minutes > 0 || activity.today_entries > 0);
  const defaultBookId = reading[0]?.id || upNext[0]?.id || '';
  const todayStr = activity.today || todayIso();

  const sync = freshMe?.sync_status || {};
  const fmtAgo = (iso) => {
    if (!iso) return null;
    const ts = Math.floor(Date.parse(iso) / 1000);
    if (Number.isNaN(ts)) return null;
    const d = Math.max(0, Math.floor(Date.now() / 1000) - ts);
    if (d < 60) return 'gerade eben';
    if (d < 3600) return `vor ${Math.floor(d / 60)} Min.`;
    if (d < 172800) return `vor ${Math.floor(d / 3600)} Std.`;
    return `vor ${Math.floor(d / 86400)} T.`;
  };
  const opdsAgo = fmtAgo(sync.last_opds_at);
  const koAgo = fmtAgo(sync.last_kosync_at);

  viewRoot.innerHTML = `
    <div class="page-head">
      <div class="page-head-titles">
        <span class="meta-label">${esc(fmtDateDe(todayStr))}${me?.display_name ? ` · ${esc(me.display_name)}` : ''}</span>
        <h1 class="section-title">ÜBERSICHT</h1>
        <div class="continent-chips" style="margin-top:6px;">
          <span class="conn-pill ${sync.opds_connected ? 'conn-pill--ok' : ''}" title="${sync.opds_connected ? `OPDS aktiv (${esc(sync.last_opds_client || 'Client')}, ${esc(opdsAgo || '')})` : 'Noch kein OPDS-Abruf registriert'}">
            <span class="conn-dot" aria-hidden="true"></span>OPDS${sync.opds_connected ? ` · ${esc(sync.last_opds_client || 'aktiv')}${opdsAgo ? ` (${esc(opdsAgo)})` : ''}` : ': offen'}
          </span>
          <span class="conn-pill ${sync.kosync_connected ? 'conn-pill--ok' : ''}" title="${sync.kosync_connected ? `KOSync aktiv (${esc(sync.last_kosync_device || 'KOReader')}${koAgo ? `, ${esc(koAgo)}` : ''})` : 'Noch kein KOSync registriert'}">
            <span class="conn-dot" aria-hidden="true"></span>KOSync${sync.kosync_connected ? ` · ${esc(sync.last_kosync_device || 'KOReader')}${koAgo ? ` (${esc(koAgo)})` : ''}` : ': offen'}
          </span>
        </div>
      </div>
      <div class="page-head-meta">
        <button type="button" class="btn btn--primary btn--sm" id="dash-toggle-log" aria-controls="dash-log-panel" aria-expanded="${todayDone ? 'false' : 'true'}" title="${todayDone ? 'Weiteres Lesen für heute eintragen' : 'Lesefortschritt für heute eintragen'}">
          ${todayDone ? '+ Weiteres Lesen loggen' : '+ Heute gelesen'}
        </button>
        <button type="button" class="btn btn--outline btn--sm" id="dash-add-book" title="Neues Buch hinzufügen">+ Buch</button>
      </div>
    </div>

    <section class="panel dash-log-panel" id="dash-log-panel" ${todayDone ? 'hidden' : ''} aria-label="Lesefortschritt eintragen" style="margin-bottom:24px;">
      <div class="panel-head">
        <div>
          <h2 class="shelf-title">Heute gelesen</h2>
          <span class="meta-label">Digital &amp; analog · auch rückwirkend</span>
        </div>
        <button type="button" class="icon-btn" id="dash-close-log" aria-label="Panel schließen" title="Panel schließen"><span aria-hidden="true">✕</span></button>
      </div>
      <form id="dash-log-form" style="display:flex;flex-direction:column;gap:12px;">
        <div class="form-grid">
          <div class="field">
            <label for="dl-book">Buch</label>
            <select id="dl-book" class="select" style="width:100%;">
              <option value="">Allgemeines Lesen</option>
              ${reading.map((b) => `<option value="${esc(b.id)}" ${b.id === defaultBookId ? 'selected' : ''}>[Liest] ${esc(b.title)}</option>`).join('')}
              ${books.filter((b) => b.status !== 'reading').map((b) => `<option value="${esc(b.id)}" ${b.id === defaultBookId ? 'selected' : ''}>${esc(b.title)}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label for="dl-pages">Seiten</label>
            <input type="number" id="dl-pages" class="input" min="0" max="5000" placeholder="z. B. 25" inputmode="numeric" />
          </div>
          <div class="field">
            <label for="dl-minutes">Minuten</label>
            <input type="number" id="dl-minutes" class="input" min="0" max="1440" placeholder="z. B. 30" inputmode="numeric" />
          </div>
          <div class="field">
            <label for="dl-date">Datum</label>
            <input type="date" id="dl-date" class="input" value="${esc(todayStr)}" />
          </div>
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between;">
          <div style="display:flex;flex-wrap:wrap;gap:6px;">
            <button type="button" class="btn btn--outline btn--sm" data-quick-preset="15,15" title="15 Seiten und 15 Minuten übernehmen">+15 S. / 15m</button>
            <button type="button" class="btn btn--outline btn--sm" data-quick-preset="30,30" title="30 Seiten und 30 Minuten übernehmen">+30 S. / 30m</button>
            <button type="button" class="btn btn--outline btn--sm" data-quick-preset="50,45" title="50 Seiten und 45 Minuten übernehmen">+50 S. / 45m</button>
          </div>
          <button type="submit" class="btn btn--primary btn--sm" id="dl-submit" title="Lese-Eintrag speichern">Speichern</button>
        </div>
      </form>
    </section>

    <div class="kpi-grid" style="margin-bottom:28px;">
      <div class="kpi-card kpi-card--red">
        <span class="meta-label">Reading Streak</span>
        <strong class="kpi-value" style="${activity.current_streak > 0 ? 'color:var(--red);' : ''}">${activity.current_streak} ${activity.current_streak === 1 ? 'Tag' : 'Tage'}</strong>
        <span class="meta-label">Rekord: ${activity.longest_streak} Tage</span>
      </div>
      <div class="kpi-card kpi-card--blue">
        <span class="meta-label">Heute</span>
        <strong class="kpi-value" style="${activity.today_pages > 0 ? 'color:var(--blue);' : ''}">${activity.today_pages} S.</strong>
        <span class="meta-label">${activity.today_minutes > 0 ? `${activity.today_minutes} Min.` : (todayDone ? 'Aktiv' : 'Noch offen')}</span>
      </div>
      <div class="kpi-card kpi-card--yellow">
        <span class="meta-label">Ziel ${year}</span>
        <strong class="kpi-value">${goalBooks > 0 ? `${readYear} / ${goalBooks}` : `${readYear} Bücher`}</strong>
        ${goalPct !== null ? `<div class="bar-track" style="margin:4px 0 2px;"><div class="bar-fill bar-fill--yellow" style="width:${goalPct}%"></div></div>` : ''}
        <span class="meta-label">${goalPct !== null ? `${goalPct}% erreicht` : '<a href="#/stats" class="dash-inline-link">Ziel setzen</a>'}</span>
      </div>
      <div class="kpi-card">
        <span class="meta-label">Als Nächstes</span>
        <strong class="kpi-value">${upNext.length}</strong>
        <span class="meta-label">${reading.length} aktuell aktiv</span>
      </div>
    </div>

    ${quoteHtml ? `<div class="dash-quote" id="dash-quote-host">${quoteHtml}</div>` : ''}

    <section class="panel" aria-label="Aktuell am Lesen" style="margin-bottom:24px;">
      <div class="panel-head">
        <h2 class="shelf-title">Aktuell am Lesen</h2>
        <span class="meta-label">${reading.length} aktiv</span>
      </div>
      ${reading.length ? `
        <div class="dash-reading-grid">
          ${reading.map((b) => {
            const pct = b.page_count && b.current_page != null
              ? Math.min(100, Math.round((b.current_page / b.page_count) * 100))
              : null;
            const epubId = epubFileIds.get(b.id);
            const continueHref = epubId ? `#/read/${esc(b.id)}/${esc(epubId)}` : `#/book/${esc(b.id)}`;
            const continueTitle = epubId ? 'EPUB direkt im Browser-Reader weiterlesen' : 'Buchdetails zum Weiterlesen öffnen';
            return `
              <article class="dash-reading-card">
                <a href="#/book/${esc(b.id)}" class="dash-reading-thumb">${coverThumb(b)}</a>
                <div class="dash-reading-info">
                  <a href="#/book/${esc(b.id)}" class="dash-reading-title">${esc(b.title)}</a>
                  <span class="meta-label">${esc((b.authors || []).join(', '))}</span>
                  <div class="dash-reading-actions">
                    <a href="${continueHref}" class="btn btn--primary btn--sm" title="${continueTitle}">Weiterlesen</a>
                    <button type="button" class="btn btn--outline btn--sm" data-dash-bump="${esc(b.id)}" data-bump-pages="15" title="15 gelesene Seiten für dieses Buch loggen">+15 S.</button>
                    <button type="button" class="btn btn--outline btn--sm" data-dash-bump="${esc(b.id)}" data-bump-pages="30" title="30 gelesene Seiten für dieses Buch loggen">+30 S.</button>
                    <a href="#/book/${esc(b.id)}" class="btn btn--outline btn--sm">Details</a>
                  </div>
                </div>
                ${pct !== null ? `
                  <div class="dash-reading-progress">
                    <span class="meta-label">${pct}% · ${b.current_page}/${b.page_count} S.</span>
                    <div class="bar-track" role="progressbar" aria-label="Lesefortschritt" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><div class="bar-fill bar-fill--blue" style="width:${pct}%"></div></div>
                  </div>
                ` : '<div class="dash-reading-progress dash-reading-progress--empty"><span class="meta-label">Seiten optional nachtragen</span></div>'}
              </article>`;
          }).join('')}
        </div>
      ` : `
        <div class="empty-state">
          <strong>Aktuell ist kein Buch als „Wird gelesen“ markiert.</strong>
          <span class="meta-label">${upNext.length ? 'Wähle unten ein Buch aus „Als Nächstes“ oder starte eines in der Übersicht.' : 'Öffne ein Buch in der Bibliothek und setze den Status auf „Wird gelesen“.'}</span>
          <a href="#/" class="btn btn--outline btn--sm" style="margin-top:6px;">Zur Bücher-Übersicht</a>
        </div>
      `}
    </section>

    ${upNext.length ? `
      <section class="panel" aria-label="Als Nächstes" style="margin-bottom:24px;">
        <div class="panel-head">
          <h2 class="shelf-title">Als Nächstes</h2>
          <a href="#/" class="meta-label dash-panel-link">Alle Bücher <span aria-hidden="true">→</span></a>
        </div>
        <div class="dash-next-list">
          ${upNext.map((b) => `
            <a href="#/book/${esc(b.id)}" class="dash-next-row">
              <span class="badge badge--prio">${b.wishlist_rank}/10</span>
              <span class="file-row-info">
                <span class="file-row-name">${esc(b.title)}</span>
                <span class="meta-label">${esc((b.authors || []).join(', '))}${b.page_count ? ` · ${b.page_count} S.` : ''}</span>
              </span>
            </a>
          `).join('')}
        </div>
      </section>
    ` : ''}

    <section class="panel" aria-label="Letzte Lese-Einträge">
      <div class="panel-head">
        <h2 class="shelf-title">Letzte Aktivität</h2>
        <a href="#/stats" class="meta-label dash-panel-link">Heatmap &amp; Statistik <span aria-hidden="true">→</span></a>
      </div>
      ${activity.recent.length ? `
        <div class="result-list">
          ${activity.recent.slice(0, 8).map((item) => `
            <div class="file-row">
              <div class="file-row-info">
                <span class="file-row-name">${esc(item.book_title || 'Allgemeines Lesen')}</span>
                <span class="meta-label">
                  ${esc(fmtDateDe(item.log_date))}
                  ${item.pages_read ? ` · ${item.pages_read} S.` : ''}
                  ${item.minutes_read ? ` · ${item.minutes_read} Min.` : ''}
                  ${item.source === 'koreader' ? ' · KOReader' : ''}
                </span>
              </div>
              <button type="button" class="icon-btn" data-del-log="${esc(item.id)}" aria-label="Eintrag löschen" title="Eintrag löschen"><span aria-hidden="true">✕</span></button>
            </div>
          `).join('')}
        </div>
      ` : `
        <div class="empty-state">
          <strong>Noch keine Lese-Einträge protokolliert.</strong>
          <span class="meta-label">Logge oben gelesene Seiten oder Minuten, um deinen Lesestreak zu starten.</span>
          <button type="button" class="btn btn--outline btn--sm" id="dash-empty-log" style="margin-top:6px;">Heute gelesen eintragen</button>
        </div>
      `}
    </section>
  `;

  if (wireQuote) wireQuote($('#dash-quote-host', viewRoot));

  $('#dash-toggle-log', viewRoot)?.addEventListener('click', () => {
    const p = $('#dash-log-panel', viewRoot);
    if (p) {
      p.hidden = !p.hidden;
      $('#dash-toggle-log', viewRoot)?.setAttribute('aria-expanded', String(!p.hidden));
      if (!p.hidden) $('#dl-pages', viewRoot)?.focus();
    }
  });
  $('#dash-empty-log', viewRoot)?.addEventListener('click', () => {
    const p = $('#dash-log-panel', viewRoot);
    if (p) {
      p.hidden = false;
      $('#dash-toggle-log', viewRoot)?.setAttribute('aria-expanded', 'true');
      $('#dl-pages', viewRoot)?.focus();
    }
  });
  $('#dash-close-log', viewRoot)?.addEventListener('click', () => {
    const p = $('#dash-log-panel', viewRoot);
    if (p) p.hidden = true;
    const toggle = $('#dash-toggle-log', viewRoot);
    toggle?.setAttribute('aria-expanded', 'false');
    toggle?.focus();
  });
  $('#dash-add-book', viewRoot)?.addEventListener('click', () => onOpenAdd?.());

  viewRoot.querySelectorAll('[data-quick-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const [p, m] = btn.dataset.quickPreset.split(',');
      const pEl = $('#dl-pages', viewRoot);
      const mEl = $('#dl-minutes', viewRoot);
      if (pEl) pEl.value = p;
      if (mEl) mEl.value = m;
    });
  });

  $('#dash-log-form', viewRoot)?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const pages = Number($('#dl-pages', viewRoot).value || 0);
    const minutes = Number($('#dl-minutes', viewRoot).value || 0);
    const bookId = $('#dl-book', viewRoot).value || null;
    const logDate = $('#dl-date', viewRoot).value || todayStr;
    if (pages <= 0 && minutes <= 0) {
      toast('Bitte Seiten oder Minuten eingeben.', 'error');
      return;
    }
    const subBtn = $('#dl-submit', viewRoot);
    if (subBtn) subBtn.disabled = true;
    try {
      await api.logActivity({
        book_id: bookId,
        log_date: logDate,
        pages_read: pages,
        minutes_read: minutes,
        update_book_progress: true,
      });
      toast('Lese-Eintrag gespeichert.', 'ok');
      await onRefresh?.();
    } catch (err) {
      toast(err.message, 'error');
      if (subBtn) subBtn.disabled = false;
    }
  });

  viewRoot.querySelectorAll('[data-dash-bump]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const bid = btn.dataset.dashBump;
      const pages = Number(btn.dataset.bumpPages || 15);
      btn.disabled = true;
      try {
        await api.logActivity({
          book_id: bid,
          log_date: todayStr,
          pages_read: pages,
          minutes_read: 0,
          update_book_progress: true,
        });
        toast(`+${pages} Seiten geloggt.`, 'ok');
        await onRefresh?.();
      } catch (err) {
        toast(err.message, 'error');
        btn.disabled = false;
      }
    });
  });

  viewRoot.querySelectorAll('[data-del-log]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await api.deleteActivity(btn.dataset.delLog);
        toast('Eintrag entfernt.', 'ok');
        await onRefresh?.();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  });
}
