// Globale Suche in der Seitenleiste (T75). Rein clientseitig, ohne neue Requests:
// Bücher und Regale aus dem geladenen State, Seiten und Einstellungs-Abschnitte aus einem statischen Index.

import { esc } from './ui.js';

const LIMIT = 8;
const DEBOUNCE_MS = 100;

// Einstellungs-Index: Route + Abschnitts-ID. `admin` und `auth` steuern die Sichtbarkeit.
const SETTINGS_INDEX = [
  { label: 'Profil & Öffentliche Ansicht', route: '#/settings/profile', sec: 'sec-profil', kw: 'profil name anzeige öffentlich sichtbarkeit wunschliste vorschläge' },
  { label: 'Lesekreis-Freigaben', route: '#/settings/profile', sec: 'sec-kreis', kw: 'kreis sharing freigabe lesestatus zitate', auth: true },
  { label: 'E-Reader Sync (OPDS & KOSync)', route: '#/settings/profile', sec: 'sec-sync', kw: 'opds kosync koreader token e-reader' },
  { label: 'Darstellung (Tag, Nacht, Bunt)', route: '#/settings/profile', sec: 'sec-darstellung', kw: 'tag nacht bunt modus theme hell dunkel' },
  { label: 'Bibliothek & Wartung', route: '#/settings/general', sec: 'sec-wartung', kw: 'duplikate qualität cover inbox metadaten' },
  { label: 'Import & Export', route: '#/settings/general', sec: 'sec-import', kw: 'csv json goodreads bookbuddy export import' },
  { label: 'Hintergrund', route: '#/settings/general', sec: 'sec-hintergrund', kw: 'farbverlauf schlicht sanft warm kühl bauhaus intensität' },
  { label: 'Seitenleiste', route: '#/settings/general', sec: 'sec-seitenleiste', kw: 'menü links rechts ein ausblenden sidebar' },
  { label: 'Einrichtung & Tour', route: '#/settings/general', sec: 'sec-einrichtung', kw: 'einrichtung tour funktionen kennenlernen willkommen assistent setup' },
  { label: 'Version', route: '#/settings/general', sec: 'sec-version', kw: 'version app release build' },
  { label: 'Tastenbefehle', route: '#/settings/general', sec: 'sec-tastenbefehle', kw: 'tastenbefehle tasten tastatur shortcuts hotkeys kurzbefehle' },
  { label: 'Cover & Formate', route: '#/settings/general', sec: 'settings-covers-slot', kw: 'cover badge format epub pdf platzhalter overlay schatten buchrücken bauhaus memphis' },
  { label: 'Öffentliche E-Book-Ablage & Anfragen', route: '#/settings/general', sec: 'sec-admin-drops', kw: 'ablage anfragen mobi zip admin', admin: true },
  { label: 'Nacht-Jobs, EPUB->MOBI & Backups', route: '#/settings/general', sec: 'sec-admin-jobs', kw: 'nacht jobs backup sqlite konverter admin', admin: true },
  { label: "Anna's Archive API & Mirrors", route: '#/settings/general', sec: 'sec-admin-annas', kw: 'anna archive mirror api admin', admin: true },
];

const PAGES = [
  { label: 'Übersicht', hash: '#/dashboard', kw: 'startseite heute statistik übersicht' },
  { label: 'Bücher', hash: '#/', kw: 'bibliothek bücher liste' },
  { label: 'Entdecken', hash: '#/discover', kw: 'empfehlungen buchuniversum' },
  { label: 'Zitate', hash: '#/quotes', kw: 'zitate notizen clippings' },
  { label: 'Lesekreis', hash: '#/circle', kw: 'lesekreis freunde', circle: true },
  { label: 'Statistik', hash: '#/stats', kw: 'lesestatistik ziele heatmap' },
  { label: 'Profileinstellungen', hash: '#/settings/profile', kw: 'profil einstellungen' },
  { label: 'Generelle Einstellungen', hash: '#/settings/general', kw: 'einstellungen generell wartung' },
];

export const norm = (s) => String(s || '')
  .toLowerCase()
  .normalize('NFD')
  .replace(/[̀-ͯ]/g, '');

let cache = null;

