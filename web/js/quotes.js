// Dedicated Quotes & Favorite Quotes ("Lieblingszitate") Tab, categories, 1-10 ratings,
// Kindle My Clippings.txt & KOReader (.json/.lua) import.

import { html, render } from '/kit/js/dom.js';
import { api } from './api.js';
import { formatDate } from './dates.js';
import { $, confirmDialog } from './ui.js';
import { exportQuotesCsv, exportQuotesMd, sourceLabel } from './quote-export.js';
import { openQuoteReviewDialog } from './quote-review.js';
import { mountCategoryPicker, openCategoryManager, quoteCats, quoteShareButtonHtml, shareQuote } from './quote-tools.js';
import { openEditQuoteModal, parseRatingVal, renderRatingOptions } from './quote-edit.js';

const QUOTES_PAGE_SIZE = 80;

const quotesState = {
  favoritesOnly: false,
  q: '',
  category: '',
  minRating: 0,
  filtersOpen: false,
  sort: 'newest',
  items: [],
  categories: [],
  loaded: false,
  limit: QUOTES_PAGE_SIZE,
};

export const ownCategoryNames = () => quotesState.categories.map((c) => c.name);

/** Nach neuen Zitaten oder Importen: die Liste kann gewachsen sein. */
export async function reloadCategories() {
  quotesState.categories = await api.listQuoteCategories().catch(() => quotesState.categories);
}

export async function renderQuotesView({ viewRoot, books, me, toast, onQuotesChanged }) {
  render(viewRoot, html`
    <div class="page-head">
      <div>
        <h1 class="section-title">Zitate</h1>
      </div>
    </div>
    <div class="state-box"><p class="meta-label">Lade Zitate …</p></div>
  `);

  try {
    const [items, cats] = await Promise.all([
      api.listQuotes(),
      api.listQuoteCategories().catch(() => []),
    ]);
    quotesState.items = items;
    quotesState.categories = cats;
    quotesState.loaded = true;
  } catch (err) {
    render(viewRoot, html`
      <div class="alert-box" role="alert">
        <strong>Zitate konnten nicht geladen werden</strong>
        <span>${err.message}</span>
        <button type="button" class="btn btn--outline btn--sm u-self-start" id="quotes-retry" title="Zitate erneut laden">Erneut versuchen</button>
      </div>`);
    $('#quotes-retry', viewRoot)?.addEventListener('click', () => renderQuotesView({ viewRoot, books, me, toast, onQuotesChanged }));
    return;
  }

  paint({ viewRoot, books, me, toast, onQuotesChanged });
}

