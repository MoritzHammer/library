// Zitate wiederholen (Spaced Repetition): Widget „Zitate wiederholen“ in der Übersicht und Dialog auf der
// Zitate-Seite. Zeigt nur die Zitate des heutigen Tageslimits, eins nach dem anderen (Server: GET /api/quotes/review).

import { html, render } from '/kit/js/dom.js';
import { api } from './api.js';
import { openModal } from './ui.js';

const LABEL_AGAIN = 'Bald wieder';
const LABEL_KNOWN = 'Kenne ich';

/** Platzhalter, den das Widget oder der Dialog zeigt, bis die Warteschlange geladen ist. */
export function quoteReviewHostHtml() {
  return html`<div class="qr" data-quote-review><p class="meta-label">Lade Zitate …</p></div>`;
}

function emptyHtml(text) {
  return html`<div class="qr-done"><p class="qr-done-title">${text}</p></div>`;
}

function cardHtml(item, remaining, busy) {
  const authors = (item.book_authors || []).join(', ');
  const kind = item.is_new ? 'Neu' : 'Wiederholen';
  return html`
    <article class="qr-card" aria-labelledby="qr-quote-text">
      <p class="qr-meta meta-label">${kind} · noch ${remaining} ${remaining === 1 ? 'Zitat' : 'Zitate'} heute</p>
      <blockquote class="qr-text" id="qr-quote-text" tabindex="-1">${item.quote_text}</blockquote>
      ${item.note ? html`<p class="qr-note">${item.note}</p>` : ''}
      <p class="qr-source meta-label">${item.book_title}${authors ? ` · ${authors}` : ''}${item.page_ref ? ` · ${item.page_ref}` : ''}</p>
      <div class="qr-actions">
        <button type="button" class="btn btn--outline" data-review="again" ${busy ? 'disabled' : ''} title="Kommt morgen wieder">${LABEL_AGAIN}</button>
        <button type="button" class="btn btn--primary" data-review="known" ${busy ? 'disabled' : ''} title="Kommt später seltener">${LABEL_KNOWN}</button>
      </div>
    </article>`;
}

/**
 * Lädt die heutige Warteschlange in `host` und verarbeitet die Antworten.
 * Fehler erscheinen als kurzer Satz im Platzhalter; nichts wird erfunden.
 */
export async function mountQuoteReview(host, { toast = null } = {}) {
  if (!host) return;
  render(host, html`<p class="meta-label">Lade Zitate …</p>`);
  let queue;
  try {
    queue = await api.quoteReviewQueue();
  } catch (err) {
    render(host, html`<p class="qr-error meta-label" role="alert">Die Zitate konnten nicht geladen werden. ${err.message || ''}</p>`);
    return;
  }

  const limit = queue.daily_limit || 5;
  let items = [...queue.items];
  let done = queue.done_today || 0;
  let busy = false;
  let first = true;

  const paint = () => {
    if (!items.length) {
      if (done === 0 && queue.due_total === 0) {
        render(host, html`${emptyHtml('Gerade ist nichts zu wiederholen. Neue Zitate tauchen hier auf.')}`);
      } else {
        render(host, html`<div class="qr-done">
          <p class="qr-done-title">Für heute fertig</p>
          <p class="meta-label">${done} von ${limit} heute erledigt. Morgen geht es weiter.</p>
        </div>`);
      }
      return;
    }
    render(host, html`${cardHtml(items[0], items.length, busy)}`);
    if (!first) host.querySelector('.qr-text')?.focus({ preventScroll: true });
    first = false;
  };

  host.onclick = async (event) => {
    const btn = event.target.closest('[data-review]');
    if (!btn || busy || !items.length) return;
    const result = btn.dataset.review;
    const current = items[0];
    busy = true;
    paint();
    try {
      await api.recordQuoteReview(current.id, result);
      items = items.slice(1);
      done += 1;
    } catch (err) {
      toast?.(err.message || 'Die Antwort konnte nicht gespeichert werden.', 'error');
    }
    busy = false;
    paint();
  };

  paint();
}

/** Öffnet den Wiederhol-Dialog (Zitate-Seite). */
export function openQuoteReviewDialog({ toast = null } = {}) {
  openModal('Zitate wiederholen', (body) => {
    render(body, html`${quoteReviewHostHtml()}`);
    mountQuoteReview(body.querySelector('[data-quote-review]'), { toast });
  });
}
