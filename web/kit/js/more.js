// Seite „Mehr“ (#/mehr): letztes Ziel der unteren Leiste, eine ruhige Zeilenliste statt eines Menüs.
// Fest sind oben das Konto und unten Darstellung, Einstellungen und Abmelden. Dazwischen stehen die Gruppen der App.
import { getMe, hasLogin, logoutUrl, nameOf } from './account.js';
import { $, html, render } from './dom.js';
import { syncThemeButtons, themeSwitch } from './theme.js';

const row = ({ label, icon = null, href = '', count = null, external = false }, index) => {
  const inner = html`${icon ? html`<span class="more-icon" aria-hidden="true">${icon}</span>` : ''}
    <span class="list-row-title grow">${label}${external ? html` <span aria-hidden="true">↗</span>` : ''}</span>
    ${count === null ? '' : html`<span class="meta-label">${count}</span>`}`;
  if (!href) return html`<li><button type="button" class="list-row" data-more="${index}">${inner}</button></li>`;
  return external
    ? html`<li><a class="list-row" href="${href}" target="_blank" rel="noopener noreferrer">${inner}</a></li>`
    : html`<li><a class="list-row" href="${href}">${inner}</a></li>`;
};

/**
 * Ansicht für den Router: { path: '/mehr', tab: 'mehr', title: 'Mehr', view: moreView({ groups }) }.
 * groups: (me) => [{ label, items: [{ label, icon, href | onClick, count, external }] }], icon ist html`<svg …>`.
 */
export function moreView({ groups = () => [] } = {}) {
  return async ({ root }) => {
    // Ohne Server bleiben Darstellung und Einstellungen erreichbar.
    const me = await getMe().catch(() => null);
    const shown = groups(me).filter((g) => g.items.length);
    const items = shown.flatMap((g) => g.items);
    render(root, html`
      <div class="narrow"><div class="page-head"><h1 class="section-title">Mehr</h1></div>
      <div class="stack stack--loose">
        ${hasLogin(me) ? html`<a class="list-row" href="#/settings/konto"><span class="panel-title grow">${nameOf(me)}</span><span class="meta-label">Konto</span></a>` : ''}
        ${shown.map((g) => html`<section aria-label="${g.label}"><ul class="list">${g.items.map((item) => row(item, items.indexOf(item)))}</ul></section>`)}
        <section aria-label="Darstellung und Einstellungen"><ul class="list">
          <li class="list-row more-theme"><span class="list-row-title">Darstellung</span>${themeSwitch()}</li>
          ${row({ label: 'Einstellungen', href: '#/settings' })}
          ${hasLogin(me) ? html`<li><a class="list-row more-logout" href="${logoutUrl(me)}"><span class="list-row-title">Abmelden</span></a></li>` : ''}
        </ul></section>
      </div></div>`);
    syncThemeButtons();
    $('.stack', root).addEventListener('click', (e) => {
      const btn = e.target.closest('[data-more]');
      if (btn) items[btn.dataset.more].onClick();
    });
  };
}

/** Punkt an „Mehr“, wenn dort etwas offen ist. Die Zahl steht nur in der Zeile auf der Seite. */
export function setMoreDot(on) {
  const link = $('.bottom-nav [data-tab="mehr"]');
  if (!link) return;
  const dot = $('.nav-dot', link);
  if (!on) dot?.remove();
  else if (!dot) link.append(render(Object.assign(document.createElement('span'), { className: 'nav-dot' }), html`<span class="visually-hidden">, etwas offen</span>`));
}