// Normalisierung einmal vorberechnen; bei neuer Bücherliste (andere Array-Referenz) neu aufbauen.
function buildIndex(state) {
  const isAdmin = Boolean(state.me?.is_admin);
  const circle = Boolean(state.me?.auth_mode && state.me.auth_mode !== 'none');
  if (cache && cache.src.books === state.books && cache.src.shelves === state.shelves && cache.src.tags === state.tags && cache.src.isAdmin === isAdmin && cache.src.circle === circle) {
    return cache;
  }
  const books = (state.books || []).map((b) => {
    const authors = Array.isArray(b.authors) ? b.authors : [];
    const series = b.series ? String(b.series) : '';
    const tagNames = (b.tags || []).map((t) => t.name);
    return {
      label: b.title || 'Ohne Titel',
      sub: [authors.join(', '), series].filter(Boolean).join(' · '),
      hay: norm([b.title, ...authors, series, b.isbn13, b.isbn10, ...tagNames].filter(Boolean).join(' ')),
      tagHay: norm(tagNames.join(' ')),
      hash: `#/book/${encodeURIComponent(b.id)}`,
    };
  });
  const tags = (state.tags || []).map((t) => ({
    label: t.name,
    sub: `${t.book_count ?? 0} ${t.book_count === 1 ? 'Buch' : 'Bücher'}`,
    hay: norm(t.name),
    tagId: t.id,
    hash: '#/',
  }));
  const shelves = (state.shelves || []).map((s) => ({
    label: s.name || 'Regal',
    sub: `${s.book_count ?? 0} Bücher`,
    hay: norm(s.name),
    shelfId: s.id,
  }));
  const pages = PAGES
    .filter((p) => !p.circle || circle)
    .map((p) => ({ label: p.label, sub: 'Seite', hay: norm(`${p.label} ${p.kw}`), hash: p.hash }));
  const settings = SETTINGS_INDEX
    .filter((s) => (!s.admin || isAdmin) && (!s.auth || circle))
    .map((s) => ({ label: s.label, sub: 'Einstellungen', hay: norm(`${s.label} ${s.kw}`), hash: `${s.route}?sec=${s.sec}` }));
  cache = { src: { books: state.books, shelves: state.shelves, tags: state.tags, isAdmin, circle }, books, shelves, tags, pages, settings };
  return cache;
}

export function searchGroups(query, state) {
  const q = norm(query).trim();
  if (!q) return [];
  const ix = buildIndex(state);
  const pick = (list) => list.filter((it) => it.hay.includes(q)).slice(0, LIMIT);
  // "#name" sucht nur in Tags: Bücher mit diesem Tag und Tags mit diesem Namen.
  if (q.startsWith('#')) {
    const needle = q.slice(1).trim();
    if (!needle) return [];
    return [
      { title: 'Bücher mit Tag', items: ix.books.filter((it) => it.tagHay.includes(needle)).slice(0, LIMIT) },
      { title: 'Tags', items: ix.tags.filter((it) => it.hay.includes(needle)).slice(0, LIMIT) },
    ].filter((g) => g.items.length);
  }
  const fulltext = q.length >= 3
    ? [{ title: 'Volltext', items: [{ label: `In Büchern suchen: ${query.trim()}`, sub: 'Textsuche', hay: q, hash: `#/textsuche?q=${encodeURIComponent(query.trim())}` }] }]
    : [];
  return [
    { title: 'Bücher', items: pick(ix.books) },
    { title: 'Regale', items: pick(ix.shelves) },
    { title: 'Tags', items: pick(ix.tags) },
    { title: 'Seiten', items: pick(ix.pages) },
    { title: 'Einstellungen', items: pick(ix.settings) },
    ...fulltext,
  ].filter((g) => g.items.length);
}

