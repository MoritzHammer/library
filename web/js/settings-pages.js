// Einstellungen (T70, Umbau 17.12.): Startseite #/settings mit Liste und sechs Unterseiten.
// Alte Adressen (#/settings/profile, #/settings/general?sec=…) leiten auf die neue Unterseite weiter.
// Wird per dynamischem import() aus app.js geladen. Verwaltung zeigt nur Admins; das Backend prüft zusätzlich.

import { html, render } from '/kit/js/dom.js';
import { syncModeButtons } from './theme.js';
import { $, toast, fmtDateDe } from './ui.js';
import { api } from './api.js';
import { modeSegmentHtml, logoutButtonHtml, performLogout } from './user-menu.js';
import { createSettingsSections } from './tools.js';
import { renderBackgroundBlock, renderSidebarBlock, renderPageWidthBlock } from './ui-prefs.js';
import { renderShortcutsBlock } from './shortcuts.js';
import { renderWidgetEmbedBlock } from './widget-embed.js';
import { renderQuickAccessBlock } from './quick-access.js';
import { renderNotifySettingsBlock } from './notify-settings.js';
import { renderMergeBlock } from './merge-tool.js';
import { renderNamesBlock } from './names-tool.js';
import { renderSplitBlock } from './split-tool.js';
import { renderStorageBlock } from './storage-tool.js';
import { renderTrashBlock } from './trash-tool.js';
import { booksText } from './stats-format.js';

const DESKTOP_QUERY = '(min-width: 641px)';
const FINE_POINTER_QUERY = '(hover: hover) and (pointer: fine)';

// Abschnitts-ID -> Unterseite. Alte `?sec=`-Werte bleiben gültig und springen zum Abschnitt.
const SECTION_PAGE = {
  'sec-profil': 'konto',
  'sec-kreis': 'konto',
  'sec-benachrichtigungen': 'konto',
  'sec-darstellung': 'darstellung',
  'sec-hintergrund': 'darstellung',
  'sec-seitenbreite': 'darstellung',
  'sec-seitenleiste': 'darstellung',
  'settings-covers-slot': 'darstellung',
  'sec-wartung': 'bibliothek',
  'sec-zusammenfuehren': 'bibliothek',
  'sec-aufteilen': 'bibliothek',
  'sec-namen': 'bibliothek',
  'sec-papierkorb': 'bibliothek',
  'sec-speicher': 'bibliothek',
  'sec-import': 'bibliothek',
  'sec-epub': 'bibliothek',
  'sec-sync': 'geraete',
  'sec-widgets': 'geraete',
  'sec-einrichtung': 'hilfe',
  'sec-tastenbefehle': 'hilfe',
  'sec-version': 'hilfe',
  'sec-admin-drops': 'verwaltung',
  'sec-admin-jobs': 'verwaltung',
  'sec-fulltext': 'verwaltung',
};

const modeLabel = () => {
  const root = document.documentElement;
  if (root.classList.contains('is-bunt')) return 'Bunt';
  return root.classList.contains('is-night') ? 'Nacht' : 'Tag';
};

const PAGES = [
  {
    key: 'konto', name: 'Konto',
    value: (me) => (me?.public_profile === false ? 'Privat' : 'Öffentlich'),
    render: renderKonto,
  },
  {
    key: 'darstellung', name: 'Darstellung',
    value: () => modeLabel(),
    render: renderDarstellung,
  },
  {
    key: 'bibliothek', name: 'Bibliothek',
    value: (me, ctx) => {
      const missing = (ctx.books || []).filter((b) => !b.has_cover).length;
      return missing ? `${missing} ohne Cover` : booksText((ctx.books || []).length);
    },
    render: renderBibliothek,
  },
  {
    key: 'geraete', name: 'Geräte und Widgets',
    value: (me) => (me?.sync_status?.opds_connected || me?.sync_status?.kosync_connected ? 'Verbunden' : 'Nicht verbunden'),
    render: renderGeraete,
  },
  {
    key: 'hilfe', name: 'Hilfe',
    value: (me) => (me?.version ? `Version ${me.version}` : ''),
    render: renderHilfe,
  },
  {
    key: 'verwaltung', name: 'Verwaltung', admin: true,
    value: (me) => (me?.open_public_requests ? `${me.open_public_requests} offene Anfragen` : ''),
    render: renderVerwaltung,
  },
];

