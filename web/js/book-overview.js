// Teil „Überblick“ der Buchseite: Beschreibung, wichtigste Fakten, Reihe, Ausgaben, Regale,
// Tags und Score/Auszeichnungen. Leere Bereiche werden nicht gezeigt.

import { api } from './api.js';
import { readingTimeSummary } from './reading-time.js';
import { safeTagColor, tagChipHtml, tagPaletteHtml, TAG_PALETTE } from './tags.js';
import { $, esc, fmtDateDe, toast } from './ui.js';
import { syncBookInState } from './book-state.js';

const DESC_SHORT = 360;

/** Jahre, für die das Buch auf die Leseliste gesetzt werden kann: dieses und nächstes. */
function goalListYears() {
  const now = new Date().getFullYear();
  return [now, now + 1];
}

function goalYearTogglesHtml(bookId) {
  return `
    <div class="goal-year-toggles" id="book-goal-years" data-book="${esc(bookId)}">
      <span class="meta-label">Leseliste</span>
      <div class="shelf-chip-group">
        ${goalListYears().map((y) => `
          <button type="button" class="shelf-toggle" data-goal-year="${y}" aria-pressed="false" disabled title="Für ${y} zum Lesen vormerken oder entfernen">${y}</button>
        `).join('')}
      </div>
    </div>`;
}

async function bindGoalYearToggles(root, bookId, isMounted) {
  const wrap = root.querySelector(`#book-goal-years[data-book="${CSS.escape(bookId)}"]`);
  if (!wrap) return;
  const buttons = [...wrap.querySelectorAll('[data-goal-year]')];
  let years = new Set();
  try {
    years = new Set(await api.bookGoalYears(bookId));
  } catch {
    // Ohne Antwort bleiben die Knöpfe aus.
    return;
  }
  if (!isMounted()) return;
  const sync = () => buttons.forEach((b) => {
    b.setAttribute('aria-pressed', String(years.has(Number(b.dataset.goalYear))));
  });
  sync();
  buttons.forEach((btn) => {
    btn.disabled = false;
    btn.addEventListener('click', async () => {
      const y = Number(btn.dataset.goalYear);
      const on = !years.has(y);
      btn.disabled = true;
      try {
        if (on) await api.addGoalBook(y, bookId);
        else await api.removeGoalBook(y, bookId);
        if (on) years.add(y); else years.delete(y);
        sync();
        toast(on ? `Auf der Leseliste ${y}.` : `Von der Leseliste ${y} entfernt.`, 'ok');
      } catch (err) {
        toast(err.message, 'error');
      } finally {
        btn.disabled = false;
      }
    });
  });
}

/** „In Bestenlisten: …“ nur bei Treffern; Modul und Daten werden erst hier geladen. */
async function loadBookListsInto(root, bookId) {
  try {
    const [{ bookListsSummary }, hits] = await Promise.all([
      import('./booklists.js'),
      api.bookBooklists(bookId),
    ]);
    const el = root.querySelector(`#detail-booklists[data-book="${CSS.escape(bookId)}"]`);
    if (el && hits.length) {
      el.hidden = false;
      el.innerHTML = `In Bestenlisten: ${bookListsSummary(hits)}`;
    }
  } catch {
    // Der Hinweis ist optional.
  }
}

// Vor dem Start zählt nur die Gesamtdauer, danach auch der Rest.
function lesezeit(book) {
  const parts = readingTimeSummary(book.reading_time).split(' · ');
  return (book.status === 'reading' ? parts : parts.filter((x, i) => i === 0 || x === 'geschätzt')).join(', ');
}

function factsRows(book) {
  const rows = [];
  if (book.page_count) rows.push(['Seiten', `${book.page_count}${book.page_count_source === 'estimate' ? ' (geschätzt)' : ''}`]);
  if (book.language) rows.push(['Sprache', String(book.language).toUpperCase()]);
  if (book.publisher) rows.push(['Verlag', book.publisher]);
  if (book.published_date) rows.push(['Erschienen', book.published_date]);
  if (book.reading_time) rows.push(['Lesezeit', lesezeit(book)]);
  return rows;
}

