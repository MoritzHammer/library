// Inhalts-Tabs: zerlegen ein großes Objekt in drei bis fünf Teile, zum Beispiel Überblick, Verlauf, Verwaltung.
// Für andere Orte der App gibt es Hauptziele, für Filter und Ansichten einer Liste .seg-group.
import { $, html, render } from './dom.js';

let nextId = 0;

/**
 * tabs: [{ key, label, render(host) }]. Ein Teil wird erst beim ersten Öffnen gezeichnet.
 * query ist ctx.query des Routers: Der gewählte Teil steht als ?teil= in der Adresse, ohne neuen Verlaufseintrag.
 */
export function mountTabs(host, { label, tabs, query = new URLSearchParams() }) {
  const id = `tabs-${++nextId}`;
  render(host, html`
    <div class="tabs" role="tablist" aria-label="${label}">${tabs.map((t) => html`
      <button type="button" class="tab" role="tab" id="${id}-${t.key}" aria-controls="${id}-${t.key}-panel">${t.label}</button>`)}</div>
    ${tabs.map((t) => html`<div class="tab-panel" role="tabpanel" id="${id}-${t.key}-panel" aria-labelledby="${id}-${t.key}" hidden></div>`)}`);
  const buttons = [...host.querySelectorAll('[role="tab"]')];
  const panels = [...host.querySelectorAll('[role="tabpanel"]')];
  const drawn = new Set();

  const open = (index, { remember = true } = {}) => {
    buttons.forEach((b, i) => {
      b.setAttribute('aria-selected', String(i === index));
      b.tabIndex = i === index ? 0 : -1;
      panels[i].hidden = i !== index;
    });
    if (!drawn.has(index)) { drawn.add(index); tabs[index].render(panels[index]); }
    if (!remember) return;
    const [path, search = ''] = location.hash.split('?');
    const next = new URLSearchParams(search);
    next.set('teil', tabs[index].key);
    history.replaceState(history.state, '', `${path}?${next}`);
  };

  const bar = $('[role="tablist"]', host);
  bar.addEventListener('click', (e) => {
    const index = buttons.indexOf(e.target.closest('[role="tab"]'));
    if (index >= 0) open(index);
  });
  bar.addEventListener('keydown', (e) => {
    const now = buttons.indexOf(document.activeElement);
    const last = buttons.length - 1;
    const to = { ArrowRight: now === last ? 0 : now + 1, ArrowLeft: now === 0 ? last : now - 1, Home: 0, End: last }[e.key];
    if (to === undefined || now < 0) return;
    e.preventDefault();
    open(to);
    buttons[to].focus();
  });
  open(Math.max(0, tabs.findIndex((t) => t.key === query.get('teil'))), { remember: false });
}
