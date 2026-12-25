// Gemeinsam lesen (Lesekreis): Runden mit Buch, Zieldatum, Fortschritt der Mitglieder und
// Kommentaren mit Spoilerschutz. Der Spoilerschutz sitzt auf dem Server; dieses Modul
// zeigt nur an, was die Antwort enthält.

import { html, render } from '/kit/js/dom.js';
import { api } from './api.js';
import { $, closeModal, confirmDialog, openModal } from './ui.js';
import { openCreateReadDialog, readFormValues, roundFormHtml, showFormError } from './group-read-form.js';
import { commentsHtml, detailMetaHtml, invitedHtml, memberBarsHtml, progressPanelHtml, readCardHtml, revealed, stateLabel, userLabel } from './group-read-parts.js';

export { openCreateReadDialog } from './group-read-form.js';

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
