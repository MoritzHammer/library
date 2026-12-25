// Einklappbarer Einstellungsblock für Werkzeuge. Der Inhalt lädt erst beim ersten Öffnen,
// damit die Seite „Bibliothek“ kurz bleibt und nichts unnötig abfragt.

import { html, render } from '/kit/js/dom.js';
import { $ } from './ui.js';

/** @param {(body: HTMLElement) => (void | Promise<void>)} onOpen */
export function toolBlock(host, { id, title, hint }, onOpen) {
  render(host, html`
    <details class="panel settings-panel settings-more" id="${id}">
      <summary class="settings-more-sum"><h2 class="panel-title">${title}</h2></summary>
      <div class="settings-more-body">
        <p class="hint">${hint}</p>
        <div class="tool-body" data-tool-body><p class="hint" role="status">Lädt …</p></div>
      </div>
    </details>`);
  const details = $('details', host);
  const body = $('[data-tool-body]', host);
  const load = async () => {
    try {
      await onOpen(body);
    } catch (err) {
      render(body, html`
        <div class="alert-box" role="alert">
          <span>${err.message}</span>
          <button type="button" class="btn btn--outline btn--sm" data-tool-retry title="Erneut laden">Erneut versuchen</button>
        </div>`);
      $('[data-tool-retry]', body).addEventListener('click', load);
    }
  };
  let opened = false;
  details.addEventListener('toggle', () => {
    if (!details.open || opened) return;
    opened = true;
    load();
  });
}
