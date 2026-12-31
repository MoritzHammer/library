// Darstellungs-Einstellungen in localStorage (`bib_ui_prefs`): Hintergrund (T73), Seitenleiste (T75) und Seitenbreite.
// Reine Gerätesache, kein Server-Request. ui-boot.js setzt die Werte vor dem ersten Paint
// und muss dieselben Regeln anwenden (Version `v`, Standard Seite rechts).

import { html, render } from '/kit/js/dom.js';
import { applyBackground, cleanBackground, initBackground, renderBackgroundPicker } from '/kit/js/backgrounds.js';
import { setSidebar } from '/kit/js/sidebar.js';
import { saveUiPref } from './ui-sync.js';

const KEY = 'bib_ui_prefs';
// Versionsfeld: 2 = gespeicherte Werte sind nur noch explizit gesetzte Abweichungen (ab Standard rechts).
const PREFS_VERSION = 2;
export const PAGE_WIDTHS = [
  ['schmal', 'Schmal'],
  ['standard', 'Standard'],
  ['breit', 'Breit'],
  ['voll', 'Volle Breite'],
];
const DEFAULTS = {
  bg: 'sanft',
  bgIntensity: 40,
  bgScale: 100,
  bgSeed: 1,
  sidebarDefault: 'open',
  sidebarSide: 'right',
  sidebarOpen: null,
  pageWidth: 'standard',
};

// Liest den gespeicherten Zustand ohne Standardwerte. Einmalige Migration (v 2): ältere Versionen
// speicherten alle Standardwerte mit, also auch sidebarSide 'left'. Dieser Wert wird verworfen.
function readRaw() {
  let stored = null;
  let raw = {};
  try {
    stored = localStorage.getItem(KEY);
    const parsed = JSON.parse(stored || '{}');
    raw = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    raw = {};
  }
  if (raw.v !== PREFS_VERSION) {
    if (raw.sidebarSide === 'left') delete raw.sidebarSide;
    raw.v = PREFS_VERSION;
    if (stored !== null) {
      try {
        localStorage.setItem(KEY, JSON.stringify(raw));
      } catch {
        // Gesperrter Speicher: die Migration gilt dann nur für diese Sitzung.
      }
    }
  }
  return raw;
}

export function readPrefs() {
  return { ...DEFAULTS, ...readRaw() };
}

// Speichert nur explizite Werte. Ein Wert, der dem Standard entspricht, wird nicht mitgespeichert.
export function writePrefs(patch) {
  const next = { ...readRaw(), ...patch, v: PREFS_VERSION };
  for (const key of Object.keys(patch)) {
    if (JSON.stringify(patch[key]) === JSON.stringify(DEFAULTS[key])) delete next[key];
  }
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Privater Modus oder gesperrter Speicher: Einstellung gilt dann nur für diese Sitzung.
  }
  saveUiPref({ uiPrefs: next });
  return { ...DEFAULTS, ...next };
}

// Hintergrund: Stile, Muster und Auswahl liefert das Kit, gespeichert wird hier (und damit auch am Server).
const savedBackground = (prefs = readPrefs()) => cleanBackground(
  { style: prefs.bg, intensity: prefs.bgIntensity, scale: prefs.bgScale, seed: prefs.bgSeed },
  DEFAULTS.bg,
);

export function initBackgroundPrefs() {
  initBackground({ read: savedBackground });
}

export function applyBackgroundPrefs(prefs = readPrefs()) {
  applyBackground(savedBackground(prefs));
}

// Seitenbreite (Leerraum links und rechts): wirkt über --wrap-max in navigation.css.
export function applyPageWidthPrefs(prefs = readPrefs()) {
  const w = PAGE_WIDTHS.some(([v]) => v === prefs.pageWidth) ? prefs.pageWidth : 'standard';
  document.documentElement.dataset.pageWidth = w;
}

