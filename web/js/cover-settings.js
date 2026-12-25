// Einstellungsoberfläche "COVER & FORMATE" (T71). Wird vom Koordinator in die Seite
// "Generelle Einstellungen" eingehängt: mountCoverSettings(hostEl) baut das Formular und die Live-Vorschau neu auf.
import { html, render } from '/kit/js/dom.js';
import {
  getCoverPrefs,
  setCoverPrefs,
  resetCoverPrefs,
  OVERLAYS,
} from './cover-prefs.js';
import { coverPlaceholderHtml } from './cover-placeholders.js';
import { coverFallbackHtml } from './ui.js';
import { coverMetaHtml, formatChipHtml, FORMAT_LEGEND } from './cover-badges.js';

const MODE_OPTIONS = [
  ['primary', 'Hauptformat'],
  ['bubble', 'Zähler-Blase'],
  ['underline', 'Unterstrich'],
  ['pips', 'Punkte-Leiste'],
  ['seal', 'Siegel'],
  ['dots', 'Punkte'],
  ['kinds', 'Lesen & Hören'],
];
const OVERLAY_OPTIONS = {
  progress: 'Lesefortschritt',
  format: 'Format',
  rating: 'Bewertung',
  status: 'Lesestatus',
  series: 'Serienposition',
  time: 'Lesezeit',
};
const STYLE_OPTIONS = [
  ['typografisch', 'Typografisch'],
  ['bauhaus', 'Bauhaus'],
  ['constructivist', 'Konstruktiv'],
  ['memphis', 'Memphis'],
  ['clothbound', 'Leinen'],
  ['poster', 'Poster'],
  ['aurora', 'Aurora'],
  ['vista', 'Vista'],
  ['marbled', 'Marmoriert'],
  ['paperback', 'Taschenbuch'],
];

// Beispielbücher für die Vorschau: mit Bild (Beispiel-Cover web/img/sample-cover.svg), ohne Cover, mit mehreren Formaten.
const SAMPLES = [
  {
    id: 'cs-sample-1', caption: 'Mit Cover', title: 'Wind über dem Kanal', author: 'L. Brandt',
    image: '/img/sample-cover.svg', formats: ['epub', 'pdf'], status: 'reading', pct: 37, rating: 8,
    series: 'Kanal-Saga', series_index: 2,
  },
  {
    id: 'cs-sample-2', caption: 'Ohne Cover', title: 'Stille Gleise', author: 'M. Vogt',
    image: null, formats: ['mobi'], status: 'read', pct: 0, rating: null,
  },
  {
    id: 'cs-sample-3', caption: 'Mehrere Formate', title: 'Atlas der Städte', author: 'R. Adler',
    image: null, formats: ['cbz', 'm4b', 'epub'], status: 'unread', pct: 0, rating: 6,
  },
];

function sampleFrame(s, prefs) {
  const showImage = Boolean(s.image) && !prefs.placeholdersForAll;
  const cover = showImage
    ? html`<img class="book-cover-img" src="${s.image}" alt="Beispielcover" data-title="${s.title}" data-author="${s.author}" width="360" height="540" />`
    : coverFallbackHtml({ id: s.id, title: s.title, author: s.author, accent: 'red' });
  const status = s.status === 'reading'
    ? html`<span class="badge badge--reading">Liest</span>`
    : s.status === 'read' ? html`<span class="badge badge--read">Gelesen</span>` : '';
  const progress = s.pct
    ? html`<div class="cover-progress"><div class="cover-progress-fill" data-vars="--value:${s.pct}%"></div></div>`
    : '';
  return html`<div class="book-cover-frame">${cover}${formatChipHtml(s)}${coverMetaHtml(s)}<div class="cover-badges"><span class="cover-badge-stack">${status}</span></div>${progress}</div>`;
}

function renderPreviewItems(prefs) {
  return SAMPLES.map((s) => html`<div class="cs-preview-item">${sampleFrame(s, prefs)}<span class="cs-preview-caption">${s.caption}</span></div>`);
}

function checkbox(key, value, checked, label) {
  return html`<label class="cs-check"><input type="checkbox" data-cs="${key}" value="${value}" ${checked ? 'checked' : ''} /> ${label}</label>`;
}

function radio(name, key, value, checked, label) {
  return html`<label class="cs-radio"><input type="radio" name="${name}" data-cs="${key}" value="${value}" ${checked ? 'checked' : ''} /> ${label}</label>`;
}

