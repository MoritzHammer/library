// Admin-Block "Textsuche in Büchern" in den Einstellungen: Schalter, Status, Index neu aufbauen.
import { api } from './api.js';

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

function sizeText(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1).replace('.', ',')} KB`;
  return `${(n / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`;
}

export function renderFulltextAdminBlock(host, { toast = () => {} } = {}) {
  host.innerHTML = `
    <section class="panel settings-panel" id="sec-fulltext">
      <div class="panel-head">
        <h2 class="shelf-title" style="font-size:0.9375rem;">Textsuche in Büchern</h2>
      </div>
      <p class="meta-label" style="margin:0 0 10px;">Macht den Text deiner E-Books durchsuchbar. Der Index liegt getrennt in search.db und lässt sich jederzeit neu aufbauen.</p>
      <div class="tools-check-row">
        <label class="checkbox-row">
          <input type="checkbox" id="ft-enabled" />
          <span>Text in Büchern durchsuchbar machen</span>
        </label>
      </div>
      <p class="ft-admin-status meta-label" id="ft-admin-status" role="status" aria-live="polite">Lade Status …</p>
      <div class="settings-actions">
        <button type="button" class="btn btn--outline btn--sm" id="ft-rebuild">Index neu aufbauen</button>
      </div>
    </section>`;

  const box = host.querySelector('#ft-enabled');
  const line = host.querySelector('#ft-admin-status');
  const rebuild = host.querySelector('#ft-rebuild');

  function show(s) {
    box.checked = Boolean(s.enabled);
    rebuild.disabled = !s.enabled;
    if (!s.enabled) {
      line.textContent = 'Ausgeschaltet. Der Index wurde gelöscht.';
      return;
    }
    const parts = [`${s.indexed_books} von ${s.total_books} Büchern erfasst`, `Index: ${sizeText(s.index_bytes)}`];
    if (s.running) parts.push('Wird gerade aufgebaut');
    if (s.failed_files) parts.push(`${s.failed_files} Datei(en) nicht lesbar`);
    if (s.too_large_files) parts.push(`${s.too_large_files} zu groß für die Suche`);
    line.textContent = parts.join(' · ');
  }

  async function load() {
    try {
      show(await api.fulltextStatus());
    } catch (err) {
      line.textContent = 'Status konnte nicht geladen werden.';
      toast(err.message, 'error');
    }
  }

  box.addEventListener('change', async () => {
    try {
      show(await api.fulltextSetEnabled(box.checked));
      toast(box.checked ? 'Textsuche eingeschaltet. Der Aufbau läuft im Hintergrund.' : 'Textsuche ausgeschaltet.', 'ok');
    } catch (err) {
      box.checked = !box.checked;
      toast(err.message, 'error');
    }
  });

  rebuild.addEventListener('click', async () => {
    try {
      await api.fulltextRebuild();
      toast('Index wird neu aufgebaut.', 'ok');
      setTimeout(load, 4000);
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  load();
}
