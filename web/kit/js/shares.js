// Seite „Regale teilen“: auswählen, ansehen, Link verschicken, zurückziehen. Am Server: Shares aus share.rs.
import { api } from './api.js';
import { $, html, render } from './dom.js';
import { emptyState } from './shapes.js';
import { openFilm } from './shelf-film.js';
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

/** Code zum Einbetten des Regals in eine andere Seite. */
function openEmbed(path, name) {
  const state = { farbe: '', hoehe: 300 };
  const src = () => `${new URL(path, location.origin).href.replace(/\?.*/, '')}/einbetten${[path.split('?')[1], state.farbe && `farbe=${state.farbe}`].filter(Boolean).map((part, i) => `${i ? '&' : '?'}${part}`).join('')}`;
  const code = () => String(html`<iframe src="${src()}" title="${name}" width="100%" height="${state.hoehe}" style="border:0" loading="lazy"></iframe>`);
  const { el } = openModal({
    title: 'Einbetten', size: 'wide', focus: '#embed-code',
    body: html`<div class="stack">
      <p class="body-copy">Füge diesen Code auf deiner Seite ein. Das Regal hält sich selbst aktuell, ein Tipp darauf öffnet die ganze Seite.</p>
      <div class="form-grid">
        <div class="field"><label for="embed-color">Darstellung</label><select class="select" id="embed-color"><option value="">Wie das Gerät</option><option value="hell">Hell</option><option value="dunkel">Dunkel</option></select></div>
        <div class="field"><label for="embed-height">Höhe</label><select class="select" id="embed-height"><option value="300">Eine Reihe</option><option value="480">Zwei Reihen</option><option value="660">Drei Reihen</option></select></div>
      </div>
      <div data-frame></div>
      <div class="field"><label for="embed-code">Code</label><textarea class="textarea embed-code" id="embed-code" readonly rows="4" spellcheck="false"></textarea></div>
      <div class="form-actions"><button type="button" class="btn btn--primary" data-copy>Code kopieren</button></div></div>`,
  });
  const draw = () => {
    $('#embed-code', el).value = code();
    render($('[data-frame]', el), html`<iframe class="embed-frame" src="${src()}" title="Vorschau" data-vars="--frame:${state.hoehe}px"></iframe>`);
  };
  $('#embed-color', el).addEventListener('change', (e) => { state.farbe = e.target.value; draw(); });
  $('#embed-height', el).addEventListener('change', (e) => { state.hoehe = Number(e.target.value); draw(); });
  $('[data-copy]', el).addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(code()); toast('Code kopiert.', { kind: 'ok' }); } catch { $('#embed-code', el).select(); }
  });
  draw();
}

/** Zweites Regal auf derselben Seite. Ergebnis: { partner, mode }, '' trennt, null ist abgebrochen. */
async function askPartner(link) {
  const { partner } = link;
  const modal = openModal({
    title: 'Zweites Regal dazu', focus: '#pair-url',
    body: html`<form class="stack">
      <p class="body-copy">Füge den Link eines anderen geteilten Regals ein, aus deiner Bibliothek, aus Movies oder von einem Freund.</p>
      <div class="field"><label for="pair-url">Link zum zweiten Regal</label><input class="input" id="pair-url" name="partner" type="url" required maxlength="500" placeholder="https://" value="${partner?.url ?? ''}"></div>
      <fieldset class="stack stack--tight"><legend class="meta-label">Zusammen zeigen</legend>
        <label class="checkbox-row"><input type="radio" name="mode" value="eins" ${partner?.mode === 'vergleich' ? '' : html`checked`}> Als ein Regal, zum Beispiel Bücher und Filme eines Jahres</label>
        <label class="checkbox-row"><input type="radio" name="mode" value="vergleich" ${partner?.mode === 'vergleich' ? html`checked` : ''}> Im Vergleich, zum Beispiel mit einem Freund</label></fieldset>
      <p class="meta-label" data-note role="status"></p>
      <div class="form-actions">${partner ? html`<button type="button" class="btn btn--quiet" data-split>Wieder trennen</button>` : ''}<button type="submit" class="btn btn--primary">Übernehmen</button></div></form>`,
  });
  const form = $('form', modal.el);
  $('[data-split]', form)?.addEventListener('click', () => modal.close({ partner: '', mode: 'eins' }));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const input = Object.fromEntries(new FormData(form));
    if (!/^https?:\/\/[^/]+\/(s\/r|ext\/regal)\/[\w-]+/.test(input.partner)) { $('[data-note]', form).textContent = 'Das ist kein Link zu einem geteilten Regal. Er entsteht unter „Regale teilen“.'; return; }
    modal.close(input);
  });
  return modal.done;
}

