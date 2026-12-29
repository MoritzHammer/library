// Jahresrückblick als Bilderserie (1080 x 1350, je Bild eigene Komposition). Die Zeichenhelfer kommen
// aus stats-export.js, die Daten aus den vorhandenen Statistik- und Aktivitätsantworten. Ein Bild ohne
// echte Daten entfällt; nichts wird erfunden. Wird aus stats.js per dynamischem import() geladen.

import { html, render } from '/kit/js/dom.js';
import { api } from './api.js';
import { goalProgress } from './goals.js';
import { openModal, registerModalBeforeClose } from './ui.js';
import {
  W, H, M, CW, DISPLAY, SERIF, YELLOW, BLUE, RED, ON_TILE, ON_YELLOW, nf0,
  readTheme, loadFonts, text, setFont, ellipsize, fitPx, drawGridMark, drawBMark, rule,
  canvasToBlob, downloadBlob,
} from './stats-export.js';

const MONTHS = ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'];
const MONTHS_LONG = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
const COVER_TIMEOUT_MS = 6000;

const plural = (n, one, many) => (n === 1 ? one : many);
const fmtStars = (rating) => `${String(Math.round((rating / 2) * 10) / 10).replace('.', ',')} ★`;

/** Wandelt Statistik- und Aktivitätsantwort in das Modell. Fehlende Werte werden leer gelassen. */
export function buildYearModel({ data, activity, year, displayName = '' }) {
  const y = Number(year);
  const totals = data?.totals || {};
  const books = Number(totals.period_books_read) || 0;
  const pages = Number(totals.period_pages_read) || 0;
  const prefix = `${y}-`;
  const minutes = (activity?.daily || [])
    .filter((d) => String(d.date || '').startsWith(prefix))
    .reduce((sum, d) => sum + (Number(d.minutes) || 0), 0);
  const streak = Number(activity?.longest_streak) || 0;

  const monthly = Array.from({ length: 12 }, (_, i) => {
    const key = `${y}-${String(i + 1).padStart(2, '0')}`;
    const point = (data?.monthly || []).find((p) => p.month === key);
    return { label: MONTHS[i], long: MONTHS_LONG[i], books: Number(point?.books) || 0 };
  });
  const bestMonth = monthly.reduce((best, m) => (m.books > best.books ? m : best), monthly[0]);

  const rated = (data?.recent_finished || [])
    .filter((b) => (Number(b.rating) || 0) > 0)
    .sort((a, b) => (b.rating - a.rating) || String(a.title).localeCompare(b.title, 'de'))
    .slice(0, 3);

  const authors = (data?.authors || []).slice(0, 3).map((a) => ({ name: a.name, count: Number(a.books) || 0 }));
  const genres = (data?.genres || []).slice(0, 3).map((g) => ({ name: g.name, count: Number(g.books) || 0 }));

  const extremes = [
    totals.longest_book && { label: 'Längstes Buch', title: totals.longest_book.title, value: nf0.format(totals.longest_book.value), unit: 'Seiten' },
    totals.shortest_book && { label: 'Kürzestes Buch', title: totals.shortest_book.title, value: nf0.format(totals.shortest_book.value), unit: 'Seiten' },
    totals.fastest_read && { label: 'Am schnellsten gelesen', title: totals.fastest_read.title, value: nf0.format(totals.fastest_read.value), unit: plural(totals.fastest_read.value, 'Tag', 'Tage') },
  ].filter(Boolean).filter((e) => e.title);

  const gp = goalProgress(data, y);
  let goal = null;
  if (gp.targetBooks > 0) goal = { cur: gp.booksRead, target: gp.targetBooks, unit: 'Büchern' };
  else if (gp.targetPages > 0) goal = { cur: gp.pagesRead, target: gp.targetPages, unit: 'Seiten' };

  return { year: y, books, pages, minutes, streak, monthly, bestMonth, rated, authors, genres, extremes, goal, displayName };
}

