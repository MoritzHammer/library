// Bestenlisten (T65) im Bereich Entdecken, Hinweise auf der Buchdetailseite (T65)
// und Regale auf der öffentlichen Startseite (T67). Wird per dynamischem import() geladen.
// DOM wird je Ansicht in einem Rutsch geschrieben, Ereignisse laufen über Delegation.

import { api } from './api.js';
import { accentFor, coverFallbackHtml } from './ui.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));

const SHORT_TITLES = {
  'dw-100': '100 gute Bücher',
};

function chipLabel(list) {
  return SHORT_TITLES[list.id] || list.title;
}

function sourceLinkHtml(list) {
  return `<a class="meta-label booklist-source" href="${esc(list.source_url)}" target="_blank" rel="noopener noreferrer" title="Quelle der Liste öffnen">${esc(list.source_label)} <span aria-hidden="true">↗</span></a>`;
}

function actionsHtml(entry, index) {
  if (entry.owned_book_id) {
    return `<a class="badge badge--read" href="#/book/${esc(entry.owned_book_id)}" title="Buch in deiner Bibliothek öffnen">In Bibliothek</a>`;
  }
  const wish = entry.on_wishlist
    ? '<span class="badge badge--wish">Auf Wunschliste</span>'
    : `<button type="button" class="btn btn--outline btn--sm" data-action="wish" data-index="${index}" title="Auf die Wunschliste setzen">Wunschliste</button>`;
  return `
    <button type="button" class="btn btn--outline btn--sm" data-action="import" data-index="${index}" title="In deine Bibliothek importieren (Besitzart physisch, ohne Datei)">Importieren</button>
    ${wish}`;
}

function rowHtml(entry, index, ranked) {
  const rank = ranked && entry.rank != null
    ? `<span class="booklist-rank">${esc(entry.rank)}</span>`
    : '<span class="booklist-rank booklist-rank--none" aria-hidden="true"></span>';
  const meta = [entry.author, entry.year].filter(Boolean).join(' · ');
  return `
    <li class="booklist-row" data-row="${index}">
      ${rank}
      <div class="booklist-info">
        <span class="booklist-title">${esc(entry.title)}</span>
        <span class="meta-label">${esc(meta)}</span>
      </div>
      <div class="booklist-actions">${actionsHtml(entry, index)}</div>
    </li>`;
}

function progressText(detail) {
  const owned = detail.entries.filter((e) => e.owned_book_id).length;
  return `${owned} von ${detail.entries.length} in deiner Bibliothek`;
}

