// Buchrücken-Ansicht für die Bücher-Seite: Regale (Bretter), vertikale Reihenfolge
// und deterministische SVG-Rückenmotive in allen 10 Platzhalter-Stilen.

import { html, render } from '/kit/js/dom.js';
import { accentForId } from './cover-placeholders.js';
import { saveUiPref } from './ui-sync.js';

const DISPLAY_KEY = 'bib_books_display';
const ORDER_KEY = 'bib_spine_board_order';
const DECO_KEY = 'bib_spine_deco';
const COLLAPSED_KEY = 'bib_spine_collapsed';
const DISPLAY_EVENT = 'bib:books-display';

const FILLS = ['red', 'blue', 'yellow', 'ink', 'green', 'muted', 'ink2'];

// FNV-1a Hash für deterministische Buchrücken-Details.
function hash(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

// Mulberry32 PRNG aus dem Hash.
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const int = (r, lo, hi) => Math.round(lo + r() * (hi - lo));
const pick = (r, list) => list[Math.floor(r() * list.length)];

export function getBooksDisplayMode() {
  try {
    return localStorage.getItem(DISPLAY_KEY) === 'spines' ? 'spines' : 'cover';
  } catch {
    return 'cover';
  }
}

export function setBooksDisplayMode(mode) {
  const normalized = mode === 'spines' ? 'spines' : 'cover';
  try {
    localStorage.setItem(DISPLAY_KEY, normalized);
  } catch {
    // Ignorieren, falls Speicher gesperrt ist.
  }
  saveUiPref({ booksDisplay: normalized });
  document.dispatchEvent(new CustomEvent(DISPLAY_EVENT, { detail: { mode: normalized } }));
  return normalized;
}

export function getSpineDecoEnabled() {
  try {
    return localStorage.getItem(DECO_KEY) !== '0';
  } catch {
    return true;
  }
}

export function setSpineDecoEnabled(enabled) {
  const val = enabled ? '1' : '0';
  try {
    localStorage.setItem(DECO_KEY, val);
  } catch {
    // Ignorieren, falls Speicher gesperrt ist.
  }
  saveUiPref({ spineDeco: Boolean(enabled) });
  return Boolean(enabled);
}

function readBoardOrder() {
  try {
    const raw = localStorage.getItem(ORDER_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function writeBoardOrder(order) {
  try {
    localStorage.setItem(ORDER_KEY, JSON.stringify(order));
  } catch {
    // Ignorieren, falls Speicher gesperrt ist.
  }
  saveUiPref({ spineBoardOrder: order });
}

function readCollapsedSet() {
  try {
    const raw = localStorage.getItem(COLLAPSED_KEY);
    if (raw == null) return new Set(['unread']);
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? new Set(parsed.filter((x) => typeof x === 'string'))
      : new Set(['unread']);
  } catch {
    return new Set(['unread']);
  }
}

function writeCollapsedSet(set) {
  const arr = [...set];
  try {
    localStorage.setItem(COLLAPSED_KEY, JSON.stringify(arr));
  } catch {
    // Ignorieren, falls Speicher gesperrt ist.
  }
  saveUiPref({ spineCollapsed: arr });
}


function seriesNumValue(book) {
  const raw = book.series_index ?? book.series_number;
  if (raw == null || raw === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function formatSeriesNum(book) {
  const raw = book.series_index ?? book.series_number;
  if (raw == null || raw === '') return '';
  return String(raw).replace(/\.0$/, '');
}

function compareByTitle(a, b) {
  return String(a.title || '').localeCompare(String(b.title || ''), 'de');
}

// Hält Bücher derselben Serie direkt beieinander (innerhalb der Serie aufsteigend nach Band).
function groupSeriesInOrder(list, baseCompare) {
  const sorted = [...list].sort(baseCompare);
  const bySeries = new Map();
  for (const b of sorted) {
    const s = String(b.series || '').trim();
    if (!s) continue;
    if (!bySeries.has(s)) bySeries.set(s, []);
    bySeries.get(s).push(b);
  }
  for (const group of bySeries.values()) {
    group.sort((a, b) => {
      const na = seriesNumValue(a) ?? 9999;
      const nb = seriesNumValue(b) ?? 9999;
      return na - nb || compareByTitle(a, b);
    });
  }
  const seenSeries = new Set();
  const out = [];
  for (const b of sorted) {
    const s = String(b.series || '').trim();
    if (!s) {
      out.push(b);
    } else if (!seenSeries.has(s)) {
      seenSeries.add(s);
      out.push(...bySeries.get(s));
    }
  }
  return out;
}

function bookInShelf(book, shelf) {
  if (Array.isArray(shelf.book_ids) && shelf.book_ids.includes(book.id)) return true;
  return Array.isArray(book.shelf_ids) && book.shelf_ids.includes(shelf.id);
}

// SVG-Rückenmotive (60 x 280) für alle Stile aus cover-prefs.js (ruhig und lesbar gehalten).
const SPINE_ART = {
  bauhaus(r) {
    const band = pick(r, ['red', 'blue', 'yellow', 'green']);
    return html`${[html`<rect class="f-paper" width="60" height="280"/>`,
      html`<rect class="f-${band}" x="0" y="0" width="60" height="${int(r, 24, 38)}" opacity=".72"/>`,
      html`<circle class="f-${pick(r, FILLS)}" cx="30" cy="${int(r, 224, 246)}" r="${int(r, 9, 13)}" opacity=".55"/>`,
      html`<rect class="f-ink" x="0" y="264" width="60" height="5" opacity=".75"/>`]}`;
  },
  constructivist(r) {
    return html`${[html`<rect class="f-paper" width="60" height="280"/>`,
      html`<polygon class="f-red" points="0,18 60,34 60,54 0,38" opacity=".68"/>`,
      html`<rect class="f-ink" x="10" y="${int(r, 224, 240)}" width="40" height="10" opacity=".72"/>`,
      html`<circle class="f-blue" cx="30" cy="254" r="6" opacity=".65"/>`]}`;
  },
  memphis(r) {
    const bg = pick(r, ['paper', 'paper', 'yellow', 'blue']);
    const accent = bg === 'paper' ? pick(r, ['red', 'blue', 'green']) : 'paper';
    return html`${[html`<rect class="f-${bg}" width="60" height="280" opacity="${bg === 'paper' ? '1' : '.28'}"/>`,
      html`<rect class="f-${accent}" x="0" y="0" width="60" height="18" opacity=".65"/>`,
      html`<circle class="f-${pick(r, FILLS)}" cx="30" cy="36" r="6" opacity=".55"/>`,
      html`<path class="s-${accent}" fill="none" stroke-width="2" d="M12 246l12-10l12 10l12-10" opacity=".65"/>`]}`;
  },
  clothbound(r) {
    const bg = pick(r, ['red', 'blue', 'green', 'ink']);
    return html`${[html`<rect class="f-${bg}" width="60" height="280" opacity=".88"/>`,
      html`<rect class="s-paper" x="6" y="10" width="48" height="260" fill="none" stroke-width="1" opacity=".2"/>`,
      html`<rect class="f-yellow" x="0" y="22" width="60" height="2.5" opacity=".75"/>`,
      html`<rect class="f-yellow" x="0" y="254" width="60" height="2.5" opacity=".75"/>`]}`;
  },
  poster(r) {
    return html`${[html`<rect class="f-${pick(r, ['ink', 'red', 'blue'])}" width="60" height="280" opacity=".86"/>`,
      html`<circle class="f-${pick(r, ['yellow', 'paper'])}" cx="30" cy="34" r="10" opacity=".75"/>`,
      html`<rect class="f-yellow" x="0" y="242" width="60" height="4" opacity=".85"/>`,
      html`<rect class="f-paper" x="0" y="250" width="60" height="22" opacity=".85"/>`]}`;
  },
  aurora(r) {
    return html`${[html`<rect class="f-ink" width="60" height="280"/>`,
      html`<ellipse class="f-${pick(r, ['blue', 'green'])}" cx="30" cy="${int(r, 50, 90)}" rx="34" ry="54" opacity=".36"/>`,
      html`<ellipse class="f-${pick(r, ['green', 'yellow'])}" cx="30" cy="${int(r, 190, 230)}" rx="32" ry="48" opacity=".26"/>`]}`;
  },
  vista(r) {
    return html`${[html`<rect class="f-${pick(r, ['blue', 'muted'])}" width="60" height="280" opacity=".35"/>`,
      html`<circle class="f-yellow" cx="30" cy="34" r="9" opacity=".72"/>`,
      html`<path class="f-green" d="M0 226Q30 212 60 228V280H0Z" opacity=".62"/>`,
      html`<path class="f-ink" d="M0 252Q30 242 60 254V280H0Z" opacity=".72"/>`]}`;
  },
  marbled(r) {
    const cols = ['red', 'blue', 'yellow', 'green', 'muted'];
    let s = html`<rect class="f-paper" width="60" height="280"/>`;
    for (let i = 0; i < 4; i += 1) {
      const y = 14 + i * 68 + int(r, -4, 4);
      const a = int(r, 4, 9);
      s += html`<path class="f-${pick(r, cols)}" opacity=".24" d="M0 ${y}C20 ${y - a} 40 ${y + a} 60 ${y}V${y + 34}C40 ${y + 34 + a} 20 ${y + 34 - a} 0 ${y + 34}Z"/>`;
    }
    return s;
  },
  paperback(r) {
    const band = pick(r, ['red', 'blue', 'green', 'yellow']);
    return html`${[html`<rect class="f-paper" width="60" height="280"/>`,
      html`<rect class="f-${band}" x="0" y="0" width="60" height="${int(r, 24, 34)}" opacity=".78"/>`,
      html`<rect class="f-${band}" x="0" y="246" width="60" height="34" opacity=".78"/>`,
      html`<rect class="f-ink" x="0" y="36" width="60" height="2.5" opacity=".65"/>`]}`;
  },
};

function spineWidthPx(book, r) {
  const pages = Number(book.page_count);
  if (Number.isFinite(pages) && pages > 0) {
    const clamped = Math.max(120, Math.min(750, pages));
    return Math.round(36 + ((clamped - 120) / (750 - 120)) * (64 - 36));
  }
  return int(r, 40, 52);
}

function spineTooltipText(book) {
  const parts = [];
  if (book.author) parts.push(book.author);
  const pages = Number(book.page_count);
  if (Number.isFinite(pages) && pages > 0) parts.push(`${pages} S.`);
  if (book.status === 'reading' && Number(book.current_page) > 0 && Number.isFinite(pages) && pages > 0) {
    const pct = Math.min(100, Math.round((Number(book.current_page) / pages) * 100));
    parts.push(`${pct} % gelesen`);
  }
  const rating = Number(book.rating);
  if (Number.isFinite(rating) && rating > 0) parts.push(`${rating}/10`);
  if (book.lent_to) parts.push(`Verliehen an ${book.lent_to}`);
  return parts.join(' · ');
}

function renderSpineBook(book, style, opts = {}) {
  const safeId = String(book.id ?? '');
  const safeTitle = String(book.title || 'Buch');
  const safeAuthor = String(book.author || '');
  const acc = accentForId(safeId);
  const r = rng(hash(`${safeId}|${safeTitle}`));
  const hScale = (int(r, 84, 100) / 100).toFixed(2);
  const wPx = spineWidthPx(book, r);
  const seriesNum = formatSeriesNum(book);
  const isLent = Boolean(book.lent_to);
  const isReading = book.status === 'reading';
  const isFavorite = Boolean(opts.favBookIds?.has(book.id))
    || Boolean(book.is_favorite)
    || (Number(book.rating) || 0) >= 9;
  const deco = opts.deco !== false;

  const artFn = SPINE_ART[style];
  const svgHtml = !isLent && artFn
    ? html`<svg class="spine-art cover-ph-art" viewBox="0 0 60 280" preserveAspectRatio="none" aria-hidden="true" focusable="false">${artFn(r)}</svg>`
    : '';
  const ariaParts = [safeTitle];
  if (safeAuthor) ariaParts.push(safeAuthor);
  if (book.series) ariaParts.push(`${book.series}${seriesNum ? ` #${seriesNum}` : ''}`);
  if (isFavorite) ariaParts.push('Favorit');
  if (isLent) ariaParts.push(`verliehen an ${book.lent_to}`);

  const classes = [
    'spine-book',
    `spine-book--${style}`,
    isLent ? 'is-lent' : '',
    isReading ? 'is-reading' : '',
    isFavorite ? 'is-favorite is-top-rated' : '',
    opts.tilted ? 'is-tilted' : '',
    opts.stacked ? 'is-stacked' : '',
  ].filter(Boolean).join(' ');

  const tipMeta = spineTooltipText(book);
  const bookmarkHtml = deco && isReading && !isLent && !opts.stacked
    ? html`<span class="spine-bookmark" aria-hidden="true"></span>`
    : '';
  const favHtml = isFavorite && !isLent
    ? html`<span class="spine-fav-star" aria-hidden="true">★</span><span class="spine-gold-band" aria-hidden="true"></span>`
    : '';
  const pagesNum = Number(book.page_count);
  const curPageNum = Number(book.current_page);
  const progressPct = isReading && !isLent && !opts.stacked && pagesNum > 0 && curPageNum > 0
    ? Math.min(100, Math.max(5, Math.round((curPageNum / pagesNum) * 100)))
    : 0;
  const progressHtml = progressPct > 0
    ? html`<span class="spine-progress" data-vars="--spine-pct:${progressPct}%;" aria-hidden="true"></span>`
    : '';

  return html`${[html`<a href="#/book/${safeId}" class="${classes}" data-book-id="${safeId}" data-accent="${acc}" data-vars="--spine-h:${hScale};--spine-w:${wPx}px;" aria-label="${ariaParts.join(', ')}">`,
    bookmarkHtml,
    html`<span class="spine-body">`,
    svgHtml,
    favHtml,
    html`<span class="spine-label">`,
    html`<span class="spine-title">${safeTitle}</span>`,
    html`${(opts.stacked || wPx >= 42) && safeAuthor ? html`<span class="spine-author">${safeAuthor}</span>` : ''}`,
    html`</span>`,
    html`${seriesNum ? html`<span class="spine-series-num">#${seriesNum}</span>` : ''}`,
    progressHtml,
    html`</span>`,
    html`<span class="spine-tooltip" aria-hidden="true">`,
    html`<strong class="spine-tooltip-title">${safeTitle}</strong>`,
    html`${tipMeta ? html`<span class="spine-tooltip-meta">${tipMeta}</span>` : ''}`,
    html`</span>`,
    html`</a>`]}`;
}

// Alle Boden-SVGs schließen exakt bei y = viewBox-Höhe ab, damit nichts schwebt.
const PLANT_SVGS = [
  // Großer Kugelkaktus mit Blüte im Tontopf
  () => html`${[html`<svg viewBox="0 0 44 54" width="44" height="54" aria-hidden="true" focusable="false">`,
    html`<ellipse class="f-green" cx="22" cy="22" rx="11.5" ry="14"/>`,
    html`<path class="s-paper" d="M22 9v24M16 12c-2.5 5-2.5 14 0 19M28 12c2.5 5 2.5 14 0 19" fill="none" stroke-width="1.2" opacity=".55"/>`,
    html`<circle class="f-yellow" cx="22" cy="7.5" r="3.2"/>`,
    html`<circle class="f-red" cx="22" cy="7.5" r="1.4"/>`,
    html`<polygon class="f-red" points="9,35 35,35 31,54 13,54"/>`,
    html`<rect class="f-red" x="7" y="32" width="30" height="5" rx="1.5"/>`,
    html`<rect class="f-ink" x="7" y="32" width="30" height="5" rx="1.5" opacity=".14"/>`,
    html`</svg>`]}`,
  // Hohe Zimmerpflanze / Monstera-Spross im Streifentopf
  () => html`${[html`<svg viewBox="0 0 48 68" width="48" height="68" aria-hidden="true" focusable="false">`,
    html`<path class="s-ink" d="M24 44V16M24 34l-9-8M24 26l10-7" fill="none" stroke-width="2" stroke-linecap="round"/>`,
    html`<path class="f-green" d="M16 28C7 26 4 17 8 11c5 1 10 8 8 17z"/>`,
    html`<path class="f-green" d="M24 20c-1-9 3-15 9-16 3 6-1 14-9 16z"/>`,
    html`<path class="f-green" d="M28 31c6-6 14-5 16 0-3 6-10 7-16 0z"/>`,
    html`<path class="f-green" d="M24 38c-5-2-9 1-8 5 4 2 7-1 8-5z" opacity=".85"/>`,
    html`<polygon class="f-paper" points="12,44 36,44 33,68 15,68"/>`,
    html`<polygon class="s-ink" points="12,44 36,44 33,68 15,68" fill="none" stroke-width="1.5"/>`,
    html`<rect class="f-blue" x="13" y="53" width="22" height="5"/>`,
    html`</svg>`]}`,
  // Breite Sukkulente / Rosette im gelben Topf
  () => html`${[html`<svg viewBox="0 0 48 44" width="48" height="44" aria-hidden="true" focusable="false">`,
    html`<ellipse class="f-green" cx="15" cy="21" rx="9" ry="5" transform="rotate(-28 15 21)"/>`,
    html`<ellipse class="f-green" cx="33" cy="21" rx="9" ry="5" transform="rotate(28 33 21)"/>`,
    html`<ellipse class="f-green" cx="24" cy="15" rx="6" ry="9.5"/>`,
    html`<ellipse class="f-yellow" cx="24" cy="18" rx="3" ry="4.5" opacity=".45"/>`,
    html`<polygon class="f-yellow" points="9,26 39,26 35,44 13,44"/>`,
    html`<rect class="f-ink" x="9" y="26" width="30" height="3" opacity=".2"/>`,
    html`</svg>`]}`,
  // Hohes Farnbüschel im dunklen Topf
  () => html`${[html`<svg viewBox="0 0 50 62" width="50" height="62" aria-hidden="true" focusable="false">`,
    html`<path class="f-green" d="M25 38C15 31 8 20 11 10c6 5 11 14 14 28z"/>`,
    html`<path class="f-green" d="M25 38c3-13 9-22 15-26 2 9-3 20-15 26z"/>`,
    html`<path class="f-green" d="M25 38C20 24 21 13 25 5c4 8 5 19 0 33z" opacity=".9"/>`,
    html`<path class="f-green" d="M25 38c-8-4-14-3-16 2 5 3 11 2 16-2z" opacity=".82"/>`,
    html`<polygon class="f-ink" points="12,38 38,38 35,62 15,62"/>`,
    html`<rect class="f-yellow" x="10" y="36" width="30" height="4.5" rx="1.2"/>`,
    html`</svg>`]}`,
];

// Topf steht bündig auf dem Brett (Topfboden bei y=50), Ranken hängen 16px über die Regalkante.
const PLANT_OVERHANG_SVG = () => html`${[html`<svg viewBox="0 0 50 66" width="50" height="66" aria-hidden="true" focusable="false">`,
  html`<circle class="f-green" cx="17" cy="18" r="7.5"/>`,
  html`<circle class="f-green" cx="32" cy="17" r="8"/>`,
  html`<circle class="f-green" cx="25" cy="12" r="7.5"/>`,
  html`<polygon class="f-red" points="10,25 40,25 36,50 14,50"/>`,
  html`<rect class="f-ink" x="10" y="25" width="30" height="3" opacity=".18"/>`,
  html`<path class="s-ink" d="M15 25c-3 12-4 25-2 37M35 25c3 11 4 22 2 33" fill="none" stroke-width="1.6" stroke-linecap="round"/>`,
  html`<circle class="f-green" cx="12" cy="39" r="3.4"/>`,
  html`<circle class="f-green" cx="12" cy="52" r="3.2"/>`,
  html`<circle class="f-green" cx="13" cy="61" r="2.8"/>`,
  html`<circle class="f-green" cx="37" cy="36" r="3.4"/>`,
  html`<circle class="f-green" cx="38" cy="48" r="3"/>`,
  html`<circle class="f-green" cx="37" cy="57" r="2.6"/>`,
  html`</svg>`]}`;

// Ranken, die von oben über die Regalgrenze wachsen.
const HANGING_VINE_SVGS = [
  () => html`${[html`<svg viewBox="0 0 56 46" width="56" height="46" aria-hidden="true" focusable="false">`,
    html`<path class="s-ink" d="M12 0c2 14 1 26-2 38M30 0c-2 12 0 22 3 32M46 0c1 9 3 16 2 24" fill="none" stroke-width="1.5" stroke-linecap="round"/>`,
    html`<ellipse class="f-green" cx="9" cy="12" rx="4.5" ry="2.8" transform="rotate(-25 9 12)"/>`,
    html`<ellipse class="f-green" cx="15" cy="22" rx="4.5" ry="2.8" transform="rotate(25 15 22)"/>`,
    html`<ellipse class="f-green" cx="10" cy="35" rx="4" ry="2.6" transform="rotate(-15 10 35)"/>`,
    html`<ellipse class="f-green" cx="27" cy="14" rx="4.2" ry="2.6" transform="rotate(20 27 14)"/>`,
    html`<ellipse class="f-green" cx="34" cy="26" rx="4.5" ry="2.8" transform="rotate(-20 34 26)"/>`,
    html`<ellipse class="f-green" cx="48" cy="16" rx="4" ry="2.5" transform="rotate(18 48 16)"/>`,
    html`</svg>`]}`,
  () => html`${[html`<svg viewBox="0 0 46 40" width="46" height="40" aria-hidden="true" focusable="false">`,
    html`<path class="s-ink" d="M14 0c-2 12-1 24 2 34M32 0c2 10 1 18-1 26" fill="none" stroke-width="1.5" stroke-linecap="round"/>`,
    html`<circle class="f-green" cx="12" cy="10" r="3.4"/>`,
    html`<circle class="f-green" cx="13" cy="21" r="3.2"/>`,
    html`<circle class="f-green" cx="16" cy="32" r="2.8"/>`,
    html`<circle class="f-green" cx="33" cy="11" r="3.2"/>`,
    html`<circle class="f-green" cx="31" cy="23" r="2.8"/>`,
    html`</svg>`]}`,
];

const EXTRA_DECO_SVGS = [
  // Bauhaus-Leselampe (bündig bei y=64)
  () => html`${[html`<svg viewBox="0 0 48 64" width="48" height="64" aria-hidden="true" focusable="false">`,
    html`<rect class="f-ink" x="10" y="59" width="28" height="5" rx="1.5"/>`,
    html`<path class="s-ink" d="M24 59V24l-8-9" fill="none" stroke-width="2.6" stroke-linecap="round"/>`,
    html`<path class="f-yellow" d="M9 17l13-10 10 12-16 6z"/>`,
    html`<circle class="f-red" cx="24" cy="42" r="2.6"/>`,
    html`</svg>`]}`,
  // Kleiner Globus auf Ständer (bündig bei y=58)
  () => html`${[html`<svg viewBox="0 0 46 58" width="46" height="58" aria-hidden="true" focusable="false">`,
    html`<rect class="f-ink" x="13" y="53" width="20" height="5" rx="1.5"/>`,
    html`<path class="s-ink" d="M23 53v-7" fill="none" stroke-width="2.4"/>`,
    html`<path class="s-ink" d="M13 10a16 16 0 0 1 0 32" fill="none" stroke-width="2" stroke-linecap="round"/>`,
    html`<circle class="f-blue" cx="24" cy="26" r="13"/>`,
    html`<path class="f-green" d="M17 19c4-2 8 1 9 4-2 3-5 4-9 2zM27 28c3-1 6 1 6 5-3 2-6 1-6-5z" opacity=".85"/>`,
    html`<circle class="s-ink" cx="24" cy="26" r="13" fill="none" stroke-width="1.4"/>`,
    html`</svg>`]}`,
  // Gerahmter Mini-Kunstdruck (bündig bei y=56)
  () => html`${[html`<svg viewBox="0 0 42 56" width="42" height="56" aria-hidden="true" focusable="false">`,
    html`<rect class="f-paper" x="3" y="4" width="36" height="52" rx="1.5"/>`,
    html`<rect class="s-ink" x="3" y="4" width="36" height="52" rx="1.5" fill="none" stroke-width="2.5"/>`,
    html`<circle class="f-red" cx="21" cy="23" r="8"/>`,
    html`<rect class="f-blue" x="11" y="36" width="20" height="9"/>`,
    html`<rect class="f-yellow" x="11" y="11" width="8" height="5"/>`,
    html`</svg>`]}`,
  // Sanduhr (bündig bei y=48)
  () => html`${[html`<svg viewBox="0 0 34 48" width="34" height="48" aria-hidden="true" focusable="false">`,
    html`<rect class="f-ink" x="5" y="4" width="24" height="4" rx="1"/>`,
    html`<rect class="f-ink" x="5" y="44" width="24" height="4" rx="1"/>`,
    html`<path class="s-ink" d="M9 8c0 10 8 13 8 16s-8 6-8 16M25 8c0 10-8 13-8 16s8 6 8 16" fill="none" stroke-width="1.6"/>`,
    html`<polygon class="f-yellow" points="11,42 23,42 17,31" opacity=".88"/>`,
    html`<polygon class="f-yellow" points="12,11 22,11 17,20" opacity=".65"/>`,
    html`</svg>`]}`,
];

// Kompakte Deko für liegende Bücherstapel (bündig am Boden des SVG).
const STACK_DECO_SVGS = [
  // Kaffeetasse mit Dampf (bündig bei y=38)
  () => html`${[html`<svg viewBox="0 0 42 38" width="42" height="38" aria-hidden="true" focusable="false">`,
    html`<path class="s-ink" d="M14 10c0-3 3-4 1.5-7M22 10c0-3 3-4 1.5-7" fill="none" stroke-width="1.4" stroke-linecap="round" opacity=".6"/>`,
    html`<rect class="f-paper" x="7" y="14" width="22" height="21" rx="2.5"/>`,
    html`<rect class="s-ink" x="7" y="14" width="22" height="21" rx="2.5" fill="none" stroke-width="1.6"/>`,
    html`<path class="s-ink" d="M29 18h4a4 4 0 0 1 0 8h-4" fill="none" stroke-width="1.6"/>`,
    html`<rect class="f-blue" x="8.5" y="21" width="19" height="5"/>`,
    html`<rect class="f-ink" x="4" y="35" width="28" height="3" rx="1"/>`,
    html`</svg>`]}`,
  // Kerze im Halter (bündig bei y=42)
  () => html`${[html`<svg viewBox="0 0 36 42" width="36" height="42" aria-hidden="true" focusable="false">`,
    html`<path class="f-yellow" d="M18 3c3 4 4 8 0 11-4-3-3-7 0-11z"/>`,
    html`<path class="f-red" d="M18 7c1.5 2 2 4 0 6-2-2-1.5-4 0-6z"/>`,
    html`<rect class="f-paper" x="12" y="16" width="12" height="20" rx="1"/>`,
    html`<rect class="s-ink" x="12" y="16" width="12" height="20" rx="1" fill="none" stroke-width="1.4"/>`,
    html`<rect class="f-ink" x="7" y="36" width="22" height="6" rx="1.5"/>`,
    html`</svg>`]}`,
  // Kleine Sukkulente für Bücherstapel
  PLANT_SVGS[2],
  // Kugelkaktus für Bücherstapel
  PLANT_SVGS[0],
];

function computeLedgeLayout(containerWidth = 0) {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1200;
  const isCompact = vw <= 600;
  const rawBoardW = containerWidth > 0
    ? Math.min(1060, containerWidth)
    : Math.min(1060, Math.max(280, vw - (vw > 960 ? 300 : 28)));
  const rowInner = rawBoardW - (isCompact ? 32 : vw <= 960 ? 44 : 64);
  const reserve = isCompact ? 54 : 136;
  const maxWidth = isCompact
    ? Math.max(190, rowInner - reserve)
    : Math.min(840, Math.max(220, rowInner - reserve));
  return { isCompact, maxWidth };
}

// Gruppiert Bücher nach verfügbarer Brettbreite, damit Reihen auf schmalen Bildschirmen nicht ohne Brett umbrechen.
function packLedges(books, layout) {
  const ledges = [];
  let current = [];
  let widthSum = 0;
  const maxCount = 20;

  for (const book of books) {
    const r = rng(hash(`${String(book.id ?? '')}|${String(book.title || 'Buch')}`));
    const rawW = spineWidthPx(book, r);
    const w = layout.isCompact
      ? Math.max(28, Math.min(52, Math.round(rawW * 0.8))) + 2
      : rawW + 4;
    if (current.length > 0 && (widthSum + w > layout.maxWidth || current.length >= maxCount)) {
      ledges.push(current);
      current = [];
      widthSum = 0;
    }
    current.push(book);
    widthSum += w;
  }
  if (current.length > 0) ledges.push(current);
  return ledges;
}

function makePlantEl(svg, { flip = false, overhang = false } = {}) {
  const cls = [
    'spine-plant',
    flip ? 'is-flipped' : '',
    overhang ? 'spine-plant--overhang' : '',
  ].filter(Boolean).join(' ');
  return html`<span class="${cls}" aria-hidden="true">${svg}</span>`;
}

function renderLedges(boardId, books, style, boardIdx, decoOn, favBookIds, layout) {
  return packLedges(books, layout).map((group, idx) => {
    const r = rng(hash(`ledge|${boardId}|${idx}`));
    let standing = group;
    let stacked = [];
    if (decoOn && group.length >= 6 && r() < 0.5) {
      stacked = group.slice(-2);
      standing = group.slice(0, -2);
    }
    const tiltLast = decoOn && standing.length >= 3 && stacked.length === 0 && r() < 0.55;
    const showBookend = decoOn && !layout.isCompact && group.length <= 16 && stacked.length === 0 && !tiltLast;

    // Bestimmt Positionen für bündige In-Flow-Pflanzen/Deko auf dem Regalbrett.
    let midPlantAfter = -1;
    let midPlantHtml = '';
    let endDecoHtml = '';
    let stackDecoHtml = '';
    let hangingHtml = '';

    if (decoOn) {
      if (!layout.isCompact && standing.length >= 8) {
        midPlantAfter = int(r, 3, standing.length - 4);
        const plantFn = r() < 0.28 ? PLANT_OVERHANG_SVG : pick(r, PLANT_SVGS);
        midPlantHtml = makePlantEl(plantFn(), {
          flip: r() > 0.5,
          overhang: plantFn === PLANT_OVERHANG_SVG,
        });
      }

      if (stacked.length > 0) {
        const stackFn = pick(r, STACK_DECO_SVGS);
        stackDecoHtml = html`<span class="spine-stack-deco${r() > 0.5 ? ' is-flipped' : ''}" aria-hidden="true">${stackFn()}</span>`;
      } else if (group.length >= 3) {
        const useExtra = (boardIdx === 0 && idx === 0) || r() < 0.55;
        const endFn = useExtra
          ? (boardIdx === 0 && idx === 0 ? EXTRA_DECO_SVGS[0] : pick(r, EXTRA_DECO_SVGS))
          : (r() < 0.35 ? PLANT_OVERHANG_SVG : pick(r, PLANT_SVGS));
        endDecoHtml = makePlantEl(endFn(), {
          flip: r() > 0.5,
          overhang: endFn === PLANT_OVERHANG_SVG,
        });
      }

      // Ranken, die von oben über die Regalgrenze wachsen.
      if (idx > 0 || boardIdx > 0 || r() < 0.5) {
        const vineCount = standing.length >= 10 && r() < 0.55 ? 2 : 1;
        for (let v = 0; v < vineCount; v += 1) {
          const leftPct = v === 0 ? int(r, 4, 24) : int(r, 68, 88);
          const vineFn = pick(r, HANGING_VINE_SVGS);
          hangingHtml = html`${hangingHtml}${html`<span class="spine-hanging-vine${r() > 0.5 ? ' is-flipped' : ''}" data-vars="--left:${leftPct}%" aria-hidden="true">${vineFn()}</span>`}`;
        }
      }
    }

    const standingHtml = standing.map((b, bIdx) => {
      const bookHtml = renderSpineBook(b, style, {
        deco: decoOn,
        tilted: tiltLast && bIdx === standing.length - 1,
        favBookIds,
      });
      return bIdx === midPlantAfter ? html`${bookHtml}${midPlantHtml}` : bookHtml;
    });

    const stackHtml = stacked.length
      ? html`<div class="spine-stack">${stacked.map((b) => renderSpineBook(b, style, { deco: decoOn, stacked: true, favBookIds }))}${stackDecoHtml}</div>`
      : '';
    const bookendHtml = showBookend
      ? html`<span class="spine-bookend" aria-hidden="true"></span>`
      : '';

    return html`${[html`<div class="spine-ledge-group">`,
      hangingHtml,
      html`<div class="spine-row">${standingHtml}${stackHtml}${bookendHtml}${endDecoHtml}</div>`,
      html`<div class="spine-ledge" aria-hidden="true"></div>`,
      html`</div>`]}`;
  });
}

function compareBooksBySort(a, b, sort) {
  switch (sort) {
    case 'added_asc':
      return String(a.added_at || a.created_at || '').localeCompare(String(b.added_at || b.created_at || '')) || compareByTitle(a, b);
    case 'rating':
      return (Number(b.rating) || 0) - (Number(a.rating) || 0) || compareByTitle(a, b);
    case 'finished':
      return String(b.finished_at || b.updated_at || '').localeCompare(String(a.finished_at || a.updated_at || '')) || compareByTitle(a, b);
    case 'time_short':
      return (Number(a.page_count) || 99999) - (Number(b.page_count) || 99999) || compareByTitle(a, b);
    case 'wishlist_rank':
      return (Number(b.wishlist_rank) || 0) - (Number(a.wishlist_rank) || 0) || compareByTitle(a, b);
    case 'tag': {
      const ta = String(a.tags?.[0]?.name || '\uffff');
      const tb = String(b.tags?.[0]?.name || '\uffff');
      return ta.localeCompare(tb, 'de') || compareByTitle(a, b);
    }
    case 'added_desc':
      return String(b.added_at || b.created_at || '').localeCompare(String(a.added_at || a.created_at || '')) || compareByTitle(a, b);
    case 'title':
    default:
      return compareByTitle(a, b);
  }
}

function sortBoardBooks(list, sort, defaultSortFn, groupSeries = true) {
  if (sort && sort !== 'added_desc' && sort !== 'title') {
    return [...list].sort((a, b) => compareBooksBySort(a, b, sort));
  }
  if (sort === 'added_desc' && !groupSeries) {
    return [...list].sort((a, b) => compareBooksBySort(a, b, 'added_desc'));
  }
  if (groupSeries) {
    return groupSeriesInOrder(list, defaultSortFn);
  }
  return [...list].sort(defaultSortFn);
}

function buildBoards(books, shelves, sort = '') {
  const boards = [];
  const collapsedSet = readCollapsedSet();

  const reading = sortBoardBooks(
    books.filter((b) => b.status === 'reading'),
    sort,
    compareByTitle,
    true,
  );
  if (reading.length > 0) {
    boards.push({ id: 'reading', title: 'Wird gelesen', books: reading, collapsed: collapsedSet.has('reading') });
  }

  const waitlist = sortBoardBooks(
    books.filter((b) => b.status !== 'read' && b.status !== 'reading' && b.ownership !== 'none' && b.wishlist_rank != null),
    sort,
    (a, b) => (Number(b.wishlist_rank) - Number(a.wishlist_rank)) || compareByTitle(a, b),
    true,
  );
  if (waitlist.length > 0) {
    boards.push({ id: 'waitlist', title: 'Warteliste & Lesepriorität', books: waitlist, collapsed: collapsedSet.has('waitlist') });
  }

  const read = sortBoardBooks(
    books.filter((b) => b.status === 'read'),
    sort,
    (a, b) => {
      const da = String(a.finished_at || a.updated_at || a.created_at || '');
      const db = String(b.finished_at || b.updated_at || b.created_at || '');
      return db.localeCompare(da) || compareByTitle(a, b);
    },
    false,
  );
  if (read.length > 0) {
    boards.push({ id: 'read', title: 'Gelesen', books: read, collapsed: collapsedSet.has('read') });
  }

  for (const sh of shelves || []) {
    const id = `shelf:${sh.id}`;
    const shelfBooks = sortBoardBooks(
      books.filter((b) => bookInShelf(b, sh)),
      sort,
      compareByTitle,
      true,
    );
    if (shelfBooks.length > 0) {
      boards.push({ id, title: sh.name || 'Regal', books: shelfBooks, collapsed: collapsedSet.has(id) });
    }
  }

  const unread = sortBoardBooks(
    books.filter((b) => b.status === 'unread'),
    sort,
    compareByTitle,
    true,
  );
  if (unread.length > 0) {
    boards.push({ id: 'unread', title: 'Ungelesen', books: unread, collapsed: collapsedSet.has('unread') });
  }

  return sortBoardsBySavedOrder(boards);
}

function sortBoardsBySavedOrder(defaultBoards) {
  const saved = readBoardOrder();
  if (!saved.length) return defaultBoards;
  const orderMap = new Map(saved.map((id, idx) => [id, idx]));
  const known = defaultBoards
    .filter((b) => orderMap.has(b.id))
    .sort((a, b) => orderMap.get(a.id) - orderMap.get(b.id));
  const result = [...known];
  defaultBoards.forEach((b, defaultIdx) => {
    if (!orderMap.has(b.id)) {
      result.splice(Math.min(defaultIdx, result.length), 0, b);
    }
  });
  return result;
}

const ARROW_UP = html`<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="18 15 12 9 6 15"/></svg>`;
const ARROW_DOWN = html`<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>`;

export function renderSpineShelvesHtml({ books = [], shelves = [], placeholderStyle = 'typografisch', containerWidth = 0, sort = '' } = {}) {
  const boards = buildBoards(books, shelves, sort);
  if (!boards.length) {
    return html`<p class="muted spine-empty">Keine Bücher für diese Ansicht vorhanden.</p>`;
  }
  const measuredWidth = containerWidth || (typeof document !== 'undefined' ? (document.getElementById('overview-content')?.clientWidth || 0) : 0);
  const layout = computeLedgeLayout(measuredWidth);
  const favBookIds = new Set();
  for (const sh of shelves || []) {
    const name = String(sh.name || '').trim().toLowerCase();
    if (name === 'favoriten' || name === 'favorites') {
      for (const b of books) {
        if (bookInShelf(b, sh)) favBookIds.add(b.id);
      }
    }
  }
  const style = placeholderStyle || 'typografisch';
  const decoOn = getSpineDecoEnabled();
  const toolbar = html`${[html`<div class="spine-toolbar">`,
    html`<button type="button" class="btn btn--outline btn--sm spine-deco-toggle" data-spine-deco aria-pressed="${decoOn}" title="Pflanzen und Regal-Details ein- oder ausblenden">`,
    `Deko: ${decoOn ? 'Gemütlich' : 'Puristisch'}`,
    html`</button>`,
    html`</div>`]}`;

  return html`<div class="spine-boards">${toolbar}${boards.map((board, idx) => {
    const isFirst = idx === 0;
    const isLast = idx === boards.length - 1;
    const collapseBtn = board.id !== 'unread'
      ? html`<button type="button" class="icon-btn spine-move-btn spine-collapse-btn" data-spine-toggle-board="${board.id}" aria-expanded="${!board.collapsed}" aria-label="${board.collapsed ? 'Regal aufklappen' : 'Regal einklappen'}" title="${board.collapsed ? 'Regal aufklappen' : 'Regal einklappen'}">${board.collapsed ? ARROW_DOWN : ARROW_UP}</button>`
      : '';
    const head = html`${[html`<div class="spine-board-head">`,
      html`<div class="spine-board-meta">`,
      html`<h2 class="spine-board-title">${board.title}</h2>`,
      html`<span class="spine-board-count">${board.books.length}</span>`,
      html`</div>`,
      html`<div class="spine-board-actions">`,
      collapseBtn,
      html`<button type="button" class="icon-btn spine-move-btn" data-spine-move="up" data-board-id="${board.id}" aria-label="Regal nach oben verschieben" title="Regal nach oben verschieben"${isFirst ? ' disabled' : ''}>${ARROW_UP}</button>`,
      html`<button type="button" class="icon-btn spine-move-btn" data-spine-move="down" data-board-id="${board.id}" aria-label="Regal nach unten verschieben" title="Regal nach unten verschieben"${isLast ? ' disabled' : ''}>${ARROW_DOWN}</button>`,
      html`</div>`,
      html`</div>`]}`;
    const ledges = renderLedges(board.id, board.books, style, idx, decoOn, favBookIds, layout);
    let body;
    if (board.id === 'unread') {
      const label = board.collapsed
        ? `Ungelesene Bücher (${board.books.length}) anzeigen`
        : `Ungelesene Bücher (${board.books.length}) ausblenden`;
      body = html`<button type="button" class="btn btn--outline btn--sm spine-unread-toggle" data-spine-toggle-unread data-count="${board.books.length}" aria-expanded="${!board.collapsed}">${label}</button><div class="spine-unread-body"${board.collapsed ? ' hidden' : ''}>${ledges}</div>`;
    } else {
      body = html`<div class="spine-board-body"${board.collapsed ? ' hidden' : ''}>${ledges}</div>`;
    }
    return html`<section class="spine-board${board.collapsed ? ' is-collapsed' : ''}" data-board-id="${board.id}">${head}${body}</section>`;
  })}</div>`;
}

export function wireSpineShelves(container, { onRerender } = {}) {
  if (!container || container.dataset.spineWired === '1') return;
  container.dataset.spineWired = '1';

  let lastW = container.clientWidth || 0;
  let resizeTimer = 0;
  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver((entries) => {
      const w = Math.round(entries[0]?.contentRect?.width || container.clientWidth || 0);
      if (!w || Math.abs(w - lastW) < 36) return;
      lastW = w;
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        if (container.isConnected && getBooksDisplayMode() === 'spines') {
          onRerender?.();
        }
      }, 120);
    });
    ro.observe(container);
  }

  container.addEventListener('click', (e) => {
    const target = e.target instanceof Element ? e.target : null;
    if (!target) return;

    const decoBtn = target.closest('[data-spine-deco]');
    if (decoBtn) {
      setSpineDecoEnabled(!getSpineDecoEnabled());
      onRerender?.();
      return;
    }

    const moveBtn = target.closest('[data-spine-move]');
    if (moveBtn && !moveBtn.disabled) {
      const dir = moveBtn.dataset.spineMove;
      const boardId = moveBtn.dataset.boardId;
      const order = Array.from(container.querySelectorAll('.spine-board'))
        .map((el) => el.dataset.boardId)
        .filter(Boolean);
      const idx = order.indexOf(boardId);
      if (idx === -1) return;
      const nextIdx = dir === 'up' ? idx - 1 : idx + 1;
      if (nextIdx < 0 || nextIdx >= order.length) return;
      [order[idx], order[nextIdx]] = [order[nextIdx], order[idx]];
      writeBoardOrder(order);
      onRerender?.();
      return;
    }

    const boardToggle = target.closest('[data-spine-toggle-board]');
    if (boardToggle) {
      const board = boardToggle.closest('.spine-board');
      const boardId = boardToggle.dataset.spineToggleBoard;
      const body = board?.querySelector('.spine-board-body');
      if (!board || !body || !boardId) return;
      const expanded = body.hidden;
      body.hidden = !expanded;
      board.classList.toggle('is-collapsed', !expanded);
      boardToggle.setAttribute('aria-expanded', String(expanded));
      boardToggle.setAttribute('aria-label', expanded ? 'Regal einklappen' : 'Regal aufklappen');
      boardToggle.title = expanded ? 'Regal einklappen' : 'Regal aufklappen';
      render(boardToggle, html`${expanded ? ARROW_UP : ARROW_DOWN}`);
      const collapsedSet = readCollapsedSet();
      if (expanded) collapsedSet.delete(boardId);
      else collapsedSet.add(boardId);
      writeCollapsedSet(collapsedSet);
      return;
    }

    const unreadBtn = target.closest('[data-spine-toggle-unread]');
    if (unreadBtn) {
      const board = unreadBtn.closest('.spine-board');
      const body = board?.querySelector('.spine-unread-body');
      if (!body) return;
      const expanded = body.hidden;
      body.hidden = !expanded;
      board.classList.toggle('is-collapsed', !expanded);
      unreadBtn.setAttribute('aria-expanded', String(expanded));
      const count = unreadBtn.dataset.count || '';
      unreadBtn.textContent = expanded
        ? `Ungelesene Bücher (${count}) ausblenden`
        : `Ungelesene Bücher (${count}) anzeigen`;
      const collapsedSet = readCollapsedSet();
      if (expanded) collapsedSet.delete('unread');
      else collapsedSet.add('unread');
      writeCollapsedSet(collapsedSet);
    }
  });
}
