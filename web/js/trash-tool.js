// Einstellungsblock "Papierkorb": gelöschte und zusammengeführte Bücher wiederherstellen oder endgültig löschen.

import { api } from './api.js';
import { formatDate } from './dates.js';
import { toolBlock } from './tool-block.js';
import { $, confirmDialog, esc, fmtSize, toast } from './ui.js';

/** Meldung nach dem Löschen oder Zusammenführen mit „Rückgängig“. */
export function toastRestorable(message, bookId, onRestored) {
  toast(message, 'ok', {
    actionLabel: 'Rückgängig',
    actionTitle: 'Buch aus dem Papierkorb wiederherstellen',
    onAction: async () => {
      const res = await api.restoreTrashedBook(bookId);
      toast(`„${res.title}“ ist wieder da.`, 'ok');
      await onRestored?.(res.book_id);
    },
  });
}

function itemHtml(t) {
  const how = t.kind === 'merge'
    ? `Zusammengeführt mit „${esc(t.keep_title || '')}“`
    : 'Gelöscht';
  const files = t.file_count ? ` · ${t.file_count === 1 ? '1 Datei' : `${t.file_count} Dateien`}, ${fmtSize(t.file_size)}` : '';
  const left = t.days_left === 1 ? 'noch 1 Tag' : `noch ${t.days_left} Tage`;
  return `
    <li class="tool-row" data-trash-id="${esc(t.id)}">
      <span class="tool-row-main">
        <strong>${esc(t.title)}</strong>
        <span class="tool-sub">${esc((t.authors || []).join(', ') || 'Unbekannter Autor')}</span>
        <span class="tool-sub">${how} am ${esc(formatDate(t.deleted_at.slice(0, 10)))}${files} · ${left}</span>
      </span>
      <span class="tool-row-actions">
        <button type="button" class="btn btn--outline btn--sm" data-trash-restore title="${t.kind === 'merge' ? 'Zusammenführen rückgängig machen' : 'Buch wiederherstellen'}">Wiederherstellen</button>
        <button type="button" class="btn btn--danger btn--sm" data-trash-purge title="Buch und Dateien endgültig löschen">Endgültig löschen</button>
      </span>
    </li>`;
}

export function renderTrashBlock(host, { refreshLibrary }) {
  toolBlock(host, {
    id: 'sec-papierkorb',
    title: 'Papierkorb',
    hint: 'Gelöschte und zusammengeführte Bücher bleiben hier 30 Tage.',
  }, async (body) => {
    const render = async () => {
      const items = await api.listTrash();
      if (!items.length) {
        body.innerHTML = '<p class="hint">Der Papierkorb ist leer.</p>';
        return;
      }
      body.innerHTML = `
        <ul class="tool-list">${items.map(itemHtml).join('')}</ul>
        <div class="form-actions">
          <button type="button" class="btn btn--danger btn--sm" data-trash-empty title="Alle Einträge endgültig löschen">Papierkorb leeren</button>
        </div>`;

      const run = async (btn, action) => {
        const row = btn.closest('[data-trash-id]') || body;
        row.querySelectorAll('button').forEach((b) => { b.disabled = true; });
        try {
          await action();
          await render();
        } catch (err) {
          row.querySelectorAll('button').forEach((b) => { b.disabled = false; });
          toast(err.message, 'error');
        }
      };
      body.querySelectorAll('[data-trash-id]').forEach((row) => {
        const item = items.find((t) => t.id === row.dataset.trashId);
        $('[data-trash-restore]', row).addEventListener('click', (e) => run(e.currentTarget, async () => {
          const res = await api.restoreTrash(item.id);
          toast(`„${res.title}“ ist wieder da.`, 'ok', {
            actionLabel: 'Buch öffnen',
            onAction: () => { location.hash = `#/book/${encodeURIComponent(res.book_id)}`; },
          });
          await refreshLibrary();
        }));
        $('[data-trash-purge]', row).addEventListener('click', async (e) => {
          const btn = e.currentTarget;
          const ok = await confirmDialog({
            title: 'Endgültig löschen',
            message: `„${item.title}“ samt Dateien löschen? Das lässt sich nicht rückgängig machen.`,
            confirmLabel: 'Endgültig löschen',
            danger: true,
          });
          if (ok) run(btn, () => api.purgeTrash(item.id));
        });
      });
      $('[data-trash-empty]', body).addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        const ok = await confirmDialog({
          title: 'Papierkorb leeren',
          message: `${items.length === 1 ? 'Ein Buch' : `${items.length} Bücher`} samt Dateien löschen? Das lässt sich nicht rückgängig machen.`,
          confirmLabel: 'Papierkorb leeren',
          danger: true,
        });
        if (ok) run(btn, () => api.emptyTrash());
      });
    };
    await render();
  });
}
