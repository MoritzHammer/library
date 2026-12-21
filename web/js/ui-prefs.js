// Darstellungs-Einstellungen in localStorage (`bib_ui_prefs`): Hintergrund (T73), Seitenleiste (T75) und Seitenbreite.
// Reine Gerätesache, kein Server-Request. ui-boot.js setzt die Werte vor dem ersten Paint
// und muss dieselben Regeln anwenden (Version `v`, Standard Seite rechts).

import { esc } from './ui.js';
import { SVG_STYLES, updateBgPattern, previewUrl, wireBgPattern } from './bg-patterns.js';
import { saveUiPref } from './ui-sync.js';

const KEY = 'bib_ui_prefs';
// Versionsfeld: 2 = gespeicherte Werte sind nur noch explizit gesetzte Abweichungen (ab Standard rechts).
const PREFS_VERSION = 2;
export const BG_GROUPS = [
  ['Verläufe', [
    ['schlicht', 'Schlicht'], ['sanft', 'Sanft'], ['warm', 'Warm'], ['kuehl', 'Kühl'],
    ['bauhaus', 'Bauhaus'], ['aurora', 'Aurora'], ['sonnenuntergang', 'Sonnenuntergang'],
  ]],
  ['Muster', [
    ['raster', 'Raster'], ['punkte', 'Punkte'], ['wellen', 'Wellen'], ['konfetti', 'Konfetti'],
    ['papier', 'Papier'], ['terrazzo', 'Terrazzo'], ['memphis', 'Memphis'], ['blasen', 'Blasen'],
    ['buchstaben', 'Buchstaben'],
  ]],
  ['Szenen', [
    ['buecherregal', 'Bücherregal'], ['weltraum', 'Weltraum'], ['dschungel', 'Dschungel'],
    ['lesezeichen', 'Lesezeichen'], ['papierflieger', 'Papierflieger'], ['regen', 'Regen'],
    ['berge', 'Berge'], ['katzen', 'Katzen'],
  ]],
];
export const BG_STYLES = BG_GROUPS.flatMap(([, items]) => items);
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

function clampInt(v, min, max, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.round(Math.min(max, Math.max(min, n)));
}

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

export function applyBackgroundPrefs(prefs = readPrefs()) {
  const root = document.documentElement;
  const bg = BG_STYLES.some(([v]) => v === prefs.bg) ? prefs.bg : 'sanft';
  const intensity = clampInt(prefs.bgIntensity, 0, 100, 40);
  root.dataset.bg = bg;
  root.dataset.bgKind = SVG_STYLES[bg] ? 'svg' : '';
  root.style.setProperty('--bg-int', String(intensity));
  wireBgPattern(() => applyBackgroundPrefs(readPrefs()));
  updateBgPattern({
    style: bg,
    intensity,
    scale: clampInt(prefs.bgScale, 50, 300, 100),
    seed: clampInt(prefs.bgSeed, 1, 99999, 1),
  });
}

// Seitenbreite (Leerraum links und rechts): wirkt über --wrap-max in style.css.
export function applyPageWidthPrefs(prefs = readPrefs()) {
  const w = PAGE_WIDTHS.some(([v]) => v === prefs.pageWidth) ? prefs.pageWidth : 'standard';
  document.documentElement.dataset.pageWidth = w;
}

// Die ersten Stile sind sofort sichtbar; „Alle anzeigen“ zeigt den Rest gruppiert.
const BG_FIRST = ['sanft', 'schlicht', 'bauhaus', 'warm', 'raster', 'buecherregal'];

function bgTilesHtml(items, current) {
  return items.map(([val, lbl]) => `<button type="button" class="bg-choice" data-bg-choice="${val}" aria-pressed="${val === current}" title="Hintergrund: ${esc(lbl)}"><span class="bg-tile" data-bg-preview="${val}" aria-hidden="true"></span><span class="bg-choice-lbl">${esc(lbl)}</span></button>`).join('');
}

