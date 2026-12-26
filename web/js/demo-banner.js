// Demo-Hinweis oben: Beispieldaten, Lebensdauer, Neustart und Weg zur Projektseite.
import { html, render } from '/kit/js/dom.js';

export function mountDemoBanner(me) {
  if (!me?.demo || document.getElementById('demo-banner')) return;
  const hours = me.demo_ttl_hours || 6;
  const bar = document.createElement('div');
  bar.id = 'demo-banner';
  bar.className = 'session-banner demo-banner';
  bar.setAttribute('role', 'note');
  render(bar, html`
    <div class="wrap session-banner-inner">
      <span>Demo mit Beispielbüchern. Nichts davon ist echt, alles wird nach ${hours} Stunden gelöscht.</span>
      <span class="demo-actions">
        <button type="button" class="btn btn--sm session-banner-btn" id="demo-reset">Neu starten</button>
        ${me.demo_home_url ? html`<a class="btn btn--sm session-banner-btn" href="${me.demo_home_url}">Zum Projekt</a>` : ''}
      </span>
    </div>`);
  document.getElementById('offline-banner')?.before(bar);
  bar.querySelector('#demo-reset')?.addEventListener('click', async () => {
    await fetch('/api/demo/reset', { method: 'POST' }).catch(() => {}); // kit-ok: Antwort ist 204 ohne Inhalt
    location.assign('/');
  });
}
