// Widget-Registry der Übersicht (#/dashboard). Jedes Widget hat eine ID, einen Titel, erlaubte
// Größen (s = klein, m = mittel, l = breit), eine Render-Funktion und optional eine Auswahl (Regal, Tag).
// Die Größe bestimmt die Kachelhöhe (Raster in style.css), die Covergröße die Dichte innerhalb.
// Die IDs müssen zu `WIDGET_IDS` in src/widgets.rs passen; unbekannte IDs werden ignoriert.

import { coverFallbackHtml, daysUntilDue, fmtStars } from './ui.js';
import { api } from './api.js';
import { formatDate, todayIso } from './dates.js';
import { readingTimeShort } from './reading-time.js';
import { mountTimerWidget } from './reading-timer.js';
import { mountQuoteReview, quoteReviewHostHtml } from './quote-review.js';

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

// Standardanordnung: lückenlos im 12er-Raster (Spalten je Zeile ergeben 12, siehe Layouttest).
export const DEFAULT_LAYOUT = [
  { id: 'today', size: 's' },
  { id: 'streak', size: 's' },
  { id: 'goal', size: 's' },
  { id: 'pages_year', size: 's' },
  { id: 'reading', size: 'l' },
  { id: 'next_list', size: 'm' },
  { id: 'activity', size: 'm' },
  { id: 'covers', size: 'm' },
  { id: 'heatmap', size: 'm' },
  { id: 'quote', size: 'm' },
  { id: 'week', size: 's' },
  { id: 'random', size: 's' },
  { id: 'next_count', size: 's' },
  { id: 'connections', size: 's' },
];

/** Anzahl innerhalb eines Widgets: die Covergröße verdichtet oder lockert die Liste. */
export function lim(ctx, base) {
  const delta = ctx.coverSize === 'klein' ? 1 : ctx.coverSize === 'gross' ? -1 : 0;
  return Math.max(1, base + delta);
}

function need(ctx, key) {
  if (ctx[key] === undefined || ctx[key] === null) throw new Error(`Daten für dieses Widget fehlen (${key}).`);
  return ctx[key];
}

const SHAPES = '<svg class="dash-empty-art" viewBox="0 0 132 36" aria-hidden="true" focusable="false"><circle cx="18" cy="18" r="16" fill="var(--yellow)"/><rect x="50" y="2" width="32" height="32" fill="var(--blue)"/><path d="M114 2L131 34H97Z" fill="var(--red)"/></svg>';

function emptyState(text) {
  return `<div class="dash-empty">${SHAPES}<p class="dash-w-empty meta-label">${esc(text)}</p></div>`;
}

// Listen mit bis zu zwei Einträgen brauchen eine Rasterzeile, längere zwei.
const tallIf = (count) => (ctx) => count(ctx) > 2;

function more(href, label) {
  return `<a href="${href}" class="dash-more meta-label">${esc(label)}</a>`;
}

function bookList(books, { meta = null } = {}) {
  return `<div class="dash-mini-list">${books.map((b) => `
    <a href="#/book/${esc(b.id)}" class="dash-mini-row">
      <span class="dash-mini-cover">${coverThumb(b)}</span>
      <span class="dash-mini-info">
        <span class="file-row-name">${esc(b.title)}</span>
        <span class="meta-label">${esc((b.authors || []).join(', '))}${meta ? `, ${esc(meta(b))}` : ''}</span>
      </span>
    </a>`).join('')}</div>`;
}

/** Kreisring für Ziele: pct 0 bis 100. Zahl im SVG, damit alles gemeinsam skaliert. */
function ring(pct, big, small) {
  const p = Math.max(0, Math.min(100, Number(pct) || 0));
  return `<svg class="dash-fig" viewBox="0 0 100 100" aria-hidden="true" focusable="false">
    <circle cx="50" cy="50" r="41" class="dash-ring-track"/>
    <circle cx="50" cy="50" r="41" class="dash-ring-fill" pathLength="100" stroke-dasharray="${p} 100" transform="rotate(-90 50 50)"/>
    <text x="50" y="57" class="dash-fig-num" font-size="32">${esc(big)}</text>
    <text x="50" y="71" class="dash-fig-sub" font-size="10">${esc(small)}</text>
  </svg>`;
}