// Hintergrund-Auswahl als Vorschau-Kacheln. Muster-Kacheln zeigen einen echten Ausschnitt.
export function renderBackgroundBlock(host) {
  const prefs = readPrefs();
  const current = BG_STYLES.some(([v]) => v === prefs.bg) ? prefs.bg : 'sanft';
  const intensity = clampInt(prefs.bgIntensity, 0, 100, 40);
  const scale = clampInt(prefs.bgScale, 50, 300, 100);
  const firstItems = BG_FIRST.map((v) => BG_STYLES.find(([k]) => k === v));
  // Ist der gewählte Stil nicht unter den ersten, öffnet sich die volle Auswahl von selbst.
  let showAll = !BG_FIRST.includes(current);
  host.innerHTML = `
    <section class="panel settings-panel" id="sec-hintergrund">
      <h2 class="panel-title">Hintergrund</h2>
      <div class="settings-bg-group" id="bg-choices" role="group" aria-label="Hintergrund"></div>
      <button type="button" class="btn btn--outline btn--sm settings-bg-all" id="bg-toggle-all" aria-expanded="${showAll}">${showAll ? 'Weniger anzeigen' : `Alle anzeigen (${BG_STYLES.length})`}</button>
      <div class="field settings-bg-intensity">
        <label for="bg-intensity">Stärke <output id="bg-intensity-out" for="bg-intensity">${intensity}</output></label>
        <input type="range" id="bg-intensity" min="0" max="100" step="5" value="${intensity}" aria-describedby="bg-intensity-out" />
      </div>
      <div class="field settings-bg-scale" ${SVG_STYLES[current] ? '' : 'hidden'}>
        <label for="bg-scale">Mustergröße <output id="bg-scale-out" for="bg-scale">${scale} %</output></label>
        <input type="range" id="bg-scale" min="50" max="300" step="10" value="${scale}" aria-describedby="bg-scale-out" />
        <button type="button" class="btn btn-small" id="bg-reshuffle">Neu mischen</button>
      </div>
    </section>`;

  const choices = host.querySelector('#bg-choices');
  const toggleAll = host.querySelector('#bg-toggle-all');
  const paint = (selected) => {
    if (showAll) {
      choices.innerHTML = BG_GROUPS.map(([label, items]) => `
        <h3 class="meta-label bg-group-label">${esc(label)}</h3>
        <div class="bg-choices-row">${bgTilesHtml(items, selected)}</div>`).join('');
    } else {
      choices.innerHTML = `<div class="bg-choices-row">${bgTilesHtml(firstItems, selected)}</div>`;
    }
    // Vorschau-Muster nach dem Rendern setzen (CSS-Verläufe kommen aus style.css).
    choices.querySelectorAll('[data-bg-preview]').forEach((tile) => {
      const val = tile.dataset.bgPreview;
      if (SVG_STYLES[val]) tile.style.backgroundImage = previewUrl(val);
    });
    toggleAll.setAttribute('aria-expanded', String(showAll));
    toggleAll.textContent = showAll ? 'Weniger anzeigen' : `Alle anzeigen (${BG_STYLES.length})`;
  };
  paint(current);

  const syncPressed = (choice) => {
    choices.querySelectorAll('[data-bg-choice]').forEach((b) => {
      b.setAttribute('aria-pressed', String(b.dataset.bgChoice === choice));
    });
    host.querySelector('.settings-bg-scale').hidden = !SVG_STYLES[choice];
  };
  toggleAll.addEventListener('click', () => {
    showAll = !showAll;
    paint(readPrefs().bg);
  });
  choices.addEventListener('click', (e) => {
    const btn = e.target instanceof Element ? e.target.closest('[data-bg-choice]') : null;
    if (!btn) return;
    writePrefs({ bg: btn.dataset.bgChoice });
    applyBackgroundPrefs();
    syncPressed(btn.dataset.bgChoice);
  });
  const range = host.querySelector('#bg-intensity');
  const out = host.querySelector('#bg-intensity-out');
  range.addEventListener('input', () => {
    const v = clampInt(range.value, 0, 100, 40);
    out.textContent = String(v);
    document.documentElement.style.setProperty('--bg-int', String(v));
    applyBackgroundPrefs({ ...readPrefs(), bgIntensity: v });
  });
  range.addEventListener('change', () => {
    writePrefs({ bgIntensity: clampInt(range.value, 0, 100, 40) });
  });
  const scaleRange = host.querySelector('#bg-scale');
  const scaleOut = host.querySelector('#bg-scale-out');
  scaleRange.addEventListener('input', () => {
    const v = clampInt(scaleRange.value, 50, 300, 100);
    scaleOut.textContent = `${v} %`;
    applyBackgroundPrefs({ ...readPrefs(), bgScale: v });
  });
  scaleRange.addEventListener('change', () => {
    writePrefs({ bgScale: clampInt(scaleRange.value, 50, 300, 100) });
  });
  host.querySelector('#bg-reshuffle').addEventListener('click', () => {
    writePrefs({ bgSeed: 1 + Math.floor(Math.random() * 99998) });
    applyBackgroundPrefs();
  });
}

