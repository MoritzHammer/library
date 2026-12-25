// Meldungen und Dialoge. Es gibt genau einen Toast-Stapel; Dialoge dürfen übereinander liegen.
import { $, html, render } from './dom.js';

export function toast(message, { kind = 'info', actionLabel = '', onAction = null, duration } = {}) {
  let stack = $('.toast-stack');
  if (!stack) {
    stack = document.createElement('div');
    stack.className = 'toast-stack';
    stack.setAttribute('role', 'status');
    document.body.append(stack);
  }
  const el = document.createElement('div');
  el.className = `toast toast--${kind}`;
  render(el, html`<span>${message}</span>${actionLabel ? html`<button type="button" class="btn">${actionLabel}</button>` : ''}`);
  const timer = setTimeout(() => el.remove(), duration ?? (actionLabel ? 8000 : 4200));
  $('button', el)?.addEventListener('click', async () => {
    clearTimeout(timer);
    el.remove();
    try { await onAction?.(); } catch (err) { toast(err?.message || 'Das hat nicht geklappt.', { kind: 'error' }); }
  });
  stack.append(el);
}

const FOCUSABLE = 'a[href], button:not(:disabled), input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled), summary, [tabindex]:not([tabindex="-1"])';
const open = [];
let nextId = 0;

/**
 * Öffnet einen Dialog. body ist html`…`. Ergebnis: { el, close, done }.
 * done ist ein Promise mit dem Wert, der an close(wert) ging (Schließen ohne Wert: null).
 */
export function openModal({ title, body, size = '', role = 'dialog', focus = '' }) {
  const before = document.activeElement;
  const id = `modal-${++nextId}`;
  const el = document.createElement('div');
  el.className = 'modal-backdrop';
  render(el, html`
    <div class="modal-dialog ${size ? `modal-dialog--${size}` : ''}" role="${role}" aria-modal="true" aria-labelledby="${id}">
      <div class="modal-head">
        <h2 class="modal-title" id="${id}">${title}</h2>
        <button type="button" class="icon-btn" data-close aria-label="Dialog schließen" title="Schließen"><span aria-hidden="true">✕</span></button>
      </div>
      <div class="modal-body">${body}</div>
    </div>`);

  let resolve;
  const done = new Promise((r) => { resolve = r; });
  const others = [...document.body.children].filter((n) => !n.inert && !n.classList.contains('toast-stack') && n.tagName !== 'SCRIPT');
  const close = (value = null) => {
    if (!el.isConnected) return;
    el.remove();
    open.splice(open.indexOf(el), 1);
    for (const n of others) n.inert = false;
    if (!open.length) document.documentElement.style.removeProperty('overflow');
    if (before instanceof HTMLElement && before.isConnected) before.focus();
    resolve(value);
  };

  el.addEventListener('click', (e) => {
    if (e.target === el || e.target.closest('[data-close]')) close();
  });
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); close(); return; }
    if (e.key !== 'Tab') return;
    const items = [...el.querySelectorAll(FOCUSABLE)].filter((n) => n.getClientRects().length);
    const edge = e.shiftKey ? items[0] : items.at(-1);
    if (document.activeElement === edge) { e.preventDefault(); (e.shiftKey ? items.at(-1) : items[0]).focus(); }
  });

  document.body.append(el);
  open.push(el);
  for (const n of others) n.inert = true;
  document.documentElement.style.setProperty('overflow', 'hidden');
  (focus && $(focus, el) || $('[data-close]', el)).focus();
  return { el, close, done };
}

/** Bestätigung mit benannter Aktion. Nur, wenn „Rückgängig“ nicht möglich ist. */
export async function confirmDialog({ title, message, confirmLabel, danger = false }) {
  const modal = openModal({
    title, size: 'small', role: 'alertdialog', focus: danger ? '[data-cancel]' : '[data-ok]',
    body: html`
      <p class="body-copy">${message}</p>
      <div class="form-actions">
        <button type="button" class="btn" data-close data-cancel>Abbrechen</button>
        <button type="button" class="btn ${danger ? 'btn--danger' : 'btn--primary'}" data-ok>${confirmLabel}</button>
      </div>`,
  });
  $('[data-ok]', modal.el).addEventListener('click', () => modal.close(true));
  return (await modal.done) === true;
}