export function renderBackgroundBlock(host) {
  render(host, html`
    <section class="panel settings-panel" id="sec-hintergrund">
      <h2 class="panel-title">Hintergrund</h2>
      <div data-bg-picker></div>
    </section>`);
  renderBackgroundPicker(host.querySelector('[data-bg-picker]'), {
    value: savedBackground(),
    onChange: ({ style, intensity, scale, seed }) => writePrefs({ bg: style, bgIntensity: intensity, bgScale: scale, bgSeed: seed }),
  });
}

// Abschnitt „Seitenbreite“ in den Generellen Einstellungen. Wirkt sofort.
export function renderPageWidthBlock(host) {
  const current = readPrefs().pageWidth;
  const valid = PAGE_WIDTHS.some(([v]) => v === current) ? current : 'standard';
  render(host, html`
    <section class="panel settings-panel" id="sec-seitenbreite">
      <div class="panel-head">
        <h2 class="panel-title">Seitenbreite</h2>
      </div>
      <p class="hint">Leerraum links und rechts neben dem Inhalt. Gilt sofort.</p>
      <div class="seg-group settings-width-group" role="group" aria-label="Seitenbreite">
        ${PAGE_WIDTHS.map(([val, lbl]) => html`<button type="button" data-page-width="${val}" aria-pressed="${val === valid}">${lbl}</button>`)}
      </div>
    </section>`);
  host.querySelector('.settings-width-group').addEventListener('click', (e) => {
    const btn = e.target instanceof Element ? e.target.closest('[data-page-width]') : null;
    if (!btn) return;
    const w = btn.dataset.pageWidth;
    writePrefs({ pageWidth: w });
    applyPageWidthPrefs();
    host.querySelectorAll('[data-page-width]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.pageWidth === w)));
  });
}

// ─── SEITENLEISTE (T75) ───
// Effektiver Zustand: gemerkter Schalter (`sidebarOpen`), sonst die Standardeinstellung.
export function applySidebarPrefs(prefs = readPrefs()) {
  const remembered = prefs.sidebarOpen !== null && prefs.sidebarOpen !== undefined;
  setSidebar({
    // Bis 1200 px nimmt die offene Leiste dem Inhalt zu viel Platz (kit/RULES.md).
    open: remembered ? Boolean(prefs.sidebarOpen) : prefs.sidebarDefault !== 'closed' && !window.matchMedia('(max-width: 1200px)').matches,
    side: prefs.sidebarSide === 'left' ? 'left' : 'right',
  }, { remember: false });
}

// Abschnitt „Seitenleiste“ in den Generellen Einstellungen. Wirkt sofort.
export function renderSidebarBlock(host) {
  const prefs = readPrefs();
  const right = prefs.sidebarSide !== 'left';
  render(host, html`
    <section class="panel settings-panel" id="sec-seitenleiste">
      <div class="panel-head">
        <h2 class="panel-title">Seitenleiste</h2>
      </div>
      <p class="hint">Suche, Ansicht und Aktionen. Die Auswahl gilt sofort.</p>
      <label class="checkbox-row">
        <input type="checkbox" id="sb-default-open" ${prefs.sidebarDefault !== 'closed' ? 'checked' : ''} />
        <span>Standardmäßig eingeblendet</span>
      </label>
      <div class="field settings-sb-side u-mt-s3">
        <span class="field-legend">Seite</span>
        <div class="seg-group" role="group" aria-label="Seite der Seitenleiste">
          <button type="button" data-sb-side="left" aria-pressed="${!right}">Links</button>
          <button type="button" data-sb-side="right" aria-pressed="${right}">Rechts</button>
        </div>
      </div>
    </section>`);

  host.querySelector('#sb-default-open').addEventListener('change', (e) => {
    writePrefs({ sidebarDefault: e.target.checked ? 'open' : 'closed', sidebarOpen: null });
    applySidebarPrefs();
  });
  host.querySelector('.settings-sb-side .seg-group').addEventListener('click', (e) => {
    const btn = e.target instanceof Element ? e.target.closest('[data-sb-side]') : null;
    if (!btn) return;
    const side = btn.dataset.sbSide === 'left' ? 'left' : 'right';
    writePrefs({ sidebarSide: side });
    applySidebarPrefs();
    host.querySelectorAll('[data-sb-side]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.sbSide === side)));
  });
}
