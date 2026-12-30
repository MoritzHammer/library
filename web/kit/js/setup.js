// Einrichtung für neue Nutzer. Schließen heißt „später“: Sie kommt am nächsten Tag wieder und macht dort weiter.
// Erledigt oder abgelehnt gilt auf allen Geräten (PUT /api/me/progress). Braucht /kit/css/guide.css.
import { getMe } from './account.js';
import { api } from './api.js';
import { $, html, render } from './dom.js';
import { whenUnlocked } from './lock.js';
import { startTour } from './tour.js';
import { openModal, toast } from './ui.js';

const KEY = 'mh_setup'; // { user, step, later }
let config = { steps: [], tour: [] };

const today = () => new Date().toLocaleDateString('sv');
function read(user) {
  try { const s = JSON.parse(localStorage.getItem(KEY)); return s?.user === user ? s : {}; } catch { return {}; }
}
function write(value) { try { localStorage.setItem(KEY, JSON.stringify(value)); } catch { /* dann beginnt sie vorn */ } }

/**
 * Einmal beim Start, nach startRouter. steps: [{ title, render(host, { me }), save(host, { me }) }], save ist freiwillig
 * und darf einen Fehler werfen. Jeder Schritt lässt sich überspringen, also darf nichts davon Pflicht sein.
 * tour: Schritte für startTour, sie wird am Ende angeboten.
 */
export async function initSetup({ steps, tour = [] }) {
  config = { steps, tour };
  const me = await getMe().catch(() => null);
  if (me?.setup !== 'offen' || read(me.username).later === today()) return;
  await whenUnlocked();
  openSetup(me);
}

const finish = (setup) => api.put('/api/me/progress', { setup });

async function openSetup(me) {
  const { steps, tour } = config;
  let index = Math.min(read(me.username).step ?? 0, steps.length - 1);
  let result = 'later';
  const modal = openModal({ title: 'Einrichtung', body: html`<div class="setup stack" data-setup></div>` });
  const host = $('[data-setup]', modal.el);

  const draw = async () => {
    const step = steps[index];
    const last = index === steps.length - 1;
    write({ user: me.username, step: index });
    render(host, html`
      <div class="stack stack--tight"><span class="meta-label">Schritt ${index + 1} von ${steps.length}</span>
        <div class="progress" aria-hidden="true"><span data-vars="--value:${((index + 1) / steps.length) * 100}%"></span></div>
        <h3 class="panel-title" tabindex="-1">${step.title}</h3></div>
      <div data-step></div>
      ${index === 0 ? html`<p class="hint">Alles lässt sich später in den Einstellungen ändern. Schließt du das Fenster, fragen wir morgen noch einmal.</p>` : ''}
      <div class="form-actions">
        ${index === 0 ? html`<button type="button" class="btn" data-never>Nicht mehr anzeigen</button>` : html`<button type="button" class="btn" data-back>Zurück</button>`}
        ${step.save ? html`<button type="button" class="btn" data-skip>Überspringen</button>` : ''}
        ${last && tour.length ? html`<button type="button" class="btn" data-tour>Fertig, Funktionen zeigen</button>` : ''}
        <button type="button" class="btn btn--primary" data-next>${last ? 'Fertig' : 'Weiter'}</button></div>`);
    $('h3', host).focus();
    try {
      await step.render($('[data-step]', host), { me });
    } catch (err) {
      render($('[data-step]', host), html`<div class="alert-box" role="alert">${err.message}</div>`);
    }
  };

  host.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-never], [data-back], [data-skip], [data-tour], [data-next]');
    if (!btn) return;
    const act = Object.keys(btn.dataset)[0];
    const last = index === steps.length - 1;
    if (act === 'back' || (act === 'skip' && !last)) { index += act === 'back' ? -1 : 1; await draw(); return; }
    btn.disabled = true;
    try {
      if (act !== 'never' && act !== 'skip') await steps[index].save?.($('[data-step]', host), { me });
      if (act === 'next' && !last) { index++; await draw(); return; }
      await finish(act === 'never' ? 'uebersprungen' : 'fertig');
      result = act;
      modal.close();
    } catch (err) {
      btn.disabled = false;
      toast(err.message, { kind: 'error' });
    }
  });
  draw();
  await modal.done;
  if (result === 'later') { write({ user: me.username, step: index, later: today() }); return; }
  try { localStorage.removeItem(KEY); } catch { /* bleibt ohne Folgen liegen */ }
  if (result === 'tour') await startTour(tour);
}

/** Block für „Hilfe“: Einrichtung und Tour noch einmal. */
export const setupBlock = () => ({
  id: 'sec-einrichtung', title: 'Einrichtung und Tour',
  render: (host, { me }) => {
    render(host, html`<div class="row"><button type="button" class="btn" data-setup-open>Einrichtung öffnen</button>
      ${config.tour.length ? html`<button type="button" class="btn" data-tour-open>Tour starten</button>` : ''}</div>`);
    $('[data-setup-open]', host).addEventListener('click', () => openSetup(me));
    $('[data-tour-open]', host)?.addEventListener('click', () => startTour(config.tour));
  },
});
