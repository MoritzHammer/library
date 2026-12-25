// Lesestatistik als PNG (1080 x 1350, Hochformat). Zeichnet mit Canvas 2D ohne Bibliothek.
// Wird aus stats.js per dynamischem import() geladen. Folgt dem aktuellen Modus (Tag/Nacht)
// über die CSS-Variablen des Body.

import { goalProgress } from './goals.js';

export const W = 1080;
export const H = 1350;
export const M = 80;
export const CW = W - 2 * M;

export const DISPLAY = '"Big Shoulders Display", "Arial Narrow", sans-serif';
export const SERIF = '"Instrument Serif", Georgia, serif';
export const SANS = '"Instrument Sans", system-ui, sans-serif';

export const YELLOW = '#FBBF00';
export const BLUE = '#0A58EA';
export const RED = '#E6231C';
export const ON_TILE = '#FFFFFF';
export const ON_YELLOW = '#111111';

const MONTHS = ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'];
export const nf0 = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 0 });
export const nf1 = new Intl.NumberFormat('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const nf2 = new Intl.NumberFormat('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function cssVar(name, fallback) {
  return getComputedStyle(document.body).getPropertyValue(name).trim() || fallback;
}

export function readTheme() {
  const night = document.documentElement.classList.contains('is-night');
  return {
    night,
    paper: cssVar('--paper', night ? '#101113' : '#F5F2EC'),
    ink: cssVar('--ink', night ? '#F2EFE9' : '#111111'),
    muted: cssVar('--muted', night ? '#A39E94' : '#54504A'),
    empty: cssVar('--surface-2', night ? '#22252C' : '#DFD9CD'),
  };
}

export async function loadFonts() {
  if (!document.fonts?.load) return;
  await Promise.allSettled([
    document.fonts.load('900 120px "Big Shoulders Display"'),
    document.fonts.load('800 60px "Big Shoulders Display"'),
    document.fonts.load('400 52px "Instrument Serif"'),
    document.fonts.load('400 24px "Instrument Sans"'),
    document.fonts.load('600 24px "Instrument Sans"'),
  ]);
}

/** Wandelt die Statistikdaten in das Modell für die Zeichnung. Fehlende Werte bleiben null. */
function buildModel({ data, activity, year, displayName }) {
  const t = data?.totals || {};
  const numericYear = year && year !== 'all' ? Number(year) : null;
  const y = numericYear || new Date().getFullYear();
  const gp = goalProgress(data, y);

  let goal = null;
  if (gp.targetBooks > 0) goal = { cur: gp.booksRead, target: gp.targetBooks, unit: 'Büchern' };
  else if (gp.targetPages > 0) goal = { cur: gp.pagesRead, target: gp.targetPages, unit: 'Seiten' };

  const tiles = [
    { kind: 'books', value: Number(t.period_books_read) || 0, label: 'Gelesene Bücher', caption: t.avg_rating ? `Ø ${nf1.format(t.avg_rating)} ★` : '' },
    { kind: 'pages', value: Number(t.period_pages_read) || 0, label: 'Gelesene Seiten', caption: t.avg_pages_per_book ? `Ø ${nf0.format(t.avg_pages_per_book)} S. pro Buch` : '' },
  ];
  if (activity) {
    tiles.push({
      kind: 'days',
      value: Number(activity.total_reading_days) || 0,
      label: 'Lesetage',
      caption: `Serie ${nf0.format(activity.current_streak || 0)} · Rekord ${nf0.format(activity.longest_streak || 0)}`,
    });
  }

  const monthly = monthlySeries(data?.monthly || [], numericYear);

  const genres = (data?.genres || []).slice(0, 3).map((g) => ({ name: g.name, books: Number(g.books) || 0 }));
  const best = (data?.recent_finished || [])
    .filter((b) => (b.rating || 0) > 0)
    .sort((a, b) => b.rating - a.rating)[0] || null;
  const bestBook = best ? {
    title: best.title,
    author: (best.authors || []).join(', '),
    stars: best.rating / 2,
  } : null;

  const dailyMap = new Map();
  for (const d of activity?.daily || []) dailyMap.set(d.date, d);
  const heat = activity ? heatmapCells(numericYear, dailyMap) : null;

  return {
    year: y,
    numericYear,
    displayName: displayName || '',
    tiles,
    goal: goal ? { ...goal, year: gp.year } : null,
    monthly,
    monthlyTotal: Number(t.period_books_read) || 0,
    genres,
    bestBook,
    heat,
    activeDays: activity ? (Number(activity.total_reading_days) || 0) : null,
    stamp: new Date().toLocaleDateString('de-DE'),
  };
}

function monthlySeries(points, y) {
  if (!points.length) return [];
  if (y) {
    return Array.from({ length: 12 }, (_, i) => {
      const key = `${y}-${String(i + 1).padStart(2, '0')}`;
      const p = points.find((x) => x.month === key);
      return { label: MONTHS[i], books: Number(p?.books) || 0 };
    });
  }
  return points.slice(-12).map((p) => ({
    label: MONTHS[Number(String(p.month).slice(5, 7)) - 1] || String(p.month),
    books: Number(p.books) || 0,
  }));
}

/** Tage als Spalten (Montag oben), Stufe 0 bis 4 je Tag. */
function heatmapCells(numericYear, dailyMap) {
  let start;
  let end;
  if (numericYear) {
    start = new Date(numericYear, 0, 1, 12);
    end = new Date(numericYear, 11, 31, 12);
  } else {
    end = new Date();
    end.setHours(12, 0, 0, 0);
    start = new Date(end);
    start.setDate(start.getDate() - 363);
  }
  const first = new Date(start);
  first.setDate(first.getDate() - ((first.getDay() + 6) % 7));
  const cols = [];
  let col = [];
  const cursor = new Date(first);
  while (cursor <= end || col.length) {
    const inRange = cursor >= start && cursor <= end;
    const iso = `${cursor.getFullYear()}-${String(cursor.getMonth() + 1).padStart(2, '0')}-${String(cursor.getDate()).padStart(2, '0')}`;
    col.push(inRange ? { level: Math.min(4, Math.max(0, dailyMap.get(iso)?.level || 0)) } : null);
    if (col.length === 7) {
      cols.push(col);
      col = [];
      if (cursor > end) break;
    }
    cursor.setDate(cursor.getDate() + 1);
  }
  return cols;
}

// ─── Zeichenhelfer ───

export function setFont(ctx, weight, px, family) {
  ctx.font = `${weight} ${px}px ${family}`;
}

export function ellipsize(ctx, s, maxW) {
  if (ctx.measureText(s).width <= maxW) return s;
  let out = s;
  while (out.length > 1 && ctx.measureText(`${out}…`).width > maxW) out = out.slice(0, -1);
  return `${out.trimEnd()}…`;
}

export function fitPx(ctx, s, weight, family, maxW, max, min) {
  for (let px = max; px > min; px -= 2) {
    setFont(ctx, weight, px, family);
    if (ctx.measureText(s).width <= maxW) return px;
  }
  return min;
}

export function text(ctx, str, x, y, o) {
  const { weight = 400, px = 24, family = SANS, color, align = 'left', maxW = null, spacing = 0, upper = false } = o;
  let s = upper ? str.toUpperCase() : str;
  ctx.letterSpacing = `${spacing}px`;
  setFont(ctx, weight, px, family);
  if (maxW) s = ellipsize(ctx, s, maxW);
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(s, x, y);
  ctx.letterSpacing = '0px';
}

/** Kleines B-Zeichen (brand.js, brandMarkSvg) für Fußzeile; gezeichnet per Path2D. */
export function drawBMark(ctx, x, y, size, ink) {
  const s = size / 408;
  ctx.save();
  ctx.translate(x - 52 * s, y - 52 * s);
  ctx.scale(s, s);
  ctx.fillStyle = ink;
  ctx.fillRect(52, 52, 88, 408);
  ctx.fillStyle = YELLOW;
  ctx.fill(new Path2D('M168 52H251A95 95 0 0 1 251 242H168Z'));
  ctx.fillStyle = BLUE;
  ctx.fill(new Path2D('M168 276A184 184 0 0 1 352 460H168Z'));
  ctx.fillStyle = RED;
  ctx.fill(new Path2D('M374 52H460V242L417 198L374 242Z'));
  ctx.restore();
}

/** Großes 3x3-Logo (brand.js, brandMarkGridSvg), alle 9 Felder mit Deckkraft und Ringen. */
export function drawGridMark(ctx, x, y, size, ink) {
  const s = size / 428;
  ctx.save();
  ctx.translate(x - 42 * s, y - 42 * s);
  ctx.scale(s, s);
  const path = (d, fill, alpha = 1) => {
    ctx.globalAlpha = alpha;
    ctx.fillStyle = fill;
    ctx.fill(new Path2D(d));
    ctx.globalAlpha = 1;
  };
  const ring = (cx, cy, r, color) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = 34;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.stroke();
  };
  ctx.fillStyle = BLUE;
  ctx.fillRect(42, 42, 136, 136);
  ring(256, 110, 51, YELLOW);
  ctx.fillStyle = RED;
  ctx.fillRect(334, 42, 68, 136);
  path('M42 198L110 219V318L42 297Z', ink);
  path('M110 219L178 198V297L110 318Z', ink, 0.72);
  ring(256, 256, 51, BLUE);
  path('M334 188A136 136 0 0 1 470 324H334Z', RED);
  ctx.fillStyle = YELLOW;
  ctx.fillRect(42, 388, 136, 68);
  path('M188 334H324V456L256 422L188 456Z', RED);
  ctx.globalAlpha = 0.38;
  ctx.strokeStyle = ink;
  ctx.lineWidth = 3;
  ctx.strokeRect(335.5, 335.5, 133, 133);
  ctx.globalAlpha = 1;
  path('M402 334H470V470H334V388H402Z', ink);
  ctx.restore();
}

