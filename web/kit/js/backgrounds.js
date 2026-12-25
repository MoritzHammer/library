// Hintergrund der ganzen Seite: Verläufe (CSS) und Muster (SVG, aus einem Startwert berechnet).
// Braucht /kit/css/backgrounds.css und data-bg="schlicht" (oder einen anderen Stil) an <html>.
import { DEFAULT_HEX, SVG_STYLES, buildBgSvg } from './bg-patterns.js';
import { $, html, render } from './dom.js';

const KEY = 'mh_background';

export const BACKGROUND_GROUPS = [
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
const STYLES = new Map(BACKGROUND_GROUPS.flatMap(([, items]) => items));
const FIRST = ['schlicht', 'sanft', 'bauhaus', 'warm', 'raster', 'terrazzo'];
const DEFAULTS = { style: 'schlicht', intensity: 40, scale: 100, seed: 1 };

const clamp = (v, min, max, fallback) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Math.round(Math.min(max, Math.max(min, Number(v)))) : fallback);

/** Macht aus gespeicherten oder fremden Werten immer gültige. */
export function cleanBackground(value = {}, fallback = DEFAULTS.style) {
  return {
    style: STYLES.has(value.style) ? value.style : fallback,
    intensity: clamp(value.intensity, 0, 100, DEFAULTS.intensity),
    scale: clamp(value.scale, 50, 300, DEFAULTS.scale),
    seed: clamp(value.seed, 1, 99999, DEFAULTS.seed),
  };
}

export function readBackground() {
  const fallback = document.documentElement.dataset.bg;
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(KEY)); } catch { /* unlesbar: Standard */ }
  return cleanBackground(saved ?? {}, STYLES.has(fallback) ? fallback : DEFAULTS.style);
}

export function saveBackground(value) {
  try { localStorage.setItem(KEY, JSON.stringify(cleanBackground(value))); } catch { /* gilt dann nur bis zum Neuladen */ }
}

