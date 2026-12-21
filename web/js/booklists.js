// Bestenlisten (T65) im Bereich Entdecken, Hinweise auf der Buchdetailseite (T65)
// und Detailseite eines Listeneintrags. Wird per dynamischem import() geladen.
// DOM wird je Ansicht in einem Rutsch geschrieben, Ereignisse laufen über Delegation.

import { api } from './api.js';
import { accentFor, confirmDialog, coverFallbackHtml, esc } from './ui.js';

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

function rowHtml(entry, index, ranked, listId) {
  const hasRank = ranked && entry.rank != null;
  const rank = hasRank ? `<span class="booklist-rank">${esc(entry.rank)}</span>` : '';
  const meta = [entry.author, entry.year].filter(Boolean).join(' · ');
  // Besitzt man das Buch, führt die Zeile direkt zum Buch, sonst zur Eintrags-Detailseite.
  const href = entry.owned_book_id
    ? `#/book/${encodeURIComponent(entry.owned_book_id)}`
    : `#/booklist/${encodeURIComponent(listId)}/${index}`;
  return `
    <li class="booklist-row${hasRank ? '' : ' booklist-row--unranked'}" data-row="${index}">
      ${rank}
      <div class="booklist-info">
        <a class="booklist-title booklist-link" href="${href}" title="${entry.owned_book_id ? 'Buch öffnen' : 'Details'} zu „${esc(entry.title)}“">${esc(entry.title)}</a>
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

  const remembered = rememberedList();
  const state = {
    activeId: (lists.find((l) => l.id === remembered && !l.pending) || lists.find((l) => !l.pending) || lists[0]).id,
    detail: null,
    token: 0,
  };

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
          ${detail.entries.map((e, i) => rowHtml(e, i, detail.ranked, detail.id)).join('')}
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
    rememberList(id);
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

  const addEntry = (entry, wish) => addEntryToLibrary(entry, wish);
  const syncBook = (id) => syncCreatedBook(id, onBookCreated);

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
      const ok = await confirmDialog({
        title: 'Auf Wunschliste setzen',
        message: `${todo.length} fehlende Bücher auf die Wunschliste setzen?`,
        confirmLabel: 'Auf Wunschliste setzen',
      });
      if (!ok) return;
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
  if (consumeReturnFlag()) host.scrollIntoView({ block: 'start' });
}

/** Kurze Zeile „In Bestenlisten: …“ für die Buchdetailseite. */
export function bookListsSummary(hits) {
  return hits
    .map((h) => (h.ranked && h.rank ? `${h.title} (Rang ${h.rank})` : h.title))
    .map(esc)
    .join(' · ');
}

// ─── Gemeinsame Helfer (Liste und Detailseite) ───

const ACTIVE_KEY = 'bib_booklist_active';
const RETURN_KEY = 'bib_booklist_return';

function rememberedList() {
  try { return sessionStorage.getItem(ACTIVE_KEY) || ''; } catch { return ''; }
}

function rememberList(id) {
  try { sessionStorage.setItem(ACTIVE_KEY, id); } catch { /* ohne Speicher keine Erinnerung */ }
}

function setReturnFlag() {
  try { sessionStorage.setItem(RETURN_KEY, '1'); } catch { /* egal */ }
}

function consumeReturnFlag() {
  try {
    const v = sessionStorage.getItem(RETURN_KEY) === '1';
    sessionStorage.removeItem(RETURN_KEY);
    return v;
  } catch { return false; }
}

/** Legt ein Buch aus einem Eintrag an oder setzt ein vorhandenes Wunschbuch um. Gibt die Buch-ID zurück. */
async function addEntryToLibrary(entry, wish, meta = null) {
  if (!wish && entry.wishlist_book_id) {
    await api.updateReading(entry.wishlist_book_id, { status: 'unread', ownership: 'physical' });
    return entry.wishlist_book_id;
  }
  const created = await api.createBook({
    title: entry.title,
    authors: entry.author ? [entry.author] : [],
    isbn13: entry.isbn13 || meta?.isbn13 || null,
    published_date: entry.year ? String(entry.year) : (meta?.published_date || null),
    description: meta?.description || null,
    page_count: meta?.page_count || null,
    publisher: meta?.publisher || null,
    cover_url: meta?.cover_url || null,
    ownership: wish ? 'none' : 'physical',
    add_to_wishlist: wish,
  });
  return created.id;
}

async function syncCreatedBook(id, onBookCreated) {
  try {
    onBookCreated(await api.getBook(id));
  } catch {
    // Die Bibliothek wird beim nächsten Öffnen ohnehin neu geladen.
  }
}

// ─── Detailseite eines Listeneintrags (#/booklist/{liste}/{index}) ───

function entryActionsHtml(entry) {
  if (entry.owned_book_id) {
    return `<a class="btn btn--primary" href="#/book/${esc(entry.owned_book_id)}" title="Buch in deiner Bibliothek öffnen">In deiner Bibliothek</a>`;
  }
  if (entry.on_wishlist) {
    return `
      <span class="badge badge--wish bl-entry-badge">Auf deiner Wunschliste</span>
      ${entry.wishlist_book_id ? `<a class="btn btn--outline" href="#/book/${esc(entry.wishlist_book_id)}" title="Wunschbuch öffnen">Buch öffnen</a>` : ''}
      <button type="button" class="btn btn--outline" data-entry-action="import" title="Als vorhanden in die Bibliothek übernehmen">Ich habe es</button>`;
  }
  return `
    <button type="button" class="btn btn--primary" data-entry-action="wish" title="Auf die Wunschliste setzen">Auf die Wunschliste</button>
    <button type="button" class="btn btn--outline" data-entry-action="import" title="In deine Bibliothek importieren (Besitzart physisch, ohne Datei)">Importieren</button>`;
}

function entryCoverHtml(detail, meta) {
  const e = detail.entry;
  const key = `bl-${detail.list.id}-${detail.index}`;
  const fallback = coverFallbackHtml({ id: key, title: e.title, author: e.author, accent: accentFor(key) });
  const src = detail.cover_url || (meta?.cover_url ? api.proxyCoverUrl(meta.cover_url) : '');
  if (!src) return fallback;
  return `<img class="book-cover-img" src="${esc(src)}" alt="Cover von ${esc(e.title)}" data-title="${esc(e.title)}" data-author="${esc(e.author)}" decoding="async" width="360" height="540" />`;
}

/** Rendert die Detailseite eines Bestenlisten-Eintrags. */
export async function renderBooklistEntryPage({ viewRoot, hash, notify = () => {}, onBookCreated = () => {} }) {
  const m = /^#\/booklist\/([^/]+)\/(\d+)/.exec(hash);
  const listId = m ? decodeURIComponent(m[1]) : '';
  const index = m ? Number(m[2]) : -1;
  window.scrollTo(0, 0);
  viewRoot.innerHTML = `
    <div class="page-head">
      <div class="page-head-titles">
        <a href="#/discover" class="btn btn--outline btn--sm settings-back" data-bl-back title="Zurück zu den Bestenlisten"><span aria-hidden="true">←</span> Bestenlisten</a>
      </div>
    </div>
    <div class="state-box" role="status"><p class="meta-label">Lade Eintrag …</p></div>`;
  viewRoot.querySelector('[data-bl-back]')?.addEventListener('click', setReturnFlag);
  if (!listId || index < 0) {
    viewRoot.querySelector('.state-box').innerHTML = '<p class="meta-label">Eintrag nicht gefunden.</p>';
    return;
  }

  let detail;
  try {
    detail = await api.booklistEntry(listId, index);
  } catch (err) {
    viewRoot.querySelector('.state-box').innerHTML = `<p class="meta-label">Eintrag nicht gefunden: ${esc(err.message)}</p>`;
    return;
  }
  if (!location.hash.startsWith(`#/booklist/`)) return;
  rememberList(detail.list.id);

  const e = detail.entry;
  let meta = null;
  const place = detail.list.ranked && e.rank ? `Platz ${e.rank} · ` : '';
  const alsoIn = detail.also_in.length
    ? `<div class="bl-entry-also">
        <span class="meta-label">Steht auch in</span>
        <ul class="bl-entry-also-list" role="list">
          ${detail.also_in.map((h) => `<li><a href="#/discover" data-bl-list="${esc(h.list_id)}">${esc(h.title)}${h.ranked && h.rank ? ` <span class="meta-label">Platz ${esc(h.rank)}</span>` : ''}</a></li>`).join('')}
        </ul>
      </div>`
    : '';

  viewRoot.innerHTML = `
    <div class="page-head">
      <div class="page-head-titles">
        <a href="#/discover" class="btn btn--outline btn--sm settings-back" data-bl-back title="Zurück zu den Bestenlisten"><span aria-hidden="true">←</span> Bestenlisten</a>
      </div>
    </div>
    <article class="bl-entry" aria-labelledby="bl-entry-title">
      <div class="bl-entry-cover"><div class="book-cover-frame" id="bl-entry-cover">${entryCoverHtml(detail, null)}</div></div>
      <div class="bl-entry-info">
        <span class="meta-label">${esc(place)}${esc(detail.list.title)}</span>
        <h1 class="detail-title" id="bl-entry-title">${esc(e.title)}</h1>
        <p class="detail-authors">${esc(e.author)}</p>
        <dl class="bl-entry-facts" id="bl-entry-facts">
          ${e.year ? `<div><dt class="meta-label">Erschienen</dt><dd>${esc(e.year)}</dd></div>` : ''}
        </dl>
        <div class="bl-entry-actions" id="bl-entry-actions">${entryActionsHtml(e)}</div>
        <p class="body-copy bl-entry-desc" id="bl-entry-desc" aria-live="polite"><span class="meta-label">Lade Beschreibung …</span></p>
        ${alsoIn}
        <p class="meta-label">Quelle: <a class="booklist-source" href="${esc(detail.list.source_url)}" target="_blank" rel="noopener noreferrer">${esc(detail.list.source_label)} <span aria-hidden="true">↗</span></a></p>
      </div>
    </article>`;

  viewRoot.querySelectorAll('[data-bl-back]').forEach((a) => a.addEventListener('click', setReturnFlag));
  viewRoot.addEventListener('click', async (ev) => {
    const listLink = ev.target.closest('[data-bl-list]');
    if (listLink) {
      rememberList(listLink.dataset.blList);
      setReturnFlag();
      return;
    }
    const btn = ev.target.closest('[data-entry-action]');
    if (!btn || btn.disabled) return;
    const wish = btn.dataset.entryAction === 'wish';
    btn.disabled = true;
    try {
      const id = await addEntryToLibrary(e, wish, meta);
      if (wish) {
        e.on_wishlist = true;
        e.wishlist_book_id = id;
      } else {
        e.owned_book_id = id;
      }
      viewRoot.querySelector('#bl-entry-actions').innerHTML = entryActionsHtml(e);
      await syncCreatedBook(id, onBookCreated);
      notify(wish ? `„${e.title}“ steht auf deiner Wunschliste.` : `„${e.title}“ importiert.`, 'ok');
    } catch (err) {
      btn.disabled = false;
      notify(err.message, 'error');
    }
  });

  // Beschreibung und Details im Hintergrund über die vorhandene Metadaten-Suche.
  const descEl = viewRoot.querySelector('#bl-entry-desc');
  try {
    const cands = await api.searchMetadata({ title: e.title, author: e.author, lang: detail.list.language });
    meta = Array.isArray(cands) ? cands.find((c) => c.description || c.page_count || c.cover_url) || cands[0] || null : null;
  } catch {
    meta = null;
  }
  if (!descEl.isConnected) return;
  descEl.innerHTML = meta?.description
    ? esc(meta.description.length > 900 ? `${meta.description.slice(0, 900).trimEnd()} …` : meta.description)
    : '<span class="meta-label">Keine Beschreibung gefunden.</span>';
  const facts = viewRoot.querySelector('#bl-entry-facts');
  if (facts && meta) {
    const add = (label, value) => (value ? `<div><dt class="meta-label">${label}</dt><dd>${esc(value)}</dd></div>` : '');
    facts.insertAdjacentHTML('beforeend', add('Seiten', meta.page_count) + add('Verlag', meta.publisher) + add('ISBN', meta.isbn13));
  }
  if (!detail.cover_url && meta?.cover_url) {
    const frame = viewRoot.querySelector('#bl-entry-cover');
    if (frame) frame.innerHTML = entryCoverHtml(detail, meta);
  }
}