export function rule(ctx, y, ink) {
  ctx.fillStyle = ink;
  ctx.fillRect(M, y, CW, 3);
}

export function mixAlpha(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}

// ─── Blöcke: jeder Block gibt seine Höhe zurück, fehlende Blöcke werden übersprungen ───

function drawHeader(ctx, m, model) {
  drawGridMark(ctx, M, 56, 76, m.ink);
  text(ctx, 'Bibliothek', M + 92, 106, { weight: 800, px: 58, family: DISPLAY, color: m.ink });
  if (model.displayName) {
    text(ctx, model.displayName, W - M, 106, { weight: 400, px: 40, family: SERIF, color: m.ink, align: 'right', maxW: 420 });
  }
  rule(ctx, 140, m.ink);
  const yearText = String(model.year);
  const px = fitPx(ctx, yearText, 900, DISPLAY, CW * 0.62, 230, 120);
  text(ctx, yearText, M - 6, 350, { weight: 900, px, family: DISPLAY, color: m.ink });
  text(ctx, 'Lesestatistik', W - M, 300, { weight: 600, px: 22, color: m.muted, align: 'right', spacing: 4, upper: true });
  text(ctx, model.numericYear ? 'Mein Jahr in Büchern' : 'Alle Jahre', W - M, 332, { weight: 600, px: 22, color: m.muted, align: 'right', spacing: 4, upper: true });
  return 360;
}

