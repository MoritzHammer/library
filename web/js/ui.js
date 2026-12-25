// Shared UI, DOM, formatting, modal and book-form helpers (no app.js dependency).

import { api } from './api.js';
import { formatDate, formatDateTime, formatDayMonth, todayIso } from './dates.js';
import { getCoverPrefs } from './cover-prefs.js';
import { coverPlaceholderHtml } from './cover-placeholders.js';

export const $ = (sel, root = document) => root.querySelector(sel);

export const ICO = {
  dice: '<svg class="btn-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8.5" cy="8.5" r="1.2" fill="currentColor"/><circle cx="15.5" cy="8.5" r="1.2" fill="currentColor"/><circle cx="12" cy="12" r="1.2" fill="currentColor"/><circle cx="8.5" cy="15.5" r="1.2" fill="currentColor"/><circle cx="15.5" cy="15.5" r="1.2" fill="currentColor"/></svg>',
  inbox: '<svg class="btn-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/></svg>',
  check: '<svg class="btn-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><polyline points="9 12 11 14 15 10"/></svg>',
  layers: '<svg class="btn-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/></svg>',
  tablet: '<svg class="btn-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="4" y="2" width="16" height="20" rx="2"/><line x1="12" y1="18" x2="12.01" y2="18"/></svg>',
  sliders: '<svg class="btn-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/></svg>',
  ext: '<svg class="btn-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>',
  upload: '<svg class="btn-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>',
  scan: '<svg class="btn-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M3 7V5a2 2 0 0 1 2-2h2"/><path d="M17 3h2a2 2 0 0 1 2 2v2"/><path d="M21 17v2a2 2 0 0 1-2 2h-2"/><path d="M7 21H5a2 2 0 0 1-2-2v-2"/><line x1="7" y1="12" x2="17" y2="12"/></svg>',
  plus: '<svg class="btn-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>',
  search: '<svg class="btn-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>',
  image: '<svg class="btn-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>',
  edit: '<svg class="btn-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z"/></svg>',
  send: '<svg class="btn-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>',
  trash: '<svg class="btn-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>',
  refresh: '<svg class="btn-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>',
};

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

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

export function toast(msg, kindOrOpts = 'info', maybeOpts = {}) {
  const opts = (kindOrOpts && typeof kindOrOpts === 'object')
    ? kindOrOpts
    : { ...(maybeOpts || {}), kind: kindOrOpts || 'info' };
  const kind = opts.kind || 'info';
  const stack = $('#toast-stack');
  if (!stack) return;
  const el = document.createElement('div');
  el.className = `toast ${kind === 'error' ? 'toast--error' : kind === 'ok' ? 'toast--ok' : ''}`;

  const textSpan = document.createElement('span');
  textSpan.className = 'toast-msg';
  textSpan.textContent = msg;
  el.appendChild(textSpan);

  let timer = null;
  const removeToast = () => {
    if (timer) window.clearTimeout(timer);
    el.remove();
  };

  if (opts.actionLabel && typeof opts.onAction === 'function') {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'toast-action';
    btn.textContent = opts.actionLabel;
    btn.title = opts.actionTitle || opts.actionLabel;
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      removeToast();
      try {
        await opts.onAction();
      } catch (err) {
        toast(err?.message || 'Aktion fehlgeschlagen.', 'error');
      }
    });
    el.appendChild(btn);
  }

  stack.appendChild(el);
  const duration = Number.isFinite(opts.duration)
    ? opts.duration
    : (opts.actionLabel ? 8000 : 4200);
  timer = window.setTimeout(removeToast, duration);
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
  modalBody.innerHTML = '';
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
  modalBody.innerHTML = '';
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
      .map((p) => `<p class="body-copy">${esc(p).replace(/\n/g, '<br>')}</p>`)
      .join('');
    const inputHtml = input
      ? `<div class="field u-mt-s3">
          ${input.label ? `<label class="meta-label" for="${uid}-input">${esc(input.label)}</label>` : ''}
          <input type="text" id="${uid}-input" class="input" value="${esc(input.defaultValue || '')}" placeholder="${esc(input.placeholder || '')}" ${input.readOnly ? 'readonly' : ''} />
        </div>`
      : '';

    backdrop.innerHTML = `
      <div class="modal-dialog confirm-dialog" role="${danger ? 'alertdialog' : 'dialog'}" aria-modal="true" aria-labelledby="${uid}-title" ${paragraphs ? `aria-describedby="${uid}-desc"` : ''}>
        <div class="modal-head">
          <h2 id="${uid}-title">${esc(title)}</h2>
          <button type="button" class="icon-btn confirm-close" aria-label="Dialog schließen" title="Schließen"><span aria-hidden="true">✕</span></button>
        </div>
        <div class="modal-body">
          ${paragraphs ? `<div id="${uid}-desc">${paragraphs}</div>` : ''}
          ${inputHtml}
          <div class="form-actions confirm-actions">
            ${cancelLabel ? `<button type="button" class="btn btn--outline confirm-cancel">${esc(cancelLabel)}</button>` : ''}
            <button type="button" class="btn ${danger ? 'btn--danger' : 'btn--primary'} confirm-ok">${esc(confirmLabel)}</button>
          </div>
        </div>
      </div>`;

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

