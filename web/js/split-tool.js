// Einstellungsblock "Buch aufteilen": Dateien, die am falschen Buch hängen, in ein neues oder anderes Buch verschieben.

import { html, render } from '/kit/js/dom.js';
import { api } from './api.js';
import { loadOwnBooks, mountBookPicker } from './book-picker.js';
import { toolBlock } from './tool-block.js';
import { $, fmtSize, toast } from './ui.js';

export function renderSplitBlock(host, { refreshLibrary }) {
  toolBlock(host, {
    id: 'sec-aufteilen',
    title: 'Buch aufteilen',
    hint: 'Dateien, die am falschen Buch hängen, in ein eigenes Buch verschieben. Zitate aus diesen Dateien gehen mit.',
  }, async (body) => {
    let books = await loadOwnBooks();
    let source = null;
    let target = null;
    let mode = 'new';
    // Eigene Eingaben dürfen Vorschläge aus der Datei nicht überschreiben.
    let typed = false;
    let suggestFor = '';

    render(body, html`
      <div class="pick-slot" data-split-source></div>
      <div data-split-rest hidden>
        <fieldset class="field">
          <legend class="field-legend">Diese Dateien verschieben</legend>
          <div data-split-files></div>
        </fieldset>
        <div class="split-target">
          <div class="seg-group" role="group" aria-label="Ziel">
            <button type="button" data-split-mode="new" aria-pressed="true">Neues Buch</button>
            <button type="button" data-split-mode="existing" aria-pressed="false">Vorhandenes Buch</button>
          </div>
          <div class="split-new" data-split-new>
            <div class="field"><label for="split-title">Titel</label><input type="text" id="split-title" class="input" autocomplete="off" /></div>
            <div class="field"><label for="split-authors">Autor (mehrere mit Komma)</label><input type="text" id="split-authors" class="input" autocomplete="off" /></div>
          </div>
          <div class="pick-slot" data-split-existing hidden></div>
        </div>
        <div class="form-actions">
          <button type="button" class="btn btn--primary btn--sm" data-split-run title="Gewählte Dateien verschieben" disabled>Aufteilen</button>
        </div>
      </div>`);
    const rest = $('[data-split-rest]', body);
    const filesEl = $('[data-split-files]', body);
    const runBtn = $('[data-split-run]', body);
    const title = $('#split-title', body);
    const authors = $('#split-authors', body);
    const chosen = () => [...filesEl.querySelectorAll('input:checked')].map((i) => i.value);

    const update = () => {
      runBtn.disabled = !chosen().length || (mode === 'new' ? !title.value.trim() : !target);
    };

    const targetPicker = mountBookPicker($('[data-split-existing]', body), {
      key: 'split-target',
      label: 'In dieses Buch',
      getBooks: () => books,
      excludeId: () => source?.id ?? null,
      onChange: (b) => { target = b; update(); if (b) runBtn.focus(); },
    });

    const setMode = (next) => {
      mode = next;
      body.querySelectorAll('[data-split-mode]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.splitMode === mode)));
      $('[data-split-new]', body).hidden = mode !== 'new';
      $('[data-split-existing]', body).hidden = mode !== 'existing';
      update();
    };

    const reset = () => {
      target = null;
      typed = false;
      suggestFor = '';
      title.value = '';
      authors.value = '';
      targetPicker.set(null);
      setMode('new');
    };

    const showSource = async (book) => {
      source = book;
      reset();
      rest.hidden = true;
      if (!book) return;
      try {
        const detail = await api.getBook(book.id);
        if (source?.id !== book.id) return;
        const files = detail.files || [];
        render(filesEl, html`${files.map((f) => html`
          <label class="checkbox-row names-row">
            <input type="checkbox" value="${f.id}" />
            <span>${f.original_name}</span>
            <span class="tool-sub">${String(f.format).toUpperCase()} · ${fmtSize(f.file_size)}</span>
          </label>`) || html`<p class="hint">Dieses Buch hat keine Dateien.</p>`}`);
        rest.hidden = false;
        update();
      } catch (err) {
        toast(err.message, 'error');
      }
    };
    const sourcePicker = mountBookPicker($('[data-split-source]', body), {
      key: 'split-source', label: 'Buch mit den falschen Dateien', getBooks: () => books, onChange: showSource,
    });

    filesEl.addEventListener('change', async () => {
      update();
      const first = chosen()[0] || '';
      if (typed || first === suggestFor) return;
      suggestFor = first;
      if (!first) return;
      // Titel und Autor aus der Datei vorschlagen.
      const meta = await api.fileMeta(source.id, first).catch(() => null);
      if (!meta || typed || suggestFor !== first) return;
      title.value = meta.title || '';
      authors.value = (meta.authors || []).join(', ');
      update();
    });
    [title, authors].forEach((el) => el.addEventListener('input', () => { typed = true; update(); }));
    body.querySelectorAll('[data-split-mode]').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.splitMode)));

    runBtn.addEventListener('click', async () => {
      runBtn.disabled = true;
      try {
        const res = await api.splitBook(source.id, mode === 'new'
          ? { file_ids: chosen(), title: title.value.trim(), authors: authors.value.split(',').map((a) => a.trim()).filter(Boolean) }
          : { file_ids: chosen(), target_book_id: target.id });
        toast(`Verschoben nach „${res.title}“.`, 'ok', {
          actionLabel: 'Buch öffnen',
          onAction: () => { location.hash = `#/book/${encodeURIComponent(res.id)}`; },
        });
        sourcePicker.set(null);
        await showSource(null);
        [books] = await Promise.all([loadOwnBooks(), refreshLibrary()]);
      } catch (err) {
        toast(err.message, 'error');
        update();
      }
    });
  });
}
