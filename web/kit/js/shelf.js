// Regal: Werke als Buchrücken oder DVD-Hüllen in einer schrägen Reihe, jedes einzeln wählbar.
// Braucht /kit/css/shelf.css. Die öffentliche Seite dazu ist shelf-page.js, am Server share.rs.
import { $, html, render } from './dom.js';
import { posterShapes } from './shapes.js';
import { shelfReview } from './shelf-review.js';

// Gelb heißt fünf Sterne und ist deshalb nie die Farbe eines Rückens oder einer Stirnseite.
const TONES = ['red', 'green', 'blue', 'ink', 'paper'];
const CAPS = ['blue', 'red', 'green'];
// Schriftbild der Rücken, von breit bis schmal. Passt ein Titel nicht, hilft die schmale Schrift der Titel.
const FACES = [
  { key: 'sans', font: (px) => `700 ${px}px "Instrument Sans"` },
  { key: 'serif', font: (px) => `italic 400 ${px}px "Instrument Serif"` },
  { key: 'display', font: (px) => `900 ${px}px "Big Shoulders Display"`, upper: true },
];
const SLOPE = 0.2; // So weit fällt die Reihe nach rechts ab.
const MIN_TEXT = 11;
const MAX_ITEMS = 240;
const BOX_MINUTES = 240; // Ab hier wird aus der Hülle eine breite Box, z. B. für eine Staffel.

const nf = new Intl.NumberFormat('de-DE');
const ctx = document.createElement('canvas').getContext('2d');
const px = (n) => Math.round(n * 100) / 100;
const points = (list) => list.map((p) => p.map(px).join(',')).join(' ');
const starsLabel = (rating) => `${(rating / 2).toLocaleString('de-DE')} von 5 Sternen`;

/** Immer dieselbe Zahl für denselben Text, damit ein Werk seine Farbe behält. */
function hash(text) {
  let n = 2166136261;
  for (const c of String(text)) n = Math.imul(n ^ c.codePointAt(0), 16777619);
  return n >>> 0;
}

/**
 * Werke, fertig zum Zeichnen. Farbe ist die des Covers (`tone`), sonst eine feste zum Titel, die sich vom Nachbarn unterscheidet.
 * In einem gemischten Regal bringt jedes Werk `look`, `unit` und `nouns` selbst mit.
 */
function prepared({ items, look, unit = 'Seiten', nouns = ['Buch', 'Bücher'] }) {
  let last = '';
  return items.map((item) => {
    const free = TONES.filter((t) => t !== last);
    last = TONES.includes(item.tone) ? item.tone : free[hash(item.title) % free.length];
    return { unit, nouns, ...item, tone: last, dvd: (item.look ?? look) === 'dvd' };
  });
}

/** Reihenfolgen zur Wahl: [[Kennung, Name]]. Leer ist die, in der die Werke ankommen, ihr Name steht in `data.order`. */
export const shelfSorts = (data) => [
  ['', data.order || 'Wie im Regal'], ['farbe', 'Farbe'],
  // Seiten und Minuten lassen sich nicht vergleichen.
  ...(data.look !== 'mixed' && data.items.some((i) => i.size) ? [['umfang', data.look === 'dvd' ? 'Länge' : 'Dicke']] : []),
  ...(data.items.some((i) => i.rating) ? [['sterne', 'Sterne']] : []),
];

/** Werke mit Farbe in der gewählten Reihenfolge. Bei Gleichstand bleibt die ursprüngliche. */
export function shelfItems(data, sort = '') {
  const items = prepared(data);
  const by = {
    farbe: (a, b) => TONES.indexOf(a.tone) - TONES.indexOf(b.tone),
    umfang: (a, b) => (b.size || 0) - (a.size || 0),
    sterne: (a, b) => (b.rating || 0) - (a.rating || 0),
  }[sort];
  return by ? items.sort(by) : items;
}

/** Zusammenfassung, z. B. „23 Bücher · 8.400 Seiten“, bei gemischten Regalen für jede Art. */
export function shelfTotals(items) {
  const kinds = new Map();
  for (const item of items) {
    const kind = kinds.get(item.dvd) ?? { n: 0, size: 0, unit: item.unit, nouns: item.nouns };
    kinds.set(item.dvd, { ...kind, n: kind.n + 1, size: kind.size + (item.size || 0) });
  }
  return [...kinds.values()].flatMap((k) => [`${nf.format(k.n)} ${k.nouns[k.n === 1 ? 0 : 1]}`, k.size ? `${nf.format(k.size)} ${k.unit}` : '']).filter(Boolean).join(' · ');
}