// ─── BOOK CARD & PRIORITY HELPERS ───
// Platzhalter-Cover (T71): Stil aus den Cover-Einstellungen. Echte Cover werden nur bei aktiver Vorschau-Option ersetzt.
export function coverFallbackHtml({ id, title, author, accent }) {
  return coverPlaceholderHtml({
    style: getCoverPrefs().placeholderStyle,
    id,
    title,
    author: author || 'Ohne Autor',
    accent,
  });
}

export function renderCoverMarkup(book, thumb = true) {
  const author = (book.authors || [])[0] || '';
  const prefs = getCoverPrefs();
  if (book.has_cover && !prefs.placeholdersForAll) {
    return `<img class="book-cover-img" src="${api.coverUrl(book, thumb)}" alt="Cover von ${esc(book.title)}" data-book-id="${esc(book.id)}" data-title="${esc(book.title)}" data-author="${esc(author || 'Ohne Autor')}" data-accent="${accentFor(book.id)}" loading="lazy" width="360" height="540" />`;
  }
  return coverFallbackHtml({ id: book.id, title: book.title, author, accent: accentFor(book.id) });
}

export function progressPercent(book) {
  if (book.status !== 'reading' || !book.current_page || !book.page_count || book.page_count <= 0) return null;
  return Math.min(100, Math.max(1, Math.round((book.current_page / book.page_count) * 100)));
}

export function daysUntilDue(ymd) {
  if (!ymd || ymd.length < 10) return null;
  const [y, m, d] = ymd.slice(0, 10).split('-').map(Number);
  if (!y || !m || !d) return null;
  const now = new Date();
  const todayUtc = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const dueUtc = Date.UTC(y, m - 1, d);
  return Math.round((dueUtc - todayUtc) / 86400000);
}

export function renderDueBadge(ymd) {
  const diff = daysUntilDue(ymd);
  if (diff === null) return '';
  if (diff < 0) return `<span class="badge badge--abandoned" title="Leihfrist abgelaufen am ${esc(fmtDateDe(ymd))}">Überfällig (${Math.abs(diff)} T.)</span>`;
  if (diff === 0) return `<span class="badge badge--abandoned" title="Heute fällig (${esc(fmtDateDe(ymd))})">Heute fällig</span>`;
  if (diff <= 3) return `<span class="badge badge--abandoned" title="Fällig am ${esc(fmtDateDe(ymd))}">Noch ${diff} T.</span>`;
  if (diff <= 14) return `<span class="badge badge--library" title="Fällig am ${esc(fmtDateDe(ymd))}">Noch ${diff} T.</span>`;
  return `<span class="badge badge--library" title="Fällig am ${esc(fmtDateDe(ymd))}">Bis ${esc(formatDayMonth(ymd))}</span>`;
}

export function priorityConfig(status, ownership, onWishlist) {
  if (status === 'reading') {
    return {
      mode: 'active',
      label: 'Lesepriorität (1–10)',
      highHint: 'Als Nächstes',
      lowHint: 'Irgendwann',
      showOnCover: false,
      hideField: true,
      badgePrefix: '',
      badgeTitlePrefix: 'Lesepriorität',
    };
  }
  if (status === 'read') {
    return {
      mode: 'reread',
      label: 'Wann wieder lesen Priorität (1–10)',
      highHint: 'Bald wieder',
      lowHint: 'Irgendwann',
      showOnCover: false,
      hideField: false,
      badgePrefix: '',
      badgeTitlePrefix: 'Wann wieder lesen Priorität',
    };
  }
  if (ownership && ownership !== 'none') {
    return {
      mode: 'reading',
      label: 'Lesepriorität (1–10)',
      highHint: 'Als Nächstes',
      lowHint: 'Irgendwann',
      showOnCover: true,
      hideField: false,
      badgePrefix: 'Prio',
      badgeTitlePrefix: 'Lesepriorität',
    };
  }
  if (onWishlist) {
    return {
      mode: 'wishlist',
      label: 'Wunschlisten-Priorität (1–10)',
      highHint: 'Unbedingt',
      lowHint: 'Irgendwann',
      showOnCover: true,
      hideField: false,
      badgePrefix: 'Wunsch',
      badgeTitlePrefix: 'Wunsch-Priorität',
    };
  }
  return {
    mode: 'reading',
    label: 'Lesepriorität (1–10)',
    highHint: 'Als Nächstes',
    lowHint: 'Irgendwann',
    showOnCover: true,
    hideField: false,
    badgePrefix: 'Prio',
    badgeTitlePrefix: 'Lesepriorität',
  };
}

