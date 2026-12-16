// Widget-Registry der Übersicht (#/dashboard). Jedes Widget hat eine ID, einen Titel, erlaubte
// Größen (s = klein, m = mittel, l = breit), eine Render-Funktion und optional eine Auswahl (Regal, Tag).
// Die IDs müssen zu `WIDGET_IDS` in src/widgets.rs passen; unbekannte IDs werden ignoriert.

import { coverFallbackHtml } from './ui.js';
import { api } from './api.js';
import { formatDate } from './dates.js';

export const SIZE_LABELS = { s: 'Klein', m: 'Mittel', l: 'Breit' };

export function esc(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function accentFor(str) {
  let h = 0;
  for (let i = 0; i < str.length; i += 1) h = (h * 31 + str.charCodeAt(i)) >>> 0;
  return ['red', 'blue', 'yellow', 'ink'][h % 4];
}

export function coverThumb(book, cls = 'book-cover-img') {
  const author = (book.authors || [])[0] || '';
  if (book.has_cover) {
    return `<img class="${cls}" src="${api.coverUrl(book, true)}" alt="Cover von ${esc(book.title)}" loading="lazy" width="84" height="126" />`;
  }
  return coverFallbackHtml({ id: book.id, title: book.title, author, accent: accentFor(book.title) });
}

const fmtDate = (ymd) => formatDate(ymd, '');

// Standardanordnung: entspricht der bisherigen Übersicht.
export const DEFAULT_LAYOUT = [
  { id: 'today', size: 's' },
  { id: 'streak', size: 's' },
  { id: 'goal', size: 's' },
  { id: 'next_count', size: 's' },
  { id: 'quote', size: 'l' },
  { id: 'reading', size: 'l' },
  { id: 'next_list', size: 'm' },
  { id: 'activity', size: 'm' },
  { id: 'connections', size: 's' },
];

function need(ctx, key) {
  if (ctx[key] === undefined || ctx[key] === null) throw new Error(`Daten für dieses Widget fehlen (${key}).`);
  return ctx[key];
}

function emptyState(text) {
  return `<div class="empty-state dash-w-empty"><span class="meta-label">${esc(text)}</span></div>`;
}

function bookList(books, { showCover = true, meta = null } = {}) {
  return `<div class="dash-mini-list">${books.map((b) => `
    <a href="#/book/${esc(b.id)}" class="dash-mini-row">
      ${showCover ? `<span class="dash-mini-cover">${coverThumb(b)}</span>` : ''}
      <span class="file-row-info">
        <span class="file-row-name">${esc(b.title)}</span>
        <span class="meta-label">${esc((b.authors || []).join(', '))}${meta ? ` · ${esc(meta(b))}` : ''}</span>
      </span>
    </a>`).join('')}</div>`;
}

function weekdayBars(values, labels, unit) {
  const max = Math.max(1, ...values);
  return `<div class="dash-bars" role="img" aria-label="${esc(unit)}">${values.map((v, i) => `
    <div class="dash-bar-col"><span class="dash-bar-val">${v}</span><span class="dash-bar-track"><span class="dash-bar" style="height:${Math.round((v / max) * 100)}%"></span></span><span class="meta-label">${esc(labels[i])}</span></div>`).join('')}</div>`;
}

const MONTHS = ['J', 'F', 'M', 'A', 'M', 'J', 'J', 'A', 'S', 'O', 'N', 'D'];

export const WIDGETS = {
  today: {
    title: 'Heute', sizes: ['s', 'm'], def: 's',
    render(ctx) {
      const a = need(ctx, 'activity');
      const done = a.today_pages > 0 || a.today_minutes > 0 || a.today_entries > 0;
      return `
        <span class="dash-w-big" style="${a.today_pages > 0 ? 'color:var(--blue);' : ''}">${a.today_pages} S.</span>
        <span class="meta-label">${a.today_minutes > 0 ? `${a.today_minutes} Min.` : (done ? 'Aktiv' : 'Noch offen')}</span>
        <button type="button" class="btn btn--primary btn--sm" data-dash-open-log title="Lesefortschritt für heute eintragen">${done ? '+ Weiter loggen' : '+ Heute gelesen'}</button>`;
    },
  },
  streak: {
    title: 'Lesesträhne', sizes: ['s', 'm'], def: 's',
    render(ctx) {
      const a = need(ctx, 'activity');
      return `
        <span class="dash-w-big" style="${a.current_streak > 0 ? 'color:var(--red);' : ''}">${a.current_streak} ${a.current_streak === 1 ? 'Tag' : 'Tage'}</span>
        <span class="meta-label">Rekord: ${a.longest_streak} Tage</span>`;
    },
  },
  goal: {
    title: 'Jahresziel', sizes: ['s', 'm', 'l'], def: 's',
    render(ctx) {
      const g = need(ctx, 'goal');
      const pct = g.booksPct;
      return `
        <span class="meta-label">Ziel ${g.year}</span>
        <span class="dash-w-big">${g.targetBooks > 0 ? `${g.booksRead} / ${g.targetBooks}` : `${g.booksRead} Bücher`}</span>
        ${pct !== null ? `<div class="bar-track" role="progressbar" aria-label="Jahresziel" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><div class="bar-fill bar-fill--yellow" style="width:${pct}%"></div></div>
        <span class="meta-label">${pct}% erreicht</span>` : '<a href="#/stats" class="dash-inline-link">Ziel setzen</a>'}`;
    },
  },
  next_count: {
    title: 'Als Nächstes (Anzahl)', sizes: ['s'], def: 's',
    render(ctx) {
      const next = need(ctx, 'upNext');
      const reading = need(ctx, 'reading');
      return `<span class="dash-w-big">${next.length}</span><span class="meta-label">${reading.length} aktuell aktiv</span>`;
    },
  },
  next_list: {
    title: 'Als Nächstes', sizes: ['m', 'l'], def: 'm',
    render(ctx) {
      const next = need(ctx, 'upNext');
      if (!next.length) return emptyState('Noch keine Bücher auf der Liste.');
      return `${bookList(next, { meta: (b) => (b.page_count ? `${b.page_count} S.` : '') })}
        <a href="#/" class="meta-label dash-panel-link">Alle Bücher <span aria-hidden="true">→</span></a>`;
    },
  },
  reading: {
    title: 'Aktuell am Lesen', sizes: ['m', 'l'], def: 'l',
    render(ctx) {
      const reading = need(ctx, 'reading');
      if (!reading.length) {
        return `<div class="empty-state">
          <strong>Aktuell ist kein Buch als „Wird gelesen“ markiert.</strong>
          <a href="#/" class="btn btn--outline btn--sm" style="margin-top:6px;align-self:flex-start;">Zur Bücher-Übersicht</a>
        </div>`;
      }
      return `<div class="dash-reading-grid">${reading.map((b) => {
        const pct = b.page_count && b.current_page != null ? Math.min(100, Math.round((b.current_page / b.page_count) * 100)) : null;
        const epubId = ctx.epubFileIds.get(b.id);
        const continueHref = epubId ? `#/read/${esc(b.id)}/${esc(epubId)}` : `#/book/${esc(b.id)}`;
        const continueTitle = epubId ? 'EPUB direkt im Browser-Reader weiterlesen' : 'Buchdetails zum Weiterlesen öffnen';
        return `
          <article class="dash-reading-card">
            <a href="#/book/${esc(b.id)}" class="dash-reading-thumb">${coverThumb(b)}</a>
            <div class="dash-reading-info">
              <a href="#/book/${esc(b.id)}" class="dash-reading-title">${esc(b.title)}</a>
              <span class="meta-label">${esc((b.authors || []).join(', '))}</span>
              <div class="dash-reading-actions">
                <a href="${continueHref}" class="btn btn--primary btn--sm" title="${continueTitle}">Weiterlesen</a>
                <button type="button" class="btn btn--outline btn--sm" data-dash-bump="${esc(b.id)}" data-bump-pages="15" title="15 gelesene Seiten für dieses Buch loggen">+15 S.</button>
                <button type="button" class="btn btn--outline btn--sm" data-dash-bump="${esc(b.id)}" data-bump-pages="30" title="30 gelesene Seiten für dieses Buch loggen">+30 S.</button>
                <a href="#/book/${esc(b.id)}" class="btn btn--outline btn--sm" title="Buchdetails öffnen">Details</a>
              </div>
            </div>
            ${pct !== null ? `
              <div class="dash-reading-progress">
                <span class="meta-label">${pct}% · ${b.current_page}/${b.page_count} S.</span>
                <div class="bar-track" role="progressbar" aria-label="Lesefortschritt" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><div class="bar-fill bar-fill--blue" style="width:${pct}%"></div></div>
              </div>` : '<div class="dash-reading-progress dash-reading-progress--empty"><span class="meta-label">Seiten optional nachtragen</span></div>'}
          </article>`;
      }).join('')}</div>`;
    },
  },
  quote: {
    title: 'Lieblingszitat', sizes: ['m', 'l'], def: 'l',
    render(ctx) {
      if (!ctx.quoteHtml) return emptyState('Noch keine Zitate gespeichert.');
      return `<div class="dash-quote-host" id="dash-quote-host" data-quote-host>${ctx.quoteHtml}</div>`;
    },
    wire(body, ctx) {
      if (ctx.wireQuote) ctx.wireQuote(body.querySelector('[data-quote-host]'));
    },
  },
  activity: {
    title: 'Letzte Aktivität', sizes: ['m', 'l'], def: 'm',
    render(ctx) {
      const a = need(ctx, 'activity');
      if (!a.recent.length) return emptyState('Noch keine Lese-Einträge protokolliert.');
      return `<div class="result-list">${a.recent.slice(0, 8).map((item) => `
          <div class="file-row">
            <div class="file-row-info">
              <span class="file-row-name">${esc(item.book_title || 'Allgemeines Lesen')}</span>
              <span class="meta-label">${esc(fmtDate(item.log_date))}${item.pages_read ? ` · ${item.pages_read} S.` : ''}${item.minutes_read ? ` · ${item.minutes_read} Min.` : ''}${item.source === 'koreader' ? ' · KOReader' : ''}</span>
            </div>
            <button type="button" class="icon-btn" data-del-log="${esc(item.id)}" aria-label="Eintrag löschen" title="Eintrag löschen"><span aria-hidden="true">✕</span></button>
          </div>`).join('')}</div>`;
    },
  },
  connections: {
    title: 'Verbindungen', sizes: ['s', 'm'], def: 's',
    render(ctx) {
      const sync = ctx.me?.sync_status || {};
      const pill = (on, label, detail) => `<span class="conn-pill ${on ? 'conn-pill--ok' : ''}"><span class="conn-dot" aria-hidden="true"></span>${label}${on ? ` · ${esc(detail)}` : ': offen'}</span>`;
      return `<div class="continent-chips">
        ${pill(sync.opds_connected, 'OPDS', sync.last_opds_client || 'aktiv')}
        ${pill(sync.kosync_connected, 'KOSync', sync.last_kosync_device || 'KOReader')}
      </div>`;
    },
  },
  heatmap: {
    title: 'Heatmap', sizes: ['m', 'l'], def: 'm',
    render(ctx) {
      const days = need(ctx, 'activity').daily.slice(-112);
      const cells = days.map((d) => {
        const lvl = Math.min(4, Number(d.level) || 0);
        return `<i class="hm-cell ${lvl ? `hm-cell--${lvl}` : 'hm-cell--empty'}" title="${esc(fmtDate(d.date))}: ${d.pages || 0} S."></i>`;
      }).join('');
      return `<div class="dash-mini-heat" role="img" aria-label="Lese-Heatmap der letzten 16 Wochen">${cells}</div>
        <span class="meta-label">Letzte 16 Wochen</span>`;
    },
  },
  per_month: {
    title: 'Bücher pro Monat', sizes: ['m', 'l'], def: 'm',
    render(ctx) {
      const year = ctx.year;
      const counts = new Array(12).fill(0);
      for (const b of ctx.books) {
        if (b.status !== 'read' || !b.finished_at) continue;
        const d = new Date(b.finished_at);
        if (!Number.isNaN(d.getTime()) && d.getFullYear() === year) counts[d.getMonth()] += 1;
      }
      const total = counts.reduce((s, n) => s + n, 0);
      return `<span class="meta-label">${total} Bücher in ${year}</span>${weekdayBars(counts, MONTHS, `Bücher pro Monat ${year}`)}`;
    },
  },
  week: {
    title: 'Lesewoche', sizes: ['s', 'm'], def: 's',
    render(ctx) {
      const days = need(ctx, 'activity').daily.slice(-7);
      const short = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
      const values = days.map((d) => Number(d.pages) || 0);
      const labels = days.map((d) => short[new Date(`${d.date}T12:00:00`).getDay()] || '');
      const sum = values.reduce((s, n) => s + n, 0);
      return `<span class="meta-label">${sum} Seiten in 7 Tagen</span>${weekdayBars(values, labels, 'Seiten pro Tag, letzte 7 Tage')}`;
    },
  },
  covers: {
    title: 'Zuletzt gelesen', sizes: ['s', 'm', 'l'], def: 'm',
    render(ctx, slot) {
      const count = slot.size === 's' ? 3 : slot.size === 'm' ? 6 : 12;
      const list = ctx.books
        .filter((b) => b.status === 'read' || b.status === 'reading')
        .sort((a, b) => String(b.finished_at || b.updated_at || '').localeCompare(String(a.finished_at || a.updated_at || '')))
        .slice(0, count);
      if (!list.length) return emptyState('Noch keine gelesenen Bücher.');
      return `<div class="dash-cover-wall">${list.map((b) => `<a href="#/book/${esc(b.id)}" class="dash-cover-wall-item" title="${esc(b.title)}">${coverThumb(b)}</a>`).join('')}</div>`;
    },
  },
  random: {
    title: 'Zufallsbuch', sizes: ['s', 'm'], def: 's',
    render(ctx) {
      const pool = ctx.books.filter((b) => b.status !== 'read');
      if (!pool.length) return emptyState('Keine offenen Bücher.');
      const pick = pool[Math.floor((ctx.seed ?? Math.random()) * pool.length) % pool.length];
      return `<div class="dash-random">
        <a href="#/book/${esc(pick.id)}" class="dash-mini-cover dash-random-cover">${coverThumb(pick)}</a>
        <div class="file-row-info"><a href="#/book/${esc(pick.id)}" class="file-row-name">${esc(pick.title)}</a>
        <span class="meta-label">${esc((pick.authors || []).join(', '))}</span></div>
        <button type="button" class="btn btn--outline btn--sm" data-reroll title="Anderes Buch zufällig wählen">Neu würfeln</button>
      </div>`;
    },
    wire(body, ctx, slot, helpers) {
      body.querySelector('[data-reroll]')?.addEventListener('click', () => helpers.rerenderBody({ seed: Math.random() }));
    },
  },
  shelf: {
    title: 'Regal', sizes: ['m', 'l'], def: 'm', opt: 'shelf',
    render(ctx, slot) {
      const shelves = need(ctx, 'shelves');
      const picker = `<select class="select dash-w-pick" data-pick aria-label="Regal wählen">
        <option value="">Regal wählen …</option>
        ${shelves.map((s) => `<option value="${esc(s.id)}" ${s.id === slot.opt ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}
      </select>`;
      if (!slot.opt) return `${picker}${emptyState('Wähle oben ein Regal.')}`;
      const shelf = shelves.find((s) => s.id === slot.opt);
      if (!shelf) return `${picker}${emptyState('Dieses Regal gibt es nicht mehr.')}`;
      const books = ctx.books.filter((b) => (b.shelf_ids || []).includes(shelf.id)).slice(0, slot.size === 'l' ? 8 : 4);
      return `${picker}<span class="meta-label">${esc(shelf.name)} · ${shelf.book_count ?? books.length} Bücher</span>${books.length ? bookList(books, { showCover: true }) : emptyState('Noch keine Bücher in diesem Regal.')}`;
    },
    wire(body, ctx, slot, helpers) {
      body.querySelector('[data-pick]')?.addEventListener('change', (e) => helpers.setOpt(e.target.value));
    },
  },
  tag: {
    title: 'Tag', sizes: ['m', 'l'], def: 'm', opt: 'tag',
    render(ctx, slot) {
      const tags = need(ctx, 'tags');
      const picker = `<select class="select dash-w-pick" data-pick aria-label="Tag wählen">
        <option value="">Tag wählen …</option>
        ${tags.map((t) => `<option value="${esc(t.id)}" ${t.id === slot.opt ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}
      </select>`;
      if (!slot.opt) return `${picker}${emptyState('Wähle oben einen Tag.')}`;
      const tag = tags.find((t) => t.id === slot.opt);
      if (!tag) return `${picker}${emptyState('Dieser Tag gibt es nicht mehr.')}`;
      const books = ctx.books.filter((b) => (b.tags || []).some((t) => t.id === tag.id)).slice(0, slot.size === 'l' ? 8 : 4);
      return `${picker}<span class="meta-label">#${esc(tag.name)} · ${books.length} Bücher gezeigt</span>${books.length ? bookList(books) : emptyState('Noch keine Bücher mit diesem Tag.')}`;
    },
    wire(body, ctx, slot, helpers) {
      body.querySelector('[data-pick]')?.addEventListener('change', (e) => helpers.setOpt(e.target.value));
    },
  },
  pages_year: {
    title: 'Seiten im Jahr', sizes: ['s'], def: 's',
    render(ctx) {
      const g = need(ctx, 'goal');
      return `<span class="meta-label">Seiten ${g.year}</span><span class="dash-w-big">${g.pagesRead.toLocaleString('de-DE')}</span><span class="meta-label">${g.pagesThisMonth} diesen Monat</span>`;
    },
  },
  loaned: {
    title: 'Verliehen', sizes: ['s', 'm'], def: 'm',
    render(ctx) {
      const lent = ctx.books.filter((b) => b.lent_to);
      if (!lent.length) return emptyState('Gerade ist nichts verliehen.');
      return bookList(lent, { meta: (b) => `an ${b.lent_to}${b.lent_at ? ` seit ${fmtDate(b.lent_at)}` : ''}` });
    },
  },
  greeting: {
    title: 'Begrüßung', sizes: ['m', 'l'], def: 'm',
    render(ctx) {
      const h = new Date().getHours();
      const hello = h < 5 ? 'Gute Nacht' : h < 11 ? 'Guten Morgen' : h < 18 ? 'Hallo' : 'Guten Abend';
      const name = ctx.me?.display_name || ctx.me?.username || '';
      const a = ctx.activity;
      const today = a ? `Heute ${a.today_pages} Seiten gelesen.` : '';
      return `<span class="dash-w-big dash-greet">${esc(hello)}${name ? `, ${esc(name)}` : ''}</span>
        <span class="meta-label">${esc(fmtDate(ctx.todayStr))} · ${esc(today)}</span>
        ${ctx.goal && ctx.goal.targetBooks > 0 ? `<span class="meta-label">Jahresziel: ${ctx.goal.booksRead} von ${ctx.goal.targetBooks} Büchern</span>` : ''}`;
    },
  },
};

export const WIDGET_IDS = Object.keys(WIDGETS);

/** Bereinigt ein Layout: unbekannte IDs, ungültige Größen und Auswahl ohne Widget werden verworfen. */
export function normalizeLayout(raw) {
  if (!Array.isArray(raw)) return DEFAULT_LAYOUT.map((s) => ({ ...s }));
  const out = [];
  for (const item of raw) {
    const w = WIDGETS[item?.id];
    if (!w) continue;
    const size = w.sizes.includes(item.size) ? item.size : w.def;
    const slot = { id: item.id, size };
    if (w.opt && typeof item.opt === 'string' && item.opt) slot.opt = item.opt;
    out.push(slot);
    if (out.length >= 30) break;
  }
  return out;
}

export function availableSizes(id) {
  return WIDGETS[id]?.sizes || ['s'];
}

/** Stabile Nummerierung für das Hinzufügen: Regal und Tag dürfen mehrfach vorkommen. */
export function canAddAgain(id) {
  return Boolean(WIDGETS[id]?.opt);
}

export { fmtDate };