/** Bücher sind verschieden hoch, jedes immer gleich. */
const heightOf = (item, geo) => (item.dvd ? geo.dvdH : Math.round(geo.h * (0.85 + (0.15 * (hash(`${item.title}|hoch`) % 9)) / 8)));

/** Breiten nach Umfang. Ohne Umfang zählt der mittlere, Ausreißer werden begrenzt. */
function widthsOf(items, mean, min) {
  const known = items.map((i) => i.size).filter((s) => s > 0).sort((a, b) => a - b);
  const middle = known[Math.floor(known.length / 2)] || 1;
  const raw = items.map((i) => Math.min(2.4, Math.max(0.4, (i.size > 0 ? i.size : middle) / middle)));
  const unit = mean / (raw.reduce((s, r) => s + r, 0) / raw.length || 1);
  return raw.map((r) => Math.max(min, r * unit));
}

/** DVD-Hüllen sind alle gleich breit, nur was nicht auf eine Scheibe passt, bekommt eine breitere. */
const casesOf = (items, mean) => items.map((i) => mean * (i.size > BOX_MINUTES * 2 ? 2 : i.size > BOX_MINUTES ? 1.5 : 1));

/** Teilt die Werke in möglichst gleich lange Reihen. Ab zwei Reihen enden alle auf derselben Linie. */
export function shelfRows(widths, length) {
  const total = widths.reduce((s, w) => s + w, 0);
  const count = Math.min(widths.length, Math.max(1, Math.ceil(total / length - 0.02)));
  const rows = Array.from({ length: count }, () => []);
  let sum = 0;
  let at = 0;
  widths.forEach((w, i) => {
    const left = widths.length - i;
    if (at < count - 1 && rows[at].length && (sum + w / 2 > (total / count) * (at + 1) || left <= count - 1 - at)) at += 1;
    rows[at].push(i);
    sum += w;
  });
  return rows.map((items) => {
    const own = items.reduce((s, i) => s + widths[i], 0);
    const scale = count > 1 || own > length ? length / own : 1;
    return items.map((i) => ({ i, w: widths[i] * scale }));
  });
}

const measure = (face, size, text) => { ctx.font = face.font(size); return ctx.measureText(text).width; };

/** Größte Schrift, mit der der Titel auf den Rücken passt, sonst zwei Zeilen, sonst gekürzt. */
function fitTitle(title, w, room, seed) {
  const top = Math.max(MIN_TEXT, Math.min(20, Math.floor(w * 0.6)));
  const own = FACES[seed % FACES.length];
  const narrow = FACES[2];
  const write = (face, text) => (face.upper ? text.toLocaleUpperCase('de-DE') : text);
  for (const face of own === narrow ? [own] : [own, narrow]) {
    for (let size = top; size >= (face === narrow ? MIN_TEXT : Math.max(MIN_TEXT, top * 0.7)); size -= 1) {
      if (measure(face, size, write(face, title)) <= room) return { face: face.key, size, lines: [write(face, title)] };
    }
  }
  const text = write(narrow, title);
  const two = Math.min(top, 14, Math.floor(w / 2.3));
  const size = two < MIN_TEXT ? Math.min(top, 14) : two;
  const cut = (value) => {
    if (measure(narrow, size, value) <= room) return value;
    let end = value.length;
    while (end > 1 && measure(narrow, size, `${value.slice(0, end).trimEnd()}…`) > room) end -= 1;
    return `${value.slice(0, end).trimEnd()}…`;
  };
  if (two < MIN_TEXT) return { face: 'display', size, lines: [cut(text)] };
  const words = text.split(' ');
  let first = words.shift();
  while (words.length && measure(narrow, size, `${first} ${words[0]}`) <= room) first += ` ${words.shift()}`;
  return { face: 'display', size, lines: [cut(first), words.length ? cut(words.join(' ')) : ''].filter(Boolean) };
}

const dots = (rating, x, y, step) => Array.from({ length: Math.ceil(rating / 2) }, (_, i) => {
  const [cy, r] = [px(y + i * step), 1.9];
  // Ein halber Stern ist ein halber Punkt.
  return rating < (i + 1) * 2 ? html`<path d="M${px(x - r)} ${cy}a${r} ${r} 0 0 1 ${r * 2} 0z"/>` : html`<circle cx="${px(x)}" cy="${cy}" r="${r}"/>`;
});