/** Ein Link ist { id, what, path }. Wer eigene Endpunkte hat, gibt ein Objekt mit denselben Funktionen an. */
const KIT_STORE = {
  list: (opts) => api.get('/api/shares', opts),
  preview: (what, opts) => api.get(`/api/shares/vorschau?what=${encodeURIComponent(what)}`, opts),
  create: (what) => api.post('/api/shares', { what }),
  remove: (link) => api.del(`/api/shares/${link.id}`),
  setTips: (link, tips) => api.put(`/api/shares/${link.id}`, { tips }),
  setPartner: (link, partner, mode) => api.put(`/api/shares/${link.id}`, { partner, mode }),
  tips: (opts) => api.get('/api/shares/tipps', opts),
  doneTip: (tip) => api.del(`/api/shares/tipps/${tip.id}`),
};

// Gewählte Reihenfolge je Auswahl. Sie steht im verschickten Link, hier merkt sie sich nur das Gerät.
const SORT_KEY = 'mh_shelf_sort';
const sorts = () => { try { return JSON.parse(localStorage.getItem(SORT_KEY)) || {}; } catch { return {}; } };
const keepSort = (what, sort) => { const all = sorts(); if (sort) all[what] = sort; else delete all[what]; try { localStorage.setItem(SORT_KEY, JSON.stringify(all)); } catch { /* gilt dann nur bis zum Verlassen */ } };

/**
 * Ansicht für die Routen der App, z. B. { path: '/teilen', view: sharesView({ … }) }.
 * groups(ctx): [{ label, items: [{ what, label, count }] }], was sich teilen lässt. Leere Gruppen entfallen.
 * route: eigene Adresse. Die Vorschau liegt darunter mit ?was=…
 * tipHref(tip): Adresse zu einer Empfehlung { title, name, message }, z. B. die Suche. note: html`…` unter dem Link in der Vorschau, oder (data) => html`…`.
 * more(link, title): optional ein weiterer Dialog zum Link, z. B. mit QR-Code. Erscheint als „QR-Code und Ablauf“.
 */
