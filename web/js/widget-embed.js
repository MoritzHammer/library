// Einstellungsblock "Widgets einbinden" (T85): eigener, widerrufbarer Widget-Schlüssel,
// Vorschau und fertiger Code für iframe und Homepage (customapi). Der Schlüssel wird nur direkt
// nach dem Erzeugen im Klartext gezeigt; danach stehen Platzhalter im Code.

import { api } from './api.js';
import { confirmDialog, esc, $ } from './ui.js';

const ARTS = [
  ['lesen', 'Gerade am Lesen'],
  ['ziel', 'Jahresziel'],
  ['straehne', 'Lesestreak'],
  ['heatmap', 'Lese-Heatmap'],
  ['cover', 'Cover'],
  ['zitat', 'Zitat'],
];
const THEMES = [['tag', 'Tag'], ['nacht', 'Nacht'], ['auto', 'Automatisch'], ['transparent', 'Transparent']];
const PLACEHOLDER = 'DEIN_WIDGET_SCHLUESSEL';

let knownKey = null; // Nur im Speicher dieser Seite, nie im Speicher des Browsers.

function fmt(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' });
}

function iframeCode(art, theme, key) {
  return `<iframe src="${location.origin}/widget/${art}?theme=${theme}&key=${key}" width="100%" height="180" style="border:0" loading="lazy" title="Lesewidget"></iframe>`;
}

function homepageCode(key) {
  return [
    '- Bibliothek:',
    '    widget:',
    '      type: customapi',
    `      url: ${location.origin}/api/widget`,
    '      headers:',
    `        Authorization: Bearer ${key}`,
    '      mappings:',
    '        - field: aktuell.titel',
    '          label: Gerade am Lesen',
    '        - field: jahresziel.prozent',
    '          label: Jahresziel',
    '          format: percent',
    '        - field: lesestraehne.aktuell',
    '          label: Lesestreak',
    '        - field: ungelesen',
    '          label: Ungelesen',
  ].join('\n');
}

function statusHtml(status) {
  if (!status?.active) {
    return '<p class="meta-label" style="margin:0;">Noch kein Widget-Schlüssel. Erzeuge einen, um Widgets einzubinden.</p>';
  }
  return `<p class="meta-label" style="margin:0;">Schlüssel aktiv seit ${esc(fmt(status.created_at))}${status.last_used_at ? ` · zuletzt genutzt ${esc(fmt(status.last_used_at))}` : ' · noch nicht genutzt'}.</p>`;
}

