// Ergänzungen zu html`…` und render() aus dem Kit.
import { html, render } from '/kit/js/dom.js';

/** Verbindet HTML-Teile mit einem Trenner. Leere Teile bleiben erhalten, wie bei Array.join. */
export function joinHtml(parts, separator = '') {
  return html`${parts.map((part, i) => (i ? html`${separator}${part}` : part))}`;
}

/** Baut aus html`…` ein DocumentFragment, z. B. für append(), after() und replaceWith(). */
export function fragment(content) {
  return render(document.createElement('template'), content).content;
}
