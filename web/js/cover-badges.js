// Format-Chip und Karten-Overlays für Bookcover (T71).
// Jede Karte bekommt höchstens ein Format-Element und ein Meta-Element. Die Darstellungsvarianten
// (Hauptformat, Zähler, Unterstrich, Pips, Siegel, Punkte, Lesen & Hören) füllt CSS über Pseudo-Elemente
// und Hintergründe, damit die DOM-Zahl im Katalog nicht steigt.
import { getCoverPrefs } from './cover-prefs.js';
import { readingTimeShort } from './reading-time.js';

const ORDER = ['epub', 'pdf', 'cbz', 'mobi', 'audio', 'other'];
// [Hintergrund, Textfarbe]: Gelb behält dunkle Schrift in beiden Modi.
const GROUP_STYLE = {
  epub: ['var(--blue)', 'var(--paper)'],
  pdf: ['var(--red)', 'var(--paper)'],
  cbz: ['var(--yellow)', '#111111'],
  mobi: ['var(--green)', 'var(--paper)'],
  audio: ['var(--ink-2)', 'var(--paper)'],
  other: ['var(--muted)', 'var(--paper)'],
};
const GROUP_OF = {
  epub: 'epub', pdf: 'pdf', cbz: 'cbz', cbr: 'cbz',
  mobi: 'mobi', azw3: 'mobi', azw: 'mobi', kfx: 'mobi', prc: 'mobi',
  m4b: 'audio', mp3: 'audio', m4a: 'audio', aac: 'audio', ogg: 'audio', flac: 'audio', opus: 'audio',
};

export const FORMAT_LEGEND = [
  { label: 'EPUB', group: 'epub' },
  { label: 'PDF', group: 'pdf' },
  { label: 'CBZ / CBR', group: 'cbz' },
  { label: 'MOBI / AZW3 / KFX', group: 'mobi' },
  { label: 'Audio (M4B / MP3)', group: 'audio' },
  { label: 'Sonstige', group: 'other' },
];

function escAttr(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function normalizeFormats(formats) {
  if (!Array.isArray(formats)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of formats) {
    const name = String(raw || '').trim().toLowerCase();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const group = GROUP_OF[name] || 'other';
    out.push({ name, group, rank: ORDER.indexOf(group) });
  }
  return out.sort((a, b) => a.rank - b.rank);
}

// Format-Element unten rechts. Leer, wenn das Buch keine Dateiformate hat (dann greift der Besitz-Badge).
export function formatChipHtml(book) {
  const list = normalizeFormats(book && book.formats);
  if (!list.length) return '';
  const mode = getCoverPrefs().formatMode;
  const primary = list[0];
  const [bg, fg] = GROUP_STYLE[primary.group];
  const vars = [`--fc:${bg}`, `--fct:${fg}`];
  list.slice(0, 4).forEach((f, i) => vars.push(`--c${i + 1}:${GROUP_STYLE[f.group][0]}`));
  const upper = list.map((f) => f.name.toUpperCase());
  let label = upper[0];
  let extra = '';
  if (mode === 'underline') {
    label = upper.join(' / ');
  } else if (mode === 'bubble' && list.length > 1) {
    extra = ` data-count="${list.length}"`;
  } else if (mode === 'seal' && list.length > 1) {
    extra = ` data-more="${list.length - 1}"`;
  } else if (mode === 'kinds') {
    const audio = list.some((f) => f.group === 'audio');
    const reading = list.some((f) => f.group !== 'audio');
    label = audio && reading ? 'Lesen & Hören' : audio ? 'Hören' : 'Lesen';
    vars[0] = '--fc:var(--ink)';
    vars[1] = '--fct:var(--paper)';
  }
  const aria = `Formate: ${upper.join(', ')}`;
  return `<span class="cover-fmt cover-fmt--${mode}" role="img" aria-label="${escAttr(aria)}" data-label="${escAttr(label)}"${extra} style="${vars.join(';')}"></span>`;
}

// Meta-Overlay unten links: Bewertung und Serienposition als Pseudo-Inhalt (ein Element).
export function coverMetaHtml(book) {
  if (!book) return '';
  const attrs = [];
  if (book.rating) attrs.push(`data-rating="${escAttr(`★ ${(book.rating / 2).toFixed(1).replace('.', ',')}`)}"`);
  if (book.series && book.series_index) {
    attrs.push(`data-series="${escAttr(`Band ${String(book.series_index).replace(/\.0$/, '')}`)}"`);
  }
  if (!attrs.length) return '';
  return `<span class="cover-meta" aria-hidden="true" ${attrs.join(' ')}></span>`;
}

// Lesezeit-Overlay unten links (nur eigene Bücher mit bekannter Seitenzahl). Die Sichtbarkeit steuert CSS über data-cover-ov.
export function coverTimeHtml(book) {
  const text = readingTimeShort(book && book.reading_time);
  if (!text) return '';
  return `<span class="cover-time" aria-hidden="true" data-time="${escAttr(text)}"></span>`;
}
