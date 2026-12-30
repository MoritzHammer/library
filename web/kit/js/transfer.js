// Import und Export als Blöcke für die Werkzeuge. Am Server: import_routes, csv_download und json_download.
import { api } from './api.js';
import { $, html, render } from './dom.js';
import { openModal, toast } from './ui.js';

const LABEL = { new: ['Neu', 'done'], duplicate: ['Schon da', 'mark'], error: ['Fehler', 'stopped'] };
const n = (value) => value.toLocaleString('de-DE');

/**
 * Datei wählen, Vorschau ansehen, übernehmen. Vor dem letzten Knopf ändert sich nichts.
 * hint nennt die erlaubten Dateien und woher man sie bekommt. onDone({ added }) nach dem Übernehmen.
 */
export const importBlock = ({ url = '/api/import', accept = '.csv', hint, onDone = null }) => ({
  id: 'sec-import', title: 'Import', hint,
  render: (host) => {
    render(host, html`<button type="button" class="btn" data-pick>Datei wählen</button><input type="file" accept="${accept}" data-file hidden>`);
    const [pick, input] = [$('[data-pick]', host), $('[data-file]', host)];
    pick.addEventListener('click', () => input.click());
    input.addEventListener('change', async () => {
      const [file] = input.files;
      input.value = ''; // Dieselbe Datei lässt sich nach einer Korrektur noch einmal wählen.
      if (!file) return;
      pick.disabled = true;
      pick.textContent = 'Wird gelesen …';
      try {
        const preview = await api.post(`${url}/preview`, file);
        pick.disabled = false;
        const added = await openPreview({ url, file, preview });
        if (added !== null) await onDone?.({ added });
      } catch (err) {
        toast(err.message, { kind: 'error' });
      } finally {
        pick.disabled = false;
        pick.textContent = 'Datei wählen';
      }
    });
  },
});

async function openPreview({ url, file, preview: { counts, rows } }) {
  const total = counts.new + counts.duplicate + counts.error;
  const modal = openModal({
    title: 'Import prüfen',
    body: html`
      <p class="body-copy"><strong>${file.name}</strong>: ${n(counts.new)} neu, ${n(counts.duplicate)} schon da, ${n(counts.error)} mit Fehler.</p>
      ${counts.duplicate ? html`<label class="checkbox-row"><input type="checkbox" data-duplicates><span>Auch übernehmen, was schon da ist</span></label>` : ''}
      <ul class="list">${rows.map((r) => html`
        <li class="list-row"><span class="grow"><span class="list-row-title">${r.title}</span>${r.detail ? html`<br><span class="meta-label">${r.detail}</span>` : ''}</span>
        <span class="badge badge--${LABEL[r.status][1]}">${LABEL[r.status][0]}</span></li>`)}</ul>
      ${rows.length < total ? html`<p class="hint">Zu sehen sind ${n(rows.length)} von ${n(total)} Zeilen.</p>` : ''}
      <div class="form-actions"><button type="button" class="btn" data-close>Abbrechen</button><button type="button" class="btn btn--primary" data-ok></button></div>`,
  });
  const ok = $('[data-ok]', modal.el);
  const again = $('[data-duplicates]', modal.el);
  const sync = () => {
    const count = counts.new + (again?.checked ? counts.duplicate : 0);
    ok.textContent = count ? `${n(count)} übernehmen` : 'Nichts zu übernehmen';
    ok.disabled = !count;
  };
  sync();
  again?.addEventListener('change', sync);
  ok.addEventListener('click', async () => {
    ok.disabled = true;
    ok.textContent = 'Wird übernommen …';
    try {
      const { added } = await api.post(`${url}?duplicates=${Boolean(again?.checked)}`, file);
      toast(`${n(added)} übernommen.`, { kind: 'ok' });
      modal.close(added);
    } catch (err) {
      toast(err.message, { kind: 'error' });
      sync();
    }
  });
  return modal.done;
}

/** files: [{ label: 'CSV für Excel', href: '/api/export.csv' }]. Den Dateinamen gibt der Server vor. */
export const exportBlock = ({ files, hint = 'Alle deine Daten als Datei.' }) => ({
  id: 'sec-export', title: 'Export', hint,
  render: (host) => render(host, html`<div class="row">${files.map((f) => html`<a class="btn" href="${f.href}" download>${f.label}</a>`)}</div>`),
});