/** Ein Werk. Gezeichnet wird in einem Koordinatensystem, das schon schräg liegt: x läuft an der Reihe entlang, y nach unten. */
function spine({ item, i, w, x, geo, label }) {
  const { dx, up } = geo;
  const h = heightOf(item, geo);
  const { tone } = item;
  const best = item.rating === 10;
  const step = 5.5;
  const reserved = item.rating ? 10 + Math.ceil(item.rating / 2) * step + (best ? 8 : 2) : 8;
  const fit = fitTitle(item.title, w, h - reserved - 10, hash(`${item.title}.`));
  const ribbon = Math.min(13, w - 3);
  const [left, right] = [(w - ribbon) / 2, (w + ribbon) / 2];
  const end = reserved - 1;
  const pages = Array.from({ length: Math.max(0, Math.floor(w / 3.4) - 1) }, (_, n) => `M${px((n + 1) * 3.4)} 0l${px(dx)} ${px(-up)}`).join('');
  const line = fit.size * 1.05;
  return html`<g class="spine" transform="translate(${px(x)} ${geo.h - h})" id="${geo.id}-${i}" data-i="${i}" role="option" aria-selected="false" aria-label="${label(item)}" data-vars="--n:${i}">
    <g class="spine-body spine--${tone}">
      <polygon class="spine-side" points="${points([[w, 0], [w + dx, -up], [w + dx, h - up], [w, h]])}"/>
      <polygon class="spine-top" points="${points([[0, 0], [w, 0], [w + dx, -up], [dx, -up]])}"/>
      <path class="spine-pages" d="${pages}"/>
      ${best ? html`<polygon class="spine-ribbon" points="${points([[left, 0], [right, 0], [right + dx * 0.8, -up * 0.8], [left + dx * 0.8, -up * 0.8]])}"/>` : ''}
      <rect class="spine-front" width="${px(w)}" height="${h}"/>
      ${best ? html`<polygon class="spine-ribbon" points="${points([[left, 0], [right, 0], [right, end], [w / 2, end - 5], [left, end]])}"/>` : ''}
      ${item.rating ? html`<g class="spine-dots${best ? ' spine-dots--best' : ''}">${dots(item.rating, w / 2, 7, step)}</g>` : ''}
      <g transform="translate(${px(w / 2)} ${h - 8}) rotate(-90)">${fit.lines.map((text, n) => html`<text class="spine-text spine-text--${fit.face}" font-size="${px(fit.size)}" y="${px(fit.size * 0.35 + (n - (fit.lines.length - 1) / 2) * line)}">${text}</text>`)}</g>
    </g>
  </g>`;
}

/** Ein Film als DVD-Hülle: dunkles Plastik, darin das Einlegeblatt. Der Titel läuft von oben nach unten, fünf Sterne sind ein Aufkleber. */
function dvdCase({ item, i, w, x, geo, label }) {
  const { dvdH: h, dx, up } = geo;
  const { tone } = item;
  const best = item.rating === 10;
  const step = 5.5;
  const [edge, rim, foot] = [1.5, 4, 14];
  const top = rim + (item.rating ? 8 + Math.ceil(item.rating / 2) * step : 4);
  const fit = fitTitle(item.title, w - edge * 2, h - top - rim - foot - 9, hash(`${item.title}.`));
  const line = fit.size * 1.05;
  const seams = (w > geo.dvdMean * 1.3 ? [0.33, 0.67] : [0.5]).map((n) => `M${px(w * n)} 0l${px(dx)} ${px(-up)}`).join('');
  return html`<g class="spine spine--dvd" transform="translate(${px(x)} ${geo.h - h})" id="${geo.id}-${i}" data-i="${i}" role="option" aria-selected="false" aria-label="${label(item)}" data-vars="--n:${i}">
    <g class="spine-body spine--${tone}">
      <g transform="matrix(1 ${px(-up / dx * 1000) / 1000} 0 1 ${px(w)} 0)"><rect class="spine-shell" width="${px(dx)}" height="${h}"/><rect class="spine-sheet" x="5" y="${rim}" width="${px(dx - 9)}" height="${h - rim * 2}"/></g>
      <polygon class="spine-shell" points="${points([[0, 0], [w, 0], [w + dx, -up], [dx, -up]])}"/>
      <path class="spine-seam" d="${seams}"/>
      <rect class="spine-shell spine-front" width="${px(w)}" height="${h}" rx="1.5"/>
      <rect class="spine-sheet" x="${edge}" y="${rim}" width="${px(w - edge * 2)}" height="${h - rim * 2}"/>
      ${best ? html`<rect class="spine-sticker" x="${edge}" y="${rim}" width="${px(w - edge * 2)}" height="${px(top - rim - 1)}"/>` : ''}
      ${item.rating ? html`<g class="spine-dots${best ? ' spine-dots--best' : ''}">${dots(item.rating, w / 2, rim + 6, step)}</g>` : ''}
      <g transform="translate(${px(w / 2)} ${px(top + 4)}) rotate(90)">${fit.lines.map((text, n) => html`<text class="spine-text spine-text--${fit.face}" font-size="${px(fit.size)}" y="${px(fit.size * 0.35 + (n - (fit.lines.length - 1) / 2) * line)}">${text}</text>`)}</g>
      <rect class="spine-foot" x="${edge}" y="${h - rim - foot}" width="${px(w - edge * 2)}" height="${foot}"/>
      <text class="spine-logo" font-size="11" text-anchor="middle" x="${px(w / 2)}" y="${h - rim - 3}">DVD</text>
    </g>
  </g>`;
}