/**
 * Zuletzt vom Server geladene Werte. Wird beim Speichern als `base` mitgeschickt, damit der Server nur
 * wirklich geänderte Felder übernimmt und ein alter Tab keinen neueren Stand (z. B. vom Kindle) überschreibt.
 */
export function readingBase(b) {
  const keys = ['status', 'ownership', 'rating', 'current_page', 'started_at', 'finished_at', 'notes',
    'is_private', 'wishlist_rank', 'library_due_at', 'lent_to', 'lent_at'];
  return Object.fromEntries(keys.filter((k) => b?.[k] !== undefined).map((k) => [k, b[k]]));
}

/** Priorität nach einem Statuswechsel: Sie gilt nur für den Status, in dem sie vergeben wurde (wie am Server). */
export function rankAfterStatus(prevStatus, nextStatus, rank) {
  const active = (s) => s === 'reading' || s === 'read';
  return prevStatus !== nextStatus && (active(prevStatus) || active(nextStatus)) ? null : rank;
}

export function renderPriorityOptions(selectedRank, cfg) {
  return `
    <option value="">Ohne Rang</option>
    ${Array.from({ length: 10 }, (_, idx) => 10 - idx).map((n) => {
      const hint = n === 10 ? ` (${cfg.highHint})` : n === 1 ? ` (${cfg.lowHint})` : '';
      return `<option value="${n}" ${selectedRank === n ? 'selected' : ''}>${n} / 10${hint}</option>`;
    }).join('')}
  `;
}

export function daysSince(iso) {
  if (!iso || typeof iso !== 'string') return null;
  const d = new Date(iso.slice(0, 10) + 'T12:00:00');
  if (Number.isNaN(d.getTime())) return null;
  return Math.max(0, Math.floor((Date.now() - d.getTime()) / 86400000));
}

export function bookAgeLabel(book, wishlistShelfId = null) {
  const onWl = Boolean(wishlistShelfId && (book.shelf_ids || []).includes(wishlistShelfId));
  if (book.status === 'unread') {
    const days = daysSince(book.added_at || book.created_at);
    if (days == null || days < 7) return '';
    const dur = days >= 730
      ? `${Math.floor(days / 365)} Jahren`
      : days >= 365
        ? '1 Jahr'
        : `${days} Tagen`;
    return onWl && book.ownership === 'none'
      ? `Seit ${dur} auf Wunschliste`
      : `Seit ${dur} ungelesen`;
  }
  if (book.status === 'reading') {
    const days = daysSince(book.started_at || book.added_at || book.created_at);
    if (days == null || days < 14) return '';
    return `Seit ${days} Tagen am Lesen`;
  }
  return '';
}

export function fmtRelativeAgo(epochSec) {
  if (!epochSec) return '';
  const diffSec = Math.max(0, Math.floor(Date.now() / 1000) - epochSec);
  if (diffSec < 60) return 'gerade eben';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `vor ${mins} Min.`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 48) return `vor ${hrs} Std.`;
  const days = Math.floor(hrs / 24);
  return `vor ${days} Tagen`;
}

// ─── RATING & BOOK FORM HELPERS ───
export function nextStarRating(star, currentRating) {
  const full = star * 2;
  const half = star * 2 - 1;
  if (star === 1) return 2;
  return currentRating === full ? half : full;
}

