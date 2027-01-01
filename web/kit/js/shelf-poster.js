// Regal als Poster: Format wählen, Vorschau ansehen, als PDF oder Bild sichern. Alles entsteht im Browser, nichts geht an den Server.
// Gezeichnet wird ein SVG mit den Farben und Schriften des Kits, daraus die Druckdatei in voller Größe.
import { $, html, render } from './dom.js';
import { shelfDrawing, shelfFonts } from './shelf.js';
import { openModal, toast } from './ui.js';

const KEY = 'mh_poster';
// Breite und Höhe in cm, hochkant.
const FORMATS = {
  a4: ['DIN A4', 21, 29.7], a3: ['DIN A3', 29.7, 42], a2: ['DIN A2', 42, 59.4], a1: ['DIN A1', 59.4, 84.1],
  '30x40': ['30 × 40 cm', 30, 40], '40x50': ['40 × 50 cm', 40, 50], '50x70': ['50 × 70 cm', 50, 70], '60x90': ['60 × 90 cm', 60, 90],
};
const [MIN_CM, MAX_CM] = [10, 150];
const DPI = 300;
const MAX_PIXELS = 60e6; // So fein wird die Druckdatei höchstens, bei sehr großen Formaten sinkt dafür die Auflösung.
const MAX_IMAGE = 16e6; // Eine Zeichenfläche am iPhone fasst höchstens 16,7 Millionen Bildpunkte.
const BAND_PIXELS = 4e6;
const MARGIN = 0.07;
const nf = new Intl.NumberFormat('de-DE');
const px = (n) => Math.round(n * 100) / 100;

