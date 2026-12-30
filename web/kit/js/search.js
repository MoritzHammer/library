// Suche über Inhalte, Seiten und Einstellungen. Ein Ziel #/suche für Handy und Desktop, die Eingabe steht als ?q= in der Adresse.
import { getMe } from './account.js';
import { $, html, render } from './dom.js';
import { focusSearch } from './shell.js';

const LIMIT = 8;
const WAIT_MS = 150;

/** Kleinbuchstaben ohne Akzente: „Amélie“ findet man auch als „amelie“, „Straße“ als „strasse“. */
export const norm = (text) => String(text ?? '').toLowerCase().replaceAll('ß', 'ss').normalize('NFD').replace(/\p{M}/gu, '');

/** Jedes Wort muss vorkommen. Treffer am Anfang der Bezeichnung stehen vorn, sonst bleibt die Reihenfolge. */
export function filterItems(items, query) {
  const words = norm(query).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const rank = (item) => (norm(item.label).startsWith(words[0]) ? 0 : 1);
  return items
    .filter((item) => { const hay = norm(`${item.label} ${item.sub ?? ''} ${item.keywords ?? ''}`); return words.every((w) => hay.includes(w)); })
    .sort((a, b) => rank(a) - rank(b));
}

/**
 * Quelle aus Daten, die im Ganzen geladen werden. Das reicht für ein paar tausend Einträge.
 * load({ signal }) liefert die Einträge, item(eintrag) macht daraus { label, sub, keywords, href }.
 */
export function listSource({ title, load, item }) {
  let items = null;
  addEventListener('kit:changed', () => { items = null; });
  return {
    title,
    find: async (query, { signal }) => {
      items ??= (await load({ signal })).map(item);
      return filterItems(items, query);
    },
  };
}

/** Seiten und Blöcke der Einstellungen aus den Routen der App. Verwaltung finden nur Admins. */
export function pageSource(routes) {
  const pages = routes.filter((r) => r.title && !r.path.includes(':') && r.path !== '/suche').flatMap((r) => [
    { label: r.title, sub: r.settings ? 'Einstellungen' : 'Seite', href: `#${r.path}`, admin: r.settings?.admin },
    ...(r.settings?.blocks ?? []).map((b) => ({
      label: b.title, sub: `Einstellungen, ${r.title}`, keywords: b.hint, href: `#${r.path}?sec=${b.id}`, admin: r.settings.admin, desktop: b.desktop,
    })),
  ]);
  return {
    title: 'Seiten und Einstellungen',
    find: async (query) => {
      const me = await getMe().catch(() => null);
      const wide = matchMedia('(min-width: 961px)').matches;
      return filterItems(pages.filter((p) => (!p.admin || me?.is_admin) && (!p.desktop || wide)), query);
    },
  };
}

/**
 * Ansicht für den Router: { path: '/suche', tab: 'suche', title: 'Suche', view: searchView({ sources }) }.
 * sources: listSource, pageSource oder eigene { title, find(query, { signal }) → [{ label, sub, href }] } mit Suche am Server.
 */
export function searchView({ sources, hint = 'Suche in allem, was du angelegt hast, und in den Einstellungen.' }) {
  return ({ root, query, signal }) => {
    render(root, html`
      <div class="narrow"><div class="page-head"><h1 class="section-title">Suche</h1></div>
      <div class="stack">
        <input type="search" class="input" data-search aria-label="Suchbegriff" autocomplete="off" enterkeyhint="search" placeholder="Suchen …" value="${query.get('q')}">
        <p class="meta-label" role="status" data-count></p>
        <div class="stack stack--loose" data-hits></div>
      </div></div>`);
    const [input, count, hits] = ['[data-search]', '[data-count]', '[data-hits]'].map((s) => $(s, root));
    let run = null;
    let timer = null;

    const search = async () => {
      run?.abort();
      const mine = new AbortController();
      run = mine;
      const q = input.value.trim();
      history.replaceState(history.state, '', q ? `#/suche?${new URLSearchParams({ q })}` : '#/suche');
      if (!q) { count.textContent = hint; render(hits, html``); return; }
      const groups = await Promise.all(sources.map(async ({ title, find }) => {
        try { return { title, items: await find(q, { signal: mine.signal }) }; } catch (err) { return { title, items: [], error: err }; }
      }));
      // Eine langsame Antwort auf eine alte Eingabe überschreibt die neue nicht.
      if (mine.signal.aborted) return;
      const total = groups.reduce((sum, g) => sum + g.items.length, 0);
      const failed = groups.some((g) => g.error);
      count.textContent = total === 1 ? '1 Treffer' : total ? `${total.toLocaleString('de-DE')} Treffer` : failed ? '' : `Nichts gefunden zu „${q}“.`;
      render(hits, html`${groups.filter((g) => g.items.length || g.error).map((g) => html`
        <section class="stack stack--tight"><h2 class="panel-title">${g.title}</h2>
          ${g.error ? html`<div class="alert-box" role="alert"><span>${g.error.message}</span></div>` : html`
          <ul class="list">${g.items.slice(0, LIMIT).map((it) => html`
            <li><a class="list-row" href="${it.href}"><span class="grow"><span class="list-row-title">${it.label}</span>${it.sub ? html`<br><span class="meta-label">${it.sub}</span>` : ''}</span></a></li>`)}</ul>
          ${g.items.length > LIMIT ? html`<p class="hint">${(g.items.length - LIMIT).toLocaleString('de-DE')} weitere. Mit einem zweiten Wort wird es genauer.</p>` : ''}`}
        </section>`)}`);
    };

    input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(search, WAIT_MS); });
    signal.addEventListener('abort', () => { clearTimeout(timer); run?.abort(); });
    // Pfeile laufen durch die Treffer, Enter im Feld öffnet den ersten.
    root.addEventListener('keydown', async (e) => {
      const links = [...hits.querySelectorAll('a')];
      const now = links.indexOf(document.activeElement);
      if (e.key === 'Enter' && e.target === input) {
        e.preventDefault();
        clearTimeout(timer);
        await search();
        if (!signal.aborted) $('a', hits)?.click();
      } else if (e.key === 'ArrowDown' && now < links.length - 1) {
        e.preventDefault();
        links[now + 1].focus();
      } else if (e.key === 'ArrowUp' && now >= 0) {
        e.preventDefault();
        (links[now - 1] ?? input).focus();
      }
    });
    // Am Handy würde die Tastatur sofort den halben Bildschirm verdecken.
    if (matchMedia('(hover: hover)').matches) input.focus();
    return search();
  };
}

/** Für den Tastenbefehl „/“: zur Suche, oder ins Feld, wenn sie schon offen ist. */
export function openSearch() {
  if (!focusSearch()) location.hash = '#/suche';
}
