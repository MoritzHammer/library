// Einstellungsseiten außerhalb der Tabs (T70): Profileinstellungen und Generelle Einstellungen.
// Wird per dynamischem import() aus app.js geladen. Admin-Abschnitte erscheinen nur für Admins;
// die Rechte prüft das Backend zusätzlich bei jedem Aufruf.

import { esc, $, toast } from './ui.js';
import { api } from './api.js';
import { modeSegmentHtml, logoutButtonHtml, performLogout } from './user-menu.js';
import { createSettingsSections } from './tools.js';
import { renderBackgroundBlock, renderSidebarBlock, renderPageWidthBlock } from './ui-prefs.js';
import { navBack } from './nav-memory.js';
import { renderShortcutsBlock } from './shortcuts.js';
import { renderWidgetEmbedBlock } from './widget-embed.js';

const TITLES = {
  profile: 'PROFILEINSTELLUNGEN',
  general: 'GENERELLE EINSTELLUNGEN',
};

// `hash` z. B. "#/settings/general?sec=sec-import". `sec` öffnet und zeigt einen Abschnitt.
export function renderSettingsRoute({ hash, viewRoot, state, deps }) {
  const [path, query = ''] = String(hash).split('?');
  const kind = path.replace('#/settings/', '');
  if (!TITLES[kind]) {
    location.replace('#/');
    return;
  }
  const focusSec = new URLSearchParams(query).get('sec') || '';
  const back = navBack();

  viewRoot.innerHTML = `
    <div class="page-head">
      <div class="page-head-titles">
        <a href="${esc(back.href)}" class="btn btn--outline btn--sm settings-back" data-nav-back title="${esc(back.label)}"><span aria-hidden="true">←</span> ${esc(back.label)}</a>
        <h1 class="section-title">${TITLES[kind]}</h1>
      </div>
    </div>
    <div class="settings-stack" id="settings-stack"></div>`;
  const stack = $('#settings-stack', viewRoot);
  const S = createSettingsSections(deps);
  const host = () => {
    const d = document.createElement('div');
    d.className = 'settings-block';
    stack.append(d);
    return d;
  };

  if (kind === 'profile') {
    S.renderProfileBlock(host(), { open: true });
    S.renderSyncBlock(host());
    renderWidgetEmbedBlock(host(), null);
    renderDarstellung(host());
    renderLogout(host(), state);
  } else {
    S.renderMaintenanceBlock(host());
    S.renderTransferBlock(host());
    renderSetupBlock(host());
    renderEpubBlock(host(), state);
    renderBackgroundBlock(host());
    renderPageWidthBlock(host());
    renderSidebarBlock(host());
    renderShortcutsBlock(host());
    // Cover-, Format-Badge- und Platzhalter-Einstellungen (T71), nur auf dieser Seite nachgeladen.
    stack.insertAdjacentHTML('beforeend', '<section class="panel" id="settings-covers-slot" data-settings-slot="covers" aria-label="Cover und Formate"></section>');
    const coverSlot = $('#settings-covers-slot', stack);
    import('./cover-settings.js')
      .then(({ mountCoverSettings }) => { if (coverSlot.isConnected) mountCoverSettings(coverSlot); })
      .catch(() => { coverSlot.hidden = true; });
    if (state.me?.is_admin) {
      stack.insertAdjacentHTML('beforeend', '<h2 class="shelf-title settings-group-title">ADMINISTRATION</h2>');
      S.renderAdminDropsBlock(host());
      S.renderAdminJobsBlock(host());
      const ftHost = host();
      import('./fulltext-admin.js')
        .then(({ renderFulltextAdminBlock }) => renderFulltextAdminBlock(ftHost, { toast }))
        .catch(() => { ftHost.hidden = true; });
      if (state.me?.features?.annas_search || state.me?.features?.annas_legacy_config) {
        S.renderAdminAnnasBlock(host());
      }
    }
  }

  if (kind === 'general' && state.me?.version) {
    const version = esc(state.me.version);
    stack.insertAdjacentHTML('beforeend', `
      <section class="settings-version" id="sec-version" aria-label="Version">
        <span class="meta-label">Bibliothek</span>
        <a class="meta-label" href="https://github.com/MoritzHammer/library/releases/tag/v${encodeURIComponent(state.me.version)}" target="_blank" rel="noopener noreferrer" title="Release auf GitHub öffnen">Version ${version} <span aria-hidden="true">↗</span></a>
      </section>`);
  }

  if (focusSec) {
    requestAnimationFrame(() => {
      const el = document.getElementById(focusSec);
      if (!el) return;
      if (el.tagName === 'DETAILS') el.open = true;
      el.scrollIntoView({ block: 'start' });
    });
  }
}

function renderDarstellung(host) {
  host.innerHTML = `
    <section class="panel settings-panel" id="sec-darstellung">
      <div class="panel-head">
        <h2 class="shelf-title" style="font-size:0.9375rem;">Darstellung</h2>
      </div>
      <p class="meta-label" style="margin:0 0 10px;">Tag, Nacht oder Bunt. Die Auswahl gilt sofort auf allen Seiten.</p>
      ${modeSegmentHtml('settings-mode')}
    </section>`;
}

function renderLogout(host, state) {
  host.innerHTML = `
    <div class="settings-logout">
      <span class="meta-label">Angemeldet als <strong>${esc(state.me?.display_name || state.me?.username || '')}</strong></span>
      ${logoutButtonHtml('btn-tools-logout')}
    </div>`;
  $('#btn-tools-logout', host)?.addEventListener('click', () => performLogout(state.me));
}

// E-Book-Dateien: Metadaten zurückschreiben (T83) und EPUB-Reparatur beim Import (T84). Standard aus.
function renderEpubBlock(host, state) {
  const me = state.me || {};
  host.innerHTML = `
    <section class="panel settings-panel" id="sec-epub">
      <div class="panel-head">
        <h2 class="shelf-title" style="font-size:0.9375rem;">E-Book-Dateien</h2>
      </div>
      <p class="meta-label" style="margin:0 0 10px;">Gilt für deine eigenen Bücher. Das Original bleibt immer als Sicherung erhalten.</p>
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
    </section>`;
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

// Einrichtung und Funktions-Tour erneut starten (T87). Die Aktionen lädt app.js.
function renderSetupBlock(host) {
  host.innerHTML = `
    <section class="panel settings-panel" id="sec-einrichtung">
      <div class="panel-head">
        <h2 class="shelf-title" style="font-size:0.9375rem;">Einrichtung &amp; Tour</h2>
      </div>
      <p class="meta-label" style="margin:0 0 10px;">Assistent für Anzeige, Bücher, Geräte und Freigaben oder eine kurze Tour durch die Funktionen.</p>
      <div class="settings-setup-actions">
        <button type="button" class="btn btn--outline btn--sm" data-onb-start title="Einrichtung von Anfang an starten">Einrichtung starten</button>
        <button type="button" class="btn btn--outline btn--sm" data-tour-start title="Funktionen in einer kurzen Tour zeigen">Funktionen kennenlernen</button>
      </div>
    </section>`;
}