export function renderHalfStars(currentRating) {
  let html = '';
  for (let star = 1; star <= 5; star++) {
    const leftVal = star * 2 - 1;
    const rightVal = star * 2;
    const fill = currentRating >= rightVal ? 'full' : currentRating === leftVal ? 'half' : 'empty';
    const gradId = `sg-${star}-${Math.random().toString(36).slice(2, 6)}`;
    const fillAttr = fill === 'full' ? 'var(--yellow)' : fill === 'half' ? `url(#${gradId})` : 'none';
    const nextVal = nextStarRating(star, currentRating);
    const label = `${(nextVal / 2).toFixed(1).replace('.', ',')} Sterne wählen`;
    html += `
      <button type="button" class="star-btn" data-star="${star}" aria-label="${label}" title="${label} (erneut klicken für halben Stern)">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          ${fill === 'half' ? `<defs><linearGradient id="${gradId}"><stop offset="50%" stop-color="var(--yellow)"/><stop offset="50%" stop-color="transparent"/></linearGradient></defs>` : ''}
          <path d="M12 2.4l2.9 6 6.6.9-4.8 4.6 1.2 6.6L12 17.3 6.1 20.5l1.2-6.6-4.8-4.6 6.6-.9L12 2.4z"
                fill="${fillAttr}" stroke="var(--ink)" stroke-width="1.6" stroke-linejoin="round"/>
        </svg>
      </button>`;
  }
  return html;
}

export function renderRatingHistoryHtml(history) {
  if (!history || !history.length) {
    return '<p class="meta-label u-mt-s1">Noch keine Sternbewertungen protokolliert. Wähle oben 1 bis 5 Sterne, um eine Bewertung festzuhalten.</p>';
  }
  return `
    <ol class="rating-history-list">
      ${history.map((entry, idx) => {
        const prev = history[idx + 1];
        let deltaHtml = '';
        if (prev && entry.rating != null && prev.rating != null && entry.rating !== prev.rating) {
          const diff = (entry.rating - prev.rating) / 2;
          const sign = diff > 0 ? '+' : '−';
          const cls = diff > 0 ? 'rh-delta--up' : 'rh-delta--down';
          deltaHtml = `<span class="rh-delta ${cls}">${sign}${Math.abs(diff).toFixed(1).replace('.', ',')} ★</span>`;
        }
        return `
          <li class="rating-history-item">
            <span class="meta-label">${esc(fmtDateTimeDe(entry.changed_at))}</span>
            <span class="rating-history-val">
              ${entry.rating != null ? `<strong>${fmtStars(entry.rating)}</strong>` : '<span class="meta-label">Bewertung entfernt</span>'}
              ${deltaHtml}
            </span>
          </li>`;
      }).join('')}
    </ol>`;
}

export function renderMetaResultCard(c, idx, actionLabel, showOwned = true, showQuickRead = false) {
  const thumb = c.cover_url
    ? `<img class="result-thumb" src="${api.proxyCoverUrl(c.cover_url)}" alt="${esc(c.title)}" loading="lazy" width="64" height="96" />`
    : '<div class="result-thumb"></div>';
  const bits = [
    c.source,
    (c.authors || []).join(', '),
    c.published_date,
    c.page_count ? `${c.page_count} Seiten` : null,
    c.isbn13,
  ].filter(Boolean).join(', ');

  return `
    <div class="result-card">
      ${thumb}
      <div class="result-info">
        <div class="result-title">
          ${esc(c.title)}
          ${showOwned && c.existing_book_id ? ' <span class="badge badge--read">Bereits vorhanden</span>' : ''}
        </div>
        <div class="result-meta">${esc(bits)}</div>
        ${c.genres?.length ? `<div class="result-meta">Genres: ${esc(c.genres.join(', '))}</div>` : ''}
      </div>
      <div class="result-actions u-flex u-gap-s2 u-wrap">
        ${showOwned && c.existing_book_id ? `<a href="#/book/${esc(c.existing_book_id)}" class="btn btn--outline btn--sm" data-close-modal>Öffnen</a>` : ''}
        ${showQuickRead ? `<button type="button" class="btn btn--outline btn--sm" data-mwish="${idx}" title="Buch direkt auf die Wunschliste setzen">+ Wunschliste</button>` : ''}
        ${showQuickRead ? `<button type="button" class="btn btn--outline btn--sm" data-mread="${idx}" title="Buch direkt als gelesen eintragen"><span aria-hidden="true">✓</span> Gelesen</button>` : ''}
        <button type="button" class="btn btn--outline btn--sm" data-midx="${idx}" title="${esc(actionLabel === 'Übernehmen' ? 'Metadaten dieses Treffers übernehmen' : 'Buch zur Bibliothek hinzufügen')}">${esc(actionLabel)}</button>
      </div>
    </div>`;
}