export const sharesView = ({ groups, route = '#/teilen', nouns = ['Buch', 'Bücher'], title = 'Regale teilen', back = null, store = KIT_STORE, more = null, tipHref = null, note = '' }) => async (ctx) => {
  const { root, query, signal } = ctx;
  const what = query.get('was');
  const href = (key) => `${route}?was=${encodeURIComponent(key)}`;
  const number = (n) => `${n.toLocaleString('de-DE')} ${nouns[n === 1 ? 0 : 1]}`;
  if (what) { await preview(); return; }

  const [found, links, tips] = await Promise.all([groups(ctx), store.list({ signal }), store.tips?.({ signal }) ?? []]);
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
      ${tips.length ? html`<section class="stack stack--tight" data-tips><h2 class="shelf-title">Empfehlungen</h2><ul class="list">${tips.map((t) => html`<li class="list-row tip-row" data-tip="${t.id}"><span class="grow"><span class="list-row-title">${t.title}</span><br><span class="meta-label">von ${t.name}</span>${t.message ? html`<br><span class="tip-message">${t.message}</span>` : ''}</span>
        ${tipHref ? html`<a class="btn" href="${tipHref(t)}">Suchen</a>` : ''}<button type="button" class="btn btn--quiet" data-done>Erledigt</button></li>`)}</ul></section>` : ''}
      ${active.length ? html`<section class="stack stack--tight"><h2 class="shelf-title">Öffentlich</h2><ul class="list">${active.map((i) => row(i, i.group))}</ul></section>` : ''}
      ${filled.map((g) => html`<section class="stack stack--tight"><h2 class="shelf-title">${g.label}</h2><ul class="list">${g.items.slice(0, SHOWN).map((i) => row(i))}</ul>${g.items.length > SHOWN ? rest(g) : ''}</section>`)}
      ${filled.length ? '' : emptyState({ title: 'Noch nichts zu teilen', text: `Sobald du ${nouns[1]} eingetragen hast, stehen sie hier.` })}
    </div>`);
  $('[data-tips]', root)?.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-done]');
    if (!btn) return;
    const row = btn.closest('[data-tip]');
    btn.disabled = true;
    try {
      await store.doneTip({ id: row.dataset.tip });
      const left = $('[data-tips]', root);
      row.remove();
      if (!$('[data-tip]', left)) left.remove();
    } catch (err) { btn.disabled = false; toast(err.message, { kind: 'error' }); }
  }, { signal });

  async function preview() {
    const backLink = html`<a class="settings-back shares-back" href="${route}"><span aria-hidden="true">←</span> ${title}</a>`;
    const [data, all] = await Promise.all([store.preview(what, { signal }), store.list({ signal })]);
    let link = all.find((l) => l.what === what) ?? null;
    const name = [data.title, data.mark].filter(Boolean).join(' ');
    render(root, html`${backLink}<div data-shelf></div>`);
    const host = $('[data-shelf]', root);
    let sort = sorts()[what] ?? '';
    const address = () => (sort ? `${link.path}?ordnung=${sort}` : link.path);
    if (!data.items.length) {
      render(host, html`<h1 class="section-title">${name}</h1><div class="shares-tools" data-tools></div>${emptyState({ title: 'Noch leer', text: 'Hier steht gerade nichts, das sich zeigen lässt.' })}`);
    } else mountShelf(host, data, { signal, sort, onSort: (key) => { sort = key; keepSort(what, key); draw(); }, tools: html`<div class="shares-tools" data-tools></div>` });
    const tools = $('[data-tools]', host);
    const draw = () => render(tools, html`
      <p class="meta-label" role="status">${link ? 'Öffentlich: Wer den Link hat, sieht diese Seite. Sie bleibt immer aktuell.' : 'Vorschau: Das siehst nur du.'}</p>
      <div class="row">${link ? html`
        ${link.path ? html`<button type="button" class="btn btn--primary" data-act="send">Link verschicken</button><a class="btn" href="${address()}" target="_blank" rel="noopener">Seite öffnen</a>` : ''}
        `
        : data.items.length ? html`<button type="button" class="btn btn--primary" data-act="create">Öffentlich teilen</button>` : ''}
        ${data.items.length ? html`<button type="button" class="btn" data-act="poster">Als Poster oder Story</button>` : ''}
        ${data.items.length > 2 ? html`<button type="button" class="btn" data-act="film">Zeitraffer</button>` : ''}</div>
      ${link ? html`<div class="row">
        ${more ? html`<button type="button" class="btn btn--quiet" data-act="more">QR-Code und Ablauf</button>` : ''}
        ${link.path ? html`<button type="button" class="btn btn--quiet" data-act="embed">Einbetten</button>` : ''}
        ${store.setPartner ? html`<button type="button" class="btn btn--quiet" data-act="pair">${link.partner ? 'Zweites Regal ändern' : 'Zweites Regal dazu'}</button>` : ''}
        <button type="button" class="btn btn--quiet" data-act="stop">Nicht mehr teilen</button></div>` : ''}
      ${link?.partner ? html`<p class="meta-label">Auf der Seite ${link.partner.mode === 'vergleich' ? 'im Vergleich mit' : 'zusammen mit'} ${link.partner.url}. Hier siehst du nur dein eigenes Regal, das ganze unter „Seite öffnen“.</p>` : ''}
      ${link && store.setTips ? html`<label class="checkbox-row"><input type="checkbox" data-allow ${link.tips ? html`checked` : ''}> Besucher dürfen dir etwas empfehlen</label>` : ''}
      ${link && note ? html`<p class="meta-label">${typeof note === 'function' ? note(data) : note}</p>` : ''}`);
    draw();
    const acts = {
      create: async () => { link = await store.create(what); draw(); if (link.path) await sendLink(address(), name); },
      poster: () => openPoster(data, { sort }),
      film: () => openFilm(data, { sort }),
      embed: () => openEmbed(address(), name),
      pair: async () => {
        const input = await askPartner(link);
        if (!input) return;
        await store.setPartner(link, input.partner, input.mode);
        link = (await store.list()).find((l) => l.what === what) ?? link;
        draw();
      },
      send: () => sendLink(address(), name),
      more: () => more(link, name, { onRemoved: () => { link = null; draw(); } }),
      stop: async () => {
        if (!await confirmDialog({ title: 'Nicht mehr teilen?', message: 'Der verschickte Link geht danach nicht mehr. Teilst du wieder, entsteht ein neuer.', confirmLabel: 'Nicht mehr teilen', danger: true })) return;
        await store.remove(link);
        link = null;
        draw();
      },
    };
    tools.addEventListener('change', async (e) => {
      if (!e.target.matches('[data-allow]')) return;
      const tips = e.target.checked;
      try { await store.setTips(link, tips); link.tips = tips; } catch (err) { e.target.checked = !tips; toast(err.message, { kind: 'error' }); }
    }, { signal });
    tools.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-act]');
      if (!btn) return;
      btn.disabled = true;
      try { await acts[btn.dataset.act](); } catch (err) { toast(err.message, { kind: 'error' }); } finally { btn.disabled = false; }
      if (document.activeElement === document.body) $('button', tools)?.focus();
    }, { signal });
  }
};