function drawTiles(ctx, m, model, y) {
  const tiles = model.tiles;
  if (!tiles.length) return 0;
  const gap = 20;
  const w = (CW - gap * (tiles.length - 1)) / tiles.length;
  const h = 180;
  tiles.forEach((tile, i) => {
    const x = M + i * (w + gap);
    const bg = tile.kind === 'books' ? RED : tile.kind === 'pages' ? BLUE : YELLOW;
    const fg = tile.kind === 'days' ? ON_YELLOW : ON_TILE;
    ctx.fillStyle = bg;
    ctx.fillRect(x, y, w, h);
    const pad = 22;
    const numText = nf0.format(tile.value);
    const px = fitPx(ctx, numText, 900, DISPLAY, w - 2 * pad, 120, 56);
    text(ctx, numText, x + pad, y + 112, { weight: 900, px, family: DISPLAY, color: fg });
    text(ctx, tile.label, x + pad, y + 140, { weight: 600, px: 20, color: fg, spacing: 2, upper: true, maxW: w - 2 * pad });
    if (tile.caption) text(ctx, tile.caption, x + pad, y + 165, { weight: 400, px: 20, color: fg, maxW: w - 2 * pad });
  });
  return h;
}

function drawGoal(ctx, m, model, y) {
  const g = model.goal;
  if (!g) return 0;
  const pct = Math.min(100, Math.round((g.cur / g.target) * 100));
  const reached = g.cur >= g.target;
  text(ctx, `Jahresziel ${g.year}`, M, y + 26, { weight: 600, px: 24, color: m.ink, upper: true, spacing: 2 });
  text(ctx, `${nf0.format(g.cur)} von ${nf0.format(g.target)} ${g.unit} · ${reached ? 'erreicht' : `${pct} %`}`, W - M, y + 26, { weight: 500, px: 24, color: m.muted, align: 'right' });
  const barY = y + 44;
  const barH = 34;
  ctx.fillStyle = m.paper;
  ctx.fillRect(M, barY, CW, barH);
  ctx.fillStyle = YELLOW;
  ctx.fillRect(M, barY, CW * (pct / 100), barH);
  ctx.strokeStyle = m.ink;
  ctx.lineWidth = 3;
  ctx.strokeRect(M + 1.5, barY + 1.5, CW - 3, barH - 3);
  return 90;
}