/** Stirnseite am Ende einer Reihe: Nummer, was darin steht, und eine Form aus dem Kit. */
function endCap({ row, n, rows, items, x, geo }) {
  const { dx: depth, dy } = geo;
  // Bei DVDs ist das die Vorderseite der letzten Hülle, mit Rand aus Plastik.
  const last = items[row.at(-1).i];
  const rim = last.dvd ? 5 : 0;
  const full = heightOf(last, geo);
  const [h, dx] = [full - rim * 2, depth - rim * 2];
  const { unit, nouns } = last;
  const mixed = row.some(({ i }) => items[i].unit !== unit);
  const size = mixed ? 0 : row.reduce((s, { i }) => s + (items[i].size || 0), 0);
  const [from, to] = [row[0].i + 1, row.at(-1).i + 1];
  const r = dx * 0.5;
  const shape = [`M${px(dx)} ${px(h - r * 2)}v${px(r * 2)}h${px(-r * 2)}a${px(r * 2)} ${px(r * 2)} 0 0 1 ${px(r * 2)} ${px(-r * 2)}z`, `M0 ${h}a${px(r)} ${px(r)} 0 0 1 ${px(dx)} 0z`, `M0 ${px(h - r * 2)}a${px(r * 2)} ${px(r * 2)} 0 0 1 ${px(r * 2)} ${px(r * 2)}h${px(-r * 2)}z`][n % 3];
  // Innerhalb der schrägen Reihe: zurück zur Waagerechten (-SLOPE) und dann entlang der Tiefe nach oben.
  return html`<g class="shelf-cap shelf-cap--${CAPS[n % CAPS.length]}${rim ? ' shelf-cap--dvd' : ''}" transform="matrix(1 ${px(-dy / depth - geo.slope)} 0 1 ${px(x)} ${geo.h - full})" aria-hidden="true">
    ${rim ? html`<rect class="spine-shell" width="${px(depth)}" height="${full}"/>` : ''}<g transform="translate(${rim} ${rim})">
    <rect class="shelf-cap-face" width="${px(dx)}" height="${h}"/><path class="shelf-cap-shape" d="${shape}"/>
    <text class="spine-text--display" font-size="17" x="8" y="21">${rows > 1 ? `REIHE ${n + 1}` : nf.format(row.length)}</text>
    <text class="shelf-cap-text" font-size="11" x="8" y="36">${rows > 1 ? (from === to ? `Nr. ${from}` : `${from} bis ${to}`) : mixed ? 'Titel' : nouns[row.length === 1 ? 0 : 1]}</text>
    ${size ? html`<text class="shelf-cap-text" font-size="11" x="8" y="50">${nf.format(size)}</text><text class="shelf-cap-text" font-size="11" x="8" y="64">${unit}</text>` : ''}
  </g></g>`;
}

const factsOf = (item) => [item.size ? `${nf.format(item.size)} ${item.unit}` : '', item.note].filter(Boolean).join(' · ');

