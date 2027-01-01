// Wunschregal: Besucher reservieren ein Werk als Geschenk. Was schon reserviert ist, zeigt die Seite erst auf Wunsch,
// damit sich der Besitzer auf seiner eigenen Seite nichts verrät.
// Server: GET <Seite>/geschenke → { reserved: [id] }, POST { id } → { token }, DELETE { id, token }.
import { api } from './api.js';
import { $, html, render } from './dom.js';
import { confirmDialog, toast } from './ui.js';

const KEY = 'mh_gifts';
const read = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } };

/** Liefert { dim, extra, attach } für mountShelf. `base` ist die Adresse der Seite. */
export function giftsOf(data, base) {
  let reserved = null; // Erst bekannt, wenn jemand schenken will.
  const own = () => read()[base] ?? {};
  const keep = (id, token) => {
    const all = read();
    const mine = { ...all[base], [id]: token };
    if (!token) delete mine[id];
    try { localStorage.setItem(KEY, JSON.stringify({ ...all, [base]: mine })); } catch { /* dann lässt es sich hier nicht zurücknehmen */ }
  };
  const extra = (item) => {
    if (!reserved) return '';
    if (own()[item.id]) return html`<button type="button" class="btn shelf-pick-link" data-gift-undo="${item.id}">Doch nicht schenken</button>`;
    if (reserved.has(item.id)) return html`<p class="badge">Schon reserviert</p>`;
    return html`<button type="button" class="btn btn--primary shelf-pick-link" data-gift="${item.id}">Ich schenke das</button>`;
  };

  function attach(host, shelf) {
    const load = async () => { reserved = new Set((await api.get(`${base}/geschenke`)).reserved); };
    const draw = () => render($('[data-gifts]', host), reserved
      ? html`<p class="meta-label" role="status">Blasse Titel sind schon reserviert. Wähle einen anderen und tippe auf „Ich schenke das“. ${data.owner || 'Der Besitzer'} erfährt nur, dass etwas reserviert ist.</p>`
      : html`<p class="meta-label">Ein Wunsch lässt sich reservieren, damit ihn niemand doppelt schenkt.</p><button type="button" class="btn btn--primary" data-gift-start>Geschenk aussuchen</button>`);
    draw();
    host.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-gift-start], [data-gift], [data-gift-undo]');
      if (!btn) return;
      const { gift, giftUndo } = btn.dataset;
      if ('giftStart' in btn.dataset && !await confirmDialog({ title: 'Geschenk aussuchen?', message: `Danach siehst du, was schon reserviert ist. Bist du ${data.owner || 'der Besitzer'}, schau lieber nicht nach.`, confirmLabel: 'Anzeigen' })) return;
      btn.disabled = true;
      try {
        if (gift) keep(gift, (await api.post(`${base}/geschenke`, { id: gift })).token);
        if (giftUndo) { await api.del(`${base}/geschenke`, { body: { id: giftUndo, token: own()[giftUndo] } }); keep(giftUndo, null); }
        if (gift) toast('Reserviert. Zurücknehmen kannst du es auf diesem Gerät.', { kind: 'ok' });
      } catch (err) { toast(err.message, { kind: 'error' }); }
      await load().catch((err) => toast(err.message, { kind: 'error' }));
      draw();
      shelf.refresh();
      if (document.activeElement === document.body) $('.shelf-svg', host)?.focus({ preventScroll: true });
    });
  }
  return { dim: (item) => Boolean(reserved?.has(item.id)) && !own()[item.id], extra, attach };
}
