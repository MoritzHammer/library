// Gemeinsam lesen: Bausteine der Listen- und Detailseite.
import { html } from '/kit/js/dom.js';
import { api } from './api.js';
import { formatDate } from './dates.js';

// Aufgedeckte Kommentare (nur für diese Sitzung, nicht gespeichert): commentId -> Text.
export const revealed = new Map();

export function userLabel(displayName, username) {
  return (displayName && displayName.trim()) ? displayName.trim() : (username || 'Nutzer');
}

function todayIso() {
  const d = new Date();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}

/** Ganze Tage von heute bis zum Zieldatum (negativ, wenn vorbei). */
function daysUntil(ymd) {
  if (!ymd) return null;
  const [y, m, d] = ymd.split('-').map(Number);
  const target = Date.UTC(y, m - 1, d);
  const [ty, tm, td] = todayIso().split('-').map(Number);
  const today = Date.UTC(ty, tm - 1, td);
  return Math.round((target - today) / 86400000);
}

function targetText(ymd) {
  const days = daysUntil(ymd);
  if (days === null) return '';
  if (days < 0) return 'Zieldatum ist vorbei';
  if (days === 0) return 'Ziel ist heute';
  if (days === 1) return 'noch 1 Tag';
  return `noch ${days} Tage`;
}

/** Nötige Seiten pro Tag bis zum Ziel. Nur mit bekannter Seitenzahl und offenem Ziel. */
function pagesPerDayText(pageCount, progress, ymd) {
  const days = daysUntil(ymd);
  if (!pageCount || days === null || days < 1 || progress === null || progress === undefined) return '';
  const remaining = Math.max(0, Math.round(pageCount * (100 - progress) / 100));
  if (remaining === 0) return '';
  return `etwa ${Math.ceil(remaining / days)} Seiten pro Tag`;
}

export function stateLabel(state, status) {
  if (status === 'ended') return 'Beendet';
  switch (state) {
    case 'owner': return 'Du leitest';
    case 'accepted': return 'Du machst mit';
    default: return 'Eingeladen';
  }
}

export function memberBarsHtml(members, { compact = false } = {}) {
  if (!members?.length) return '';
  return html`
    <ul class="read-members${compact ? ' read-members--compact' : ''}" aria-label="Fortschritt der Mitglieder">
      ${members.map((m) => {
        const name = userLabel(m.display_name, m.username);
        const pct = Math.max(0, Math.min(100, Number(m.progress_percent) || 0));
        return html`
          <li class="read-member">
            <div class="read-member-head">
              <span>${name}${m.is_me ? ' (du)' : ''}${m.is_owner ? ' (Ersteller)' : ''}</span>
              <span class="read-member-pct">${pct} %${m.finished ? ', fertig' : ''}</span>
            </div>
            <div class="read-bar" role="img" aria-label="${name}: ${pct} Prozent gelesen">
              <div class="read-bar-fill${m.finished ? ' read-bar-fill--done' : ''}" data-vars="--value:${pct}%"></div>
            </div>
          </li>`;
      })}
    </ul>`;
}

export function readCardHtml(item) {
  const authors = Array.isArray(item.authors) ? item.authors : [];
  const owner = userLabel(item.owner_display_name, item.owner_username);
  const hasCover = item.my_book_id && item.my_book_has_cover;
  const cover = hasCover
    ? html`<img class="read-cover" src="${api.circleCoverUrl(item.my_book_id, item.my_book_cover_version, true)}" alt="" loading="lazy" width="56" height="84" />`
    : html`<div class="read-cover read-cover--empty" aria-hidden="true">${(item.title || '?').slice(0, 1).toUpperCase()}</div>`;
  const invited = item.my_state === 'invited';
  const pace = invited ? '' : pagesPerDayText(item.page_count, item.my_progress_percent, item.target_date);
  const target = item.target_date
    ? html`<span class="read-target">Ziel ${formatDate(item.target_date, '')}${targetText(item.target_date) ? `, ${targetText(item.target_date)}` : ''}</span>`
    : '';
  return html`
    <a class="read-card" href="#/circle/reads/${item.id}" aria-label="${item.title}, ${stateLabel(item.my_state, item.status)}">
      <div class="read-card-top">
        ${cover}
        <div class="read-card-body">
          <div class="read-card-tags">
            <span class="chip-meta${item.my_state === 'invited' ? ' read-chip--invite' : ''}">${stateLabel(item.my_state, item.status)}</span>
          </div>
          <h3 class="circle-book-title">${item.title}</h3>
          ${authors.length ? html`<p class="meta-label">${authors.join(', ')}</p>` : ''}
          <p class="meta-label">Von ${owner}</p>
          ${target}
          ${pace ? html`<p class="meta-label">${pace}</p>` : ''}
        </div>
      </div>
      ${invited ? html`<p class="read-card-hint">Nimm die Einladung an, um den Fortschritt zu sehen.</p>` : memberBarsHtml(item.members, { compact: true })}
    </a>`;
}

// ─── DETAIL ───

