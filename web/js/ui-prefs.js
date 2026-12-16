// Darstellungs-Einstellungen in localStorage (`bib_ui_prefs`): Hintergrund (T73) und Seitenleiste (T75).
// Reine Gerätesache, kein Server-Request. Das Inline-Script in index.html setzt die Werte vor dem ersten Paint.

import { esc } from './ui.js';

const KEY = 'bib_ui_prefs';
export const BG_STYLES = [
  ['schlicht', 'Schlicht'],
  ['sanft', 'Sanft'],
  ['warm', 'Warm'],
  ['kuehl', 'Kühl'],
  ['bauhaus', 'Bauhaus'],
];
const DEFAULTS = {
  bg: 'sanft',
  bgIntensity: 40,
  sidebarDefault: 'open',
  sidebarSide: 'left',
  sidebarOpen: null,
};

function clampInt(v, min, max, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.round(Math.min(max, Math.max(min, n)));
}

export function readPrefs() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || '{}');
    return { ...DEFAULTS, ...(raw && typeof raw === 'object' ? raw : {}) };
  } catch {
    return { ...DEFAULTS };
  }
}

export function writePrefs(patch) {
  const next = { ...readPrefs(), ...patch };
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Privater Modus oder gesperrter Speicher: Einstellung gilt dann nur für diese Sitzung.
  }
  return next;
}

export function applyBackgroundPrefs(prefs = readPrefs()) {
  const root = document.documentElement;
  const bg = BG_STYLES.some(([v]) => v === prefs.bg) ? prefs.bg : 'sanft';
  root.dataset.bg = bg;
  root.style.setProperty('--bg-int', String(clampInt(prefs.bgIntensity, 0, 100, 40)));
}

// Abschnitt „Hintergrund“ in den Generellen Einstellungen (T73). Wirkt sofort ohne Reload.
export function renderBackgroundBlock(host) {
  const prefs = readPrefs();
  const current = BG_STYLES.some(([v]) => v === prefs.bg) ? prefs.bg : 'sanft';
  const intensity = clampInt(prefs.bgIntensity, 0, 100, 40);
  host.innerHTML = `
    <section class="panel settings-panel" id="sec-hintergrund">
      <div class="panel-head">
        <h2 class="shelf-title" style="font-size:15px;">Hintergrund</h2>
      </div>
      <p class="meta-label" style="margin:0 0 10px;">Ein sehr leichter Farbverlauf hinter den Seiten. Die Auswahl gilt sofort.</p>
      <div class="seg-group settings-bg-group" role="group" aria-label="Hintergrund-Stil">
        ${BG_STYLES.map(([val, lbl]) => `<button type="button" data-bg-choice="${val}" aria-pressed="${val === current}" title="Hintergrund: ${esc(lbl)}">${esc(lbl)}</button>`).join('')}
      </div>
      <div class="field settings-bg-intensity">
        <label for="bg-intensity">Intensität <output id="bg-intensity-out" for="bg-intensity">${intensity}</output></label>
        <input type="range" id="bg-intensity" min="0" max="100" step="5" value="${intensity}" aria-describedby="bg-intensity-out" />
      </div>
    </section>`;

  const group = host.querySelector('.settings-bg-group');
  const syncPressed = (choice) => {
    group.querySelectorAll('[data-bg-choice]').forEach((b) => {
      b.setAttribute('aria-pressed', String(b.dataset.bgChoice === choice));
    });
  };
  group.addEventListener('click', (e) => {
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
  });
  range.addEventListener('change', () => {
    writePrefs({ bgIntensity: clampInt(range.value, 0, 100, 40) });
  });
}

// ─── SEITENLEISTE (T75) ───
// Effektiver Zustand: gemerkter Schalter (`sidebarOpen`), sonst die Standardeinstellung.
export function applySidebarPrefs(prefs = readPrefs()) {
  const root = document.documentElement;
  root.dataset.sidebarSide = prefs.sidebarSide === 'right' ? 'right' : 'left';
  const remembered = prefs.sidebarOpen === null || prefs.sidebarOpen === undefined;
  const open = remembered ? prefs.sidebarDefault !== 'closed' : Boolean(prefs.sidebarOpen);
  root.dataset.sidebar = open ? 'open' : 'closed';
}

// Abschnitt „Seitenleiste“ in den Generellen Einstellungen. Wirkt sofort.
export function renderSidebarBlock(host) {
  const prefs = readPrefs();
  const right = prefs.sidebarSide === 'right';
  host.innerHTML = `
    <section class="panel settings-panel" id="sec-seitenleiste">
      <div class="panel-head">
        <h2 class="shelf-title" style="font-size:15px;">Seitenleiste</h2>
      </div>
      <p class="meta-label" style="margin:0 0 10px;">Suche, Ansicht und Aktionen. Auf dem Handy öffnet sie sich als Menü von der Seite.</p>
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
    const side = btn.dataset.sbSide === 'right' ? 'right' : 'left';
    writePrefs({ sidebarSide: side });
    applySidebarPrefs();
    host.querySelectorAll('[data-sb-side]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.sbSide === side)));
    changed();
  });
}
