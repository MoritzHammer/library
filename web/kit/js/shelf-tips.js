// Empfehlungen auf der öffentlichen Seite eines Regals: Besucher schlagen ohne Anmeldung etwas vor.
import { api } from './api.js';
import { $, html, render } from './dom.js';

/** Formular unter dem Regal. `url` nimmt { title, by, name, message, website }, `website` füllen nur Programme aus. */
export function mountTips(host, data, url) {
  const dvd = data.look === 'dvd';
  render(host, html`<section class="shelf-tips stack" aria-labelledby="tips-title">
    <h2 class="shelf-title" id="tips-title">${data.owner ? `Empfiehl ${data.owner} etwas` : 'Empfiehl etwas'}</h2>
    <form class="stack narrow" data-tip>
      <div class="form-grid">
        <div class="field"><label for="tip-title">${dvd ? 'Film oder Serie' : 'Titel des Buchs'}</label><input class="input" id="tip-title" name="title" required maxlength="200" autocomplete="off"></div>
        ${dvd ? '' : html`<div class="field"><label for="tip-by">Autor (freiwillig)</label><input class="input" id="tip-by" name="by" maxlength="160" autocomplete="off"></div>`}
        <div class="field"><label for="tip-name">Dein Name</label><input class="input" id="tip-name" name="name" required minlength="2" maxlength="80" autocomplete="name"></div>
      </div>
      <div class="field"><label for="tip-message">Warum? (freiwillig)</label><textarea class="textarea" id="tip-message" name="message" maxlength="500"></textarea></div>
      <div hidden><label for="tip-website">Nicht ausfüllen</label><input id="tip-website" name="website" tabindex="-1" autocomplete="off"></div>
      <p class="meta-label" data-note role="status"></p>
      <div><button type="submit" class="btn btn--primary">Empfehlen</button></div>
    </form></section>`);
  const form = $('[data-tip]', host);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const [btn, note] = [$('button', form), $('[data-note]', form)];
    btn.disabled = true;
    try {
      const { title, ...rest } = Object.fromEntries(new FormData(form));
      await api.post(url, { title, ...rest });
      form.reset();
      note.textContent = `Danke! „${title}“ ist angekommen.`;
    } catch (err) {
      note.textContent = err.message;
    } finally {
      btn.disabled = false;
    }
  });
}
