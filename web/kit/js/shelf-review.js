// Jahresrückblick unter dem Regal. Braucht /kit/css/charts.css.
// review: { months: [12 Zahlen], favorite: id }. Den Umfang je Monat liefert der Server, der Rest ergibt sich aus den Werken.
import { columnChart } from './charts.js';
import { html } from './dom.js';
import { posterShapes } from './shapes.js';

export const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
const nf = new Intl.NumberFormat('de-DE');

/** Wer am häufigsten vorkommt. Einmal reicht nicht, dann gäbe es nur Gleichstand. */
function mostNamed(items) {
  const count = new Map();
  for (const item of items) for (const name of new Set((item.by || '').split(', ').filter(Boolean))) count.set(name, (count.get(name) || 0) + 1);
  const [name, n] = [...count].reduce((best, entry) => (entry[1] > best[1] ? entry : best), ['', 1]);
  return name ? { name, n, item: items.find((i) => (i.by || '').split(', ').includes(name)) } : null;
}

const fact = (label, item, title, note) => html`<li class="review-fact">
  <div class="poster review-cover">${item.cover ? html`<img src="${item.cover}" alt="" loading="lazy" decoding="async">` : posterShapes(item.title)}</div>
  <div><p class="meta-label">${label}</p><p class="review-title">${title}</p><p class="meta-label">${note}</p></div></li>`;

function factsOf(items, favorite) {
  const { dvd, unit, nouns } = items[0];
  const most = (value) => items.reduce((top, i) => ((value(i) || 0) > (top ? value(top) : 0) ? i : top), null);
  const biggest = most((i) => i.size);
  const named = mostNamed(items);
  const chosen = items.find((i) => i.id === favorite);
  const best = chosen ?? most((i) => i.rating);
  return html`<ul class="review-facts">
    ${best ? fact(chosen ? 'Favorit' : 'Am besten bewertet', best, best.title, [best.by, best.rating ? `${(best.rating / 2).toLocaleString('de-DE')} ★` : ''].filter(Boolean).join(' · ')) : ''}
    ${biggest ? fact(dvd ? 'Am längsten' : 'Dickstes Buch', biggest, biggest.title, `${nf.format(biggest.size)} ${unit}`) : ''}
    ${named ? fact(dvd ? 'Am häufigsten von' : 'Am meisten gelesen von', named.item, named.name, `${nf.format(named.n)} ${nouns[1]}`) : ''}
  </ul>`;
}

/** `items` kommen aus shelfItems. Ein gemischtes Regal hat je Art einen Favoriten, dann ist `favorite` eine Liste. */
export function shelfReview({ review, unit = 'Seiten' }, items) {
  const kinds = [items.filter((i) => !i.dvd), items.filter((i) => i.dvd)].filter((list) => list.length);
  const favorites = [review.favorite].flat();
  return html`<section class="shelf-review stack" aria-label="Jahresrückblick">
    <h2 class="shelf-title">Jahresrückblick</h2>
    <div class="review-grid">
      ${review.months?.some((n) => n > 0) ? columnChart({ title: `${unit} pro Monat`, data: review.months.map((value, i) => ({ label: MONTHS[i].slice(0, 3), value })) }) : ''}
      ${kinds.map((list) => factsOf(list, favorites.find((id) => list.some((i) => i.id === id))))}
    </div>
  </section>`;
}