function commentHtml(c, viewerIsOwner) {
  const name = userLabel(c.display_name, c.username);
  const time = c.created_at ? formatDate(c.created_at.slice(0, 10), '') : '';
  const open = revealed.get(c.id);
  const body = c.body ?? open;
  const del = c.can_delete
    ? html`<button type="button" class="btn btn--danger btn--sm read-comment-del" data-read-comment-del="${c.id}" aria-label="Kommentar löschen" title="Kommentar löschen">${viewerIsOwner && !c.is_own ? 'Entfernen' : 'Löschen'}</button>`
    : '';
  const text = body != null
    ? html`<p class="read-comment-text">${body}</p>`
    : html`<p class="read-comment-hidden meta-label">Kommentar ab ${c.progress_percent} %. Noch verborgen, damit nichts vorab verraten wird.</p>
       <button type="button" class="btn btn--outline btn--sm read-reveal" data-read-reveal="${c.id}" title="Diesen einen Kommentar trotz Spoilerschutz anzeigen">Trotzdem anzeigen</button>`;
  return html`
    <li class="read-comment${c.hidden && body == null ? ' read-comment--hidden' : ''}">
      <div class="read-comment-head">
        <strong>${name}${c.is_own ? ' (du)' : ''}</strong>
        <span class="chip-meta">ab ${c.progress_percent} %</span>
        ${time ? html`<span class="meta-label">${time}</span>` : ''}
      </div>
      ${text}
      ${del ? html`<div class="read-comment-actions">${del}</div>` : ''}
    </li>`;
}

export function commentsHtml(detail, canWrite) {
  const list = detail.comments || [];
  const hiddenCount = list.filter((c) => c.body == null && !revealed.has(c.id)).length;
  const own = detail.viewer.my_progress_percent;
  return html`
    <section class="read-section" aria-labelledby="read-comments-title">
      <h2 class="shelf-title" id="read-comments-title">Kommentare</h2>
      ${hiddenCount ? html`<p class="meta-label">${hiddenCount} ${hiddenCount === 1 ? 'Kommentar liegt' : 'Kommentare liegen'} noch hinter deinem Fortschritt.</p>` : ''}
      ${list.length ? html`<ul class="read-comments">${list.map((c) => commentHtml(c, detail.viewer.state === 'owner'))}</ul>`
        : html`<p class="meta-label">Noch keine Kommentare.</p>`}
      ${canWrite ? html`
        <form id="read-comment-form" class="read-comment-form" novalidate>
          <label for="read-comment-body" class="sr-only">Kommentar</label>
          <textarea id="read-comment-body" class="input" rows="3" maxlength="2000" placeholder="Was denkst du? Kommentare sind nur bis zu deinem Fortschritt sichtbar."></textarea>
          <div class="read-comment-row">
            <label for="read-comment-pct">Bei Prozent</label>
            <input id="read-comment-pct" class="input read-pct-input" type="number" min="0" max="100" inputmode="numeric" value="${own ?? 0}" />
            <button type="submit" class="btn btn--primary" id="read-comment-send">Kommentieren</button>
          </div>
          <p class="form-error" id="read-comment-error" role="alert" hidden></p>
        </form>` : html`<p class="meta-label">Diese Runde ist beendet. Du kannst sie nur noch lesen.</p>`}
    </section>`;
}

export function invitedHtml(detail) {
  const r = detail.round;
  return html`
    <section class="read-section">
      <p class="meta-label">Du bist zu dieser Runde eingeladen.</p>
      <div class="read-actions">
        <button type="button" class="btn btn--primary" id="read-accept">Einladung annehmen</button>
        <button type="button" class="btn btn--outline" id="read-decline">Ablehnen</button>
      </div>
      <p class="meta-label">Eingeladen von ${userLabel(r.owner_display_name, r.owner_username)}</p>
    </section>`;
}

export function detailMetaHtml(detail) {
  const r = detail.round;
  const authors = (r.authors || []).join(', ');
  const my = detail.viewer.my_progress_percent;
  const pace = pagesPerDayText(r.page_count, my, r.target_date);
  return html`
    <dl class="read-meta">
      ${authors ? html`<div><dt>Autor</dt><dd>${authors}</dd></div>` : ''}
      ${r.isbn13 ? html`<div><dt>ISBN</dt><dd>${r.isbn13}</dd></div>` : ''}
      ${r.page_count ? html`<div><dt>Seiten</dt><dd>${r.page_count}</dd></div>` : ''}
      ${r.target_date ? html`<div><dt>Zieldatum</dt><dd>${formatDate(r.target_date, '')}${targetText(r.target_date) ? `, ${targetText(r.target_date)}` : ''}${pace ? `, ${pace}` : ''}</dd></div>` : ''}
    </dl>
    ${r.note ? html`<p class="read-note">${r.note}</p>` : ''}`;
}

export function progressPanelHtml(detail) {
  const my = detail.viewer.my_progress_percent;
  const hasBook = Boolean(detail.viewer.my_book_id);
  return html`
    <section class="read-section" aria-labelledby="read-progress-title">
      <h2 class="shelf-title" id="read-progress-title">Dein Fortschritt</h2>
      <p class="meta-label">Dein Fortschritt in diesem Buch wird in der Runde gezeigt. Nur der Prozentwert, sonst nichts.</p>
      <form id="read-progress-form" class="read-progress-form" novalidate>
        <div class="field">
          <label for="read-progress-book">Buch</label>
          <select id="read-progress-book" class="input"><option value="">Wird geladen …</option></select>
        </div>
        <div class="field">
          <label for="read-progress-pct">Fortschritt in Prozent</label>
          <input id="read-progress-pct" class="input read-pct-input" type="number" min="0" max="100" inputmode="numeric" value="${my ?? 0}"${hasBook ? ' disabled' : ''} />
        </div>
        <p class="meta-label" id="read-progress-hint">${hasBook ? 'Der Prozentwert folgt deinem Lesestand in diesem Buch.' : 'Ohne Buch: trage den Prozentwert von Hand ein.'}</p>
        <button type="submit" class="btn btn--outline" id="read-progress-save">Fortschritt speichern</button>
        <p class="form-error" id="read-progress-error" role="alert" hidden></p>
      </form>
    </section>`;
}
