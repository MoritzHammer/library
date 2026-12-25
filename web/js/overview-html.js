// Bücherseite: Karten, Regale, Reihen und Raster als HTML.
import { html } from '/kit/js/dom.js';
import { fmtDateDe, fmtStars, priorityConfig, progressPercent, renderCoverMarkup, renderDueBadge } from './ui.js';
import { coverMetaHtml, coverTimeHtml, formatChipHtml } from './cover-badges.js';
import { collapseEditions, workBadgeHtml } from './works.js';
import { getCoverPrefs } from './cover-prefs.js';
import { getBooksDisplayMode, renderSpineShelvesHtml } from './bookshelf-spines.js';
import { bookInShelf, defaultGridLimit, editionsGrouped, gridStepSize, hasActiveFilter, smartRuleSummary, state } from './app-state.js';

const SHELF_PREVIEW_LIMIT = 8;

// ─── BOOK CARD RENDERING ───

export function renderBookCard(book) {
  const statusBadge = book.status === 'reading'
    ? html`<span class="badge badge--reading">Liest</span>`
    : book.status === 'read'
      ? html`<span class="badge badge--read">Gelesen${book.read_count > 1 ? ` ×${book.read_count}` : ''}</span>`
      : book.status === 'abandoned'
        ? html`<span class="badge badge--abandoned">Abgebrochen</span>`
        : '';
  const wlId = state.me?.wishlist_shelf_id;
  const onWishlist = Boolean(wlId && (book.shelf_ids || []).includes(wlId));
  const prioCfg = priorityConfig(book.status, book.ownership, onWishlist);
  const dueBadge = book.ownership === 'library' && book.library_due_at ? renderDueBadge(book.library_due_at) : '';
  const isWishlistOnly = book.ownership === 'none' && !(book.formats && book.formats.length) && onWishlist;
  // Dateiformate stehen als Chip unten rechts (formatChipHtml); oben bleibt nur der Besitz-Badge ohne Dateien.
  const hasFormats = Boolean(book.formats && book.formats.length);
  const formatBadge = hasFormats
    ? ''
    : book.ownership === 'physical'
      ? html`<span class="badge badge--nofile">Physisch</span>`
      : book.ownership === 'both'
        ? html`<span class="badge badge--nofile">Beides</span>`
        : book.ownership === 'digital'
          ? html`<span class="badge badge--nofile">Digital</span>`
          : book.ownership === 'library'
            ? (dueBadge || html`<span class="badge badge--library" title="Geliehen aus der Bücherei">Bücherei</span>`)
            : onWishlist
              ? (prioCfg.showOnCover && book.wishlist_rank
                  ? html`<span class="badge badge--wish" title="${prioCfg.badgeTitlePrefix} ${book.wishlist_rank} von 10">Wunsch ${book.wishlist_rank}/10</span>`
                  : html`<span class="badge badge--wish">Wunsch</span>`)
              : html`<span class="badge badge--nofile">Ohne Datei</span>`;
  const priorityBadge = (!isWishlistOnly && prioCfg.showOnCover && book.wishlist_rank)
    ? html`<span class="badge badge--prio" title="${prioCfg.badgeTitlePrefix} ${book.wishlist_rank} von 10">${prioCfg.badgePrefix} ${book.wishlist_rank}/10</span>`
    : '';
  const privateBadge = book.is_private
    ? html`<span class="badge badge--private" title="Privat (nicht öffentlich sichtbar)">Privat</span>`
    : '';
  const sharedBadge = book.is_mine === false
    ? html`<span class="badge badge--foreign" title="Freigegeben von ${book.owner_name || 'einem anderen Nutzer'}">von ${book.owner_name || 'anderem Nutzer'}</span>`
    : (book.is_shared
      ? html`<span class="badge badge--shared" title="Für andere Nutzer freigegeben">Geteilt</span>`
      : '');
  const lentBadge = book.lent_to
    ? html`<span class="badge badge--lent" title="Verliehen an ${book.lent_to}${book.lent_at ? ` seit ${fmtDateDe(book.lent_at)}` : ''}">Verliehen</span>`
    : '';
  const pct = progressPercent(book);
  const selected = state.bulkMode && state.selectedIds.has(book.id);
  const showAdded = state.filter.sort === 'added_desc' || state.filter.sort === 'added_asc';
  const footLeft = pct !== null
    ? `Seite ${book.current_page} von ${book.page_count}`
    : showAdded && book.added_at
      ? fmtDateDe(book.added_at)
      : (book.page_count ? `${book.page_count} Seiten` : '');

  return html`
    <article class="book-card${selected ? ' is-selected' : ''}" data-card-id="${book.id}">
      <a class="book-card-link book-card-link--stretched" href="#/book/${book.id}" data-card-link="${book.id}">
        <div class="book-title">${book.title}</div>
        <div class="book-author">${(book.authors || []).join(', ') || 'Unbekannter Autor'}</div>
        <div class="book-foot">
          <span>${footLeft}</span>
          <span class="star-inline">${fmtStars(book.rating)}</span>
        </div>
      </a>
      <div class="book-cover-wrap">
        <div class="book-cover-frame">
          ${renderCoverMarkup(book, true)}
          ${formatChipHtml(book)}
          ${coverMetaHtml(book)}
          ${coverTimeHtml(book)}
          ${state.bulkMode ? html`<span class="select-check" aria-hidden="true">${selected ? '✓' : ''}</span>` : ''}
          <div class="cover-badges">
            <span class="cover-badge-stack">${state.bulkMode ? '' : html`${statusBadge}${priorityBadge}${privateBadge}${sharedBadge}${lentBadge}${workBadgeHtml(book, editionsGrouped())}`}</span>
          </div>
          ${hasFormats || !formatBadge ? '' : html`<span class="cover-own">${formatBadge}</span>`}
          ${pct !== null ? html`<div class="cover-progress" title="${pct}% gelesen"><div class="cover-progress-fill" data-vars="--value:${pct}%"></div></div>` : ''}
        </div>
      </div>
    </article>`;
}

