// Regal im Zeitraffer: Es füllt sich Werk für Werk, zum Ansehen und als Video zum Verschicken. Alles entsteht im Browser.
// Jedes Werk wird einmal als Bild gezeichnet und fällt dann an seinen Platz. Werke, die sich nicht verdecken, teilen sich ein Bild.
import { $, html, render } from './dom.js';
import { fileName, handFile, posterStyles, posterSvg, STORY, toImage } from './shelf-poster.js';
import { MONTHS } from './shelf-review.js';
import { shelfFonts, shelfTotals } from './shelf.js';
import { systemNight } from './theme.js';
import { openModal, toast } from './ui.js';

const PER_ITEM = 130; // Millisekunden je Werk, innerhalb der Grenzen für das Ganze.
const [MIN_FILL, MAX_FILL] = [3500, 16_000];
const [LEAD, HOLD, FALL] = [500, 2200, 380];
const MAX_ITEMS = 400;
// WhatsApp und Instagram nehmen nur MP4. Firefox kann nur WebM.
const TYPES = ['video/mp4;codecs=avc1.640028', 'video/mp4;codecs=avc1.42E01F', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm'];

const canvasOf = (width, height) => Object.assign(document.createElement('canvas'), { width, height });
const videoType = () => (typeof MediaRecorder === 'function' && HTMLCanvasElement.prototype.captureStream ? TYPES.find((t) => MediaRecorder.isTypeSupported(t)) : undefined);

/** Verteilt die Werke auf möglichst wenige Bilder, in denen sich keine zwei berühren. */
export function layersOf(boxes) {
  const layers = [];
  for (const box of boxes) {
    const free = layers.find((l) => (l.ends[box.row] ?? -Infinity) <= box.x);
    const layer = free ?? { items: new Set(), ends: [] };
    if (!free) layers.push(layer);
    layer.items.add(box.i);
    layer.ends[box.row] = box.x + box.w;
  }
  return layers.map((l) => l.items);
}

/** Bereitet den Film vor. Liefert { length, draw(ctx, ms) }, `length` in Millisekunden. */
async function prepareFilm(data, { night, sort, onStep }) {
  const [css] = await Promise.all([posterStyles(), shelfFonts(), document.fonts.load('600 30px "Instrument Sans"')]);
  const shown = { ...data, items: data.items.slice(-MAX_ITEMS) };
  const { width, height, safe } = STORY;
  const svg = (part) => posterSvg(shown, { width, height, night, sort, safe, css, part });
  const paint = async (part) => {
    const { img, free } = await toImage(svg(part), width, height);
    const canvas = canvasOf(width, height);
    canvas.getContext('2d').drawImage(img, 0, 0, width, height);
    free();
    onStep();
    return canvas;
  };
  const { place, width: w } = svg('sheet');
  const scale = width / w;
  const { boxes, items } = place;
  const layers = layersOf(boxes);
  onStep(layers.length + 2);
  const sheet = await paint('sheet');
  const caps = await paint('caps');
  const images = [];
  for (const layer of layers) images.push(await paint(layer));

  const fill = Math.min(MAX_FILL, Math.max(MIN_FILL, items.length * PER_ITEM));
  const start = (k) => LEAD + (fill * k) / items.length;
  const rect = (x, y, rw, rh) => [x + place.left, y + place.y, rw, rh].map((n) => Math.round(n * scale));
  const parts = boxes.flatMap((box) => {
    const item = { at: start(box.i), image: images[layers.findIndex((l) => l.has(box.i))], area: rect(box.x - 1, box.y - 1, box.w + 1, box.h + 2) };
    return box.last ? [item, { at: start(box.i) + 60, image: caps, area: rect(box.cap - 1, box.y - 40, place.depth + 3, box.h + 80) }] : [item];
  });
  const muted = night ? '#B5B1A8' : '#57544D';
  // Schon gelandete Werke liegen auf einer eigenen Fläche, sonst müsste jedes Bild alle neu zeichnen.
  const ground = canvasOf(width, height);
  const back = ground.getContext('2d');
  let landed = -1;
  const months = !sort && items.every((i) => i.month);

  // Unten stehen Summe und Monat nebeneinander. Die Schrift richtet sich nach dem längsten Stand, sonst spränge sie.
  const room = width - 2 * place.margin * scale;
  const face = (size) => `600 ${Math.floor(size)}px "Instrument Sans"`;
  const big = place.small * scale * 1.35;
  back.font = face(big);
  const size = Math.min(big, (big * room) / back.measureText(`${shelfTotals(items)}${months ? '   September' : ''}`).width);

  const draw = (ctx, ms) => {
    const done = parts.findIndex((p) => p.at + FALL > ms);
    const next = done < 0 ? parts.length : done;
    if (next < landed || landed < 0) { back.drawImage(sheet, 0, 0); landed = 0; }
    for (; landed < next; landed += 1) { const { image, area: [x, y, aw, ah] } = parts[landed]; back.drawImage(image, x, y, aw, ah, x, y, aw, ah); }
    ctx.globalAlpha = 1;
    ctx.drawImage(ground, 0, 0);
    for (const { at, image, area: [x, y, aw, ah] } of parts.slice(next)) {
      if (at > ms) break;
      const t = (ms - at) / FALL;
      ctx.globalAlpha = Math.min(1, t * 3);
      ctx.drawImage(image, x, y, aw, ah, x, y - Math.round((1 - t) ** 3 * 150), aw, ah);
    }
    ctx.globalAlpha = 1;
    const n = items.filter((_, k) => start(k) + FALL / 2 <= ms).length;
    ctx.fillStyle = muted;
    ctx.font = face(size);
    const y = Math.round(place.base * scale);
    ctx.textAlign = 'left';
    ctx.fillText(n ? shelfTotals(items.slice(0, n)) : '', Math.round(place.margin * scale), y);
    ctx.textAlign = 'right';
    if (months && n) ctx.fillText(MONTHS[items[n - 1].month - 1], width - Math.round(place.margin * scale), y);
  };
  return { length: LEAD + fill + FALL + HOLD, draw };
}

/** Dialog „Zeitraffer“ zu denselben Daten wie mountShelf. */
export async function openFilm(data, { sort = '' } = {}) {
  const type = videoType();
  const night = systemNight();
  const modal = openModal({
    title: 'Zeitraffer', size: 'small',
    body: html`<div class="stack">
      <div class="film-stage" data-stage><p class="meta-label" data-status role="status">Wird vorbereitet …</p></div>
      <div class="row film-actions" hidden>
        <button type="button" class="btn" data-play>Noch einmal</button>
        ${type ? html`<button type="button" class="btn btn--primary" data-save>Video sichern</button>` : ''}
      </div>
      <p class="meta-label" data-note role="status">${type ? '' : 'Dieser Browser kann keine Videos aufnehmen. Ansehen geht trotzdem.'}</p></div>`,
  });
  const { el } = modal;
  let open = true;
  let run = 0;
  let file = null;
  modal.done.then(() => { open = false; run += 1; });
  const note = $('[data-note]', el);

  let film;
  try {
    let [step, steps] = [0, 0];
    film = await prepareFilm(data, { night, sort, onStep: (all) => { if (all) steps = all; else step += 1; if (open) $('[data-status]', el).textContent = `Wird vorbereitet … ${Math.round((step / steps) * 100)} %`; } });
  } catch (err) {
    if (open) { modal.close(); toast(err.message || 'Der Zeitraffer ließ sich nicht erstellen.', { kind: 'error' }); }
    return;
  }
  if (!open) return;
  const canvas = canvasOf(STORY.width, STORY.height);
  canvas.className = 'film-canvas';
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', `Zeitraffer: ${[data.title, data.mark].filter(Boolean).join(' ')} füllt sich`);
  render($('[data-stage]', el), html``).append(canvas);
  $('.film-actions', el).hidden = false;
  const ctx = canvas.getContext('2d');
  /** Spielt einmal ab. true, wenn es bis zum Ende lief. */
  const play = () => new Promise((resolve) => {
    const mine = ++run;
    const from = performance.now();
    const tick = (now) => {
      if (mine !== run) { resolve(false); return; }
      const ms = Math.max(0, now - from);
      film.draw(ctx, Math.min(ms, film.length));
      if (ms >= film.length) resolve(true); else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });

  async function record() {
    const stream = canvas.captureStream(30);
    const recorder = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 8e6 });
    const chunks = [];
    recorder.addEventListener('dataavailable', (e) => { if (e.data.size) chunks.push(e.data); });
    const stopped = new Promise((resolve, reject) => { recorder.addEventListener('stop', resolve); recorder.addEventListener('error', () => reject(new Error('Die Aufnahme ist abgebrochen.'))); });
    recorder.start(1000);
    const whole = await play();
    recorder.stop();
    await stopped;
    for (const track of stream.getTracks()) track.stop();
    if (!whole) return null;
    const kind = type.startsWith('video/mp4') ? 'mp4' : 'webm';
    return new File(chunks, `${fileName('zeitraffer', data)}.${kind}`, { type: `video/${kind}` });
  }

  $('[data-play]', el).addEventListener('click', () => { note.textContent = ''; play(); });
  $('[data-save]', el)?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const both = [...el.querySelectorAll('.film-actions button')];
    for (const b of both) b.disabled = true;
    try {
      if (!file) { note.textContent = 'Das Video wird aufgenommen. Lass diese Seite so lange offen.'; file = await record(); }
      if (!file) return;
      await handFile(file);
      note.textContent = file.name.endsWith('webm') ? 'Gesichert als WebM. WhatsApp und Instagram nehmen nur MP4, das können Chrome und Safari.' : 'Gesichert.';
      btn.textContent = 'Video sichern';
    } catch (err) {
      // Nach der Aufnahme will das Teilen-Menü einen neuen Tipp.
      if (err.name === 'NotAllowedError') { btn.textContent = 'Fertig, jetzt sichern'; note.textContent = ''; } else if (err.name !== 'AbortError') { file = null; note.textContent = err.message; }
    } finally {
      for (const b of both) b.disabled = false;
      if (document.activeElement === document.body) btn.focus();
    }
  });
  play();
}
