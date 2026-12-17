// Werke (T16): Ausgaben desselben Werks verbinden und in der Bibliothek zusammenfassen.
// Die Zuordnung liegt auf dem Server (work_books). Vorschläge werden nie automatisch verbunden.
// Zusammenführen (ersetzt ein Buch) und Ausgaben verbinden (lässt beide Bücher bestehen) sind getrennte Aktionen.

import { api } from './api.js';
import { esc, toast, statusLabel } from './ui.js';

const GROUP_KEY_PREFIX = 'mh_group_editions:';

const OWNERSHIP_LABELS = {
  physical: 'Physisch',
  digital: 'Digital',
  both: 'Beides',
  library: 'Bücherei',
  none: 'Ohne Besitz',
};

/** Option "Ausgaben zusammenfassen" (Standard aus), pro Nutzer im Browser gespeichert. */
export function groupEditionsOn(username) {
  try {
    return localStorage.getItem(GROUP_KEY_PREFIX + (username || '_')) === '1';
  } catch {
    return false;
  }
}

export function setGroupEditionsOn(username, on) {
  try {
    localStorage.setItem(GROUP_KEY_PREFIX + (username || '_'), on ? '1' : '0');
  } catch {
    /* nur für diese Sitzung */
  }
}

/** Eine Karte je Werk: der erste Eintrag in Sortierreihenfolge steht stellvertretend. Ohne Werk bleibt das Buch. */
export function collapseEditions(list, enabled) {
  if (!enabled) return list;
  const seen = new Set();
  return list.filter((book) => {
    if (!book.work_id) return true;
    if (seen.has(book.work_id)) return false;
    seen.add(book.work_id);
    return true;
  });
}

/** Kleiner Zähler auf der Werk-Karte; zeigt die Anzahl aller eigenen Ausgaben des Werks. */
export function workBadgeHtml(book, enabled) {
  if (!enabled || !book.work_id || !(book.work_size > 1)) return '';
  return `<span class="badge badge--work" title="Ausgaben dieses Werks zusammengefasst">${book.work_size} Ausgaben</span>`;
}

function formatsLabel(formats) {
  return formats && formats.length ? formats.map((f) => String(f).toUpperCase()).join(' / ') : 'Ohne Datei';
}

function editionCardHtml(ed, actionsHtml) {
  const cover = ed.has_cover
    ? `<img class="edition-cover-img" src="${api.coverUrl(ed, true)}" alt="" loading="lazy" width="48" height="72" />`
    : `<span class="edition-cover-empty" aria-hidden="true">${esc((ed.title || '?').slice(0, 1))}</span>`;
  const lang = ed.language ? String(ed.language).toUpperCase() : 'Sprache offen';
  return `
    <li class="edition-card" data-edition-id="${esc(ed.id)}">
      <a class="edition-link" href="#/book/${esc(ed.id)}">${cover}</a>
      <div class="edition-main">
        <a class="edition-title" href="#/book/${esc(ed.id)}">${esc(ed.title)}</a>
        <span class="meta-label">${esc((ed.authors || []).join(', ') || 'Unbekannter Autor')}</span>
        <span class="edition-meta">
          <span class="badge">${esc(lang)}</span>
          <span class="badge badge--nofile">${esc(formatsLabel(ed.formats))}</span>
          <span class="badge badge--nofile">${esc(OWNERSHIP_LABELS[ed.ownership] || 'Ohne Besitz')}</span>
          <span class="badge">${esc(statusLabel(ed.status))}</span>
        </span>
      </div>
      <div class="edition-actions">${actionsHtml}</div>
    </li>`;
}