// Besitzer-Auswahl für die Ansichten „Geteilt“ und „Alle“ (nur Besitzer, deren Bücher gerade sichtbar sind).
export function ownerFilterHtml(f) {
  const owners = new Map();
  for (const b of state.books) {
    if (b.is_mine === false && b.owner_id != null) owners.set(String(b.owner_id), b.owner_name || `Nutzer ${b.owner_id}`);
  }
  if (f.owner !== 'all' && !owners.has(String(f.owner))) owners.set(String(f.owner), 'Gewählter Besitzer');
  return html`
        <select id="filter-owner" class="select" aria-label="Nach Besitzer filtern">
          <option value="all">Alle Besitzer</option>
          ${[...owners.entries()].map(([id, name]) => html`<option value="${id}" ${String(f.owner) === id ? 'selected' : ''}>${name}</option>`)}
        </select>`;
}

export function gridMoreButtonHtml(shown, total, step) {
  if (shown >= total) return '';
  const next = Math.min(step, total - shown);
  return html`<div class="pub-more" id="overview-grid-more-wrap"><button type="button" class="btn btn--outline btn--sm" id="overview-grid-more" title="Weitere Bücher im Raster laden">Weitere ${next} anzeigen <span class="meta-label">(${shown} von ${total})</span></button></div>`;
}

function overviewGridHtml(list) {
  const limit = state.gridLimit ?? defaultGridLimit();
  const cards = collapseEditions(list, editionsGrouped());
  const shown = cards.slice(0, limit);
  return html`<div class="book-grid" id="overview-book-grid">${shown.map(renderBookCard)}</div>${gridMoreButtonHtml(shown.length, cards.length, gridStepSize())}`;
}

