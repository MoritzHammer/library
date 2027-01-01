// Regale teilen (#/teilen): auswählen, Vorschau ansehen, öffentlichen Link verschicken. Die Seite selbst kommt aus dem Kit.

import { html } from '/kit/js/dom.js';
import { sharesView } from '/kit/js/shares.js';
import { request } from './api.js';
import { openShareDialog } from './share-dialog.js';
import { closeModal } from './ui.js';

const BASE = '/api/shelf-shares';
const save = (body) => request(BASE, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

const store = {
  list: (opts) => request(BASE, opts),
  preview: (what, opts) => request(`${BASE}/vorschau?what=${encodeURIComponent(what)}`, opts),
  create: (what) => save({ what }),
  setPartner: (link, partner, mode) => request(`${BASE}/${link.id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ partner, mode }) }),
  remove: (link) => request(`${BASE}/${link.id}`, { method: 'DELETE' }),
};

const more = (link, name, { onRemoved }) => openShareDialog({
  heading: 'Regal teilen',
  path: link.path,
  title: name,
  alt: `QR-Code zum Regal ${name}`,
  hint: 'Sichtbar sind Titel, Autoren, Seitenzahl, Sterne und Cover, bei einem Lesejahr auch die Seiten je Monat. Private Bücher fehlen immer.',
  expiresAt: link.expires_at,
  setExpiry: async (days) => Object.assign(link, await save({ what: link.what, expires_days: days })),
  revoke: () => store.remove(link),
  onRevoked: onRemoved,
});

const tipNote = html`Besucher können dir Bücher empfehlen. Das schaltest du unter <a class="link" href="#/settings">Einstellungen</a> mit „Buchvorschläge erlauben“ ein oder aus.`;

/** Was reserviert ist, bleibt geheim, auch hier. */
const note = (data) => (data.gifts
  ? html`${data.reserved ? (data.reserved === 1 ? 'Ein Wunsch ist' : `${data.reserved} Wünsche sind`) : 'Noch kein Wunsch ist'} als Geschenk reserviert. Welcher, steht nur auf der öffentlichen Seite.`
  : tipNote);

/** Am Handy führt der Weg zurück über „Mehr“, am Desktop über das Tagebuch. */
export function renderSharingView(root, hash, keepCleanup) {
  closeModal(false); // Der Dialog der Regale verlinkt hierher.
  const left = new AbortController();
  const { signal } = left;
  keepCleanup(() => left.abort());
  const view = sharesView({
    groups: () => request(`${BASE}/auswahl`, { signal }),
    back: window.matchMedia('(min-width: 961px)').matches ? { href: '#/tagebuch', label: 'Tagebuch' } : { href: '#/mehr', label: 'Mehr' },
    store,
    more,
    note,
  });
  return view({ root, query: new URLSearchParams(hash.split('?')[1] || ''), signal });
}
