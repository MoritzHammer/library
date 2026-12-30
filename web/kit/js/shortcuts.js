// Tastenbefehle. Eine Liste beschreibt sie, daraus entstehen Übersicht, Tooltips und der Block unter „Hilfe“.
import { $, html, render } from './dom.js';
import { setTheme } from './theme.js';
import { openModal } from './ui.js';

const KEY = 'mh_shortcuts';
const CHORD_MS = 1200;
let list = [];

const enabled = () => { try { return localStorage.getItem(KEY) !== 'off'; } catch { return true; } };
const label = (keys) => keys.split(' ').map((k) => k.toUpperCase());
const typing = (el) => el instanceof Element && Boolean(el.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])'));

const overview = () => html`
  <ul class="list">${list.map((s) => html`
    <li class="list-row"><span class="grow body-copy">${s.label}</span><span class="row">${label(s.keys).map((k) => html`<kbd class="kbd">${k}</kbd>`)}</span></li>`)}</ul>
  <p class="hint">Sie wirken nicht in Eingabefeldern, bei offenem Dialog und im Reader.</p>`;

export const openShortcuts = () => openModal({ title: 'Tastenbefehle', size: 'small', body: overview() });

/**
 * Einmal beim Start. items: [{ keys: 'n', label: 'Film hinzufügen', run, sel: '#btn-add' }], zwei Tasten nacheinander als 'g s'.
 * sel ist das Element, das dasselbe tut: Es bekommt den Befehl in den Tooltip.
 * „t“ für Tag und Nacht und „?“ für die Übersicht sind immer dabei.
 */
export function initShortcuts(items) {
  list = [
    ...items,
    { keys: 't', label: 'Tag oder Nacht', run: () => setTheme(document.documentElement.classList.contains('is-night') ? 'day' : 'night') },
    { keys: '?', label: 'Diese Übersicht', run: openShortcuts },
  ];
  const all = list.map((s) => s.keys);
  const clash = all.find((k, i) => all.indexOf(k) !== i || all.some((other) => other.startsWith(`${k} `)));
  if (clash) throw new Error(`Tastenbefehl „${clash}“ ist doppelt vergeben.`);
  for (const { sel, keys } of list) {
    const el = sel && $(sel);
    if (!el) continue;
    el.setAttribute('aria-keyshortcuts', keys);
    el.title = `${el.title || el.textContent.trim()} (${label(keys).join(', ')})`;
  }

  let first = '';
  let timer = null;
  addEventListener('keydown', (e) => {
    if (!enabled() || e.defaultPrevented || e.isComposing || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
    if (typing(e.target) || $('.modal-backdrop, .tour') || document.documentElement.classList.contains('is-reading')) return;
    if (e.key.length !== 1) return;
    const keys = `${first}${e.key.toLowerCase()}`;
    clearTimeout(timer);
    first = '';
    const hit = list.find((s) => s.keys === keys);
    if (hit) { e.preventDefault(); hit.run(); return; }
    if (all.some((k) => k.startsWith(`${keys} `))) {
      first = `${keys} `;
      timer = setTimeout(() => { first = ''; }, CHORD_MS);
    }
  });
}

/** Block für „Hilfe“, nur am Desktop. Abschaltbar, weil einzelne Tasten bei Spracheingabe stören können. */
export const shortcutsBlock = () => ({
  id: 'sec-tastenbefehle', title: 'Tastenbefehle', hint: 'Schneller ans Ziel mit der Tastatur.', desktop: true,
  render: (host) => {
    render(host, html`<div class="stack">
      <label class="checkbox-row"><input type="checkbox"><span>Eingeschaltet</span></label>
      <div><button type="button" class="btn">Alle anzeigen</button></div></div>`);
    const input = $('input', host);
    input.checked = enabled();
    input.addEventListener('change', () => { try { localStorage.setItem(KEY, input.checked ? 'on' : 'off'); } catch { /* gilt dann nicht */ } });
    $('button', host).addEventListener('click', openShortcuts);
  },
});
