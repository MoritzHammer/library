// Teil „Lesen“ der Buchseite: Status, Seite, Bewertung, Daten, Lese-Timer, Leseplan,
// Lesedurchgänge und Notizen. Änderungen werden automatisch gespeichert (mit Rückgängig).

import { api } from './api.js';
import { confirmDialog, daysUntilDue, esc, $, fmtDateDe, fmtStars, nextStarRating, priorityConfig, rankAfterStatus, readingBase, renderHalfStars, renderPriorityOptions, renderRatingHistoryHtml, statusLabel, toast } from './ui.js';
import { todayIso } from './dates.js';
import { syncBookInState } from './book-state.js';

export function renderReadingHtml(book, ctx) {
  const d = ctx.d;
  const wl = ctx.wlId && d.shelves.has(ctx.wlId);
  const prio = priorityConfig(d.status, d.ownership, Boolean(wl));
  const history = renderRatingHistoryHtml(book.rating_history);
  const hasHistory = Array.isArray(book.rating_history) && book.rating_history.length > 0;
  return `
    <section class="panel book-block" aria-label="Lesestand und Bewertung">
      <div class="panel-head">
        <h2 class="shelf-title">Lesestand</h2>
        <span class="meta-label" id="reading-saved-hint">Speichert automatisch</span>
      </div>
      <form id="reading-form">
        <div class="reading-grid">
          <fieldset class="field-group">
            <legend class="field-legend">Status</legend>
            <div class="seg-group status-seg" id="status-seg" role="group" aria-label="Lesestatus">
              <button type="button" data-st="unread" aria-pressed="${d.status === 'unread'}" title="Status auf Ungelesen setzen">Ungelesen</button>
              <button type="button" data-st="reading" aria-pressed="${d.status === 'reading'}" title="Status auf Wird gelesen setzen">Wird gelesen</button>
              <button type="button" data-st="read" aria-pressed="${d.status === 'read'}" title="Status auf Gelesen setzen">Gelesen</button>
              <button type="button" data-st="abandoned" aria-pressed="${d.status === 'abandoned'}" title="Status auf Abgebrochen setzen">Abgebrochen</button>
            </div>
          </fieldset>
        </div>

        <div class="reading-grid">
          <fieldset class="field-group">
            <legend class="field-legend">Bewertung (1 bis 5 Sterne, 0,5-Schritte)</legend>
            <div class="rating-control">
              <div class="star-picker" id="star-picker">${renderHalfStars(d.rating || 0)}</div>
              <div class="star-stepper">
                <button type="button" class="star-step-btn" id="btn-rate-minus" aria-label="Halben Stern weniger" title="Bewertung um einen halben Stern verringern">−0,5</button>
                <button type="button" class="star-step-btn" id="btn-rate-plus" aria-label="Halben Stern mehr" title="Bewertung um einen halben Stern erhöhen">+0,5</button>
              </div>
              <span class="rating-value" id="rating-readout">${d.rating ? fmtStars(d.rating) : '–'}</span>
              <button type="button" class="btn btn--outline btn--sm" id="btn-clear-rating" title="Bewertung entfernen" ${d.rating ? '' : 'hidden'}>Leeren</button>
            </div>
          </fieldset>
        </div>

        <div class="reading-grid">
          <div class="field">
            <label for="input-started">Begonnen am</label>
            <input type="date" id="input-started" class="input" value="${esc(book.started_at || '')}" />
          </div>
          <div class="field">
            <label for="input-finished">Beendet am</label>
            <input type="date" id="input-finished" class="input" value="${esc(book.finished_at || '')}" />
          </div>
          <div class="field">
            <label for="input-curpage">Aktuelle Seite${book.page_count ? ` (von ${book.page_count})` : ''}</label>
            <input type="number" id="input-curpage" class="input" min="0" max="${book.page_count || 100000}" value="${esc(book.current_page ?? '')}" placeholder="optional" />
          </div>
          <fieldset class="field-group">
            <legend class="field-legend">Gelesene Seiten zählen für</legend>
            <div class="seg-group" id="activity-day" role="group" aria-label="Gelesene Seiten zählen für">
              <button type="button" data-day="0" aria-pressed="true" title="Neue Seiten als heute gelesen zählen">Heute</button>
              <button type="button" data-day="1" aria-pressed="false" title="Neue Seiten als gestern gelesen zählen">Gestern</button>
            </div>
          </fieldset>
        </div>

        <div class="reading-grid u-items-end" id="detail-wl-rank-row" ${prio.hideField ? 'hidden' : ''}>
          <div class="field" id="detail-wl-rank-wrap" ${prio.hideField ? 'hidden' : ''}>
            <label for="input-wishlist-rank" id="detail-wl-rank-label">${esc(prio.label)}</label>
            <select id="input-wishlist-rank" class="select u-w-full">
              ${renderPriorityOptions(d.wishlistRank, prio)}
            </select>
          </div>
        </div>
      </form>
      <div class="alert-box u-mt-s3" id="detail-undo-alert" role="alert" hidden></div>
    </section>

    <section class="panel book-block" id="detail-plan-panel" aria-label="Leseplan" ${d.status === 'unread' || d.status === 'reading' ? '' : 'hidden'}>
      <details class="book-fold" ${d.planTargetDate ? 'open' : ''}>
        <summary>Leseplan <span class="u-ml-s2" id="detail-plan-badge"></span></summary>
        <div class="reading-grid" style="align-items:end;margin:10px 0;">
          <div class="field">
            <label for="input-plan-target">Zieldatum</label>
            <input type="date" id="input-plan-target" class="input" value="${esc(d.planTargetDate)}" />
          </div>
          <div class="u-flex u-wrap u-gap-s2 u-items-center">
            <button type="button" class="btn btn--outline btn--sm" id="btn-plan-pause" aria-pressed="${d.planPaused ? 'true' : 'false'}" title="${d.planPaused ? 'Pausierten Leseplan fortsetzen' : 'Leseplan pausieren'}" ${d.planTargetDate ? '' : 'hidden'}>${d.planPaused ? 'Fortsetzen' : 'Pausieren'}</button>
            <button type="button" class="btn btn--outline btn--sm" id="btn-plan-remove" title="Leseplan für dieses Buch entfernen" ${d.planTargetDate ? '' : 'hidden'}>Plan entfernen</button>
          </div>
        </div>
        <p class="hint" id="detail-plan-summary" ${d.planTargetDate ? '' : 'hidden'}></p>
      </details>
    </section>

    <section class="panel book-block" aria-label="Lesedurchgänge">
      <div class="panel-head">
        <h2 class="panel-title">Lesedurchgänge</h2>
        <button type="button" class="btn btn--outline btn--sm" id="btn-start-reread" title="Neuen Lesedurchgang für dieses Buch starten" ${d.status === 'read' ? '' : 'hidden'}>Erneut lesen</button>
      </div>
      <form id="session-add-form" hidden class="session-add-form">
        <div class="form-grid u-mb-s2">
          <div class="field">
            <label for="ses-start">Begonnen am</label>
            <input type="date" id="ses-start" class="input" />
          </div>
          <div class="field">
            <label for="ses-end">Beendet am</label>
            <input type="date" id="ses-end" class="input" />
          </div>
          <div class="field">
            <label for="ses-rating">Bewertung (optional)</label>
            <select id="ses-rating" class="select u-w-full">
              <option value="">Ohne Bewertung</option>
              ${[10, 9, 8, 7, 6, 5, 4, 3, 2].map((v) => `<option value="${v}">${(v / 2).toFixed(1).replace('.', ',')} ★</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="field u-mb-s2">
          <label for="ses-notes">Notiz zum Durchgang (optional)</label>
          <input type="text" id="ses-notes" class="input" placeholder="z. B. Erstlektüre, Re-Read im Urlaub …" />
        </div>
        <div class="form-actions">
          <button type="submit" class="btn btn--outline btn--sm" title="Lesedurchgang speichern">Durchgang speichern</button>
        </div>
      </form>
      <div id="sessions-list-box">${sessionsHtml(book.sessions)}</div>
      <div class="manage-list">
        <button type="button" class="manage-row" id="btn-toggle-add-session" title="Abgeschlossenen Lesedurchgang manuell eintragen"><span class="manage-row-label">Durchgang eintragen</span></button>
      </div>
    </section>

    <section class="panel book-block" aria-label="Notizen">
      <div class="field">
        <label for="input-notes">Persönliche Notizen</label>
        <textarea id="input-notes" class="textarea" placeholder="Eindrücke, Zitate oder Gedanken zum Buch …">${esc(book.notes || '')}</textarea>
      </div>
      <div class="form-actions u-mt-s2">
        <button type="submit" form="reading-form" class="btn btn--outline btn--sm" title="Lesestatus und Notizen jetzt speichern">Notizen sichern</button>
      </div>
    </section>

    <section class="panel book-block" id="rating-history-section" aria-label="Bewertungsverlauf" ${hasHistory ? '' : 'hidden'}>
      <div class="panel-head"><h2 class="panel-title">Bewertungsverlauf</h2></div>
      <div id="rating-history-box">${history}</div>
    </section>`;
}

function sessionsHtml(sessions) {
  return (sessions && sessions.length) ? `
    <ol class="rating-history-list">
      ${sessions.map((ses, idx) => `
        <li class="rating-history-item">
          <div>
            <strong>${sessions.length - idx}. Durchgang</strong>
            <span class="meta-label u-ml-s2">
              ${ses.started_at ? fmtDateDe(ses.started_at) : '?'} – ${ses.finished_at ? fmtDateDe(ses.finished_at) : 'offen'}
            </span>
            ${ses.notes ? `<p class="result-meta" style="margin-top:3px;">${esc(ses.notes)}</p>` : ''}
          </div>
          <div class="u-flex u-items-center u-gap-s2">
            ${ses.rating ? `<span class="star-inline">${fmtStars(ses.rating)}</span>` : ''}
            <button type="button" class="btn btn--danger btn--sm" data-del-session="${esc(ses.id)}" title="Diesen Lesedurchgang löschen">Entfernen</button>
          </div>
        </li>
      `).join('')}
    </ol>
  ` : '';
}

/** Bindet das Teil „Lesen“. Setzt die gemeinsamen Hilfen auf `ctx`, die andere Teile nutzen. */
export function bindReading(ctx) {
  const { book, d } = ctx;
  const root = ctx.viewRoot;
  const isMounted = ctx.isMounted;
  const q = (sel) => $(sel, root);

  const nowDate = new Date();
  const todayStr = `${nowDate.getFullYear()}-${String(nowDate.getMonth() + 1).padStart(2, '0')}-${String(nowDate.getDate()).padStart(2, '0')}`;

  // Vor der Seite wählen, wenn gestern gelesen wurde. Gilt, bis die Ansicht neu geladen wird.
  let daysBack = 0;
  const activityDate = () => {
    const day = new Date();
    day.setDate(day.getDate() - daysBack);
    return todayIso(day);
  };
  q('#activity-day')?.addEventListener('click', (e) => {
    const btn = e.target instanceof Element ? e.target.closest('[data-day]') : null;
    if (!btn) return;
    daysBack = Number(btn.dataset.day);
    q('#activity-day').querySelectorAll('[data-day]').forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
  });

  let savedBase = readingBase(book);
  let lastSavedState = {
    status: book.status,
    ownership: book.ownership || 'none',
    current_page: book.current_page ?? null,
  };

  const getCurPage = () => {
    const raw = q('#input-curpage')?.value.trim() ?? '';
    if (raw === '') return null;
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : null;
  };
  ctx.getCurPage = getCurPage;
  ctx.setLastSavedOwnership = (own) => { lastSavedState.ownership = own; };

  function clearUndoAlert() {
    const el = q('#detail-undo-alert');
    if (!el) return;
    el.hidden = true;
    el.innerHTML = '';
  }
  ctx.clearUndoAlert = clearUndoAlert;

  function showUndoAlert(message) {
    const el = q('#detail-undo-alert');
    if (!el || !isMounted()) return;
    el.hidden = false;
    el.innerHTML = `
      <div class="u-flex u-between u-items-start u-gap-s2 u-w-full">
        <div>
          <strong>Rückgängig nicht möglich</strong>
          <div class="meta-label" style="margin-top:4px;text-transform:none;letter-spacing:0;">${esc(message)}</div>
        </div>
        <button type="button" class="icon-btn" id="btn-close-undo-alert" aria-label="Hinweis schließen" title="Hinweis schließen"><span aria-hidden="true">✕</span></button>
      </div>`;
    $('#btn-close-undo-alert', el)?.addEventListener('click', clearUndoAlert);
  }

  function ownershipLabelFor(own) {
    return { physical: 'Physisch', digital: 'Digital', both: 'Beides', library: 'Bücherei' }[own] || 'Ohne';
  }

  function showUndoToast(message) {
    toast(message, {
      kind: 'ok',
      actionLabel: 'Rückgängig',
      actionTitle: 'Letzte Änderung rückgängig machen',
      onAction: async () => {
        clearUndoAlert();
        try {
          const rep = await api.undoBooks();
          if (rep?.conflicts && rep.conflicts.length > 0) {
            const conflictText = rep.conflicts
              .map((c) => `${c.title ? `${c.title}: ` : ''}${c.reason}`)
              .join(', ');
            if (isMounted()) showUndoAlert(conflictText);
            toast(`Rückgängig blockiert: ${conflictText}`, 'error', { duration: 8000 });
            return;
          }
          if (!rep || rep.restored_count === 0) {
            toast('Keine Änderung zum Rückgängigmachen gefunden.', 'info');
            return;
          }
          toast('Änderung rückgängig gemacht.', 'ok');
          if (isMounted()) await ctx.rerender();
        } catch (err) {
          const errMsg = err?.message || 'Rückgängig fehlgeschlagen.';
          if (isMounted()) showUndoAlert(errMsg);
          toast(errMsg, 'error', { duration: 8000 });
        }
      },
    });
  }
  ctx.showUndoToast = showUndoToast;

  function syncDetailPriorityUi() {
    const wl = ctx.wlId && d.shelves.has(ctx.wlId);
    const cfg = priorityConfig(d.status, d.ownership, Boolean(wl));
    const wrap = q('#detail-wl-rank-wrap');
    const row = q('#detail-wl-rank-row');
    const label = q('#detail-wl-rank-label');
    const sel = q('#input-wishlist-rank');
    if (wrap) wrap.hidden = Boolean(cfg.hideField);
    if (row) row.hidden = Boolean(cfg.hideField);
    if (label) label.textContent = cfg.label;
    if (sel) sel.innerHTML = renderPriorityOptions(d.wishlistRank, cfg);
  }
  ctx.syncDetailPriorityUi = syncDetailPriorityUi;

  function renderSessionsBox(sessions) {
    const box = q('#sessions-list-box');
    if (!box) return;
    box.innerHTML = sessionsHtml(sessions);
    box.querySelectorAll('[data-del-session]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const ok = await confirmDialog({
          title: 'Lesedurchgang löschen',
          message: 'Dieser Lesedurchgang wird entfernt.',
          confirmLabel: 'Durchgang löschen',
          danger: true,
        });
        if (!ok) return;
        try {
          await api.deleteSession(book.id, btn.dataset.delSession);
          toast('Lesedurchgang entfernt.', 'ok');
          if (isMounted()) await ctx.rerender();
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    });
  }

  // ─── T26: OPTIONALER LESEPLAN PRO BUCH ───
  const planPanel = q('#detail-plan-panel');
  const planBadgeEl = q('#detail-plan-badge');
  const planTargetEl = q('#input-plan-target');
  const planPauseBtn = q('#btn-plan-pause');
  const planRemoveBtn = q('#btn-plan-remove');
  const planSummaryEl = q('#detail-plan-summary');

  function renderReadingPlan() {
    if (!planPanel || !isMounted()) return;
    const showPlan = d.status === 'unread' || d.status === 'reading';
    planPanel.hidden = !showPlan;
    if (!showPlan) return;

    const hasPlan = Boolean(d.planTargetDate);
    if (planTargetEl && planTargetEl.value !== d.planTargetDate) {
      planTargetEl.value = d.planTargetDate;
    }
    if (planPauseBtn) {
      planPauseBtn.hidden = !hasPlan;
      planPauseBtn.textContent = d.planPaused ? 'Fortsetzen' : 'Pausieren';
      planPauseBtn.setAttribute('aria-pressed', String(d.planPaused));
      planPauseBtn.title = d.planPaused ? 'Pausierten Leseplan fortsetzen' : 'Leseplan pausieren';
    }
    if (planRemoveBtn) {
      planRemoveBtn.hidden = !hasPlan;
    }

    if (planSummaryEl) planSummaryEl.hidden = !hasPlan;
    if (!hasPlan) {
      if (planBadgeEl) planBadgeEl.innerHTML = '';
      return;
    }

    const totalPages = Number.isFinite(book.page_count) && book.page_count > 0 ? book.page_count : null;
    const curPage = getCurPage() ?? 0;
    const remainingPages = totalPages !== null ? Math.max(0, totalPages - curPage) : null;
    const diff = daysUntilDue(d.planTargetDate);

    if (d.planPaused) {
      if (planBadgeEl) planBadgeEl.innerHTML = '<span class="badge badge--nofile">Pausiert</span>';
      if (planSummaryEl) {
        planSummaryEl.textContent = remainingPages !== null
          ? `Leseplan pausiert, Ziel: ${fmtDateDe(d.planTargetDate)}, noch ${remainingPages} ${remainingPages === 1 ? 'Seite' : 'Seiten'} offen.`
          : `Leseplan pausiert, Ziel: ${fmtDateDe(d.planTargetDate)}.`;
      }
      return;
    }

    if (diff === null) {
      if (planBadgeEl) planBadgeEl.innerHTML = '';
      if (planSummaryEl) planSummaryEl.textContent = `Ziel: ${fmtDateDe(d.planTargetDate)}.`;
      return;
    }

    if (diff < 0) {
      if (planBadgeEl) planBadgeEl.innerHTML = '<span class="badge badge--abandoned">Überschritten</span>';
      if (planSummaryEl) {
        planSummaryEl.textContent = remainingPages !== null
          ? `Zieldatum am ${fmtDateDe(d.planTargetDate)} überschritten (${remainingPages} Restseiten). Datum oben einfach verschieben.`
          : `Zieldatum am ${fmtDateDe(d.planTargetDate)} überschritten. Datum oben einfach verschieben.`;
      }
      return;
    }

    if (diff === 0) {
      if (planBadgeEl) planBadgeEl.innerHTML = '<span class="badge badge--library">Heute</span>';
      if (planSummaryEl) {
        if (remainingPages === 0) {
          planSummaryEl.textContent = `Zieldatum heute (${fmtDateDe(d.planTargetDate)}), alle Seiten erreicht.`;
        } else if (remainingPages !== null) {
          planSummaryEl.textContent = `Zieldatum heute (${fmtDateDe(d.planTargetDate)}), noch ${remainingPages} ${remainingPages === 1 ? 'Seite' : 'Seiten'}.`;
        } else {
          planSummaryEl.textContent = `Zieldatum ist heute (${fmtDateDe(d.planTargetDate)}).`;
        }
      }
      return;
    }

    if (planBadgeEl) planBadgeEl.innerHTML = '<span class="badge badge--reading">Aktiv</span>';
    if (planSummaryEl) {
      if (remainingPages === 0) {
        planSummaryEl.textContent = `Alle Seiten erreicht, Ziel: ${fmtDateDe(d.planTargetDate)} (noch ${diff} ${diff === 1 ? 'Tag' : 'Tage'}).`;
      } else if (remainingPages !== null) {
        const perDay = Math.ceil(remainingPages / diff);
        planSummaryEl.textContent = `Richtwert: ca. ${perDay} ${perDay === 1 ? 'Seite' : 'Seiten'}/Tag (${remainingPages} Restseiten in ${diff} ${diff === 1 ? 'Tag' : 'Tagen'} bis ${fmtDateDe(d.planTargetDate)}).`;
      } else {
        planSummaryEl.textContent = `Noch ${diff} ${diff === 1 ? 'Tag' : 'Tage'} bis ${fmtDateDe(d.planTargetDate)} (Seitenzahl fehlt für Tagesbedarf).`;
      }
    }
  }
  ctx.renderReadingPlan = renderReadingPlan;

  async function savePlanUpdate(payload, feedbackMsg) {
    if (!isMounted()) return;
    const controls = [planTargetEl, planPauseBtn, planRemoveBtn].filter(Boolean);
    controls.forEach((el) => { el.disabled = true; });
    try {
      const saved = await api.setReadingPlan(book.id, payload);
      if (!isMounted()) return;
      d.planTargetDate = saved.plan_target_date || '';
      d.planPaused = Boolean(saved.plan_paused);
      book.plan_target_date = saved.plan_target_date ?? null;
      book.plan_paused = d.planPaused;
      const idx = (ctx.state.books || []).findIndex((x) => x.id === book.id);
      if (idx >= 0) {
        ctx.state.books[idx] = {
          ...ctx.state.books[idx],
          plan_target_date: book.plan_target_date,
          plan_paused: d.planPaused,
        };
      }
      renderReadingPlan();
      if (feedbackMsg) toast(feedbackMsg, 'ok');
    } catch (err) {
      if (isMounted()) {
        if (planTargetEl) planTargetEl.value = d.planTargetDate;
        renderReadingPlan();
        toast(err?.message || 'Leseplan konnte nicht gespeichert werden.', 'error');
      }
    } finally {
      controls.forEach((el) => { el.disabled = false; });
    }
  }

  renderReadingPlan();

  planTargetEl?.addEventListener('change', () => {
    const nextDate = planTargetEl.value.trim();
    if (!nextDate) {
      savePlanUpdate({ target_date: null, paused: false }, 'Leseplan entfernt.');
    } else {
      savePlanUpdate({ target_date: nextDate, paused: d.planPaused }, 'Zieldatum gespeichert.');
    }
  });
  planPauseBtn?.addEventListener('click', () => {
    if (!d.planTargetDate) return;
    const nextPaused = !d.planPaused;
    savePlanUpdate(
      { target_date: d.planTargetDate, paused: nextPaused },
      nextPaused ? 'Leseplan pausiert.' : 'Leseplan fortgesetzt.',
    );
  });
  planRemoveBtn?.addEventListener('click', () => {
    savePlanUpdate({ target_date: null, paused: false }, 'Leseplan entfernt.');
  });

  /** Übernimmt einen Stand (z. B. aus der Sync-Diagnose) in die Felder dieses Teils. */
  function applyResolvedReadingToForm(freshBook, rs) {
    if (!isMounted()) return;
    const startedEl = q('#input-started');
    const finishedEl = q('#input-finished');
    const curPageEl = q('#input-curpage');
    if (freshBook) {
      syncBookInState(ctx.state, freshBook);
      d.status = freshBook.status;
      d.ownership = freshBook.ownership || 'none';
      if (startedEl) startedEl.value = freshBook.started_at || '';
      if (finishedEl) finishedEl.value = freshBook.finished_at || '';
      if (curPageEl) curPageEl.value = freshBook.current_page ?? '';
      d.planTargetDate = freshBook.plan_target_date || '';
      d.planPaused = Boolean(freshBook.plan_paused);
      renderSessionsBox(freshBook.sessions);
    } else if (rs) {
      d.status = rs.status || d.status;
      if (curPageEl) curPageEl.value = rs.current_page ?? '';
      if ('plan_target_date' in rs) d.planTargetDate = rs.plan_target_date || '';
      if ('plan_paused' in rs) d.planPaused = Boolean(rs.plan_paused);
    }
    lastSavedState = {
      status: d.status,
      ownership: d.ownership,
      current_page: curPageEl?.value.trim() ? Number(curPageEl.value.trim()) : null,
    };
    savedBase = {
      ...savedBase,
      ...lastSavedState,
      started_at: startedEl?.value || null,
      finished_at: finishedEl?.value || null,
    };
    q('#status-seg')?.querySelectorAll('[data-st]').forEach((b) => {
      b.setAttribute('aria-pressed', String(b.dataset.st === d.status));
    });
    ctx.syncOwnershipSubfields?.();
    ctx.syncOwnershipSeg?.();
    ctx.refreshHero();
    syncDetailPriorityUi();
    renderReadingPlan();
  }
  ctx.applyResolvedReadingToForm = applyResolvedReadingToForm;

  async function saveReadingState(silent = true, ratingChanged = false, statusChanged = false) {
    if (!isMounted()) return;
    const hintEl = q('#reading-saved-hint');
    const startedEl = q('#input-started');
    const finishedEl = q('#input-finished');
    const curPageEl = q('#input-curpage');
    const notesEl = q('#input-notes');
    const dueEl = q('#input-library-due');
    const lentToEl = q('#input-lent-to');
    const lentAtEl = q('#input-lent-at');
    if (hintEl) hintEl.textContent = 'Speichert …';
    clearUndoAlert();
    try {
      const cpRaw = curPageEl.value.trim();
      const sentNotes = notesEl.value;
      const sentRating = d.rating;
      const saved = await api.updateReading(book.id, {
        status: d.status,
        ownership: d.ownership,
        rating: sentRating,
        current_page: cpRaw ? Number(cpRaw) : null,
        started_at: startedEl.value || null,
        finished_at: finishedEl.value || null,
        notes: sentNotes,
        is_private: d.private,
        wishlist_rank: d.wishlistRank,
        library_due_at: dueEl?.value || null,
        lent_to: lentToEl?.value.trim() || null,
        lent_at: lentAtEl?.value || null,
        activity_date: activityDate(),
        base: savedBase,
      });
      if (!isMounted()) return;
      // Die Basis muss dem entsprechen, was das Formular zeigt; die Bewertung wird unten nicht übernommen.
      savedBase = { ...readingBase(saved), rating: sentRating };
      // Andernorts geänderte Notizen übernehmen, solange hier niemand weitergeschrieben hat.
      if (notesEl.value === sentNotes && 'notes' in saved) notesEl.value = saved.notes || '';
      else savedBase.notes = sentNotes;

      const didStatusChange = saved.status !== lastSavedState.status;
      const didOwnershipChange = (saved.ownership || 'none') !== lastSavedState.ownership;
      const didPageChange = (saved.current_page ?? null) !== lastSavedState.current_page;
      lastSavedState = {
        status: saved.status,
        ownership: saved.ownership || 'none',
        current_page: saved.current_page ?? null,
      };

      d.status = saved.status;
      d.ownership = saved.ownership || d.ownership;
      if ('wishlist_rank' in saved) d.wishlistRank = saved.wishlist_rank ?? null;
      d.private = Boolean(saved.is_private);
      startedEl.value = saved.started_at || '';
      finishedEl.value = saved.finished_at || '';
      curPageEl.value = saved.current_page ?? '';
      if (dueEl) dueEl.value = saved.library_due_at || '';
      if (lentToEl) lentToEl.value = saved.lent_to || '';
      if (lentAtEl) lentAtEl.value = saved.lent_at || '';
      ctx.syncOwnershipSubfields?.();
      ctx.refreshHero();
      syncDetailPriorityUi();
      if ('plan_target_date' in saved) d.planTargetDate = saved.plan_target_date || '';
      if ('plan_paused' in saved) d.planPaused = Boolean(saved.plan_paused);
      book.current_page = saved.current_page;
      book.plan_target_date = saved.plan_target_date ?? null;
      book.plan_paused = Boolean(saved.plan_paused);
      renderReadingPlan();
      if (hintEl) hintEl.textContent = 'Gespeichert';

      const stateBookIdx = (ctx.state.books || []).findIndex((x) => x.id === book.id);
      if (stateBookIdx >= 0) {
        ctx.state.books[stateBookIdx] = {
          ...ctx.state.books[stateBookIdx],
          status: saved.status,
          ownership: saved.ownership,
          rating: saved.rating,
          current_page: saved.current_page,
          current_chapter: saved.current_chapter,
          started_at: saved.started_at,
          finished_at: saved.finished_at,
          is_private: saved.is_private,
          wishlist_rank: saved.wishlist_rank,
          library_due_at: saved.library_due_at,
          lent_to: saved.lent_to,
          lent_at: saved.lent_at,
          plan_target_date: saved.plan_target_date ?? null,
          plan_paused: Boolean(saved.plan_paused),
        };
      }

      if (didStatusChange || didOwnershipChange || didPageChange) {
        const undoMsg = didStatusChange
          ? `Status auf „${statusLabel(saved.status)}“ geändert.`
          : didOwnershipChange
            ? `Besitzart auf „${ownershipLabelFor(saved.ownership)}“ geändert.`
            : `Lesefortschritt gespeichert${saved.current_page != null ? ` (S. ${saved.current_page})` : ''}.`;
        showUndoToast(undoMsg);
      } else if (!silent) {
        toast('Gespeichert.', 'ok');
      }

      if (ratingChanged || statusChanged || didStatusChange || didOwnershipChange) {
        try {
          const freshDetail = await api.getBook(book.id);
          if (!isMounted()) return;
          syncBookInState(ctx.state, freshDetail);
          d.shelves = new Set(freshDetail.shelf_ids || []);
          root.querySelectorAll('[data-sid]').forEach((b) => {
            b.setAttribute('aria-pressed', String(d.shelves.has(b.dataset.sid)));
          });
          syncDetailPriorityUi();
          const histBox = q('#rating-history-box');
          if (histBox) histBox.innerHTML = renderRatingHistoryHtml(freshDetail.rating_history);
          const histSec = q('#rating-history-section');
          if (histSec) histSec.hidden = !(freshDetail.rating_history || []).length;
          renderSessionsBox(freshDetail.sessions);
        } catch { /* ignore detail refresh error */ }
      }

      if (ctx.isLoaded?.('verwaltung') && ctx.shouldShowSyncDiag?.()) {
        ctx.loadSyncDiagnosis?.();
      }
    } catch (err) {
      if (!isMounted()) return;
      if (hintEl) hintEl.textContent = 'Speichern fehlgeschlagen';
      toast(err.message, 'error');
    }
  }
  ctx.saveReadingState = saveReadingState;

  function bindStarPicker() {
    const picker = q('#star-picker');
    picker.innerHTML = renderHalfStars(d.rating || 0);
    q('#rating-readout').textContent = d.rating ? fmtStars(d.rating) : '–';
    q('#btn-clear-rating').hidden = !d.rating;
    picker.querySelectorAll('[data-star]').forEach((b) => {
      b.addEventListener('click', () => {
        d.rating = nextStarRating(Number(b.dataset.star), d.rating);
        bindStarPicker();
        saveReadingState(true, true);
      });
    });
  }
  bindStarPicker();

  q('#btn-rate-minus').addEventListener('click', () => {
    d.rating = d.rating ? Math.max(2, d.rating - 1) : 2;
    bindStarPicker();
    saveReadingState(true, true);
  });
  q('#btn-rate-plus').addEventListener('click', () => {
    d.rating = d.rating ? Math.min(10, d.rating + 1) : 6;
    bindStarPicker();
    saveReadingState(true, true);
  });
  q('#btn-clear-rating').addEventListener('click', () => {
    d.rating = null;
    bindStarPicker();
    saveReadingState(true, true);
  });

  async function startReread() {
    const ok = await confirmDialog({
      title: 'Neuen Lesedurchgang starten',
      message: 'Ein neuer Lesedurchgang (Re-Read) wird gestartet. Der abgeschlossene Durchgang bleibt im Verlauf gespeichert.',
      confirmLabel: 'Durchgang starten',
    });
    if (!ok) return;
    try {
      await api.startReread(book.id);
      toast('Neuer Lesedurchgang gestartet.', 'ok');
      if (isMounted()) await ctx.rerender();
    } catch (err) {
      toast(err.message, 'error');
    }
  }
  ctx.startReread = startReread;
  q('#btn-start-reread')?.addEventListener('click', startReread);

  q('#btn-toggle-add-session')?.addEventListener('click', () => {
    const form = q('#session-add-form');
    if (form) form.hidden = !form.hidden;
  });
  q('#session-add-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const rVal = q('#ses-rating').value;
      await api.createSession(book.id, {
        started_at: q('#ses-start').value || null,
        finished_at: q('#ses-end').value || null,
        rating: rVal ? Number(rVal) : null,
        notes: q('#ses-notes').value.trim() || null,
      });
      toast('Lesedurchgang gespeichert.', 'ok');
      if (isMounted()) await ctx.rerender();
    } catch (err) {
      toast(err.message, 'error');
    }
  });
  root.querySelectorAll('[data-del-session]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const ok = await confirmDialog({
        title: 'Lesedurchgang löschen',
        message: 'Dieser Lesedurchgang wird entfernt.',
        confirmLabel: 'Durchgang löschen',
        danger: true,
      });
      if (!ok) return;
      try {
        await api.deleteSession(book.id, btn.dataset.delSession);
        toast('Lesedurchgang entfernt.', 'ok');
        if (isMounted()) await ctx.rerender();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  });

  q('#status-seg').querySelectorAll('[data-st]').forEach((btn) => {
    btn.addEventListener('click', () => {
      d.wishlistRank = rankAfterStatus(d.status, btn.dataset.st, d.wishlistRank);
      d.status = btn.dataset.st;
      q('#status-seg').querySelectorAll('[data-st]').forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
      const startedEl = q('#input-started');
      const finishedEl = q('#input-finished');
      const curPageEl = q('#input-curpage');
      if (d.status === 'unread') {
        startedEl.value = '';
        finishedEl.value = '';
        curPageEl.value = '';
      } else if (d.status === 'reading') {
        if (!startedEl.value) startedEl.value = todayStr;
        finishedEl.value = '';
      } else if (d.status === 'read') {
        if (!finishedEl.value) finishedEl.value = todayStr;
        if (book.page_count) curPageEl.value = String(book.page_count);
      } else if (d.status === 'abandoned') {
        finishedEl.value = '';
      }
      ctx.refreshHero();
      syncDetailPriorityUi();
      renderReadingPlan();
      saveReadingState(true, false, true);
      // Lesedurchgang-Knopf folgt dem Status
      const rr = q('#btn-start-reread');
      if (rr) rr.hidden = d.status !== 'read';
    });
  });

  const startedEl = q('#input-started');
  const finishedEl = q('#input-finished');
  const curPageEl = q('#input-curpage');
  const notesEl = q('#input-notes');
  startedEl.addEventListener('change', () => saveReadingState(true, false));
  finishedEl.addEventListener('change', () => saveReadingState(true, false));
  curPageEl.addEventListener('input', () => { renderReadingPlan(); ctx.refreshHero(); });
  curPageEl.addEventListener('change', () => {
    renderReadingPlan();
    saveReadingState(true, false);
  });
  notesEl.addEventListener('blur', () => saveReadingState(true, false));
  q('#input-wishlist-rank')?.addEventListener('change', (e) => {
    d.wishlistRank = e.target.value ? Number(e.target.value) : null;
    saveReadingState(true, false);
  });

  q('#reading-form').addEventListener('submit', (e) => {
    e.preventDefault();
    saveReadingState(false, false);
  });

  renderReadingPlan();
  ctx.refreshHero();
}