const pageByKey = (key) => PAGES.find((p) => p.key === key);
const visiblePages = (me) => PAGES.filter((p) => !p.admin || me?.is_admin);
const isDesktop = () => window.matchMedia?.(DESKTOP_QUERY).matches !== false;

// Alte Adresse -> neue Adresse. Gibt null zurück, wenn die Adresse schon neu ist.
function legacyTarget(key, sec) {
  if (key === 'profile') return `#/settings/konto${sec ? `?sec=${encodeURIComponent(sec)}` : ''}`;
  if (key === 'general') {
    const page = SECTION_PAGE[sec];
    return page ? `#/settings/${page}?sec=${encodeURIComponent(sec)}` : '#/settings';
  }
  return null;
}

// `hash` z. B. "#/settings/konto?sec=sec-kreis". `sec` öffnet und zeigt einen Abschnitt.
export function renderSettingsRoute({ hash, viewRoot, state, deps }) {
  const [path, query = ''] = String(hash).split('?');
  const key = path.replace(/^#\/settings\/?/, '');
  const sec = new URLSearchParams(query).get('sec') || '';

  const legacy = legacyTarget(key, sec);
  if (legacy) {
    location.replace(legacy);
    return;
  }
  const page = key ? pageByKey(key) : null;
  if (key && (!page || (page.admin && !state.me?.is_admin))) {
    location.replace('#/settings');
    return;
  }

  const desktop = isDesktop();
  const showList = !page;
  const navIsHeading = showList && !desktop;
  const active = page ? page.key : (desktop ? 'konto' : '');
  const rows = visiblePages(state.me).map((p) => {
    const on = p.key === active;
    return html`<li><a class="settings-row${on ? ' is-active' : ''}" href="#/settings/${p.key}"${on ? html` aria-current="page"` : ''}>
        <span class="settings-row-name">${p.name}</span>
        <span class="settings-row-value">${p.value(state.me, state)}</span>
      </a></li>`;
  });

  render(viewRoot, html`
    <div class="settings-layout ${page ? 'is-page' : 'is-list'}">
      <aside class="settings-nav">
        ${navIsHeading ? html`<h1 class="section-title settings-nav-title">Einstellungen</h1>` : html`<p class="section-title settings-nav-title">Einstellungen</p>`}
        <nav aria-label="Einstellungen">
          <ul class="settings-list">${rows}</ul>
        </nav>
      </aside>
      <div class="settings-detail">
        ${page ? html`<a href="#/settings" class="detail-back settings-back" title="Zurück zur Liste der Einstellungen"><span aria-hidden="true">←</span> Einstellungen</a>` : ''}
        ${showList && !desktop ? '' : html`<h1 class="section-title settings-page-title">${(page || pageByKey('konto')).name}</h1>`}
        <div class="settings-stack" id="settings-stack"></div>
      </div>
    </div>`);

  const stack = $('#settings-stack', viewRoot);
  const ctx = { state, deps, S: createSettingsSections(deps), host: stack, toast };
  if (showList && !desktop) {
    stack.remove();
  } else {
    (page || pageByKey('konto')).render(stack, ctx);
  }

  if (sec) {
    requestAnimationFrame(() => {
      const el = document.getElementById(sec);
      if (!el) return;
      if (el.tagName === 'DETAILS') el.open = true;
      el.scrollIntoView({ block: 'start' });
    });
  }
}

// Ein Block pro Abschnitt. Jeder Block ist ein eigener Container im Stapel.
function addBlock(host) {
  const d = document.createElement('div');
  d.className = 'settings-block';
  host.append(d);
  return d;
}

function renderKonto(host, ctx) {
  ctx.S.renderProfileBlock(addBlock(host), { open: true });
  renderNotifySettingsBlock(addBlock(host), Boolean(ctx.state.me?.is_admin), ctx.toast || null);
  renderLogout(addBlock(host), ctx.state);
}

function renderDarstellung(host) {
  render(addBlock(host), html`
    <section class="panel settings-panel" id="sec-darstellung">
      <h2 class="panel-title">Modus</h2>
      <p class="hint">Tag, Nacht oder Bunt. Die Auswahl gilt sofort.</p>
      ${modeSegmentHtml('settings-mode')}
    </section>`);
  syncModeButtons();
  renderBackgroundBlock(addBlock(host));
  // Cover-, Format-Badge- und Platzhalter-Einstellungen (T71), nur auf dieser Seite nachgeladen.
  render(addBlock(host), html`<section class="panel settings-panel" id="settings-covers-slot" data-settings-slot="covers" aria-label="Cover und Formate"></section>`);
  const coverSlot = $('#settings-covers-slot', host);
  import('./cover-settings.js')
    .then(({ mountCoverSettings }) => { if (coverSlot.isConnected) mountCoverSettings(coverSlot); })
    .catch(() => { coverSlot.hidden = true; });
  // Seitenbreite und Seitenleiste gibt es nur am Desktop (auf dem Handy ist die Leiste ein Menü).
  if (isDesktop()) {
    renderPageWidthBlock(addBlock(host));
    renderSidebarBlock(addBlock(host));
  }
}

function renderBibliothek(host, ctx) {
  ctx.S.renderMaintenanceBlock(addBlock(host));
  renderMergeBlock(addBlock(host), ctx.deps);
  renderSplitBlock(addBlock(host), ctx.deps);
  renderNamesBlock(addBlock(host), ctx.deps);
  renderTrashBlock(addBlock(host), ctx.deps);
  renderStorageBlock(addBlock(host));
  renderEpubBlock(addBlock(host), ctx.state);
  ctx.S.renderTransferBlock(addBlock(host));
}

function renderGeraete(host, ctx) {
  ctx.S.renderSyncBlock(addBlock(host));
  renderWidgetEmbedBlock(addBlock(host), null);
  renderQuickAccessBlock(addBlock(host), ctx.toast || null);
}

function renderHilfe(host, ctx) {
  renderSetupBlock(addBlock(host), ctx.state);
  if (window.matchMedia?.(FINE_POINTER_QUERY).matches) renderShortcutsBlock(addBlock(host));
  renderVersionBlock(addBlock(host), ctx.state);
}

function renderVerwaltung(host, ctx) {
  const block = addBlock(host);
  ctx.S.renderAdminDropsBlock(block);
  ctx.S.renderAdminJobsBlock(addBlock(host));
  const ftHost = addBlock(host);
  import('./fulltext-admin.js')
    .then(({ renderFulltextAdminBlock }) => renderFulltextAdminBlock(ftHost, { toast }))
    .catch(() => { ftHost.hidden = true; });
}

function renderLogout(host, state) {
  render(host, html`
    <div class="settings-logout">
      <span class="meta-label">Angemeldet als <strong>${state.me?.display_name || state.me?.username || ''}</strong></span>
      ${logoutButtonHtml('btn-tools-logout')}
    </div>`);
  $('#btn-tools-logout', host)?.addEventListener('click', () => performLogout(state.me));
}

// E-Book-Dateien: Metadaten zurückschreiben (T83) und EPUB-Reparatur beim Import (T84). Standard aus.
function renderEpubBlock(host, state) {
  const me = state.me || {};
  render(host, html`
    <section class="panel settings-panel" id="sec-epub">
      <h2 class="panel-title">E-Book-Dateien</h2>
      <p class="hint">Gilt für deine eigenen Bücher. Das Original bleibt immer als Sicherung erhalten.</p>
      <div class="tools-check-row">
        <label class="checkbox-row">
          <input type="checkbox" id="set-write-meta" ${me.write_metadata_to_file ? 'checked' : ''} />
          <span>Beim Speichern Metadaten in die EPUB-Datei schreiben</span>
        </label>
        <label class="checkbox-row">
          <input type="checkbox" id="set-repair-import" ${me.repair_epub_on_import ? 'checked' : ''} />
          <span>EPUBs beim Import automatisch reparieren</span>
        </label>
      </div>
    </section>`);
  const bind = (id, key) => {
    const el = $(`#${id}`, host);
    el?.addEventListener('change', async () => {
      try {
        await api.updateMySettings({ [key]: el.checked });
        state.me = { ...(state.me || {}), [key]: el.checked };
        toast('Gespeichert.', 'ok');
      } catch (err) {
        el.checked = !el.checked;
        toast(err.message, 'error');
      }
    });
  };
  bind('set-write-meta', 'write_metadata_to_file');
  bind('set-repair-import', 'repair_epub_on_import');
}

// Assistent und Tour: Zustand anzeigen, Schalter für das Anbieten, Knöpfe zum Starten.
// Die Tour startet nie von selbst. Der Assistent wird nur beim Start angeboten, solange der Schalter an ist.
function renderSetupBlock(host, state) {
  const me = state.me || {};
  const st = me.onboarding_state || (me.onboarding_done ? 'erledigt' : 'offen');
  render(host, html`
    <section class="panel settings-panel" id="sec-einrichtung">
      <h2 class="panel-title">Einrichtung</h2>
      <p class="hint">Zeigt die wichtigsten Schritte: Anzeige, Bücher, Geräte und Freigaben.</p>
      <p class="meta-label" id="onb-state-line">${onboardingStateLabel(st, me.onboarding_at)}</p>
      <label class="checkbox-row settings-offer">
        <input type="checkbox" id="onb-offer" ${st === 'offen' ? 'checked' : ''} />
        <span>Beim Start anbieten</span>
      </label>
      <div class="settings-setup-actions">
        <button type="button" class="btn btn--outline btn--sm" data-onb-start title="Einrichtung von Anfang an starten">Einrichtung starten</button>
      </div>
      <div class="settings-sub">
        <p class="panel-title settings-sub-title">Funktionen</p>
        <p class="meta-label" id="tour-state-line">${me.tour_done ? 'Schon einmal durchlaufen' : 'Noch nicht gemacht'}</p>
        <div class="settings-setup-actions">
          <button type="button" class="btn btn--outline btn--sm" data-tour-start title="Funktionen in einer kurzen Tour zeigen">Tour starten</button>
        </div>
      </div>
    </section>`);
  const offer = $('#onb-offer', host);
  offer.addEventListener('change', async () => {
    try {
      const res = await api.setOnboarding({ skipped: !offer.checked });
      state.me = { ...(state.me || {}), onboarding_done: res.onboarding_done, onboarding_state: res.onboarding_state, onboarding_at: res.onboarding_at };
      $('#onb-state-line', host).textContent = onboardingStateLabel(res.onboarding_state, res.onboarding_at);
      toast(offer.checked ? 'Einrichtung wird wieder angeboten.' : 'Einrichtung wird nicht mehr angeboten.', 'ok');
    } catch (err) {
      offer.checked = !offer.checked;
      toast(err.message, 'error');
    }
  });
}

export function onboardingStateLabel(st, at) {
  if (st === 'erledigt') return at ? `Erledigt am ${fmtDateDe(at.slice(0, 10))}` : 'Erledigt';
  if (st === 'uebersprungen') return 'Übersprungen';
  return 'Noch offen';
}

function renderVersionBlock(host, state) {
  if (!state.me?.version) return;
  const version = state.me.version;
  render(host, html`
    <section class="settings-version" id="sec-version" aria-label="Version">
      <span class="meta-label">Bibliothek</span>
      <a class="meta-label" href="https://github.com/MoritzHammer/library/releases/tag/v${encodeURIComponent(state.me.version)}" target="_blank" rel="noopener noreferrer" title="Release auf GitHub öffnen">Version ${version} <span aria-hidden="true">↗</span></a>
    </section>`);
}