const SUN = '<svg class="dash-sun" viewBox="0 0 100 100" aria-hidden="true" focusable="false"><circle cx="50" cy="50" r="18"/><g stroke="currentColor" stroke-width="7" stroke-linecap="round"><line x1="50" y1="6" x2="50" y2="20"/><line x1="50" y1="80" x2="50" y2="94"/><line x1="6" y1="50" x2="20" y2="50"/><line x1="80" y1="50" x2="94" y2="50"/><line x1="18" y1="18" x2="28" y2="28"/><line x1="72" y1="72" x2="82" y2="82"/><line x1="82" y1="18" x2="72" y2="28"/><line x1="28" y1="72" x2="18" y2="82"/></g></svg>';
const MOON = '<svg class="dash-moon" viewBox="0 0 100 100" aria-hidden="true" focusable="false"><path d="M62 8 A42 42 0 1 0 92 66 A34 34 0 1 1 62 8 Z"/></svg>';
const DICE = '<svg class="dash-dice-face" viewBox="0 0 64 64" aria-hidden="true" focusable="false"><rect x="4" y="4" width="56" height="56" rx="10"/><circle cx="18" cy="18" r="5"/><circle cx="46" cy="18" r="5"/><circle cx="32" cy="32" r="5"/><circle cx="18" cy="46" r="5"/><circle cx="46" cy="46" r="5"/></svg>';

/**
 * Die letzten n Kalendertage bis heute. Der Server liefert nur Tage mit Aktivität;
 * Tage ohne Eintrag werden mit 0 ergänzt, damit kein Wochentag fehlt.
 */
export function lastDays(activity, n) {
  const byDate = new Map((activity.daily || []).map((d) => [d.date, d]));
  const end = new Date(`${activity.today || todayIso()}T12:00:00`);
  return Array.from({ length: n }, (_, i) => {
    const day = new Date(end);
    day.setDate(end.getDate() - (n - 1 - i));
    const date = todayIso(day);
    return byDate.get(date) || { date, pages: 0, minutes: 0, entries: 0, level: 0 };
  });
}

const sumPages = (days) => days.reduce((s, d) => s + (Number(d.pages) || 0), 0);
const WEEKDAYS = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
const weekdayOf = (ymd) => new Date(`${ymd}T12:00:00`).getDay();

/** Balkenreihe: items = [{ value, label, title, on }], `on` hebt den Balken hervor. */
function barsHtml(items, aria, cls = '') {
  const max = Math.max(1, ...items.map((i) => i.value));
  // Mit `day` ist der Balken ein Knopf und öffnet die Einträge dieses Tages.
  const live = items.some((i) => i.day);
  return `<div class="dash-bars ${cls}" role="${live ? 'group' : 'img'}" aria-label="${esc(aria)}">${items.map((i) => `<${i.day ? `button type="button" data-day-log="${esc(i.day)}" aria-label="${esc(i.title)}, Einträge öffnen"` : 'div'} class="dash-bar-col${i.on ? ' is-today' : ''}" title="${esc(i.title)}"><span class="dash-bar-track"><span class="dash-bar" style="height:${i.value > 0 ? Math.max(4, Math.round((i.value / max) * 100)) : 2}%"></span></span>${i.label ? `<span class="meta-label">${esc(i.label)}</span>` : ''}</${i.day ? 'button' : 'div'}>`).join('')}</div>`;
}

/** Entliehene Bücher mit Leihfrist, die dringendsten zuerst. */
const dueBooks = (books) => books
  .filter((b) => b.ownership === 'library' && b.library_due_at)
  .sort((a, b) => String(a.library_due_at).localeCompare(String(b.library_due_at)));

function dueText(ymd) {
  const n = daysUntilDue(ymd);
  if (n === null) return '';
  if (n < 0) return n === -1 ? 'seit 1 Tag überfällig' : `seit ${-n} Tagen überfällig`;
  if (n === 0) return 'heute fällig';
  return n === 1 ? 'morgen fällig' : `in ${n} Tagen fällig`;
}

/** Beste Bewertungen der in diesem Jahr beendeten Bücher. */
const ratedBooks = (books, year) => books
  .filter((b) => b.status === 'read' && b.rating && String(b.finished_at || '').startsWith(String(year)))
  .sort((a, b) => b.rating - a.rating || String(b.finished_at).localeCompare(String(a.finished_at)));

const newestBooks = (books) => books
  .filter((b) => b.added_at && b.ownership !== 'none')
  .sort((a, b) => String(b.added_at).localeCompare(String(a.added_at)));

const MONTHS = ['J', 'F', 'M', 'A', 'M', 'J', 'J', 'A', 'S', 'O', 'N', 'D'];