// Ein SVG im Hintergrund kann die Variablen der Seite nicht lesen, deshalb stehen die Farben fest darin.
function palette() {
  const styles = getComputedStyle(document.body);
  return Object.fromEntries(Object.entries(DEFAULT_HEX).map(([name, fallback]) => {
    const value = styles.getPropertyValue(`--${name}`).trim();
    return [name, /^#[0-9a-f]{6}$/i.test(value) ? value : fallback];
  }));
}

const toUrl = (svg) => `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;

export const previewUrl = (style) => toUrl(buildBgSvg(style, { w: 300, h: 170, scale: 50, seed: 7, intensity: 100, pal: palette() }));

// Neu gezeichnet wird nur bei anderen Werten oder Farben oder wenn das Fenster über das Bild hinaus wächst.
let drawn = null;
export function applyBackground(value) {
  const { style, intensity, scale, seed } = cleanBackground(value);
  const root = document.documentElement;
  root.dataset.bg = style;
  root.style.setProperty('--bg-int', String(intensity));
  if (!SVG_STYLES[style]) {
    delete root.dataset.bgKind;
    root.style.removeProperty('--bg-svg');
    drawn = null;
    return;
  }
  root.dataset.bgKind = 'svg';
  const pal = palette();
  const vw = Math.max(320, innerWidth);
  const vh = Math.max(320, innerHeight);
  const key = JSON.stringify([style, intensity, scale, seed, pal]);
  if (drawn?.key === key && vw <= drawn.w && vh <= drawn.h) return;
  const w = Math.ceil((vw * 1.1) / 8) * 8;
  const h = Math.ceil((vh * 1.1) / 8) * 8;
  root.style.setProperty('--bg-svg', toUrl(buildBgSvg(style, { w, h, scale, seed, intensity, pal })));
  drawn = { key, w, h };
}

/** Einmal beim Start. read liefert die aktuellen Werte, falls die App sie selbst speichert. */
export function initBackground({ read = readBackground } = {}) {
  const update = () => applyBackground(read());
  let timer = 0;
  addEventListener('resize', () => { clearTimeout(timer); timer = setTimeout(update, 250); });
  addEventListener('kit:theme', update);
  update();
}

let pickers = 0;

/**
 * Auswahl mit Vorschau, Stärke und Mustergröße. Wirkt sofort; onChange bekommt die gewählten Werte
 * zum Speichern, ohne Angabe speichert das Kit auf dem Gerät.
 */
export function renderBackgroundPicker(host, { value = readBackground(), onChange = saveBackground } = {}) {
  const id = `bg-picker-${++pickers}`;
  let now = cleanBackground(value);
  let all = !FIRST.includes(now.style);

  render(host, html`
    <div class="stack">
      <div data-choices role="group" aria-label="Hintergrund"></div>
      <div class="row"><button type="button" class="btn" data-all></button></div>
      <div class="field">
        <label for="${id}-intensity">Stärke <output data-intensity-out></output></label>
        <input type="range" class="range" id="${id}-intensity" data-intensity min="0" max="100" step="5" value="${now.intensity}">
      </div>
      <div class="stack" data-pattern-only>
        <div class="field">
          <label for="${id}-scale">Mustergröße <output data-scale-out></output></label>
          <input type="range" class="range" id="${id}-scale" data-scale min="50" max="300" step="10" value="${now.scale}">
        </div>
        <div class="row"><button type="button" class="btn" data-shuffle title="Muster neu anordnen">Neu mischen</button></div>
      </div>
    </div>`);

  const choices = $('[data-choices]', host);
  const tile = (style) => html`
    <button type="button" class="bg-choice" data-style="${style}">
      <span class="bg-tile" data-bg-preview="${style}" aria-hidden="true"></span><span class="bg-choice-label">${STYLES.get(style)}</span>
    </button>`;

  const paintPreviews = () => {
    for (const el of choices.querySelectorAll('[data-bg-preview]')) {
      if (SVG_STYLES[el.dataset.bgPreview]) el.style.setProperty('--bg-svg', previewUrl(el.dataset.bgPreview));
    }
  };
  const sync = () => {
    for (const btn of choices.querySelectorAll('[data-style]')) btn.setAttribute('aria-pressed', String(btn.dataset.style === now.style));
    $('[data-pattern-only]', host).hidden = !SVG_STYLES[now.style];
    $('[data-intensity-out]', host).textContent = `${now.intensity} %`;
    $('[data-scale-out]', host).textContent = `${now.scale} %`;
  };
  const paintChoices = () => {
    render(choices, all
      ? html`<div class="stack">${BACKGROUND_GROUPS.map(([label, items]) => html`<h3 class="meta-label">${label}</h3><div class="bg-choices">${items.map(([style]) => tile(style))}</div>`)}</div>`
      : html`<div class="bg-choices">${FIRST.map(tile)}</div>`);
    const btn = $('[data-all]', host);
    btn.textContent = all ? 'Weniger anzeigen' : `Alle ${STYLES.size} anzeigen`;
    btn.setAttribute('aria-expanded', String(all));
    paintPreviews();
    sync();
  };
  const change = (patch, { save = true } = {}) => {
    now = cleanBackground({ ...now, ...patch });
    applyBackground(now);
    sync();
    if (save) onChange(now);
  };

  choices.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-style]');
    if (btn) change({ style: btn.dataset.style });
  });
  $('[data-all]', host).addEventListener('click', () => { all = !all; paintChoices(); });
  $('[data-shuffle]', host).addEventListener('click', () => change({ seed: 1 + Math.floor(Math.random() * 99998) }));
  for (const name of ['intensity', 'scale']) {
    const input = $(`[data-${name}]`, host);
    // Beim Ziehen nur zeigen, erst beim Loslassen speichern.
    input.addEventListener('input', () => change({ [name]: input.value }, { save: false }));
    input.addEventListener('change', () => change({ [name]: input.value }));
  }
  const onTheme = () => {
    if (host.isConnected) paintPreviews();
    else removeEventListener('kit:theme', onTheme);
  };
  addEventListener('kit:theme', onTheme);
  paintChoices();
}
