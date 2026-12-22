// Übersicht (#/dashboard) als Widget-Fläche. Die Widgets und ihre Daten stehen in `widgets.js`;
// hier liegen Layout (Server: GET/PUT /api/me/widgets), Anpassen-Modus und das Lese-Panel "Heute gelesen".

import { api } from './api.js';
import { goalProgress } from './goals.js';
import { todayIso } from './dates.js';
import { WIDGETS, DEFAULT_LAYOUT, SIZE_LABELS, normalizeLayout, availableSizes, canAddAgain, previewOpt, esc, fmtDate, WIDGET_IDS, isTall } from './widgets.js';
import { confirmDialog } from './ui.js';
import { openDayLog } from './day-log.js';

const $ = (sel, root = document) => root.querySelector(sel);

// Handy (<= 960 px): Lese-Panel startet eingeklappt, damit die Widgets ohne Scrollen sichtbar sind.
const isMobileLayout = () => window.matchMedia('(max-width: 960px)').matches;

export async function renderDashboardView({ viewRoot, books, me, shelves = null, tags = null, toast, onRefresh, onOpenAdd, quoteHtml = '', quoteLong = false, wireQuote = null }) {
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
  const year = new Date().getFullYear();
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

  // Jede Quelle wird genau einmal geladen. Schlägt eine fehl, betrifft das nur die Widgets, die sie brauchen.
  const soft = (p) => p.catch((err) => err);
  const [layoutRes, activityRes, statsRes, meRes, shelvesRes, tagsRes, ...details] = await Promise.all([
    soft(api.getWidgets()),
    soft(api.getActivity(365)),
    soft(api.getStats(year, 'finished')),
    me ? Promise.resolve(me) : soft(api.me()),
    Array.isArray(shelves) ? Promise.resolve(shelves) : soft(api.listShelves()),
    Array.isArray(tags) ? Promise.resolve(tags) : soft(api.listTags()),
    ...needDetailIds.map((id) => soft(api.getBook(id))),
  ]);

  const ok = (v) => (v instanceof Error ? null : v);
  const ctxBase = {
    books,
    year,
    activity: ok(activityRes),
    stats: ok(statsRes),
    me: ok(meRes) || me,
    shelves: ok(shelvesRes),
    tags: ok(tagsRes),
    coverSize: document.documentElement.dataset.coverSize || 'mittel',
    quoteHtml,
    quoteLong,
    wireQuote,
    reading,
    epubFileIds,
    todayStr: todayIso(),
  };
  for (const d of details) {
    const det = ok(d);
    if (!det || !det.id) continue;
    const epubId = Array.isArray(det.files) ? det.files.find((f) => String(f.format || '').toLowerCase() === 'epub')?.id : null;
    if (epubId) epubFileIds.set(det.id, epubId);
  }
  ctxBase.upNext = books
    .filter((b) => b.status !== 'read' && b.status !== 'reading' && b.ownership !== 'none' && b.wishlist_rank != null)
    .sort((a, b) => (b.wishlist_rank || 0) - (a.wishlist_rank || 0) || (b.added_at || '').localeCompare(a.added_at || ''))
    .slice(0, 8);
  ctxBase.goal = goalProgress(ctxBase.stats, year);

  const layoutLoaded = !(layoutRes instanceof Error) && layoutRes?.layout ? layoutRes.layout : null;
  let layout = normalizeLayout(layoutLoaded || DEFAULT_LAYOUT);
  let editing = false;

  const activity = ctxBase.activity;
  const todayDone = activity ? (activity.today_pages > 0 || activity.today_minutes > 0 || activity.today_entries > 0) : false;

  viewRoot.innerHTML = `
    <div class="dash-root">
    <div class="page-head">
      <div class="page-head-titles">
        <span class="meta-label">${esc(fmtDate(ctxBase.todayStr))}</span>
        <h1 class="section-title">ÜBERSICHT</h1>
      </div>
      <div class="page-head-meta">
        <button type="button" class="btn btn--primary btn--sm" id="dash-toggle-log" aria-controls="dash-log-panel" aria-expanded="${todayDone || isMobileLayout() ? 'false' : 'true'}" title="${todayDone ? 'Weiteres Lesen für heute eintragen' : 'Lesefortschritt für heute eintragen'}">
          <span class="only-desktop">${todayDone ? '+ Weiteres Lesen loggen' : '+ Heute gelesen'}</span><span class="only-mobile">Lesen eintragen</span>
        </button>
        <button type="button" class="btn btn--outline btn--sm only-desktop" id="dash-add-book" title="Neues Buch hinzufügen">+ Buch</button>
        <button type="button" class="btn btn--outline btn--sm only-desktop" id="dash-customize" aria-pressed="false" title="Widgets anordnen, verkleinern oder ergänzen (Alt + ↑ und Alt + ↓ verschieben das markierte Widget)">Anpassen</button>
      </div>
    </div>

    <section class="panel dash-log-panel" id="dash-log-panel" ${todayDone || isMobileLayout() ? 'hidden' : ''} aria-label="Lesefortschritt eintragen" style="margin-bottom:24px;">
      <div class="panel-head">
        <div>
          <h2 class="shelf-title">Heute gelesen</h2>
          <span class="meta-label">Auch für vergangene Tage</span>
        </div>
        <button type="button" class="icon-btn" id="dash-close-log" aria-label="Panel schließen" title="Panel schließen"><span aria-hidden="true">✕</span></button>
      </div>
      <form id="dash-log-form" style="display:flex;flex-direction:column;gap:12px;">
        <div class="form-grid">
          <div class="field">
            <label for="dl-book-search">Buch</label>
            <input type="search" id="dl-book-search" class="input" list="dl-book-list" placeholder="Allgemeines Lesen (oder Buch suchen …)" autocomplete="off" style="width:100%;" />
            <input type="hidden" id="dl-book" value="" />
            <datalist id="dl-book-list">
              ${reading.map((b) => `<option value="[Liest] ${esc(b.title)}" data-id="${esc(b.id)}"></option>`).join('')}
              ${books.filter((b) => b.status !== 'reading').map((b) => `<option value="${esc(b.title)}" data-id="${esc(b.id)}"></option>`).join('')}
            </datalist>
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
            <input type="date" id="dl-date" class="input" value="${esc(ctxBase.todayStr)}" />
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

    <div class="dash-edit-bar" id="dash-edit-bar" hidden>
      <span class="meta-label">Anpassen: Widget ziehen, mit den Pfeilen verschieben oder die Größe S, M, L wählen.</span>
      <button type="button" class="btn btn--outline btn--sm" id="dash-reset" title="Standardanordnung wiederherstellen">Zurücksetzen</button>
    </div>

    <div class="dash-gallery-host" id="dash-gallery-host" hidden></div>
    <div class="dash-grid" id="dash-grid" aria-label="Widgets der Übersicht"></div>
    <button type="button" class="dash-customize-foot only-mobile" id="dash-customize-foot" aria-pressed="false">Anpassen</button>
    </div>
  `;

  const root = $('.dash-root', viewRoot);
  const grid = $('#dash-grid', viewRoot);
  const galleryHost = $('#dash-gallery-host', viewRoot);
  const editBar = $('#dash-edit-bar', viewRoot);
  const customizeBtn = $('#dash-customize', viewRoot);
  const customizeFoot = $('#dash-customize-foot', viewRoot);
  // Auf dem Handy liegt „Anpassen“ am Ende der Widgets; der Knopf im Kopf ist dort ausgeblendet.
  customizeFoot?.addEventListener('click', () => customizeBtn.click());

  const save = async () => {
    try {
      await api.putWidgets(layout);
    } catch (err) {
      toast?.(err.message || 'Anordnung konnte nicht gespeichert werden.', 'error');
    }
  };
  const persist = () => { save(); };

  const widgetError = (id, err) => `
    <div class="alert-box dash-w-error" role="alert">
      <strong>Dieses Widget konnte nicht geladen werden</strong>
      <span class="meta-label">${esc(err?.message || 'Unbekannter Fehler.')}</span>
      <button type="button" class="btn btn--outline btn--sm" data-widget-retry="${esc(id)}" title="Übersicht erneut laden">Erneut versuchen</button>
    </div>`;

  // Rendert den Inhalt eines Widgets. Fehler bleiben auf dieses Widget beschränkt.
  const renderBody = (slot, extra = {}) => {
    const def = WIDGETS[slot.id];
    const ctx = { ...ctxBase, ...extra };
    try {
      return { html: def.render(ctx, slot), error: null };
    } catch (err) {
      return { html: widgetError(slot.id, err), error: err };
    }
  };

  const wireBody = (card, slot, idx) => {
    const def = WIDGETS[slot.id];
    const body = card.querySelector('[data-body]');
    if (body.querySelector('.dash-w-error')) return;
    const helpers = {
      rerenderBody: (extra) => {
        const r = renderBody(slot, extra);
        body.innerHTML = r.html;
        if (!r.error) def.wire?.(body, { ...ctxBase, ...extra }, slot, helpers);
      },
      setOpt: (value) => {
        if (value) slot.opt = value; else delete slot.opt;
        layout[idx] = slot;
        persist();
        helpers.rerenderBody({});
      },
    };
    def.wire?.(body, ctxBase, slot, helpers);
  };

  // Kompakte Leiste über der Kachel: Griff, Pfeile, S/M/L, Entfernen. Ändert die Kachelgröße nicht.
  const toolsHtml = (slot, idx) => {
    const def = WIDGETS[slot.id];
    const sizes = availableSizes(slot.id);
    return `
      <div class="dash-w-tools" role="group" aria-label="${esc(def.title)} anordnen">
        <span class="dash-grip" aria-hidden="true" title="Ziehen zum Verschieben">⠿</span>
        <button type="button" class="dash-tool" data-move="-1" ${idx === 0 ? 'disabled' : ''} aria-label="${esc(def.title)} nach vorn" title="Nach vorn (Alt + ↑)"><span aria-hidden="true">↑</span></button>
        <button type="button" class="dash-tool" data-move="1" ${idx === layout.length - 1 ? 'disabled' : ''} aria-label="${esc(def.title)} nach hinten" title="Nach hinten (Alt + ↓)"><span aria-hidden="true">↓</span></button>
        <span class="dash-seg" role="group" aria-label="Größe">${sizes.map((s) => `<button type="button" class="dash-tool" data-size="${s}" aria-pressed="${slot.size === s}" title="Größe: ${SIZE_LABELS[s]}">${s.toUpperCase()}</button>`).join('')}</span>
        <button type="button" class="dash-tool dash-tool--danger" data-remove aria-label="${esc(def.title)} entfernen" title="Widget entfernen"><span aria-hidden="true">✕</span></button>
      </div>`;
  };

  const cardHtml = (slot, idx) => {
    const def = WIDGETS[slot.id];
    const r = renderBody(slot);
    const tone = def.tone ? ` dash-w--${def.tone}` : '';
    return `
      <section class="dash-w dash-w--${slot.size}${tone} dash-w--${slot.id}${isTall(slot, ctxBase) ? ' dash-w--tall' : ''}${editing ? ' is-editing' : ''}" data-idx="${idx}" data-widget-id="${esc(slot.id)}" ${editing ? 'draggable="true"' : ''} aria-label="${esc(def.title)}">
        <div class="dash-w-head"><h2 class="dash-w-title">${esc(def.title)}</h2></div>
        <div class="dash-w-body" data-body>${r.html}</div>
        ${editing ? toolsHtml(slot, idx) : ''}
      </section>`;
  };

  // Galerie direkt unter der Leiste: echte Vorschauen, Regal und Tag mit Inhalt.
  const galleryHtml = () => {
    const items = WIDGET_IDS.filter((id) => canAddAgain(id) || !layout.some((s) => s.id === id));
    return `
      <div class="dash-gallery" aria-label="Widget hinzufügen">
        <h2 class="dash-gallery-title">Widget hinzufügen</h2>
        <div class="dash-gallery-grid">
          ${items.map((id) => {
            const def = WIDGETS[id];
            const opt = previewOpt(id, ctxBase);
            const preview = renderBody({ id, size: def.def, opt }, {});
            return `
              <div class="dash-gallery-item">
                <div class="dash-gallery-preview dash-w--${def.def}${def.tone ? ` dash-w--${def.tone}` : ''} dash-w--${id}${isTall({ id, size: def.def, opt }, ctxBase) ? ' dash-w--tall' : ''}" aria-hidden="true" inert>
                  <div class="dash-w-body">${preview.html}</div>
                </div>
                <div class="dash-gallery-foot">
                  <span class="file-row-name">${esc(def.title)}</span>
                  <button type="button" class="btn btn--outline btn--sm" data-add="${esc(id)}" aria-label="${esc(def.title)} hinzufügen" title="${esc(def.title)} hinzufügen">Hinzufügen</button>
                </div>
              </div>`;
          }).join('')}
        </div>
      </div>`;
  };

  const paint = () => {
    grid.classList.toggle('is-editing', editing);
    editBar.hidden = !editing;
    galleryHost.hidden = !editing;
    customizeBtn.setAttribute('aria-pressed', String(editing));
    customizeBtn.textContent = editing ? 'Fertig' : 'Anpassen';
    if (customizeFoot) {
      customizeFoot.textContent = editing ? 'Fertig' : 'Anpassen';
      customizeFoot.setAttribute('aria-pressed', String(editing));
    }
    galleryHost.innerHTML = editing ? galleryHtml() : '';
    grid.innerHTML = layout.map((slot, i) => cardHtml(slot, i)).join('');
    grid.querySelectorAll('[data-widget-id]').forEach((card) => {
      const idx = Number(card.dataset.idx);
      wireBody(card, layout[idx], idx);
    });
  };

  const moveSlot = (from, to, focusAfter = true) => {
    if (to < 0 || to >= layout.length || from === to) return;
    const [item] = layout.splice(from, 1);
    layout.splice(to, 0, item);
    persist();
    paint();
    if (focusAfter) grid.querySelector(`[data-idx="${to}"] [data-move="${to > from ? 1 : -1}"]`)?.focus();
  };

  customizeBtn.addEventListener('click', () => {
    editing = !editing;
    paint();
    if (!editing) customizeBtn.focus();
  });
  $('#dash-reset', viewRoot)?.addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: 'Übersicht zurücksetzen',
      message: 'Die Übersicht wird auf die Standardanordnung zurückgesetzt.',
      confirmLabel: 'Zurücksetzen',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.putWidgets(null);
      layout = normalizeLayout(DEFAULT_LAYOUT);
      paint();
      toast?.('Übersicht zurückgesetzt.', 'ok');
    } catch (err) {
      toast?.(err.message, 'error');
    }
  });

  root.addEventListener('click', async (e) => {
    const t = e.target instanceof Element ? e.target : null;
    if (!t) return;
    const card = t.closest('[data-widget-id]');
    const idx = card ? Number(card.dataset.idx) : -1;

    if (t.closest('[data-widget-retry]')) {
      await renderDashboardView({ viewRoot, books, me, toast, onRefresh, onOpenAdd, quoteHtml, quoteLong, wireQuote });
      return;
    }
    const add = t.closest('[data-add]');
    if (add) {
      const id = add.dataset.add;
      const slot = { id, size: WIDGETS[id].def };
      const opt = previewOpt(id, ctxBase);
      if (canAddAgain(id) && opt) slot.opt = opt;
      layout.push(slot);
      persist();
      paint();
      return;
    }
    if (idx >= 0 && t.closest('[data-remove]')) {
      layout.splice(idx, 1);
      persist();
      paint();
      return;
    }
    const mv = t.closest('[data-move]');
    if (mv && idx >= 0) {
      moveSlot(idx, idx + Number(mv.dataset.move));
      return;
    }
    const sz = t.closest('[data-size]');
    if (sz && idx >= 0) {
      layout[idx].size = sz.dataset.size;
      persist();
      paint();
      grid.querySelector(`[data-idx="${idx}"] [data-size="${sz.dataset.size}"]`)?.focus();
      return;
    }
    if (t.closest('[data-dash-open-log]')) {
      const p = $('#dash-log-panel', viewRoot);
      if (p) { p.hidden = false; $('#dash-toggle-log', viewRoot)?.setAttribute('aria-expanded', 'true'); $('#dl-pages', viewRoot)?.focus(); }
      return;
    }
    const dayBtn = t.closest('[data-day-log]');
    if (dayBtn) {
      if (editing) return;
      openDayLog({
        date: dayBtn.dataset.dayLog,
        books,
        estimated: new Set((activity?.daily || []).filter((d) => d.estimated).map((d) => d.date)),
        onChanged: onRefresh,
      });
      return;
    }
    const bump = t.closest('[data-dash-bump]');
    if (bump) {
      const pages = Number(bump.dataset.bumpPages || 15);
      bump.disabled = true;
      try {
        await api.logActivity({ book_id: bump.dataset.dashBump, log_date: ctxBase.todayStr, pages_read: pages, minutes_read: 0, update_book_progress: true });
        toast?.(`+${pages} Seiten geloggt.`, 'ok');
        await onRefresh?.();
      } catch (err) {
        toast?.(err.message, 'error');
        bump.disabled = false;
      }
      return;
    }
    const del = t.closest('[data-del-log]');
    if (del) {
      try {
        await api.deleteActivity(del.dataset.delLog);
        toast?.('Eintrag entfernt.', 'ok');
        await onRefresh?.();
      } catch (err) {
        toast?.(err.message, 'error');
      }
    }
  });

  root.addEventListener('submit', async (e) => {
    const form = e.target instanceof Element ? e.target.closest('[data-page-form]') : null;
    if (!form) return;
    e.preventDefault();
    const book = books.find((b) => b.id === form.dataset.pageForm);
    const page = Number(form.elements.page.value);
    if (!Number.isInteger(page) || page < 1 || (book?.page_count && page > book.page_count)) {
      toast?.(book?.page_count ? `Bitte eine Seite von 1 bis ${book.page_count} eintragen.` : 'Bitte eine Seite ab 1 eintragen.', 'error');
      form.elements.page.focus();
      return;
    }
    const btn = form.querySelector('[type="submit"]');
    btn.disabled = true;
    try {
      const saved = await api.setBookPage(book.id, { page });
      await onRefresh?.();
      toast?.(saved.status === 'read' ? 'Letzte Seite erreicht, Buch beendet.' : `Seite ${page} gespeichert.`, {
        kind: 'ok',
        actionLabel: 'Rückgängig',
        actionTitle: 'Seitenstand zurücksetzen',
        onAction: async () => {
          try {
            const rep = await api.undoBooks();
            toast?.(rep?.restored_count ? 'Rückgängig gemacht.' : (rep?.conflicts?.[0]?.reason || 'Nichts zum Rückgängigmachen gefunden.'), rep?.restored_count ? 'ok' : 'error');
            await onRefresh?.();
          } catch (err) {
            toast?.(err.message, 'error');
          }
        },
      });
    } catch (err) {
      btn.disabled = false;
      toast?.(err.message, 'error');
    }
  });

  // Tastatur und Ziehen im Anpassen-Modus.
  root.addEventListener('keydown', (e) => {
    if (!editing || !e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    const card = e.target instanceof Element ? e.target.closest('[data-widget-id]') : null;
    if (!card) return;
    e.preventDefault();
    const idx = Number(card.dataset.idx);
    moveSlot(idx, idx + (e.key === 'ArrowUp' ? -1 : 1));
  });
  let dragFrom = -1;
  root.addEventListener('dragstart', (e) => {
    const card = e.target instanceof Element ? e.target.closest('[data-widget-id]') : null;
    if (!editing || !card) return;
    dragFrom = Number(card.dataset.idx);
    e.dataTransfer?.setData('text/plain', String(dragFrom));
    if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
  });
  root.addEventListener('dragover', (e) => {
    if (editing && e.target instanceof Element && e.target.closest('[data-widget-id]')) e.preventDefault();
  });
  root.addEventListener('drop', (e) => {
    const card = e.target instanceof Element ? e.target.closest('[data-widget-id]') : null;
    if (!editing || !card || dragFrom < 0) return;
    e.preventDefault();
    const to = Number(card.dataset.idx);
    const from = dragFrom;
    dragFrom = -1;
    moveSlot(from, to, false);
  });

  // Lese-Panel "Heute gelesen"
  $('#dash-toggle-log', viewRoot)?.addEventListener('click', () => {
    const p = $('#dash-log-panel', viewRoot);
    if (p) {
      p.hidden = !p.hidden;
      $('#dash-toggle-log', viewRoot)?.setAttribute('aria-expanded', String(!p.hidden));
      if (!p.hidden) $('#dl-pages', viewRoot)?.focus();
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

  const dlBookMap = new Map();
  for (const b of reading) dlBookMap.set(`[Liest] ${b.title}`, b.id);
  for (const b of books) {
    if (b.status !== 'reading' && !dlBookMap.has(b.title)) dlBookMap.set(b.title, b.id);
    if (!dlBookMap.has(b.title)) dlBookMap.set(b.title, b.id);
  }
  const dlSearch = $('#dl-book-search', viewRoot);
  const dlHidden = $('#dl-book', viewRoot);
  dlSearch?.addEventListener('input', () => {
    if (dlHidden) dlHidden.value = dlBookMap.get(dlSearch.value.trim()) || '';
  });

  $('#dash-log-form', viewRoot)?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const pages = Number($('#dl-pages', viewRoot).value || 0);
    const minutes = Number($('#dl-minutes', viewRoot).value || 0);
    const rawSearch = dlSearch?.value.trim() || '';
    const bookId = (dlHidden?.value || dlBookMap.get(rawSearch)) || null;
    if (rawSearch && !bookId) {
      toast('Bitte ein Buch aus der Liste auswählen oder Feld leer lassen.', 'error');
      return;
    }
    const logDate = $('#dl-date', viewRoot).value || ctxBase.todayStr;
    if (pages <= 0 && minutes <= 0) {
      toast('Bitte Seiten oder Minuten eingeben.', 'error');
      return;
    }
    const subBtn = $('#dl-submit', viewRoot);
    if (subBtn) subBtn.disabled = true;
    try {
      await api.logActivity({ book_id: bookId, log_date: logDate, pages_read: pages, minutes_read: minutes, update_book_progress: true });
      toast('Lese-Eintrag gespeichert.', 'ok');
      await onRefresh?.();
    } catch (err) {
      toast(err.message, 'error');
      if (subBtn) subBtn.disabled = false;
    }
  });

  paint();
}
