// Seite „Suche“ (#/suche?q=) für das Handy. Nutzt denselben Index wie die Seitenleisten-Suche
// (searchGroups aus global-search.js), zeigt die Treffer aber als große Liste.

import { esc } from './ui.js';
import { searchGroups } from './global-search.js';

const DEBOUNCE_MS = 120;

function queryFromHash(hash) {
  const i = hash.indexOf('?');
  if (i < 0) return '';
  return new URLSearchParams(hash.slice(i + 1)).get('q') || '';
}

// Ohne Eingabe: eigene Regale und Tags als antippbare Liste, sonst nichts.
function browseHtml(state) {
  const shelves = state.shelves || [];
  const tags = state.tags || [];
  if (!shelves.length && !tags.length) return '';
  return `
    <div class="search-browse">
      ${shelves.length ? `
        <section class="search-browse-group" aria-label="Regale">
          <h2 class="meta-label search-group-title">Regale</h2>
          <div class="search-chips">
            ${shelves.map((s) => `<button type="button" class="search-chip" data-search-shelf="${esc(s.id)}">${esc(s.name || 'Regal')} <span class="search-chip-count">${s.book_count ?? 0}</span></button>`).join('')}
          </div>
        </section>` : ''}
      ${tags.length ? `
        <section class="search-browse-group" aria-label="Tags">
          <h2 class="meta-label search-group-title">Tags</h2>
          <div class="search-chips">
            ${tags.map((t) => `<button type="button" class="search-chip" data-search-tag="${esc(t.id)}">${esc(t.name)} <span class="search-chip-count">${t.book_count ?? 0}</span></button>`).join('')}
          </div>
        </section>` : ''}
    </div>`;
}

function resultsHtml(query, groups) {
  const q = query.trim();
  const local = groups.filter((g) => g.title !== 'Volltext');
  const groupsHtml = local.map((g) => `
    <section class="search-group" aria-label="${esc(g.title)}">
      <h2 class="meta-label search-group-title">${esc(g.title)}</h2>
      <ul class="search-list">
        ${g.items.map((it) => `
          <li><a class="search-hit" href="${esc(it.hash || '#/')}" ${it.shelfId ? `data-search-shelf-hit="${esc(it.shelfId)}"` : ''} ${it.tagId ? `data-search-tag-hit="${esc(it.tagId)}"` : ''}>
            <span class="search-hit-label">${esc(it.label)}</span>
            ${it.sub ? `<span class="search-hit-sub meta-label">${esc(it.sub)}</span>` : ''}
          </a></li>`).join('')}
      </ul>
    </section>`).join('');
  const none = local.length ? '' : `<p class="hint search-empty">Keine Treffer für „${esc(q)}“.</p>`;
  const textHit = q.length >= 3 && !q.startsWith('#')
    ? `<a class="search-action" href="#/textsuche?q=${encodeURIComponent(q)}">In Büchern nach „${esc(q)}“ suchen</a>`
    : '';
  const addHit = q && !q.startsWith('#')
    ? `<button type="button" class="search-action" data-search-add="${esc(q)}">„${esc(q)}“ neu hinzufügen</button>`
    : '';
  return `${none}${groupsHtml}${q ? `<div class="search-actions">${textHit}${addHit}</div>` : ''}`;
}

// `go` navigiert, `openAdd(term)` öffnet den Buch-Dialog mit Suchbegriff.
export function renderSearchPage({ viewRoot, hash, state, go, openAdd }) {
  const initial = queryFromHash(hash);
  viewRoot.innerHTML = `
    <div class="search-page">
      <h1 class="section-title">SUCHE</h1>
      <form class="search-form" id="search-form" role="search">
        <label class="sr-only" for="search-input">Suchen in Büchern, Regalen, Tags und Einstellungen</label>
        <input type="search" id="search-input" class="input search-input" placeholder="Titel, Autor, Tag oder Einstellung" autocomplete="off" value="${esc(initial)}" />
      </form>
      <div id="search-results" aria-live="polite"></div>
    </div>`;

  const input = viewRoot.querySelector('#search-input');
  const results = viewRoot.querySelector('#search-results');
  let timer = null;

  function paint() {
    const q = input.value;
    if (!q.trim()) {
      results.innerHTML = browseHtml(state);
      return;
    }
    results.innerHTML = resultsHtml(q, searchGroups(q, state));
  }

  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      paint();
      const q = input.value.trim();
      const target = q ? `#/suche?q=${encodeURIComponent(q)}` : '#/suche';
      if (location.hash !== target) history.replaceState(history.state, '', target);
    }, DEBOUNCE_MS);
  });
  viewRoot.querySelector('#search-form').addEventListener('submit', (e) => e.preventDefault());

  viewRoot.addEventListener('click', (e) => {
    const t = e.target instanceof Element ? e.target : null;
    if (!t) return;
    const shelf = t.closest('[data-search-shelf]');
    if (shelf) { state.filter.shelf = shelf.dataset.searchShelf; go('#/'); return; }
    const tag = t.closest('[data-search-tag]');
    if (tag) { state.filter.tags = [tag.dataset.searchTag]; go('#/'); return; }
    const add = t.closest('[data-search-add]');
    if (add) { openAdd?.(add.dataset.searchAdd); return; }
    const hit = t.closest('[data-search-shelf-hit]');
    if (hit) { state.filter.shelf = hit.dataset.searchShelfHit; }
    const tagHit = t.closest('[data-search-tag-hit]');
    if (tagHit) { state.filter.tags = [tagHit.dataset.searchTagHit]; }
  });

  paint();
  // Tippen auf „Suche“ in der unteren Leiste öffnet mit Fokus im Feld.
  if (!initial) input.focus({ preventScroll: true });
}
