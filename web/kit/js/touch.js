// Handy-Gefühl: langer Druck, Aktionen als Blatt von unten, Vibration.
import { $, html, render } from './dom.js';
import { openModal, toast } from './ui.js';

const KEY = 'mh_haptics';
const HOLD_MS = 460;
const SLOP = 10;
const PATTERNS = { tap: [12], press: [18], success: [14, 40, 22], error: [30, 50, 30] };
const apple = /iPhone|iPad/.test(navigator.userAgent);
const canVibrate = apple || typeof navigator.vibrate === 'function';

const enabled = () => { try { return localStorage.getItem(KEY) !== 'off'; } catch { return true; } };

let tick = null;
/** Safari kennt navigator.vibrate nicht. Ein umgelegter Schalter gibt dort denselben kurzen Impuls. */
function appleTick() {
  if (!tick) {
    tick = document.createElement('label');
    tick.className = 'visually-hidden';
    tick.setAttribute('aria-hidden', 'true');
    render(tick, html`<input type="checkbox" switch tabindex="-1">`);
    document.body.append(tick);
  }
  tick.click();
}

/** Kurzer Impuls: 'tap', 'press', 'success' oder 'error'. Nur nach einer Berührung und nie als einziges Zeichen. */
export function haptic(kind = 'tap') {
  if (!enabled()) return;
  const pattern = PATTERNS[kind];
  if (apple) pattern.filter((_, i) => i % 2 === 0).forEach((_, i) => setTimeout(appleTick, i * 90));
  else navigator.vibrate?.(pattern);
}

/**
 * Langer Druck auf Elemente mit der Klasse .pressable in root. Rechtsklick und Kontexttaste tun dasselbe.
 * Der normale Tipp bleibt ein click und wird nach einem langen Druck unterdrückt.
 */
export function onLongPress(root, handler, { signal } = {}) {
  let timer = null;
  let start = null;
  let held = false;
  // Nur nach einer Berührung folgt noch ein click, den es zu unterdrücken gilt.
  const fire = (el, e) => { held = Boolean(start); stop(); haptic('press'); handler(el, e); };
  const stop = () => {
    clearTimeout(timer);
    timer = null;
    start?.el.classList.remove('is-pressing');
    start = null;
  };
  const release = () => { stop(); setTimeout(() => { held = false; }, 50); };
  const on = (type, fn, target = root) => target.addEventListener(type, fn, { signal, capture: target === window });

  on('pointerdown', () => { held = false; }, window);
  on('pointerdown', (e) => {
    const el = e.target.closest('.pressable');
    if (!el || e.pointerType === 'mouse' || !e.isPrimary) { stop(); return; }
    start = { el, x: e.clientX, y: e.clientY };
    el.classList.add('is-pressing');
    timer = setTimeout(() => fire(el, e), HOLD_MS);
  });
  on('pointermove', (e) => { if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > SLOP) stop(); });
  // Am Fenster: Beim Loslassen liegt vielleicht schon das Blatt darüber.
  on('pointerup', release, window);
  on('pointercancel', release, window);
  on('click', (e) => { if (held) { held = false; e.preventDefault(); e.stopPropagation(); } }, window);
  on('contextmenu', (e) => {
    const el = e.target.closest('.pressable');
    if (!el) return;
    e.preventDefault();
    if (!held) fire(el, e);
  });
}

/** Aktionen zu einem Objekt: [{ label, run, danger }]. Jede gibt es auch auf einem sichtbaren Weg, siehe RULES.md. */
export async function openActions({ title, items }) {
  const modal = openModal({
    title, size: 'small',
    body: html`<ul class="list">${items.map((item, i) => html`<li><button type="button" class="list-row ${item.danger ? 'is-danger' : ''}" data-act="${i}"><span class="list-row-title">${item.label}</span></button></li>`)}</ul>`,
  });
  modal.el.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-act]');
    if (btn) modal.close(items[btn.dataset.act]);
  });
  const chosen = await modal.done;
  try { await chosen?.run(); } catch (err) { toast(err?.message || 'Das hat nicht geklappt.', { kind: 'error' }); }
}

/** Block für „Darstellung“. */
export const hapticsBlock = () => ({
  id: 'sec-vibration', title: 'Vibration', hint: 'Kurzer Impuls, wenn etwas erledigt ist. Gilt nur auf diesem Gerät.',
  render: (host) => {
    if (!canVibrate || !navigator.maxTouchPoints) { render(host, html`<p class="body-copy">Dieses Gerät kann nicht vibrieren.</p>`); return; }
    render(host, html`<label class="checkbox-row"><input type="checkbox"><span>Eingeschaltet</span></label>`);
    const input = $('input', host);
    input.checked = enabled();
    input.addEventListener('change', () => {
      try { localStorage.setItem(KEY, input.checked ? 'on' : 'off'); } catch { /* gilt dann nicht */ }
      haptic('success');
    });
  },
});