/** Serien: pro Serie der nächste offene Band nach dem höchsten gelesenen Band. */
function seriesNext(books) {
  const groups = new Map();
  for (const b of books) {
    if (!b.series) continue;
    if (!groups.has(b.series)) groups.set(b.series, []);
    groups.get(b.series).push(b);
  }
  const out = [];
  for (const [name, list] of groups) {
    const read = list.filter((b) => b.status === 'read');
    if (!read.length) continue;
    const maxRead = Math.max(...read.map((b) => Number(b.series_index) || 0));
    const next = list
      .filter((b) => b.status !== 'read' && b.status !== 'reading' && (Number(b.series_index) || 0) > maxRead)
      .sort((a, b) => (Number(a.series_index) || 0) - (Number(b.series_index) || 0))[0];
    if (next) out.push({ name, next });
  }
  return out;
}

/** Bücher, die vor etwa einem Jahr (±3 Tage) begonnen oder beendet wurden. */
function yearAgo(books, todayStr) {
  const ref = new Date(`${todayStr}T12:00:00`);
  ref.setFullYear(ref.getFullYear() - 1);
  const hit = (iso) => {
    if (!iso) return false;
    const t = new Date(`${String(iso).slice(0, 10)}T12:00:00`);
    return Math.abs(t - ref) <= 3 * 864e5;
  };
  return books
    .filter((b) => hit(b.finished_at) || hit(b.started_at))
    .map((b) => ({ b, kind: hit(b.finished_at) ? 'beendet' : 'begonnen' }));
}

