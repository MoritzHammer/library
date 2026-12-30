// Tour durch die echten Seiten: hebt ein Element hervor und erklärt es. Fehlt ein Ziel, entfällt der Schritt.
// Braucht /kit/css/guide.css.
import { api } from './api.js';
import { $, html, render } from './dom.js';

const phone = matchMedia('(max-width: 960px)');
const WAIT_MS = 4000; // Nach einem Seitenwechsel laden Inhalte nach.
const WAIT_HERE_MS = 600;
const GAP = 12;

let running = false;

const visible = (sel) => [...document.querySelectorAll(sel)].find((el) => el.checkVisibility({ visibilityProperty: true }) && el.getClientRects().length);

async function waitFor(sel, ms) {
  const end = Date.now() + ms;
  for (;;) {
    const el = visible(sel);
    if (el || Date.now() > end) return el;
    await new Promise((r) => { setTimeout(r, 60); });
  }
}

/** steps: [{ route: '#/', sel: '#btn-add', title, text, only: 'phone' | 'desktop' }]. Endet auf der Seite, auf der sie begann. */
export async function startTour(steps) {
  if (running) return;
  running = true;
  const list = steps.filter((s) => !s.only || (s.only === 'phone') === phone.matches);
  const before = { hash: location.hash || '#/', focus: document.activeElement };
  const root = document.createElement('div');
  root.className = 'tour';
  render(root, html`<div class="tour-spot" aria-hidden="true"></div>
    <section class="tour-bubble stack" role="dialog" aria-modal="true" aria-labelledby="tour-title" aria-describedby="tour-text">
      <div class="row row--between"><span class="meta-label" data-count></span><button type="button" class="btn" data-end>Beenden</button></div>
      <div class="stack stack--tight" aria-live="polite"><h2 class="panel-title" id="tour-title"></h2><p class="body-copy" id="tour-text"></p></div>
      <div class="form-actions"><button type="button" class="btn" data-prev>Zurück</button><button type="button" class="btn btn--primary" data-next></button></div>
    </section>`);
  const others = [...document.body.children].filter((n) => !n.inert && !n.classList.contains('toast-stack') && n.tagName !== 'SCRIPT');
  document.body.append(root);
  for (const n of others) n.inert = true;

  const [spot, bubble] = root.children;
  const stop = new AbortController();
  let index = -1;
  let target = null;
  const missing = new Set();
  let busy = false;
  let finish;
  const done = new Promise((r) => { finish = r; });

  const place = () => {
    if (!target?.isConnected) return;
    const r = target.getBoundingClientRect();
    const set = (el, name, value) => el.style.setProperty(name, `${Math.round(value)}px`);
    set(spot, 'left', r.left - 6); set(spot, 'top', r.top - 6); set(spot, 'width', r.width + 12); set(spot, 'height', r.height + 12);
    // Am Handy sitzt die Erklärung unten, bei Zielen in der unteren Hälfte oben.
    bubble.classList.toggle('tour-bubble--top', phone.matches && r.top > innerHeight / 2);
    if (phone.matches) { bubble.style.removeProperty('left'); bubble.style.removeProperty('top'); return; }
    const [w, h] = [bubble.offsetWidth, bubble.offsetHeight];
    const fit = (v, size, max) => Math.max(GAP, Math.min(v, max - size - GAP));
    const below = r.bottom + GAP + h < innerHeight - GAP ? r.bottom + GAP + 6 : r.top - GAP - h - 6;
    set(bubble, 'left', fit(r.left + r.width / 2 - w / 2, w, innerWidth));
    set(bubble, 'top', fit(below, h, innerHeight));
  };

  const go = async (dir) => {
    if (busy) return;
    busy = true;
    for (let i = index + dir; i >= 0 && !stop.signal.aborted; i += dir) {
      const step = list[i];
      if (!step) { finish(); break; }
      if (missing.has(i)) continue;
      const moved = (location.hash || '#/') !== step.route;
      if (moved) location.hash = step.route;
      const el = await waitFor(step.sel, moved ? WAIT_MS : WAIT_HERE_MS);
      if (stop.signal.aborted) break;
      if (!el) { missing.add(i); continue; }
      [index, target] = [i, el];
      $('[data-count]', root).textContent = `Schritt ${i + 1} von ${list.length}`;
      $('#tour-title', root).textContent = step.title;
      $('#tour-text', root).textContent = step.text;
      $('[data-prev]', root).hidden = i === 0;
      $('[data-next]', root).textContent = i === list.length - 1 ? 'Fertig' : 'Weiter';
      el.scrollIntoView({ block: phone.matches || el.offsetHeight > innerHeight * 0.6 ? 'start' : 'center' });
      root.classList.add('is-ready');
      place();
      $('[data-next]', root).focus({ preventScroll: true });
      break;
    }
    busy = false;
  };

  const { signal } = stop;
  $('[data-end]', root).addEventListener('click', () => finish());
  $('[data-prev]', root).addEventListener('click', () => go(-1));
  $('[data-next]', root).addEventListener('click', () => go(1));
  root.addEventListener('keydown', (e) => {
    const act = { Escape: finish, ArrowRight: () => go(1), ArrowLeft: () => go(-1) }[e.key];
    if (act) { e.preventDefault(); e.stopPropagation(); act(); }
    if (e.key !== 'Tab') return;
    const items = [...bubble.querySelectorAll('button:not([hidden])')];
    if (document.activeElement === (e.shiftKey ? items[0] : items.at(-1))) { e.preventDefault(); items.at(e.shiftKey ? -1 : 0).focus(); }
  });
  addEventListener('resize', place, { signal });
  addEventListener('scroll', place, { signal, capture: true, passive: true });
  // Nachladendes verschiebt das Ziel.
  const watch = new ResizeObserver(place);
  watch.observe($('#main') ?? document.body);

  $('[data-end]', root).focus();
  await go(1);
  await done;
  stop.abort();
  watch.disconnect();
  root.remove();
  for (const n of others) n.inert = false;
  if ((location.hash || '#/') !== before.hash) location.hash = before.hash;
  else if (before.focus?.isConnected) before.focus.focus();
  running = false;
  api.put('/api/me/progress', { tour: true }).catch(() => { /* wird beim nächsten Mal wieder angeboten */ });
}
