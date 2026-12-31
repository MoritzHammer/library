// Bausteine der Widgets: Listen, Ring, Balken und Auswertungen.
import { html } from '/kit/js/dom.js';
import { coverFallbackHtml, daysUntilDue } from './ui.js';
import { api } from './api.js';
import { formatDate, todayIso } from './dates.js';

function accentFor(str) {
  let h = 0;
  for (let i = 0; i < str.length; i += 1) h = (h * 31 + str.charCodeAt(i)) >>> 0;
  return ['red', 'blue', 'yellow', 'ink'][h % 4];
}

export function coverThumb(book, cls = 'book-cover-img') {
  const author = (book.authors || [])[0] || '';
  if (book.has_cover) {
    return html`<img class="${cls}" src="${api.coverUrl(book, true)}" alt="Cover von ${book.title}" loading="lazy" width="84" height="126" />`;
  }
  return coverFallbackHtml({ id: book.id, title: book.title, author, accent: accentFor(book.title) });
}

export const fmtDate = (ymd) => formatDate(ymd, '');

/** Anzahl innerhalb eines Widgets: die Covergröße verdichtet oder lockert die Liste. */
export function lim(ctx, base) {
  const delta = ctx.coverSize === 'klein' ? 1 : ctx.coverSize === 'gross' ? -1 : 0;
  return Math.max(1, base + delta);
}

export function need(ctx, key) {
  if (ctx[key] === undefined || ctx[key] === null) throw new Error(`Daten für dieses Widget fehlen (${key}).`);
  return ctx[key];
}

const SHAPES = html`<svg class="dash-empty-art" viewBox="0 0 132 36" aria-hidden="true" focusable="false"><circle cx="18" cy="18" r="16" fill="var(--yellow)"/><rect x="50" y="2" width="32" height="32" fill="var(--blue)"/><path d="M114 2L131 34H97Z" fill="var(--red)"/></svg>`;

export function emptyState(text) {
  return html`<div class="dash-empty">${SHAPES}<p class="dash-w-empty meta-label">${text}</p></div>`;
}

// Listen mit bis zu zwei Einträgen brauchen eine Rasterzeile, längere zwei.
export const tallIf = (count) => (ctx) => count(ctx) > 2;

export function more(href, label) {
  return html`<a href="${href}" class="dash-more meta-label">${label}</a>`;
}

export function bookList(books, { meta = null } = {}) {
  return html`<div class="dash-mini-list">${books.map((b) => html`
    <a href="#/book/${b.id}" class="dash-mini-row">
      <span class="dash-mini-cover">${coverThumb(b)}</span>
      <span class="dash-mini-info">
        <span class="file-row-name">${b.title}</span>
        <span class="meta-label">${(b.authors || []).join(', ')}${meta ? `, ${meta(b)}` : ''}</span>
      </span>
    </a>`)}</div>`;
}

/** Kreisring für Ziele: pct 0 bis 100. Zahl im SVG, damit alles gemeinsam skaliert. */
export function ring(pct, big, small) {
  const p = Math.max(0, Math.min(100, Number(pct) || 0));
  return html`<svg class="dash-fig" viewBox="0 0 100 100" aria-hidden="true" focusable="false">
    <circle cx="50" cy="50" r="41" class="dash-ring-track"/>
    <circle cx="50" cy="50" r="41" class="dash-ring-fill" pathLength="100" stroke-dasharray="${p} 100" transform="rotate(-90 50 50)"/>
    <text x="50" y="57" class="dash-fig-num" font-size="32">${big}</text>
    <text x="50" y="71" class="dash-fig-sub" font-size="12">${small}</text>
  </svg>`;
}

