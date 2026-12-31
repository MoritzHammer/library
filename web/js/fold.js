// Aufklappbare Bereiche einer langen Seite (Entdecken, Statistik). Was offen ist, bleibt je Gerät gemerkt.
import { html } from '/kit/js/dom.js';

const PHONE = '(max-width: 640px)';
export const isPhone = () => window.matchMedia(PHONE).matches;

/** `closedAtStart` nennt die Bereiche, die ohne gemerkte Wahl zu sind. */
export function readFolds(key, closedAtStart = []) {
  try {
    const ids = JSON.parse(localStorage.getItem(key) || 'null');
    return new Set(Array.isArray(ids) ? ids : closedAtStart);
  } catch {
    return new Set(closedAtStart);
  }
}

export function foldHtml({ id, title, meta = '', label = title, body, anchor = '' }, closed) {
  return html`
    <section class="panel disc-panel" aria-label="${label}"${anchor ? html` id="${anchor}"` : ''}>
      <details data-disc-section="${id}"${closed.has(id) ? '' : ' open'}>
        <summary class="disc-sum">
          <span class="disc-sum-text">
            <h2 class="panel-title">${title}</h2>
            ${meta ? html`<span class="meta-label">${meta}</span>` : ''}
          </span>
        </summary>
        <div class="disc-body">${body}</div>
      </details>
    </section>`;
}

export function wireFolds(root, key, closed) {
  root.querySelectorAll('[data-disc-section]').forEach((el) => {
    // Beim ersten Zeichnen meldet der Browser offene Bereiche ebenfalls: nur echte Änderungen speichern.
    el.addEventListener('toggle', () => {
      const id = el.dataset.discSection;
      if (el.open !== closed.has(id)) return;
      if (el.open) closed.delete(id);
      else closed.add(id);
      try {
        localStorage.setItem(key, JSON.stringify([...closed]));
      } catch { /* Speicher nicht verfügbar: Zustand gilt nur für diese Ansicht. */ }
    });
  });
}

/** Lange Listen: zuerst wenige Einträge, dann „Alle … ansehen“. `items` sind fertige Bausteine. */
export function shortListHtml(items, limit, wrap) {
  if (items.length <= limit + 1) return wrap(items);
  return html`
    ${wrap(items.map((item, i) => (i < limit ? item : html`<template data-rest>${item}</template>`)))}
    <button type="button" class="btn btn--outline btn--sm more-all" data-show-all>Alle ${items.length} ansehen</button>`;
}

/** Holt den Rest einer kurzen Liste hervor und setzt den Fokus auf den ersten neuen Eintrag. */
export function showRest(btn) {
  const rest = [...btn.previousElementSibling.querySelectorAll('[data-rest]')];
  const first = rest[0]?.content.firstElementChild;
  for (const t of rest) t.replaceWith(t.content);
  btn.remove();
  first?.querySelector('a, button')?.focus();
}

export function wireShortLists(root) {
  root.querySelectorAll('[data-show-all]').forEach((btn) => btn.addEventListener('click', () => showRest(btn)));
}
