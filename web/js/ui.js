// Shared UI, DOM, formatting, modal and book-form helpers (no app.js dependency).

import { $, html, render } from '/kit/js/dom.js';
import { toast as kitToast } from '/kit/js/ui.js';
import { joinHtml } from './html.js';
import { formatDate, formatDateTime } from './dates.js';
export { bookAgeLabel, coverFallbackHtml, daysSince, daysUntilDue, fmtRelativeAgo, nextStarRating, priorityConfig, progressPercent, rankAfterStatus, readBookForm, readingBase, renderBookFormHtml, renderCoverMarkup, renderDueBadge, renderHalfStars, renderMetaResultCard, renderPriorityOptions, renderRatingHistoryHtml } from './ui-books.js';

export { $ };

export const ICO = {
  dice: html`<svg class="btn-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8.5" cy="8.5" r="1.2" fill="currentColor"/><circle cx="15.5" cy="8.5" r="1.2" fill="currentColor"/><circle cx="12" cy="12" r="1.2" fill="currentColor"/><circle cx="8.5" cy="15.5" r="1.2" fill="currentColor"/><circle cx="15.5" cy="15.5" r="1.2" fill="currentColor"/></svg>`,
  inbox: html`<svg class="btn-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/></svg>`,
  check: html`<svg class="btn-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><polyline points="9 12 11 14 15 10"/></svg>`,
  layers: html`<svg class="btn-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/></svg>`,
  tablet: html`<svg class="btn-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="4" y="2" width="16" height="20" rx="2"/><line x1="12" y1="18" x2="12.01" y2="18"/></svg>`,
  sliders: html`<svg class="btn-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/></svg>`,
  ext: html`<svg class="btn-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>`,
  upload: html`<svg class="btn-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>`,
  scan: html`<svg class="btn-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M3 7V5a2 2 0 0 1 2-2h2"/><path d="M17 3h2a2 2 0 0 1 2 2v2"/><path d="M21 17v2a2 2 0 0 1-2 2h-2"/><path d="M7 21H5a2 2 0 0 1-2-2v-2"/><line x1="7" y1="12" x2="17" y2="12"/></svg>`,
  plus: html`<svg class="btn-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>`,
  search: html`<svg class="btn-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>`,
  image: html`<svg class="btn-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>`,
  edit: html`<svg class="btn-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z"/></svg>`,
  send: html`<svg class="btn-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>`,
  trash: html`<svg class="btn-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>`,
  refresh: html`<svg class="btn-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>`,
};

export function fmtStars(rating) {
  if (!rating) return '';
  return `${(rating / 2).toFixed(1).replace('.', ',')} ★`;
}

export function fmtDateDe(ymd) {
  return formatDate(ymd, '–');
}

export function fmtDateTimeDe(iso) {
  return formatDateTime(iso, '–');
}

export function fmtSize(bytes) {
  if (!bytes) return '0 KB';
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1).replace('.', ',')} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function statusLabel(s) {
  if (s === 'reading') return 'Wird gelesen';
  if (s === 'read') return 'Gelesen';
  if (s === 'abandoned') return 'Abgebrochen';
  return 'Ungelesen';
}

export function accentFor(id) {
  const accents = ['red', 'blue', 'yellow', 'ink'];
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return accents[h % accents.length];
}

/** Kurzform für den Toast des Kits: toast('Text', 'ok') oder toast('Text', { kind, actionLabel, onAction, duration }). */
export function toast(msg, kindOrOpts = 'info', maybeOpts = {}) { // kit-ok: nur eine Kurzform
  kitToast(msg, typeof kindOrOpts === 'object' && kindOrOpts ? kindOrOpts : { ...maybeOpts, kind: kindOrOpts || 'info' });
}

