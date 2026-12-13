// Dedicated Quotes & Favorite Quotes ("Lieblingszitate") Tab + Kindle My Clippings.txt import.

import { api } from './api.js';
import { formatDate } from './dates.js';

const $ = (sel, root = document) => root.querySelector(sel);

function esc(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function fmtDate(iso) {
  return formatDate(iso, '');
}

const quotesState = {
  favoritesOnly: false,
  q: '',
  items: [],
  loaded: false,
};

export async function renderQuotesView({ viewRoot, books, me, toast, onQuotesChanged }) {
  viewRoot.innerHTML = `
    <div class="page-head">
      <div>
        <span class="meta-label">Highlights &amp; Lieblingsstellen</span>
        <h1 class="section-title">Zitate</h1>
      </div>
      <div class="page-head-meta">
        <label class="btn btn--outline btn--sm" for="clippings-file-input" title="Markierungen aus Kindle My Clippings.txt importieren">
          Kindle Clippings importieren
        </label>
        <input type="file" id="clippings-file-input" accept=".txt,text/plain" hidden />
        <label class="checkbox-row" title="Bücher aus der Clippings-Datei, die noch nicht in deiner Bibliothek stehen, mit Titel und Autor anlegen">
          <input type="checkbox" id="clippings-create-missing" checked />
          <span>Fehlende Bücher anlegen</span>
        </label>
      </div>
    </div>
    <div class="state-box"><p class="meta-label">Lade Zitate …</p></div>
  `;

  try {
    quotesState.items = await api.listQuotes();
    quotesState.loaded = true;
  } catch (err) {
    viewRoot.innerHTML = `<div class="alert-box"><strong>Zitate konnten nicht geladen werden</strong><span>${esc(err.message)}</span></div>`;
    return;
  }

  paint({ viewRoot, books, me, toast, onQuotesChanged });
}

function paint({ viewRoot, books, me, toast, onQuotesChanged }) {
  const circleEnabled = Boolean(me && me.auth_mode !== 'none');
  const favCount = quotesState.items.filter((i) => i.is_favorite).length;
  const qNorm = quotesState.q.trim().toLowerCase();
  const visible = quotesState.items.filter((item) => {
    if (quotesState.favoritesOnly && !item.is_favorite) return false;
    if (qNorm) {
      const hay = `${item.quote_text} ${item.book_title} ${(item.book_authors || []).join(' ')} ${item.note || ''}`.toLowerCase();
      if (!hay.includes(qNorm)) return false;
    }
    return true;
  });

  const sortedBooks = [...(books || [])].sort((a, b) => a.title.localeCompare(b.title, 'de'));

  viewRoot.innerHTML = `
    <div class="page-head">
      <div>
        <span class="meta-label">${quotesState.items.length} Zitate · ${favCount} Lieblingszitate</span>
        <h1 class="section-title">Zitate &amp; Lieblingszitate</h1>
      </div>
      <div class="page-head-meta">
        <label class="btn btn--outline btn--sm" for="clippings-file-input" title="Markierungen aus Kindle My Clippings.txt importieren">
          Kindle Clippings (.txt)
        </label>
        <input type="file" id="clippings-file-input" accept=".txt,text/plain" hidden />
        <label class="checkbox-row" title="Bücher aus der Clippings-Datei, die noch nicht in deiner Bibliothek stehen, mit Titel und Autor anlegen">
          <input type="checkbox" id="clippings-create-missing" checked />
          <span>Fehlende Bücher anlegen</span>
        </label>
      </div>
    </div>

    <section class="panel" aria-label="Neues Zitat hinzufügen" style="margin-bottom:24px;">
      <div class="panel-head">
        <h2 class="shelf-title">Neues Zitat speichern</h2>
        <span class="meta-label">Mit Seitenzahl &amp; Favoriten-Stern</span>
      </div>
      ${sortedBooks.length ? `
        <form id="quote-add-form" style="display:flex;flex-direction:column;gap:12px;">
          <div class="form-grid">
            <div class="field">
              <label for="qa-book">Buch</label>
              <select id="qa-book" class="select" style="width:100%;" required>
                <option value="">Buch auswählen …</option>
                ${sortedBooks.map((b) => `<option value="${esc(b.id)}">${esc(b.title)}${b.authors?.length ? ` (${esc(b.authors[0])})` : ''}</option>`).join('')}
              </select>
            </div>
            <div class="field">
              <label for="qa-page">Seite / Position (optional)</label>
              <input type="text" id="qa-page" class="input" placeholder="z. B. S. 142" maxlength="64" />
            </div>
          </div>
          <div class="field">
            <label for="qa-text">Zitat *</label>
            <textarea id="qa-text" class="textarea" style="min-height:86px;" required placeholder="Dein Zitat oder deine Lieblingsstelle …"></textarea>
          </div>
          <div class="form-grid" style="align-items:end;">
            <div class="field">
              <label for="qa-note">Gedanke / Kontext (optional)</label>
              <input type="text" id="qa-note" class="input" placeholder="Warum dir diese Stelle gefallen hat …" />
            </div>
            <label class="checkbox-row">
              <input type="checkbox" id="qa-fav" checked />
              <span>Als Lieblingszitat (★) markieren</span>
            </label>
            ${circleEnabled ? `
              <label class="checkbox-row">
                <input type="checkbox" id="qa-shared" />
                <span>Im Kreis teilen</span>
              </label>
            ` : ''}
          </div>
          <div class="form-actions">
            <button type="submit" class="btn btn--primary btn--sm">Zitat speichern</button>
          </div>
        </form>
      ` : '<p class="body-copy">Lege zuerst mindestens ein Buch in deiner Bibliothek an, um Zitate zuzuordnen.</p>'}
    </section>

    <div class="toolbar" style="margin-bottom:20px;">
      <div class="search-field">
        <input type="search" id="quotes-search" class="input" value="${esc(quotesState.q)}" placeholder="Zitate, Bücher, Autoren oder Notizen durchsuchen …" aria-label="Zitate durchsuchen" />
      </div>
      <div class="seg-group" role="group" aria-label="Zitate filtern">
        <button type="button" data-qfilter="all" aria-pressed="${!quotesState.favoritesOnly}">Alle (${quotesState.items.length})</button>
        <button type="button" data-qfilter="fav" aria-pressed="${quotesState.favoritesOnly}">★ Lieblingszitate (${favCount})</button>
      </div>
    </div>

    ${visible.length ? `
      <div class="quotes-grid">
        ${visible.map((q) => `
          <article class="quote-card${q.is_favorite ? ' is-favorite' : ''}">
            <div class="quote-card-head">
              <a href="#/book/${esc(q.book_id)}" class="quote-book-link">
                <strong>${esc(q.book_title)}</strong>
                ${q.book_authors?.length ? `<span class="meta-label">${esc(q.book_authors.join(', '))}</span>` : ''}
              </a>
              <div style="display:flex;gap:6px;align-items:center;">
                ${circleEnabled ? `
                  <button type="button" class="btn ${q.is_shared ? 'btn--primary' : 'btn--outline'} btn--sm" data-share-quote="${esc(q.id)}" aria-pressed="${q.is_shared ? 'true' : 'false'}" title="${q.is_shared ? 'Im Kreis geteilt (klicken zum Zurückziehen)' : 'Im Kreis teilen'}">
                    ${q.is_shared ? 'Im Kreis ✓' : 'Im Kreis teilen'}
                  </button>
                ` : ''}
                <button type="button" class="btn btn--outline btn--sm quote-fav-btn" data-fav-quote="${esc(q.id)}" aria-pressed="${q.is_favorite ? 'true' : 'false'}" title="${q.is_favorite ? 'Aus Lieblingszitaten entfernen' : 'Als Lieblingszitat markieren'}">
                  ${q.is_favorite ? '★' : '☆'}<span class="btn-lbl"> ${q.is_favorite ? 'Favorit' : 'Merken'}</span>
                </button>
              </div>
            </div>
            <blockquote class="quote-blockquote">„${esc(q.quote_text)}“</blockquote>
            ${q.note ? `<p class="quote-note">${esc(q.note)}</p>` : ''}
            <div class="quote-card-foot">
              <span class="meta-label">
                ${[q.page_ref, fmtDate(q.created_at)].filter(Boolean).join(' · ')}
              </span>
              <button type="button" class="btn btn--danger btn--sm" data-del-quote="${esc(q.id)}">Löschen</button>
            </div>
          </article>
        `).join('')}
      </div>
    ` : `
      <div class="state-box">
        <h2 class="serif-heading">${quotesState.items.length ? 'Keine Treffer' : 'Noch keine Zitate'}</h2>
        <p class="meta-label">
          ${quotesState.items.length
            ? 'Filter anpassen.'
            : 'Zitat speichern oder Kindle-Clippings importieren.'}
        </p>
      </div>
    `}
  `;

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
        is_favorite: $('#qa-fav', viewRoot).checked,
        is_shared: Boolean($('#qa-shared', viewRoot)?.checked),
      });
      quotesState.items.unshift(created);
      onQuotesChanged?.(quotesState.items);
      toast('Zitat gespeichert.', 'ok');
      paint({ viewRoot, books, me, toast, onQuotesChanged });
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  $('#clippings-file-input', viewRoot)?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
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
        toast(updated.is_shared ? 'Zitat im Kreis geteilt.' : 'Zitat nicht mehr im Kreis geteilt.', 'ok');
        paint({ viewRoot, books, me, toast, onQuotesChanged });
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  });

  viewRoot.querySelectorAll('[data-del-quote]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.delQuote;
      if (!confirm('Dieses Zitat dauerhaft löschen?')) return;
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