/** Bildfolge in Reihenfolge. Jede Folie hat Titel (Bildbeschreibung) und Zeichnung. */
export function buildSlides(model) {
  const slides = [{ title: `Titel ${model.year}`, draw: drawTitle }];
  const numbers = [{ value: model.pages, label: 'Seiten gelesen', bg: BLUE, fg: ON_TILE }];
  if (model.minutes > 0) numbers.push({ value: model.minutes, label: 'Minuten gelesen', bg: YELLOW, fg: ON_YELLOW });
  if (model.streak > 0) numbers.push({ value: model.streak, label: `${plural(model.streak, 'Tag', 'Tage')} in Folge (Rekord)`, bg: RED, fg: ON_TILE });
  slides.push({ title: 'Zahlen', draw: drawNumbers, numbers });
  slides.push({ title: 'Bücher pro Monat', draw: drawMonths });
  if (model.rated.length) slides.push({ title: 'Bestbewertete Bücher', draw: drawBest });
  if (model.authors.length || model.genres.length) slides.push({ title: 'Autoren und Genres', draw: drawPeople });
  if (model.extremes.length) slides.push({ title: 'Rekorde', draw: drawRecords });
  slides.push({ title: 'Abschluss', draw: drawClosing });
  return slides;
}

// ─── Zeichenhelfer dieser Datei ───