function render(host, status) {
  const key = knownKey || PLACEHOLDER;
  const hasKey = Boolean(knownKey);
  host.innerHTML = `
    <section class="panel settings-panel" id="sec-widgets" aria-label="Widgets einbinden">
      <div class="panel-head">
        <h2 class="panel-title">Widgets einbinden</h2>
      </div>
      <p class="hint">Zeigt Lesewerte auf anderen Seiten, etwa einer Homepage. Der Schlüssel kann nur lesen.</p>
      ${statusHtml(status)}
      <div class="settings-setup-actions" style="margin-top:10px;">
        <button type="button" class="btn btn--primary btn--sm" id="wk-create" title="Neuen Schlüssel erzeugen; der alte wird ungültig">${status?.active ? 'Neu erzeugen' : 'Schlüssel erzeugen'}</button>
        ${status?.active ? '<button type="button" class="btn btn--outline btn--sm" id="wk-revoke" title="Schlüssel sofort ungültig machen">Widerrufen</button>' : ''}
      </div>
      ${knownKey ? `
        <div class="field" style="margin-top:12px;">
          <label for="wk-key">Dein Schlüssel (wird nur jetzt angezeigt)</label>
          <div class="settings-setup-actions">
            <input id="wk-key" class="input" readonly value="${esc(knownKey)}" style="font-family:monospace;flex:1 1 auto;min-width:0;" />
            <button type="button" class="btn btn--outline btn--sm" data-copy="${esc(knownKey)}" title="Schlüssel in die Zwischenablage kopieren">Kopieren</button>
          </div>
        </div>` : ''}
      <div class="form-grid" style="margin-top:14px;">
        <div class="field">
          <label for="wk-art">Widget</label>
          <select id="wk-art" class="select" style="width:100%;">${ARTS.map(([v, l]) => `<option value="${v}">${esc(l)}</option>`).join('')}</select>
        </div>
        <div class="field">
          <label for="wk-theme">Farbschema</label>
          <select id="wk-theme" class="select" style="width:100%;">${THEMES.map(([v, l]) => `<option value="${v}">${esc(l)}</option>`).join('')}</select>
        </div>
      </div>
      <div class="dash-embed-preview" id="wk-preview">
        ${hasKey
          ? `<iframe id="wk-frame" title="Vorschau des Widgets" src="${location.origin}/widget/lesen?theme=tag&key=${encodeURIComponent(knownKey)}" style="width:100%;height:200px;border:0;"></iframe>`
          : '<p class="meta-label" style="margin:0;padding:14px;">Die Vorschau erscheint, sobald ein Schlüssel erzeugt wurde.</p>'}
      </div>
      <details class="settings-more">
      <summary class="settings-more-sum"><span>Code für iframe und Homepage</span></summary>
      <div class="settings-more-body">
      <div class="field" style="margin-top:12px;">
        <label for="wk-iframe">Code für iframe</label>
        <textarea id="wk-iframe" class="input" rows="3" readonly style="font-family:monospace;width:100%;">${esc(iframeCode('lesen', 'tag', key))}</textarea>
        <button type="button" class="btn btn--outline btn--sm" data-copy-from="wk-iframe" style="align-self:flex-start;margin-top:6px;">Kopieren</button>
      </div>
      <div class="field" style="margin-top:12px;">
        <label for="wk-homepage">Homepage (customapi)</label>
        <textarea id="wk-homepage" class="input" rows="14" readonly style="font-family:monospace;width:100%;">${esc(homepageCode(key))}</textarea>
        <button type="button" class="btn btn--outline btn--sm" data-copy-from="wk-homepage" style="align-self:flex-start;margin-top:6px;">Kopieren</button>
      </div>
      <p class="meta-label" style="margin:10px 0 0;">Anleitung in SETUP.md, Abschnitt „Widgets einbinden“.</p>
      </div>
      </details>
    </section>`;

  const sync = () => {
    const art = $('#wk-art', host).value;
    const theme = $('#wk-theme', host).value;
    const k = knownKey || PLACEHOLDER;
    $('#wk-iframe', host).value = iframeCode(art, theme, k);
    const frame = $('#wk-frame', host);
    if (frame && knownKey) frame.src = `${location.origin}/widget/${art}?theme=${theme}&key=${encodeURIComponent(knownKey)}`;
  };
  $('#wk-art', host).addEventListener('change', sync);
  $('#wk-theme', host).addEventListener('change', sync);

  host.querySelectorAll('[data-copy]').forEach((btn) => btn.addEventListener('click', () => copyText(btn.dataset.copy, btn)));
  host.querySelectorAll('[data-copy-from]').forEach((btn) => btn.addEventListener('click', () => {
    copyText($(`#${btn.dataset.copyFrom}`, host).value, btn);
  }));

  $('#wk-create', host).addEventListener('click', async () => {
    if (status?.active) {
      const ok = await confirmDialog({
        title: 'Schlüssel neu erzeugen',
        message: 'Der bisherige Schlüssel wird ungültig.',
        confirmLabel: 'Neu erzeugen',
        danger: true,
      });
      if (!ok) return;
    }
    try {
      const res = await api.createWidgetKey();
      knownKey = res.key;
      status = { active: true, created_at: new Date().toISOString(), last_used_at: null };
      render(host, status);
    } catch (err) {
      notify(err.message, 'error');
    }
  });
  $('#wk-revoke', host)?.addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: 'Widget-Schlüssel widerrufen',
      message: 'Eingebundene Widgets zeigen danach nichts mehr an.',
      confirmLabel: 'Schlüssel widerrufen',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.revokeWidgetKey();
      knownKey = null;
      status = { active: false };
      render(host, status);
    } catch (err) {
      notify(err.message, 'error');
    }
  });
}

let notifier = null;
function notify(msg, type) {
  if (notifier) notifier(msg, type);
}

async function copyText(text, btn) {
  try {
    await navigator.clipboard.writeText(text);
    btn.textContent = 'Kopiert';
  } catch {
    btn.textContent = 'Nicht kopiert';
  }
}

export async function renderWidgetEmbedBlock(host, toast = null) {
  notifier = toast;
  host.innerHTML = '<section class="panel settings-panel"><p class="meta-label">Lade Widget-Einstellungen …</p></section>';
  let status;
  try {
    status = await api.getWidgetKey();
  } catch (err) {
    host.innerHTML = `<section class="panel settings-panel"><p class="meta-label">Widget-Einstellungen konnten nicht geladen werden: ${esc(err.message)}</p></section>`;
    return;
  }
  render(host, status);
}