function drawMonthly(ctx, m, model, y) {
  const pts = model.monthly;
  if (!pts.length) return 0;
  text(ctx, 'Bücher pro Monat', M, y + 26, { weight: 600, px: 24, color: m.ink, upper: true, spacing: 2 });
  text(ctx, `${nf0.format(model.monthlyTotal)} Bücher`, W - M, y + 26, { weight: 500, px: 24, color: m.muted, align: 'right' });
  const top = y + 56;
  const baseline = y + 152;
  const plotH = baseline - top - 28;
  const max = Math.max(1, ...pts.map((p) => p.books));
  const slot = CW / pts.length;
  const barW = Math.min(44, slot * 0.56);
  pts.forEach((p, i) => {
    const cx = M + slot * i + slot / 2;
    const h = (p.books / max) * plotH;
    if (p.books > 0) {
      ctx.fillStyle = RED;
      ctx.fillRect(cx - barW / 2, baseline - h, barW, h);
      text(ctx, nf0.format(p.books), cx, baseline - h - 8, { weight: 600, px: 20, color: m.ink, align: 'center' });
    }
    text(ctx, p.label, cx, baseline + 28, { weight: 500, px: 20, color: m.muted, align: 'center' });
  });
  ctx.fillStyle = m.ink;
  ctx.fillRect(M, baseline, CW, 2);
  return 184;
}

function drawHeatmap(ctx, m, model, y) {
  const cols = model.heat;
  if (!cols) return 0;
  text(ctx, 'Lesetage im Jahr', M, y + 26, { weight: 600, px: 24, color: m.ink, upper: true, spacing: 2 });
  text(ctx, `${nf0.format(model.activeDays || 0)} aktive Tage`, W - M, y + 26, { weight: 500, px: 24, color: m.muted, align: 'right' });
  const gridTop = y + 44;
  const cell = 13;
  const rowStep = 16;
  const colStep = cols.length > 1 ? (CW - cell) / (cols.length - 1) : cell;
  const levelColor = (lvl) => (lvl === 0 ? m.empty : mixAlpha(BLUE, [0, 0.3, 0.55, 0.8, 1][lvl]));
  cols.forEach((col, ci) => {
    col.forEach((c, ri) => {
      if (!c) return;
      ctx.fillStyle = levelColor(c.level);
      ctx.fillRect(M + ci * colStep, gridTop + ri * rowStep, cell, cell);
    });
  });
  return gridTop + 7 * rowStep - y + 8;
}

