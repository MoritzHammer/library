// Umschalter: <div class="seg-group"> mit Knöpfen data-theme="day|night|system" und auf Wunsch "bunt".
// Bunt liegt über Tag oder Nacht und braucht /kit/css/bunt.css. Tag, Nacht und System beenden Bunt.
// Öffentliche Seiten tragen <html data-guest="wahl">: Sie beginnen mit dem Gerät, eine Wahl gilt bis zum Verlassen.
// Ereignis: 'kit:theme' nach jedem Wechsel, zum Beispiel für Hintergrund und Reader.
import { html } from './dom.js';

const KEY = 'mh_theme';
const BUNT_KEY = 'mh_bunt';
const dark = matchMedia('(prefers-color-scheme: dark)');

const guest = document.documentElement.hasAttribute('data-guest');
let visit = 'system'; // Wahl auf einer öffentlichen Seite

/** Hell oder dunkel nach dem Gerät, zum Beispiel für Bilder zum Weitergeben. */
export const systemNight = () => dark.matches;

function store(key, value) {
  if (guest) { if (key === KEY) visit = value ?? 'system'; return; }
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch { /* gilt dann nur bis zum Neuladen */ }
}

export function getTheme() {
  if (guest) return visit;
  try { return localStorage.getItem(KEY) || 'system'; } catch { return 'system'; }
}

export const isBunt = () => document.documentElement.classList.contains('is-bunt');

function paint(choice) {
  const night = choice === 'system' ? dark.matches : choice === 'night';
  const root = document.documentElement;
  root.classList.toggle('is-night', night);
  const paper = getComputedStyle(root).getPropertyValue('--paper').trim();
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', paper);
  syncThemeButtons(choice);
  dispatchEvent(new CustomEvent('kit:theme'));
}

export function syncThemeButtons(choice = getTheme()) {
  const active = isBunt() ? 'bunt' : choice;
  for (const btn of document.querySelectorAll('button[data-theme]')) {
    btn.setAttribute('aria-pressed', String(btn.dataset.theme === active));
  }
}

/** Name des sichtbaren Modus, zum Beispiel für die Liste der Einstellungen. */
export const themeLabel = () => (isBunt() ? 'Bunt' : { day: 'Tag', night: 'Nacht' }[getTheme()] ?? 'System');

/** Der eine Umschalter für „Mehr“, Einstellungen und Seitenleiste. Danach syncThemeButtons() aufrufen. */
export const themeSwitch = () => html`
  <div class="seg-group" role="group" aria-label="Darstellung">
    <button type="button" data-theme="day">Tag</button><button type="button" data-theme="night">Nacht</button>
    <button type="button" data-theme="system">System</button><button type="button" data-theme="bunt">Bunt</button>
  </div>`;

export function setBunt(on) {
  document.documentElement.classList.toggle('is-bunt', on);
  store(BUNT_KEY, on ? '1' : null);
  paint(getTheme());
}

export function setTheme(choice) {
  store(KEY, choice === 'system' ? null : choice);
  document.documentElement.classList.remove('is-bunt');
  store(BUNT_KEY, null);
  paint(choice);
}

export function initTheme() {
  paint(getTheme());
  dark.addEventListener('change', () => { if (getTheme() === 'system') paint('system'); });
  document.addEventListener('click', (e) => {
    const btn = e.target instanceof Element ? e.target.closest('button[data-theme]') : null;
    if (!btn) return;
    if (btn.dataset.theme === 'bunt') setBunt(!isBunt());
    else setTheme(btn.dataset.theme);
  });
}