let assets = null;
/** Ein SVG als Bild lädt nichts nach, deshalb stecken Farben, Regeln und Schriften darin. */
async function styles() {
  const css = (await Promise.all(['tokens', 'shelf'].map(async (name) => {
    const res = await fetch(new URL(`../css/${name}.css`, import.meta.url));
    if (!res.ok) throw new Error('Die Vorlage für das Poster lädt nicht.');
    return res.text();
  }))).join('\n');
  const urls = [...new Set([...css.matchAll(/url\("([^"]+\.woff2)"\)/g)].map((m) => m[1]))];
  const fonts = await Promise.all(urls.map(async (url) => {
    const bytes = new Uint8Array(await (await fetch(url)).arrayBuffer());
    let text = '';
    for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return [url, `data:font/woff2;base64,${btoa(text)}`];
  }));
  return fonts.reduce((out, [url, data]) => out.replaceAll(url, data), css);
}

const ctx = document.createElement('canvas').getContext('2d');
const DISPLAY = (size) => `900 ${size}px "Big Shoulders Display"`;
const widthOf = (text, size) => { ctx.font = DISPLAY(size); return ctx.measureText(text).width; };

/** Titel in höchstens zwei Zeilen, so groß wie möglich. */
function heading(title, room, top) {
  const text = title.toLocaleUpperCase('de-DE');
  const one = Math.min(top, (top * room) / widthOf(text, top));
  const words = text.split(' ');
  if (one > top * 0.6 || words.length < 2) return { size: one, lines: [text] };
  const splits = words.slice(1).map((_, i) => [words.slice(0, i + 1).join(' '), words.slice(i + 1).join(' ')]);
  const wide = (lines) => Math.max(...lines.map((l) => widthOf(l, top)));
  const lines = splits.reduce((best, s) => (wide(s) < wide(best) ? s : best));
  return { size: Math.min(top * 0.8, (top * room) / wide(lines)), lines };
}

/** Das Poster als SVG. Breite und Höhe sind Verhältnisse, die Größe der Rücken folgt daraus, wie viele das Blatt füllen. */
export function posterSvg(data, { width, height, night = false, css = '' }) {
  const { title, owner = '', mark = '', unit = 'Seiten', nouns = ['Buch', 'Bücher'], items } = data;
  const base = { items, dvd: data.look === 'dvd', nouns, unit, id: 'poster' };
  const ratio = height / width;
  const edge = MARGIN * Math.min(1, ratio);
  const layout = (inner) => {
    const w = inner / (1 - 2 * edge);
    const h = w * ratio;
    const u = Math.min(w, h * 0.8) / 100; // Ein Hundertstel, daran hängen alle Schriftgrößen des Blatts.
    const m = w * edge;
    const markSize = mark ? 15 * u : 0;
    const head = heading(title, inner - (mark ? widthOf(String(mark), markSize) + 5 * u : 0), 15 * u);
    const top = m + (owner ? 7 * u : 0) + head.lines.length * head.size * 0.95 + 3 * u;
    const from = top + 5 * u;
    const to = h - m - 6 * u;
    return { inner, w, h, u, m, markSize, head, top, from, to, drawing: shelfDrawing({ ...base, width: inner }) };
  };
  // Das kleinste Feld, in das alle Reihen passen, ergibt die größten Rücken.
  let page = layout(210);
  for (let inner = 210; page.drawing.height > page.to - page.from && inner < 60_000; inner *= 1.025) page = layout(inner);
  const { w, h, u, m, markSize, head, top, from, to } = page;
  const rows = page.drawing.rows.length;
  const spare = to - from - page.drawing.height;
  const air = rows > 1 ? Math.min(60, spare / rows) : 0;
  const drawing = shelfDrawing({ ...base, width: page.inner, air });
  const left = m + (rows > 1 ? 0 : (page.inner - drawing.length) / 2);
  const y = from + (to - from - drawing.height) / 2;
  const size = items.reduce((s, i) => s + (i.size || 0), 0);
  const facts = [`${nf.format(items.length)} ${nouns[items.length === 1 ? 0 : 1]}`, size ? `${nf.format(size)} ${unit}` : ''].filter(Boolean).join(' · ');
  const rated = items.some((i) => i.rating);
  const small = 2.3 * u;
  const body = html`<rect class="sheet-paper" width="${px(w)}" height="${px(h)}"/>
    ${owner ? html`<text class="sheet-owner" x="${px(m)}" y="${px(m + 4.5 * u)}" font-size="${px(6 * u)}">${owner}</text>` : ''}
    ${head.lines.map((line, i) => html`<text class="sheet-title" x="${px(m)}" y="${px(top - 3 * u - (head.lines.length - 1 - i) * head.size * 0.95)}" font-size="${px(head.size)}">${line}</text>`)}
    ${mark ? html`<text class="sheet-title" x="${px(w - m)}" y="${px(top - 3 * u)}" font-size="${px(markSize)}" text-anchor="end">${mark}</text>` : ''}
    <rect class="sheet-rule" x="${px(m)}" y="${px(top)}" width="${px(w - 2 * m)}" height="${px(0.9 * u)}"/>
    <g transform="translate(${px(left)} ${px(y)})">${drawing.content()}</g>
    <rect class="sheet-rule" x="${px(m)}" y="${px(h - m - 4 * u)}" width="${px(w - 2 * m)}" height="${px(0.3 * u)}"/>
    <text class="sheet-small" x="${px(m)}" y="${px(h - m)}" font-size="${px(small)}">${facts}</text>
    ${rated ? html`<text class="sheet-small" x="${px(w - m)}" y="${px(h - m)}" font-size="${px(small)}" text-anchor="end">Ein Punkt ist ein Stern${items.some((i) => i.rating === 10) ? ', Gelb sind fünf' : ''}</text>` : ''}`;
  return { width: w, height: h, text: `<svg xmlns="http://www.w3.org/2000/svg" class="sheet${night ? ' is-night' : ''}" viewBox="0 0 ${px(w)} ${px(h)}" width="${px(w)}" height="${px(h)}"><style><![CDATA[${css}]]></style>${body}</svg>` };
}

async function toImage(svg, width, height) {
  // Mit der Zielgröße im SVG rechnet der Browser die Vektoren gleich in voller Auflösung.
  const text = svg.text.replace(/width="[\d.]+" height="[\d.]+"><style>/, `width="${width}" height="${height}"><style>`);
  const img = new Image();
  const url = URL.createObjectURL(new Blob([text], { type: 'image/svg+xml' }));
  img.src = url;
  await img.decode();
  // Safari meldet das Bild fertig, bevor die Schriften darin bereit sind.
  await new Promise((r) => { setTimeout(r, 150); });
  return { img, free: () => URL.revokeObjectURL(url) };
}

const canvasOf = (width, height) => Object.assign(document.createElement('canvas'), { width, height });

async function toJpeg(svg, width, height) {
  const { img, free } = await toImage(svg, width, height);
  const canvas = canvasOf(width, height);
  canvas.getContext('2d').drawImage(img, 0, 0, width, height);
  free();
  // Nicht mit toBlob: Chromium ruft dort manchmal nie zurück.
  const bytes = Uint8Array.from(atob(canvas.toDataURL('image/jpeg', 0.93).split(',')[1]), (c) => c.charCodeAt(0));
  return new Blob([bytes], { type: 'image/jpeg' });
}

/** Alle Bildpunkte verlustfrei gepackt. Gezeichnet wird in Streifen, weil eine einzige Fläche für Druckgrößen zu groß wäre. */
async function toPixels(svg, width, height) {
  const { img, free } = await toImage(svg, width, height);
  const step = Math.max(1, Math.floor(BAND_PIXELS / width));
  const canvas = canvasOf(width, step);
  const draw = canvas.getContext('2d', { willReadFrequently: true });
  const pack = new CompressionStream('deflate');
  const packed = new Response(pack.readable).arrayBuffer();
  const writer = pack.writable.getWriter();
  for (let y = 0; y < height; y += step) {
    const rows = Math.min(step, height - y);
    draw.drawImage(img, 0, -y, width, height);
    const { data } = draw.getImageData(0, 0, width, rows);
    const rgb = new Uint8Array(width * rows * 3);
    for (let from = 0, to = 0; from < data.length; from += 4) { rgb[to++] = data[from]; rgb[to++] = data[from + 1]; rgb[to++] = data[from + 2]; }
    await writer.write(rgb);
  }
  await writer.close();
  free();
  return new Uint8Array(await packed);
}

/** Ein PDF mit einer Seite in genau der gewählten Größe, darauf das Bild. */
function toPdf(pixels, { width, height, cm }) {
  const [W, H] = cm.map((n) => px((n / 2.54) * 72));
  const parts = [];
  const offsets = [];
  let at = 0;
  const write = (chunk) => { const bytes = typeof chunk === 'string' ? Uint8Array.from(chunk, (c) => c.charCodeAt(0)) : chunk; parts.push(bytes); at += bytes.length; };
  const object = (head, stream) => {
    offsets.push(at);
    write(`${offsets.length} 0 obj\n${head}\n`);
    if (stream) { write('stream\n'); write(stream); write('\nendstream\n'); }
    write('endobj\n');
  };
  const page = `q ${W} 0 0 ${H} 0 0 cm /Poster Do Q`;
  write('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
  object('<< /Type /Catalog /Pages 2 0 R >>');
  object('<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  object(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Contents 4 0 R /Resources << /XObject << /Poster 5 0 R >> >> >>`);
  object(`<< /Length ${page.length} >>`, page);
  object(`<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${pixels.length} >>`, pixels);
  const start = at;
  write(`xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`);
  return new Blob(parts, { type: 'application/pdf' });
}

const read = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } };
const store = (value) => { try { localStorage.setItem(KEY, JSON.stringify(value)); } catch { /* gilt dann nur für dieses Poster */ } };

/** Dialog „Als Poster“ zu denselben Daten wie mountShelf. */
export async function openPoster(data) {
  const state = { format: 'a3', wide: false, night: false, file: 'pdf', own: [50, 70], ...read() };
  if (state.format !== 'own' && !FORMATS[state.format]) state.format = 'a3';
  const pick = (key, label, options) => html`<div class="field"><span class="meta-label" id="poster-${key}">${label}</span>
    <div class="seg-group" role="group" aria-labelledby="poster-${key}">${options.map(([value, name]) => html`<button type="button" data-set="${key}" data-value="${value}" aria-pressed="${String(state[key]) === value}">${name}</button>`)}</div></div>`;
  const modal = openModal({
    title: 'Als Poster', size: 'wide', focus: '#poster-format',
    body: html`<div class="poster-tool">
      <div class="poster-sheet" data-sheet aria-live="polite"></div>
      <div class="stack">
        <div class="field"><label for="poster-format">Format</label><select class="select" id="poster-format">
          ${Object.entries(FORMATS).map(([key, [name]]) => html`<option value="${key}" ${state.format === key ? html`selected` : ''}>${name}</option>`)}
          <option value="own" ${state.format === 'own' ? html`selected` : ''}>Eigene Größe</option></select></div>
        <div class="form-grid" data-own>${['Breite', 'Höhe'].map((name, i) => html`<div class="field"><label for="poster-own-${i}">${name} in cm</label><input class="input" id="poster-own-${i}" type="number" inputmode="decimal" min="${MIN_CM}" max="${MAX_CM}" step="0.1" value="${state.own[i]}"></div>`)}</div>
        <div data-wide>${pick('wide', 'Ausrichtung', [['false', 'Hochformat'], ['true', 'Querformat']])}</div>
        ${pick('night', 'Papier', [['false', 'Hell'], ['true', 'Dunkel']])}
        ${pick('file', 'Datei', [['pdf', 'PDF zum Drucken'], ['jpg', 'Bild']])}
        <p class="meta-label" data-hint role="status"></p>
        <div class="form-actions"><button type="button" class="btn btn--primary" data-save>Poster sichern</button></div>
      </div></div>`,
  });
  const { el } = modal;
  const save = $('[data-save]', el);
  let made = null; // Fertige Datei, die nur noch auf das Tippen wartet.
  let shown = '';
  let turn = 0;

  const size = () => {
    if (state.format === 'own') return state.own;
    const [, a, b] = FORMATS[state.format];
    return state.wide ? [b, a] : [a, b];
  };
  const pixels = ([a, b]) => {
    const max = state.file === 'pdf' ? MAX_PIXELS : MAX_IMAGE;
    const dpi = Math.min(DPI, Math.sqrt(max / (a * b)) * 2.54);
    return { width: Math.round((a / 2.54) * dpi), height: Math.round((b / 2.54) * dpi), dpi: Math.floor(dpi) };
  };
  const valid = () => size().every((n) => n >= MIN_CM && n <= MAX_CM);

  const draw = async () => {
    const mine = ++turn;
    made = null;
    save.textContent = 'Poster sichern';
    save.disabled = !valid();
    $('[data-own]', el).hidden = state.format !== 'own';
    $('[data-wide]', el).hidden = state.format === 'own';
    for (const btn of el.querySelectorAll('[data-set]')) btn.setAttribute('aria-pressed', String(String(state[btn.dataset.set]) === btn.dataset.value));
    if (!valid()) { $('[data-hint]', el).textContent = `Breite und Höhe gehen von ${MIN_CM} bis ${MAX_CM} cm.`; return; }
    store(state);
    const cm = size();
    $('[data-hint]', el).textContent = `${cm.map((n) => nf.format(n)).join(' × ')} cm mit ${pixels(cm).dpi} Punkten je Zoll.`;
    try {
      assets ??= Promise.all([styles(), shelfFonts()]).then(([css]) => css);
      const css = await assets;
      if (mine !== turn || !el.isConnected) return;
      const svg = posterSvg(data, { width: cm[0], height: cm[1], night: state.night, css });
      const url = URL.createObjectURL(new Blob([svg.text], { type: 'image/svg+xml' }));
      render($('[data-sheet]', el), html`<img src="${url}" width="${Math.round(svg.width)}" height="${Math.round(svg.height)}" alt="Vorschau des Posters">`);
      if (shown) URL.revokeObjectURL(shown);
      shown = url;
    } catch (err) {
      assets = null;
      toast(err.message, { kind: 'error' });
    }
  };

  const make = async () => {
    const cm = size();
    const { width, height } = pixels(cm);
    const svg = posterSvg(data, { width: cm[0], height: cm[1], night: state.night, css: await assets });
    const blob = state.file === 'pdf' ? toPdf(await toPixels(svg, width, height), { width, height, cm }) : await toJpeg(svg, width, height);
    const name = ['poster', data.title, data.mark].filter(Boolean).join(' ').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 60);
    return new File([blob], `${name}.${state.file}`, { type: blob.type });
  };
  // Am Handy über das Teilen-Menü: Dort stehen „In Dateien sichern“ und „Drucken“.
  const hand = async (file) => {
    if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) { await navigator.share({ files: [file] }); return; }
    const link = Object.assign(document.createElement('a'), { href: URL.createObjectURL(file), download: file.name });
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
  };

  save.addEventListener('click', async () => {
    const mine = turn;
    save.disabled = true;
    if (!made) save.textContent = 'Wird gezeichnet …';
    try {
      const file = made ?? await make();
      if (mine !== turn) return;
      made = file;
      await hand(file);
      save.textContent = 'Poster sichern';
    } catch (err) {
      // Das Zeichnen dauert manchmal länger, als das Teilen-Menü nach dem Tippen wartet. Dann genügt ein zweites Tippen.
      if (err.name === 'NotAllowedError') save.textContent = 'Fertig, jetzt sichern';
      else { save.textContent = 'Poster sichern'; if (err.name !== 'AbortError') toast('Das Poster ließ sich nicht erstellen.', { kind: 'error' }); }
    } finally {
      if (mine === turn) save.disabled = false;
      // Ein gesperrter Knopf verliert den Fokus, dann ginge auch Escape ins Leere.
      if (document.activeElement === document.body) save.focus();
    }
  });
  el.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-set]');
    if (!btn) return;
    const { set, value } = btn.dataset;
    state[set] = set === 'file' ? value : value === 'true';
    draw();
  });
  $('#poster-format', el).addEventListener('change', (e) => { state.format = e.target.value; draw(); });
  for (const i of [0, 1]) $(`#poster-own-${i}`, el).addEventListener('input', (e) => { state.own = state.own.map((n, k) => (k === i ? Number(e.target.value) : n)); draw(); });
  modal.done.then(() => { turn += 1; if (shown) URL.revokeObjectURL(shown); });
  await draw();
  return modal;
}
