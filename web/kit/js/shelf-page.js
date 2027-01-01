// Öffentliche Seite eines geteilten Regals, ohne Anmeldung. Das HTML liefert der Server (share.rs), die Daten liegen unter
// derselben Adresse mit /daten am Ende. Aufbau der Daten: siehe mountShelf, dazu partner, tips und gifts.
import { api } from './api.js';
import { $, html, render } from './dom.js';
import { emptyState } from './shapes.js';
import { openFilm } from './shelf-film.js';
import { giftsOf } from './shelf-gifts.js';
import { mountCompare, withPartner } from './shelf-pair.js';
import { openPoster } from './shelf-poster.js';
import { mountTips } from './shelf-tips.js';
import { mountShelf } from './shelf.js';

const root = $('#view-root');
const base = location.pathname.replace(/\/$/, '');

async function start() {
  let own;
  try {
    own = await api.get(`${base}/daten`);
  } catch (err) {
    const gone = err.status === 404;
    render(root, html`<h1 class="visually-hidden">Regal</h1>${emptyState({ title: gone ? 'Dieses Regal gibt es nicht mehr' : 'Das Regal lädt nicht', text: gone ? 'Der Link wurde zurückgezogen oder ist abgelaufen.' : err.message })}`);
    return;
  }
  const { data, other, merged, missing } = await withPartner(own);
  if (!data.items.length) {
    render(root, html`<h1 class="section-title">${data.title}</h1>${emptyState({ title: 'Noch leer', text: 'Hier steht bald etwas.' })}`);
    return;
  }
  render(root, html`<div class="stack stack--loose">${missing ? html`<p class="meta-label" role="status">${missing}</p>` : ''}<div data-shelf></div><div data-tips></div></div>`);
  const host = $('[data-shelf]', root);
  if (own.tips) mountTips($('[data-tips]', root), own, `${base}/vorschlag`);
  if (other) { mountCompare(host, data, other); return; }

  // Die Reihenfolge steht in der Adresse, so verschickt der Besitzer sie mit.
  let sort = new URLSearchParams(location.search).get('ordnung') ?? '';
  const gifts = own.gifts && !merged ? giftsOf(data, base) : null;
  const many = data.items.length > 2;
  const shelf = mountShelf(host, data, {
    sort,
    onSort: (key) => { sort = key; history.replaceState(null, '', key ? `${base}?ordnung=${key}` : base); },
    extra: gifts?.extra, dim: gifts?.dim,
    tools: html`${gifts ? html`<div class="shares-tools" data-gifts></div>` : ''}${many || merged ? html`<div class="row">${many ? html`<button type="button" class="btn" data-film>Zeitraffer</button>` : ''}${merged ? html`<button type="button" class="btn" data-poster>Als Poster oder Story</button>` : ''}</div>` : ''}`,
  });
  gifts?.attach(host, shelf);
  $('[data-film]', host)?.addEventListener('click', () => openFilm(data, { sort }));
  $('[data-poster]', host)?.addEventListener('click', () => openPoster(data, { sort }));
}
start();