function pickerHtml(label, items, current) {
  return `<select class="select dash-w-pick" data-pick aria-label="${esc(label)} wählen">
    <option value="">${esc(label)} wählen …</option>
    ${items.map((s) => `<option value="${esc(s.id)}" ${s.id === current ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}
  </select>`;
}

export const WIDGETS = {
  today: {
    title: 'Heute', sizes: ['s', 'm'], def: 's', tone: 'blue',
    render(ctx) {
      const a = need(ctx, 'activity');
      // Tagesziel aus der Statistik; ohne eigenes Ziel ein kleiner Richtwert.
      const goal = Number(ctx.goal?.targetPagesPerDay) || 0;
      const target = goal || 20;
      const pct = Math.min(100, Math.round((a.today_pages / target) * 100));
      const done = a.today_pages > 0 || a.today_minutes > 0 || a.today_entries > 0;
      return `<div class="dash-figure">
          <svg class="dash-fig" viewBox="0 0 100 58" aria-hidden="true" focusable="false">
            <path class="dash-arc-track" d="M8 52 A42 42 0 0 1 92 52"/>
            <path class="dash-arc-fill" d="M8 52 A42 42 0 0 1 92 52" pathLength="100" stroke-dasharray="${pct} 100"/>
            <text x="50" y="52" class="dash-fig-num" font-size="34">${a.today_pages}</text>
          </svg>
          <span class="meta-label">${a.today_pages}${goal ? ` von ${goal}` : ''} Seiten${a.today_minutes > 0 ? `, ${a.today_minutes} Min.` : (done ? '' : ', noch offen')}</span>${goal ? '' : '<a href="#/stats" class="dash-inline-link">Ziel setzen</a>'}
        </div>`;
    },
  },
  streak: {
    title: 'Lesesträhne', sizes: ['s', 'm'], def: 's', tone: 'red',
    render(ctx) {
      const a = need(ctx, 'activity');
      const days = lastDays(a, 7);
      const active = days.filter((d) => Number(d.level) > 0).length;
      const dots = days.map((d) => `<i class="dash-dot${Number(d.level) > 0 ? ' on' : ''}" title="${esc(fmtDate(d.date))}"></i>`).join('');
      return `
        <span class="dash-w-big">${a.current_streak}<small> ${a.current_streak === 1 ? 'Tag' : 'Tage'}</small></span>
        <div class="dash-dots" role="img" aria-label="Letzte 7 Tage: ${active} aktiv">${dots}</div>
        <span class="meta-label dash-onfill">Rekord: ${a.longest_streak} Tage</span>`;
    },
  },
  goal: {
    title: 'Jahresziel', sizes: ['s', 'm'], def: 's', tone: 'yellow',
    render(ctx) {
      const g = need(ctx, 'goal');
      const listLine = g.listTotal > 0
        ? `<span class="meta-label">Leseliste: ${g.listDone} / ${g.listTotal}</span>`
        : '';
      if (!(g.targetBooks > 0)) {
        return `<span class="dash-w-big">${g.booksRead}</span><span class="meta-label">Bücher ${g.year}</span>
          ${listLine || '<a href="#/stats" class="dash-inline-link">Ziel setzen</a>'}`;
      }
      return `<div class="dash-figure">${ring(g.booksPct, g.booksRead, `von ${g.targetBooks}`)}
        <span class="meta-label">${g.booksPct} % geschafft</span>${listLine}</div>`;
    },
  },
  pages_year: {
    title: 'Seiten im Jahr', sizes: ['s'], def: 's', tone: 'ink',
    render(ctx) {
      const g = need(ctx, 'goal');
      return `<span class="dash-w-big">${g.pagesRead.toLocaleString('de-DE')}</span>
        <span class="meta-label dash-onfill">${g.pagesThisMonth.toLocaleString('de-DE')} diesen Monat</span>`;
    },
  },
  next_count: {
    title: 'Leseliste', sizes: ['s'], def: 's',
    render(ctx) {
      const next = need(ctx, 'upNext');
      return `<span class="dash-w-big">${next.length}</span><span class="meta-label">Bücher auf der Liste</span>`;
    },
  },
  next_list: {
    title: 'Als Nächstes', sizes: ['m', 'l'], def: 'm', tall: tallIf((c) => c.upNext?.length || 0),
    render(ctx) {
      const next = need(ctx, 'upNext');
      if (!next.length) return emptyState('Noch keine Bücher auf der Liste.');
      const shown = next.slice(0, lim(ctx, 4));
      return `${bookList(shown, { meta: (b) => (b.page_count ? `${b.page_count} S.` : '') })}
        ${next.length > shown.length ? more('#/', 'Alle anzeigen') : ''}`;
    },
  },
  reading: {
    title: 'Aktuell am Lesen', sizes: ['m', 'l'], def: 'l',
    render(ctx) {
      const reading = need(ctx, 'reading');
      if (!reading.length) {
        return `<p class="dash-w-empty meta-label">Kein Buch als „Wird gelesen“ markiert. <a href="#/" class="dash-inline-link">Zur Bücher-Übersicht</a></p>`;
      }
      const shown = reading.slice(0, lim(ctx, 2) + 1);
      return `<div class="dash-reading-grid">${shown.map((b) => {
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
                <button type="button" class="btn btn--outline btn--sm" data-dash-bump="${esc(b.id)}" data-bump-pages="15" title="15 gelesene Seiten für dieses Buch loggen">+15 Seiten</button>
              </div>
              <form class="dash-page-form" data-page-form="${esc(b.id)}" novalidate>
                <label for="dash-page-${esc(b.id)}">Ich bin auf Seite</label>
                <input type="number" class="input" id="dash-page-${esc(b.id)}" name="page" inputmode="numeric" min="1" ${b.page_count ? `max="${b.page_count}"` : ''} placeholder="${esc(b.current_page ?? '')}" />
                <button type="submit" class="btn btn--outline btn--sm" title="Seite speichern, die Differenz zählt für heute">Eintragen</button>
              </form>
            </div>
            ${pct !== null ? `
              <div class="dash-reading-progress">
                <span class="meta-label">Seite ${b.current_page} von ${b.page_count}</span>
                <div class="bar-track" role="progressbar" aria-label="Lesefortschritt" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><div class="bar-fill bar-fill--blue" style="width:${pct}%"></div></div>
              </div>` : '<div class="dash-reading-progress dash-reading-progress--empty"><span class="meta-label">Seiten optional nachtragen</span></div>'}
          </article>`;
      }).join('')}</div>`;
    },
  },
  quote: {
    title: 'Lieblingszitat', sizes: ['m', 'l'], def: 'm', tall: (ctx) => Boolean(ctx.quoteLong),
    render(ctx) {
      if (!ctx.quoteHtml) return emptyState('Noch keine Zitate gespeichert.');
      return `<div class="dash-quote-host" id="dash-quote-host" data-quote-host><span class="dash-quote-mark" aria-hidden="true">„</span>${ctx.quoteHtml}</div>`;
    },
    wire(body, ctx) {
      if (ctx.wireQuote) ctx.wireQuote(body.querySelector('[data-quote-host]'));
    },
  },
  quote_review: {
    title: 'Zitate wiederholen', sizes: ['m', 'l'], def: 'm',
    render() {
      return quoteReviewHostHtml();
    },
    wire(body) {
      mountQuoteReview(body.querySelector('[data-quote-review]'));
    },
  },
  activity: {
    title: 'Letzte Aktivität', sizes: ['m', 'l'], def: 'm', tall: tallIf((c) => c.activity?.recent?.length || 0),
    render(ctx) {
      const a = need(ctx, 'activity');
      if (!a.recent.length) return emptyState('Noch keine Lese-Einträge protokolliert.');
      return `<div class="result-list">${a.recent.slice(0, 5).map((item) => `
          <div class="file-row dash-act-row">
            <div class="file-row-info">
              <span class="file-row-name">${esc(item.book_title || 'Allgemeines Lesen')}</span>
              <span class="meta-label">${esc(fmtDate(item.log_date))}${item.pages_read ? `, ${item.pages_read} Seiten` : ''}${item.minutes_read ? `, ${item.minutes_read} Min.` : ''}${item.source === 'koreader' ? ' · KOReader' : ''}</span>
            </div>
            <button type="button" class="btn btn--outline btn--sm" data-day-log="${esc(item.log_date)}" aria-label="Einträge vom ${esc(fmtDate(item.log_date))} bearbeiten">Bearbeiten</button>
            <button type="button" class="icon-btn" data-del-log="${esc(item.id)}" aria-label="Eintrag löschen" title="Eintrag löschen"><span aria-hidden="true">✕</span></button>
          </div>`).join('')}</div>`;
    },
  },
  connections: {
    title: 'Verbindungen', sizes: ['s', 'm'], def: 's',
    render(ctx) {
      const sync = ctx.me?.sync_status || {};
      const row = (on, label, detail) => `
        <div class="dash-conn${on ? ' is-on' : ''}"><i class="dash-conn-dot" aria-hidden="true"></i>
          <span><strong>${label}</strong><span class="meta-label">${on ? esc(detail) : 'nicht verbunden'}</span></span></div>`;
      return `${row(sync.opds_connected, 'OPDS', sync.last_opds_client || 'aktiv')}
        ${row(sync.kosync_connected, 'KOSync', sync.last_kosync_device || 'KOReader')}`;
    },
  },
  heatmap: {
    title: 'Heatmap', sizes: ['m', 'l'], def: 'm',
    render(ctx) {
      const days = lastDays(need(ctx, 'activity'), 182);
      const cells = days.map((d) => {
        const lvl = Math.min(4, Number(d.level) || 0);
        return `<i class="hm-cell ${lvl ? `hm-cell--${lvl}` : ''}" title="${esc(fmtDate(d.date))}: ${d.pages || 0} S."></i>`;
      }).join('');
      return `<div class="dash-mini-heat" role="img" aria-label="Lese-Heatmap der letzten ${Math.ceil(days.length / 7)} Wochen">${cells}</div>
        <span class="meta-label">Letzte ${Math.ceil(days.length / 7)} Wochen</span>`;
    },
  },
  per_month: {
    title: 'Bücher pro Monat', sizes: ['m', 'l'], def: 'm',
    render(ctx) {
      const counts = new Array(12).fill(0);
      for (const b of ctx.books) {
        if (b.status !== 'read' || !b.finished_at) continue;
        const d = new Date(b.finished_at);
        if (!Number.isNaN(d.getTime()) && d.getFullYear() === ctx.year) counts[d.getMonth()] += 1;
      }
      const total = counts.reduce((s, n) => s + n, 0);
      const colors = ['red', 'blue', 'yellow', 'ink'];
      const stacks = counts.map((n, i) => {
        const shown = Math.min(n, 8);
        const spines = Array.from({ length: shown }, (_, k) => `<i class="dash-spine dash-spine--${colors[(i + k) % 4]}"></i>`).join('');
        return `<div class="dash-stack-col" title="${MONTHS[i]}: ${n}"><span class="dash-stack">${spines}</span>${n > 8 ? `<span class="dash-stack-more">+${n - 8}</span>` : ''}<span class="meta-label">${MONTHS[i]}</span></div>`;
      }).join('');
      return `<span class="dash-w-big dash-w-big--sm">${total}<small> in ${ctx.year}</small></span><div class="dash-stacks" role="img" aria-label="Bücher pro Monat ${ctx.year}">${stacks}</div>`;
    },
  },
  week: {
    title: 'Lesewoche', sizes: ['s', 'm'], def: 's',
    render(ctx) {
      const days = lastDays(need(ctx, 'activity'), 7);
      const items = days.map((d, i) => {
        const value = Number(d.pages) || 0;
        return { value, label: WEEKDAYS[weekdayOf(d.date)], title: `${fmtDate(d.date)}: ${value} S.`, on: i === days.length - 1, day: d.date };
      });
      return `<span class="dash-w-big dash-w-big--sm">${sumPages(days)}<small> S. in 7 Tagen</small></span>${barsHtml(items, 'Seiten pro Tag, letzte 7 Tage')}`;
    },
  },
  month: {
    title: 'Letzte 30 Tage', sizes: ['s', 'm', 'l'], def: 'm',
    render(ctx) {
      const days = lastDays(need(ctx, 'activity'), 30);
      const sum = sumPages(days);
      const items = days.map((d, i) => ({ value: Number(d.pages) || 0, title: `${fmtDate(d.date)}: ${d.pages || 0} S.`, on: i === days.length - 1 }));
      return `<span class="dash-w-big dash-w-big--sm">${sum.toLocaleString('de-DE')}<small> S., Ø ${Math.round(sum / 30)} am Tag</small></span>${barsHtml(items, 'Seiten pro Tag, letzte 30 Tage', 'dash-bars--thin')}`;
    },
  },
  compare: {
    title: 'Wochenvergleich', sizes: ['s', 'm'], def: 's',
    render(ctx) {
      const days = lastDays(need(ctx, 'activity'), 14);
      const before = sumPages(days.slice(0, 7));
      const now = sumPages(days.slice(7));
      const diff = now - before;
      const max = Math.max(1, before, now);
      const row = (label, value, color) => `<div class="dash-cmp-row"><span class="meta-label">${label}: ${value} S.</span>
        <span class="bar-track"><span class="bar-fill bar-fill--${color}" style="width:${Math.round((value / max) * 100)}%"></span></span></div>`;
      return `<span class="dash-w-big dash-w-big--sm">${diff > 0 ? '+' : diff < 0 ? '−' : ''}${Math.abs(diff)}<small> Seiten</small></span>
        <div class="dash-cmp">${row('Aktuell', now, 'red')}${row('Davor', before, 'blue')}</div>`;
    },
  },
  weekdays: {
    title: 'Stärkster Lesetag', sizes: ['s', 'm'], def: 's',
    render(ctx) {
      const totals = new Array(7).fill(0);
      for (const d of lastDays(need(ctx, 'activity'), 84)) totals[weekdayOf(d.date)] += Number(d.pages) || 0;
      const max = Math.max(...totals);
      if (!max) return emptyState('Noch keine Seiten in den letzten 12 Wochen.');
      const names = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];
      const best = totals.indexOf(max);
      const items = [1, 2, 3, 4, 5, 6, 0].map((w) => ({ value: totals[w], label: WEEKDAYS[w], title: `${names[w]}: Ø ${Math.round(totals[w] / 12)} S.`, on: w === best }));
      return `<span class="dash-w-big dash-w-big--sm">${names[best]}<small> Ø ${Math.round(max / 12)} S.</small></span>${barsHtml(items, 'Seiten je Wochentag, letzte 12 Wochen')}`;
    },
  },
  unread: {
    title: 'Ungelesener Stapel', sizes: ['s', 'm'], def: 's',
    render(ctx) {
      const open = ctx.books.filter((b) => b.status === 'unread' && b.ownership !== 'none');
      const pages = open.reduce((s, b) => s + (Number(b.page_count) || 0), 0);
      return `<span class="dash-w-big">${open.length}<small> ${open.length === 1 ? 'Buch' : 'Bücher'}</small></span>
        <span class="meta-label">${pages.toLocaleString('de-DE')} Seiten warten im Regal</span>`;
    },
  },
  rated: {
    title: 'Beste des Jahres', sizes: ['m', 'l'], def: 'm', tall: tallIf((c) => ratedBooks(c.books, c.year).length),
    render(ctx) {
      const list = ratedBooks(ctx.books, ctx.year);
      if (!list.length) return emptyState(`${ctx.year} noch kein beendetes Buch bewertet.`);
      return bookList(list.slice(0, lim(ctx, 3)), { meta: (b) => fmtStars(b.rating) });
    },
  },
  due: {
    title: 'Leihfristen', sizes: ['m', 'l'], def: 'm', tall: tallIf((c) => dueBooks(c.books).length),
    render(ctx) {
      const list = dueBooks(ctx.books);
      if (!list.length) return emptyState('Keine Leihfrist eingetragen.');
      return bookList(list.slice(0, lim(ctx, 3)), { meta: (b) => dueText(b.library_due_at) });
    },
  },
  added: {
    title: 'Neu im Regal', sizes: ['m', 'l'], def: 'm', tall: tallIf((c) => newestBooks(c.books).length),
    render(ctx) {
      const list = newestBooks(ctx.books);
      if (!list.length) return emptyState('Noch keine Bücher im Bestand.');
      return bookList(list.slice(0, lim(ctx, 3)), { meta: (b) => `seit ${fmtDate(b.added_at)}` });
    },
  },
  covers: {
    title: 'Zuletzt gelesen', sizes: ['s', 'm', 'l'], def: 'm', tall: (ctx, size) => size !== 's' && ctx.books.some((b) => b.status === 'read'),
    render(ctx, slot) {
      const cols = Math.round({ s: 3, m: 4, l: 8 }[slot.size] * ({ klein: 1.5, gross: 0.75 }[ctx.coverSize] || 1));
      const list = ctx.books
        .filter((b) => b.status === 'read' || b.status === 'reading')
        .sort((a, b) => String(b.finished_at || b.updated_at || '').localeCompare(String(a.finished_at || a.updated_at || '')))
        .slice(0, slot.size === 's' ? cols : cols * 2);
      if (!list.length) return emptyState('Noch keine gelesenen Bücher.');
      const used = list.length <= cols ? list.length : cols;
      if (list.length > cols) list.length -= list.length % cols;
      return `<div class="dash-cover-wall" style="--wall-cols:${used}">${list.map((b) => `<a href="#/book/${esc(b.id)}" class="dash-cover-wall-item" title="${esc(b.title)}">${coverThumb(b)}</a>`).join('')}</div>`;
    },
  },
  random: {
    title: 'Zufallsbuch', sizes: ['s', 'm'], def: 's',
    render(ctx) {
      const pool = ctx.books.filter((b) => b.status !== 'read');
      if (!pool.length) return emptyState('Keine offenen Bücher.');
      const pick = pool[Math.floor((ctx.seed ?? Math.random()) * pool.length) % pool.length];
      return `<div class="dash-random">
        <button type="button" class="dash-dice" data-reroll aria-label="Neu würfeln" title="Neu würfeln">${DICE}</button>
        <a href="#/book/${esc(pick.id)}" class="dash-random-title">${esc(pick.title)}</a>
      </div>`;
    },
    wire(body, ctx, slot, helpers) {
      body.querySelector('[data-reroll]')?.addEventListener('click', () => helpers.rerenderBody({ seed: Math.random() }));
    },
  },
  shelf: {
    title: 'Regal', sizes: ['m', 'l'], def: 'm', opt: 'shelf', tall: (c, size, opt) => c.books.filter((b) => (b.shelf_ids || []).includes(opt)).length > 0,
    render(ctx, slot) {
      const shelves = need(ctx, 'shelves');
      const picker = pickerHtml('Regal', shelves, slot.opt);
      const chosen = slot.opt ? shelves.find((s) => s.id === slot.opt) : null;
      if (!chosen) return `${picker}${emptyState(slot.opt ? 'Dieses Regal gibt es nicht mehr.' : 'Wähle oben ein Regal.')}`;
      const books = ctx.books.filter((b) => (b.shelf_ids || []).includes(chosen.id));
      const shown = books.slice(0, lim(ctx, 3));
      return `${picker}<span class="meta-label">${esc(chosen.name)}: ${books.length === 1 ? '1 Buch' : `${books.length} Bücher`}</span>${shown.length ? bookList(shown) : emptyState('Noch keine Bücher in diesem Regal.')}`;
    },
    wire(body, ctx, slot, helpers) {
      body.querySelector('[data-pick]')?.addEventListener('change', (e) => helpers.setOpt(e.target.value));
    },
  },
  tag: {
    title: 'Tag', sizes: ['m', 'l'], def: 'm', opt: 'tag', tall: (c, size, opt) => c.books.filter((b) => (b.tags || []).some((t) => t.id === opt)).length > 0,
    render(ctx, slot) {
      const tags = need(ctx, 'tags');
      const picker = pickerHtml('Tag', tags, slot.opt);
      const tag = slot.opt ? tags.find((t) => t.id === slot.opt) : null;
      if (!tag) return `${picker}${emptyState(slot.opt ? 'Diesen Tag gibt es nicht mehr.' : 'Wähle oben einen Tag.')}`;
      const books = ctx.books.filter((b) => (b.tags || []).some((t) => t.id === tag.id));
      const shown = books.slice(0, lim(ctx, 3));
      return `${picker}<span class="meta-label">#${esc(tag.name)}: ${books.length === 1 ? '1 Buch' : `${books.length} Bücher`}</span>${shown.length ? bookList(shown) : emptyState('Noch keine Bücher mit diesem Tag.')}`;
    },
    wire(body, ctx, slot, helpers) {
      body.querySelector('[data-pick]')?.addEventListener('change', (e) => helpers.setOpt(e.target.value));
    },
  },
  loaned: {
    title: 'Verliehen', sizes: ['s', 'm'], def: 'm', tall: (c, size) => size === 'm' && c.books.filter((b) => b.lent_to).length > 2,
    render(ctx) {
      const lent = ctx.books.filter((b) => b.lent_to);
      if (!lent.length) return emptyState('Gerade ist nichts verliehen.');
      return bookList(lent.slice(0, lim(ctx, 3)), { meta: (b) => `an ${b.lent_to}${b.lent_at ? ` seit ${fmtDate(b.lent_at)}` : ''}` });
    },
  },
  series: {
    title: 'Serien fortsetzen', sizes: ['m', 'l'], def: 'm', tall: tallIf((c) => seriesNext(c.books).length),
    render(ctx) {
      const items = seriesNext(ctx.books);
      if (!items.length) return emptyState('Keine angefangene Serie mit offenem Band.');
      const shown = items.slice(0, lim(ctx, 3));
      return bookList(shown.map((x) => x.next), { meta: (b) => `${b.series}, Band ${b.series_index ?? ''}` });
    },
  },
  restzeit: {
    title: 'Restlesezeit', sizes: ['m', 'l'], def: 'm', tall: tallIf((c) => c.reading.filter((b) => b.reading_time).length),
    render(ctx) {
      const list = ctx.reading.filter((b) => b.reading_time);
      if (!list.length) return emptyState('Keine Schätzung. Seitenzahl eintragen.');
      return list.slice(0, 4).map((b) => {
        const pct = b.page_count && b.current_page != null ? Math.min(100, Math.round((b.current_page / b.page_count) * 100)) : 0;
        return `<a href="#/book/${esc(b.id)}" class="dash-time-row">
          <span class="dash-time-val">${esc(readingTimeShort(b.reading_time))}</span>
          <span class="file-row-name">${esc(b.title)}</span>
          ${b.reading_time.finish_date ? `<span class="meta-label">Fertig etwa ${esc(fmtDate(b.reading_time.finish_date))}</span>` : ''}
          <span class="bar-track"><span class="bar-fill bar-fill--red" style="width:${pct}%"></span></span>
        </a>`;
      }).join('');
    },
  },
  year_ago: {
    title: 'Vor einem Jahr', sizes: ['m', 'l'], def: 'm', tall: tallIf((c) => yearAgo(c.books, c.todayStr).length),
    render(ctx) {
      const items = yearAgo(ctx.books, ctx.todayStr);
      if (!items.length) return emptyState('Vor einem Jahr stand hier nichts an.');
      const shown = items.slice(0, lim(ctx, 3));
      return bookList(shown.map((x) => x.b), { meta: (b) => shown.find((x) => x.b === b)?.kind || '' });
    },
  },
  timer: {
    title: 'Lese-Timer', sizes: ['s', 'm'], def: 's',
    render() {
      return '<div class="rt-widget-host" data-timer-host></div>';
    },
    wire(body, ctx) {
      const suggestion = (ctx.reading || [])[0] || (ctx.books || []).find((b) => b.status === 'read') || null;
      mountTimerWidget(body.querySelector('[data-timer-host]'), { suggestion });
    },
  },
  greeting: {
    title: 'Begrüßung', sizes: ['m', 'l'], def: 'm', tone: 'ink',
    render(ctx) {
      const h = new Date().getHours();
      const day = h >= 6 && h < 18;
      const hello = h < 5 ? 'Gute Nacht' : h < 11 ? 'Guten Morgen' : h < 18 ? 'Hallo' : 'Guten Abend';
      const name = ctx.me?.display_name || ctx.me?.username || '';
      const a = ctx.activity;
      return `<div class="dash-greet-art" aria-hidden="true">${day ? SUN : MOON}</div>
        <span class="dash-w-big dash-w-big--sm">${esc(hello)}${name ? `,<br>${esc(name)}` : ''}</span>
        <span class="meta-label dash-onfill">${esc(fmtDate(ctx.todayStr))}${a ? `, heute ${a.today_pages} Seiten` : ''}</span>`;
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

/** Braucht das Widget mit seinem aktuellen Inhalt zwei Rasterzeilen? */
export function isTall(slot, ctx) {
  try {
    return Boolean(WIDGETS[slot.id]?.tall?.(ctx, slot.size, slot.opt));
  } catch {
    return false;
  }
}

/** Regal und Tag dürfen mehrfach vorkommen. */
export function canAddAgain(id) {
  return Boolean(WIDGETS[id]?.opt);
}

/** Erstes Regal bzw. Tag mit Büchern, damit die Galerie eine echte Vorschau zeigt. */
export function previewOpt(id, ctx) {
  if (id === 'shelf') {
    return (ctx.shelves || []).find((s) => ctx.books.some((b) => (b.shelf_ids || []).includes(s.id)))?.id;
  }
  if (id === 'tag') {
    return (ctx.tags || []).find((t) => ctx.books.some((b) => (b.tags || []).some((bt) => bt.id === t.id)))?.id;
  }
  return undefined;
}

export { fmtDate };
