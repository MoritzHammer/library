// Zahlen, Daten und Balken für die Statistik.
import { html } from '/kit/js/dom.js';
import { formatDate } from './dates.js';

export const MONTHS_DE = ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'];

export function fmtInt(n) {
  return new Intl.NumberFormat('de-DE').format(Math.round(n || 0));
}

export function fmtDec(n, digits = 1) {
  if (n === null || n === undefined) return '–';
  return new Intl.NumberFormat('de-DE', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(n);
}

export function fmtDateDe(iso) {
  if (!iso || typeof iso !== 'string') return '–';
  return formatDate(iso, '–');
}

export function todayIso() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function monthShort(ym, multiYear) {
  const [y, m] = ym.split('-');
  const label = MONTHS_DE[Number(m) - 1] || m;
  return multiYear ? `${label} ${y.slice(2)}` : label;
}

export function renderBarChartSvg(points, valueKey, accentClass, unitLabel) {
  if (!points.length) {
    return html`<p class="body-copy">Noch keine gelesenen Bücher mit Abschlussdatum in diesem Zeitraum.</p>`;
  }
  const multiYear = new Set(points.map((p) => p.month.slice(0, 4))).size > 1;
  const maxVal = Math.max(1, ...points.map((p) => p[valueKey] || 0));
  const width = Math.max(560, points.length * 46);
  const height = 210;
  const padTop = 26;
  const padBottom = 30;
  const plotH = height - padTop - padBottom;
  const step = width / points.length;
  const barW = Math.max(14, Math.min(34, step * 0.62));

  const gridLines = [0, 0.5, 1].map((frac) => {
    const y = padTop + plotH * (1 - frac);
    return html`<line class="chart-gridline" x1="0" y1="${y.toFixed(1)}" x2="${width}" y2="${y.toFixed(1)}" />`;
  });

  const bars = points.map((p, i) => {
    const val = p[valueKey] || 0;
    const h = val > 0 ? Math.max(4, (val / maxVal) * plotH) : 0;
    const x = i * step + (step - barW) / 2;
    const y = padTop + plotH - h;
    const cx = x + barW / 2;
    const label = monthShort(p.month, multiYear);
    return html`
      <g>
        <title>${p.month}: ${fmtInt(val)} ${unitLabel}</title>
        <rect class="chart-bar ${accentClass}" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="2" />
        ${val > 0 ? html`<text class="chart-val" x="${cx.toFixed(1)}" y="${(y - 6).toFixed(1)}" text-anchor="middle">${fmtInt(val)}</text>` : ''}
        <text class="chart-label" x="${cx.toFixed(1)}" y="${(height - 8).toFixed(1)}" text-anchor="middle">${label}</text>
      </g>`;
  });

  return html`
    <div class="u-scroll-x">
      <svg class="chart-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="${unitLabel} pro Monat">
        ${gridLines}
        ${bars}
      </svg>
    </div>`;
}