function drawGenresAndBest(ctx, m, model, y) {
  const hasGenres = model.genres.length > 0;
  const hasBest = !!model.bestBook;
  if (!hasGenres && !hasBest) return 0;
  const leftW = hasBest ? 520 : CW;
  const rightX = M + leftW + 40;
  const rightW = W - M - rightX;
  if (hasGenres) {
    text(ctx, 'Top-Genres', M, y + 24, { weight: 600, px: 20, color: m.muted, upper: true, spacing: 2 });
    model.genres.forEach((g, i) => {
      const ry = y + 54 + i * 32;
      text(ctx, g.name, M, ry, { weight: 600, px: 28, color: m.ink, maxW: leftW - 170 });
      text(ctx, `${nf0.format(g.books)} ${g.books === 1 ? 'Buch' : 'Bücher'}`, M + leftW, ry, { weight: 500, px: 22, color: m.muted, align: 'right' });
    });
  }
  if (hasBest) {
    const b = model.bestBook;
    text(ctx, 'Bestbewertet', rightX, y + 24, { weight: 600, px: 20, color: m.muted, upper: true, spacing: 2 });
    text(ctx, b.title, rightX, y + 68, { weight: 400, px: 34, family: SERIF, color: m.ink, maxW: rightW });
    if (b.author) text(ctx, b.author, rightX, y + 104, { weight: 400, px: 22, color: m.muted, maxW: rightW });
    text(ctx, `${nf1.format(b.stars)} ★`, W - M, y + 27, { weight: 800, px: 32, family: DISPLAY, color: m.ink, align: 'right' });
  }
  return 124;
}

function drawFooter(ctx, m) {
  rule(ctx, H - 88, m.ink);
  drawBMark(ctx, M, H - 70, 30, m.ink);
  text(ctx, 'Bibliothek', M + 42, H - 48, { weight: 800, px: 26, family: DISPLAY, color: m.ink });
  text(ctx, `Stand ${new Date().toLocaleDateString('de-DE')}`, W - M, H - 48, { weight: 500, px: 20, color: m.muted, align: 'right' });
}

/** Zeichnet die komplette Grafik auf ein neues Canvas. */
export function drawStatsCanvas(model) {
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  const m = readTheme();
  ctx.fillStyle = m.paper;
  ctx.fillRect(0, 0, W, H);

  let y = drawHeader(ctx, m, model);
  y += 32;
  const blocks = [drawTiles, drawGoal, drawMonthly, drawHeatmap, drawGenresAndBest];
  for (const block of blocks) {
    const h = block(ctx, m, model, y);
    if (h > 0) y += h + 28;
  }
  if (!model.monthlyTotal) {
    text(ctx, 'Noch keine abgeschlossenen Bücher in diesem Zeitraum.', M, Math.max(y + 40, 560), { weight: 400, px: 30, family: SERIF, color: m.muted, maxW: CW });
  }
  drawFooter(ctx, m);
  return canvas;
}

export function canvasToBlob(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('PNG konnte nicht erstellt werden'))), 'image/png');
  });
}

export function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/**
 * Erstellt das PNG und teilt es (Handy, wenn möglich) oder lädt es herunter.
 * Gibt 'shared', 'downloaded' oder 'aborted' zurück. Abbruch des Teilens ist kein Fehler.
 */
export async function exportStatsPng({ data, activity, year, displayName }) {
  await loadFonts();
  const model = buildModel({ data, activity, year, displayName });
  const canvas = drawStatsCanvas(model);
  const blob = await canvasToBlob(canvas);
  const name = `lesestatistik-${model.year}.png`;
  const file = new File([blob], name, { type: 'image/png' });

  // Teilen nur auf Touch-Geräten, am Rechner immer als Datei speichern.
  if (window.matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: `Lesestatistik ${model.year}` });
      return 'shared';
    } catch (err) {
      if (err?.name === 'AbortError') return 'aborted';
    }
  }
  downloadBlob(blob, name);
  return 'downloaded';
}
