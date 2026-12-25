// Dialog der Mehrfachbearbeitung: Autor, Genres, Sprache, Verlag und Reihe für alle ausgewählten Bücher setzen.

import { html, render } from '/kit/js/dom.js';
import { closeModal, openModal, $ } from './ui.js';

const LANGS = [['de', 'Deutsch'], ['en', 'Englisch'], ['fr', 'Französisch'], ['es', 'Spanisch'], ['it', 'Italienisch'], ['nl', 'Niederländisch'], ['pl', 'Polnisch'], ['ru', 'Russisch'], ['ja', 'Japanisch']];
const list = (raw) => raw.split(',').map((v) => v.trim()).filter(Boolean);
const uniq = (values) => [...new Set(values.filter(Boolean))].sort((a, b) => a.localeCompare(b, 'de'));
const options = (values) => values.map((v) => html`<option value="${v}"></option>`);

/** @param {{ count: number, books: Array, onSubmit: (fields: object) => Promise<void> }} opts */
export function openBulkFieldsModal({ count, books, onSubmit }) {
  openModal(`Angaben für ${count === 1 ? '1 Buch' : `${count} Bücher`}`, (body) => {
    render(body, html`
      <form class="bulk-fields" id="bulk-fields-form">
        <p class="hint">Leere Felder bleiben, wie sie sind. Geändert werden nur eigene Bücher.</p>
        <div class="field"><label for="bf-authors">Autor (mehrere mit Komma)</label><input class="input" id="bf-authors" list="bf-dl-authors" autocomplete="off" /></div>
        <div class="field"><label for="bf-genres">Genres (mehrere mit Komma)</label><input class="input" id="bf-genres" list="bf-dl-genres" autocomplete="off" /></div>
        <label class="checkbox-row"><input type="checkbox" id="bf-replace" /><span>Vorhandene Genres ersetzen statt ergänzen</span></label>
        <div class="field"><label for="bf-series">Reihe</label><input class="input" id="bf-series" list="bf-dl-series" autocomplete="off" /></div>
        <div class="field"><label for="bf-publisher">Verlag</label><input class="input" id="bf-publisher" autocomplete="off" /></div>
        <div class="field"><label for="bf-language">Sprache</label>
          <select class="select" id="bf-language"><option value="">Unverändert</option>${LANGS.map(([k, v]) => html`<option value="${k}">${v}</option>`)}</select></div>
        <datalist id="bf-dl-authors">${options(uniq(books.flatMap((b) => b.authors || [])))}</datalist>
        <datalist id="bf-dl-genres">${options(uniq(books.flatMap((b) => b.genres || [])))}</datalist>
        <datalist id="bf-dl-series">${options(uniq(books.map((b) => b.series)))}</datalist>
        <p class="form-error" role="alert" id="bf-error" hidden></p>
        <div class="form-actions">
          <button type="button" class="btn btn--outline" id="bf-cancel" title="Ohne Änderung schließen">Abbrechen</button>
          <button type="submit" class="btn btn--primary" title="Angaben für alle ausgewählten Bücher setzen">Übernehmen</button>
        </div>
      </form>`);
    const val = (id) => $(id, body).value.trim();
    const error = $('#bf-error', body);
    $('#bf-cancel', body).addEventListener('click', () => closeModal());
    $('#bulk-fields-form', body).addEventListener('submit', async (e) => {
      e.preventDefault();
      const fields = {
        authors: list(val('#bf-authors')),
        genres: list(val('#bf-genres')),
        replace_genres: $('#bf-replace', body).checked,
        series: val('#bf-series') || null,
        publisher: val('#bf-publisher') || null,
        language: val('#bf-language') || null,
      };
      const btn = e.target.querySelector('[type="submit"]');
      btn.disabled = true;
      error.hidden = true;
      try {
        await onSubmit(fields);
        closeModal();
      } catch (err) {
        error.textContent = err.message;
        error.hidden = false;
        btn.disabled = false;
      }
    });
  });
}
