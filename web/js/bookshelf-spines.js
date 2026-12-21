// Buchrücken-Ansicht für die Bücher-Seite: Regale (Bretter), vertikale Reihenfolge
// und deterministische SVG-Rückenmotive in allen 10 Platzhalter-Stilen.

import { esc } from './ui.js';
import { accentForId } from './cover-placeholders.js';

const DISPLAY_KEY = 'bib_books_display';
const ORDER_KEY = 'bib_spine_board_order';
const DECO_KEY = 'bib_spine_deco';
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
}

function chunk(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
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

// SVG-Rückenmotive (60 x 280) für alle 10 Stile aus cover-prefs.js.
const SPINE_ART = {
  bauhaus(r) {
    return '<rect class="f-paper" width="60" height="280"/>'
      + `<rect class="f-${pick(r, FILLS)}" x="0" y="${int(r, 14, 42)}" width="60" height="${int(r, 26, 48)}"/>`
      + `<circle class="f-${pick(r, FILLS)}" cx="30" cy="${int(r, 120, 165)}" r="${int(r, 14, 22)}"/>`
      + `<rect class="f-ink" x="0" y="${int(r, 232, 254)}" width="60" height="8"/>`;
  },
  constructivist(r) {
    return '<rect class="f-paper" width="60" height="280"/>'
      + `<polygon class="f-red" points="0,${int(r, 30, 70)} 60,${int(r, 60, 100)} 60,${int(r, 110, 145)} 0,${int(r, 80, 115)}"/>`
      + `<rect class="f-ink" x="8" y="${int(r, 175, 205)}" width="44" height="${int(r, 16, 26)}"/>`
      + `<circle class="f-blue" cx="${int(r, 22, 38)}" cy="${int(r, 232, 254)}" r="10"/>`;
  },
  memphis(r) {
    const bg = pick(r, ['yellow', 'red', 'blue', 'green', 'paper']);
    const ink = bg === 'paper' ? 'ink' : 'paper';
    let zig = `M8 ${int(r, 20, 40)}`;
    for (let y = 30; y < 250; y += 28) {
      zig += `l14 14l-14 14`;
    }
    return `<rect class="f-${bg}" width="60" height="280"/>`
      + `<path class="s-${ink}" fill="none" stroke-width="3" d="${zig}" opacity=".75"/>`
      + `<circle class="f-${pick(r, FILLS)}" cx="${int(r, 16, 44)}" cy="${int(r, 40, 90)}" r="${int(r, 8, 13)}"/>`
      + `<rect class="f-${pick(r, FILLS)}" x="${int(r, 12, 28)}" y="${int(r, 190, 230)}" width="22" height="22" transform="rotate(${int(r, 15, 45)} 24 210)"/>`;
  },
  clothbound(r) {
    const bg = pick(r, ['red', 'blue', 'green', 'ink']);
    let ribs = '';
    for (const y of [22, 28, 248, 254]) {
      ribs += `<rect class="f-yellow" x="0" y="${y}" width="60" height="3" opacity=".85"/>`;
    }
    return `<rect class="f-${bg}" width="60" height="280"/>`
      + `<rect class="s-paper" x="5" y="10" width="50" height="260" fill="none" stroke-width="1" opacity=".25"/>`
      + ribs;
  },
  poster(r) {
    return `<rect class="f-${pick(r, ['ink', 'red', 'blue'])}" width="60" height="280"/>`
      + `<circle class="f-${pick(r, ['yellow', 'paper'])}" cx="30" cy="${int(r, 54, 84)}" r="16"/>`
      + `<rect class="f-yellow" x="44" y="0" width="6" height="280"/>`
      + `<rect class="f-paper" x="0" y="${int(r, 218, 238)}" width="60" height="34"/>`
      + `<rect class="f-yellow" x="0" y="210" width="60" height="5"/>`;
  },
  aurora(r) {
    return '<rect class="f-ink" width="60" height="280"/>'
      + `<ellipse class="f-${pick(r, ['blue', 'green'])}" cx="30" cy="${int(r, 60, 110)}" rx="36" ry="70" opacity=".55"/>`
      + `<ellipse class="f-${pick(r, ['green', 'yellow'])}" cx="30" cy="${int(r, 160, 210)}" rx="34" ry="60" opacity=".38"/>`
      + `<ellipse class="f-red" cx="30" cy="${int(r, 210, 250)}" rx="28" ry="40" opacity=".28"/>`;
  },
  vista(r) {
    return `<rect class="f-${pick(r, ['blue', 'muted'])}" width="60" height="280"/>`
      + `<circle class="f-yellow" cx="30" cy="${int(r, 42, 68)}" r="12"/>`
      + `<path class="f-green" d="M0 ${int(r, 185, 210)}Q30 ${int(r, 165, 180)} 60 ${int(r, 190, 215)}V280H0Z"/>`
      + `<path class="f-ink" d="M0 ${int(r, 230, 245)}Q30 ${int(r, 215, 228)} 60 ${int(r, 235, 250)}V280H0Z"/>`;
  },
  marbled(r) {
    const cols = ['red', 'blue', 'yellow', 'green', 'ink', 'muted'];
    let s = '<rect class="f-paper" width="60" height="280"/>';
    for (let i = 0; i < 6; i += 1) {
      const y = 10 + i * 44 + int(r, -6, 6);
      const a = int(r, 6, 14);
      s += `<path class="f-${pick(r, cols)}" opacity=".78" d="M0 ${y}C20 ${y - a} 40 ${y + a} 60 ${y}V${y + 48}C40 ${y + 48 + a} 20 ${y + 48 - a} 0 ${y + 48}Z"/>`;
    }
    return s;
  },
  paperback(r) {
    const band = pick(r, ['red', 'blue', 'green', 'yellow']);
    return '<rect class="f-paper" width="60" height="280"/>'
      + `<rect class="f-${band}" x="0" y="0" width="60" height="${int(r, 34, 48)}"/>`
      + `<rect class="f-${band}" x="0" y="${int(r, 234, 248)}" width="60" height="46"/>`
      + `<rect class="f-ink" x="0" y="${int(r, 48, 56)}" width="60" height="4"/>`;
  },
};

function spineWidthPx(book, r) {
  const pages = Number(book.page_count);
  if (Number.isFinite(pages) && pages > 0) {
    const clamped = Math.max(120, Math.min(750, pages));
    return Math.round(28 + ((clamped - 120) / (750 - 120)) * (54 - 28));
  }
  return int(r, 32, 42);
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
  const hScale = (int(r, 82, 100) / 100).toFixed(2);
  const wPx = spineWidthPx(book, r);
  const seriesNum = formatSeriesNum(book);
  const isLent = Boolean(book.lent_to);
  const isReading = book.status === 'reading';
  const isTopRated = (Number(book.rating) || 0) >= 9;
  const deco = opts.deco !== false;

  const artFn = SPINE_ART[style];
  const svgHtml = !isLent && artFn
    ? `<svg class="spine-art cover-ph-art" viewBox="0 0 60 280" preserveAspectRatio="none" aria-hidden="true" focusable="false">${artFn(r)}</svg>`
    : '';
  const ariaParts = [safeTitle];
  if (safeAuthor) ariaParts.push(safeAuthor);
  if (book.series) ariaParts.push(`${book.series}${seriesNum ? ` #${seriesNum}` : ''}`);
  if (isLent) ariaParts.push(`verliehen an ${book.lent_to}`);

  const classes = [
    'spine-book',
    `spine-book--${style}`,
    isLent ? 'is-lent' : '',
    isReading ? 'is-reading' : '',
    isTopRated ? 'is-top-rated' : '',
    opts.tilted ? 'is-tilted' : '',
    opts.stacked ? 'is-stacked' : '',
  ].filter(Boolean).join(' ');

  const tipMeta = spineTooltipText(book);
  const bookmarkHtml = deco && isReading && !isLent && !opts.stacked
    ? '<span class="spine-bookmark" aria-hidden="true"></span>'
    : '';
  const goldBandHtml = deco && isTopRated && !isLent
    ? '<span class="spine-gold-band" aria-hidden="true"></span>'
    : '';

  return `<a href="#/book/${esc(safeId)}" class="${classes}" data-book-id="${esc(safeId)}" data-accent="${esc(acc)}" style="--spine-h:${hScale};--spine-w:${wPx}px;" aria-label="${esc(ariaParts.join(', '))}">`
    + bookmarkHtml
    + `<span class="spine-body">`
    + svgHtml
    + goldBandHtml
    + `<span class="spine-label">`
    + `<span class="spine-title">${esc(safeTitle)}</span>`
    + `${(opts.stacked || wPx >= 34) && safeAuthor ? `<span class="spine-author">${esc(safeAuthor)}</span>` : ''}`
    + `</span>`
    + `${seriesNum ? `<span class="spine-series-num">#${esc(seriesNum)}</span>` : ''}`
    + `</span>`
    + `<span class="spine-tooltip" aria-hidden="true">`
    + `<strong class="spine-tooltip-title">${esc(safeTitle)}</strong>`
    + `${tipMeta ? `<span class="spine-tooltip-meta">${esc(tipMeta)}</span>` : ''}`
    + `</span>`
    + `</a>`;
}

const PLANT_SVGS = [
  // Kleiner Kugelkaktus im Tontopf
  () => '<svg viewBox="0 0 32 36" width="28" height="32" aria-hidden="true" focusable="false">'
    + '<ellipse class="f-green" cx="16" cy="14" rx="7.5" ry="9"/>'
    + '<path class="s-paper" d="M16 6v15M12 8c-1.5 3-1.5 9 0 12M20 8c1.5 3 1.5 9 0 12" fill="none" stroke-width="1" opacity=".55"/>'
    + '<circle class="f-yellow" cx="16" cy="5.5" r="2.2"/>'
    + '<polygon class="f-red" points="7,22 25,22 22.5,35 9.5,35"/>'
    + '<rect class="f-red" x="5.5" y="20" width="21" height="3.5" rx="1"/>'
    + '<rect class="f-ink" x="5.5" y="20" width="21" height="3.5" rx="1" opacity=".12"/>'
    + '</svg>',
  // Zweiblättriger Spross im Streifentopf
  () => '<svg viewBox="0 0 32 38" width="28" height="34" aria-hidden="true" focusable="false">'
    + '<path class="s-ink" d="M16 23V12" fill="none" stroke-width="1.8" stroke-linecap="round"/>'
    + '<path class="f-green" d="M16 15C10 14 7 9 9 6c3 0 7 4 7 9z"/>'
    + '<path class="f-green" d="M16 12c5-4 10-3 10 0-2 3-6 4-10 0z"/>'
    + '<path class="f-green" d="M16 18c-4-1-7 1-6 4 3 1 5-1 6-4z" opacity=".85"/>'
    + '<polygon class="f-paper" points="8,23 24,23 22,37 10,37"/>'
    + '<polygon class="s-ink" points="8,23 24,23 22,37 10,37" fill="none" stroke-width="1.2"/>'
    + '<rect class="f-blue" x="9" y="28" width="14" height="3"/>'
    + '</svg>',
  // Kleine Sukkulente / Rosette
  () => '<svg viewBox="0 0 34 32" width="30" height="28" aria-hidden="true" focusable="false">'
    + '<ellipse class="f-green" cx="11" cy="15" rx="6" ry="3.5" transform="rotate(-28 11 15)"/>'
    + '<ellipse class="f-green" cx="23" cy="15" rx="6" ry="3.5" transform="rotate(28 23 15)"/>'
    + '<ellipse class="f-green" cx="17" cy="11" rx="4.2" ry="6.5"/>'
    + '<ellipse class="f-yellow" cx="17" cy="13" rx="2.5" ry="3.5" opacity=".45"/>'
    + '<polygon class="f-yellow" points="6,19 28,19 25,31 9,31"/>'
    + '<rect class="f-ink" x="6" y="19" width="22" height="2" opacity=".2"/>'
    + '</svg>',
  // Hängepflanze mit Ranken
  () => '<svg viewBox="0 0 34 40" width="30" height="36" aria-hidden="true" focusable="false">'
    + '<circle class="f-green" cx="12" cy="12" r="5"/>'
    + '<circle class="f-green" cx="21" cy="11" r="5.5"/>'
    + '<circle class="f-green" cx="16.5" cy="8" r="5"/>'
    + '<polygon class="f-red" points="7,16 27,16 24,30 10,30"/>'
    + '<path class="s-ink" d="M11 16c-2 6-2 12-1 18M22 16c2 5 3 10 1 15" fill="none" stroke-width="1.3" stroke-linecap="round"/>'
    + '<circle class="f-green" cx="10" cy="24" r="2.6"/>'
    + '<circle class="f-green" cx="10" cy="32" r="2.3"/>'
    + '<circle class="f-green" cx="23" cy="22" r="2.6"/>'
    + '<circle class="f-green" cx="23" cy="29" r="2.2"/>'
    + '</svg>',
  // Kleines Farnbüschel im dunklen Topf
  () => '<svg viewBox="0 0 34 36" width="30" height="32" aria-hidden="true" focusable="false">'
    + '<path class="f-green" d="M17 21C11 17 7 11 9 6c3 3 6 8 8 15z"/>'
    + '<path class="f-green" d="M17 21c2-7 5-12 9-15 1 5-2 11-9 15z"/>'
    + '<path class="f-green" d="M17 21C14 14 15 8 17 4c2 4 3 10 0 17z" opacity=".9"/>'
    + '<polygon class="f-ink" points="9,21 25,21 23,35 11,35"/>'
    + '<rect class="f-yellow" x="8" y="20" width="18" height="3" rx="1"/>'
    + '</svg>',
];

const EXTRA_DECO_SVGS = [
  // Kleine Kaffeetasse mit Dampf
  () => '<svg viewBox="0 0 32 30" width="28" height="26" aria-hidden="true" focusable="false">'
    + '<path class="s-ink" d="M11 8c0-2 2-3 1-5M17 8c0-2 2-3 1-5" fill="none" stroke-width="1.2" stroke-linecap="round" opacity=".6"/>'
    + '<rect class="f-paper" x="6" y="11" width="16" height="16" rx="2"/>'
    + '<rect class="s-ink" x="6" y="11" width="16" height="16" rx="2" fill="none" stroke-width="1.4"/>'
    + '<path class="s-ink" d="M22 14h3a3 3 0 0 1 0 6h-3" fill="none" stroke-width="1.4"/>'
    + '<rect class="f-blue" x="7" y="16" width="14" height="4"/>'
    + '</svg>',
  // Kleine Bauhaus-Leselampe
  () => '<svg viewBox="0 0 34 42" width="30" height="38" aria-hidden="true" focusable="false">'
    + '<rect class="f-ink" x="8" y="38" width="18" height="3" rx="1"/>'
    + '<path class="s-ink" d="M17 38V17l-5-6" fill="none" stroke-width="2" stroke-linecap="round"/>'
    + '<path class="f-yellow" d="M8 12l8-6 6 8-10 4z"/>'
    + '<circle class="f-red" cx="17" cy="28" r="1.8"/>'
    + '</svg>',
];

function renderLedgeDeco(boardId, ledgeIdx, groupLen, boardIdx) {
  if (groupLen < 4) return '';
  const r = rng(hash(`plants|${boardId}|${ledgeIdx}`));
  const count = groupLen >= 15 ? 3 : groupLen >= 9 ? 2 : 1;
  const startVariant = int(r, 0, PLANT_SVGS.length - 1);
  const step = 74 / count;
  let html = '';
  for (let i = 0; i < count; i += 1) {
    const leftPct = Math.round(10 + i * step + r() * Math.max(4, step - 16));
    const useExtra = (boardIdx === 0 && ledgeIdx === 0 && i === count - 1) || (i === 1 && r() < 0.3);
    const svg = useExtra
      ? EXTRA_DECO_SVGS[(boardIdx === 0 && ledgeIdx === 0) ? 1 : int(r, 0, EXTRA_DECO_SVGS.length - 1)]()
      : PLANT_SVGS[(startVariant + i * 2 + int(r, 0, 1)) % PLANT_SVGS.length]();
    const flip = r() > 0.5 ? ' is-flipped' : '';
    html += `<span class="spine-plant${flip}" style="left:${leftPct}%;" aria-hidden="true">${svg}</span>`;
  }
  return html;
}

function renderLedges(boardId, books, style, boardIdx, decoOn) {
  return chunk(books, 20).map((group, idx) => {
    const r = rng(hash(`ledge|${boardId}|${idx}`));
    let standing = group;
    let stacked = [];
    if (decoOn && group.length >= 7 && r() < 0.45) {
      stacked = group.slice(-2);
      standing = group.slice(0, -2);
    }
    const tiltLast = decoOn && standing.length >= 3 && stacked.length === 0 && r() < 0.55;
    const showBookend = decoOn && group.length <= 16 && stacked.length === 0 && !tiltLast;
    const standingHtml = standing.map((b, bIdx) => renderSpineBook(b, style, {
      deco: decoOn,
      tilted: tiltLast && bIdx === standing.length - 1,
    })).join('');
    const stackHtml = stacked.length
      ? `<div class="spine-stack">${stacked.map((b) => renderSpineBook(b, style, { deco: decoOn, stacked: true })).join('')}</div>`
      : '';
    const bookendHtml = showBookend
      ? '<span class="spine-bookend" aria-hidden="true"></span>'
      : '';
    const decoHtml = decoOn ? renderLedgeDeco(boardId, idx, group.length, boardIdx) : '';

    return `<div class="spine-ledge-group">`
      + `<div class="spine-row">${standingHtml}${stackHtml}${bookendHtml}${decoHtml}</div>`
      + `<div class="spine-ledge" aria-hidden="true"></div>`
      + `</div>`;
  }).join('');
}

function buildBoards(books, shelves) {
  const boards = [];

  const reading = groupSeriesInOrder(
    books.filter((b) => b.status === 'reading'),
    compareByTitle,
  );
  if (reading.length > 0) {
    boards.push({ id: 'reading', title: 'Wird gelesen', books: reading });
  }

  const waitlist = groupSeriesInOrder(
    books.filter((b) => b.status !== 'read' && b.status !== 'reading' && b.ownership !== 'none' && b.wishlist_rank != null),
    (a, b) => (Number(b.wishlist_rank) - Number(a.wishlist_rank)) || compareByTitle(a, b),
  );
  if (waitlist.length > 0) {
    boards.push({ id: 'waitlist', title: 'Warteliste & Lesepriorität', books: waitlist });
  }

  const read = [...books.filter((b) => b.status === 'read')].sort((a, b) => {
    const da = String(a.finished_at || a.updated_at || a.created_at || '');
    const db = String(b.finished_at || b.updated_at || b.created_at || '');
    return db.localeCompare(da) || compareByTitle(a, b);
  });
  if (read.length > 0) {
    boards.push({ id: 'read', title: 'Gelesen', books: read });
  }

  for (const sh of shelves || []) {
    const shelfBooks = groupSeriesInOrder(
      books.filter((b) => bookInShelf(b, sh)),
      compareByTitle,
    );
    if (shelfBooks.length > 0) {
      boards.push({ id: `shelf:${sh.id}`, title: sh.name || 'Regal', books: shelfBooks });
    }
  }

  const unread = groupSeriesInOrder(
    books.filter((b) => b.status === 'unread'),
    compareByTitle,
  );
  if (unread.length > 0) {
    boards.push({ id: 'unread', title: 'Ungelesen', books: unread, collapsed: true });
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

const ARROW_UP = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="18 15 12 9 6 15"/></svg>';
const ARROW_DOWN = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>';

export function renderSpineShelvesHtml({ books = [], shelves = [], placeholderStyle = 'typografisch' } = {}) {
  const boards = buildBoards(books, shelves);
  if (!boards.length) {
    return '<p class="muted spine-empty">Keine Bücher für diese Ansicht vorhanden.</p>';
  }
  const style = placeholderStyle || 'typografisch';
  const decoOn = getSpineDecoEnabled();
  const toolbar = `<div class="spine-toolbar">`
    + `<button type="button" class="btn btn--outline btn--sm spine-deco-toggle" data-spine-deco aria-pressed="${decoOn}" title="Pflanzen und Regal-Details ein- oder ausblenden">`
    + `Deko: ${decoOn ? 'Gemütlich' : 'Puristisch'}`
    + `</button>`
    + `</div>`;

  return `<div class="spine-boards">${toolbar}${boards.map((board, idx) => {
    const isFirst = idx === 0;
    const isLast = idx === boards.length - 1;
    const head = `<div class="spine-board-head">`
      + `<div class="spine-board-meta">`
      + `<h2 class="spine-board-title">${esc(board.title)}</h2>`
      + `<span class="spine-board-count">${board.books.length}</span>`
      + `</div>`
      + `<div class="spine-board-actions">`
      + `<button type="button" class="icon-btn spine-move-btn" data-spine-move="up" data-board-id="${esc(board.id)}" aria-label="Regal nach oben verschieben" title="Regal nach oben verschieben"${isFirst ? ' disabled' : ''}>${ARROW_UP}</button>`
      + `<button type="button" class="icon-btn spine-move-btn" data-spine-move="down" data-board-id="${esc(board.id)}" aria-label="Regal nach unten verschieben" title="Regal nach unten verschieben"${isLast ? ' disabled' : ''}>${ARROW_DOWN}</button>`
      + `</div>`
      + `</div>`;
    const ledges = renderLedges(board.id, board.books, style, idx, decoOn);
    const body = board.collapsed
      ? `<button type="button" class="btn btn--outline btn--sm spine-unread-toggle" data-spine-toggle-unread data-count="${board.books.length}" aria-expanded="false">Ungelesene Bücher (${board.books.length}) anzeigen</button>`
        + `<div class="spine-unread-body" hidden>${ledges}</div>`
      : ledges;
    return `<section class="spine-board" data-board-id="${esc(board.id)}">${head}${body}</section>`;
  }).join('')}</div>`;
}

export function wireSpineShelves(container, { onRerender } = {}) {
  if (!container || container.dataset.spineWired === '1') return;
  container.dataset.spineWired = '1';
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

    const unreadBtn = target.closest('[data-spine-toggle-unread]');
    if (unreadBtn) {
      const board = unreadBtn.closest('.spine-board');
      const body = board?.querySelector('.spine-unread-body');
      if (!body) return;
      const expanded = body.hidden;
      body.hidden = !expanded;
      unreadBtn.setAttribute('aria-expanded', String(expanded));
      const count = unreadBtn.dataset.count || '';
      unreadBtn.textContent = expanded
        ? `Ungelesene Bücher (${count}) ausblenden`
        : `Ungelesene Bücher (${count}) anzeigen`;
    }
  });
}
