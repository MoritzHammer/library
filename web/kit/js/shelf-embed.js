// Regal als kleines Element in einer fremden Seite (iframe auf <Seite>/einbetten). Zeigt so viele Werke, wie hineinpassen,
// und lädt von selbst nach. ?farbe=hell oder dunkel legt die Darstellung fest, sonst gilt die des Geräts.
import { api } from './api.js';
import { $, html, render } from './dom.js';
import { withPartner } from './shelf-pair.js';
import { shelfDrawing, shelfFonts, shelfItems, shelfTotals } from './shelf.js';

const SLOPE = 0.05;
const EVERY = 10 * 60 * 1000;
const root = $('#view-root');
const base = location.pathname.replace(/\/einbetten\/?$/, '');
const query = new URLSearchParams(location.search);
const sort = query.get('ordnung') ?? '';
const color = query.get('farbe');
const dark = matchMedia('(prefers-color-scheme: dark)');
const paint = () => document.documentElement.classList.toggle('is-night', color ? color === 'dunkel' : dark.matches);
dark.addEventListener('change', paint);
paint();

let data = null;

function draw() {
  const all = shelfItems(data, sort);
  render(root, html`<a class="embed" href="${base}${sort ? `?ordnung=${encodeURIComponent(sort)}` : ''}" target="_blank" rel="noopener">
    <span class="embed-head"><span class="shelf-title">${[data.title, data.mark].filter(Boolean).join(' ')}</span><span class="meta-label">${shelfTotals(all)}</span></span>
    <span class="embed-stage" data-stage></span></a>`);
  const stage = $('[data-stage]', root);
  const room = innerHeight - stage.getBoundingClientRect().top;
  // Ein Jahr wächst am Ende, andere Listen zeigen das Wichtigste zuerst.
  const grows = !sort && all.every((i) => i.month);
  const some = (n) => (grows ? all.slice(-n) : all.slice(0, n));
  // Flacher als sonst und so groß, dass die Reihen das Feld füllen. Lieber mehr Reihen als sehr große Rücken.
  const wide = stage.clientWidth;
  const whole = shelfDrawing({ items: all, width: wide, slope: SLOPE });
  const one = (whole.height - SLOPE * whole.length) / whole.rows.length;
  const scaleOf = (rows) => (room - SLOPE * wide) / (one * rows);
  let rows = 1;
  while (scaleOf(rows + 1) >= 0.6) rows += 1;
  const scale = Math.min(1.1, Math.max(0.4, scaleOf(rows)));
  const width = Math.floor(wide / scale);
  const fits = (n) => { const d = shelfDrawing({ items: some(n), width, slope: SLOPE }); return d.rows.length <= rows && d.height * scale <= room; };
  let [low, high] = [1, Math.min(all.length, 240)];
  while (low < high) { const mid = Math.ceil((low + high) / 2); if (fits(mid)) low = mid; else high = mid - 1; }
  const { height, content } = shelfDrawing({ items: some(low), width, slope: SLOPE, id: 'embed' });
  render(stage, html`<svg class="shelf-svg" width="${wide}" height="${Math.floor(height * scale)}" viewBox="0 0 ${width} ${height}" aria-hidden="true">${content()}</svg>`);
}

async function load() {
  try {
    const found = await withPartner(await api.get(`${base}/daten`));
    data = found.data;
    if (data.items.length) draw(); else render(root, html`<p class="meta-label">Hier steht bald etwas.</p>`);
  } catch (err) {
    // Ein kurzer Ausfall lässt das letzte Bild stehen.
    if (!data || err.status === 404) { data = null; render(root, html`<p class="meta-label">${err.status === 404 ? 'Dieses Regal gibt es nicht mehr.' : 'Das Regal lädt gerade nicht.'}</p>`); }
  }
}

await shelfFonts();
await load();
setInterval(load, EVERY);
let size = `${innerWidth}x${innerHeight}`;
addEventListener('resize', () => { const now = `${innerWidth}x${innerHeight}`; if (now !== size && data?.items.length) { size = now; draw(); } });
