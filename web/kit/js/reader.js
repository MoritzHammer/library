// Reader für Texte in Kapiteln (EPUB, Artikel). Das Kapitel läuft in einem Rahmen ohne Skripte und ohne Zugriff
// auf die App, denn sein HTML ist fremd. Braucht /kit/css/reader.css.
import { $, esc, html, render } from './dom.js';
import { openModal } from './ui.js';

// Erlaubte Werte; jeder hat seine Regel in reader-page.css, weil die CSP style-Attribute blockiert.
const CHOICES = {
  font: { key: 'mh_reader_ff', label: 'Schriftart', values: [['serif', 'Serif'], ['sans', 'Sans']], start: 'serif' },
  leading: { key: 'mh_reader_lh', label: 'Zeilenabstand', values: [['1.45', 'Eng'], ['1.72', 'Normal'], ['1.95', 'Weit']], start: '1.72' },
  measure: { key: 'mh_reader_w', label: 'Textbreite', values: [['56ch', 'Schmal'], ['68ch', 'Normal'], ['82ch', 'Breit']], start: '68ch' },
};
const SIZE_KEY = 'mh_reader_fs';
const MIN = 14;
const MAX = 28;

const load = (key) => { try { return localStorage.getItem(key); } catch { return null; } };
const store = (key, value) => { try { localStorage.setItem(key, value); } catch { /* gilt dann nur bis zum Neuladen */ } };

export function readReaderPrefs() {
  const size = Math.round(Number(load(SIZE_KEY) || 18) / 2) * 2;
  const prefs = { size: Number.isFinite(size) ? Math.min(MAX, Math.max(MIN, size)) : 18 };
  for (const [name, c] of Object.entries(CHOICES)) {
    const saved = load(c.key);
    prefs[name] = c.values.some(([v]) => v === saved) ? saved : c.start;
  }
  return prefs;
}

export function saveReaderPrefs(prefs) {
  store(SIZE_KEY, String(prefs.size));
  for (const [name, c] of Object.entries(CHOICES)) store(c.key, prefs[name]);
}

/**
 * Vollständige Seite für iframe.srcdoc. chapterHtml ist fremdes HTML und nur im Rahmen mit sandbox="" sicher.
 * css: Inhalt von tokens.css und reader-page.css als Text, falls die CSP der App <style> erlaubt. Dann sieht
 * das Kapitel auch offline richtig aus; am Service Worker kommt der abgeschottete Rahmen nicht vorbei.
 */
export function chapterDocument(chapterHtml, prefs = readReaderPrefs(), { css = '' } = {}) {
  const styles = css
    ? `<style>${css}</style>`
    : '<link rel="stylesheet" href="/kit/css/tokens.css"><link rel="stylesheet" href="/kit/css/reader-page.css">';
  const mode = ['is-night', 'is-bunt'].filter((c) => document.documentElement.classList.contains(c)).join(' ');
  const body = chapterHtml?.trim() ? chapterHtml : '<p class="reader-empty">Dieses Kapitel ist leer.</p>';
  return `<!doctype html><html lang="${esc(document.documentElement.lang || 'de')}" class="${mode}" data-font="${esc(prefs.font)}" data-size="${esc(prefs.size)}" data-leading="${esc(prefs.leading)}" data-measure="${esc(prefs.measure)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${styles}</head><body><article class="reader-doc">${body}</article></body></html>`;
}

/** Dialog für Schrift, Größe, Abstand und Breite. onChange läuft nach jeder Änderung. */
export function openReaderSettings({ onChange }) {
  const prefs = readReaderPrefs();
  const modal = openModal({
    title: 'Schrift', size: 'small',
    body: html`
      <div class="field"><span class="meta-label">Schriftgröße</span>
        <div class="row">
          <button type="button" class="btn" data-size-step="-2" aria-label="Schrift verkleinern" title="Schrift verkleinern">A−</button>
          <output data-size></output>
          <button type="button" class="btn" data-size-step="2" aria-label="Schrift vergrößern" title="Schrift vergrößern">A+</button>
        </div>
      </div>
      ${Object.entries(CHOICES).map(([name, c]) => html`
        <div class="field"><span class="meta-label">${c.label}</span>
          <div class="seg-group" role="group" aria-label="${c.label}">${c.values.map(([v, label]) => html`<button type="button" data-name="${name}" data-value="${v}">${label}</button>`)}</div>
        </div>`)}`,
  });
  const sync = () => {
    $('[data-size]', modal.el).textContent = `${prefs.size} px`;
    for (const btn of modal.el.querySelectorAll('[data-size-step]')) {
      const next = prefs.size + Number(btn.dataset.sizeStep);
      btn.disabled = next < MIN || next > MAX;
    }
    for (const btn of modal.el.querySelectorAll('[data-name]')) btn.setAttribute('aria-pressed', String(prefs[btn.dataset.name] === btn.dataset.value));
  };
  modal.el.addEventListener('click', (e) => {
    const step = e.target.closest('[data-size-step]');
    const choice = e.target.closest('[data-name]');
    if (step) prefs.size += Number(step.dataset.sizeStep);
    else if (choice) prefs[choice.dataset.name] = choice.dataset.value;
    else return;
    saveReaderPrefs(prefs);
    sync();
    onChange({ ...prefs });
  });
  sync();
  return modal;
}