/**
 * Zeichnet die Reihen in ein Feld der Breite `width`, `items` kommen aus shelfItems. `air` ist zusätzlicher Abstand zwischen den Reihen.
 * Auch für Poster und Zeitraffer: `content(only)` zeichnet nur die Werke aus der Menge `only`, mit 'caps' nur die Stirnseiten,
 * `boxes` sagt je Werk, wo es steht: { i, row, x, y, w, h, last }.
 */
export function shelfDrawing({ items, width, phone = false, air = 0, slope = SLOPE, id = 'shelf', label = () => '' }) {
  const [some, all] = [items.some((i) => i.dvd), items.every((i) => i.dvd)];
  const h = some ? (phone ? 156 : 196) : phone ? 138 : 176;
  const dx = Math.round(h * (phone ? 0.5 : 0.56));
  const dy = Math.round(h * 0.26);
  const geo = { id, h, dx, dy, up: dy + slope * dx, slope, dvdH: all ? h : Math.round(h * 0.9), dvdMean: phone ? 21 : 26 };
  const lift = Math.round(h * 0.14);
  const books = widthsOf(items.filter((i) => !i.dvd), phone ? 24 : 31, 15);
  const cases = casesOf(items.filter((i) => i.dvd), geo.dvdMean);
  const rows = shelfRows(items.map((i) => (i.dvd ? cases : books).shift()), width - dx - 2);
  const pitch = h + dy + lift + (phone ? 14 : 22) + air;
  const longest = Math.max(...rows.map((row) => row.reduce((s, r) => s + r.w, 0)));
  const height = Math.ceil(pitch * rows.length - air + longest * slope + 4);
  const content = (only = null) => rows.map((row, n) => {
    let x = 0;
    const spines = row.map(({ i, w }) => {
      const part = !only || (only !== 'caps' && only.has(i)) ? (items[i].dvd ? dvdCase : spine)({ item: items[i], i, w, x, geo, label }) : '';
      x += w;
      return part;
    });
    return html`<g transform="matrix(1 ${slope} 0 1 1 ${px(dy + lift + n * pitch)})">${spines}${!only || only === 'caps' ? endCap({ row, n, rows: rows.length, items, x, geo }) : ''}</g>`;
  });
  const boxes = rows.flatMap((row, n) => {
    let x = 0;
    return row.map(({ i, w }, k) => {
      const box = { i, row: n, x, y: lift + n * pitch + slope * x, w: w + dx + 2, h: dy + h + slope * w + 2, last: k === row.length - 1, cap: x + w };
      x += w;
      return box;
    });
  });
  return { rows, height, lift, length: longest + dx + 2, content, boxes, depth: dx, rise: dy };
}

/** Wartet auf die Schriften der Rücken. Ohne sie wären die Titel falsch gemessen. */
export const shelfFonts = () => Promise.all(FACES.map((f) => document.fonts.load(f.font(14)))).catch(() => {});

/**
 * Zeichnet das Regal in `el`.
 * data: { title, owner, mark, unit, nouns: ['Buch', 'Bücher'], order, review, items: [{ id, title, by, size, rating, cover, note, href, tone }] }
 * `tone` ist die Farbe des Covers: red, green, blue, ink oder paper. `order` benennt die Reihenfolge, z. B. „Lesedatum“.
 * `review` ergänzt den Jahresrückblick, siehe shelf-review.js. `sort` und `onSort` halten die gewählte Reihenfolge fest.
 * `size` ist der Umfang (Seiten, Minuten) und bestimmt die Breite, `rating` geht von 1 bis 10, `mark` steht groß rechts (Jahr).
 * `month` (1 bis 12) gibt es nur bei einem Jahr, damit mischt shelf-pair.js zwei Regale und zählt shelf-film.js mit.
 * `look: 'dvd'` zeigt DVD-Hüllen statt Buchrücken, für Filme und Serien. Dann steht die Breite nicht für den Umfang.
 * `tools` ist html`…` für Knöpfe unter dem Kopf. `heading` ist die Stufe der Überschrift, wenn mehrere Regale auf einer Seite stehen.
 * `extra(item)` ergänzt html`…` beim gewählten Werk, `dim(item)` blendet ein Werk ab. Liefert { ready, choose, refresh, destroy }.
 */