// Abschnitt „Seitenbreite“ in den Generellen Einstellungen. Wirkt sofort.
export function renderPageWidthBlock(host) {
  const current = readPrefs().pageWidth;
  const valid = PAGE_WIDTHS.some(([v]) => v === current) ? current : 'standard';
  host.innerHTML = `
    <section class="panel settings-panel" id="sec-seitenbreite">
      <div class="panel-head">
        <h2 class="panel-title">Seitenbreite</h2>
      </div>
      <p class="hint">Leerraum links und rechts neben dem Inhalt. Gilt sofort.</p>
      <div class="seg-group settings-width-group" role="group" aria-label="Seitenbreite">
        ${PAGE_WIDTHS.map(([val, lbl]) => `<button type="button" data-page-width="${val}" aria-pressed="${val === valid}">${esc(lbl)}</button>`).join('')}
      </div>
    </section>`;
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
  const root = document.documentElement;
  root.dataset.sidebarSide = prefs.sidebarSide === 'left' ? 'left' : 'right';
  const remembered = prefs.sidebarOpen === null || prefs.sidebarOpen === undefined;
  const open = remembered ? prefs.sidebarDefault !== 'closed' : Boolean(prefs.sidebarOpen);
  root.dataset.sidebar = open ? 'open' : 'closed';
}

// Abschnitt „Seitenleiste“ in den Generellen Einstellungen. Wirkt sofort.
export function renderSidebarBlock(host) {
  const prefs = readPrefs();
  const right = prefs.sidebarSide !== 'left';
  host.innerHTML = `
    <section class="panel settings-panel" id="sec-seitenleiste">
      <div class="panel-head">
        <h2 class="panel-title">Seitenleiste</h2>
      </div>
      <p class="hint">Suche, Ansicht und Aktionen. Die Auswahl gilt sofort.</p>
      <label class="checkbox-row">
        <input type="checkbox" id="sb-default-open" ${prefs.sidebarDefault !== 'closed' ? 'checked' : ''} />
        <span>Standardmäßig eingeblendet</span>
      </label>
      <div class="field settings-sb-side" style="margin-top:12px;">
        <span class="field-legend">Seite</span>
        <div class="seg-group" role="group" aria-label="Seite der Seitenleiste">
          <button type="button" data-sb-side="left" aria-pressed="${!right}">Links</button>
          <button type="button" data-sb-side="right" aria-pressed="${right}">Rechts</button>
        </div>
      </div>
    </section>`;

  const changed = () => window.dispatchEvent(new Event('bib:sidebar-changed'));
  host.querySelector('#sb-default-open').addEventListener('change', (e) => {
    writePrefs({ sidebarDefault: e.target.checked ? 'open' : 'closed', sidebarOpen: null });
    applySidebarPrefs();
    changed();
  });
  host.querySelector('.settings-sb-side .seg-group').addEventListener('click', (e) => {
    const btn = e.target instanceof Element ? e.target.closest('[data-sb-side]') : null;
    if (!btn) return;
    const side = btn.dataset.sbSide === 'left' ? 'left' : 'right';
    writePrefs({ sidebarSide: side });
    applySidebarPrefs();
    host.querySelectorAll('[data-sb-side]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.sbSide === side)));
    changed();
  });
}