export const SUN = html`<svg class="dash-sun" viewBox="0 0 100 100" aria-hidden="true" focusable="false"><circle cx="50" cy="50" r="18"/><g stroke="currentColor" stroke-width="7" stroke-linecap="round"><line x1="50" y1="6" x2="50" y2="20"/><line x1="50" y1="80" x2="50" y2="94"/><line x1="6" y1="50" x2="20" y2="50"/><line x1="80" y1="50" x2="94" y2="50"/><line x1="18" y1="18" x2="28" y2="28"/><line x1="72" y1="72" x2="82" y2="82"/><line x1="82" y1="18" x2="72" y2="28"/><line x1="28" y1="72" x2="18" y2="82"/></g></svg>`;
export const MOON = html`<svg class="dash-moon" viewBox="0 0 100 100" aria-hidden="true" focusable="false"><path d="M62 8 A42 42 0 1 0 92 66 A34 34 0 1 1 62 8 Z"/></svg>`;
export const DICE = html`<svg class="dash-dice-face" viewBox="0 0 64 64" aria-hidden="true" focusable="false"><rect x="4" y="4" width="56" height="56" rx="10"/><circle cx="18" cy="18" r="5"/><circle cx="46" cy="18" r="5"/><circle cx="32" cy="32" r="5"/><circle cx="18" cy="46" r="5"/><circle cx="46" cy="46" r="5"/></svg>`;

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

export const sumPages = (days) => days.reduce((s, d) => s + (Number(d.pages) || 0), 0);
export const WEEKDAYS = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
export const weekdayOf = (ymd) => new Date(`${ymd}T12:00:00`).getDay();

/** Balkenreihe: items = [{ value, label, title, on }], `on` hebt den Balken hervor. */
export function barsHtml(items, aria, cls = '') {
  const max = Math.max(1, ...items.map((i) => i.value));
  // Mit `day` ist der Balken ein Knopf und öffnet die Einträge dieses Tages.
  const live = items.some((i) => i.day);
  return html`<div class="dash-bars ${cls}" role="${live ? 'grid' : 'img'}" aria-label="${live ? `${aria}. Pfeiltasten wählen den Tag.` : aria}">${items.map((i, n) => html`<${i.day ? html`button type="button" role="gridcell" tabindex="${n === items.length - 1 ? 0 : -1}" data-day-log="${i.day}" aria-label="${i.title}, Einträge öffnen"` : 'div'} class="dash-bar-col${i.on ? ' is-today' : ''}" title="${i.title}"><span class="dash-bar-track"><span class="dash-bar" data-vars="--value:${i.value > 0 ? Math.max(4, Math.round((i.value / max) * 100)) : 2}%"></span></span>${i.label ? html`<span class="meta-label">${i.label}</span>` : ''}</${i.day ? 'button' : 'div'}>`)}</div>`;
}

/** Entliehene Bücher mit Leihfrist, die dringendsten zuerst. */
export const dueBooks = (books) => books
  .filter((b) => b.ownership === 'library' && b.library_due_at)
  .sort((a, b) => String(a.library_due_at).localeCompare(String(b.library_due_at)));

export function dueText(ymd) {
  const n = daysUntilDue(ymd);
  if (n === null) return '';
  if (n < 0) return n === -1 ? 'seit 1 Tag überfällig' : `seit ${-n} Tagen überfällig`;
  if (n === 0) return 'heute fällig';
  return n === 1 ? 'morgen fällig' : `in ${n} Tagen fällig`;
}

/** Beste Bewertungen der in diesem Jahr beendeten Bücher. */
export const ratedBooks = (books, year) => books
  .filter((b) => b.status === 'read' && b.rating && String(b.finished_at || '').startsWith(String(year)))
  .sort((a, b) => b.rating - a.rating || String(b.finished_at).localeCompare(String(a.finished_at)));

export const newestBooks = (books) => books
  .filter((b) => b.added_at && b.ownership !== 'none')
  .sort((a, b) => String(b.added_at).localeCompare(String(a.added_at)));

export const MONTHS = ['J', 'F', 'M', 'A', 'M', 'J', 'J', 'A', 'S', 'O', 'N', 'D'];

/** Serien: pro Serie der nächste offene Band nach dem höchsten gelesenen Band. */
export function seriesNext(books) {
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
export function yearAgo(books, todayStr) {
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

export function pickerHtml(label, items, current) {
  return html`<select class="select dash-w-pick" data-pick aria-label="${label} wählen">
    <option value="">${label} wählen …</option>
    ${items.map((s) => html`<option value="${s.id}" ${s.id === current ? 'selected' : ''}>${s.name}</option>`)}
  </select>`;
}
