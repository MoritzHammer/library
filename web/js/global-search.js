// Globale Suche in der Seitenleiste (T75). Rein clientseitig, ohne neue Requests:
// Bücher und Regale aus dem geladenen State, Seiten und Einstellungs-Abschnitte aus einem statischen Index.

import { html, render } from '/kit/js/dom.js';
import { booksText } from './stats-format.js';


const LIMIT = 8;
const DEBOUNCE_MS = 100;

// Einstellungs-Index: Route + Abschnitts-ID. `admin` und `auth` steuern die Sichtbarkeit.
const SETTINGS_INDEX = [
  { label: 'Profil und Anzeigename', route: '#/settings/konto', sec: 'sec-profil', kw: 'profil name anzeige öffentlich sichtbarkeit wunschliste vorschläge' },
  { label: 'Lesekreis-Freigaben', route: '#/settings/konto', sec: 'sec-kreis', kw: 'kreis sharing freigabe lesestatus zitate', auth: true },
  { label: 'E-Reader (OPDS und KOReader)', route: '#/settings/geraete', sec: 'sec-sync', kw: 'opds kosync koreader token e-reader' },
  { label: 'Widgets einbinden', route: '#/settings/geraete', sec: 'sec-widgets', kw: 'widget homepage iframe schlüssel lesewidget' },
  { label: 'Modus (Tag, Nacht, Bunt)', route: '#/settings/darstellung', sec: 'sec-darstellung', kw: 'tag nacht bunt modus theme hell dunkel' },
  { label: 'Hintergrund', route: '#/settings/darstellung', sec: 'sec-hintergrund', kw: 'farbverlauf schlicht sanft warm kühl bauhaus intensität' },
  { label: 'Cover und Formate', route: '#/settings/darstellung', sec: 'settings-covers-slot', kw: 'cover badge format epub pdf platzhalter overlay schatten buchrücken bauhaus memphis' },
  { label: 'Seitenbreite', route: '#/settings/darstellung', sec: 'sec-seitenbreite', kw: 'breite leerraum schmal breit voll', desktop: true },
  { label: 'Seitenleiste', route: '#/settings/darstellung', sec: 'sec-seitenleiste', kw: 'menü links rechts ein ausblenden sidebar', desktop: true },
  { label: 'Bibliothek und Wartung', route: '#/settings/bibliothek', sec: 'sec-wartung', kw: 'duplikate qualität cover inbox metadaten' },
  { label: 'Bücher zusammenführen', route: '#/settings/bibliothek', sec: 'sec-zusammenfuehren', kw: 'zusammenführen verbinden mergen doppelt duplikate vereinen' },
  { label: 'Buch aufteilen', route: '#/settings/bibliothek', sec: 'sec-aufteilen', kw: 'aufteilen trennen datei verschieben falsches buch split' },
  { label: 'Autoren, Genres und Reihen aufräumen', route: '#/settings/bibliothek', sec: 'sec-namen', kw: 'umbenennen zusammenlegen schreibweise autor genre reihe serie' },
  { label: 'Papierkorb', route: '#/settings/bibliothek', sec: 'sec-papierkorb', kw: 'gelöscht wiederherstellen rückgängig löschen trash' },
  { label: 'Speicher', route: '#/settings/bibliothek', sec: 'sec-speicher', kw: 'speicherplatz größe dateien fehlend belegt' },
  { label: 'E-Book-Dateien', route: '#/settings/bibliothek', sec: 'sec-epub', kw: 'epub metadaten reparieren schreiben' },
  { label: 'Import und Export', route: '#/settings/bibliothek', sec: 'sec-import', kw: 'csv json goodreads bookbuddy export import' },
  { label: 'Einrichtung', route: '#/settings/hilfe', sec: 'sec-einrichtung', kw: 'einrichtung tour funktionen kennenlernen willkommen assistent setup' },
  { label: 'Tastenbefehle', route: '#/settings/hilfe', sec: 'sec-tastenbefehle', kw: 'tastenbefehle tasten tastatur shortcuts hotkeys kurzbefehle', desktop: true },
  { label: 'Version', route: '#/settings/hilfe', sec: 'sec-version', kw: 'version app release build' },
  { label: 'Ablage und Anfragen', route: '#/settings/verwaltung', sec: 'sec-admin-drops', kw: 'ablage anfragen mobi zip admin', admin: true },
  { label: 'Nacht-Jobs und Backups', route: '#/settings/verwaltung', sec: 'sec-admin-jobs', kw: 'nacht jobs backup sqlite konverter admin', admin: true },
  { label: 'Textsuche in Büchern', route: '#/settings/verwaltung', sec: 'sec-fulltext', kw: 'volltext suche index text admin', admin: true },
];