export function editionsPanelHtml(bookId, view) {
  const count = view.editions.length;
  const list = view.editions.length
    ? `<ul class="edition-list">${view.editions
        .map((ed) => editionCardHtml(ed, `<button type="button" class="btn btn--outline btn--sm" data-ed-detach="${esc(ed.id)}" title="Diese Ausgabe aus der Gruppe lösen">Trennen</button>`))
        .join('')}</ul>`
    : '<p class="body-copy">Noch keine weiteren Ausgaben verbunden.</p>';
  const suggestions = view.suggestions.length
    ? `<div class="edition-suggest">
         <span class="meta-label">Gehört zum selben Werk?</span>
         <ul class="edition-list">${view.suggestions
           .map((s) => editionCardHtml(s.edition, `
             <button type="button" class="btn btn--primary btn--sm" data-ed-link="${esc(s.edition.id)}" title="Als Ausgabe desselben Werks verbinden">Verbinden</button>
             <button type="button" class="btn btn--outline btn--sm" data-ed-reject="${esc(s.edition.id)}" title="Nicht verbinden und nicht mehr vorschlagen">Nein</button>
             <span class="meta-label edition-reason">${esc(s.reason)}</span>`))
           .join('')}</ul>
       </div>`
    : '';
  return `
    <div class="panel-head">
      <h2 class="shelf-title">Weitere Ausgaben</h2>
      <span class="meta-label">${count > 1 ? `${count} Ausgaben` : 'Eine Ausgabe'}</span>
    </div>
    <p class="meta-label">Ausgaben sind eigene Bücher desselben Werks. Anders als beim Zusammenführen bleiben beide Bücher erhalten.</p>
    ${list}
    ${suggestions}
    <div class="edition-add">
      <label class="meta-label" for="edition-search">Ausgabe hinzufügen</label>
      <input id="edition-search" class="input" type="search" placeholder="Titel oder Autor aus deiner Bibliothek" autocomplete="off" />
      <div id="edition-results" class="edition-results"></div>
    </div>`;
}

/** Lädt die Gruppe eines Buchs in `root` und verdrahtet Aktionen. `onChange` nach jeder Änderung. */
export async function mountEditionsPanel(root, bookId, { isMounted = () => true, onChange = () => {} } = {}) {
  let ownBooks = null;

  async function loadOwn() {
    if (!ownBooks) {
      const all = await api.listBooks({ scope: 'mine' });
      ownBooks = Array.isArray(all) ? all : [];
    }
    return ownBooks;
  }

  async function render() {
    const view = await api.getWorkView(bookId);
    if (!isMounted()) return;
    root.innerHTML = editionsPanelHtml(bookId, view);
    wireSearch();
  }

  async function act(fn, okMsg) {
    try {
      await fn();
      if (okMsg) toast(okMsg, 'ok');
      await onChange();
      await render();
    } catch (err) {
      toast(err.message || 'Aktion fehlgeschlagen.', 'error');
    }
  }

  function wireSearch() {
    const input = root.querySelector('#edition-search');
    const results = root.querySelector('#edition-results');
    if (!input || !results) return;
    const showResults = async () => {
      const q = input.value.trim().toLowerCase();
      if (!q) {
        results.innerHTML = '';
        return;
      }
      const books = await loadOwn();
      const inGroup = new Set(Array.from(root.querySelectorAll('[data-edition-id]')).map((el) => el.dataset.editionId));
      const hits = books
        .filter((b) => b.id !== bookId && !inGroup.has(b.id))
        .filter((b) => `${b.title} ${(b.authors || []).join(' ')}`.toLowerCase().includes(q))
        .slice(0, 8);
      results.innerHTML = hits.length
        ? `<ul class="edition-list">${hits.map((b) => `
            <li class="edition-card" data-edition-id="${esc(b.id)}">
              <div class="edition-main">
                <span class="edition-title">${esc(b.title)}</span>
                <span class="meta-label">${esc((b.authors || []).join(', ') || 'Unbekannter Autor')}</span>
              </div>
              <div class="edition-actions">
                <button type="button" class="btn btn--outline btn--sm" data-ed-link="${esc(b.id)}" title="Als Ausgabe dieses Werks verbinden">Verbinden</button>
              </div>
            </li>`).join('')}</ul>`
        : '<p class="meta-label">Kein passendes Buch in deiner Bibliothek.</p>';
    };
    input.addEventListener('input', () => { showResults(); });
    if (input.value) showResults();
  }

  root.onclick = (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const detach = target?.closest('[data-ed-detach]');
    if (detach) {
      act(() => api.detachEdition(detach.dataset.edDetach), 'Ausgabe getrennt.');
      return;
    }
    const link = target?.closest('[data-ed-link]');
    if (link) {
      act(() => api.linkEditions(bookId, link.dataset.edLink), 'Als Ausgabe verbunden.');
      return;
    }
    const reject = target?.closest('[data-ed-reject]');
    if (reject) {
      act(() => api.rejectWorkSuggestion(bookId, reject.dataset.edReject), 'Vorschlag abgelehnt.');
    }
  };

  await render();
}