function formTemplate(p) {
  const legend = FORMAT_LEGEND.map((f) => {
    const bg = { epub: 'var(--blue)', pdf: 'var(--red)', cbz: 'var(--yellow)', mobi: 'var(--green)', audio: 'var(--ink-2)', other: 'var(--muted)' }[f.group];
    return html`<span class="cs-legend-item"><span class="cs-legend-swatch" data-vars="--fc:${bg}"></span>${f.label}</span>`;
  });
  const overlays = OVERLAYS.map((o) => checkbox('overlay', o, p.overlays.includes(o), OVERLAY_OPTIONS[o]));
  const tiles = STYLE_OPTIONS.map(([value, label]) => html`
      <label class="cs-tile">
        <input type="radio" name="cs-ph" data-cs="ph" value="${value}" ${p.placeholderStyle === value ? 'checked' : ''} />
        <span class="cs-tile-thumb">${coverPlaceholderHtml({ style: value, id: 'cs-tile', title: 'Beispiel', author: 'Autor', accent: 'blue' })}</span>
        <span class="cs-tile-name">${label}</span>
      </label>`);
  return html`
  <div class="cs-root" data-cover-settings>
    <h2 class="panel-title cs-heading">Cover und Formate</h2>
    <div class="cs-preview" data-cs-preview>${renderPreviewItems(p)}</div>
    <p class="hint">Vorschau mit Beispielbüchern. Änderungen gelten sofort.</p>

    <fieldset class="field">
      <legend class="field-legend">Größe der Buchcover</legend>
      <div class="cs-options">
        ${radio('cs-size', 'size', 'klein', p.coverSize === 'klein', 'Klein')}
        ${radio('cs-size', 'size', 'mittel', p.coverSize === 'mittel', 'Mittel')}
        ${radio('cs-size', 'size', 'gross', p.coverSize === 'gross', 'Groß')}
      </div>
      <p class="cs-hint">Gilt für alle Cover in der App und auf der öffentlichen Seite.</p>
    </fieldset>

    <fieldset class="field">
      <legend class="field-legend">Platzhalter-Stil</legend>
      <div class="cs-tiles">${tiles}</div>
      ${checkbox('phall', '1', p.placeholdersForAll, 'Platzhalter für alle Bücher anzeigen')}
      <p class="cs-hint">Nur Anzeige. Echte Cover bleiben gespeichert und erscheinen beim Ausschalten wieder.</p>
    </fieldset>

    <details class="settings-more">
      <summary class="settings-more-sum"><span>Weitere Optionen</span></summary>
      <div class="settings-more-body cs-more">
        <fieldset class="field">
          <legend class="field-legend">Format-Badges</legend>
          ${checkbox('badges', '1', p.showFormatBadges, 'Format-Badges anzeigen')}
          <div class="cs-legend" aria-label="Farben je Format">${legend}</div>
        </fieldset>

        <fieldset class="field">
          <legend class="field-legend">Darstellung bei mehreren Formaten</legend>
          <div class="cs-options">${MODE_OPTIONS.map(([v, l]) => radio('cs-mode', 'mode', v, p.formatMode === v, l))}</div>
        </fieldset>

        <fieldset class="field">
          <legend class="field-legend">Karten-Overlays</legend>
          <div class="cs-options">${overlays}</div>
        </fieldset>

        <fieldset class="field">
          <legend class="field-legend">Schatten</legend>
          <div class="cs-options">
            ${radio('cs-shadow', 'shadow', 'standard', p.shadow === 'standard', 'Standard')}
            ${radio('cs-shadow', 'shadow', 'strong', p.shadow === 'strong', 'Stark')}
          </div>
        </fieldset>

        <fieldset class="field">
          <legend class="field-legend">Buchrücken-Effekt</legend>
          <div class="cs-options">
            ${radio('cs-spine', 'spine', 'off', p.spine === 'off', 'Aus')}
            ${radio('cs-spine', 'spine', 'subtle', p.spine === 'subtle', 'Dezent')}
            ${radio('cs-spine', 'spine', 'strong', p.spine === 'strong', 'Stark')}
          </div>
        </fieldset>

        <div class="cs-actions">
          <button type="button" class="btn btn--outline btn--sm" data-cs-reset>Zurücksetzen</button>
        </div>
      </div>
    </details>
  </div>`;
}

// Baut das Formular in hostEl und hängt Listener am Host an (sie überleben das Neu-Aufbauen).
export function mountCoverSettings(hostEl) {
  if (!hostEl) return null;
  let previewEl = null;

  const build = () => {
    render(hostEl, html`${formTemplate(getCoverPrefs())}`);
    previewEl = hostEl.querySelector('[data-cs-preview]');
  };
  const renderPreview = () => {
    if (previewEl) render(previewEl, html`${renderPreviewItems(getCoverPrefs())}`);
  };

  const onChange = (e) => {
    const el = e.target;
    const key = el && el.dataset ? el.dataset.cs : '';
    if (!key) return;
    switch (key) {
      case 'badges': setCoverPrefs({ showFormatBadges: el.checked }); break;
      case 'size': setCoverPrefs({ coverSize: el.value }); break;
      case 'mode': setCoverPrefs({ formatMode: el.value }); break;
      case 'overlay': {
        const set = new Set(getCoverPrefs().overlays);
        if (el.checked) set.add(el.value);
        else set.delete(el.value);
        setCoverPrefs({ overlays: [...set] });
        break;
      }
      case 'ph': setCoverPrefs({ placeholderStyle: el.value }); break;
      case 'phall': setCoverPrefs({ placeholdersForAll: el.checked }); break;
      case 'shadow': setCoverPrefs({ shadow: el.value }); break;
      case 'spine': setCoverPrefs({ spine: el.value }); break;
      default: break;
    }
  };
  const onClick = (e) => {
    if (!e.target.closest || !e.target.closest('[data-cs-reset]')) return;
    resetCoverPrefs();
    build();
    hostEl.querySelector('[data-cs-reset]')?.focus();
  };
  const onPrefs = () => {
    if (!hostEl.isConnected) {
      document.removeEventListener('bib:cover-prefs', onPrefs);
      return;
    }
    renderPreview();
  };

  hostEl.addEventListener('change', onChange);
  hostEl.addEventListener('click', onClick);
  document.addEventListener('bib:cover-prefs', onPrefs);
  build();

  return {
    destroy() {
      hostEl.removeEventListener('change', onChange);
      hostEl.removeEventListener('click', onClick);
      document.removeEventListener('bib:cover-prefs', onPrefs);
      hostEl.replaceChildren();
    },
  };
}
