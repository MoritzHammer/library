// Formen aus Quadrat, Kreis und Viertelkreis: für fehlende Bilder und leere Seiten, sonst nirgends.
// Derselbe Text ergibt immer dasselbe Bild, ohne Speicher und ohne Netz.
import { html } from './dom.js';

const COLORS = ['red', 'yellow', 'blue', 'ink'];
const CORNERS = ['M0 0h24A24 24 0 0 1 0 24z', 'M24 0v24A24 24 0 0 1 0 0z', 'M24 24H0A24 24 0 0 1 24 0z', 'M0 24V0A24 24 0 0 1 24 24z'];
const DRAW = [
  ...CORNERS.map((d) => (color) => html`<path class="shape--${color}" d="${d}"/>`),
  (color) => html`<circle class="shape--${color}" cx="12" cy="12" r="12"/>`,
  (color) => html`<circle class="shape--${color}" cx="12" cy="12" r="12"/>`,
  (color) => html`<path class="shape--${color}" d="M0 0h24v24H0z"/>`,
];

/** Folge fester Zufallszahlen aus einem Text (FNV-1a, dann xorshift). */
function numbers(seed) {
  let n = 2166136261;
  for (const c of String(seed)) n = Math.imul(n ^ c.codePointAt(0), 16777619);
  n ||= 1;
  return (max) => { n ^= n << 13; n ^= n >>> 17; n ^= n << 5; return (n >>> 0) % max; };
}

/** Raster aus Formen als SVG. Nachbarn haben nie dieselbe Farbe. Für Vorleser unsichtbar. */
export function shapes(seed, { cols = 2, rows = 2 } = {}) {
  const pick = numbers(seed);
  const used = [];
  const tiles = Array.from({ length: cols * rows }, (_, i) => {
    const free = COLORS.filter((c) => c !== (i % cols ? used[i - 1] : null) && c !== used[i - cols]);
    used.push(free[pick(free.length)]);
    return html`<g transform="translate(${(i % cols) * 24} ${Math.floor(i / cols) * 24})">${DRAW[pick(DRAW.length)](used[i])}</g>`;
  });
  return html`<svg class="shapes" viewBox="0 0 ${cols * 24} ${rows * 24}" aria-hidden="true" focusable="false">${tiles}</svg>`;
}

/** Ersatz für ein fehlendes Plakat oder Cover, gehört in .poster. Unter 96 px Breite bleibt nur das Bild. */
export const posterShapes = (title) => html`<div class="poster-shapes">${shapes(title)}<span class="poster-shapes-title">${title}</span></div>`;

/** Leere Seite: Formen, Titel, ein Satz und auf Wunsch ein nächster Schritt als html`…`. */
export const emptyState = ({ title, text = '', action = '' }) => html`
  <div class="state-box">${shapes(title, { cols: 4, rows: 1 })}<h2 class="panel-title">${title}</h2>${text ? html`<p class="body-copy">${text}</p>` : ''}${action}</div>`;