/** Mountet den Abschnitt „Bestenlisten“ in `host`. */
export async function mountBooklists(host, { notify = () => {}, onBookCreated = () => {} } = {}) {
  if (!host) return;
  host.innerHTML = '<p class="meta-label" role="status">Lade Bestenlisten …</p>';
  let lists;
  try {
    lists = await api.booklists();
  } catch (err) {
    host.innerHTML = `<p class="meta-label">Bestenlisten konnten nicht geladen werden: ${esc(err.message)}</p>`;
    return;
  }
  if (!lists.length) {
    host.innerHTML = '<p class="meta-label">Keine Bestenlisten vorhanden.</p>';
    return;
  }

  const state = { activeId: (lists.find((l) => !l.pending) || lists[0]).id, detail: null, token: 0 };

  host.innerHTML = `
    <div class="seg-group booklist-chips" role="group" aria-label="Bestenliste wählen">
      ${lists.map((l) => `
        <button type="button" data-list="${esc(l.id)}" aria-pressed="${l.id === state.activeId}" class="${l.pending ? 'is-pending' : ''}" title="${esc(l.title)}${l.pending ? ' (Liste folgt)' : ''}">${esc(chipLabel(l))}</button>
      `).join('')}
    </div>
    <div id="booklist-body" aria-live="polite"></div>`;

  const body = () => host.querySelector('#booklist-body');
  const meta = (id) => lists.find((l) => l.id === id);

  function renderBody() {
    const list = meta(state.activeId);
    const detail = state.detail;
    if (!detail || !list) return;
    if (detail.pending) {
      body().innerHTML = `
        <div class="state-box booklist-pending">
          <p class="body-copy">Liste folgt</p>
          <p class="meta-label">Die Einträge werden später ergänzt.</p>
          ${sourceLinkHtml(detail)}
        </div>`;
      return;
    }
    const missing = detail.entries.filter((e) => !e.owned_book_id && !e.on_wishlist).length;
    body().innerHTML = `
      <section class="panel booklist-panel" aria-label="${esc(detail.title)}">
        <div class="panel-head">
          <div>
            <h3 class="shelf-title">${esc(detail.title)}</h3>
            <span class="meta-label" id="booklist-progress">${esc(progressText(detail))}</span>
            ${sourceLinkHtml(detail)}
          </div>
          <button type="button" class="btn btn--outline btn--sm" data-action="wish-missing" ${missing ? '' : 'disabled'} title="Alle fehlenden Bücher dieser Liste auf die Wunschliste setzen">Fehlende auf Wunschliste</button>
        </div>
        <ul class="booklist-rows" role="list">
          ${detail.entries.map((e, i) => rowHtml(e, i, detail.ranked)).join('')}
        </ul>
      </section>`;
  }

  function refreshRow(index) {
    const entry = state.detail.entries[index];
    const row = host.querySelector(`[data-row="${index}"] .booklist-actions`);
    if (row) row.innerHTML = actionsHtml(entry, index);
    const progress = host.querySelector('#booklist-progress');
    if (progress) progress.textContent = progressText(state.detail);
  }

  async function loadList(id) {
    const token = ++state.token;
    state.activeId = id;
    host.querySelectorAll('[data-list]').forEach((btn) => {
      btn.setAttribute('aria-pressed', btn.dataset.list === id ? 'true' : 'false');
    });
    body().innerHTML = '<p class="meta-label">Lade Liste …</p>';
    try {
      const detail = await api.booklist(id);
      if (token !== state.token) return;
      state.detail = detail;
      renderBody();
    } catch (err) {
      if (token !== state.token) return;
      body().innerHTML = `<p class="meta-label">Die Liste konnte nicht geladen werden: ${esc(err.message)}</p>`;
    }
  }

  /** Legt ein Buch aus einem Eintrag an oder setzt ein vorhandenes Wunschbuch um. Gibt die Buch-ID zurück. */
  async function addEntry(entry, wish) {
    if (!wish && entry.wishlist_book_id) {
      await api.updateReading(entry.wishlist_book_id, { status: 'unread', ownership: 'physical' });
      return entry.wishlist_book_id;
    }
    const created = await api.createBook({
      title: entry.title,
      authors: entry.author ? [entry.author] : [],
      isbn13: entry.isbn13 || null,
      published_date: entry.year ? String(entry.year) : null,
      ownership: wish ? 'none' : 'physical',
      add_to_wishlist: wish,
    });
    return created.id;
  }

  async function syncBook(id) {
    try {
      const book = await api.getBook(id);
      onBookCreated(book);
    } catch {
      // Die Bibliothek wird beim nächsten Öffnen ohnehin neu geladen.
    }
  }

  host.addEventListener('click', async (event) => {
    const chip = event.target.closest('[data-list]');
    if (chip) {
      if (chip.dataset.list !== state.activeId) await loadList(chip.dataset.list);
      return;
    }
    const btn = event.target.closest('[data-action]');
    if (!btn || btn.disabled || !state.detail) return;
    const action = btn.dataset.action;

    if (action === 'import' || action === 'wish') {
      const index = Number(btn.dataset.index);
      const entry = state.detail.entries[index];
      if (!entry) return;
      btn.disabled = true;
      try {
        const id = await addEntry(entry, action === 'wish');
        if (action === 'import') entry.owned_book_id = id;
        else {
          entry.on_wishlist = true;
          entry.wishlist_book_id = id;
        }
        refreshRow(index);
        await syncBook(id);
        notify(action === 'import'
          ? `„${entry.title}“ importiert.`
          : `„${entry.title}“ auf die Wunschliste gesetzt.`, 'ok');
      } catch (err) {
        btn.disabled = false;
        notify(err.message, 'error');
      }
      return;
    }

    if (action === 'wish-missing') {
      const todo = state.detail.entries
        .map((entry, index) => ({ entry, index }))
        .filter(({ entry }) => !entry.owned_book_id && !entry.on_wishlist);
      if (!todo.length) return;
      if (!confirm(`${todo.length} fehlende Bücher auf die Wunschliste setzen?`)) return;
      btn.disabled = true;
      let done = 0;
      let failed = 0;
      for (const { entry, index } of todo) {
        try {
          const id = await addEntry(entry, true);
          entry.on_wishlist = true;
          entry.wishlist_book_id = id;
          refreshRow(index);
          await syncBook(id);
          done += 1;
        } catch {
          failed += 1;
        }
        if ((done + failed) % 10 === 0 || done + failed === todo.length) {
          notify(`Wunschliste: ${done + failed} von ${todo.length} verarbeitet${failed ? `, ${failed} fehlgeschlagen` : ''}`, failed ? 'error' : 'info');
        }
      }
      btn.disabled = false;
      renderBody();
    }
  });

  await loadList(state.activeId);
}

