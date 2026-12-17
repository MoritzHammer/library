// Teil „Zitate“ der Buchseite: erst die Liste, „Zitat hinzufügen“ klappt das Formular auf.

import { api } from './api.js';
import { esc, $, fmtDateDe, toast } from './ui.js';

export function renderQuotesHtml(book, ctx) {
  const quotes = book.quotes || [];
  return `
    <section class="panel book-block" aria-label="Zitate und Lieblingszitate">
      <div class="panel-head">
        <h2 class="shelf-title">Zitate</h2>
        <span class="meta-label">${quotes.length} gespeichert</span> <a href="#/quotes" class="dash-inline-link">Alle Zitate</a>
      </div>
      ${quotes.length ? `
        <div class="detail-quotes-list">
          ${quotes.map((q) => `
            <article class="quote-card${q.is_favorite ? ' is-favorite' : ''}">
              ${(q.category || q.rating != null) ? `
                <div class="quote-meta-badges">
                  ${q.rating != null ? `<span class="quote-rating-badge" title="Bewertung ${q.rating} von 10">${q.rating}/10</span>` : ''}
                  ${q.category ? `<span class="quote-cat-chip">${esc(q.category)}</span>` : ''}
                </div>
              ` : ''}
              <blockquote class="quote-blockquote">„${esc(q.quote_text)}“</blockquote>
              ${q.note ? `<p class="quote-note">${esc(q.note)}</p>` : ''}
              <div class="quote-card-foot">
                <span class="meta-label">${[q.page_ref, q.source === 'koreader' ? 'KOReader' : (q.source === 'kindle' ? 'Kindle' : ''), fmtDateDe(q.created_at)].filter(Boolean).join(', ')}</span>
                <div class="quote-card-actions">
                  <button type="button" class="btn btn--outline btn--sm quote-fav-btn" data-detail-fav-quote="${esc(q.id)}" data-cur-fav="${q.is_favorite ? '1' : '0'}" aria-pressed="${q.is_favorite ? 'true' : 'false'}" title="${q.is_favorite ? 'Aus Lieblingszitaten entfernen' : 'Als Lieblingszitat markieren'}">
                    <span aria-hidden="true">${q.is_favorite ? '★' : '☆'}</span> ${q.is_favorite ? 'Lieblingszitat' : 'Favorit'}
                  </button>
                  <button type="button" class="btn btn--danger btn--sm" data-detail-del-quote="${esc(q.id)}" title="Zitat dauerhaft löschen">Löschen</button>
                </div>
              </div>
            </article>
          `).join('')}
        </div>
      ` : '<p class="body-copy">Noch keine Zitate für dieses Buch gespeichert.</p>'}
    </section>

    <details class="panel book-block quote-add book-fold" id="detail-quote-add">
      <summary class="book-fold-head quote-add-summary">Zitat hinzufügen</summary>
      <form id="detail-quote-form" class="quote-add-form">
        <div class="field">
          <label for="dq-text">Neues Zitat aus diesem Buch</label>
          <textarea id="dq-text" class="textarea" style="min-height:76px;" required placeholder="Zitat oder Lieblingsstelle eintragen …"></textarea>
        </div>
        <div class="form-grid" style="align-items:end;">
          <div class="field">
            <label for="dq-page">Seite / Position</label>
            <input type="text" id="dq-page" class="input" placeholder="z. B. S. 84" maxlength="64" />
          </div>
          <div class="field">
            <label for="dq-category">Kategorie (optional)</label>
            <input type="text" id="dq-category" class="input" list="dq-category-list" placeholder="z. B. Weisheit, Stil …" maxlength="48" />
            <datalist id="dq-category-list">
              <option value="Weisheit"></option>
              <option value="Stil"></option>
              <option value="Charakter"></option>
              <option value="Weltbau"></option>
              <option value="Humor"></option>
              <option value="Merksatz"></option>
              <option value="Kritik"></option>
            </datalist>
          </div>
          <div class="field">
            <label for="dq-rating">Bewertung (1 bis 10)</label>
            <select id="dq-rating" class="select" style="width:100%;">
              <option value="">Keine Bewertung</option>
              ${[10, 9, 8, 7, 6, 5, 4, 3, 2, 1].map((v) => `<option value="${v}">${v}/10</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="form-grid" style="align-items:end;">
          <div class="field">
            <label for="dq-note">Notiz (optional)</label>
            <input type="text" id="dq-note" class="input" placeholder="Kontext oder Gedanke …" />
          </div>
          <label class="checkbox-row">
            <input type="checkbox" id="dq-fav" checked />
            <span>Lieblingszitat (★)</span>
          </label>
        </div>
        <div class="form-actions">
          <button type="submit" class="btn btn--primary btn--sm" title="Neues Zitat für dieses Buch speichern">Zitat speichern</button>
        </div>
      </form>
    </details>`;
}

export function bindQuotes(ctx) {
  const { book, state } = ctx;
  const root = ctx.viewRoot;
  const isMounted = ctx.isMounted;

  $('#detail-quote-form', root)?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const txt = $('#dq-text', root).value.trim();
    if (!txt) return;
    const ratingRaw = $('#dq-rating', root)?.value || '';
    const ratingNum = ratingRaw ? Number(ratingRaw) : null;
    try {
      const created = await api.createQuote(book.id, {
        quote_text: txt,
        page_ref: $('#dq-page', root).value.trim() || null,
        note: $('#dq-note', root).value.trim() || null,
        category: $('#dq-category', root)?.value.trim() || null,
        rating: Number.isInteger(ratingNum) && ratingNum >= 1 && ratingNum <= 10 ? ratingNum : null,
        is_favorite: $('#dq-fav', root).checked,
      });
      if (Array.isArray(state.quotes) && created) {
        state.quotes.unshift({
          ...created,
          book_title: book.title,
          book_authors: book.authors || [],
        });
      }
      toast('Zitat gespeichert.', 'ok');
      if (isMounted()) await ctx.rerender();
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  root.querySelectorAll('[data-detail-fav-quote]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const qid = btn.dataset.detailFavQuote;
      const nextFav = btn.dataset.curFav !== '1';
      try {
        const updated = await api.updateQuote(qid, { is_favorite: nextFav });
        if (Array.isArray(state.quotes) && updated) {
          const qi = state.quotes.findIndex((q) => q.id === qid);
          if (qi >= 0) state.quotes[qi] = { ...state.quotes[qi], ...updated };
        }
        if (isMounted()) await ctx.rerender();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  });

  root.querySelectorAll('[data-detail-del-quote]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm('Dieses Zitat löschen?')) return;
      const qid = btn.dataset.detailDelQuote;
      try {
        await api.deleteQuote(qid);
        if (Array.isArray(state.quotes)) {
          state.quotes = state.quotes.filter((q) => q.id !== qid);
        }
        toast('Zitat gelöscht.', 'ok');
        if (isMounted()) await ctx.rerender();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  });
}
