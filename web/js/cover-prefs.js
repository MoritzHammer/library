// Cover- und Format-Einstellungen (T71). Der Zustand wird einmal aus localStorage
// gelesen, gecacht und als data-*-Attribute auf <html> gespiegelt, damit reine
// Sichtbarkeits- und Schatten-Optionen per CSS wirken, ohne Katalog neu zu rendern.

import { saveUiPref } from './ui-sync.js';

const STORAGE_KEY = 'bib_cover_prefs';
const EVENT = 'bib:cover-prefs';

export const FORMAT_MODES = ['primary', 'bubble', 'underline', 'pips', 'seal', 'dots', 'kinds'];
export const OVERLAYS = ['progress', 'format', 'rating', 'status', 'series', 'time'];
export const PLACEHOLDER_STYLES = [
  'typografisch', 'bauhaus', 'constructivist', 'memphis', 'clothbound',
  'poster', 'aurora', 'vista', 'marbled', 'paperback',
];
const SHADOWS = ['standard', 'strong'];
const SPINES = ['off', 'subtle', 'strong'];
export const COVER_SIZES = ['klein', 'mittel', 'gross'];
// Diese Schlüssel verändern das Markup (Neu-Rendern nötig), alle übrigen nur CSS-Attribute.
const MARKUP_KEYS = ['formatMode', 'placeholderStyle', 'placeholdersForAll'];

export const COVER_PREF_DEFAULTS = Object.freeze({
  showFormatBadges: true,
  formatMode: 'primary',
  overlays: Object.freeze(['progress', 'format', 'status']),
  placeholderStyle: 'typografisch',
  placeholdersForAll: false,
  shadow: 'standard',
  spine: 'off',
  coverSize: 'mittel',
});

function sanitize(raw) {
  const out = {
    ...COVER_PREF_DEFAULTS,
    overlays: [...COVER_PREF_DEFAULTS.overlays],
  };
  if (!raw || typeof raw !== 'object') return out;
  if (typeof raw.showFormatBadges === 'boolean') out.showFormatBadges = raw.showFormatBadges;
  if (FORMAT_MODES.includes(raw.formatMode)) out.formatMode = raw.formatMode;
  if (Array.isArray(raw.overlays)) out.overlays = OVERLAYS.filter((o) => raw.overlays.includes(o));
  if (PLACEHOLDER_STYLES.includes(raw.placeholderStyle)) out.placeholderStyle = raw.placeholderStyle;
  if (typeof raw.placeholdersForAll === 'boolean') out.placeholdersForAll = raw.placeholdersForAll;
  if (SHADOWS.includes(raw.shadow)) out.shadow = raw.shadow;
  if (SPINES.includes(raw.spine)) out.spine = raw.spine;
  if (COVER_SIZES.includes(raw.coverSize)) out.coverSize = raw.coverSize;
  return out;
}

function readStored() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return sanitize(raw ? JSON.parse(raw) : null);
  } catch {
    return sanitize(null);
  }
}

let cache = null;

// Liefert die gecachten Einstellungen (nur lesen, nicht verändern).
export function getCoverPrefs() {
  if (!cache) cache = Object.freeze(readStored());
  return cache;
}

// Spiegelt die Einstellungen als data-*-Attribute auf <html>, die CSS auswertet.
export function applyCoverPrefsToRoot() {
  const p = getCoverPrefs();
  const root = document.documentElement;
  root.dataset.coverBadges = p.showFormatBadges ? 'on' : 'off';
  root.dataset.coverOv = p.overlays.join(' ');
  root.dataset.coverShadow = p.shadow;
  root.dataset.coverSpine = p.spine;
  root.dataset.coverSize = p.coverSize;
  if (p.placeholdersForAll) root.dataset.coverPhAll = 'on';
  else delete root.dataset.coverPhAll;
}

function emit(markupChanged) {
  document.dispatchEvent(new CustomEvent(EVENT, {
    detail: { prefs: getCoverPrefs(), markupChanged },
  }));
}

// Speichert einen Teil-Patch, aktualisiert die Attribute und meldet die Änderung.
export function setCoverPrefs(patch = {}) {
  const prev = getCoverPrefs();
  cache = Object.freeze(sanitize({ ...prev, ...patch }));
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cache));
  } catch {
    // Privater Modus oder gesperrter Speicher: Einstellung gilt nur für diese Sitzung.
  }
  applyCoverPrefsToRoot();
  saveUiPref({ coverPrefs: cache });
  const markupChanged = MARKUP_KEYS.some((k) => JSON.stringify(prev[k]) !== JSON.stringify(cache[k]));
  emit(markupChanged);
  return cache;
}

export function resetCoverPrefs() {
  return setCoverPrefs({ ...COVER_PREF_DEFAULTS, overlays: [...COVER_PREF_DEFAULTS.overlays] });
}

// Änderungen aus anderen Tabs übernehmen.
window.addEventListener('storage', (e) => {
  if (e.key !== STORAGE_KEY) return;
  cache = Object.freeze(readStored());
  applyCoverPrefsToRoot();
  emit(true);
});

applyCoverPrefsToRoot();