export function renderBookFormHtml(b = {}, submitLabel = 'Buch anlegen', isNew = false) {
  const defaultAdded = (b.added_at || b.created_at || todayIso()).slice(0, 10);
  return `
    <form id="book-meta-form">
      <div class="form-grid u-mb-s3">
        <div class="field"><label for="bf-title">Titel *</label><input id="bf-title" name="title" class="input" value="${esc(b.title || '')}" required /></div>
        <div class="field"><label for="bf-sub">Untertitel</label><input id="bf-sub" name="subtitle" class="input" value="${esc(b.subtitle || '')}" /></div>
        <div class="field"><label for="bf-authors">Autoren (kommagetrennt)</label><input id="bf-authors" name="authors" class="input" value="${esc((b.authors || []).join(', '))}" /></div>
        <div class="field"><label for="bf-genres">Genres (kommagetrennt)</label><input id="bf-genres" name="genres" class="input" value="${esc((b.genres || []).join(', '))}" placeholder="z. B. Sci-Fi, Sachbuch" /></div>
        <div class="field"><label for="bf-pages">Seitenzahl</label><input id="bf-pages" name="page_count" type="number" min="0" max="100000" class="input" value="${esc(b.page_count ?? '')}" /></div>
        <div class="field"><label for="bf-isbn">ISBN-10 / ISBN-13</label><input id="bf-isbn" name="isbn13" class="input" value="${esc(b.isbn13 || b.isbn10 || '')}" /></div>
        <div class="field"><label for="bf-pub">Verlag</label><input id="bf-pub" name="publisher" class="input" value="${esc(b.publisher || '')}" /></div>
        <div class="field"><label for="bf-date">Erscheinungsjahr / -datum</label><input id="bf-date" name="published_date" class="input" value="${esc(b.published_date || '')}" placeholder="2024" /></div>
        <div class="field"><label for="bf-added">Hinzugefügt am</label><input id="bf-added" name="added_at" type="date" class="input" value="${esc(defaultAdded)}" /></div>
        <div class="field"><label for="bf-lang">Sprache (z. B. de, en)</label><input id="bf-lang" name="language" class="input" value="${esc(b.language || '')}" /></div>
        <div class="field"><label for="bf-series">Reihe</label><input id="bf-series" name="series" class="input" value="${esc(b.series || '')}" /></div>
        <div class="field"><label for="bf-sidx">Band-Nr.</label><input id="bf-sidx" name="series_index" type="number" step="0.5" class="input" value="${esc(b.series_index ?? '')}" /></div>
        ${isNew ? `
          <div class="field">
            <label for="bf-ownership">Besitzart</label>
            <select id="bf-ownership" name="ownership" class="select u-w-full">
              <option value="none">Ohne Angabe</option>
              <option value="physical">Physisch (Buch im Regal)</option>
              <option value="digital">Digital (E-Book)</option>
              <option value="both">Physisch &amp; Digital</option>
              <option value="library">Bücherei (Geliehen)</option>
            </select>
          </div>
        ` : ''}
      </div>
      ${isNew ? `
        <label class="checkbox-row u-mb-s2">
          <input type="checkbox" id="bf-wishlist" name="add_to_wishlist" value="1" />
          <span>Direkt auf meine Standard-Wunschliste setzen</span>
        </label>
      ` : ''}
      <div class="field u-mb-s3">
        <label for="bf-desc">Beschreibung</label>
        <textarea id="bf-desc" name="description" class="textarea">${esc(b.description || '')}</textarea>
      </div>
      <div class="form-actions">
        <button type="submit" class="btn btn--primary" title="${esc(submitLabel)}">${esc(submitLabel)}</button>
      </div>
    </form>`;
}

export function readBookForm(form) {
  const fd = new FormData(form);
  const splitList = (key) => String(fd.get(key) || '').split(',').map((s) => s.trim()).filter(Boolean);
  const pagesRaw = String(fd.get('page_count') || '').trim();
  const sidxRaw = String(fd.get('series_index') || '').trim();
  const ownership = fd.has('ownership') ? String(fd.get('ownership') || 'none') : undefined;
  return {
    title: String(fd.get('title') || ''),
    subtitle: String(fd.get('subtitle') || '') || null,
    authors: splitList('authors'),
    genres: splitList('genres'),
    page_count: pagesRaw ? Number(pagesRaw) : null,
    page_count_source: pagesRaw ? 'manual' : null,
    isbn13: String(fd.get('isbn13') || '') || null,
    publisher: String(fd.get('publisher') || '') || null,
    published_date: String(fd.get('published_date') || '') || null,
    added_at: String(fd.get('added_at') || '').trim() || null,
    language: String(fd.get('language') || '') || null,
    series: String(fd.get('series') || '') || null,
    series_index: sidxRaw ? Number(sidxRaw) : null,
    description: String(fd.get('description') || '') || null,
    ...(ownership !== undefined ? { ownership } : {}),
    ...(form.querySelector('#bf-wishlist') ? { add_to_wishlist: form.querySelector('#bf-wishlist').checked } : {}),
  };
}
