// Einstellungsblock "Schnellzugriff (Scriptable)": eigener, widerrufbarer Schlüssel für das
// iOS-Widget. Er darf nur Seiten für heute eintragen, Bücher schnell anlegen und die
// Widget-Werte lesen. Der Klartext erscheint nur direkt nach dem Erzeugen.

import { api } from './api.js';
import { confirmDialog, esc, $ } from './ui.js';

const SCRIPT_PATH = '/scriptable/bibliothek.js';

let knownKey = null; // Nur im Speicher dieser Seite.

function fmt(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' });
}

function statusHtml(status) {
  if (!status?.active) {
    return '<p class="meta-label" style="margin:0;">Noch kein Schnellzugriff-Schlüssel.</p>';
  }
  return `<p class="meta-label" style="margin:0;">Schlüssel aktiv seit ${esc(fmt(status.created_at))}${status.last_used_at ? ` · zuletzt genutzt ${esc(fmt(status.last_used_at))}` : ' · noch nicht genutzt'}.</p>`;
}

async function scriptWithKey(key) {
  const res = await fetch(SCRIPT_PATH, { cache: 'no-store' });
  if (!res.ok) throw new Error('Skript konnte nicht geladen werden.');
  const src = await res.text();
  return src.replace('__SERVER__', location.origin).replace('__SCHLUESSEL__', key || '__SCHLUESSEL__');
}

async function copy(text, btn) {
  try {
    await navigator.clipboard.writeText(text);
    btn.textContent = 'Kopiert';
  } catch {
    btn.textContent = 'Nicht kopiert';
  }
}

function render(host, status, toast) {
  host.innerHTML = `
    <section class="panel settings-panel" id="sec-quick" aria-label="Schnellzugriff für Scriptable">
      <div class="panel-head">
        <h2 class="panel-title">Schnellzugriff (Scriptable)</h2>
      </div>
      <p class="hint">iPhone-Widget mit zwei Knöpfen: heute gelesene Seiten eintragen und Bücher schnell hinzufügen. Der Schlüssel kann nur das und ist vom Widget-Schlüssel getrennt.</p>
      ${statusHtml(status)}
      <div class="settings-setup-actions" style="margin-top:10px;">
        <button type="button" class="btn btn--primary btn--sm" id="qk-create" title="Neuen Schlüssel erzeugen; der alte wird ungültig">${status?.active ? 'Neu erzeugen' : 'Schlüssel erzeugen'}</button>
        ${status?.active ? '<button type="button" class="btn btn--outline btn--sm" id="qk-revoke" title="Schlüssel sofort ungültig machen">Widerrufen</button>' : ''}
      </div>
      ${knownKey ? `
        <div class="field" style="margin-top:12px;">
          <label for="qk-key">Dein Schlüssel (wird nur jetzt angezeigt)</label>
          <div class="settings-setup-actions">
            <input id="qk-key" class="input" readonly value="${esc(knownKey)}" style="font-family:monospace;flex:1 1 auto;min-width:0;" />
            <button type="button" class="btn btn--outline btn--sm" id="qk-copy-key">Kopieren</button>
          </div>
        </div>
        <div class="settings-setup-actions" style="margin-top:10px;">
          <button type="button" class="btn btn--primary btn--sm" id="qk-copy-script" title="Scriptable-Skript mit Serveradresse und Schlüssel kopieren">Skript mit Schlüssel kopieren</button>
        </div>` : `
        <div class="settings-setup-actions" style="margin-top:10px;">
          <button type="button" class="btn btn--outline btn--sm" id="qk-copy-script" title="Skript ohne Schlüssel kopieren; Scriptable fragt beim ersten Start danach">Skript ohne Schlüssel kopieren</button>
        </div>`}
      <ol class="meta-label" style="margin:12px 0 0;padding-left:18px;line-height:1.6;">
        <li>Scriptable aus dem App Store installieren.</li>
        <li>Dort ein neues Skript anlegen, den kopierten Text einfügen und einmal starten.</li>
        <li>Mittleres Scriptable-Widget auf den Home-Bildschirm legen und dieses Skript wählen.</li>
      </ol>
    </section>`;

  $('#qk-copy-key', host)?.addEventListener('click', (e) => copy(knownKey, e.currentTarget));
  $('#qk-copy-script', host)?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    try {
      await copy(await scriptWithKey(knownKey), btn);
    } catch (err) {
      toast?.(err.message, 'error');
    }
  });
  $('#qk-create', host).addEventListener('click', async () => {
    if (status?.active) {
      const ok = await confirmDialog({
        title: 'Schlüssel neu erzeugen',
        message: 'Der bisherige Schlüssel wird ungültig. Das Widget braucht dann den neuen.',
        confirmLabel: 'Neu erzeugen',
        danger: true,
      });
      if (!ok) return;
    }
    try {
      const res = await api.createQuickKey();
      knownKey = res.key;
      status = { active: true, created_at: new Date().toISOString(), last_used_at: null };
      render(host, status, toast);
    } catch (err) {
      toast?.(err.message, 'error');
    }
  });
  $('#qk-revoke', host)?.addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: 'Schlüssel widerrufen',
      message: 'Das Scriptable-Widget funktioniert danach nicht mehr.',
      confirmLabel: 'Schlüssel widerrufen',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.revokeQuickKey();
      knownKey = null;
      status = { active: false };
      render(host, status, toast);
    } catch (err) {
      toast?.(err.message, 'error');
    }
  });
}

export async function renderQuickAccessBlock(host, toast = null) {
  host.innerHTML = '<section class="panel settings-panel"><p class="meta-label">Lade Schnellzugriff …</p></section>';
  let status;
  try {
    status = await api.getQuickKey();
  } catch (err) {
    host.innerHTML = `<section class="panel settings-panel"><p class="meta-label">Schnellzugriff konnte nicht geladen werden: ${esc(err.message)}</p></section>`;
    return;
  }
  render(host, status, toast);
}