export function renderOverviewHtml(book, ctx) {
  const d = ctx.d;
  const blocks = [];

  blocks.push(`<p class="meta-label detail-booklists" id="detail-booklists" data-book="${esc(book.id)}" hidden></p>`);

  if (book.suggested_by && book.suggested_by.length) {
    blocks.push(`
      <div class="suggestion-origin-box">
        ${book.suggested_by.map((sg) => `
          <div class="suggestion-origin-item">
            <span class="meta-label">Vorgeschlagen von <strong>${esc(sg.suggester_name)}</strong>${sg.created_at ? `, ${esc(fmtDateDe(sg.created_at))}` : ''}</span>
            ${sg.message ? `<p class="suggestion-origin-msg">„${esc(sg.message)}“</p>` : ''}
          </div>
        `).join('')}
      </div>`);
  }

  if (book.description) {
    const long = book.description.length > DESC_SHORT;
    const text = long ? `${book.description.slice(0, DESC_SHORT).replace(/\s+\S*$/, '')} …` : book.description;
    blocks.push(`
      <section class="panel book-block" aria-label="Beschreibung">
        <h2 class="panel-title">Beschreibung</h2>
        <p class="body-copy book-desc" id="detail-desc" data-full="${esc(book.description)}" data-short="${esc(text)}">${esc(text)}</p>
        ${long ? '<button type="button" class="btn btn--outline btn--sm" id="btn-desc-more" aria-expanded="false" title="Ganze Beschreibung anzeigen">Mehr lesen</button>' : ''}
      </section>`);
  }

  const rows = factsRows(book);
  const extra = [];
  if (book.isbn13) extra.push(['ISBN-13', book.isbn13]);
  if (book.added_at || book.created_at) extra.push(['Hinzugefügt am', [fmtDateDe(book.added_at || book.created_at), ctx.ageLabel].filter(Boolean).join(', ')]);
  if (rows.length || extra.length) {
    blocks.push(`
      <section class="panel book-block" aria-label="Fakten">
        <dl class="book-facts">
          ${rows.map(([k, v]) => `<div class="book-fact"><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}
        </dl>
        ${extra.length ? `
          <details class="book-more-facts book-fold">
            <summary>Weitere Angaben</summary>
            <dl class="book-facts">
              ${extra.map(([k, v]) => `<div class="book-fact"><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}
            </dl>
          </details>` : ''}
      </section>`);
  }

  if (book.series_books && book.series_books.length) {
    blocks.push(`
      <section class="panel book-block" aria-label="Weitere Bände dieser Reihe">
        <div class="panel-head">
          <h2 class="panel-title">Reihe: ${esc(book.series)}</h2>
          <span class="meta-label">${book.series_books.length} weitere</span>
        </div>
        <div class="shelf-row">${book.series_books.map(ctx.renderBookCard).join('')}</div>
      </section>`);
  }

  const shelves = (ctx.state.shelves || []).filter((sh) => !sh.filter_rule);
  blocks.push(`
    <section class="panel book-block" aria-label="Eigene Regale">
      <div class="panel-head">
        <h2 class="panel-title">Regale</h2>
        <button type="button" class="btn btn--outline btn--sm" id="btn-new-shelf-inline" title="Neues Regal anlegen">Neues Regal</button>
      </div>
      ${shelves.length ? `
        <div class="shelf-chip-group" id="book-shelf-chips">
          ${shelves.map((sh) => `
            <button type="button" class="shelf-toggle" data-sid="${esc(sh.id)}" aria-pressed="${d.shelves.has(sh.id)}" title="Regal „${esc(sh.name)}“ zuordnen oder entfernen">
              ${esc(sh.name)}
            </button>
          `).join('')}
        </div>
      ` : '<p class="meta-label">Noch keine eigenen Regale angelegt.</p>'}
      ${goalYearTogglesHtml(book.id)}
    </section>`);

  blocks.push(`
    <section class="panel book-block" aria-label="Tags" id="book-tag-card">
      <div class="panel-head">
        <h2 class="panel-title">Tags</h2>
        <span class="meta-label">Nur für dich sichtbar</span>
      </div>
      <div class="genre-list" id="book-genre-list" ${(book.genres?.length || d.tags.size) ? '' : 'hidden'}>
        ${(book.genres || []).map((g) => `<span class="genre-chip">${esc(g)}</span>`).join('')}
        ${(ctx.state.tags || []).filter((t) => d.tags.has(t.id)).map((t) => tagChipHtml(t, { tag: 'button', extra: `data-tag-filter="${esc(t.id)}" title="Alle Bücher mit „${esc(t.name)}“ anzeigen"` })).join('')}
      </div>
      ${(ctx.state.tags || []).length ? `
        <div class="shelf-chip-group" id="book-tag-toggles">
          ${ctx.state.tags.map((t) => `
            <button type="button" class="shelf-toggle tag-toggle" data-tag-toggle="${esc(t.id)}" aria-pressed="${d.tags.has(t.id)}" title="Tag „${esc(t.name)}“ zuordnen oder entfernen">
              <span class="tag-dot" style="--tag-bg:${safeTagColor(t.color)}" aria-hidden="true"></span>${esc(t.name)}
            </button>
          `).join('')}
        </div>
      ` : '<p class="meta-label">Noch keine Tags angelegt.</p>'}
      <details class="tag-new-details book-fold">
        <summary>Neuen Tag anlegen</summary>
        <form id="book-tag-form" class="tag-inline-form">
          <div class="field">
            <label for="book-tag-new">Neuer Tag</label>
            <input id="book-tag-new" class="input" maxlength="40" placeholder="z. B. Sommerlektüre" />
          </div>
          <div class="field">
            <span class="meta-label">Farbe</span>
            ${tagPaletteHtml('neuen Tag', d.tagColor || TAG_PALETTE[0])}
          </div>
          <button type="submit" class="btn btn--outline btn--sm" title="Tag anlegen und diesem Buch zuweisen">Anlegen &amp; zuweisen</button>
        </form>
      </details>
    </section>`);

  blocks.push(`
    <section class="panel book-block" id="detail-enrichment-panel" aria-label="Score und Auszeichnungen" hidden>
      <div class="panel-head">
        <h2 class="panel-title">Score &amp; Auszeichnungen</h2>
        <button type="button" class="btn btn--outline btn--sm" id="btn-refresh-enrichment" title="Score und Wikidata neu abfragen">Neu abfragen</button>
      </div>
      <div id="detail-enrichment-body"></div>
    </section>`);

  return blocks.join('\n');
}

