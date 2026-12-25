// Dialog zum Bearbeiten eines Zitats.
import { html, render } from '/kit/js/dom.js';
import { api } from './api.js';
import { $, openModal, closeModal } from './ui.js';
import { mountCategoryPicker, quoteCats } from './quote-tools.js';
import { ownCategoryNames, reloadCategories } from './quotes.js';

export function parseRatingVal(raw) {
  if (raw === '' || raw == null) return null;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= 10 ? n : null;
}

export function renderRatingOptions(selected = null) {
  let markup = html`<option value=""${selected == null ? ' selected' : ''}>Keine Bewertung</option>`;
  for (let r = 10; r >= 1; r -= 1) {
    markup = html`${markup}${html`<option value="${r}"${selected === r ? ' selected' : ''}>${r}/10</option>`}`;
  }
  return markup;
}

export function openEditQuoteModal(quote, { circleEnabled, toast, onSaved }) {
  let selectedRating = quote.rating ?? null;

  openModal('Zitat bearbeiten', (body) => {
    render(body, html`
      <form class="u-flex u-col u-gap-s3" id="quote-edit-form">
        <div class="field">
          <label for="qe-text">Zitat *</label>
          <textarea id="qe-text" class="u-minh-text textarea" required>${quote.quote_text}</textarea>
        </div>
        <div class="form-grid">
          <div class="field">
            <label for="qe-page">Seite / Kapitel</label>
            <input type="text" id="qe-page" class="input" value="${quote.page_ref || ''}" maxlength="64" placeholder="z. B. S. 142" />
          </div>
        </div>
        <div class="field">
          <label for="qe-category">Kategorien</label>
          <div id="qe-categories"></div>
        </div>
        <div class="field">
          <label for="qe-note">Notiz / Kontext</label>
          <input type="text" id="qe-note" class="input" value="${quote.note || ''}" maxlength="1500" placeholder="Eigener Gedanke …" />
        </div>
        <div class="field">
          <span class="meta-label" id="qe-rating-lbl">Bewertung (1 bis 10)</span>
          <div class="quote-rating-picker" role="group" aria-labelledby="qe-rating-lbl">
            <button type="button" class="btn btn--outline btn--sm" data-qe-rate="" aria-pressed="${selectedRating == null ? 'true' : 'false'}" title="Bewertung entfernen">Keine</button>
            ${Array.from({ length: 10 }, (_, idx) => {
              const v = idx + 1;
              return html`<button type="button" class="btn btn--outline btn--sm" data-qe-rate="${v}" aria-pressed="${selectedRating === v ? 'true' : 'false'}" title="Bewertung ${v} von 10 wählen">${v}</button>`;
            })}
          </div>
        </div>
        <div class="form-grid u-items-center">
          <label class="checkbox-row">
            <input type="checkbox" id="qe-fav"${quote.is_favorite ? ' checked' : ''} />
            <span>Lieblingszitat (★)</span>
          </label>
          ${circleEnabled ? html`
            <label class="checkbox-row">
              <input type="checkbox" id="qe-shared"${quote.is_shared ? ' checked' : ''} />
              <span>Im Lesekreis teilen</span>
            </label>
          ` : ''}
        </div>
        <div class="form-actions">
          <button type="button" class="btn btn--outline btn--sm" id="qe-cancel" title="Bearbeitung abbrechen">Abbrechen</button>
          <button type="submit" class="btn btn--primary btn--sm" title="Änderungen am Zitat speichern">Speichern</button>
        </div>
      </form>
    `);

    const picker = mountCategoryPicker($('#qe-categories', body), {
      inputId: 'qe-category', all: ownCategoryNames(), selected: quoteCats(quote),
    });

    body.querySelectorAll('[data-qe-rate]').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedRating = parseRatingVal(btn.dataset.qeRate);
        body.querySelectorAll('[data-qe-rate]').forEach((b) => {
          const bv = parseRatingVal(b.dataset.qeRate);
          b.setAttribute('aria-pressed', bv === selectedRating ? 'true' : 'false');
        });
      });
    });

    $('#qe-cancel', body)?.addEventListener('click', () => closeModal());

    $('#quote-edit-form', body)?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const text = $('#qe-text', body).value.trim();
      if (!text) return;
      try {
        const updated = await api.updateQuote(quote.id, {
          quote_text: text,
          page_ref: $('#qe-page', body).value.trim(),
          note: $('#qe-note', body).value.trim(),
          categories: picker.get(),
          rating: selectedRating,
          is_favorite: $('#qe-fav', body).checked,
          ...(circleEnabled ? { is_shared: Boolean($('#qe-shared', body)?.checked) } : {}),
        });
        await reloadCategories();
        closeModal();
        toast('Zitat aktualisiert.', 'ok');
        onSaved(updated);
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  });
}