const PAGES = [
  { label: 'Übersicht', hash: '#/dashboard', kw: 'startseite heute statistik übersicht' },
  { label: 'Bücher', hash: '#/', kw: 'bibliothek bücher liste' },
  { label: 'Entdecken', hash: '#/discover', kw: 'empfehlungen buchuniversum' },
  { label: 'Zitate', hash: '#/quotes', kw: 'zitate notizen clippings' },
  { label: 'Lesekreis', hash: '#/circle', kw: 'lesekreis freunde', circle: true },
  { label: 'Statistik', hash: '#/stats', kw: 'lesestatistik ziele heatmap' },
  { label: 'Tagebuch', hash: '#/tagebuch', kw: 'verlauf gelesen gelesene bücher historie chronik lesetagebuch' },
  { label: 'Regale teilen', hash: '#/teilen', kw: 'teilen öffentlich link verschicken buchrücken regal jahresliste freigabe qr' },
  { label: 'Top 10', hash: '#/top', kw: 'top ten beste bücher des jahres rangliste' },
  { label: 'Einstellungen', hash: '#/settings', kw: 'einstellungen konto darstellung bibliothek geräte hilfe verwaltung generell wartung profil' },
];

export const norm = (s) => String(s || '')
  .toLowerCase()
  .normalize('NFD')
  .replace(/[̀-ͯ]/g, '');

let cache = null;

// Normalisierung einmal vorberechnen; bei neuer Bücherliste (andere Array-Referenz) neu aufbauen.
function buildIndex(state) {
  const isAdmin = Boolean(state.me?.is_admin);
  const desktopNow = window.matchMedia?.('(min-width: 961px)').matches !== false;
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
    sub: booksText(s.book_count ?? 0),
    hay: norm(s.name),
    shelfId: s.id,
  }));
  const pages = PAGES
    .filter((p) => !p.circle || circle)
    .map((p) => ({ label: p.label, sub: 'Seite', hay: norm(`${p.label} ${p.kw}`), hash: p.hash }));
  const settings = SETTINGS_INDEX
    .filter((s) => (!s.admin || isAdmin) && (!s.auth || circle) && (!s.desktop || desktopNow))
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
  render(root, html`
    <div class="gs-wrap">
      <label class="gs-label" for="gs-input">Suche in Büchern, Regalen und Einstellungen</label>
      <input type="search" id="gs-input" class="input gs-input" role="combobox" aria-expanded="false"
        aria-controls="gs-list" aria-autocomplete="list" aria-haspopup="listbox" autocomplete="off"
        placeholder="Suchen … (/ oder Strg+K)" />
      <div class="gs-panel" id="gs-list" role="listbox" aria-label="Suchergebnisse" hidden></div>
    </div>`);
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
  function draw() {
    const groups = searchGroups(input.value, state);
    items = groups.flatMap((g) => g.items);
    if (!input.value.trim()) {
      close();
      return;
    }
    let n = 0;
    // "Keine Treffer" gilt für den lokalen Bestand; der Volltext-Eintrag steht trotzdem darunter.
    const localHits = groups.some((g) => g.title !== 'Volltext');
    const noLocal = localHits ? '' : html`<p class="gs-empty meta-label" role="presentation">Keine Treffer</p>`;
    render(panel, html`${groups.length
      ? html`${[noLocal, groups.map((g) => html`
          <div class="gs-group" role="presentation">
            <span class="gs-group-title meta-label">${g.title}</span>
            ${g.items.map((it) => {
              const idx = n++;
              return html`<div role="option" id="gs-opt-${idx}" class="gs-item" data-gs-index="${idx}" aria-selected="false">
                <span class="gs-item-label">${it.label}</span>
                ${it.sub ? html`<span class="gs-item-sub meta-label">${it.sub}</span>` : ''}
              </div>`;
            })}
          </div>`)]}`
      : html`<p class="gs-empty meta-label" role="presentation">Keine Treffer</p>`}`);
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
    timer = setTimeout(draw, DEBOUNCE_MS);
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

  // Fokussiert die Suche. Auf dem Handy gibt es keine Seitenleiste: die Suchseite übernimmt.
  const focusSearch = () => {
    if (window.matchMedia('(max-width: 960px)').matches) {
      go('#/suche');
      return;
    }
    ensureVisible?.();
    input.focus();
    input.select();
  };

  // Lupe in der Kopfzeile.
  const headerBtn = document.getElementById('btn-header-search');
  if (headerBtn) {
    headerBtn.addEventListener('click', focusSearch);
    headerBtn.hidden = false;
  }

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
      focusSearch();
    }
  });
}