function enrichmentParts(en, book) {
  const parts = [];
  if (en.score_avg) {
    const avgStr = en.score_avg.toFixed(2).replace('.', ',');
    const cntStr = en.score_count ? `, ${en.score_count.toLocaleString('de-DE')} Bewertungen` : '';
    parts.push(`
      <div class="hm-streak-pills" style="margin-bottom:10px;">
        <span class="hm-pill hm-pill--hot">Community-Score <strong>★ ${esc(avgStr)} / 5</strong></span>
        <span class="meta-label">${esc(en.score_source || 'API')}${esc(cntStr)}</span>
      </div>`);
  }
  if (en.awards?.length) {
    parts.push(`
      <div style="margin-bottom:10px;">
        <span class="meta-label" style="display:block;margin-bottom:6px;">Auszeichnungen</span>
        <div class="continent-chips" style="margin-top:0;">
          ${en.awards.map((a) => `<span class="continent-chip">${esc(a)}</span>`).join('')}
        </div>
      </div>`);
  }
  if (en.adaptations?.length) {
    parts.push(`
      <div style="margin-bottom:10px;">
        <span class="meta-label" style="display:block;margin-bottom:6px;">Verfilmungen</span>
        <div class="file-list">
          ${en.adaptations.map((f) => `
            <div class="file-row">
              <div class="file-row-info">
                <span class="file-row-name">${esc(f.title)}${f.year ? ` (${esc(f.year)})` : ''}</span>
                ${f.director ? `<span class="meta-label">Regie: ${esc(f.director)}</span>` : ''}
              </div>
            </div>
          `).join('')}
        </div>
      </div>`);
  }
  const metaCells = [];
  if (en.original_title && en.original_title.toLowerCase() !== book.title.toLowerCase()) {
    metaCells.push(`<div class="meta-cell"><span class="meta-label">Originaltitel</span><strong>${esc(en.original_title)}</strong></div>`);
  }
  if (en.original_language) {
    metaCells.push(`<div class="meta-cell"><span class="meta-label">Originalsprache</span><strong>${esc(en.original_language)}</strong></div>`);
  }
  if (en.author_pseudonyms?.length) {
    metaCells.push(`<div class="meta-cell"><span class="meta-label">Autoren-Pseudonyme</span><strong>${esc(en.author_pseudonyms.join(', '))}</strong></div>`);
  }
  if (metaCells.length) {
    parts.push(`<div class="meta-strip" style="margin-top:8px;">${metaCells.join('')}</div>`);
  }
  return parts;
}