export function mountShelf(el, data, { tools = '', linkLabel = 'Öffnen', sort = '', onSort = null, heading = 1, extra = null, dim = null, signal } = {}) {
  const { title, owner = '', mark = '', nouns = ['Buch', 'Bücher'] } = data;
  const name = (cls, text, attrs = '') => (heading === 2 ? html`<h2 class="${cls}" ${attrs}>${text}</h2>` : html`<h1 class="${cls}" ${attrs}>${text}</h1>`);
  const sorts = shelfSorts(data);
  let all = shelfItems(data, sort);
  const books = all.some((i) => !i.dvd);
  const id = `shelf-${hash(`${title}${owner}${mark}`).toString(36)}`;
  let items = all.slice(0, MAX_ITEMS);
  let current = 0;
  let width = 0;
  let layout = [];
  const label = (item) => [item.title, item.by, factsOf(item), item.rating ? starsLabel(item.rating) : ''].filter(Boolean).join(', ');
  const rated = all.some((i) => i.rating);

  render(el, html`<article class="shelf" aria-labelledby="${id}-title">
    <header class="shelf-head">
      <div>${owner ? html`<p class="shelf-owner">${owner}</p>` : ''}${name(heading === 2 ? 'shelf-title' : 'section-title', title, html`id="${id}-title"`)}</div>
      ${mark ? html`<p class="shelf-mark">${mark}</p>` : ''}
    </header>
    <div class="shelf-facts">
      <p class="meta-label">${shelfTotals(all)}</p>
      <ul class="shelf-legend meta-label">
        ${books && all.some((i) => i.size) ? html`<li><svg viewBox="0 0 16 12" aria-hidden="true"><path d="M0 0h3v12H0zM4.5 0h7v12h-7zM13 0h3v12h-3z"/></svg>Breite: ${all.find((i) => !i.dvd).unit}</li>` : ''}
        ${rated ? html`<li><svg viewBox="0 0 16 12" aria-hidden="true"><circle cx="2" cy="6" r="2"/><circle cx="8" cy="6" r="2"/><circle cx="14" cy="6" r="2"/></svg>Punkt: Stern</li>` : ''}
        ${all.some((i) => i.rating === 10) ? html`<li><svg class="shelf-legend-best" viewBox="0 0 16 12" aria-hidden="true"><path d="${!books ? 'M4 0h8v12H4z' : 'M4 0h8v12L8 8.5 4 12z'}"/></svg>Fünf Sterne</li>` : ''}
      </ul>
      ${all.length > 2 ? html`<label class="shelf-sort meta-label">Sortieren <select class="select" data-sort>${sorts.map(([key, name]) => html`<option value="${key}" ${key === sort ? html`selected` : ''}>${name}</option>`)}</select></label>` : ''}
    </div>
    ${tools}
    <div class="shelf-main">
      <div class="shelf-stage" data-stage></div>
      <section class="shelf-pick" aria-label="Ausgewählt">
        <div class="shelf-pick-body" data-pick aria-live="polite"></div>
        <div class="shelf-pick-nav">
          <button type="button" class="icon-btn" data-step="-1" aria-label="Vorheriges Werk" title="Vorheriges Werk"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true"><path d="M15 4l-8 8 8 8"/></svg></button>
          <button type="button" class="icon-btn" data-step="1" aria-label="Nächstes Werk" title="Nächstes Werk"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true"><path d="M9 4l8 8-8 8"/></svg></button>
        </div>
      </section>
    </div>
    ${data.review ? shelfReview(data, all) : ''}
  </article>`);
  const stage = $('[data-stage]', el);
  const shelf = $('.shelf', el);

  const showPick = () => {
    const item = items[current];
    render($('[data-pick]', el), html`
      <div class="poster shelf-pick-cover${item.dvd ? ' shelf-pick-cover--dvd' : ''}">${item.cover ? html`<img src="${item.cover}" alt="" decoding="async">` : posterShapes(item.title)}</div>
      <div class="shelf-pick-text">
        <h2 class="shelf-pick-title">${item.title}</h2>
        ${item.by ? html`<p>${item.by}</p>` : ''}
        <p class="meta-label">${factsOf(item)}</p>
        ${item.rating ? html`<p class="stars-text" aria-label="${starsLabel(item.rating)}">${(item.rating / 2).toLocaleString('de-DE')} ★</p>` : ''}
        ${item.href ? html`<a class="btn shelf-pick-link" href="${item.href}">${linkLabel}</a>` : ''}
        ${extra ? extra(item) : ''}
      </div>`);
    $('[data-pick] img', el)?.addEventListener('error', () => render($('.shelf-pick-cover', el), posterShapes(item.title)), { once: true });
  };

  const markCurrent = () => {
    for (const g of stage.querySelectorAll('.spine[aria-selected="true"]')) g.setAttribute('aria-selected', 'false');
    $(`[data-i="${current}"]`, stage)?.setAttribute('aria-selected', 'true');
    $('[role="listbox"]', stage)?.setAttribute('aria-activedescendant', `${id}-${current}`);
    for (const btn of el.querySelectorAll('[data-step]')) btn.disabled = !items[current + Number(btn.dataset.step)];
  };

  // Am Handy liegt das gewählte Werk über dem unteren Rand, das berücksichtigt scrollIntoView nicht.
  const show = (front) => {
    const [r, pick] = [front.getBoundingClientRect(), $('.shelf-pick', el).getBoundingClientRect()];
    const head = parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0;
    const bottom = pick.left < r.right ? pick.top : innerHeight;
    const by = r.top < head + 40 ? r.top - head - 40 : Math.max(0, r.bottom + 12 - bottom);
    if (by) scrollBy({ top: by, behavior: 'smooth' });
  };

  const choose = (i, { reveal = false } = {}) => {
    if (!items[i]) return;
    current = i;
    markCurrent();
    showPick();
    if (reveal) show($(`[data-i="${i}"] .spine-front`, stage));
  };

  const draw = () => {
    width = Math.floor(stage.clientWidth);
    if (!width || !items.length) return;
    const drawn = shelfDrawing({ items, width, phone: width < 600, id, label });
    const { height, lift } = drawn;
    layout = drawn.rows;
    render(stage, html`<svg class="shelf-svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="listbox" tabindex="0" aria-label="${title}: ${nouns[1]}" data-vars="--lift:${-lift}px">
      ${drawn.content()}
    </svg>
    ${items.length < all.length ? html`<button type="button" class="btn" data-all>Alle ${nf.format(all.length)} anzeigen</button>` : ''}`);
    if (dim) items.forEach((item, i) => $(`[data-i="${i}"]`, stage).classList.toggle('is-dim', Boolean(dim(item))));
    markCurrent();
  };

  const opts = { signal };
  el.addEventListener('click', (e) => {
    const step = e.target.closest('[data-step]');
    if (step) { choose(current + Number(step.dataset.step), { reveal: true }); return; }
    if (e.target.closest('[data-all]')) { items = all; draw(); $('.shelf-svg', stage).focus({ preventScroll: true }); return; }
    const book = e.target.closest('.spine');
    if (book) choose(Number(book.dataset.i));
  }, opts);
  $('[data-sort]', el)?.addEventListener('change', (e) => {
    all = shelfItems(data, e.target.value);
    items = all.slice(0, items.length);
    current = 0;
    draw();
    showPick();
    onSort?.(e.target.value);
  }, opts);
  stage.addEventListener('keydown', (e) => {
    if (!e.target.closest('[role="listbox"]')) return;
    const row = layout.findIndex((r) => r.some((b) => b.i === current));
    const col = layout[row].findIndex((b) => b.i === current);
    const other = (n) => { const to = layout[row + n]; return to ? to[Math.min(col, to.length - 1)].i : current; };
    const to = { ArrowLeft: () => current - 1, ArrowRight: () => current + 1, ArrowUp: () => other(-1), ArrowDown: () => other(1), Home: () => 0, End: () => items.length - 1 }[e.key];
    if (!to) return;
    e.preventDefault();
    choose(to(), { reveal: true });
  }, opts);

  // Neu zeichnen nur bei anderer Breite: Am Handy ändert die Adressleiste beim Scrollen ständig die Höhe.
  const observer = new ResizeObserver(() => { if (Math.floor(stage.clientWidth) !== width) draw(); });
  signal?.addEventListener('abort', () => observer.disconnect(), { once: true });
  const ready = shelfFonts().then(() => {
    if (signal?.aborted || !items.length) return;
    shelf.classList.add('shelf--enter');
    draw();
    observer.observe(stage);
    setTimeout(() => shelf.classList.remove('shelf--enter'), 1600);
  });
  if (items.length) showPick();
  return { ready, choose, refresh: () => { draw(); showPick(); }, destroy: () => observer.disconnect() };
}