// ─── MODAL MANAGEMENT (WITH FOCUS TRAP, INERT BACKGROUND & FOCUS RESTORE, R-32 / T50) ───
let lastFocusedEl = null;
const beforeCloseHandlers = new Set();
const FOCUSABLE_SEL = 'a[href], button:not(:disabled), input:not(:disabled):not([hidden]), select:not(:disabled), textarea:not(:disabled), summary, [tabindex]:not([tabindex="-1"])';
const MODAL_BG_SELECTORS = ['#site-header', '#main', '#mobile-bottom-nav', '.site-footer'];

function setBackgroundInert(isInert) {
  for (const sel of MODAL_BG_SELECTORS) {
    const el = document.querySelector(sel);
    if (el) el.inert = isInert;
  }
}

export function registerModalBeforeClose(fn) {
  if (typeof fn !== 'function') return () => {};
  beforeCloseHandlers.add(fn);
  return () => beforeCloseHandlers.delete(fn);
}

function handleModalTab(e) {
  const modalBackdrop = $('#modal-backdrop');
  if (e.key !== 'Tab' || !modalBackdrop || modalBackdrop.hidden) return;
  const dialog = $('#modal-dialog');
  const items = [...dialog.querySelectorAll(FOCUSABLE_SEL)].filter((el) => el.offsetParent !== null);
  if (!items.length) return;
  const first = items[0];
  const last = items[items.length - 1];
  if (e.shiftKey && document.activeElement === first) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault();
    first.focus();
  }
}

export function wireTablistKeys(container, selector, onSelect) {
  const tabs = [...container.querySelectorAll(selector)];
  tabs.forEach((tab, idx) => {
    tab.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      e.preventDefault();
      const next = tabs[(idx + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length];
      next.focus();
      onSelect(next);
    });
  });
}

export function openModal(title, renderFn, opts = {}) {
  const modalBackdrop = $('#modal-backdrop');
  const modalTitle = $('#modal-title');
  const modalBody = $('#modal-body');
  const prev = modalBackdrop.hidden ? document.activeElement : lastFocusedEl;
  closeModal(false);
  lastFocusedEl = prev instanceof HTMLElement ? prev : null;
  const dialog = modalBackdrop.querySelector('.modal-dialog');
  if (dialog) dialog.classList.toggle('modal-dialog--wide', Boolean(opts.wide));
  if (dialog) dialog.classList.toggle('modal-dialog--full', Boolean(opts.full));
  modalTitle.textContent = title;
  modalBody.replaceChildren();
  renderFn(modalBody);
  setBackgroundInert(true);
  modalBackdrop.hidden = false;
  document.body.style.overflow = 'hidden';
  document.addEventListener('keydown', handleModalTab);
  $('#modal-close').focus();
}

export function closeModal(restoreFocus = true) {
  for (const fn of [...beforeCloseHandlers]) {
    try { fn(); } catch { /* ignore cleanup error */ }
  }
  const modalBackdrop = $('#modal-backdrop');
  const modalBody = $('#modal-body');
  document.removeEventListener('keydown', handleModalTab);
  const dialog = modalBackdrop.querySelector('.modal-dialog');
  if (dialog) dialog.classList.remove('modal-dialog--wide', 'modal-dialog--full');
  modalBackdrop.hidden = true;
  modalBody.replaceChildren();
  document.body.style.overflow = '';
  setBackgroundInert(false);
  if (restoreFocus && lastFocusedEl && document.contains(lastFocusedEl)) {
    lastFocusedEl.focus();
    lastFocusedEl = null;
  }
}

// ─── ACCESSIBLE CONFIRM & PROMPT DIALOGS (T95) ───