export function bindOverview(ctx) {
  const { book, d } = ctx;
  const root = ctx.viewRoot;
  const isMounted = ctx.isMounted;
  let enrichLoaded = false;

  $('#btn-desc-more', root)?.addEventListener('click', (e) => {
    const btn = e.currentTarget;
    const text = $('#detail-desc', root);
    const open = btn.getAttribute('aria-expanded') !== 'true';
    btn.setAttribute('aria-expanded', String(open));
    btn.textContent = open ? 'Weniger anzeigen' : 'Mehr lesen';
    if (text) text.textContent = open ? text.dataset.full : text.dataset.short;
  });

  $('#btn-new-shelf-inline', root)?.addEventListener('click', () => ctx.openShelvesModal(() => ctx.rerender()));
  bindGoalYearToggles(root, book.id, isMounted);

  // ─── Regale ───
  root.querySelectorAll('[data-sid]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const sid = btn.dataset.sid;
      const prevIds = new Set(d.shelves);
      if (d.shelves.has(sid)) d.shelves.delete(sid);
      else d.shelves.add(sid);
      btn.setAttribute('aria-pressed', String(d.shelves.has(sid)));
      ctx.syncDetailPriorityUi();
      ctx.clearUndoAlert();
      try {
        const applied = await api.setBookShelves(book.id, [...d.shelves]);
        if (!isMounted()) return;
        d.shelves = new Set(Array.isArray(applied) ? applied : [...d.shelves]);
        root.querySelectorAll('[data-sid]').forEach((b) => {
          b.setAttribute('aria-pressed', String(d.shelves.has(b.dataset.sid)));
        });
        const freshDetail = await api.getBook(book.id).catch(() => null);
        if (!isMounted()) return;
        if (freshDetail) {
          syncBookInState(ctx.state, freshDetail);
          d.ownership = freshDetail.ownership || d.ownership;
          ctx.setLastSavedOwnership(d.ownership);
          ctx.syncOwnershipSeg();
          ctx.syncOwnershipSubfields();
        } else {
          syncBookInState(ctx.state, { ...book, shelf_ids: [...d.shelves] });
        }
        ctx.syncDetailPriorityUi();
        ctx.showUndoToast('Regal-Zuordnung geändert.');
      } catch (err) {
        d.shelves = prevIds;
        btn.setAttribute('aria-pressed', String(d.shelves.has(sid)));
        ctx.syncDetailPriorityUi();
        toast(err.message, 'error');
      }
    });
  });

  // ─── Tags: Chips oben und Karte teilen sich `d.tags`; Änderungen werden sofort gespeichert. ───
  const tagsNow = () => (ctx.state.tags || []).filter((t) => d.tags.has(t.id));
  const genreChipsHtml = (book.genres || []).map((g) => `<span class="genre-chip">${esc(g)}</span>`).join('');
  function refreshDetailTagChips() {
    const host = $('#book-genre-list', root);
    if (!host) return;
    const tags = tagsNow();
    host.hidden = !((book.genres || []).length || tags.length);
    host.innerHTML = genreChipsHtml + tags.map((t) => tagChipHtml(t, { tag: 'button', extra: `data-tag-filter="${esc(t.id)}" title="Alle Bücher mit „${esc(t.name)}“ anzeigen"` })).join('');
  }
  function updateTagToggles() {
    root.querySelectorAll('[data-tag-toggle]').forEach((b) => {
      b.setAttribute('aria-pressed', String(d.tags.has(b.dataset.tagToggle)));
    });
  }
  async function saveBookTags(nextIds) {
    const prev = new Set(d.tags);
    d.tags = new Set(nextIds);
    updateTagToggles();
    refreshDetailTagChips();
    try {
      const saved = await api.setBookTags(book.id, [...d.tags]);
      if (!isMounted()) return;
      d.tags = new Set(saved.map((t) => t.id));
      const entry = ctx.state.books.find((x) => x.id === book.id);
      if (entry) entry.tags = saved;
      updateTagToggles();
      refreshDetailTagChips();
    } catch (err) {
      if (!isMounted()) return;
      d.tags = prev;
      updateTagToggles();
      refreshDetailTagChips();
      toast(err.message, 'error');
    }
  }
  $('#book-genre-list', root)?.addEventListener('click', (e) => {
    const chip = e.target instanceof Element ? e.target.closest('[data-tag-filter]') : null;
    if (!chip) return;
    ctx.state.filter.tags = [chip.dataset.tagFilter];
    ctx.state.gridLimit = null;
    location.hash = '#/';
  });
  root.querySelectorAll('[data-tag-toggle]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.tagToggle;
      const next = new Set(d.tags);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      saveBookTags([...next]);
    });
  });
  const tagForm = $('#book-tag-form', root);
  tagForm?.addEventListener('click', (e) => {
    const sw = e.target instanceof Element ? e.target.closest('[data-tag-color]') : null;
    if (!sw) return;
    d.tagColor = sw.dataset.tagColor;
    tagForm.querySelectorAll('[data-tag-color]').forEach((b) => b.setAttribute('aria-checked', String(b === sw)));
  });
  tagForm?.querySelector('[data-tag-free]')?.addEventListener('change', (e) => {
    d.tagColor = safeTagColor(e.target.value);
  });
  tagForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = $('#book-tag-new', root);
    const name = input?.value.trim() || '';
    if (!name) return;
    try {
      const created = await api.createTag({ name, color: d.tagColor || TAG_PALETTE[0] });
      if (!isMounted()) return;
      ctx.state.tags = await api.listTags();
      input.value = '';
      await saveBookTags([...d.tags, created.id]);
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  // Bestenlisten-Hinweis (nur bei Treffern sichtbar).
  if (book.is_mine !== false) loadBookListsInto(root, book.id);

  // ─── Score & Wikidata: erst beim Öffnen des Teils laden ───
  async function loadEnrichment(refresh = false) {
    const enrichBody = $('#detail-enrichment-body', root);
    const panel = $('#detail-enrichment-panel', root);
    if (!enrichBody || !isMounted()) return;
    if (refresh) enrichBody.innerHTML = '<p class="meta-label">Aktualisiere über OpenLibrary &amp; Wikidata …</p>';
    try {
      const en = await api.bookEnrichment(book.id, refresh);
      if (!isMounted() || !document.body.contains(enrichBody)) return;
      const parts = enrichmentParts(en, book);
      // Ohne Ergebnis bleibt der Bereich weg.
      if (!parts.length) {
        if (panel) panel.hidden = true;
        return;
      }
      enrichBody.innerHTML = parts.join('');
      if (panel) panel.hidden = false;
    } catch {
      if (panel && isMounted()) panel.hidden = true;
    }
  }
  $('#btn-refresh-enrichment', root)?.addEventListener('click', () => loadEnrichment(true));

  return {
    onShow() {
      if (!enrichLoaded) {
        enrichLoaded = true;
        loadEnrichment(false);
      }
    },
  };
}