function renderShelf(title, subtitle, books, opts = {}) {
  if (!books.length) return '';
  const shown = opts.limit && books.length > opts.limit ? books.slice(0, opts.limit) : books;
  const allBtn = opts.openAll && books.length > shown.length
    ? html`<button type="button" class="btn btn--outline btn--sm" data-shelf-open="${opts.openAll.type}" data-shelf-val="${opts.openAll.value}" title="Alle ${books.length} Bücher in diesem Bereich anzeigen">Alle ${books.length}</button>`
    : '';
  const pinBtn = opts.shelfId
    ? html`<button type="button" class="btn btn--outline btn--sm shelf-pin-btn" data-toggle-pin="${opts.shelfId}" data-pinned="${opts.isPinned ? '1' : '0'}" aria-pressed="${opts.isPinned ? 'true' : 'false'}" title="${opts.isPinned ? 'Regal lösen' : 'Regal anpinnen'}">${opts.isPinned ? 'Angepinnt' : 'Anpinnen'}</button>`
    : '';
  const smartBadge = opts.isSmart
    ? html`<span class="badge badge--reading">Intelligent</span>`
    : '';
  return html`
    <section class="shelf-section">
      <div class="shelf-header">
        <div class="shelf-header-left">
          <h2 class="shelf-title">${title}</h2>
          ${smartBadge}
          <span class="meta-label">${subtitle}</span>
        </div>
        <div class="shelf-nav">
          ${allBtn}
          ${pinBtn}
          <button type="button" class="icon-btn" data-scroll="-1" aria-label="Nach links scrollen" title="Nach links scrollen"><span aria-hidden="true">←</span></button>
          <button type="button" class="icon-btn" data-scroll="1" aria-label="Nach rechts scrollen" title="Nach rechts scrollen"><span aria-hidden="true">→</span></button>
        </div>
      </div>
      <div class="shelf-row">
        ${shown.map(renderBookCard)}
      </div>
    </section>`;
}

