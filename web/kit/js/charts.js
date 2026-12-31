// Diagramme und Kennzahlen ohne Bibliothek. Braucht /kit/css/charts.css. Jede Funktion liefert html`…` für render().
// Die Werte stehen immer als Text dabei, deshalb braucht kein Diagramm eine zweite Fassung für Screenreader.
import { html } from './dom.js';

const nf = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 1 });
const share = (value, max) => (max > 0 ? Math.max(0, Math.min(100, (value / max) * 100)) : 0);
const withUnit = (value, unit) => `${nf.format(value)}${unit ? ` ${unit}` : ''}`;
// Farbe mit Bedeutung: Blau ist Menge, Grün erledigt, Gelb Bewertung. Rot heißt aktiv oder Gefahr und ist hier keine Wahl.
const TONES = ['blue', 'green', 'yellow'];
const toneOf = (tone) => { if (!TONES.includes(tone)) throw new Error(`Diagramm: Farbe „${tone}“ gibt es nicht, erlaubt sind ${TONES.join(', ')}.`); return tone; };
const empty = html`<p class="body-copy">Noch keine Daten.</p>`;
const figure = (title, body) => html`<figure class="chart"><figcaption class="shelf-title">${title}</figcaption>${body}</figure>`;

/** Kennzahlen: items [{ label, value, unit }], höchstens vier. */
export const kpis = (items) => html`<dl class="kpis">${items.map((i) => html`
  <div class="kpi"><dt class="meta-label">${i.label}</dt><dd class="big-number">${typeof i.value === 'number' ? nf.format(i.value) : i.value}${i.unit ? html` <span class="kpi-unit">${i.unit}</span>` : ''}</dd></div>`)}</dl>`;

/**
 * Säulen für einen Verlauf: data [{ label, value }], zum Beispiel zwölf Monate. Die Einheit gehört in den Titel.
 * Ist kein Platz für jede Zahl, steht nur die höchste da, die anderen im Tooltip.
 */
export function columnChart({ title, data, tone = 'blue' }) {
  const max = Math.max(0, ...data.map((d) => d.value));
  const top = data.findIndex((d) => d.value === max);
  const fits = data.length <= 7 || (data.length <= 12 && data.every((d) => nf.format(d.value).length <= 2));
  const every = data.length <= 12 ? 1 : Math.ceil(data.length / 8);
  if (!max) return figure(title, empty);
  return figure(title, html`<ol class="columns columns--${toneOf(tone)}">${data.map((d, i) => html`
    <li class="column" title="${d.label}: ${nf.format(d.value)}">
      <span class="column-value"><span class="${d.value > 0 && (fits || i === top) ? '' : 'visually-hidden'}">${nf.format(d.value)}</span></span>
      <span class="column-track"><span class="column-bar" data-vars="--value:${share(d.value, max)}%"></span></span>
      <span class="column-label"><span class="${i % every === 0 ? '' : 'visually-hidden'}">${d.label}</span></span>
    </li>`)}</ol>`);
}

/**
 * Liegende Balken für eine Rangliste: data [{ label, value, href }], schon sortiert.
 * Sind alle Werte gleich, sagen die Balken nichts. Dann bleibt eine einfache Liste.
 */
export function barList({ title, data, unit = '', tone = 'blue' }) {
  const max = Math.max(0, ...data.map((d) => d.value));
  const same = data.length > 1 && data.every((d) => d.value === max);
  if (!max) return figure(title, empty);
  return figure(title, html`<ol class="bars bars--${toneOf(tone)}">${data.map((d) => html`
    <li class="bar">
      <span class="bar-head">${d.href ? html`<a class="bar-link" href="${d.href}">${d.label}</a>` : html`<span class="bar-label">${d.label}</span>`}<span class="meta-label">${withUnit(d.value, unit)}</span></span>
      ${same ? '' : html`<span class="bar-track"><span class="bar-fill" data-vars="--value:${share(d.value, max)}%"></span></span>`}
    </li>`)}</ol>`);
}

const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/**
 * Ein Jahr als Kacheln, eine je Tag: days { '2026-12-27': 3 }. Vier Stufen, gemessen am stärksten Tag.
 * Am Handy lässt sich die Fläche seitlich schieben. unit steht im Tooltip und in der Zusammenfassung.
 */
export function yearHeatmap({ title, year, days, unit = '' }) {
  const values = Object.entries(days).filter(([day, v]) => day.startsWith(`${year}-`) && v > 0);
  const max = Math.max(0, ...values.map(([, v]) => v));
  const sum = values.reduce((s, [, v]) => s + v, 0);
  const cells = [];
  const months = [];
  const offset = (new Date(year, 0, 1).getDay() + 6) % 7; // Woche beginnt am Montag.
  for (let i = 0; i < offset; i++) cells.push(html`<span></span>`);
  // Mittags gerechnet, damit die Zeitumstellung keinen Tag verschluckt.
  for (const d = new Date(year, 0, 1, 12); d.getFullYear() === year; d.setDate(d.getDate() + 1)) {
    const value = days[iso(d)] ?? 0;
    if (d.getDate() === 1) months.push({ name: d.toLocaleDateString('de-DE', { month: 'short' }), col: Math.floor(cells.length / 7) + 1 });
    const text = `${d.toLocaleDateString('de-DE', { day: 'numeric', month: 'long' })}: ${withUnit(value, unit)}`;
    cells.push(html`<span class="heat-cell heat-cell--${value > 0 ? Math.max(1, Math.ceil((value / max) * 4)) : 0}" title="${text}"></span>`);
  }
  const summary = `${withUnit(sum, unit)} an ${nf.format(values.length)} ${values.length === 1 ? 'Tag' : 'Tagen'}`;
  return figure(title, html`
    <div class="heat-scroll" tabindex="0" role="img" aria-label="${title}: ${summary}">
      <div class="heat-months" aria-hidden="true">${months.map((m) => html`<span data-vars="--col:${m.col}">${m.name}</span>`)}</div>
      <div class="heat-grid">${cells}</div>
    </div>
    <p class="chart-foot"><span class="meta-label">${summary}</span><span class="heat-legend meta-label" aria-hidden="true">weniger ${[0, 1, 2, 3, 4].map((l) => html`<span class="heat-cell heat-cell--${l}"></span>`)} mehr</span></p>`);
}
