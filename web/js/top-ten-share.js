// Top 10 des Jahres als Bild zum Teilen: Platz 1 groß, die anderen kleiner, darunter alle Titel.
// Aufbau wie in Movies, Schriften und Farben kommen aus stats-export.js.

import { $, html, render } from '/kit/js/dom.js';
import { api } from './api.js';
import { openModal, toast } from './ui.js';
import {
  BLUE, ON_TILE, ON_YELLOW, RED, SANS, SERIF, YELLOW,
  canvasToBlob, downloadBlob, loadFonts, readTheme, setFont, text,
} from './stats-export.js';
import { loadImage, wrapLines } from './year-review.js';

const [WIDTH, HEIGHT, MARGIN, GAP] = [1080, 1920, 80, 20]; // Hochformat wie ein Handy
const INNER = WIDTH - 2 * MARGIN;
const TOP = 340;
const BIG = 670; // Höhe von Platz 1. Daneben passen genau vier kleine Cover.
const LIST = { y: 1376, row: 96 };
const COLORS = [RED, YELLOW, BLUE];

/** Zehn Plätze: 1 groß links, 2 bis 5 daneben, 6 bis 10 in einer Reihe darunter. */
function places() {
  const small = (BIG - GAP) / 2;
  const [width, narrow] = [(BIG * 2) / 3, (small * 2) / 3];
  const left = MARGIN + width + GAP;
  const row = (INNER - 4 * GAP) / 5;
  return [
    { x: MARGIN, y: TOP, w: width, h: BIG },
    ...[0, 1, 2, 3].map((i) => ({ x: left + (i % 2) * (narrow + GAP), y: TOP + Math.floor(i / 2) * (small + GAP), w: narrow, h: small })),
    ...[0, 1, 2, 3, 4].map((i) => ({ x: MARGIN + i * (row + GAP), y: TOP + BIG + GAP, w: row, h: row * 1.5 })),
  ];
}

/** Füllt die Fläche und schneidet Überstehendes ab. Ohne Bild steht der Titel auf einer Farbfläche. */
function drawCover(ctx, img, book, i, { x, y, w, h }) {
  if (img) {
    const scale = Math.max(w / img.naturalWidth, h / img.naturalHeight);
    const [sw, sh] = [w / scale, h / scale];
    ctx.drawImage(img, (img.naturalWidth - sw) / 2, (img.naturalHeight - sh) / 2, sw, sh, x, y, w, h);
    return;
  }
  const color = COLORS[i % 3];
  ctx.fillStyle = color;
  ctx.fillRect(x, y, w, h);
  const px = Math.round(w / 8);
  const pad = Math.round(w / 12);
  setFont(ctx, 400, px, SERIF);
  ctx.textAlign = 'left';
  ctx.fillStyle = color === YELLOW ? ON_YELLOW : ON_TILE;
  wrapLines(ctx, book.title, w - 2 * pad, 5).forEach((line, n) => ctx.fillText(line, x + pad, y + h * 0.42 + n * px * 1.15));
}

/** Freie Plätze füllt eine Bauhaus-Form, damit auch wenige Bücher ein ganzes Bild ergeben. */
function drawShape(ctx, i, { x, y, w, h }) {
  const size = Math.min(w, h);
  const [cx, cy] = [x + w / 2, y + h / 2];
  ctx.fillStyle = COLORS[i % 3];
  ctx.beginPath();
  if (i % 3 === 0) ctx.arc(cx, cy, size / 2, 0, 2 * Math.PI);
  else if (i % 3 === 1) ctx.rect(cx - size / 2, cy - size / 2, size, size);
  else { ctx.moveTo(cx - size / 2, cy + size / 2); ctx.arc(cx - size / 2, cy + size / 2, size, -Math.PI / 2, 0); }
  ctx.fill();
}

async function drawTopTen(books, year) {
  const [covers] = await Promise.all([
    Promise.all(books.map((b) => (b.has_cover ? loadImage(api.coverUrl(b, false)) : null))),
    loadFonts(),
  ]);
  const canvas = Object.assign(document.createElement('canvas'), { width: WIDTH, height: HEIGHT, className: 'top-image' });
  const ctx = canvas.getContext('2d');
  const m = readTheme();
  ctx.fillStyle = m.paper;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  text(ctx, 'Meine Top 10', MARGIN, 126, { weight: 600, px: 44, color: m.ink });
  text(ctx, `Bücher ${year}`, MARGIN - 6, 270, { px: 156, family: SERIF, color: m.ink });

  places().forEach((place, i) => {
    if (!books[i]) { drawShape(ctx, i, place); return; }
    drawCover(ctx, covers[i], books[i], i, place);
    const size = i ? 52 : 96;
    ctx.fillStyle = m.ink;
    ctx.fillRect(place.x, place.y, size, size);
    text(ctx, String(i + 1), place.x + size / 2, place.y + size * 0.71, { weight: 600, px: size * 0.6, color: m.paper, align: 'center' });
  });

  const column = (INNER - 2 * GAP) / 2;
  books.forEach((book, i) => {
    const [x, y] = [MARGIN + Math.floor(i / 5) * (column + 2 * GAP), LIST.y + (i % 5) * LIST.row];
    text(ctx, String(i + 1), x, y, { weight: 600, px: 34, color: m.muted });
    setFont(ctx, 600, 34, SANS);
    ctx.fillStyle = m.ink;
    wrapLines(ctx, book.title, column - 60, 2).forEach((line, n) => ctx.fillText(line, x + 60, y + n * 40));
  });
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', `Meine Top 10 Bücher ${year}: ${books.map((b) => b.title).join(', ')}.`);
  return canvas;
}

export async function shareTopTen(books, year) {
  let host;
  openModal('Teilen', (body) => {
    render(body, html`<div class="stack"><div data-image><p class="meta-label" role="status">Erstelle Bild …</p></div>
      <div class="form-actions"><button type="button" class="btn btn--primary" data-save disabled>Bild speichern</button></div></div>`);
    host = body.firstElementChild;
  });
  const canvas = await drawTopTen(books, year);
  // Die Datei ist vorab fertig, denn das Teilen-Menü öffnet sich nur unmittelbar nach dem Tippen.
  const blob = await canvasToBlob(canvas);
  if (!host.isConnected) return;
  const name = `top-10-buecher-${year}.png`;
  const file = new File([blob], name, { type: 'image/png' });
  // Teilen nur auf Touch-Geräten, am Rechner immer als Datei speichern (wie bei der Statistik).
  const native = window.matchMedia('(pointer: coarse)').matches && Boolean(navigator.canShare?.({ files: [file] }));
  $('[data-image]', host).replaceChildren(canvas);
  const btn = $('[data-save]', host);
  btn.textContent = native ? 'Teilen' : 'Bild speichern';
  btn.disabled = false;
  btn.addEventListener('click', async () => {
    if (!native) { downloadBlob(blob, name); return; }
    try {
      await navigator.share({ files: [file] });
    } catch (err) {
      if (err?.name !== 'AbortError') toast('Teilen hat nicht geklappt.', 'error');
    }
  });
}