/** Bricht Text in höchstens `maxLines` Zeilen um; überzählige Wörter landen gekürzt in der letzten Zeile. Schrift muss vorher gesetzt sein. */
export function wrapLines(ctx, str, maxW, maxLines) {
  const words = String(str).split(/\s+/).filter(Boolean);
  const lines = [];
  let cur = '';
  for (const w of words) {
    const test = cur ? `${cur} ${w}` : w;
    if (ctx.measureText(test).width <= maxW) {
      cur = test;
    } else {
      if (cur) lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  if (lines.length <= maxLines) return lines.map((l) => ellipsize(ctx, l, maxW));
  const head = lines.slice(0, maxLines - 1).map((l) => ellipsize(ctx, l, maxW));
  return [...head, ellipsize(ctx, lines.slice(maxLines - 1).join(' '), maxW)];
}

/** Bild ins Feld zuschneiden (wie object-fit: cover). Fehlt das Bild, steht eine Farbfläche mit dem Titel. */
function drawCoverOrFallback(ctx, img, x, y, w, h, fallbackColor, title, m) {
  if (img) {
    const scale = Math.max(w / img.naturalWidth, h / img.naturalHeight);
    const sw = w / scale;
    const sh = h / scale;
    ctx.drawImage(img, (img.naturalWidth - sw) / 2, (img.naturalHeight - sh) / 2, sw, sh, x, y, w, h);
    return;
  }
  ctx.fillStyle = fallbackColor;
  ctx.fillRect(x, y, w, h);
  setFont(ctx, 400, 34, SERIF);
  const lines = wrapLines(ctx, title, w - 40, 5);
  ctx.fillStyle = fallbackColor === YELLOW ? '#111111' : '#FFFFFF';
  lines.forEach((line, i) => ctx.fillText(line, x + 20, y + 60 + i * 42));
  ctx.strokeStyle = m.ink;
  ctx.lineWidth = 3;
  ctx.strokeRect(x + 1.5, y + 1.5, w - 3, h - 3);
}

export function loadImage(url) {
  return new Promise((resolve) => {
    const img = new Image();
    const timer = setTimeout(() => resolve(null), COVER_TIMEOUT_MS);
    img.onload = () => { clearTimeout(timer); resolve(img); };
    img.onerror = () => { clearTimeout(timer); resolve(null); };
    img.src = url;
  });
}

// ─── Folien ───

function drawTitle(ctx, m, model) {
  drawGridMark(ctx, M, 80, 200, m.ink);
  text(ctx, 'Mein Jahr in Büchern', W - M, 150, { weight: 600, px: 30, color: m.muted, align: 'right', upper: true, spacing: 3 });
  if (model.displayName) {
    text(ctx, model.displayName, W - M, 214, { weight: 400, px: 44, family: SERIF, color: m.ink, align: 'right', maxW: 520 });
  }
  const yearText = String(model.year);
  const px = fitPx(ctx, yearText, 900, DISPLAY, CW, 400, 200);
  text(ctx, yearText, M - 6, 690, { weight: 900, px, family: DISPLAY, color: m.ink });

  ctx.fillStyle = RED;
  ctx.fillRect(0, 790, W, 390);
  const count = nf0.format(model.books);
  const countPx = fitPx(ctx, count, 900, DISPLAY, CW, 250, 160);
  text(ctx, count, M - 4, 1040, { weight: 900, px: countPx, family: DISPLAY, color: ON_TILE });
  text(ctx, plural(model.books, 'gelesenes Buch', 'gelesene Bücher'), M, 1122, { weight: 600, px: 44, color: ON_TILE, upper: true, spacing: 3 });
}

function drawNumbers(ctx, m, model, slide) {
  text(ctx, 'Zahlen', M, 170, { weight: 900, px: 120, family: DISPLAY, color: m.ink, upper: true });
  rule(ctx, 200, m.ink);
  const top = 250;
  const gap = 24;
  const bottom = H - 130;
  const n = slide.numbers.length;
  const bh = (bottom - top - gap * (n - 1)) / n;
  slide.numbers.forEach((item, i) => {
    const y = top + i * (bh + gap);
    ctx.fillStyle = item.bg;
    ctx.fillRect(M, y, CW, bh);
    const numText = nf0.format(item.value);
    const px = fitPx(ctx, numText, 900, DISPLAY, CW - 64, Math.min(300, bh * 0.6), 100);
    text(ctx, numText, M + 32, y + bh * 0.61, { weight: 900, px, family: DISPLAY, color: item.fg });
    text(ctx, item.label, M + 32, y + bh - 36, { weight: 600, px: 34, color: item.fg, upper: true, spacing: 2, maxW: CW - 64 });
  });
}

function drawMonths(ctx, m, model) {
  text(ctx, 'Monate', M, 170, { weight: 900, px: 120, family: DISPLAY, color: m.ink, upper: true });
  rule(ctx, 200, m.ink);
  const best = model.bestMonth;
  const summary = best.books > 0
    ? `${nf0.format(model.books)} ${plural(model.books, 'Buch', 'Bücher')}, am meisten im ${best.long} (${nf0.format(best.books)})`
    : `${nf0.format(model.books)} ${plural(model.books, 'Buch', 'Bücher')} im Jahr`;
  text(ctx, summary, M, 262, { weight: 400, px: 36, family: SERIF, color: m.ink, maxW: CW });

  const base = 1110;
  const top = 360;
  const maxH = base - top;
  const max = Math.max(1, ...model.monthly.map((p) => p.books));
  const slot = CW / 12;
  const barW = Math.min(52, slot * 0.62);
  model.monthly.forEach((p, i) => {
    const cx = M + slot * i + slot / 2;
    const h = (p.books / max) * (maxH - 60);
    if (p.books > 0) {
      ctx.fillStyle = p === best ? BLUE : RED;
      ctx.fillRect(cx - barW / 2, base - h, barW, h);
      text(ctx, nf0.format(p.books), cx, base - h - 14, { weight: 700, px: 30, color: m.ink, align: 'center' });
    } else {
      ctx.fillStyle = m.muted;
      ctx.fillRect(cx - barW / 2, base - 4, barW, 4);
    }
    text(ctx, p.label, cx, base + 50, { weight: 500, px: 28, color: m.muted, align: 'center' });
  });
  ctx.fillStyle = m.ink;
  ctx.fillRect(M, base, CW, 3);
}

function drawBest(ctx, m, model, _slide, imgs) {
  text(ctx, 'Bestbewertet', M, 170, { weight: 900, px: 120, family: DISPLAY, color: m.ink, upper: true });
  rule(ctx, 200, m.ink);
  text(ctx, 'Deine höchsten Bewertungen', M, 262, { weight: 400, px: 36, family: SERIF, color: m.ink, maxW: CW });
  const list = model.rated;
  const n = list.length;
  const gap = 40;
  const colW = (CW - gap * (n - 1)) / n;
  const coverH = Math.min(560, colW * 1.5);
  const coverW = coverH / 1.5;
  const groupW = coverW * n + gap * (n - 1);
  const startX = M + (CW - groupW) / 2;
  const groupH = coverH + 58 + 2 * 42 + 44 + 54 + 60;
  const y = Math.round(260 + (H - 130 - 260 - groupH) / 2);
  const palette = [RED, BLUE, YELLOW];
  list.forEach((b, i) => {
    const x = startX + i * (coverW + gap);
    drawCoverOrFallback(ctx, imgs.get(b.id), x, y, coverW, coverH, palette[i % 3], b.title, m);
    let ty = y + coverH + 58;
    setFont(ctx, 400, 34, SERIF);
    const lines = wrapLines(ctx, b.title, coverW, 2);
    lines.forEach((line, k) => text(ctx, line, x, ty + k * 42, { weight: 400, px: 34, family: SERIF, color: m.ink }));
    ty += (lines.length - 1) * 42 + 44;
    if (b.authors?.length) text(ctx, b.authors.join(', '), x, ty, { weight: 400, px: 28, color: m.muted, maxW: coverW });
    text(ctx, fmtStars(b.rating), x, ty + 60, { weight: 700, px: 52, family: DISPLAY, color: m.ink });
  });
}

function drawPeople(ctx, m, model) {
  const fit = fitPx(ctx, 'AUTOREN & GENRES', 900, DISPLAY, CW, 120, 80);
  text(ctx, 'Autoren & Genres', M, 170, { weight: 900, px: fit, family: DISPLAY, color: m.ink, upper: true });
  rule(ctx, 200, m.ink);
  const columns = [
    model.authors.length && { title: 'Meistgelesen', rows: model.authors, color: BLUE },
    model.genres.length && { title: 'Genres', rows: model.genres, color: RED },
  ].filter(Boolean);
  const colGap = 60;
  const colW = columns.length > 1 ? (CW - colGap) / 2 : CW;
  columns.forEach((col, ci) => {
    const x = M + ci * (colW + colGap);
    text(ctx, col.title, x, 262, { weight: 600, px: 30, color: m.muted, upper: true, spacing: 2, maxW: colW });
    const max = Math.max(1, ...col.rows.map((r) => r.count));
    col.rows.forEach((row, i) => {
      const y = 380 + i * 290;
      text(ctx, row.name, x, y, { weight: 600, px: 40, color: m.ink, maxW: colW - 160 });
      text(ctx, `${nf0.format(row.count)} ${plural(row.count, 'Buch', 'Bücher')}`, x + colW, y, { weight: 500, px: 30, color: m.muted, align: 'right' });
      ctx.fillStyle = m.empty;
      ctx.fillRect(x, y + 34, colW, 26);
      ctx.fillStyle = col.color;
      ctx.fillRect(x, y + 34, colW * (row.count / max), 26);
    });
  });
}

function drawRecords(ctx, m, model) {
  text(ctx, 'Rekorde', M, 170, { weight: 900, px: 120, family: DISPLAY, color: m.ink, upper: true });
  rule(ctx, 200, m.ink);
  const palette = [{ bg: RED, fg: ON_TILE }, { bg: BLUE, fg: ON_TILE }, { bg: YELLOW, fg: ON_YELLOW }];
  model.extremes.forEach((e, i) => {
    const y = 250 + i * 310;
    const c = palette[i % 3];
    ctx.fillStyle = c.bg;
    ctx.fillRect(M, y, CW, 280);
    text(ctx, e.label, M + 36, y + 62, { weight: 600, px: 30, color: c.fg, upper: true, spacing: 2, maxW: CW - 72 });
    setFont(ctx, 400, 50, SERIF);
    const lines = wrapLines(ctx, e.title, CW - 72 - 320, 2);
    lines.forEach((line, k) => text(ctx, line, M + 36, y + 135 + k * 56, { weight: 400, px: 50, family: SERIF, color: c.fg }));
    const valuePx = fitPx(ctx, e.value, 900, DISPLAY, 260, 150, 90);
    text(ctx, e.value, M + CW - 36, y + 170, { weight: 900, px: valuePx, family: DISPLAY, color: c.fg, align: 'right' });
    text(ctx, e.unit, M + CW - 36, y + 222, { weight: 600, px: 30, color: c.fg, align: 'right' });
  });
}

function drawClosing(ctx, m, model) {
  ctx.fillStyle = YELLOW;
  ctx.fillRect(0, 0, W, 780);
  text(ctx, model.goal ? 'Jahresziel' : 'Abschluss', M, 170, { weight: 900, px: 120, family: DISPLAY, color: ON_YELLOW, upper: true });
  if (model.goal) {
    const g = model.goal;
    const pct = Math.min(100, Math.round((g.cur / g.target) * 100));
    const reached = g.cur >= g.target;
    const big = nf0.format(g.cur);
    const px = fitPx(ctx, big, 900, DISPLAY, CW, 300, 160);
    text(ctx, big, M - 4, 470, { weight: 900, px, family: DISPLAY, color: ON_YELLOW });
    text(ctx, `von ${nf0.format(g.target)} ${g.unit}`, M, 550, { weight: 400, px: 52, family: SERIF, color: ON_YELLOW, maxW: CW });
    text(ctx, reached ? 'Ziel erreicht' : `${pct} % erreicht`, M, 630, { weight: 700, px: 40, color: ON_YELLOW, upper: true, spacing: 2 });
    ctx.fillStyle = ON_YELLOW;
    ctx.fillRect(M, 670, CW, 60);
    ctx.fillStyle = RED;
    ctx.fillRect(M + 3, 673, Math.max(0, (CW - 6) * (pct / 100)), 54);
    ctx.fillStyle = ON_YELLOW;
    ctx.fillRect(M, 670, CW, 4);
  } else {
    text(ctx, 'Kein Jahresziel gesetzt.', M, 470, { weight: 400, px: 52, family: SERIF, color: ON_YELLOW, maxW: CW });
  }
  const summary = `${nf0.format(model.books)} ${plural(model.books, 'Buch', 'Bücher')} · ${nf0.format(model.pages)} Seiten`;
  const px = fitPx(ctx, summary, 900, DISPLAY, CW, 120, 80);
  text(ctx, summary, M, 1000, { weight: 900, px, family: DISPLAY, color: m.ink, upper: true });
  text(ctx, 'Danke fürs Lesen.', M, 1080, { weight: 400, px: 56, family: SERIF, color: m.ink });
}

function footer(ctx, m, model) {
  rule(ctx, H - 96, m.ink);
  drawBMark(ctx, M, H - 62, 30, m.ink);
  text(ctx, 'Bibliothek', M + 42, H - 48, { weight: 800, px: 30, family: DISPLAY, color: m.ink });
  text(ctx, `Rückblick ${model.year}`, W - M, H - 48, { weight: 500, px: 28, color: m.muted, align: 'right' });
}

/** Zeichnet eine Folie auf ein neues Canvas. `imgs` enthält geladene Cover (Buch-ID -> Image). */
export function drawSlide(slide, model, imgs = new Map()) {
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  const m = readTheme();
  ctx.fillStyle = m.paper;
  ctx.fillRect(0, 0, W, H);
  slide.draw(ctx, m, model, slide, imgs);
  footer(ctx, m, model);
  return canvas;
}

// ─── Dialog ───

const emptyHtml = (text) => html`<div class="yr-empty"><p class="body-copy">${text}</p></div>`;

/** Öffnet den Jahresrückblick für das gewählte Jahr. */
export function openYearReview({ data, activity, year, displayName = '' }) {
  openModal(year && year !== 'all' ? `Jahresrückblick ${year}` : 'Jahresrückblick', (body) => {
    if (!year || year === 'all') {
      render(body, html`${emptyHtml('Wähle oben ein Jahr, dann entsteht der Rückblick.')}`);
      return;
    }
    render(body, html`<div class="yr" data-yr><p class="meta-label" role="status">Erstelle Bilder …</p></div>`);
    const root = body.querySelector('[data-yr]');
    renderReview(root, { data, activity, year, displayName }).catch(() => {
      render(root, html`<p class="alert-box" role="alert">Der Rückblick konnte nicht erstellt werden.</p>`);
    });
  }, { wide: true });
}

async function renderReview(root, { data, activity, year, displayName }) {
  await loadFonts();
  const model = buildYearModel({ data, activity, year, displayName });
  if (model.books < 1) {
    render(root, html`${emptyHtml(`Noch keine gelesenen Bücher in ${model.year}. Sobald du ein Buch beendest, entsteht hier dein Rückblick.`)}`);
    return;
  }
  const slides = buildSlides(model);

  const imgs = new Map();
  const rated = model.rated.filter((b) => b.has_cover);
  await Promise.all(rated.map(async (b) => {
    const img = await loadImage(api.coverUrl(b, false));
    if (img) imgs.set(b.id, img);
  }));

  const blobs = [];
  for (const slide of slides) {
    blobs.push(await canvasToBlob(drawSlide(slide, model, imgs)));
  }
  const urls = blobs.map((b) => URL.createObjectURL(b));
  const names = blobs.map((_, i) => `jahresrueckblick-${model.year}-${i + 1}.png`);
  registerModalBeforeClose(() => urls.forEach((u) => URL.revokeObjectURL(u)));

  const firstFile = new File([blobs[0]], names[0], { type: 'image/png' });
  const canShareFiles = typeof navigator.canShare === 'function' && navigator.canShare({ files: [firstFile] });
  const total = blobs.length;

  render(root, html`
    <div class="yr-viewer" data-yr-viewer tabindex="0" role="region" aria-roledescription="Karussell" aria-label="Jahresrückblick, mit Pfeiltasten oder Wischen durchblättern">
      <div class="yr-track" data-yr-track>
        ${urls.map((u, i) => html`<figure class="yr-slide"><img src="${u}" alt="Bild ${i + 1} von ${total}: ${slides[i].title}" /></figure>`)}
      </div>
    </div>
    <div class="yr-nav">
      <button type="button" class="btn btn--outline yr-step" data-yr-prev aria-label="Vorheriges Bild"><span aria-hidden="true">←</span></button>
      <span class="meta-label yr-pos" data-yr-pos aria-live="polite">1 von ${total}</span>
      <button type="button" class="btn btn--outline yr-step" data-yr-next aria-label="Nächstes Bild"><span aria-hidden="true">→</span></button>
    </div>
    <div class="yr-actions">
      <button type="button" class="btn btn--primary" data-yr-save>Speichern</button>
      ${canShareFiles ? html`<button type="button" class="btn btn--outline" data-yr-share>Teilen</button>` : ''}
      <button type="button" class="btn btn--outline" data-yr-all>Alle speichern</button>
    </div>
    <p class="meta-label yr-status" data-yr-status role="status"></p>`);

  const track = root.querySelector('[data-yr-track]');
  const pos = root.querySelector('[data-yr-pos]');
  const status = root.querySelector('[data-yr-status]');
  const current = () => Math.min(total - 1, Math.max(0, Math.round(track.scrollLeft / (track.clientWidth || 1))));
  const goTo = (i) => {
    const idx = Math.min(total - 1, Math.max(0, i));
    track.scrollTo({ left: idx * track.clientWidth, behavior: 'smooth' });
  };
  track.addEventListener('scroll', () => { pos.textContent = `${current() + 1} von ${total}`; }, { passive: true });
  root.querySelector('[data-yr-prev]').addEventListener('click', () => goTo(current() - 1));
  root.querySelector('[data-yr-next]').addEventListener('click', () => goTo(current() + 1));
  root.querySelector('[data-yr-viewer]').addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft') { e.preventDefault(); goTo(current() - 1); }
    if (e.key === 'ArrowRight') { e.preventDefault(); goTo(current() + 1); }
  });
  root.querySelector('[data-yr-save]').addEventListener('click', () => {
    downloadBlob(blobs[current()], names[current()]);
    status.textContent = 'Bild gespeichert.';
  });
  root.querySelector('[data-yr-share]')?.addEventListener('click', async () => {
    const i = current();
    const file = new File([blobs[i]], names[i], { type: 'image/png' });
    try {
      await navigator.share({ files: [file], title: `Jahresrückblick ${model.year}` });
    } catch (err) {
      if (err?.name !== 'AbortError') status.textContent = 'Teilen hat nicht geklappt. Bitte speichern.';
    }
  });
  root.querySelector('[data-yr-all]').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    for (let i = 0; i < total; i += 1) {
      downloadBlob(blobs[i], names[i]);
      await new Promise((r) => setTimeout(r, 400));
    }
    btn.disabled = false;
    status.textContent = `${total} Bilder gespeichert.`;
  });
}