function renderSeriesTrackerHtml(list) {
  const groups = new Map();
  for (const b of list) {
    const raw = (b.series || '').trim();
    if (!raw) continue;
    const key = raw.toLowerCase();
    if (!groups.has(key)) groups.set(key, { name: raw, books: [] });
    groups.get(key).books.push(b);
  }
  const seriesList = [...groups.values()].sort((a, b) => a.name.localeCompare(b.name, 'de'));

  const headerBar = html`
    <div class="shelf-header u-mb-s4">
      <div class="shelf-header-left">
        <h2 class="shelf-title">Buchserien</h2>
        <span class="meta-label">${seriesList.length} ${seriesList.length === 1 ? 'Serie' : 'Serien'}</span>
      </div>
      <div class="u-flex u-wrap u-gap-s2">
        <button type="button" class="btn btn--primary btn--sm" id="btn-new-series-manual" title="Bücher manuell einer Serie zuordnen">+ Bücher zu Serie zuordnen</button>
      </div>
    </div>`;

  if (!seriesList.length) {
    return html`
      ${headerBar}
      <div class="state-box">
        <h2 class="serif-heading">Noch keine Buchserien gepflegt.</h2>
        <p class="body-copy">Kein Buch in dieser Ansicht ist einer Serie zugeordnet. Ordne Bücher manuell einer Serie zu oder prüfe Serienteile im Buchdetail.</p>
        <div class="form-actions">
          <button type="button" class="btn btn--primary btn--sm" id="series-empty-assign" title="Bücher manuell einer Serie zuordnen">+ Bücher zu Serie zuordnen</button>
        </div>
      </div>`;
  }
  return html`
    ${headerBar}
    <div class="series-tracker-list">
      ${seriesList.map((grp, idx) => {
        const sorted = [...grp.books].sort((a, b) => (a.series_index ?? 9999) - (b.series_index ?? 9999) || a.title.localeCompare(b.title, 'de'));
        const readCnt = sorted.filter((b) => b.status === 'read').length;
        const pct = Math.round((readCnt / sorted.length) * 100);
        const rated = sorted.filter((b) => b.rating);
        const avg = rated.length ? (rated.reduce((s, b) => s + b.rating, 0) / rated.length / 2).toFixed(1).replace('.', ',') : null;
        const primaryAuthor = sorted.find((b) => b.authors && b.authors.length)?.authors[0] || '';
        const seedBookId = sorted[0]?.id || '';

        const intVols = new Set(
          sorted
            .map((b) => b.series_index)
            .filter((n) => typeof n === 'number' && Number.isFinite(n) && n >= 1 && Math.abs(n - Math.round(n)) < 0.01)
            .map((n) => Math.round(n)),
        );
        const maxVol = intVols.size ? Math.max(...intVols) : 0;
        const missing = [];
        for (let i = 1; i <= Math.min(maxVol, 30); i += 1) {
          if (!intVols.has(i)) missing.push(i);
        }
        const nextVol = maxVol > 0 ? maxVol + 1 : sorted.length + 1;
        const nextUnread = sorted.find((b) => b.status === 'reading') || sorted.find((b) => b.status === 'unread');

        return html`
          <section class="panel series-card" aria-label="Buchserie ${grp.name}">
            <div class="series-card-head">
              <div>
                <h2 class="shelf-title">${grp.name}</h2>
                <span class="meta-label">
                  ${readCnt} von ${sorted.length} gelesen (${pct}%)${avg ? `, Ø ${avg} ★` : ''}${primaryAuthor ? `, ${primaryAuthor}` : ''}
                </span>
              </div>
              <div class="u-flex u-wrap u-gap-s2 u-items-center">
                ${nextUnread ? html`<a href="#/book/${nextUnread.id}" class="btn btn--primary btn--sm" title="${nextUnread.title}">${nextUnread.status === 'reading' ? 'Weiterlesen' : 'Nächster Band'}${nextUnread.series_index != null ? ` #${String(nextUnread.series_index).replace(/\.0$/, '')}` : ''}</a>` : ''}
                ${missing.length ? html`<span class="badge badge--abandoned">Fehlt: Band ${missing.join(', ')}</span>` : ''}
                <button type="button" class="btn btn--outline btn--sm" data-discover-series="${grp.name}" data-discover-book="${seedBookId}" data-discover-author="${primaryAuthor}" data-discover-idx="${idx}" title="Weitere Bände dieser Serie über API suchen">
                  Weitere Bände (API)
                </button>
                <button type="button" class="btn btn--outline btn--sm" data-edit-series="${grp.name}" title="Bücher dieser Serie bearbeiten">
                  Bücher auswählen
                </button>
                <button type="button" class="btn btn--outline btn--sm" data-search-series="${`${grp.name} ${missing.length ? missing[0] : nextVol}`}" title="Fehlenden Band online suchen">
                  Band ${missing.length ? missing[0] : nextVol} suchen
                </button>
              </div>
            </div>
            <div class="bar-track u-mb-s4">
              <div class="bar-fill bar-fill--blue" data-vars="--value:${pct}%"></div>
            </div>
            <div class="shelf-row">
              ${sorted.map((b) => html`
                <div class="series-item-wrap">
                  ${b.series_index != null ? html`<span class="meta-label series-vol-tag">Band ${String(b.series_index).replace(/\.0$/, '')}</span>` : ''}
                  ${renderBookCard(b)}
                </div>
              `)}
            </div>
            <div class="u-mt-s4 u-split-top series-discover-box" id="series-discover-${idx}" hidden></div>
          </section>`;
      })}
    </div>`;
}

export function buildOverviewContentHtml(list) {
  const f = state.filter;
  const total = state.books.length;
  if (total === 0) {
    return html`
      <div class="state-box">
        <h2 class="serif-heading">Deine Bibliothek ist noch leer.</h2>
        <p class="body-copy">Es sind noch keine Bücher hinterlegt. Lade EPUB/MOBI-Dateien hoch, scanne eine ISBN oder importiere bestehende Listen.</p>
        <div class="form-actions">
          <button type="button" class="btn btn--primary" id="empty-upload" title="E-Book-Dateien oder ZIP hochladen">Dateien hochladen</button>
          <button type="button" class="btn btn--outline" id="empty-search" title="Buch online suchen oder ISBN scannen">Buch suchen / ISBN scannen</button>
          <button type="button" class="btn btn--outline" id="empty-tools" title="BookBuddy+ oder CSV importieren">BookBuddy+ / CSV-Import</button>
        </div>
      </div>`;
  }
  if (list.length === 0) {
    return html`
      <div class="state-box">
        <h2 class="serif-heading">Keine Treffer für diesen Filter.</h2>
        <p class="body-copy">Die gewählte Kombination aus Suchbegriff, Regal oder Status trifft auf kein Buch zu. Setze die Filter zurück, um wieder deinen Bestand zu sehen.</p>
        <button type="button" class="btn btn--outline" id="reset-filters" title="Alle Filter zurücksetzen">Filter zurücksetzen</button>
      </div>`;
  }
  if (f.view === 'series') {
    return renderSeriesTrackerHtml(list);
  }
  if (getBooksDisplayMode() === 'spines') {
    const activeShelves = f.shelf !== 'all'
      ? state.shelves.filter((s) => s.id === f.shelf)
      : state.shelves;
    return renderSpineShelvesHtml({
      books: list,
      shelves: activeShelves,
      placeholderStyle: getCoverPrefs().placeholderStyle,
      sort: f.sort,
    });
  }
  if (f.view === 'shelves' && !hasActiveFilter()) {
    const readingAll = state.books.filter((b) => b.status === 'reading');
    const upNextAll = state.books
      .filter((b) => b.status !== 'read' && b.status !== 'reading' && b.ownership !== 'none' && b.wishlist_rank != null)
      .sort((a, b) => (b.wishlist_rank || 0) - (a.wishlist_rank || 0) || (b.added_at || '').localeCompare(a.added_at || '') || b.created_at.localeCompare(a.created_at));
    const recent = [...state.books]
      .sort((a, b) => (b.added_at || '').localeCompare(a.added_at || '') || b.created_at.localeCompare(a.created_at))
      .slice(0, SHELF_PREVIEW_LIMIT);
    const topRated = state.books
      .filter((b) => (b.rating || 0) >= 8)
      .sort((a, b) => (b.rating || 0) - (a.rating || 0))
      .slice(0, SHELF_PREVIEW_LIMIT);
    const unreadAll = state.books
      .filter((b) => b.status === 'unread')
      .sort((a, b) => (b.wishlist_rank || 0) - (a.wishlist_rank || 0) || (b.added_at || '').localeCompare(a.added_at || '') || b.created_at.localeCompare(a.created_at));

    const pinnedShelves = state.shelves.filter((sh) => sh.is_pinned);
    const unpinnedShelves = state.shelves.filter((sh) => !sh.is_pinned && sh.book_count > 0);
    const pinnedRows = pinnedShelves.map((sh) => {
      let items = state.books.filter((b) => bookInShelf(b, sh));
      if (sh.is_default) {
        items = [...items].sort((a, b) => (b.wishlist_rank || 0) - (a.wishlist_rank || 0) || (b.added_at || '').localeCompare(a.added_at || ''));
      }
      const ruleHint = sh.filter_rule ? smartRuleSummary(sh.filter_rule) : '';
      const subtitle = sh.filter_rule
        ? `${items.length} Treffer${ruleHint ? `, ${ruleHint}` : ''}`
        : `${items.length}`;
      return renderShelf(sh.name, subtitle, items, {
        shelfId: sh.id,
        isPinned: true,
        isSmart: Boolean(sh.filter_rule),
        limit: SHELF_PREVIEW_LIMIT,
        openAll: { type: 'shelf', value: sh.id },
      });
    });

    const otherShelvesStrip = unpinnedShelves.length ? html`
      <section class="shelf-section shelf-strip-section" aria-label="Weitere Regale">
        <div class="shelf-header">
          <div class="shelf-header-left">
            <h2 class="shelf-title">Weitere Regale</h2>
            <span class="meta-label">Anpinnen unter „Regale“</span>
          </div>
          <button type="button" class="btn btn--outline btn--sm" id="btn-strip-manage-shelves" title="Eigene Regale verwalten">Verwalten</button>
        </div>
        <div class="shelf-chip-group">
          ${unpinnedShelves.map((sh) => {
            const ruleHint = sh.filter_rule ? smartRuleSummary(sh.filter_rule) : '';
            const tip = sh.filter_rule
              ? `Intelligentes Regal${ruleHint ? `: ${ruleHint}` : ''}`
              : `Regal ${sh.name} filtern`;
            return html`<button type="button" class="shelf-toggle" data-quick-shelf="${sh.id}" title="${tip}">${sh.filter_rule ? '[Auto] ' : ''}${sh.name} (${sh.book_count})</button>`;
          })}
        </div>
      </section>` : '';

    // Top 4 genres with at least 2 books.
    const genreCounts = new Map();
    for (const b of state.books) {
      for (const g of b.genres || []) genreCounts.set(g, (genreCounts.get(g) || 0) + 1);
    }
    const topGenres = [...genreCounts.entries()]
      .filter(([, cnt]) => cnt >= 2)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4);

    return [
      renderShelf('Wird gelesen', `${readingAll.length} aktiv`, readingAll, {
        limit: SHELF_PREVIEW_LIMIT,
        openAll: { type: 'status', value: 'reading' },
      }),
      renderShelf('Als Nächstes', `${upNextAll.length}`, upNextAll, {
        limit: SHELF_PREVIEW_LIMIT,
        openAll: { type: 'files', value: 'next' },
      }),
      ...pinnedRows,
      otherShelvesStrip,
      renderShelf('Zuletzt hinzugefügt', `${recent.length} Bücher`, recent),
      renderShelf('Bestbewertet', '4,0 ★ und höher', topRated),
      renderShelf('Ungelesen', `${unreadAll.length}`, unreadAll, {
        limit: SHELF_PREVIEW_LIMIT,
        openAll: { type: 'status', value: 'unread' },
      }),
      ...topGenres.map(([g, cnt]) => renderShelf(
        g,
        `${cnt} Bücher`,
        state.books.filter((b) => (b.genres || []).includes(g)),
        { limit: SHELF_PREVIEW_LIMIT, openAll: { type: 'genre', value: g } },
      )),
      html`
      <section class="shelf-section">
        <div class="shelf-header">
          <div class="shelf-header-left">
            <h2 class="shelf-title">Alle Bücher</h2>
            <span class="meta-label">${list.length} Einträge</span>
          </div>
        </div>
        ${overviewGridHtml(list)}
      </section>`,
    ];
  }

  const activeShelf = f.shelf !== 'all' ? state.shelves.find((s) => s.id === f.shelf) : null;
  const activeRuleHint = activeShelf?.filter_rule ? smartRuleSummary(activeShelf.filter_rule) : '';
  return html`
    <div class="shelf-header">
      <div class="shelf-header-left">
        <h2 class="shelf-title">${activeShelf ? activeShelf.name : (hasActiveFilter() ? 'Suchergebnis' : 'Alle Bücher')}</h2>
        ${activeShelf?.filter_rule ? html`<span class="badge badge--reading">Intelligent</span>` : ''}
        <span class="meta-label">${list.length} von ${total}${activeRuleHint ? `, ${activeRuleHint}` : ''}</span>
      </div>
      ${activeShelf ? html`
        <button type="button" class="btn btn--outline btn--sm" data-toggle-pin="${activeShelf.id}" data-pinned="${activeShelf.is_pinned ? '1' : '0'}" aria-pressed="${activeShelf.is_pinned ? 'true' : 'false'}" title="${activeShelf.is_pinned ? 'Regal lösen' : 'Regal anpinnen'}">
          ${activeShelf.is_pinned ? 'Angepinnt' : 'Anpinnen'}
        </button>
      ` : ''}
    </div>
    ${overviewGridHtml(list)}`;
}
