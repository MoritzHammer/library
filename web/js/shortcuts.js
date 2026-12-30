// Tastenbefehle der App. Eine Datenliste beschreibt Taste, Beschreibung, Aktion und das zugehörige
// Element. Die Elemente bekommen den Befehl im Tooltip (title) und in aria-keyshortcuts.
// Feste Regel: `/` (Suche) und Strg+K gehören zu global-search.js, `u` (Upload) zu app.js.
import { html, render } from '/kit/js/dom.js';
import { openModal, $ } from './ui.js';

const CHORD_MS = 1200;

let hooks = { addBook: () => {}, surprise: () => {}, setView: () => {}, getView: () => 'shelves' };
let chordPending = false;
let chordTimer = 0;

function visible(el) {
  return Boolean(el) && el.getClientRects().length > 0;
}

// Klickt das erste sichtbare Element aus der Liste der Selektoren.
function clickVisible(selectors) {
  for (const sel of selectors) {
    const el = [...document.querySelectorAll(sel)].find(visible);
    if (el) { el.click(); return true; }
  }
  return false;
}

function tabVisible(tab) {
  const el = document.querySelector(`[data-tab="${tab}"]`);
  return Boolean(el) && !el.hidden && visible(el);
}

function go(hash) {
  if (location.hash !== hash) location.hash = hash;
}

function toggleMode() {
  const nightOn = document.querySelector('[data-theme="night"][aria-pressed="true"]');
  clickVisible([`[data-theme="${nightOn ? 'day' : 'night'}"]`]);
}

function toggleView() {
  hooks.setView(hooks.getView() === 'shelves' ? 'grid' : 'shelves');
}

// Datenliste. `keys` ist die Tastenfolge, `sel` das Element für den Tooltip, `visible` prüft Sichtbarkeit.
export const SHORTCUTS = [
  { keys: 'g u', desc: 'Übersicht', sel: '[data-tab="dashboard"]', run: () => go('#/dashboard') },
  { keys: 'g b', desc: 'Bücher', sel: '[data-tab="overview"]', run: () => go('#/') },
  { keys: 'g e', desc: 'Entdecken', sel: '[data-tab="discover"]', run: () => go('#/discover') },
  { keys: 'g z', desc: 'Zitate', sel: '[data-tab="quotes"]', run: () => go('#/quotes') },
  { keys: 'g t', desc: 'Tagebuch', sel: '[data-tab="tagebuch"]', run: () => go('#/tagebuch') },
  { keys: 'g k', desc: 'Lesekreis', sel: '[data-tab="circle"]', visible: () => tabVisible('circle'), run: () => go('#/circle') },
  { keys: 'g s', desc: 'Statistik', sel: '[data-tab="stats"]', run: () => go('#/stats') },
  { keys: '/', desc: 'Suche', sel: '#gs-input', run: null },
  { keys: 'n', desc: 'Buch hinzufügen', sel: '#btn-open-add', run: () => hooks.addBook() },
  { keys: 'm', desc: 'Menü ein- oder ausblenden', sel: '#btn-sidebar-toggle', run: () => clickVisible(['#btn-sidebar-toggle']) },
  { keys: 'r', desc: 'Regale oder Normalansicht', sel: '[data-sb-view]', run: toggleView },
  { keys: 't', desc: 'Tag oder Nacht', sel: '[data-theme="night"]', run: toggleMode },
  { keys: 'z', desc: 'Zufallsbuch', sel: '#btn-surprise', run: () => hooks.surprise() },
  { keys: '?', desc: 'Diese Übersicht', sel: null, run: () => openShortcutsDialog() },
];

const keyLabel = (keys) => keys.split(' ').map((k) => k.toUpperCase()).join(', ');

