// Zugangsschlüssel als Block für „Konto“: für Kurzbefehle, Home Assistant und Widgets. Am Server: Ext::routes().
import { api } from './api.js';
import { $, html, render } from './dom.js';
import { confirmDialog, openModal, toast } from './ui.js';

const day = (seconds) => new Date(seconds * 1000).toLocaleDateString('de-DE', { day: 'numeric', month: 'long', year: 'numeric' });

export const keysBlock = () => ({
  id: 'sec-schluessel', title: 'Zugangsschlüssel', fold: true,
  hint: 'Damit greifen Kurzbefehle, Home Assistant oder Widgets ohne Anmeldung zu. Jeder Schlüssel darf nur, was du auswählst.',
  render: async function draw(host, ctx) {
    const { scopes, keys } = await api.get('/api/keys', { signal: ctx.signal });
    render(host, html`<div class="stack">${keys.length ? html`<ul class="list">${keys.map((k) => html`
        <li class="list-row trash-row"><span class="grow"><span class="list-row-title">${k.name}</span><br>
          <span class="meta-label">${k.scopes.join(', ')}. ${k.last_used_at ? `Zuletzt benutzt am ${day(k.last_used_at)}` : `Angelegt am ${day(k.created_at)}, noch nicht benutzt`}</span></span>
          <button type="button" class="btn btn--danger" data-id="${k.id}" aria-label="${k.name} löschen">Löschen</button></li>`)}</ul>` : html`<p class="body-copy">Noch kein Schlüssel.</p>`}
      <div><button type="button" class="btn" data-new>Schlüssel anlegen</button></div></div>`);
    host.onclick = async (e) => {
      const btn = e.target.closest('[data-id], [data-new]');
      if (!btn) return;
      if (btn.dataset.id) {
        const { name } = keys.find((k) => k.id === Number(btn.dataset.id));
        if (!await confirmDialog({ title: 'Schlüssel löschen?', message: `Alles, was „${name}“ benutzt, verliert sofort den Zugang.`, confirmLabel: 'Schlüssel löschen', danger: true })) return;
        try { await api.del(`/api/keys/${btn.dataset.id}`); } catch (err) { toast(err.message, { kind: 'error' }); return; }
      } else if (!await openNew(scopes)) {
        return;
      }
      await draw(host, ctx);
      $('[data-new]', host)?.focus();
    };
  },
});

/** Ergebnis: true, wenn ein Schlüssel entstanden ist. */
async function openNew(scopes) {
  let made = false;
  const modal = openModal({
    title: 'Neuer Schlüssel', size: 'small', focus: '#key-name',
    body: html`<form class="stack">
      <div class="field"><label for="key-name">Wofür?</label><input class="input" id="key-name" required maxlength="60" autocomplete="off" placeholder="Zum Beispiel Kurzbefehl am iPhone"></div>
      <fieldset class="field"><legend>Darf</legend>${scopes.map((s, i) => html`<label class="checkbox-row"><input type="checkbox" name="scope" value="${s.key}" ${i === 0 ? html`checked` : ''}><span>${s.label}</span></label>`)}</fieldset>
      <div class="form-actions"><button class="btn btn--primary">Anlegen</button></div></form>`,
  });
  $('form', modal.el).addEventListener('submit', async (e) => {
    e.preventDefault();
    const chosen = [...modal.el.querySelectorAll('[name="scope"]:checked')].map((i) => i.value);
    if (!chosen.length) { toast('Wähle mindestens eine Erlaubnis.', { kind: 'error' }); return; }
    const btn = $('.btn--primary', modal.el);
    btn.disabled = true;
    try {
      const { key } = await api.post('/api/keys', { name: $('#key-name', modal.el).value, scopes: chosen });
      made = true;
      showKey(modal, key);
    } catch (err) {
      btn.disabled = false;
      toast(err.message, { kind: 'error' });
    }
  });
  await modal.done;
  return made;
}

function showKey(modal, key) {
  render($('.modal-body', modal.el), html`
    <p class="body-copy">Kopiere den Schlüssel jetzt. Er wird nur dieses eine Mal angezeigt.</p>
    <div class="field"><label for="key-value">Schlüssel</label><input class="input" id="key-value" readonly value="${key}"></div>
    <p class="hint">Er gehört in die Kopfzeile „Authorization“ mit dem Wort „Bearer“ davor, nie in eine Adresse.</p>
    <div class="form-actions"><button type="button" class="btn" data-close>Fertig</button><button type="button" class="btn btn--primary" data-copy>Kopieren</button></div>`);
  const input = $('#key-value', modal.el);
  input.focus();
  input.select();
  $('[data-copy]', modal.el).addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(key);
      toast('Kopiert.', { kind: 'ok' });
    } catch {
      input.select();
      toast('Kopieren ging nicht. Der Schlüssel ist markiert, kopiere ihn von Hand.', { kind: 'error' });
    }
  });
}