/** Regale „Aus den Bestenlisten“ auf der öffentlichen Startseite (ohne Nutzerdaten). */
export function renderFeaturedShelves(host, shelves) {
  if (!host) return;
  if (!shelves.length) {
    host.innerHTML = '';
    return;
  }
  host.innerHTML = shelves.map((shelf, idx) => `
    <section class="shelf-section pub-section featured-shelf" aria-labelledby="featured-title-${idx}">
      <div class="shelf-header">
        <div class="shelf-header-left">
          <h2 class="shelf-title" id="featured-title-${idx}">${esc(shelf.title)}</h2>
          <a class="meta-label booklist-source" href="${esc(shelf.source_url)}" target="_blank" rel="noopener noreferrer">${esc(shelf.source_label)} <span aria-hidden="true">↗</span></a>
        </div>
      </div>
      <div class="shelf-row featured-row" tabindex="0" role="region" aria-label="Bücher aus ${esc(shelf.title)}">
        ${shelf.books.map(featuredCardHtml).join('')}
      </div>
    </section>`).join('');
}

function featuredCardHtml(book, idx) {
  // Gleicher 2:3-Rahmen und Platzhalter-Stil wie die Karten der Bibliothek (DESIGN.md R-14, T71).
  const key = `featured-${book.list_id || ''}-${book.rank ?? idx}-${book.title}`;
  const cover = book.cover_url
    ? `<img class="book-cover-img" src="${esc(book.cover_url)}" alt="Cover von ${esc(book.title)}" loading="lazy" decoding="async" width="360" height="540" />`
    : coverFallbackHtml({ id: key, title: book.title, author: book.author, accent: accentFor(key) });
  const meta = [book.author, book.year].filter(Boolean).join(' · ');
  return `
    <article class="book-card featured-card">
      <div class="book-cover-frame">${cover}</div>
      <span class="booklist-title featured-card-title">${esc(book.title)}</span>
      <span class="meta-label">${esc(meta)}</span>
    </article>`;
}

/** Kurze Zeile „In Bestenlisten: …“ für die Buchdetailseite. */
export function bookListsSummary(hits) {
  return hits
    .map((h) => (h.ranked && h.rank ? `${h.title} (Rang ${h.rank})` : h.title))
    .map(esc)
    .join(' · ');
}
