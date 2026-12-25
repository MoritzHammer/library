// Bewertung in halben Sternen. Gespeichert wird 1 bis 10, null heißt ohne Bewertung.
import { html, render } from './dom.js';

const PATH = 'M12 2.4l2.9 6 6.6.9-4.8 4.6 1.2 6.6L12 17.3 6.1 20.5l1.2-6.6-4.8-4.6 6.6-.9z';
const label = (value) => (value / 2).toLocaleString('de-DE', { minimumFractionDigits: value % 2 });

/** Anzeige als Text, z. B. „3,5 ★“. */
export function starsText(value) {
  return value ? html`<span class="stars-text" aria-label="${label(value)} von 5 Sternen">${label(value)} ★</span>` : '';
}

/** Eingabe: erster Klick ganzer Stern, zweiter Klick auf denselben Stern halber, dritter entfernt. */
export function mountStars(el, { value = null, onChange }) {
  let current = value;
  const next = (star) => {
    const full = star * 2;
    if (current === full) return full - 1;
    return current === full - 1 ? null : full;
  };
  const draw = (focusStar) => {
    el.classList.add('stars');
    el.setAttribute('role', 'group');
    el.setAttribute('aria-label', current ? `Bewertung: ${label(current)} von 5 Sternen` : 'Bewertung: keine');
    render(el, html`${[1, 2, 3, 4, 5].map((star) => {
      const fill = (current ?? 0) >= star * 2 ? 'full' : current === star * 2 - 1 ? 'half' : 'none';
      const to = next(star);
      const text = to ? `${label(to)} Sterne geben` : 'Bewertung entfernen';
      return html`<button type="button" data-star="${star}" data-fill="${fill}" aria-label="${text}" title="${text}"><svg viewBox="0 0 24 24" aria-hidden="true"><path class="star-fill" d="${PATH}"/><path d="${PATH}"/></svg></button>`;
    })}`);
    if (focusStar) el.querySelector(`[data-star="${focusStar}"]`).focus();
  };
  el.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-star]');
    if (!btn) return;
    const star = Number(btn.dataset.star);
    current = next(star);
    draw(star);
    onChange?.(current);
  });
  draw();
}
