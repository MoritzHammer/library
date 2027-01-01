// Zwei Regale auf einer Seite: als eines, z. B. Bücher und Filme eines Jahres, oder im Vergleich, z. B. mit einem Freund.
// Das zweite kommt über seinen öffentlichen Link, auch von einem anderen Server. Nur der Browser holt es, der eigene Server fragt nie dort an.
import { html, render } from './dom.js';
import { mountShelf } from './shelf.js';

const MAX_ITEMS = 3000;
const TONE_DIFF = 2; // Ab einem ganzen Stern Unterschied seid ihr uneins.
const SHOWN = 6;

const text = (value, max = 300) => (typeof value === 'string' ? value.slice(0, max) : '');
const count = (value, max) => (Number.isFinite(value) && value > 0 ? Math.min(Math.round(value), max) : null);
const pair = (value, fallback) => (Array.isArray(value) && value.length === 2 ? value.map((v) => text(v, 40)) : fallback);

/** Lädt ein fremdes Regal. Übernommen wird nur, was das Regal kennt, und Bilder nur mit http oder https. */
export async function loadPartner(url) {
  const res = await fetch(`${url}/daten`, { credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(res.status === 404 ? 'Das zweite Regal wird nicht mehr geteilt.' : 'Das zweite Regal lädt gerade nicht.');
  const data = await res.json();
  if (!Array.isArray(data?.items)) throw new Error('Unter dem zweiten Link steht kein Regal.');
  const cover = (raw) => { try { const at = new URL(raw, url); return /^https?:$/.test(at.protocol) ? at.href : ''; } catch { return ''; } };
  const look = data.look === 'dvd' ? 'dvd' : 'book';
  return {
    title: text(data.title), owner: text(data.owner), mark: text(data.mark, 20), order: text(data.order, 40), look,
    unit: text(data.unit, 40) || 'Seiten', nouns: pair(data.nouns, ['Buch', 'Bücher']),
    review: data.review ? { favorite: text(data.review.favorite) } : null,
    items: data.items.slice(0, MAX_ITEMS).filter((i) => i && text(i.title)).map((i) => ({
      id: text(String(i.id)), title: text(i.title), by: text(i.by), note: text(i.note), tone: text(i.tone, 10), look,
      size: count(i.size, 1e6), rating: count(i.rating, 10), month: count(i.month, 12), cover: i.cover ? cover(text(i.cover, 1000)) : '',
    })),
  };
}

const same = (a, b) => (a || '').trim().toLocaleLowerCase('de-DE') === (b || '').trim().toLocaleLowerCase('de-DE');

/** Ein Regal aus zweien. Bei einem Jahr nach Monaten gemischt, sonst gleichmäßig verteilt. */
export function mergeShelves(a, b) {
  const own = (data, key) => data.items.map((item, i) => ({ ...item, id: `${key}${item.id}`, look: data.look || 'book', unit: data.unit, nouns: data.nouns, place: (i + 0.5) / data.items.length }));
  const items = [...own(a, 'a'), ...own(b, 'b')];
  const dated = items.every((i) => i.month);
  items.sort((x, y) => (dated ? x.month - y.month : 0) || x.place - y.place);
  const mixed = (a.look || 'book') !== (b.look || 'book');
  const year = a.mark && a.mark === b.mark;
  const one = same(a.owner, b.owner) || !a.owner || !b.owner;
  return {
    title: year ? (one ? 'Mein Jahr' : 'Unser Jahr') : `${a.title} und ${b.title}`,
    owner: one ? a.owner || b.owner : `${a.owner} und ${b.owner}`,
    mark: year ? a.mark : '',
    order: dated ? 'Monat' : 'Gemischt',
    look: mixed ? 'mixed' : a.look,
    unit: mixed ? 'Titel' : a.unit, nouns: mixed ? ['Titel', 'Titel'] : a.nouns,
    review: a.review && b.review && dated && year
      ? { months: Array.from({ length: 12 }, (_, m) => items.filter((i) => i.month === m + 1).reduce((s, i) => s + (mixed ? 1 : i.size || 0), 0)), favorite: [a.review.favorite && `a${a.review.favorite}`, b.review.favorite && `b${b.review.favorite}`].filter(Boolean) }
      : null,
    items,
  };
}

/** Das Regal einer öffentlichen Seite samt zweitem. `missing` sagt, warum das zweite fehlt. */
export async function withPartner(data) {
  if (!data.partner) return { data };
  try {
    const other = await loadPartner(data.partner.url);
    return data.partner.mode === 'vergleich' ? { data, other } : { data: mergeShelves(data, other), merged: true };
  } catch (err) {
    return { data, missing: err instanceof TypeError || err.name === 'TimeoutError' ? 'Das zweite Regal ist gerade nicht erreichbar.' : err.message };
  }
}

const plain = (value) => value.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('de-DE').replace(/ß/g, 'ss');
// Untertitel schreibt jeder anders, sie zählen nicht.
const titleKey = (item) => plain(item.title.split(/: | – | - /)[0]).replace(/[^\p{L}\p{N}]+/gu, '') || plain(item.title);
const names = (item) => new Set(plain(item.by || '').split(',').map((name) => name.trim().split(/\s+/).at(-1)).filter(Boolean));

/** Dasselbe Werk, auch wenn die beiden es etwas anders eingetragen haben. */
function isSame(a, b) {
  const [x, y] = [names(a), names(b)];
  return !x.size || !y.size || [...x].some((name) => y.has(name));
}

/** Teilt zwei Regale in Gemeinsames und das, was nur einer hat. */
export function compareShelves(a, b) {
  const byTitle = Map.groupBy ? Map.groupBy(b.items, titleKey) : b.items.reduce((map, i) => map.set(titleKey(i), [...(map.get(titleKey(i)) ?? []), i]), new Map());
  const taken = new Set();
  const both = [];
  const onlyA = [];
  for (const item of a.items) {
    const other = byTitle.get(titleKey(item))?.find((o) => !taken.has(o) && isSame(item, o));
    if (other) { taken.add(other); both.push([item, other]); } else onlyA.push(item);
  }
  return { both, onlyA, onlyB: b.items.filter((i) => !taken.has(i)) };
}

const stars = (rating) => (rating ? `${(rating / 2).toLocaleString('de-DE')} ★` : 'ohne Sterne');

/** Vergleich: was beide kennen, wo die Sterne auseinandergehen, und was jeder allein hat. */
export function mountCompare(el, a, b, { signal } = {}) {
  const [nameA, nameB] = [a.owner || 'Regal 1', same(a.owner, b.owner) || !b.owner ? b.title || 'Regal 2' : b.owner];
  const { both, onlyA, onlyB } = compareShelves(a, b);
  const apart = both.filter(([x, y]) => x.rating && y.rating && Math.abs(x.rating - y.rating) >= TONE_DIFF).sort((p, q) => Math.abs(q[0].rating - q[1].rating) - Math.abs(p[0].rating - p[1].rating)).slice(0, SHOWN);
  const dvd = a.look === 'dvd';
  const number = (n) => n.toLocaleString('de-DE');
  render(el, html`<div class="shelf-compare stack stack--loose">
    <header class="shelf-head"><div><p class="shelf-owner">Gemeinsames Regal</p><h1 class="section-title">${nameA} und ${nameB}</h1></div>${a.mark && a.mark === b.mark ? html`<p class="shelf-mark">${a.mark}</p>` : ''}</header>
    <dl class="compare-sums">${[[nameA, a.items.length], ['Gemeinsam', both.length], [nameB, b.items.length]].map(([label, n]) => html`<div><dt class="meta-label">${label}</dt><dd class="big-number">${number(n)}</dd></div>`)}</dl>
    ${both.length ? html`<div data-part="both"></div>` : html`<p class="body-copy">Bis jetzt habt ihr nichts gemeinsam. Unten steht, was ihr euch empfehlen könnt.</p>`}
    ${apart.length ? html`<section class="stack stack--tight"><h2 class="shelf-title">Da seid ihr uneins</h2><ul class="list">${apart.map(([x, y]) => html`<li class="list-row"><span class="grow list-row-title">${x.title}</span><span class="meta-label">${nameA} ${stars(x.rating)}</span><span class="meta-label">${nameB} ${stars(y.rating)}</span></li>`)}</ul></section>` : ''}
    <div class="shelf-pair">${onlyA.length ? html`<div data-part="a"></div>` : ''}${onlyB.length ? html`<div data-part="b"></div>` : ''}</div>
  </div>`);
  const part = (key, data) => { const host = el.querySelector(`[data-part="${key}"]`); if (host) mountShelf(host, { ...data, mark: '', review: null }, { heading: 2, signal }); };
  // Gelb ist hier nur, wofür beide fünf Sterne geben. Alles andere steht im Text.
  const note = ([x, y]) => ({ ...x, rating: x.rating === 10 && y.rating === 10 ? 10 : null, note: `${nameA} ${stars(x.rating)}, ${nameB} ${stars(y.rating)}`, href: '' });
  part('both', { ...a, owner: '', title: dvd ? 'Beide gesehen' : 'Beide gelesen', items: both.map(note) });
  part('a', { ...a, owner: '', title: `Nur ${nameA}`, items: onlyA });
  part('b', { ...b, owner: '', title: `Nur ${nameB}`, items: onlyB });
}
