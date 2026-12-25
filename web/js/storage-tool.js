// Einstellungsblock "Speicher": Platzverbrauch der eigenen Bücher, größte Dateien, mehrere Formate, fehlende Dateien.

import { html, render } from '/kit/js/dom.js';
import { api } from './api.js';
import { toolBlock } from './tool-block.js';
import { $, confirmDialog, fmtSize, toast } from './ui.js';

const fileCount = (n) => (n === 1 ? '1 Datei' : `${n} Dateien`);
const bookLink = (id, title) => html`<a href="#/book/${encodeURIComponent(id)}">${title}</a>`;

function rowHtml(id, title, sub, size, action = '') {
  return html`
    <li class="tool-row">
      <span class="tool-row-main">${bookLink(id, title)}<span class="tool-sub">${sub}</span></span>
      <span class="tool-row-actions"><span class="tool-size">${fmtSize(size)}</span>${action}</span>
    </li>`;
}

function foldHtml(label, rows) {
  return rows.length ? html`
    <details class="settings-more">
      <summary class="settings-more-sum"><span>${label}</span></summary>
      <div class="settings-more-body"><ul class="tool-list">${rows}</ul></div>
    </details>` : '';
}

export function renderStorageBlock(host) {
  toolBlock(host, {
    id: 'sec-speicher',
    title: 'Speicher',
    hint: 'Was deine Bücher an Platz brauchen und ob alle Dateien da sind.',
  }, async (body) => {
    const draw = async () => {
      const r = await api.storageReport();
      const facts = [
        ['Buchdateien', `${fileCount(r.file_count)} · ${fmtSize(r.files_size)}`],
        ...r.formats.map((f) => [f.format.toUpperCase(), `${fileCount(f.count)} · ${fmtSize(f.size)}`, true]),
        ['Cover', fmtSize(r.covers_size)],
        r.originals_size ? ['Original-Sicherungen', fmtSize(r.originals_size)] : null,
        r.trash_size ? ['Papierkorb', fmtSize(r.trash_size)] : null,
        r.free != null ? ['Frei auf dem Server', fmtSize(r.free)] : null,
      ].filter(Boolean);
      render(body, html`
        <dl class="storage-facts">
          ${facts.map(([k, v, sub]) => html`<div${sub ? html` class="is-sub"` : ''}><dt>${k}</dt><dd>${v}</dd></div>`)}
        </dl>
        ${r.missing.length ? html`
          <div class="alert-box" role="alert">
            <strong>${r.missing.length === 1 ? 'Eine Datei fehlt' : `${r.missing.length} Dateien fehlen`} auf dem Server</strong>
            <span>Der Eintrag ist noch da, die Datei nicht. Lade sie neu hoch oder entferne den Eintrag.</span>
          </div>
          <ul class="tool-list">
            ${r.missing.map((f) => rowHtml(f.book_id, f.title, f.original_name, f.size,
              html`<button type="button" class="btn btn--danger btn--sm" data-missing="${f.file_id}" title="Eintrag ohne Datei entfernen">Eintrag entfernen</button>`))}
          </ul>` : html`<p class="hint">Alle Dateien sind vorhanden.</p>`}
        ${foldHtml('Größte Dateien', r.largest.map((f) => rowHtml(f.book_id, f.title, `${f.format.toUpperCase()} · ${f.original_name}`, f.size)))}
        ${foldHtml(`Bücher mit mehreren Dateien (${r.multi.length})`, r.multi.map((b) => rowHtml(b.book_id, b.title, b.formats.map((f) => f.toUpperCase()).join(', '), b.size)))}`);

      body.querySelectorAll('[data-missing]').forEach((btn) => btn.addEventListener('click', async () => {
        const file = r.missing.find((f) => f.file_id === btn.dataset.missing);
        const ok = await confirmDialog({
          title: 'Eintrag entfernen',
          message: `„${file.original_name}“ aus „${file.title}“ entfernen? Das Buch bleibt erhalten.`,
          confirmLabel: 'Eintrag entfernen',
          danger: true,
        });
        if (!ok) return;
        try {
          await api.deleteFile(file.book_id, file.file_id);
          toast('Eintrag entfernt.', 'ok');
          await draw();
        } catch (err) {
          toast(err.message, 'error');
        }
      }));
    };
    await draw();
  });
}
