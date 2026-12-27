// Kopf der Buchseite: Zurück, Cover, Titel, Autor, Reihe, Lesestand und die Hauptaktion.
// Bleibt über allen Teilen stehen und zeigt nur, was zum Zustand des Buches passt.

import { html } from '/kit/js/dom.js';
import { joinHtml } from './html.js';
import { mountTimerButton } from './reading-timer.js';
import { $, renderCoverMarkup, statusLabel } from './ui.js';

function firstEpub(book) {
  return (book.files || []).find((f) => f.format === 'epub') || null;
}

export function renderHeroHtml(book, back) {
  const authors = (book.authors && book.authors.length)
    ? joinHtml(book.authors.map((a) => html`<button type="button" class="author-link" data-author="${a}" title="Alle Bücher von ${a} anzeigen">${a}</button>`), ', ')
    : 'Unbekannter Autor';
  const epub = firstEpub(book);
  return html`
    <a href="${back.href}" class="detail-back" data-nav-back><span aria-hidden="true">←</span> ${back.label}</a>

    <header class="book-head">
      <div class="book-head-cover">
        <div class="book-cover-frame">${renderCoverMarkup(book, false)}</div>
      </div>
      <div class="book-head-info">
        <h1 class="detail-title">${book.title}</h1>
        ${book.subtitle ? html`<p class="detail-subtitle">${book.subtitle}</p>` : ''}
        <p class="detail-authors">${authors}</p>
        ${book.series ? html`<p class="meta-label book-series">Reihe: ${book.series}${book.series_index ? ' #' + book.series_index : ''}</p>` : ''}
        ${book.is_mine === false ? html`<p class="meta-label">Geteilt von ${book.owner_name || 'anderem Nutzer'}</p>` : ''}
        <p class="book-progress" id="detail-progress-text" aria-live="polite"></p>
        <div class="book-progress-bar" aria-hidden="true"><span id="detail-progress-fill"></span></div>
      </div>
    </header>

    <div class="book-head-actions rt-book-start" id="detail-hero-actions">
      <a class="btn btn--primary" id="btn-hero-read" href="${epub ? `#/read/${book.id}/${epub.id}` : '#/'}" title="EPUB im integrierten Browser-Reader öffnen" hidden>Lesen</a>
      <button type="button" class="btn btn--primary" id="btn-hero-reread" title="Neuen Lesedurchgang für dieses Buch starten" hidden>Nochmal lesen</button>
      <button type="button" class="btn btn--outline" id="btn-timer-start" title="Lesezeit mit Timer erfassen" hidden>Timer starten</button>
      ${epub ? html`<a class="btn btn--outline" href="#/hoeren/${book.id}/${epub.id}" title="EPUB vorlesen lassen und zum Hören ohne Netz speichern">Anhören</a>` : ''}
      <button type="button" class="btn btn--outline" id="btn-hero-curpage" title="Aktuelle Seite im Teil Lesen eintragen" hidden>Seite eintragen</button>
    </div>`;
}

/** Zeigt die eine Lesestand-Angabe und den Balken; gibt den Zustand für die Hauptaktion zurück. */
function progressFor(ctx) {
  const { book, d } = ctx;
  const total = Number.isFinite(book.page_count) && book.page_count > 0 ? book.page_count : null;
  const cur = ctx.getCurPage ? ctx.getCurPage() : (book.current_page ?? null);
  if (d.status === 'read') return { text: 'Gelesen', ratio: 1, cur };
  if (cur && total) return { text: `Seite ${cur} von ${total}`, ratio: Math.min(cur / total, 1), cur };
  if (cur) return { text: `Seite ${cur}`, ratio: 0, cur };
  return { text: statusLabel(d.status), ratio: 0, cur };
}

/** Passt Text, Balken und die Hauptaktion an den aktuellen Zustand an, ohne Knöpfe neu zu erzeugen. */
export function refreshHero(ctx) {
  const root = ctx.viewRoot;
  const textEl = root.querySelector('#detail-progress-text');
  if (!textEl) return;
  const { book, d } = ctx;
  const prog = progressFor(ctx);
  textEl.textContent = prog.text;
  const fill = root.querySelector('#detail-progress-fill');
  if (fill) fill.style.setProperty('--value', `${Math.round(prog.ratio * 100)}%`);

  const hasEpub = Boolean(firstEpub(book));
  const isRead = d.status === 'read';
  const readLink = root.querySelector('#btn-hero-read');
  const reread = root.querySelector('#btn-hero-reread');
  const timer = root.querySelector('#btn-timer-start');
  const curBtn = root.querySelector('#btn-hero-curpage');
  if (!readLink || !reread || !timer || !curBtn) return;

  let showRead = false;
  let showReread = false;
  let showCur = false;
  let timerPrimary = false;

  if (isRead) {
    showRead = hasEpub;
    showReread = !hasEpub;
    readLink.textContent = 'Nochmal lesen';
  } else if (hasEpub) {
    showRead = true;
    readLink.textContent = (d.status === 'reading' || prog.cur) ? 'Weiterlesen' : 'Lesen';
  } else {
    timerPrimary = true;
    showCur = d.status === 'reading';
  }

  const readPrimary = showRead;
  readLink.hidden = !showRead;
  readLink.className = `btn ${readPrimary ? 'btn--primary' : 'btn--outline'}`;
  reread.hidden = !showReread;
  curBtn.hidden = !showCur;
  timer.hidden = false;
  timer.className = `btn ${timerPrimary ? 'btn--primary' : 'btn--outline'}`;
}

export function bindHero(ctx) {
  const root = ctx.viewRoot;
  ctx.refreshHero = () => refreshHero(ctx);
  root.querySelectorAll('[data-author]').forEach((btn) => {
    btn.addEventListener('click', () => ctx.openAuthorModal(btn.dataset.author));
  });
  $('#btn-hero-reread', root)?.addEventListener('click', () => ctx.startReread());
  $('#btn-hero-curpage', root)?.addEventListener('click', () => {
    ctx.setPart('lesen');
    $('#input-curpage', root)?.focus();
  });
  mountTimerButton($('#btn-timer-start', root), { bookId: ctx.book.id, startLabel: 'Timer starten' });
  refreshHero(ctx);
}
