// Seite „Mehr“ (#/mehr) auf dem Handy: alles, was nicht in der unteren Leiste steht.
// Ruhige Zeilenliste in drei Gruppen. Aktionen (Vorschläge, Regale, Tags, Zufall, Abmelden)
// kommen von app.js über `actions`, damit dieses Modul keine Abhängigkeiten zieht.

import { html, render } from '/kit/js/dom.js';
import { modeSegmentHtml, performLogout } from './user-menu.js';
import { syncModeButtons } from './theme.js';

const ICO = {
  stats: html`<line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/>`,
  quote: html`<path d="M3 21c3 0 7-1 7-8V5c0-1.25-.756-2.017-2-2H4c-1.25 0-2 .75-2 1.972V11c0 1.25.75 2 2 2 1 0 1 0 1 1v1c0 1-1 2-2 2s-1 .008-1 1.031V20c0 1 0 1 1 1z"/><path d="M15 21c3 0 7-1 7-8V5c0-1.25-.757-2.017-2-2h-4c-1.25 0-2 .75-2 1.972V11c0 1.25.75 2 2 2h.75c0 2.25.25 4-2.75 4v3c0 1 0 1 1 1z"/>`,
  diary: html`<rect x="3" y="4" width="18" height="17" rx="2"/><line x1="3" y1="9" x2="21" y2="9"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="16" y1="2" x2="16" y2="6"/>`,
  share: html`<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.6" y1="13.5" x2="15.4" y2="17.5"/><line x1="15.4" y1="6.5" x2="8.6" y2="10.5"/>`,
  circle: html`<circle cx="9" cy="8" r="3.5"/><path d="M2.5 19.5a6.5 6.5 0 0 1 13 0"/><circle cx="17" cy="9" r="2.5"/><path d="M16.5 14.5a5 5 0 0 1 5 5"/>`,
  inbox: html`<polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>`,
  upload: html`<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>`,
  layers: html`<polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/>`,
  tag: html`<path d="M20.59 13.41 13.42 20.58a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><line x1="7" y1="7" x2="7.01" y2="7"/>`,
  dice: html`<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8" cy="8" r="1.2" fill="currentColor"/><circle cx="16" cy="16" r="1.2" fill="currentColor"/><circle cx="12" cy="12" r="1.2" fill="currentColor"/>`,
  sliders: html`<line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/>`,
  globe: html`<circle cx="12" cy="12" r="9"/><line x1="3" y1="12" x2="21" y2="12"/><path d="M12 3a14 14 0 0 1 0 18a14 14 0 0 1 0-18z"/>`,
  logout: html`<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/>`,
};
const svg = (name) => html`<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICO[name]}</svg>`;

// Eine Zeile: Link (href) oder Knopf (action). Der Zähler ist optional.
function row({ icon, label, count = null, href = '', action = '', ext = false, danger = false, id = '' }) {
  const idAttr = id ? html` id="${id}"` : '';
  const inner = html`
    <span class="more-ico">${svg(icon)}</span>
    <span class="more-name">${label}${ext ? html` <span aria-hidden="true">↗</span>` : ''}</span>
    ${count == null ? '' : html`<span class="more-count">${String(count)}</span>`}`;
  if (href) {
    const target = ext ? html` target="_blank" rel="noopener"` : '';
    return html`<a class="more-row" href="${href}"${idAttr}${target}>${inner}</a>`;
  }
  return html`<button type="button" class="more-row${danger ? ' is-danger' : ''}"${idAttr} data-more-action="${action}">${inner}</button>`;
}

// Anzahl offener Dinge, die das Abzeichen auf „Mehr“ begründen.
export function moreOpenCount(state, circleUnread = 0) {
  const me = state.me || {};
  const admin = me.is_admin ? (me.open_public_requests || 0) : 0;
  return (circleUnread || 0) + (me.pending_suggestions || 0) + admin;
}

// Abzeichen auf dem Tab „Mehr“: nur ein Punkt, wenn etwas offen ist.
export function syncMehrBadge(state, circleUnread = 0) {
  const el = document.getElementById('mehr-badge');
  if (!el) return;
  el.hidden = !(moreOpenCount(state, circleUnread) > 0);
}

export function renderMoreView({ viewRoot, state, actions = {} }) {
  const me = state.me || {};
  const name = me.display_name || me.username || '';
  const hasAccount = me.auth_mode !== 'none';
  const isAdmin = Boolean(me.is_admin);
  const circleUnread = Number(me.circle_unread || 0);
  const pubHref = `/u/${encodeURIComponent(me.username || '')}`;

  render(viewRoot, html`
    <div class="more-page">
      <h1 class="section-title">MEHR</h1>
      ${hasAccount && name ? html`<a class="more-account" href="#/settings/konto" title="Kontoeinstellungen öffnen"><span class="more-account-name">${name}</span><span class="meta-label">Konto</span></a>` : ''}

      <section class="more-group" aria-label="Lesen und Auswerten">
        ${row({ icon: 'diary', label: 'Tagebuch', href: '#/tagebuch' })}
        ${row({ icon: 'share', label: 'Regale teilen', href: '#/teilen' })}
        ${row({ icon: 'stats', label: 'Statistik', href: '#/stats' })}
        ${row({ icon: 'quote', label: 'Zitate', href: '#/quotes' })}
        ${hasAccount ? row({ icon: 'circle', label: 'Lesekreis', href: '#/circle', count: circleUnread > 0 ? circleUnread : null }) : ''}
      </section>

      <section class="more-group" aria-label="Verwalten">
        ${row({ icon: 'inbox', label: 'Vorschläge', action: 'suggestions', count: me.pending_suggestions > 0 ? me.pending_suggestions : null })}
        ${isAdmin ? row({ icon: 'upload', label: 'Anfragen', action: 'public-requests', id: 'more-requests-row', count: me.open_public_requests > 0 ? me.open_public_requests : null }) : ''}
        ${row({ icon: 'layers', label: 'Regale', action: 'shelves', count: (state.shelves || []).length })}
        ${row({ icon: 'tag', label: 'Tags', action: 'tags', id: 'more-tags-row', count: (state.tags || []).length })}
        ${row({ icon: 'dice', label: 'Zufälliges Buch', action: 'surprise' })}
      </section>

      <section class="more-group" aria-label="Darstellung und Konto">
        <div class="more-mode">
          <span class="more-name">Darstellung</span>
          ${modeSegmentHtml('more-mode-switch')}
        </div>
        ${row({ icon: 'sliders', label: 'Einstellungen', href: '#/settings' })}
        ${row({ icon: 'globe', label: 'Öffentliche Seite', href: pubHref, ext: true })}
        ${hasAccount ? row({ icon: 'logout', label: 'Abmelden', action: 'logout', danger: true }) : ''}
      </section>
    </div>`);

  syncModeButtons();

  viewRoot.querySelector('.more-page')?.addEventListener('click', (e) => {
    const btn = e.target instanceof Element ? e.target.closest('[data-more-action]') : null;
    if (!btn) return;
    const key = btn.dataset.moreAction;
    if (key === 'logout') {
      performLogout(state.me);
      return;
    }
    actions[key]?.();
  });
}
