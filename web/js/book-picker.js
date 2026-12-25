// Buchauswahl für die Werkzeuge in den Einstellungen: Suchfeld mit Trefferliste, danach das gewählte Buch.
// Genutzt von merge-tool.js und split-tool.js.

import { html, render } from '/kit/js/dom.js';
import { api } from './api.js';
import { $ } from './ui.js';

const MAX_HITS = 8;
const STATUS = { unread: 'Ungelesen', reading: 'Wird gelesen', read: 'Gelesen', abandoned: 'Abgebrochen' };
const OWNERSHIP = { physical: 'Physisch', digital: 'Digital', both: 'Physisch und digital', library: 'Bücherei' };

export const fold = (s) => String(s ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const authorsText = (b) => (b.authors || []).join(', ') || 'Unbekannter Autor';

/** Bücher, in denen jedes Suchwort in Titel, Autor, Reihe oder ISBN vorkommt. */
export function findBooks(books, query, excludeId = null) {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const q = words.join(' ');
  return books
    .filter((b) => b.id !== excludeId)
    .filter((b) => {
      const hay = fold([b.title, b.subtitle, (b.authors || []).join(' '), b.series, b.isbn13].filter(Boolean).join(' '));
      return words.every((w) => hay.includes(w));
    })
    .sort((a, b) => Number(fold(b.title).startsWith(q)) - Number(fold(a.title).startsWith(q))
      || String(a.title).localeCompare(String(b.title), 'de', { numeric: true }));
}

/** Eigene Bücher vom Server: state.books folgt dem Filter der Bücherseite (z. B. nur geteilte). */
export async function loadOwnBooks() {
  return (await api.listBooks()).filter((b) => b.is_mine !== false);
}

function bookInfoHtml(b) {
  const cover = b.has_cover
    ? html`<img class="dup-cover" src="${api.coverUrl(b, true)}" alt="" loading="lazy" width="52" height="78" />`
    : html`<span class="dup-cover dup-cover--empty" aria-hidden="true">${(b.title || '?').slice(0, 1).toUpperCase()}</span>`;
  const meta = [
    STATUS[b.status] || STATUS.unread,
    OWNERSHIP[b.ownership],
    (b.formats || []).join(' / '),
    b.page_count ? `${b.page_count} S.` : '',
  ].filter(Boolean).join(' · ');
  return html`${cover}
    <span class="pick-info">
      <strong>${b.title}</strong>
      <span class="tool-sub">${authorsText(b)}</span>
      <span class="tool-sub">${meta}</span>
    </span>`;
}

/**
 * Baut eine Auswahl in `el`.
 * @param {{ key: string, label: string, getBooks: () => Array|null, excludeId?: () => string|null, onChange: (book: object|null) => void }} opts
 *   `getBooks` liefert null, solange die Liste lädt.
 */
export function mountBookPicker(el, { key, label, getBooks, excludeId = () => null, onChange }) {
  let book = null;
  let locked = false;

  const showHits = () => {
    const input = $('input', el);
    if (!input) return;
    const list = $('[data-pick-hits]', el);
    const count = $('[data-pick-count]', el);
    list.replaceChildren();
    count.textContent = '';
    if (!input.value.trim()) return;
    const books = getBooks();
    if (books === null) {
      count.textContent = 'Lädt …';
      return;
    }
    const hits = findBooks(books, input.value, excludeId());
    render(list, html`${hits.slice(0, MAX_HITS).map((b) => html`
      <li><button type="button" class="pick-hit" data-pick="${b.id}">${bookInfoHtml(b)}</button></li>`)}`);
    if (!hits.length) count.textContent = 'Keine passenden Bücher.';
    else if (hits.length > MAX_HITS) count.textContent = `${MAX_HITS} von ${hits.length} Treffern. Suche genauer eingrenzen.`;
    else count.textContent = hits.length === 1 ? '1 Treffer' : `${hits.length} Treffer`;
  };

  const draw = () => {
    if (book) {
      render(el, html`
        <p class="pick-label">${label}</p>
        <div class="pick-chosen" data-pick-chosen="${book.id}">${bookInfoHtml(book)}</div>
        <button type="button" class="btn btn--outline btn--sm" data-pick-clear title="Anderes Buch wählen" aria-label="„${book.title}“ durch ein anderes Buch ersetzen"${locked ? ' disabled' : ''}>Ändern</button>`);
      $('[data-pick-clear]', el).addEventListener('click', () => {
        book = null;
        draw();
        onChange(null);
        $('input', el).focus();
      });
      return;
    }
    render(el, html`
      <div class="field">
        <label for="pick-search-${key}">${label}</label>
        <input type="search" id="pick-search-${key}" class="input" placeholder="Titel, Autor oder ISBN" autocomplete="off" />
      </div>
      <p class="tool-sub" data-pick-count role="status"></p>
      <ul class="pick-hits" data-pick-hits></ul>`);
    $('input', el).addEventListener('input', showHits);
    $('[data-pick-hits]', el).addEventListener('click', (e) => {
      const btn = e.target.closest('[data-pick]');
      const hit = btn && getBooks().find((b) => b.id === btn.dataset.pick);
      if (!hit) return;
      book = hit;
      draw();
      onChange(hit);
    });
  };

  draw();
  return {
    refresh: showHits,
    focus: () => $('input', el)?.focus(),
    isOpen: () => !book,
    set: (b) => { book = b; draw(); },
    lock: (on) => {
      locked = on;
      const btn = $('[data-pick-clear]', el);
      if (btn) btn.disabled = on;
    },
  };
}
