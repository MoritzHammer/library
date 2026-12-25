// Gemeinsam lesen (Lesekreis): Runden mit Buch, Zieldatum, Fortschritt der Mitglieder und
// Kommentaren mit Spoilerschutz. Der Spoilerschutz sitzt auf dem Server; dieses Modul
// zeigt nur an, was die Antwort enthält.

import { html, render } from '/kit/js/dom.js';
import { api } from './api.js';
import { formatDate } from './dates.js';
import { $, closeModal, confirmDialog, openModal } from './ui.js';

// Aufgedeckte Kommentare (nur für diese Sitzung, nicht gespeichert): commentId -> Text.
const revealed = new Map();

function userLabel(displayName, username) {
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

function stateLabel(state, status) {
  if (status === 'ended') return 'Beendet';
  switch (state) {
    case 'owner': return 'Du leitest';
    case 'accepted': return 'Du machst mit';
    default: return 'Eingeladen';
  }
}

function memberBarsHtml(members, { compact = false } = {}) {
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

function readCardHtml(item) {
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

/** Tab-Inhalt „Gemeinsam lesen“ auf der Lesekreis-Seite. */
export function readsListHtml(items) {
  const head = html`
    <div class="read-toolbar">
      <p class="meta-label">Lest ein Buch gemeinsam und seht, wer wo steht.</p>
      <button type="button" class="btn btn--primary btn--sm circle-touch-btn" id="read-new" title="Eine neue Runde mit Buch und Zieldatum anlegen">Neue Runde</button>
    </div>`;
  if (!items?.length) {
    return html`${head}
      <div class="state-box">
        <h2 class="serif-heading">Noch keine gemeinsame Runde</h2>
        <p class="meta-label">Lege eine Runde an und lade Leute aus dem Lesekreis ein.</p>
      </div>`;
  }
  return html`${head}<div class="read-grid">${items.map(readCardHtml)}</div>`;
}

/** Bindet den Knopf „Neue Runde“ im Tab. `onCreated` läuft nach dem Anlegen. */
export function bindReadsList(root, { toast, onCreated }) {
  $('#read-new', root)?.addEventListener('click', () => {
    openCreateReadDialog({ toast, onCreated });
  });
}

// ─── FORMULAR ───

function roundFormHtml(v = {}, { withBook = false, bookOptions = [], fromBook = false } = {}) {
  const authors = Array.isArray(v.authors) ? v.authors.join(', ') : (v.authors || '');
  const bookFields = fromBook ? html`<p class="meta-label">Titel, Autor, ISBN und Seiten kommen aus diesem Buch.</p>` : html`
      <div class="field">
        <label for="read-title">Titel</label>
        <input id="read-title" class="input" type="text" maxlength="300" required value="${v.title || ''}" />
      </div>
      <div class="field">
        <label for="read-authors">Autor</label>
        <input id="read-authors" class="input" type="text" maxlength="300" placeholder="Mehrere mit Komma trennen" value="${authors}" />
      </div>
      <div class="form-grid">
        <div class="field">
          <label for="read-isbn">ISBN (optional)</label>
          <input id="read-isbn" class="input" type="text" maxlength="20" value="${v.isbn13 || ''}" />
        </div>
        <div class="field">
          <label for="read-pages">Seiten (optional)</label>
          <input id="read-pages" class="input" type="number" min="0" max="100000" inputmode="numeric" value="${v.page_count ?? ''}" />
        </div>
      </div>`;
  const bookField = withBook ? html`
    <div class="field">
      <label for="read-book">Buch aus deiner Bibliothek</label>
      <select id="read-book" class="input">
        <option value="">Kein Buch, Titel von Hand eingeben</option>
        ${bookOptions.map((b) => html`<option value="${b.id}"${v.book_id === b.id ? ' selected' : ''}>${b.title}${(b.authors || []).length ? ` · ${b.authors.join(', ')}` : ''}</option>`)}
      </select>
    </div>` : '';
  return html`
    <form id="read-form" novalidate>
      ${bookField}
      ${bookFields}
      <div class="field">
        <label for="read-target">Zieldatum (optional)</label>
        <input id="read-target" class="input" type="date" value="${v.target_date || ''}" />
      </div>
      <div class="field">
        <label for="read-note">Notiz (optional)</label>
        <textarea id="read-note" class="input" rows="3" maxlength="2000">${v.note || ''}</textarea>
      </div>
      <p class="form-error" id="read-error" role="alert" hidden></p>
      <div class="form-actions">
        <button type="button" class="btn btn--outline" id="read-cancel">Abbrechen</button>
        <button type="submit" class="btn btn--primary" id="read-save">${v.submit || 'Runde anlegen'}</button>
      </div>
    </form>`;
}

function readFormValues(root) {
  const title = $('#read-title', root)?.value.trim() || '';
  const authors = ($('#read-authors', root)?.value || '').split(',').map((s) => s.trim()).filter(Boolean);
  const pagesRaw = ($('#read-pages', root)?.value || '').trim();
  return {
    title,
    authors,
    isbn13: $('#read-isbn', root)?.value.trim() || null,
    page_count: pagesRaw === '' ? null : Number(pagesRaw),
    target_date: $('#read-target', root).value || null,
    note: $('#read-note', root).value.trim() || null,
  };
}

function showFormError(root, msg) {
  const el = $('#read-error', root);
  el.textContent = msg;
  el.hidden = false;
}

async function ownBooksForPicker() {
  try {
    const books = await api.listBooks({ scope: 'mine' });
    return Array.isArray(books) ? books.filter((b) => b && b.id && b.title).slice(0, 300) : [];
  } catch {
    return [];
  }
}

/** Anlegen-Dialog. Mit `bookId` entsteht die Runde als Kopie dieses Buchs. */
export async function openCreateReadDialog({ bookId = null, toast, onCreated } = {}) {
  const books = bookId ? [] : await ownBooksForPicker();
  openModal('Gemeinsam lesen', (body) => {
    render(body, html`${roundFormHtml({ submit: 'Runde anlegen' }, { withBook: !bookId, bookOptions: books, fromBook: Boolean(bookId) })}`);
    const form = $('#read-form', body);
    const bookSel = $('#read-book', body);
    if (bookSel) {
      bookSel.addEventListener('change', () => {
        const picked = books.find((b) => b.id === bookSel.value);
        if (picked) {
          $('#read-title', body).value = picked.title || '';
          $('#read-authors', body).value = (picked.authors || []).join(', ');
          $('#read-isbn', body).value = picked.isbn13 || '';
          $('#read-pages', body).value = picked.page_count ?? '';
        }
      });
    }
    $('#read-cancel', body).addEventListener('click', () => closeModal());
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const values = readFormValues(body);
      const selectedBook = bookSel ? bookSel.value : bookId;
      if (!selectedBook && !values.title) {
        showFormError(body, 'Bitte gib einen Titel an.');
        $('#read-title', body)?.focus();
        return;
      }
      const payload = selectedBook
        ? { book_id: selectedBook, target_date: values.target_date, note: values.note }
        : values;
      $('#read-save', body).disabled = true;
      try {
        const created = await api.circleReadCreate(payload);
        closeModal();
        toast?.('Runde angelegt. Lade jetzt Leute ein.', 'ok');
        if (typeof onCreated === 'function') onCreated(created);
        else location.hash = `#/circle/reads/${created.round.id}`;
      } catch (err) {
        $('#read-save', body).disabled = false;
        showFormError(body, err.message || 'Die Runde konnte nicht angelegt werden.');
      }
    });
    $('#read-title', body)?.focus();
  }, { wide: true });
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

function commentsHtml(detail, canWrite) {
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

function invitedHtml(detail) {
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

function detailMetaHtml(detail) {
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

function progressPanelHtml(detail) {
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

/** Füllt das Buch-Auswahlfeld mit passenden eigenen Büchern. */
async function fillSuggestions(root, detail) {
  const sel = $('#read-progress-book', root);
  if (!sel) return;
  let list = [];
  try {
    list = await api.circleReadSuggestions(detail.round.id);
  } catch {
    list = [];
  }
  const current = detail.viewer.my_book_id;
  const options = [html`<option value="">Ohne Buch (Prozent von Hand)</option>`];
  for (const b of list) {
    options.push(html`<option value="${b.id}"${b.id === current ? ' selected' : ''}>${b.title}${b.authors?.length ? ` · ${b.authors.join(', ')}` : ''}</option>`);
  }
  if (current && !list.some((b) => b.id === current)) {
    options.push(html`<option value="${current}" selected>Verknüpftes Buch</option>`);
  }
  render(sel, html`${options}`);
  if (!list.length && !current) {
    $('#read-progress-hint', root).textContent = 'Kein passendes Buch in deiner Bibliothek gefunden. Trage den Prozentwert von Hand ein.';
  }
  sel.addEventListener('change', () => {
    $('#read-progress-pct', root).disabled = Boolean(sel.value);
    $('#read-progress-hint', root).textContent = sel.value
      ? 'Der Prozentwert folgt deinem Lesestand in diesem Buch.'
      : 'Ohne Buch: trage den Prozentwert von Hand ein.';
  });
}

function ownerPanelHtml(detail, candidates) {
  const r = detail.round;
  const active = r.status === 'active';
  const invitable = candidates.filter((c) => !detail.members.some((m) => m.user_id === c.user_id));
  return html`
    <section class="read-section read-owner" aria-labelledby="read-owner-title">
      <h2 class="shelf-title" id="read-owner-title">Ersteller</h2>
      ${active ? html`
        <div class="read-actions">
          <button type="button" class="btn btn--outline btn--sm" id="read-edit" title="Titel, Zieldatum und Notiz ändern">Bearbeiten</button>
          <button type="button" class="btn btn--outline btn--sm" id="read-end" title="Runde beenden. Danach ist sie nur noch lesbar">Runde beenden</button>
        </div>
        <h3 class="read-sub">Einladen</h3>
        ${invitable.length ? html`<ul class="read-invite-list">${invitable.map((c) => html`
          <li class="read-invite-row">
            <span>${userLabel(c.display_name, c.username)}</span>
            <button type="button" class="btn btn--outline btn--sm" data-read-invite="${c.user_id}" title="Einladung an ${userLabel(c.display_name, c.username)} senden">Einladen</button>
          </li>`)}</ul>`
          : html`<p class="meta-label">Im Lesekreis gibt es gerade niemanden, den du einladen kannst.</p>`}
      ` : ''}
      <button type="button" class="btn btn--danger btn--sm" id="read-delete" title="Runde und alle Kommentare löschen">Runde löschen</button>
    </section>`;
}

function editFormHtml(r) {
  return roundFormHtml({ ...r, submit: 'Speichern' }, { withBook: false });
}

function renderPage(viewRoot, detail, ctx) {
  const r = detail.round;
  const owner = userLabel(r.owner_display_name, r.owner_username);
  const canWrite = detail.viewer.can_write;
  const isInvited = detail.viewer.state === 'invited';
  const ended = r.status !== 'active';
  render(viewRoot, html`
    <div class="page-head">
      <div>
        <a class="meta-label read-back" href="#/circle" title="Zurück zum Lesekreis"><span aria-hidden="true">←</span> Lesekreis</a>
        <h1 class="section-title">${r.title}</h1>
        <span class="meta-label">Von ${owner} · ${stateLabel(detail.viewer.state, r.status)}</span>
      </div>
    </div>
    ${ended ? html`<div class="alert-box read-ended" role="status"><strong>Beendet</strong><span>Diese Runde ist beendet und nur noch lesbar.</span></div>` : ''}
    ${isInvited ? invitedHtml(detail) : html`
      <div class="read-layout">
        <div class="read-main">
          ${detailMetaHtml(detail)}
          <section class="read-section" aria-labelledby="read-members-title">
            <h2 class="shelf-title" id="read-members-title">Fortschritt</h2>
            ${memberBarsHtml(detail.members) || html`<p class="meta-label">Noch niemand macht mit.</p>`}
          </section>
          ${commentsHtml(detail, canWrite)}
        </div>
        <aside class="read-side">
          ${canWrite ? progressPanelHtml(detail) : ''}
          ${detail.viewer.state === 'owner' ? html`<div id="read-owner-box"></div>` : ''}
          ${detail.viewer.state !== 'owner' && canWrite ? html`
            <button type="button" class="btn btn--outline btn--sm" id="read-leave" title="Runde verlassen. Dein Fortschritt wird sofort entfernt">Runde verlassen</button>` : ''}
        </aside>
      </div>`}
    `);
  ctx.afterPaint(detail);
}

/** Detailansicht `#/circle/reads/{id}`. Liefert die Aufräumfunktion für den Router. */
export async function renderReadDetail(viewRoot, readId, { toast } = {}) {
  let disposed = false;
  const state = { detail: null, candidates: [] };
  render(viewRoot, html`<div class="state-box"><p class="meta-label">Lade Runde …</p></div>`);

  async function load() {
    try {
      state.detail = await api.circleRead(readId);
    } catch (err) {
      if (disposed) return;
      const notFound = err?.status === 404;
      render(viewRoot, html`
        <div class="page-head"><div>
          <a class="meta-label read-back" href="#/circle"><span aria-hidden="true">←</span> Lesekreis</a>
          <h1 class="section-title">Gemeinsam lesen</h1>
        </div></div>
        <div class="alert-box" role="alert"><strong>${notFound ? 'Diese Runde gibt es nicht' : 'Die Runde konnte nicht geladen werden'}</strong>
        <span>${notFound ? 'Sie existiert nicht mehr oder du hast keinen Zugriff.' : (err?.message || 'Bitte versuche es später erneut.')}</span></div>`);
      return;
    }
    if (state.detail.viewer.state === 'owner') {
      try {
        const list = await api.circleMembers();
        state.candidates = Array.isArray(list) ? list : [];
      } catch {
        state.candidates = [];
      }
    }
    if (!disposed) paint();
  }

  const ctx = {
    afterPaint(detail) {
      if (detail.viewer.state !== 'invited' && detail.viewer.can_write) {
        fillSuggestions(viewRoot, detail);
      }
      if (detail.viewer.state === 'owner') {
        render($('#read-owner-box', viewRoot), html`${ownerPanelHtml(detail, state.candidates)}`);
      }
      bind(detail);
    },
  };

  function paint() {
    if (disposed || !state.detail) return;
    // Ein angefangener Kommentar überlebt das Neuladen der Runde (Einladung, Fortschritt, Löschen).
    const old = $('#read-comment-body', viewRoot);
    const draft = old?.value ? { text: old.value, pct: $('#read-comment-pct', viewRoot)?.value, focus: document.activeElement === old } : null;
    renderPage(viewRoot, state.detail, ctx);
    const next = $('#read-comment-body', viewRoot);
    if (!draft || !next) return;
    next.value = draft.text;
    if (draft.pct) $('#read-comment-pct', viewRoot).value = draft.pct;
    if (draft.focus) next.focus();
  }

  // Führt eine Aktion aus. Danach neu laden oder, bei `leave`, zum Lesekreis wechseln.
  async function act(fn, okMsg, { leave = false } = {}) {
    try {
      await fn();
      if (okMsg) toast?.(okMsg, 'ok');
      if (leave) location.hash = '#/circle';
      else await load();
    } catch (err) {
      toast?.(err.message || 'Das hat nicht geklappt.', 'error');
    }
  }

  function bind(detail) {
    const r = detail.round;
    // Einladung annehmen (mit klarem Hinweis zum Fortschritt)
    $('#read-accept', viewRoot)?.addEventListener('click', () => {
      openModal('Runde beitreten', (body) => {
        render(body, html`
          <form id="read-accept-form" novalidate>
            <p class="read-consent"><strong>Dein Fortschritt in diesem Buch wird in der Runde gezeigt.</strong> Nur der Prozentwert, keine Notizen, Bewertungen oder Dateien.</p>
            <div class="field">
              <label for="read-accept-pct">Dein Fortschritt in Prozent</label>
              <input id="read-accept-pct" class="input read-pct-input" type="number" min="0" max="100" inputmode="numeric" value="0" />
            </div>
            <div class="form-actions">
              <button type="button" class="btn btn--outline" id="read-accept-cancel">Abbrechen</button>
              <button type="submit" class="btn btn--primary">Beitreten und Fortschritt zeigen</button>
            </div>
          </form>`);
        $('#read-accept-cancel', body).addEventListener('click', () => closeModal());
        $('#read-accept-form', body).addEventListener('submit', async (e) => {
          e.preventDefault();
          const pct = Number($('#read-accept-pct', body).value);
          try {
            await api.circleReadAccept(readId, { progress_percent: pct });
            closeModal();
            toast?.('Du machst jetzt mit.', 'ok');
            await load();
          } catch (err) {
            toast?.(err.message, 'error');
          }
        });
      });
    });
    $('#read-decline', viewRoot)?.addEventListener('click', async () => {
      const ok = await confirmDialog({
        title: 'Einladung ablehnen',
        message: 'Möchtest du diese Einladung wirklich ablehnen?',
        confirmLabel: 'Einladung ablehnen',
        danger: true,
      });
      if (!ok) return;
      act(() => api.circleReadLeave(readId), 'Einladung abgelehnt.', { leave: true });
    });

    // Eigener Fortschritt
    $('#read-progress-form', viewRoot)?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const sel = $('#read-progress-book', viewRoot);
      const bookId = sel && sel.value ? sel.value : null;
      const pctEl = $('#read-progress-pct', viewRoot);
      const err = $('#read-progress-error', viewRoot);
      err.hidden = true;
      const pct = Number(pctEl.value);
      if (!bookId && (pctEl.value === '' || !Number.isFinite(pct) || pct < 0 || pct > 100)) {
        err.textContent = 'Bitte gib einen Wert zwischen 0 und 100 an.';
        err.hidden = false;
        return;
      }
      // Mit Buch: Prozent kommt aus dem Lesestand. Ohne Buch: Wert von Hand.
      const payload = bookId ? { book_id: bookId, progress_percent: null } : { book_id: null, progress_percent: pct };
      await act(() => api.circleReadProgress(readId, payload), 'Fortschritt gespeichert.');
    });

    $('#read-leave', viewRoot)?.addEventListener('click', async () => {
      const ok = await confirmDialog({
        title: 'Runde verlassen',
        message: 'Dein Fortschritt wird sofort entfernt.',
        confirmLabel: 'Runde verlassen',
        danger: true,
      });
      if (!ok) return;
      act(() => api.circleReadLeave(readId), 'Du hast die Runde verlassen.', { leave: true });
    });

    // Kommentare
    $('#read-comment-form', viewRoot)?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const bodyEl = $('#read-comment-body', viewRoot);
      const pctEl = $('#read-comment-pct', viewRoot);
      const errEl = $('#read-comment-error', viewRoot);
      errEl.hidden = true;
      const text = bodyEl.value.trim();
      if (!text) {
        errEl.textContent = 'Der Kommentar ist leer.';
        errEl.hidden = false;
        bodyEl.focus();
        return;
      }
      if (text.length > 2000) {
        errEl.textContent = 'Der Kommentar ist zu lang (höchstens 2000 Zeichen).';
        errEl.hidden = false;
        return;
      }
      const pct = Number(pctEl.value);
      if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
        errEl.textContent = 'Bitte gib einen Wert zwischen 0 und 100 an.';
        errEl.hidden = false;
        return;
      }
      $('#read-comment-send', viewRoot).disabled = true;
      try {
        await api.circleReadComment(readId, { body: text, progress_percent: Math.round(pct) });
        toast?.('Kommentar gespeichert.', 'ok');
        bodyEl.value = '';
        await load();
      } catch (err) {
        $('#read-comment-send', viewRoot).disabled = false;
        errEl.textContent = err.message;
        errEl.hidden = false;
      }
    });

    viewRoot.querySelectorAll('[data-read-reveal]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const cid = Number(btn.dataset.readReveal);
        btn.disabled = true;
        try {
          const c = await api.circleReadReveal(readId, cid);
          if (c && c.body != null) revealed.set(cid, c.body);
          paint();
        } catch (err) {
          btn.disabled = false;
          toast?.(err.message, 'error');
        }
      });
    });

    viewRoot.querySelectorAll('[data-read-comment-del]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const ok = await confirmDialog({
          title: 'Kommentar löschen',
          message: 'Diesen Kommentar dauerhaft entfernen?',
          confirmLabel: 'Kommentar löschen',
          danger: true,
        });
        if (!ok) return;
        const cid = Number(btn.dataset.readCommentDel);
        revealed.delete(cid);
        act(() => api.circleReadCommentDelete(readId, cid), 'Kommentar gelöscht.');
      });
    });

    // Ersteller
    $('#read-edit', viewRoot)?.addEventListener('click', () => {
      openModal('Runde bearbeiten', (body) => {
        render(body, html`${editFormHtml(r)}`);
        $('#read-cancel', body).addEventListener('click', () => closeModal());
        $('#read-form', body).addEventListener('submit', async (e) => {
          e.preventDefault();
          const v = readFormValues(body);
          if (!v.title) {
            showFormError(body, 'Bitte gib einen Titel an.');
            return;
          }
          try {
            closeModal();
            await api.circleReadUpdate(readId, v);
            toast?.('Runde gespeichert.', 'ok');
            await load();
          } catch (err) {
            toast?.(err.message, 'error');
          }
        });
      });
    });
    $('#read-end', viewRoot)?.addEventListener('click', async () => {
      const ok = await confirmDialog({
        title: 'Runde beenden',
        message: 'Danach kann niemand mehr kommentieren oder einladen.',
        confirmLabel: 'Runde beenden',
        danger: true,
      });
      if (!ok) return;
      act(() => api.circleReadEnd(readId), 'Runde beendet.');
    });
    $('#read-delete', viewRoot)?.addEventListener('click', async () => {
      const ok = await confirmDialog({
        title: 'Runde löschen',
        message: 'Die Runde wird endgültig gelöscht. Alle Kommentare gehen verloren.',
        confirmLabel: 'Runde löschen',
        danger: true,
      });
      if (!ok) return;
      act(() => api.circleReadDelete(readId), 'Runde gelöscht.', { leave: true });
    });
    viewRoot.querySelectorAll('[data-read-invite]').forEach((btn) => {
      btn.addEventListener('click', () => {
        btn.disabled = true;
        act(() => api.circleReadInvite(readId, Number(btn.dataset.readInvite)), 'Einladung gesendet.');
      });
    });
  }

  await load();
  return () => {
    disposed = true;
  };
}

/** Einstieg auf der Buchseite. Zeigt nur etwas, wenn es andere Nutzer im Kreis gibt. */
export async function mountBookReadEntry(box, book, { toast, isMounted = () => true } = {}) {
  if (!box) return;
  let members = [];
  try {
    members = await api.circleMembers();
  } catch {
    return;
  }
  if (!isMounted() || !Array.isArray(members) || !members.length) return;
  box.hidden = false;
  render(box, html`
    <button type="button" class="btn btn--outline btn--sm circle-touch-btn" id="book-read-together" title="Eine gemeinsame Runde mit diesem Buch starten">Gemeinsam lesen …</button>`);
  $('#book-read-together', box)?.addEventListener('click', () => {
    openCreateReadDialog({
      bookId: book.id,
      toast,
      onCreated: (created) => { location.hash = `#/circle/reads/${created.round.id}`; },
    });
  });
}