/**
 * Zeigt den Reader in root (Ansicht des Routers). onLeave und signal kommen aus dem ctx der Ansicht.
 *   mountReader({ root, signal, onLeave, title, backHref: '#/buch/7', chapters: ['Anfang', 'Mitte'], start: 0,
 *                 load: (i, signal) => api.get(`/api/…/${i}`, { signal }).then((c) => c.html), onChapter: (i) => … })
 * onChapter läuft, sobald ein Kapitel zu sehen ist, und ist der Ort, um den Lesestand zu speichern.
 */
export function mountReader({ root, signal, onLeave, title, backHref, chapters, start = 0, load: loadChapter, onChapter }) {
  let index = -1;
  let text = '';
  let pending = null;

  render(root, html`
    <div class="reader-shell">
      <h1 class="panel-title reader-title">${title}</h1>
      <div class="reader-bar">
        <a class="btn" href="${backHref}">Zurück</a>
        <select class="select" aria-label="Kapitel">${chapters.map((name, i) => html`<option value="${i}">${name}</option>`)}</select>
        <button type="button" class="btn" data-settings title="Schrift einstellen">Schrift</button>
      </div>
      <div data-state></div>
      <iframe class="reader-frame" sandbox="" title="Kapitelinhalt" hidden></iframe>
      <div class="reader-foot">
        <button type="button" class="btn" data-prev title="Voriges Kapitel">Zurückblättern</button>
        <span class="meta-label" role="status" data-pos></span>
        <button type="button" class="btn btn--primary" data-next title="Nächstes Kapitel">Weiter</button>
      </div>
    </div>`);
  const frame = $('.reader-frame', root);
  const state = $('[data-state]', root);
  const select = $('.select', root);

  const paint = () => { if (!frame.hidden) frame.srcdoc = chapterDocument(text); };

  async function go(next) {
    if (next < 0 || next >= chapters.length) return;
    pending?.abort();
    pending = new AbortController();
    const mine = pending;
    index = next;
    select.value = String(index);
    $('[data-prev]', root).disabled = index === 0;
    $('[data-next]', root).disabled = index === chapters.length - 1;
    $('[data-pos]', root).textContent = `Kapitel ${index + 1} von ${chapters.length}`;
    frame.hidden = true;
    render(state, html`<p class="meta-label">Lade Kapitel …</p>`);
    try {
      const loaded = await loadChapter(index, mine.signal);
      if (mine.signal.aborted) return;
      text = loaded;
      render(state, html``);
      frame.hidden = false;
      paint();
      scrollTo(0, 0);
      onChapter?.(index);
    } catch (err) {
      if (mine.signal.aborted) return;
      render(state, html`
        <div class="alert-box" role="alert">
          <strong>Kapitel konnte nicht geladen werden</strong><span>${err.message}</span>
          <button type="button" class="btn" data-retry>Erneut versuchen</button>
        </div>`);
      $('[data-retry]', state).addEventListener('click', () => go(index));
    }
  }

  const onKey = (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || $('.modal-backdrop') || e.target.closest?.('input, textarea, select')) return;
    if (e.key === 'ArrowLeft') go(index - 1);
    else if (e.key === 'ArrowRight') go(index + 1);
  };
  select.addEventListener('change', () => go(Number(select.value)));
  $('[data-prev]', root).addEventListener('click', () => go(index - 1));
  $('[data-next]', root).addEventListener('click', () => go(index + 1));
  $('[data-settings]', root).addEventListener('click', () => openReaderSettings({ onChange: paint }));
  document.documentElement.classList.add('is-reading');
  addEventListener('keydown', onKey, { signal });
  addEventListener('kit:theme', paint, { signal });
  onLeave(() => {
    pending?.abort();
    document.documentElement.classList.remove('is-reading');
  });

  if (chapters.length) go(Math.min(Math.max(0, start), chapters.length - 1));
  else {
    render(state, html`<div class="state-box"><p class="body-copy">Hier gibt es keine Kapitel.</p></div>`);
    for (const el of root.querySelectorAll('[data-prev], [data-next], .select')) el.disabled = true;
  }
  return { go, refresh: paint };
}