// Verdrahtet das Suchfeld in `root`. `go(hash, before)` navigiert, `ensureVisible()` blendet die Seitenleiste ein.
export function initGlobalSearch({ root, state, go, ensureVisible }) {
  root.innerHTML = `
    <div class="gs-wrap">
      <label class="gs-label" for="gs-input">Suche in Büchern, Regalen und Einstellungen</label>
      <input type="search" id="gs-input" class="input gs-input" role="combobox" aria-expanded="false"
        aria-controls="gs-list" aria-autocomplete="list" aria-haspopup="listbox" autocomplete="off"
        placeholder="Suchen … (/ oder Strg+K)" />
      <div class="gs-panel" id="gs-list" role="listbox" aria-label="Suchergebnisse" hidden></div>
    </div>`;
  const input = root.querySelector('#gs-input');
  const panel = root.querySelector('#gs-list');
  let items = [];
  let active = -1;
  let timer = null;

  const isOpen = () => !panel.hidden;
  function close() {
    panel.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    active = -1;
  }
  function setActive(idx) {
    active = idx;
    panel.querySelectorAll('[role="option"]').forEach((el, i) => {
      el.setAttribute('aria-selected', String(i === idx));
      el.classList.toggle('is-active', i === idx);
    });
    const el = items.length ? panel.querySelector(`[data-gs-index="${idx}"]`) : null;
    if (el) {
      input.setAttribute('aria-activedescendant', el.id);
      el.scrollIntoView({ block: 'nearest' });
    } else {
      input.removeAttribute('aria-activedescendant');
    }
  }
  function render() {
    const groups = searchGroups(input.value, state);
    items = groups.flatMap((g) => g.items);
    if (!input.value.trim()) {
      close();
      return;
    }
    let n = 0;
    // "Keine Treffer" gilt für den lokalen Bestand; der Volltext-Eintrag steht trotzdem darunter.
    const localHits = groups.some((g) => g.title !== 'Volltext');
    const noLocal = localHits ? '' : '<p class="gs-empty meta-label" role="presentation">Keine Treffer</p>';
    panel.innerHTML = groups.length
      ? noLocal + groups.map((g) => `
          <div class="gs-group" role="presentation">
            <span class="gs-group-title meta-label">${esc(g.title)}</span>
            ${g.items.map((it) => {
              const idx = n++;
              return `<div role="option" id="gs-opt-${idx}" class="gs-item" data-gs-index="${idx}" aria-selected="false">
                <span class="gs-item-label">${esc(it.label)}</span>
                ${it.sub ? `<span class="gs-item-sub meta-label">${esc(it.sub)}</span>` : ''}
              </div>`;
            }).join('')}
          </div>`).join('')
      : '<p class="gs-empty meta-label" role="presentation">Keine Treffer</p>';
    panel.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    setActive(items.length ? 0 : -1);
  }
  function activate(idx) {
    const it = items[idx];
    if (!it) return;
    if (it.shelfId) state.filter.shelf = it.shelfId;
    if (it.tagId) state.filter.tags = [it.tagId];
    input.value = '';
    close();
    input.blur();
    go(it.hash);
  }

  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(render, DEBOUNCE_MS);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' && isOpen() && items.length) {
      e.preventDefault();
      setActive((active + 1) % items.length);
    } else if (e.key === 'ArrowUp' && isOpen() && items.length) {
      e.preventDefault();
      setActive((active - 1 + items.length) % items.length);
    } else if (e.key === 'Enter') {
      if (isOpen() && active >= 0) {
        e.preventDefault();
        activate(active);
      }
    } else if (e.key === 'Escape') {
      if (isOpen()) {
        e.preventDefault();
        close();
      } else if (input.value) {
        input.value = '';
      } else {
        input.blur();
      }
    }
  });
  panel.addEventListener('mousedown', (e) => e.preventDefault());
  panel.addEventListener('click', (e) => {
    const opt = e.target instanceof Element ? e.target.closest('[role="option"]') : null;
    if (opt) activate(Number(opt.dataset.gsIndex));
  });
  input.addEventListener('blur', () => { setTimeout(close, 120); });

  // `/` und Strg+K (Cmd+K) fokussieren die Suche, außer man tippt schon in einem Feld.
  document.addEventListener('keydown', (e) => {
    if (document.body.classList.contains('is-guided')) return;
    const t = e.target;
    const typing = t instanceof Element && (t.closest('input, textarea, select, [contenteditable="true"]'));
    const cmdK = (e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K');
    if (cmdK || (e.key === '/' && !typing && !e.ctrlKey && !e.metaKey && !e.altKey)) {
      const modalOpen = !document.getElementById('modal-backdrop')?.hidden;
      if (modalOpen) return;
      e.preventDefault();
      // Auf dem Handy gibt es keine Seitenleiste: die Suchseite übernimmt.
      if (window.matchMedia('(max-width: 960px)').matches) {
        go('#/suche');
        return;
      }
      ensureVisible?.();
      input.focus();
      input.select();
    }
  });
}
