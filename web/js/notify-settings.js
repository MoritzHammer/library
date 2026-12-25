// Einstellungsblock "Benachrichtigungen" (T81): ntfy oder generischer Webhook pro Nutzer.
// Gespeicherte Tokens werden nie zurückgeliefert; zum Entfernen dient ein eigener Haken.

import { html, render } from '/kit/js/dom.js';
import { api } from './api.js';
import { $ } from './ui.js';

function draw(host, cfg, isAdmin, toast) {
  const kind = cfg.kind || 'none';
  const ev = cfg.events || {};
  const showUrl = kind === 'ntfy' || kind === 'webhook';
  const showTopic = kind === 'ntfy';

  render(host, html`
    <section class="panel settings-panel" id="sec-benachrichtigungen" aria-label="Benachrichtigungen">
      <div class="panel-head">
        <h2 class="panel-title">Benachrichtigungen</h2>
      </div>
      <p class="hint">Optionaler Versand per ntfy oder Webhook (JSON-POST). Ohne Ziel werden keine Anfragen gesendet.</p>
      <form id="notify-form" class="form-stack">
        <div class="field">
          <label for="ntf-kind">Ziel</label>
          <select id="ntf-kind" class="select">
            <option value="none"${kind === 'none' ? ' selected' : ''}>Aus</option>
            <option value="ntfy"${kind === 'ntfy' ? ' selected' : ''}>ntfy</option>
            <option value="webhook"${kind === 'webhook' ? ' selected' : ''}>Webhook (JSON-POST)</option>
          </select>
        </div>
        <div class="field" id="ntf-url-wrap" ${showUrl ? '' : 'hidden'}>
          <label for="ntf-url">${kind === 'ntfy' ? 'ntfy-Server-URL' : 'Webhook-URL'}</label>
          <input id="ntf-url" class="input" type="url" value="${cfg.url || ''}" placeholder="${kind === 'ntfy' ? 'https://ntfy.sh' : 'https://beispiel.de/webhook'}" />
        </div>
        <div class="field" id="ntf-topic-wrap" ${showTopic ? '' : 'hidden'}>
          <label for="ntf-topic">ntfy-Topic</label>
          <input id="ntf-topic" class="input" type="text" value="${cfg.topic || ''}" placeholder="bibliothek" maxlength="120" />
        </div>
        <div class="field" id="ntf-token-wrap" ${showUrl ? '' : 'hidden'}>
          <label for="ntf-token">Bearer-Token (optional)</label>
          <input id="ntf-token" class="input" type="password" autocomplete="new-password" placeholder="${cfg.has_token ? 'Gespeichert (leer lassen zum Behalten)' : 'Optionales Zugangs-Token'}" />
          ${cfg.has_token ? html`
            <label class="checkbox-row u-mt-s2">
              <input type="checkbox" id="ntf-clear-token" />
              <span>Gespeichertes Token entfernen</span>
            </label>` : ''}
        </div>
        <fieldset class="field-group" id="ntf-events-wrap" ${showUrl ? '' : 'hidden'}>
          <legend class="field-legend">Ereignisse</legend>
          <label class="checkbox-row"><input type="checkbox" id="ntf-ev-inbox" ${ev.inbox_import !== false ? 'checked' : ''} /><span>Neues Buch aus Inbox / BookDrop importiert</span></label>
          <label class="checkbox-row"><input type="checkbox" id="ntf-ev-loan" ${ev.loan_due !== false ? 'checked' : ''} /><span>Bücherei-Ausleihe fällig oder überfällig</span></label>
          <label class="checkbox-row"><input type="checkbox" id="ntf-ev-circle" ${ev.circle_request !== false ? 'checked' : ''} /><span>Neue Anfrage im Lesekreis</span></label>
          ${isAdmin ? html`
            <label class="checkbox-row"><input type="checkbox" id="ntf-ev-public" ${ev.public_request !== false ? 'checked' : ''} /><span>Neue öffentliche Buchanfrage (Admin)</span></label>
            <label class="checkbox-row"><input type="checkbox" id="ntf-ev-nightly" ${ev.nightly_failed !== false ? 'checked' : ''} /><span>Nacht-Job oder Backup fehlgeschlagen (Admin)</span></label>
          ` : ''}
        </fieldset>
        <div class="form-actions">
          <button type="submit" class="btn btn--primary btn--sm" id="ntf-save">Speichern</button>
          <button type="button" class="btn btn--outline btn--sm" id="ntf-test" ${showUrl ? '' : 'hidden'}>Test senden</button>
        </div>
      </form>
    </section>`);

  const kindSel = $('#ntf-kind', host);
  const syncVisibility = () => {
    const k = kindSel.value;
    const active = k === 'ntfy' || k === 'webhook';
    $('#ntf-url-wrap', host).hidden = !active;
    $('#ntf-topic-wrap', host).hidden = k !== 'ntfy';
    $('#ntf-token-wrap', host).hidden = !active;
    $('#ntf-events-wrap', host).hidden = !active;
    $('#ntf-test', host).hidden = !active;
    const lbl = $('#ntf-url-wrap label', host);
    if (lbl) lbl.textContent = k === 'ntfy' ? 'ntfy-Server-URL' : 'Webhook-URL';
    const inp = $('#ntf-url', host);
    if (inp) inp.placeholder = k === 'ntfy' ? 'https://ntfy.sh' : 'https://beispiel.de/webhook';
  };
  kindSel.addEventListener('change', syncVisibility);

  $('#notify-form', host).addEventListener('submit', async (e) => {
    e.preventDefault();
    const saveBtn = $('#ntf-save', host);
    saveBtn.disabled = true;
    try {
      const payload = {
        kind: kindSel.value,
        url: $('#ntf-url', host).value.trim(),
        topic: $('#ntf-topic', host).value.trim(),
        token: $('#ntf-token', host).value.trim() || null,
        clear_token: Boolean($('#ntf-clear-token', host)?.checked),
        events: {
          inbox_import: Boolean($('#ntf-ev-inbox', host)?.checked),
          loan_due: Boolean($('#ntf-ev-loan', host)?.checked),
          circle_request: Boolean($('#ntf-ev-circle', host)?.checked),
          public_request: isAdmin ? Boolean($('#ntf-ev-public', host)?.checked) : Boolean(ev.public_request),
          nightly_failed: isAdmin ? Boolean($('#ntf-ev-nightly', host)?.checked) : Boolean(ev.nightly_failed),
        },
      };
      const updated = await api.putNotificationSettings(payload);
      toast?.('Benachrichtigungen gespeichert.', 'ok');
      draw(host, updated, isAdmin, toast);
    } catch (err) {
      toast?.(err.message, 'error');
      saveBtn.disabled = false;
    }
  });

  $('#ntf-test', host)?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      await api.sendNotificationTest();
      toast?.('Testnachricht gesendet.', 'ok');
    } catch (err) {
      toast?.(err.message, 'error');
    } finally {
      btn.disabled = false;
    }
  });
}

export async function renderNotifySettingsBlock(host, isAdmin, toast = null) {
  render(host, html`<section class="panel settings-panel" id="sec-benachrichtigungen"><p class="meta-label">Lade Benachrichtigungen …</p></section>`);
  try {
    const cfg = await api.getNotificationSettings();
    draw(host, cfg, Boolean(isAdmin), toast);
  } catch (err) {
    render(host, html`<section class="panel settings-panel" id="sec-benachrichtigungen"><p class="meta-label">Benachrichtigungen konnten nicht geladen werden: ${err.message}</p></section>`);
  }
}