function openStackedDialog({
  title,
  message = '',
  confirmLabel = 'Bestätigen',
  cancelLabel = 'Abbrechen',
  danger = false,
  input = null,
}) {
  return new Promise((resolve) => {
    const prevFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop confirm-backdrop';
    const uid = `cdlg-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
    const paragraphs = String(message || '')
      .split(/\n{2,}/)
      .map((p) => p.trim())
      .filter(Boolean)
      .map((p) => html`<p class="body-copy">${joinHtml(p.split('\n'), html`<br>`)}</p>`);
    const inputHtml = input
      ? html`<div class="field u-mt-s3">
          ${input.label ? html`<label class="meta-label" for="${uid}-input">${input.label}</label>` : ''}
          <input type="text" id="${uid}-input" class="input" value="${input.defaultValue || ''}" placeholder="${input.placeholder || ''}" ${input.readOnly ? 'readonly' : ''} />
        </div>`
      : '';

    render(backdrop, html`
      <div class="modal-dialog confirm-dialog" role="${danger ? 'alertdialog' : 'dialog'}" aria-modal="true" aria-labelledby="${uid}-title" ${paragraphs.length ? html`aria-describedby="${uid}-desc"` : ''}>
        <div class="modal-head">
          <h2 id="${uid}-title">${title}</h2>
          <button type="button" class="icon-btn confirm-close" aria-label="Dialog schließen" title="Schließen"><span aria-hidden="true">✕</span></button>
        </div>
        <div class="modal-body">
          ${paragraphs.length ? html`<div id="${uid}-desc">${paragraphs}</div>` : ''}
          ${inputHtml}
          <div class="form-actions confirm-actions">
            ${cancelLabel ? html`<button type="button" class="btn btn--outline confirm-cancel">${cancelLabel}</button>` : ''}
            <button type="button" class="btn ${danger ? 'btn--danger' : 'btn--primary'} confirm-ok">${confirmLabel}</button>
          </div>
        </div>
      </div>`);

    document.body.appendChild(backdrop);
    const dialogEl = backdrop.querySelector('.confirm-dialog');
    const inputEl = input ? backdrop.querySelector(`#${uid}-input`) : null;
    const cancelBtn = backdrop.querySelector('.confirm-cancel');
    const okBtn = backdrop.querySelector('.confirm-ok');
    const closeBtn = backdrop.querySelector('.confirm-close');

    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      document.removeEventListener('keydown', onKeyDown, true);
      backdrop.remove();
      if (prevFocused && document.contains(prevFocused)) {
        prevFocused.focus();
      }
      resolve(value);
    };

    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        finish(input ? null : false);
        return;
      }
      if (e.key === 'Enter' && inputEl && document.activeElement === inputEl) {
        e.preventDefault();
        e.stopImmediatePropagation();
        finish(inputEl.value);
        return;
      }
      if (e.key === 'Tab') {
        const items = [...dialogEl.querySelectorAll(FOCUSABLE_SEL)].filter((el) => el.offsetParent !== null);
        if (!items.length) return;
        const first = items[0];
        const last = items[items.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    document.addEventListener('keydown', onKeyDown, true);
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) finish(input ? null : false);
    });
    closeBtn?.addEventListener('click', () => finish(input ? null : false));
    cancelBtn?.addEventListener('click', () => finish(input ? null : false));
    okBtn?.addEventListener('click', () => finish(input ? (inputEl?.value ?? '') : true));

    if (inputEl) {
      inputEl.focus();
      inputEl.select();
    } else if (danger && cancelBtn) {
      cancelBtn.focus();
    } else {
      (okBtn || cancelBtn || closeBtn)?.focus();
    }
  });
}

/** Eigener Bestätigungsdialog im App-Design (ersetzt window.confirm). */
export function confirmDialog({
  title = 'Bestätigen',
  message = '',
  confirmLabel = 'Bestätigen',
  cancelLabel = 'Abbrechen',
  danger = false,
} = {}) {
  return openStackedDialog({ title, message, confirmLabel, cancelLabel, danger });
}

/** Eigener Eingabedialog im App-Design (ersetzt window.prompt). */
export function promptDialog({
  title = 'Eingabe',
  message = '',
  label = '',
  defaultValue = '',
  placeholder = '',
  confirmLabel = 'Übernehmen',
  cancelLabel = 'Abbrechen',
  readOnly = false,
} = {}) {
  return openStackedDialog({
    title,
    message,
    confirmLabel,
    cancelLabel,
    danger: false,
    input: { label, defaultValue, placeholder, readOnly },
  });
}