function paint({ viewRoot, books, me, toast, onQuotesChanged }) {
  const circleEnabled = Boolean(me && me.auth_mode !== 'none');
  const favCount = quotesState.items.filter((i) => i.is_favorite).length;
  const uncatCount = quotesState.items.filter((i) => !quoteCats(i).length).length;
  const usedKeys = new Set(quotesState.items.flatMap((i) => quoteCats(i).map((c) => c.toLowerCase())));
  const usedCats = ownCategoryNames().filter((c) => usedKeys.has(c.toLowerCase()));
  if (quotesState.category && quotesState.category !== '__none__' && !usedKeys.has(quotesState.category.toLowerCase())) quotesState.category = '';
  const qNorm = quotesState.q.trim().toLowerCase();

  const visible = quotesState.items.filter((item) => {
    if (quotesState.favoritesOnly && !item.is_favorite) return false;
    if (quotesState.category === '__none__') {
      if (quoteCats(item).length) return false;
    } else if (quotesState.category) {
      if (!quoteCats(item).some((c) => c.toLowerCase() === quotesState.category.toLowerCase())) return false;
    }
    if (quotesState.minRating > 0) {
      if (item.rating == null || item.rating < quotesState.minRating) return false;
    }
    if (qNorm) {
      const hay = `${item.quote_text} ${item.book_title} ${(item.book_authors || []).join(' ')} ${item.note || ''} ${quoteCats(item).join(' ')}`.toLowerCase();
      if (!hay.includes(qNorm)) return false;
    }
    return true;
  });

  visible.sort((a, b) => {
    if (quotesState.sort === 'rating') {
      const ra = a.rating ?? -1;
      const rb = b.rating ?? -1;
      if (rb !== ra) return rb - ra;
      if (Number(b.is_favorite) !== Number(a.is_favorite)) return Number(b.is_favorite) - Number(a.is_favorite);
      return String(b.created_at || '').localeCompare(String(a.created_at || ''));
    }
    if (quotesState.sort === 'category') {
      const ca = quoteCats(a).join(', ');
      const cb = quoteCats(b).join(', ');
      if (Boolean(ca) !== Boolean(cb)) return ca ? -1 : 1;
      const cmp = ca.localeCompare(cb, 'de');
      if (cmp !== 0) return cmp;
      return String(b.created_at || '').localeCompare(String(a.created_at || ''));
    }
    if (quotesState.sort === 'book') {
      const cmp = (a.book_title || '').localeCompare(b.book_title || '', 'de');
      if (cmp !== 0) return cmp;
      return String(b.created_at || '').localeCompare(String(a.created_at || ''));
    }
    return String(b.created_at || '').localeCompare(String(a.created_at || ''));
  });

  const filterCount = [quotesState.favoritesOnly, quotesState.category, quotesState.minRating > 0].filter(Boolean).length;
  const sortedBooks = [...(books || [])].sort((a, b) => a.title.localeCompare(b.title, 'de'));

  render(viewRoot, html`
    <div class="page-head">
      <div>
        <h1 class="section-title">Zitate</h1>
      </div>
      <div class="page-head-meta">
        <button type="button" class="btn btn--outline btn--sm" id="btn-quote-add" aria-expanded="false" aria-controls="quote-add-box">Zitat hinzufügen</button>
        <button type="button" class="btn btn--outline btn--sm" id="btn-quote-review" title="Zitate aus deiner Liste wiederholen (höchstens 5 am Tag)">
          Zitate wiederholen
        </button>
      </div>
    </div>

    <section class="panel u-mb-s4" id="quote-add-box" aria-labelledby="quote-add-title" hidden>
      <h2 class="panel-title u-mb-s3" id="quote-add-title">Zitat hinzufügen</h2>
      ${sortedBooks.length ? html`
        <form class="u-flex u-col u-gap-s3" id="quote-add-form">
          <div class="form-grid">
            <div class="field">
              <label for="qa-book">Buch</label>
              <select id="qa-book" class="select u-w-full" required>
                <option value="">Buch auswählen …</option>
                ${sortedBooks.map((b) => html`<option value="${b.id}">${b.title}${b.authors?.length ? ` (${b.authors[0]})` : ''}</option>`)}
              </select>
            </div>
            <div class="field">
              <label for="qa-page">Seite / Position (optional)</label>
              <input type="text" id="qa-page" class="input" placeholder="z. B. S. 142" maxlength="64" />
            </div>
          </div>
          <div class="field">
            <label for="qa-text">Zitat *</label>
            <textarea id="qa-text" class="u-minh-text textarea" required placeholder="Dein Zitat oder deine Lieblingsstelle …"></textarea>
          </div>
          <div class="field">
            <label for="qa-category">Kategorien (optional)</label>
            <div id="qa-categories"></div>
          </div>
          <div class="form-grid">
            <div class="field">
              <label for="qa-rating">Bewertung (1 bis 10)</label>
              <select id="qa-rating" class="select u-w-full">
                ${renderRatingOptions(null)}
              </select>
            </div>
          </div>
          <div class="form-grid u-items-end">
            <div class="field">
              <label for="qa-note">Gedanke / Kontext (optional)</label>
              <input type="text" id="qa-note" class="input" placeholder="Warum dir diese Stelle gefallen hat …" />
            </div>
            <label class="checkbox-row">
              <input type="checkbox" id="qa-fav" checked />
              <span>Als Lieblingszitat (★) markieren</span>
            </label>
            ${circleEnabled ? html`
              <label class="checkbox-row">
                <input type="checkbox" id="qa-shared" />
                <span>Im Lesekreis teilen</span>
              </label>
            ` : ''}
          </div>
          <div class="form-actions">
            <button type="submit" class="btn btn--primary btn--sm" title="Neues Zitat in der Bibliothek speichern">Zitat speichern</button>
          </div>
        </form>
      ` : html`<p class="body-copy">Lege zuerst mindestens ein Buch in deiner Bibliothek an, um Zitate zuzuordnen.</p>`}
    </section>

    <div class="toolbar u-mb-s3">
      <div class="search-field">
        <label class="sr-only" for="quotes-search">Zitate durchsuchen</label>
        <input type="search" id="quotes-search" class="input" value="${quotesState.q}" placeholder="Zitate, Bücher, Autoren, Kategorien oder Notizen …" aria-label="Zitate durchsuchen" />
      </div>
      <button type="button" class="btn btn--outline btn--sm" id="btn-quotes-filter" aria-expanded="${quotesState.filtersOpen}" aria-controls="quotes-filters">Filter${filterCount ? ` (${filterCount})` : ''}</button>
    </div>

    <div class="quotes-filter-row u-mb-s4" id="quotes-filters" ${quotesState.filtersOpen ? '' : 'hidden'}>
      <div class="seg-group" role="group" aria-label="Zitate filtern">
        <button type="button" data-qfilter="all" aria-pressed="${!quotesState.favoritesOnly}" title="Alle Zitate anzeigen">Alle (${quotesState.items.length})</button>
        <button type="button" data-qfilter="fav" aria-pressed="${quotesState.favoritesOnly}" title="Nur Lieblingszitate anzeigen"><span aria-hidden="true">★</span> Favoriten (${favCount})</button>
      </div>
      <div class="quote-cat-bar" role="group" aria-label="Nach Kategorie filtern">
        <button type="button" class="quote-cat-chip${quotesState.category === '' ? ' is-active' : ''}" data-qcat="" aria-pressed="${quotesState.category === '' ? 'true' : 'false'}" title="Filter nach Kategorie zurücksetzen">Alle Kategorien</button>
        ${usedCats.map((cat) => html`
          <button type="button" class="quote-cat-chip${quotesState.category.toLowerCase() === cat.toLowerCase() ? ' is-active' : ''}" data-qcat="${cat}" aria-pressed="${quotesState.category.toLowerCase() === cat.toLowerCase() ? 'true' : 'false'}" title="Nach Kategorie „${cat}“ filtern">${cat}</button>
        `)}
        ${uncatCount > 0 ? html`
          <button type="button" class="quote-cat-chip${quotesState.category === '__none__' ? ' is-active' : ''}" data-qcat="__none__" aria-pressed="${quotesState.category === '__none__' ? 'true' : 'false'}" title="Zitate ohne Kategorie anzeigen">Ohne Kategorie (${uncatCount})</button>
        ` : ''}
        <button type="button" class="btn btn--outline btn--sm" id="btn-manage-cats" title="Eigene Kategorien anlegen, umbenennen und löschen">Kategorien bearbeiten</button>
      </div>
      <div class="quotes-filter-controls">
        <div class="seg-group" role="group" aria-label="Mindestbewertung">
          ${[
            { v: 0, lbl: 'Alle' },
            { v: 7, lbl: '≥ 7' },
            { v: 8, lbl: '≥ 8' },
            { v: 9, lbl: '≥ 9' },
            { v: 10, lbl: '10' },
          ].map((opt) => html`
            <button type="button" data-qminrate="${opt.v}" aria-pressed="${quotesState.minRating === opt.v ? 'true' : 'false'}" title="${opt.v === 0 ? 'Alle Bewertungen anzeigen' : `Zitate mit mindestens ${opt.v} von 10 Punkten anzeigen`}">${opt.lbl}</button>
          `)}
        </div>
        <label class="sr-only" for="quotes-sort">Zitate sortieren</label>
        <select id="quotes-sort" class="select" aria-label="Zitate sortieren">
          <option value="newest"${quotesState.sort === 'newest' ? ' selected' : ''}>Neueste</option>
          <option value="rating"${quotesState.sort === 'rating' ? ' selected' : ''}>Beste Bewertung</option>
          <option value="category"${quotesState.sort === 'category' ? ' selected' : ''}>Kategorie</option>
          <option value="book"${quotesState.sort === 'book' ? ' selected' : ''}>Buch</option>
        </select>
      </div>
    </div>

    ${visible.length ? html`
      <div class="quotes-grid">
        ${visible.slice(0, quotesState.limit).map((q) => html`
          <article class="quote-card${q.is_favorite ? ' is-favorite' : ''}">
            <div class="quote-card-head">
              <a href="#/book/${q.book_id}" class="quote-book-link">
                <strong>${q.book_title}</strong>
                ${q.book_authors?.length ? html`<span class="meta-label">${q.book_authors.join(', ')}</span>` : ''}
              </a>
              <div class="u-flex u-gap-s2 u-items-center u-wrap">
                ${q.rating != null ? html`<span class="quote-rating-badge" title="Bewertung ${q.rating} von 10">${q.rating}/10</span>` : ''}
                ${quoteCats(q).map((c) => html`<button type="button" class="quote-cat-chip" data-qcat="${c}" title="Nach Kategorie ${c} filtern">${c}</button>`)}
                ${circleEnabled ? html`
                  <button type="button" class="btn btn--outline btn--sm" data-share-quote="${q.id}" aria-pressed="${q.is_shared ? 'true' : 'false'}" title="${q.is_shared ? 'Im Lesekreis geteilt (klicken zum Zurückziehen)' : 'Im Lesekreis teilen'}">
                    ${q.is_shared ? 'Im Lesekreis geteilt' : 'Im Lesekreis teilen'}
                  </button>
                ` : ''}
                <button type="button" class="btn btn--outline btn--sm quote-fav-btn" data-fav-quote="${q.id}" aria-pressed="${q.is_favorite ? 'true' : 'false'}" title="${q.is_favorite ? 'Aus Lieblingszitaten entfernen' : 'Als Lieblingszitat markieren'}">
                  <span aria-hidden="true">${q.is_favorite ? '★' : '☆'}</span><span class="btn-lbl"> ${q.is_favorite ? 'Favorit' : 'Merken'}</span>
                </button>
              </div>
            </div>
            <blockquote class="quote-blockquote">„${q.quote_text}“</blockquote>
            ${q.note ? html`<p class="quote-note">${q.note}</p>` : ''}
            <div class="quote-card-foot">
              <span class="meta-label">
                ${[q.page_ref, sourceLabel(q.source), formatDate(q.created_at)].filter(Boolean).join(', ')}
              </span>
              <div class="u-flex u-gap-s2 u-wrap">
                ${q.file_id && q.chapter_idx != null ? html`<a class="btn btn--outline btn--sm" href="#/read/${q.book_id}/${q.file_id}?ch=${q.chapter_idx}&hl=${q.id}" title="Im Buch an dieser Stelle öffnen">Im Buch öffnen</a>` : ''}
                ${quoteShareButtonHtml(q)}
                <button type="button" class="btn btn--outline btn--sm" data-edit-quote="${q.id}" title="Zitat bearbeiten">Bearbeiten</button>
                <button type="button" class="btn btn--danger btn--sm" data-del-quote="${q.id}" title="Zitat dauerhaft löschen">Löschen</button>
              </div>
            </div>
          </article>
        `)}
      </div>
      ${visible.length > quotesState.limit ? html`
        <div class="u-flex u-justify-center u-mt-s4">
          <button type="button" class="btn btn--outline" id="btn-quotes-more">Weitere anzeigen (${visible.length - quotesState.limit} übrig)</button>
        </div>
      ` : ''}
    ` : html`
      <div class="state-box">
        <h2 class="serif-heading">${quotesState.items.length ? 'Keine Treffer' : 'Noch keine Zitate'}</h2>
        <p class="meta-label">
          ${quotesState.items.length
            ? 'Passe Suchbegriff, Kategorie oder Mindestbewertung an, um wieder Treffer zu sehen.'
            : 'Füge oben ein Zitat hinzu oder importiere unten Markierungen aus KOReader oder Kindle.'}
        </p>
      </div>
    `}

    <details class="quotes-fold" id="quote-import-box">
      <summary class="quotes-fold-head">Importieren und exportieren</summary>
      <div class="quotes-import-row">
        <button type="button" class="btn btn--outline btn--sm" id="btn-import-koreader" title="KOReader Markierungen (.json oder .sdr .lua) importieren">
          KOReader (.json/.lua)
        </button>
        <input type="file" id="koreader-file-input" accept=".json,.lua,application/json,text/plain" hidden />
        <button type="button" class="btn btn--outline btn--sm" id="btn-import-clippings" title="Markierungen aus Kindle My Clippings.txt importieren">
          Kindle Clippings (.txt)
        </button>
        <input type="file" id="clippings-file-input" accept=".txt,text/plain" hidden />
        <label class="checkbox-row" title="Bücher aus der Import-Datei, die noch nicht in deiner Bibliothek stehen, mit Titel und Autor anlegen">
          <input type="checkbox" id="clippings-create-missing" checked />
          <span>Fehlende Bücher anlegen</span>
        </label>
        <button type="button" class="btn btn--outline btn--sm" id="btn-export-quotes-md" title="Gefilterte Zitate als Markdown-Datei exportieren">Export (.md)</button>
        <button type="button" class="btn btn--outline btn--sm" id="btn-export-quotes-csv" title="Gefilterte Zitate als CSV-Datei exportieren">Export (.csv)</button>
      </div>
    </details>
  `);

  $('#btn-quote-add', viewRoot)?.addEventListener('click', (e) => {
    const box = $('#quote-add-box', viewRoot);
    box.hidden = !box.hidden;
    e.currentTarget.setAttribute('aria-expanded', String(!box.hidden));
    if (!box.hidden) $('#qa-book', box)?.focus();
  });
  $('#btn-quotes-filter', viewRoot)?.addEventListener('click', (e) => {
    const box = $('#quotes-filters', viewRoot);
    box.hidden = !box.hidden;
    quotesState.filtersOpen = !box.hidden;
    e.currentTarget.setAttribute('aria-expanded', String(!box.hidden));
  });

  $('#btn-quotes-more', viewRoot)?.addEventListener('click', () => {
    quotesState.limit += QUOTES_PAGE_SIZE;
    paint({ viewRoot, books, me, toast, onQuotesChanged });
  });

  const exportWith = (fn) => () => {
    if (visible.length) fn(visible);
    else toast('Keine Zitate zum Exportieren.', 'info');
  };
  $('#btn-export-quotes-md', viewRoot)?.addEventListener('click', exportWith(exportQuotesMd));
  $('#btn-export-quotes-csv', viewRoot)?.addEventListener('click', exportWith(exportQuotesCsv));

  $('#btn-quote-review', viewRoot)?.addEventListener('click', () => {
    openQuoteReviewDialog({ toast });
  });

  $('#btn-import-clippings', viewRoot)?.addEventListener('click', () => {
    $('#clippings-file-input', viewRoot)?.click();
  });

  $('#btn-import-koreader', viewRoot)?.addEventListener('click', () => {
    $('#koreader-file-input', viewRoot)?.click();
  });

  const addCats = $('#qa-categories', viewRoot);
  const addPicker = addCats ? mountCategoryPicker(addCats, { inputId: 'qa-category', all: ownCategoryNames() }) : null;

  $('#btn-manage-cats', viewRoot)?.addEventListener('click', () => {
    openCategoryManager({
      categories: quotesState.categories,
      onChanged: async (cats) => {
        quotesState.categories = cats;
        quotesState.items = await api.listQuotes();
        onQuotesChanged?.(quotesState.items);
        paint({ viewRoot, books, me, toast, onQuotesChanged });
      },
    });
  });

  viewRoot.querySelectorAll('[data-public-quote]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const cur = quotesState.items.find((x) => x.id === btn.dataset.publicQuote);
      if (!cur) return;
      shareQuote(cur, (isPublic) => {
        quotesState.items = quotesState.items.map((x) => (x.id === cur.id ? { ...x, is_public: isPublic } : x));
        onQuotesChanged?.(quotesState.items);
        paint({ viewRoot, books, me, toast, onQuotesChanged });
      });
    });
  });

  $('#quote-add-form', viewRoot)?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const bookId = $('#qa-book', viewRoot).value;
    const text = $('#qa-text', viewRoot).value.trim();
    if (!bookId || !text) return;
    try {
      const created = await api.createQuote(bookId, {
        quote_text: text,
        page_ref: $('#qa-page', viewRoot).value.trim() || null,
        note: $('#qa-note', viewRoot).value.trim() || null,
        categories: addPicker.get(),
        rating: parseRatingVal($('#qa-rating', viewRoot).value),
        is_favorite: $('#qa-fav', viewRoot).checked,
        is_shared: Boolean($('#qa-shared', viewRoot)?.checked),
      });
      quotesState.items.unshift(created);
      await reloadCategories();
      onQuotesChanged?.(quotesState.items);
      toast('Zitat gespeichert.', 'ok');
      paint({ viewRoot, books, me, toast, onQuotesChanged });
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  $('#clippings-file-input', viewRoot)?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    toast('Importiere Kindle My Clippings.txt …');
    try {
      const rep = await api.importClippings(file, Boolean($('#clippings-create-missing', viewRoot)?.checked));
      let msg = `${rep.imported} Zitate importiert (${rep.skipped_duplicates} Duplikate übersprungen).`;
      if (rep.created_books) msg += ` ${rep.created_books} neue Bücher angelegt.`;
      if (rep.unmatched_books?.length) {
        msg += ` ${rep.unmatched_books.length} Buch/Bücher nicht in der Bibliothek gefunden.`;
      }
      toast(msg, 'ok');
      quotesState.items = await api.listQuotes();
      onQuotesChanged?.(quotesState.items);
      paint({ viewRoot, books, me, toast, onQuotesChanged });
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  $('#koreader-file-input', viewRoot)?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    toast('Importiere KOReader-Markierungen …');
    try {
      const rep = await api.importKoreaderHighlights(file, Boolean($('#clippings-create-missing', viewRoot)?.checked));
      await reloadCategories();
      let msg = `${rep.imported} Markierungen importiert (${rep.skipped_duplicates} Duplikate übersprungen).`;
      if (rep.created_books) msg += ` ${rep.created_books} neue Bücher angelegt.`;
      if (rep.unmatched_books?.length) {
        msg += ` ${rep.unmatched_books.length} Buch/Bücher nicht in der Bibliothek gefunden.`;
      }
      toast(msg, 'ok');
      quotesState.items = await api.listQuotes();
      onQuotesChanged?.(quotesState.items);
      paint({ viewRoot, books, me, toast, onQuotesChanged });
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  const searchEl = $('#quotes-search', viewRoot);
  if (searchEl) {
    searchEl.addEventListener('input', (e) => {
      const pos = e.target.selectionStart;
      quotesState.q = e.target.value;
      paint({ viewRoot, books, me, toast, onQuotesChanged });
      const again = $('#quotes-search', viewRoot);
      if (again) {
        again.focus();
        if (pos != null) again.setSelectionRange(pos, pos);
      }
    });
  }

  viewRoot.querySelectorAll('[data-qfilter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      quotesState.favoritesOnly = btn.dataset.qfilter === 'fav';
      paint({ viewRoot, books, me, toast, onQuotesChanged });
    });
  });

  viewRoot.querySelectorAll('[data-qcat]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const val = btn.dataset.qcat || '';
      quotesState.category = quotesState.category === val ? '' : val;
      paint({ viewRoot, books, me, toast, onQuotesChanged });
    });
  });

  viewRoot.querySelectorAll('[data-qminrate]').forEach((btn) => {
    btn.addEventListener('click', () => {
      quotesState.minRating = Number(btn.dataset.qminrate) || 0;
      paint({ viewRoot, books, me, toast, onQuotesChanged });
    });
  });

  $('#quotes-sort', viewRoot)?.addEventListener('change', (e) => {
    quotesState.sort = e.target.value || 'newest';
    paint({ viewRoot, books, me, toast, onQuotesChanged });
  });

  viewRoot.querySelectorAll('[data-edit-quote]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.editQuote;
      const cur = quotesState.items.find((x) => x.id === id);
      if (!cur) return;
      openEditQuoteModal(cur, {
        circleEnabled,
        toast,
        onSaved: (updated) => {
          quotesState.items = quotesState.items.map((x) => (x.id === id ? updated : x));
          onQuotesChanged?.(quotesState.items);
          paint({ viewRoot, books, me, toast, onQuotesChanged });
        },
      });
    });
  });

  viewRoot.querySelectorAll('[data-fav-quote]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.favQuote;
      const cur = quotesState.items.find((x) => x.id === id);
      if (!cur) return;
      try {
        const updated = await api.updateQuote(id, { is_favorite: !cur.is_favorite });
        quotesState.items = quotesState.items.map((x) => (x.id === id ? updated : x));
        onQuotesChanged?.(quotesState.items);
        paint({ viewRoot, books, me, toast, onQuotesChanged });
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  });

  viewRoot.querySelectorAll('[data-share-quote]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.shareQuote;
      const cur = quotesState.items.find((x) => x.id === id);
      if (!cur) return;
      try {
        const updated = await api.updateQuote(id, { is_shared: !cur.is_shared });
        quotesState.items = quotesState.items.map((x) => (x.id === id ? updated : x));
        onQuotesChanged?.(quotesState.items);
        toast(updated.is_shared ? 'Zitat im Lesekreis geteilt.' : 'Zitat nicht mehr im Lesekreis geteilt.', 'ok');
        paint({ viewRoot, books, me, toast, onQuotesChanged });
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  });

  viewRoot.querySelectorAll('[data-del-quote]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.delQuote;
      const ok = await confirmDialog({
        title: 'Zitat löschen',
        message: 'Dieses Zitat wird dauerhaft entfernt.',
        confirmLabel: 'Zitat löschen',
        danger: true,
      });
      if (!ok) return;
      try {
        await api.deleteQuote(id);
        quotesState.items = quotesState.items.filter((x) => x.id !== id);
        onQuotesChanged?.(quotesState.items);
        toast('Zitat gelöscht.', 'ok');
        paint({ viewRoot, books, me, toast, onQuotesChanged });
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  });
}