// Setzt den Tooltip eines Elements. Der Originaltext wird nur neu gemerkt, wenn die App ihn selbst geändert hat.
function decorate(el, sc) {
  const suffix = ` (${keyLabel(sc.keys)})`;
  el.setAttribute('aria-keyshortcuts', sc.keys);
  const current = el.getAttribute('title') || '';
  if (el.dataset.kbApplied !== undefined && current === el.dataset.kbApplied) return;
  const base = current.endsWith(suffix) ? current.slice(0, -suffix.length) : current;
  const next = base ? `${base}${suffix}` : keyLabel(sc.keys);
  el.dataset.kbApplied = next;
  el.setAttribute('title', next);
}

function decorateAll(root = document) {
  for (const sc of SHORTCUTS) {
    if (!sc.sel) continue;
    root.querySelectorAll(sc.sel).forEach((el) => decorate(el, sc));
  }
}

function decorateFromEvent(e) {
  if (!(e.target instanceof Element)) return;
  for (const sc of SHORTCUTS) {
    if (!sc.sel) continue;
    const el = e.target.closest(sc.sel);
    if (el) decorate(el, sc);
  }
}

function isTyping(target) {
  return target instanceof Element && Boolean(target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])'));
}

function modalOpen() {
  return !document.getElementById('modal-backdrop')?.hidden;
}

function consume(e) {
  e.preventDefault();
  e.stopImmediatePropagation();
}

function onKeydown(e) {
  if (document.body.classList.contains('is-guided')) return;
  if (e.isComposing || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
  if (isTyping(e.target) || modalOpen()) return;
  if (location.hash.startsWith('#/read/')) return;
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;

  if (chordPending) {
    chordPending = false;
    clearTimeout(chordTimer);
    const hit = SHORTCUTS.find((s) => s.keys === `g ${key}`);
    if (hit?.run && (!hit.visible || hit.visible())) {
      consume(e);
      hit.run();
    }
    return;
  }
  if (key === 'g') {
    chordPending = true;
    chordTimer = setTimeout(() => { chordPending = false; }, CHORD_MS);
    return;
  }
  const hit = SHORTCUTS.find((s) => s.keys === key);
  if (hit?.run && (!hit.visible || hit.visible())) {
    consume(e);
    hit.run();
  }
}

function renderListHtml() {
  return html`<ul class="shortcut-list">${SHORTCUTS.map((s) => html`
    <li class="shortcut-row"><kbd class="shortcut-key">${keyLabel(s.keys)}</kbd><span>${s.desc}</span></li>`)}
  </ul>
  <p class="u-m-0 u-mt-s3 meta-label">Tastenbefehle wirken nicht in Eingabefeldern, bei offenem Fenster und im Reader.</p>`;
}

/** Öffnet die Übersicht aller Tastenbefehle. */
export function openShortcutsDialog() {
  openModal('Tastenbefehle', (body) => { render(body, html`${renderListHtml()}`); });
}

/** Block für die Generellen Einstellungen. */
export function renderShortcutsBlock(host) {
  render(host, html`
    <section class="panel settings-panel" id="sec-tastenbefehle">
      <div class="panel-head">
        <h2 class="panel-title">Tastenbefehle</h2>
      </div>
      <p class="hint">Schneller navigieren mit der Tastatur.</p>
      <button type="button" class="btn btn--outline btn--sm" id="btn-show-shortcuts" title="Alle Tastenbefehle anzeigen">Tastenbefehle (?)</button>
    </section>`);
  $('#btn-show-shortcuts', host)?.addEventListener('click', () => openShortcutsDialog());
}

/** Einmal beim App-Start (nur angemeldet). */
export function initShortcuts(options = {}) {
  hooks = { ...hooks, ...options };
  const noHover = window.matchMedia?.('(hover: none)').matches;
  if (!noHover) {
    decorateAll();
    document.addEventListener('pointerover', decorateFromEvent, true);
    document.addEventListener('focusin', decorateFromEvent, true);
  }
  window.addEventListener('keydown', onKeydown, true);
}
