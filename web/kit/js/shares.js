// Seite „Regale teilen“: auswählen, ansehen, Link verschicken, zurückziehen. Am Server: Shares aus share.rs.
import { api } from './api.js';
import { $, html, render } from './dom.js';
import { emptyState } from './shapes.js';
import { mountShelf } from './shelf.js';
import { openPoster } from './shelf-poster.js';
import { confirmDialog, openModal, toast } from './ui.js';

const SHOWN = 6;

/** Teilen-Menü des Geräts, sonst Zwischenablage, sonst zum Abschreiben. */
export async function sendLink(path, title) {
  const url = new URL(path, location.origin).href;
  if (navigator.share) {
    try { await navigator.share({ title, url }); return; } catch (err) { if (err?.name === 'AbortError') return; }
  }
  try {
    await navigator.clipboard.writeText(url);
    toast('Link kopiert.', { kind: 'ok' });
  } catch {
    openModal({ title: 'Link', size: 'small', body: html`<div class="field"><label for="share-url">Adresse der Seite</label><input class="input" id="share-url" readonly value="${url}"></div>`, focus: '#share-url' });
  }
}

/** Ein Link ist { id, what, path }. Wer eigene Endpunkte hat, gibt ein Objekt mit denselben Funktionen an. */
const KIT_STORE = {
  list: (opts) => api.get('/api/shares', opts),
  preview: (what, opts) => api.get(`/api/shares/vorschau?what=${encodeURIComponent(what)}`, opts),
  create: (what) => api.post('/api/shares', { what }),
  remove: (link) => api.del(`/api/shares/${link.id}`),
};

/**
 * Ansicht für die Routen der App, z. B. { path: '/teilen', view: sharesView({ … }) }.
 * groups(ctx): [{ label, items: [{ what, label, count }] }], was sich teilen lässt. Leere Gruppen entfallen.
 * route: eigene Adresse. Die Vorschau liegt darunter mit ?was=…
 * more(link, title): optional ein weiterer Dialog zum Link, z. B. mit QR-Code. Erscheint als „QR-Code und Ablauf“.
 */
export const sharesView = ({ groups, route = '#/teilen', nouns = ['Buch', 'Bücher'], title = 'Regale teilen', back = null, store = KIT_STORE, more = null }) => async (ctx) => {
  const { root, query, signal } = ctx;
  const what = query.get('was');
  const href = (key) => `${route}?was=${encodeURIComponent(key)}`;
  const number = (n) => `${n.toLocaleString('de-DE')} ${nouns[n === 1 ? 0 : 1]}`;
  if (what) { await preview(); return; }

  const [found, links] = await Promise.all([groups(ctx), store.list({ signal })]);
  const filled = found.filter((g) => g.items.length);
  const names = new Map(filled.flatMap((g) => g.items.map((i) => [i.what, { ...i, group: g.label }])));
  const shared = new Set(links.map((l) => l.what));
  const row = (item, sub) => html`<li><a class="list-row" href="${href(item.what)}"><span class="grow"><span class="list-row-title">${item.label}</span>${sub ? html`<br><span class="meta-label">${sub}</span>` : ''}</span>${shared.has(item.what) ? html`<span class="badge badge--done">Geteilt</span>` : ''}<span class="meta-label">${item.count == null ? '' : number(item.count)}</span></a></li>`;
  const rest = (g) => html`<details class="fold"><summary class="fold-head">${g.items.length - SHOWN} weitere</summary><ul class="list fold-body">${g.items.slice(SHOWN).map((i) => row(i))}</ul></details>`;
  const active = links.map((l) => names.get(l.what) ?? { what: l.what, label: 'Gerade leer', group: '', count: 0 });
  render(root, html`${back ? html`<a class="settings-back shares-back" href="${back.href}"><span aria-hidden="true">←</span> ${back.label}</a>` : ''}
    <div class="page-head"><h1 class="section-title">${title}</h1></div>
    <div class="stack stack--loose narrow">
      <p class="body-copy">Wähle aus, was du zeigen willst. Aus der Vorschau machst du ein Poster oder einen Link zum Verschicken. Öffentlich wird es erst mit dem Link.</p>
      ${active.length ? html`<section class="stack stack--tight"><h2 class="shelf-title">Öffentlich</h2><ul class="list">${active.map((i) => row(i, i.group))}</ul></section>` : ''}
      ${filled.map((g) => html`<section class="stack stack--tight"><h2 class="shelf-title">${g.label}</h2><ul class="list">${g.items.slice(0, SHOWN).map((i) => row(i))}</ul>${g.items.length > SHOWN ? rest(g) : ''}</section>`)}
      ${filled.length ? '' : emptyState({ title: 'Noch nichts zu teilen', text: `Sobald du ${nouns[1]} eingetragen hast, stehen sie hier.` })}
    </div>`);

  async function preview() {
    const backLink = html`<a class="settings-back shares-back" href="${route}"><span aria-hidden="true">←</span> ${title}</a>`;
    const [data, all] = await Promise.all([store.preview(what, { signal }), store.list({ signal })]);
    let link = all.find((l) => l.what === what) ?? null;
    const name = [data.title, data.mark].filter(Boolean).join(' ');
    render(root, html`${backLink}<div data-shelf></div>`);
    const host = $('[data-shelf]', root);
    if (!data.items.length) {
      render(host, html`<h1 class="section-title">${name}</h1><div class="shares-tools" data-tools></div>${emptyState({ title: 'Noch leer', text: 'Hier steht gerade nichts, das sich zeigen lässt.' })}`);
    } else mountShelf(host, data, { signal, tools: html`<div class="shares-tools" data-tools></div>` });
    const tools = $('[data-tools]', host);
    const draw = () => render(tools, html`
      <p class="meta-label" role="status">${link ? 'Öffentlich: Wer den Link hat, sieht diese Seite. Sie bleibt immer aktuell.' : 'Vorschau: Das siehst nur du.'}</p>
      <div class="row">${link ? html`
        ${link.path ? html`<button type="button" class="btn btn--primary" data-act="send">Link verschicken</button><a class="btn" href="${link.path}" target="_blank" rel="noopener">Seite öffnen</a>` : ''}
        ${more ? html`<button type="button" class="btn" data-act="more">QR-Code und Ablauf</button>` : ''}
        <button type="button" class="btn btn--quiet" data-act="stop">Nicht mehr teilen</button>`
        : data.items.length ? html`<button type="button" class="btn btn--primary" data-act="create">Öffentlich teilen</button>` : ''}
        ${data.items.length ? html`<button type="button" class="btn" data-act="poster">Als Poster</button>` : ''}</div>`);
    draw();
    const acts = {
      create: async () => { link = await store.create(what); draw(); if (link.path) await sendLink(link.path, name); },
      poster: () => openPoster(data),
      send: () => sendLink(link.path, name),
      more: () => more(link, name, { onRemoved: () => { link = null; draw(); } }),
      stop: async () => {
        if (!await confirmDialog({ title: 'Nicht mehr teilen?', message: 'Der verschickte Link geht danach nicht mehr. Teilst du wieder, entsteht ein neuer.', confirmLabel: 'Nicht mehr teilen', danger: true })) return;
        await store.remove(link);
        link = null;
        draw();
      },
    };
    tools.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-act]');
      if (!btn) return;
      btn.disabled = true;
      try { await acts[btn.dataset.act](); } catch (err) { toast(err.message, { kind: 'error' }); } finally { btn.disabled = false; }
      if (document.activeElement === document.body) $('button', tools)?.focus();
    }, { signal });
  }
};
