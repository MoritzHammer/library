// Papierkorb als Block für die Werkzeuge: zurückholen, endgültig löschen, leeren. Am Server: trash_routes.
import { api } from './api.js';
import { $, html, render } from './dom.js';
import { confirmDialog, toast } from './ui.js';

const day = (iso) => new Date(iso).toLocaleDateString('de-DE', { day: 'numeric', month: 'long' });

export const trashBlock = () => ({
  id: 'sec-papierkorb', title: 'Papierkorb', hint: 'Gelöschtes bleibt 30 Tage und lässt sich so lange zurückholen.', fold: true,
  render: async (host, { signal }) => {
    let items = [];
    const load = async () => {
      items = await api.get('/api/trash', { signal });
      render(host, items.length ? html`
        <div class="stack">
          <ul class="list">${items.map((item, i) => html`
            <li class="list-row trash-row">
              <span class="grow"><span class="list-row-title">${item.title}</span><br><span class="meta-label">${item.label}, bleibt bis ${day(item.purge_at)}</span></span>
              <span class="row"><button type="button" class="btn" data-restore="${i}" aria-label="${item.title} zurückholen">Zurückholen</button>
              <button type="button" class="btn btn--danger" data-purge="${i}" aria-label="${item.title} endgültig löschen">Löschen</button></span>
            </li>`)}</ul>
          <div class="form-actions"><button type="button" class="btn btn--danger" data-empty>Papierkorb leeren</button></div>
        </div>` : html`<p class="body-copy">Der Papierkorb ist leer.</p>`);
    };

    const act = async (btn) => {
      const item = items[btn.dataset.restore ?? btn.dataset.purge];
      const path = item && `/api/trash/${item.kind}/${item.id}`;
      if (btn.dataset.restore) {
        await api.post(`${path}/restore`);
        toast(`„${item.title}“ ist wieder da.`, { kind: 'ok' });
      } else {
        const sure = await confirmDialog(item
          ? { title: 'Endgültig löschen?', message: `„${item.title}“ lässt sich danach nicht mehr zurückholen.`, confirmLabel: 'Endgültig löschen', danger: true }
          : { title: 'Papierkorb leeren?', message: 'Alles darin ist danach endgültig weg.', confirmLabel: 'Papierkorb leeren', danger: true });
        if (!sure) return;
        await api.del(path ?? '/api/trash');
      }
      await load();
    };
    host.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-restore], [data-purge], [data-empty]');
      if (!btn) return;
      btn.disabled = true;
      try {
        await act(btn);
      } catch (err) {
        if (err.name !== 'AbortError') toast(err.message, { kind: 'error' });
      } finally {
        btn.disabled = false;
      }
      // Der gedrückte Knopf ist nach dem Neuzeichnen weg, die Tastatur soll trotzdem hier weitermachen.
      if (document.activeElement === document.body) $('button', host)?.focus();
    });
    await load();
  },
});
