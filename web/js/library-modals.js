// Ausgelagerte Bibliotheks-Dialoge: Schnellbewertung, Regale, Vorschläge, Autor & Jahresziele.

import { api } from './api.js';
import { todayIso } from './dates.js';
import {
  $,
  closeModal,
  confirmDialog,
  esc,
  fmtDateDe,
  nextStarRating,
  openModal,
  priorityConfig,
  rankAfterStatus,
  renderHalfStars,
  renderPriorityOptions,
  statusLabel,
  toast,
} from './ui.js';
import { refreshSidebar } from './sidebar.js';

export function createLibraryModals({
  state,
  allGenres,
  parseSmartRule,
  matchesSmartRule,
  smartRuleSummary,
  applyReadingStateToBook,
  applyShelvesToBook,
  patchOverviewBookCards,
  updateOverviewHeaderMeta,
  refreshReadingTime,
  refreshLibrary,
  renderOverview,
  runUndoGroup,
  onGoalSaved,
}) {
  // ─── 1-CLICK QUICK-RATE & STATUS POPOVER (ZERO-FRICTION AUTO-SAVE) ───
  function openQuickRateModal(book) {
    openModal(book.title, (body) => {
      let draftStatus = book.status || 'unread';
      let draftOwnership = book.ownership || 'none';
      let draftRating = book.rating || null;
      let draftPrivate = Boolean(book.is_private);
      let draftWishlistRank = book.wishlist_rank || null;
      let assignedShelves = new Set(book.shelf_ids || []);
      const wlId = state.me?.wishlist_shelf_id;
      const todayStr = todayIso();

      body.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;">
          <span class="meta-label">${esc((book.authors || []).join(', ') || 'Unbekannter Autor')}</span>
          <span class="meta-label" id="qr-save-status">Änderungen speichern sofort</span>
        </div>

        <fieldset class="field-group">
          <legend class="field-legend">Status</legend>
          <div class="seg-group" id="qr-status" role="group" aria-label="Lesestatus">
            <button type="button" data-st="unread" aria-pressed="${draftStatus === 'unread'}" title="Status auf Ungelesen setzen">Ungelesen</button>
            <button type="button" data-st="reading" aria-pressed="${draftStatus === 'reading'}" title="Status auf Wird gelesen setzen">Wird gelesen</button>
            <button type="button" data-st="read" aria-pressed="${draftStatus === 'read'}" title="Status auf Gelesen setzen">Gelesen</button>
            <button type="button" data-st="abandoned" aria-pressed="${draftStatus === 'abandoned'}" title="Status auf Abgebrochen setzen">Abgebrochen</button>
          </div>
        </fieldset>

        <fieldset class="field-group">
          <legend class="field-legend">Besitzart</legend>
          <div class="seg-group" id="qr-ownership" role="group" aria-label="Besitzart">
            <button type="button" data-own="none" aria-pressed="${draftOwnership === 'none'}" title="Ohne Besitzangabe">Ohne</button>
            <button type="button" data-own="physical" aria-pressed="${draftOwnership === 'physical'}" title="Physisch im Besitz">Physisch</button>
            <button type="button" data-own="digital" aria-pressed="${draftOwnership === 'digital'}" title="Digital im Besitz">Digital</button>
            <button type="button" data-own="both" aria-pressed="${draftOwnership === 'both'}" title="Physisch und digital im Besitz">Beides</button>
            <button type="button" data-own="library" aria-pressed="${draftOwnership === 'library'}" title="Aus der Bücherei geliehen">Bücherei</button>
          </div>
        </fieldset>

        <fieldset class="field-group">
          <legend class="field-legend">Bewertung (1 bis 5 Sterne, 0,5-Schritte)</legend>
          <div class="rating-control">
            <div class="star-picker" id="qr-stars">${renderHalfStars(draftRating || 0)}</div>
            <div class="star-stepper">
              <button type="button" class="star-step-btn" id="qr-minus" aria-label="Halben Stern weniger" title="Halben Stern abziehen">−0,5</button>
              <button type="button" class="star-step-btn" id="qr-plus" aria-label="Halben Stern mehr" title="Halben Stern hinzufügen">+0,5</button>
            </div>
            <span class="rating-value" id="qr-readout">${draftRating ? fmtStars(draftRating) : '–'}</span>
            <button type="button" class="btn btn--outline btn--sm" id="qr-clear" title="Bewertung entfernen" ${draftRating ? '' : 'hidden'}>Leeren</button>
          </div>
        </fieldset>

        <div class="reading-grid" style="margin-bottom:0;">
          <div class="field">
            <label for="qr-started">Begonnen am</label>
            <input type="date" id="qr-started" class="input" value="${esc(book.started_at || '')}" />
          </div>
          <div class="field">
            <label for="qr-finished">Beendet am</label>
            <input type="date" id="qr-finished" class="input" value="${esc(book.finished_at || '')}" />
          </div>
          <div class="field">
            <label for="qr-page">Aktuelle Seite${book.page_count ? ` / ${book.page_count}` : ''}</label>
            <input type="number" id="qr-page" class="input" min="0" max="${book.page_count || 100000}" value="${esc(book.current_page ?? '')}" placeholder="optional" />
          </div>
        </div>

        <div class="reading-grid" style="margin-bottom:0;align-items:end;">
          <div class="field" id="qr-wl-rank-wrap" ${priorityConfig(draftStatus, draftOwnership, Boolean(wlId && assignedShelves.has(wlId))).hideField ? 'hidden' : ''}>
            <label for="qr-wishlist-rank" id="qr-wl-rank-label">${esc(priorityConfig(draftStatus, draftOwnership, Boolean(wlId && assignedShelves.has(wlId))).label)}</label>
            <select id="qr-wishlist-rank" class="select" style="width:100%;">
              ${renderPriorityOptions(draftWishlistRank, priorityConfig(draftStatus, draftOwnership, Boolean(wlId && assignedShelves.has(wlId))))}
            </select>
          </div>
          <label class="checkbox-row">
            <input type="checkbox" id="qr-private" ${draftPrivate ? 'checked' : ''} />
            <span>Privat (nicht öffentlich sichtbar)</span>
          </label>
        </div>

        ${state.shelves.some((sh) => !sh.filter_rule) ? `
          <fieldset class="field-group">
            <legend class="field-legend">Regale</legend>
            <div class="shelf-chip-group">
              ${state.shelves.filter((sh) => !sh.filter_rule).map((sh) => `
                <button type="button" class="shelf-toggle" data-qr-sid="${esc(sh.id)}" aria-pressed="${assignedShelves.has(sh.id)}" title="Regal ${esc(sh.name)} umschalten">${esc(sh.name)}</button>
              `).join('')}
            </div>
          </fieldset>
        ` : ''}

        <div class="form-actions" style="justify-content:space-between;">
          <a href="#/book/${esc(book.id)}" class="btn btn--outline btn--sm" id="qr-open-detail" title="Buchdetailseite öffnen">Alle Details öffnen</a>
          <button type="button" class="btn btn--primary btn--sm" id="qr-done" title="Dialog schließen">Fertig</button>
        </div>
      `;

      const statusHint = $('#qr-save-status', body);
      const startedEl = $('#qr-started', body);
      const finishedEl = $('#qr-finished', body);
      const pageEl = $('#qr-page', body);
      const privEl = $('#qr-private', body);
      const rankWrapEl = $('#qr-wl-rank-wrap', body);
      const rankEl = $('#qr-wishlist-rank', body);
      const rankLabelEl = $('#qr-wl-rank-label', body);

      function syncQuickPriorityUi() {
        const cfg = priorityConfig(draftStatus, draftOwnership, Boolean(wlId && assignedShelves.has(wlId)));
        if (rankWrapEl) rankWrapEl.hidden = Boolean(cfg.hideField);
        if (rankLabelEl) rankLabelEl.textContent = cfg.label;
        if (rankEl) rankEl.innerHTML = renderPriorityOptions(draftWishlistRank, cfg);
      }

      async function persistNow() {
        statusHint.textContent = 'Speichert …';
        try {
          const cpRaw = pageEl.value.trim();
          const saved = await api.updateReading(book.id, {
            status: draftStatus,
            ownership: draftOwnership,
            rating: draftRating,
            current_page: cpRaw ? Number(cpRaw) : null,
            started_at: startedEl.value || null,
            finished_at: finishedEl.value || null,
            is_private: draftPrivate,
            wishlist_rank: draftWishlistRank,
          });
          startedEl.value = saved.started_at || '';
          finishedEl.value = saved.finished_at || '';
          pageEl.value = saved.current_page ?? '';
          if ('wishlist_rank' in saved) draftWishlistRank = saved.wishlist_rank ?? null;
          statusHint.textContent = 'Gespeichert ✓';
          const prevBook = state.books.find((x) => x.id === book.id);
          const layoutAffected = !prevBook
            || prevBook.status !== saved.status
            || prevBook.ownership !== saved.ownership
            || prevBook.wishlist_rank !== saved.wishlist_rank;
          const fresh = applyReadingStateToBook(book.id, saved);
          if (fresh) {
            assignedShelves = new Set(fresh.shelf_ids || []);
            body.querySelectorAll('[data-qr-sid]').forEach((b) => {
              b.setAttribute('aria-pressed', String(assignedShelves.has(b.dataset.qrSid)));
            });
            syncQuickPriorityUi();
          }
          if (!location.hash || location.hash === '#/') {
            if (layoutAffected || !patchOverviewBookCards(book.id)) refreshOverviewSection();
            else updateOverviewHeaderMeta();
          }
        } catch (err) {
          statusHint.textContent = 'Fehler';
          toast(err.message, 'error');
        }
      }

      function drawStars() {
        const picker = $('#qr-stars', body);
        picker.innerHTML = renderHalfStars(draftRating || 0);
        $('#qr-readout', body).textContent = draftRating ? fmtStars(draftRating) : '–';
        $('#qr-clear', body).hidden = !draftRating;
        picker.querySelectorAll('[data-star]').forEach((b) => {
          b.addEventListener('click', () => {
            draftRating = nextStarRating(Number(b.dataset.star), draftRating);
            drawStars();
            persistNow();
          });
        });
      }
      drawStars();

      $('#qr-ownership', body).querySelectorAll('[data-own]').forEach((btn) => {
        btn.addEventListener('click', () => {
          draftOwnership = btn.dataset.own;
          $('#qr-ownership', body).querySelectorAll('[data-own]').forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
          syncQuickPriorityUi();
          persistNow();
        });
      });

      $('#qr-minus', body).addEventListener('click', () => {
        draftRating = draftRating ? Math.max(2, draftRating - 1) : 2;
        drawStars();
        persistNow();
      });
      $('#qr-plus', body).addEventListener('click', () => {
        draftRating = draftRating ? Math.min(10, draftRating + 1) : 6;
        drawStars();
        persistNow();
      });
      $('#qr-clear', body).addEventListener('click', () => {
        draftRating = null;
        drawStars();
        persistNow();
      });

      $('#qr-status', body).querySelectorAll('[data-st]').forEach((btn) => {
        btn.addEventListener('click', () => {
          draftWishlistRank = rankAfterStatus(draftStatus, btn.dataset.st, draftWishlistRank);
          draftStatus = btn.dataset.st;
          $('#qr-status', body).querySelectorAll('[data-st]').forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
          if (draftStatus === 'unread') {
            startedEl.value = '';
            finishedEl.value = '';
            pageEl.value = '';
          } else if (draftStatus === 'reading') {
            if (!startedEl.value) startedEl.value = todayStr;
            finishedEl.value = '';
          } else if (draftStatus === 'read') {
            if (!finishedEl.value) finishedEl.value = todayStr;
            if (book.page_count) pageEl.value = String(book.page_count);
          } else if (draftStatus === 'abandoned') {
            finishedEl.value = '';
          }
          syncQuickPriorityUi();
          persistNow();
        });
      });

      startedEl.addEventListener('change', persistNow);
      finishedEl.addEventListener('change', persistNow);
      pageEl.addEventListener('change', persistNow);
      privEl.addEventListener('change', () => {
        draftPrivate = privEl.checked;
        persistNow();
      });
      rankEl?.addEventListener('change', () => {
        draftWishlistRank = rankEl.value ? Number(rankEl.value) : null;
        persistNow();
      });

      body.querySelectorAll('[data-qr-sid]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const sid = btn.dataset.qrSid;
          const prevShelves = new Set(assignedShelves);
          if (assignedShelves.has(sid)) assignedShelves.delete(sid);
          else assignedShelves.add(sid);
          btn.setAttribute('aria-pressed', String(assignedShelves.has(sid)));
          syncQuickPriorityUi();
          try {
            const applied = await api.setBookShelves(book.id, [...assignedShelves]);
            assignedShelves = new Set(applied);
            applyShelvesToBook(book.id, applied);
            body.querySelectorAll('[data-qr-sid]').forEach((b) => {
              b.setAttribute('aria-pressed', String(assignedShelves.has(b.dataset.qrSid)));
            });
            syncQuickPriorityUi();
            statusHint.textContent = 'Regal gespeichert ✓';
            refreshOverviewSection();
          } catch (err) {
            assignedShelves = prevShelves;
            btn.setAttribute('aria-pressed', String(assignedShelves.has(sid)));
            syncQuickPriorityUi();
            toast(err.message, 'error');
          }
        });
      });

      $('#qr-open-detail', body).addEventListener('click', () => closeModal(false));
      $('#qr-done', body).addEventListener('click', () => closeModal());
    });
  }

  // ─── CUSTOM SHELVES MANAGER MODAL ───
  function openShelvesModal(onDone = null) {
    openModal('Eigene Regale verwalten', (body) => {
      const genres = allGenres();

      function buildRuleFromInputs() {
        const rule = {};
        const status = $('#smart-sh-status', body)?.value || '';
        const ownership = $('#smart-sh-ownership', body)?.value || '';
        const maxPagesRaw = $('#smart-sh-max-pages', body)?.value.trim() || '';
        const minRatingRaw = $('#smart-sh-min-rating', body)?.value || '';
        const minRankRaw = $('#smart-sh-min-rank', body)?.value || '';
        const genre = $('#smart-sh-genre', body)?.value || '';
        const q = $('#smart-sh-q', body)?.value.trim() || '';
        if (status && status !== 'all') rule.status = status;
        if (ownership && ownership !== 'all') rule.ownership = ownership;
        if (maxPagesRaw) {
          const n = Number(maxPagesRaw);
          if (Number.isFinite(n) && n > 0) rule.max_pages = Math.floor(n);
        }
        if (minRatingRaw) {
          const n = Number(minRatingRaw);
          if (Number.isFinite(n) && n >= 1 && n <= 10) rule.min_rating = n;
        }
        if (minRankRaw) {
          const n = Number(minRankRaw);
          if (Number.isFinite(n) && n >= 1 && n <= 10) rule.min_wishlist_rank = n;
        }
        if (genre && genre !== 'all') rule.genre = genre;
        if (q) rule.q = q;
        return rule;
      }

      function updateSmartPreview() {
        const previewEl = $('#smart-sh-preview', body);
        if (!previewEl) return;
        const rule = buildRuleFromInputs();
        if (!Object.keys(rule).length) {
          previewEl.textContent = 'Vorschau: Mindestens eine Filterbedingung wählen';
          return;
        }
        const ownBooks = state.books.filter((b) => b.is_mine !== false);
        const count = ownBooks.filter((b) => matchesSmartRule(b, rule)).length;
        previewEl.textContent = `Vorschau: ${count} ${count === 1 ? 'Treffer' : 'Treffer'} in deiner Bibliothek`;
      }

      function draw() {
        body.innerHTML = `
          <form id="shelf-create-form" class="form-grid">
            <div class="field">
              <label for="sh-name">Neues Regal</label>
              <input id="sh-name" class="input" placeholder="z. B. Favoriten, Urlaub 2026 …" maxlength="50" required />
            </div>
            <div class="field" style="justify-content:flex-end;">
              <button type="submit" class="btn btn--primary" title="Neues Regal anlegen">Regal anlegen</button>
            </div>
          </form>
          <p class="body-copy">Angepinnte Regale erscheinen direkt oben auf deiner Startseite. „Favoriten“ und „Kindle“ werden beim Anlegen automatisch gepinnt.</p>

          <section class="panel" aria-label="Intelligentes Regal (aus Filterregel)" style="margin:14px 0 18px;padding:14px;">
            <div class="panel-head" style="margin-bottom:10px;">
              <div>
                <h3 class="shelf-title" style="font-size:0.9375rem;">Intelligentes Regal (aus Filterregel)</h3>
                <span class="meta-label">Aktualisiert sich automatisch bei Änderungen an deinen Büchern</span>
              </div>
              <button type="button" class="btn btn--outline btn--sm" id="btn-smart-from-current" title="Aktive Filter aus der Übersicht übernehmen">Aktuelle Filter als intelligentes Regal übernehmen</button>
            </div>
            <form id="smart-shelf-form" style="display:flex;flex-direction:column;gap:12px;">
              <div class="reading-grid" style="margin-bottom:0;">
                <div class="field">
                  <label for="smart-sh-name">Regalname</label>
                  <input id="smart-sh-name" class="input" placeholder="z. B. Kurze Ungelesene" maxlength="50" required />
                </div>
                <div class="field">
                  <label for="smart-sh-status">Lesestatus</label>
                  <select id="smart-sh-status" class="select">
                    <option value="all">Alle Status</option>
                    <option value="unread">Ungelesen</option>
                    <option value="reading">Wird gelesen</option>
                    <option value="read">Gelesen</option>
                    <option value="abandoned">Abgebrochen</option>
                  </select>
                </div>
                <div class="field">
                  <label for="smart-sh-ownership">Besitzart</label>
                  <select id="smart-sh-ownership" class="select">
                    <option value="all">Alle Besitzarten</option>
                    <option value="digital">Digital</option>
                    <option value="physical">Physisch</option>
                    <option value="both">Digital + Physisch</option>
                    <option value="library">Bücherei</option>
                    <option value="none">Ohne Besitz</option>
                  </select>
                </div>
                <div class="field">
                  <label for="smart-sh-max-pages">Max. Seitenzahl</label>
                  <input id="smart-sh-max-pages" type="number" min="1" max="100000" class="input" placeholder="z. B. 350" />
                </div>
                <div class="field">
                  <label for="smart-sh-min-rating">Min. Bewertung</label>
                  <select id="smart-sh-min-rating" class="select">
                    <option value="">Alle Bewertungen</option>
                    ${[2, 4, 5, 6, 7, 8, 9, 10].map((v) => `<option value="${v}">ab ${(v / 2).toFixed(1).replace('.', ',')} ★</option>`).join('')}
                  </select>
                </div>
                <div class="field">
                  <label for="smart-sh-min-rank">Min. Priorität</label>
                  <select id="smart-sh-min-rank" class="select">
                    <option value="">Alle Prioritäten</option>
                    ${[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((v) => `<option value="${v}">ab ${v}/10</option>`).join('')}
                  </select>
                </div>
                <div class="field">
                  <label for="smart-sh-genre">Genre</label>
                  <select id="smart-sh-genre" class="select">
                    <option value="all">Alle Genres</option>
                    ${genres.map((g) => `<option value="${esc(g)}">${esc(g)}</option>`).join('')}
                  </select>
                </div>
                <div class="field">
                  <label for="smart-sh-q">Suchbegriff</label>
                  <input id="smart-sh-q" type="search" class="input" placeholder="Titel, Autor, Serie …" maxlength="100" />
                </div>
              </div>
              <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;">
                <span class="meta-label" id="smart-sh-preview" role="status" aria-live="polite">Vorschau: Mindestens eine Filterbedingung wählen</span>
                <button type="submit" class="btn btn--primary btn--sm" title="Intelligentes Regal speichern">Intelligentes Regal anlegen</button>
              </div>
            </form>
          </section>

          <div class="file-list">
            ${state.shelves.length ? state.shelves.map((s) => {
              const ruleHint = s.filter_rule ? smartRuleSummary(s.filter_rule) : '';
              return `
              <div class="file-row">
                <div class="file-row-info">
                  <span class="file-row-name">${esc(s.name)}${s.is_default ? ' <span class="badge badge--nofile" style="margin-left:6px;">Standard</span>' : ''}${s.filter_rule ? ' <span class="badge badge--reading" style="margin-left:6px;">Intelligent</span>' : ''}${s.is_pinned ? ' <span class="badge badge--read" style="margin-left:6px;">Angepinnt</span>' : ''}</span>
                  <span class="meta-label">${s.book_count} ${s.book_count === 1 ? 'Buch' : 'Bücher'}${ruleHint ? `, ${esc(ruleHint)}` : ''}</span>
                </div>
                <div class="file-row-actions">
                  <button type="button" class="btn btn--outline btn--sm" data-pin-shelf="${esc(s.id)}" data-pinned="${s.is_pinned ? '1' : '0'}" aria-pressed="${s.is_pinned ? 'true' : 'false'}" title="${s.is_pinned ? 'Regal von der Startseite lösen' : 'Regal auf der Startseite anpinnen'}">${s.is_pinned ? 'Lösen' : 'Anpinnen'}</button>
                  ${s.is_default ? '' : `<button type="button" class="btn btn--danger btn--sm" data-del-shelf="${esc(s.id)}" title="Regal löschen">Löschen</button>`}
                </div>
              </div>
            `;
            }).join('') : '<div class="empty-state"><strong>Noch keine eigenen Regale angelegt.</strong><span class="meta-label">Gib oben einen Namen ein, um dein erstes Regal anzulegen.</span></div>'}
          </div>
        `;

        $('#shelf-create-form', body).addEventListener('submit', async (e) => {
          e.preventDefault();
          try {
            const created = await api.createShelf({ name: $('#sh-name', body).value });
            if (created) state.shelves.push(created);
            toast('Regal angelegt.', 'ok');
            draw();
            if (onDone) onDone();
            else if (!location.hash || location.hash === '#/') renderOverview();
          } catch (err) {
            toast(err.message, 'error');
          }
        });

        for (const id of [
          '#smart-sh-status',
          '#smart-sh-ownership',
          '#smart-sh-max-pages',
          '#smart-sh-min-rating',
          '#smart-sh-min-rank',
          '#smart-sh-genre',
          '#smart-sh-q',
        ]) {
          const el = $(id, body);
          el?.addEventListener('input', updateSmartPreview);
          el?.addEventListener('change', updateSmartPreview);
        }

        $('#btn-smart-from-current', body)?.addEventListener('click', () => {
          const f = state.filter;
          let adopted = false;
          const statusEl = $('#smart-sh-status', body);
          const ownEl = $('#smart-sh-ownership', body);
          const maxPagesEl = $('#smart-sh-max-pages', body);
          const minRatingEl = $('#smart-sh-min-rating', body);
          const minRankEl = $('#smart-sh-min-rank', body);
          const genreEl = $('#smart-sh-genre', body);
          const qEl = $('#smart-sh-q', body);

          if (statusEl) statusEl.value = 'all';
          if (ownEl) ownEl.value = 'all';
          if (maxPagesEl) maxPagesEl.value = '';
          if (minRatingEl) minRatingEl.value = '';
          if (minRankEl) minRankEl.value = '';
          if (genreEl) genreEl.value = 'all';
          if (qEl) qEl.value = '';

          const activeSmart = f.shelf !== 'all' ? state.shelves.find((s) => s.id === f.shelf && s.filter_rule) : null;
          if (activeSmart) {
            const r = parseSmartRule(activeSmart.filter_rule);
            if (r) {
              if (r.status && statusEl) { statusEl.value = r.status; adopted = true; }
              if (r.ownership && ownEl) { ownEl.value = r.ownership; adopted = true; }
              if (r.max_pages != null && maxPagesEl) { maxPagesEl.value = String(r.max_pages); adopted = true; }
              if (r.min_rating != null && minRatingEl) { minRatingEl.value = String(r.min_rating); adopted = true; }
              if (r.min_wishlist_rank != null && minRankEl) { minRankEl.value = String(r.min_wishlist_rank); adopted = true; }
              if (r.genre && genreEl) { genreEl.value = r.genre; adopted = true; }
              if (r.q && qEl) { qEl.value = r.q; adopted = true; }
            }
          }
          if (f.status && f.status !== 'all' && statusEl) {
            statusEl.value = f.status;
            adopted = true;
          }
          const filesMap = {
            physical: 'physical',
            digital: 'digital',
            with: 'digital',
            library: 'library',
            wishlist: 'none',
          };
          if (f.files && filesMap[f.files] && ownEl) {
            ownEl.value = filesMap[f.files];
            adopted = true;
          }
          if (f.genre && f.genre !== 'all' && genreEl) {
            genreEl.value = f.genre;
            adopted = true;
          }
          if (f.q && f.q.trim() && qEl) {
            qEl.value = f.q.trim();
            adopted = true;
          }

          updateSmartPreview();
          if (!adopted) {
            toast('Aktuell sind keine übernehmbaren Filter in der Übersicht gesetzt.', 'info');
            return;
          }
          const nameEl = $('#smart-sh-name', body);
          if (nameEl && !nameEl.value.trim()) {
            const summary = smartRuleSummary(buildRuleFromInputs());
            if (summary) nameEl.value = summary.slice(0, 50);
          }
          nameEl?.focus();
          toast('Aktuelle Filter übernommen.', 'ok');
        });

        $('#smart-shelf-form', body)?.addEventListener('submit', async (e) => {
          e.preventDefault();
          const name = $('#smart-sh-name', body)?.value.trim() || '';
          const rule = buildRuleFromInputs();
          if (!Object.keys(rule).length) {
            toast('Bitte mindestens eine Filterbedingung für das intelligente Regal wählen.', 'error');
            return;
          }
          try {
            const created = await api.createShelf({
              name,
              filter_rule: JSON.stringify(rule),
            });
            if (created) state.shelves.push(created);
            toast('Intelligentes Regal angelegt.', 'ok');
            draw();
            if (onDone) onDone();
            else if (!location.hash || location.hash === '#/') renderOverview();
          } catch (err) {
            toast(err.message, 'error');
          }
        });

        body.querySelectorAll('[data-pin-shelf]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const sid = btn.dataset.pinShelf;
            const nextPin = btn.dataset.pinned !== '1';
            try {
              const updated = await api.pinShelf(sid, nextPin);
              const sh = state.shelves.find((s) => s.id === sid);
              if (sh) sh.is_pinned = updated?.is_pinned ?? nextPin;
              toast(nextPin ? 'Regal angepinnt.' : 'Regal gelöst.', 'ok');
              draw();
              if (onDone) onDone();
              else refreshOverviewSection();
            } catch (err) {
              toast(err.message, 'error');
            }
          });
        });

        body.querySelectorAll('[data-del-shelf]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const sid = btn.dataset.delShelf;
            const ok = await confirmDialog({
              title: 'Regal entfernen',
              message: 'Dieses Regal wird entfernt. Die Bücher selbst bleiben erhalten.',
              confirmLabel: 'Regal entfernen',
              danger: true,
            });
            if (!ok) return;
            try {
              await api.deleteShelf(sid);
              state.shelves = state.shelves.filter((s) => s.id !== sid);
              for (const b of state.books) {
                if (Array.isArray(b.shelf_ids) && b.shelf_ids.includes(sid)) {
                  b.shelf_ids = b.shelf_ids.filter((id) => id !== sid);
                }
              }
              if (state.filter.shelf === sid) state.filter.shelf = 'all';
              toast('Regal gelöscht.', 'ok');
              draw();
              if (onDone) onDone();
              else if (!location.hash || location.hash === '#/') renderOverview();
            } catch (err) {
              toast(err.message, 'error');
            }
          });
        });
      }
      draw();
    });
  }

  // ─── VISITOR SUGGESTIONS INBOX MODAL ───
  function openSuggestionsModal() {
    openModal('Buchvorschläge von Besuchern', (body) => {
      async function loadAndDraw() {
        body.innerHTML = '<p class="meta-label" role="status" aria-live="polite">Lade Buchvorschläge …</p>';
        try {
          const items = await api.listSuggestions();
          if (state.me) {
            state.me.pending_suggestions = items.filter((x) => x.status === 'pending').length;
          }
          const pubUrl = `${location.origin}/u/${encodeURIComponent(state.me?.username || '')}`;
          if (!items.length) {
            body.innerHTML = `
              <p class="body-copy">Noch keine Buchvorschläge eingegangen. Teile deine öffentliche Seite, damit Freunde dir Bücher vorschlagen können:</p>
              <div class="file-row">
                <code class="file-row-name">${esc(pubUrl)}</code>
                <a href="${esc(pubUrl)}" class="btn btn--outline btn--sm" title="Öffentliche Seite öffnen">Öffnen <span aria-hidden="true">↗</span></a>
              </div>`;
            return;
          }
          body.innerHTML = `
            <div class="result-list">
              ${items.map((s) => {
                const badge = s.status === 'pending'
                  ? '<span class="badge badge--reading">Offen</span>'
                  : s.status === 'accepted'
                    ? '<span class="badge badge--read">Übernommen</span>'
                    : '<span class="badge badge--nofile">Verworfen</span>';
                return `
                  <div class="panel" style="padding:16px;">
                    <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px;">
                      <span class="meta-label">Von ${esc(s.suggester_name)}, ${esc(formatDate(s.created_at))}</span>
                      <div style="display:flex;gap:6px;align-items:center;">
                        <span class="badge" data-sug-score="${esc(s.id)}" hidden></span>
                        ${badge}
                      </div>
                    </div>
                    <div class="result-title" style="font-size:1.0625rem;">${esc(s.title)}</div>
                    <div class="result-meta" style="margin-bottom:8px;">
                      ${esc(s.author || 'Unbekannter Autor')}${s.page_count ? `, ${s.page_count} Seiten` : ''}${s.isbn13 ? `, ISBN ${esc(s.isbn13)}` : ''}
                    </div>
                    ${s.message ? `<p class="body-copy" style="margin-bottom:12px;">„${esc(s.message)}“</p>` : ''}
                    <div style="display:flex;flex-wrap:wrap;gap:8px;">
                      ${s.status === 'pending' ? `
                        <button type="button" class="btn btn--primary btn--sm" data-sug-wish="${esc(s.id)}" title="Auf die Wunschliste übernehmen">+ Auf Wunschliste</button>
                        <button type="button" class="btn btn--outline btn--sm" data-sug-phys="${esc(s.id)}" title="Als physisches Buch hinzufügen">+ Physisch</button>
                        <button type="button" class="btn btn--outline btn--sm" data-sug-dig="${esc(s.id)}" title="Als digitales Buch hinzufügen">+ Digital</button>
                        <button type="button" class="btn btn--outline btn--sm" data-sug-dismiss="${esc(s.id)}" title="Vorschlag verwerfen">Verwerfen</button>
                      ` : ''}
                      ${s.accepted_book_id ? `<a href="#/book/${esc(s.accepted_book_id)}" class="btn btn--outline btn--sm" data-close-modal title="Übernommenes Buch öffnen">Zum Buch</a>` : ''}
                      <button type="button" class="btn btn--danger btn--sm" data-sug-del="${esc(s.id)}" title="Vorschlag löschen">Löschen</button>
                    </div>
                  </div>`;
              }).join('')}
            </div>`;

          // Lazy-load cached external Book-Score for each suggestion without blocking modal render
          items.slice(0, 12).forEach((s) => {
            api.bookScore({ title: s.title, author: s.author, isbn: s.isbn13 })
              .then((sc) => {
                if (!sc || !sc.score_avg) return;
                const el = body.querySelector(`[data-sug-score="${CSS.escape(s.id)}"]`);
                if (!el) return;
                const avg = sc.score_avg.toFixed(1).replace('.', ',');
                el.textContent = `★ ${avg}${sc.score_count ? ` (${sc.score_count.toLocaleString('de-DE')})` : ''}`;
                el.title = `Community-Score (${sc.score_source || 'API'})`;
                el.hidden = false;
              })
              .catch(() => {});
          });

          body.querySelectorAll('[data-close-modal]').forEach((a) => a.addEventListener('click', () => closeModal(false)));

          async function handleAccept(id, payload, label) {
            try {
              const res = await api.acceptSuggestion(id, payload);
              if (res?.book_id) {
                const created = await api.getBook(res.book_id).catch(() => null);
                if (created) upsertBookInState(created);
                else await refreshBooksAndShelves();
              } else {
                await refreshBooksAndShelves();
              }
              toast(`Vorschlag ${label}.`, 'ok');
              await loadAndDraw();
              refreshOverviewSection();
            } catch (err) {
              toast(err.message, 'error');
            }
          }
          body.querySelectorAll('[data-sug-wish]').forEach((btn) => {
            btn.addEventListener('click', () => handleAccept(btn.dataset.sugWish, { add_to_wishlist: true, ownership: null }, 'auf die Wunschliste übernommen'));
          });
          body.querySelectorAll('[data-sug-phys]').forEach((btn) => {
            btn.addEventListener('click', () => handleAccept(btn.dataset.sugPhys, { add_to_wishlist: false, ownership: 'physical' }, 'als physisches Buch hinzugefügt'));
          });
          body.querySelectorAll('[data-sug-dig]').forEach((btn) => {
            btn.addEventListener('click', () => handleAccept(btn.dataset.sugDig, { add_to_wishlist: false, ownership: 'digital' }, 'als digitales Buch hinzugefügt'));
          });
          body.querySelectorAll('[data-sug-dismiss]').forEach((btn) => {
            btn.addEventListener('click', async () => {
              try {
                await api.dismissSuggestion(btn.dataset.sugDismiss);
                await loadAndDraw();
                if (!location.hash || location.hash === '#/') renderOverview();
              } catch (err) {
                toast(err.message, 'error');
              }
            });
          });
          body.querySelectorAll('[data-sug-del]').forEach((btn) => {
            btn.addEventListener('click', async () => {
              try {
                await api.deleteSuggestion(btn.dataset.sugDel);
                await loadAndDraw();
                if (!location.hash || location.hash === '#/') renderOverview();
              } catch (err) {
                toast(err.message, 'error');
              }
            });
          });
        } catch (err) {
          body.innerHTML = `
            <div class="alert-box" role="alert">
              <strong>Buchvorschläge konnten nicht geladen werden</strong>
              <span>Ursache: ${esc(err?.message || 'Verbindung zum Server fehlgeschlagen.')}</span>
              <button type="button" class="btn btn--outline btn--sm" id="sug-retry" style="align-self:flex-start;">Erneut versuchen</button>
            </div>`;
          $('#sug-retry', body)?.addEventListener('click', loadAndDraw);
        }
      }
      loadAndDraw();
    });
  }

  function openAuthorModal(authorName) {
    openModal(`Autor: ${authorName}`, (body) => {
      const loadAuthor = () => {
        body.innerHTML = '<p class="meta-label" role="status" aria-live="polite">Lade Autorenprofil (Wikipedia) …</p>';
        api.authorInfo(authorName)
          .then((info) => {
            body.innerHTML = `
              <div style="display:flex;flex-wrap:wrap;gap:18px;align-items:flex-start;">
                ${info.image_url ? `<img src="${api.proxyCoverUrl(info.image_url)}" alt="${esc(info.name)}" width="120" height="160" style="width:120px;height:160px;object-fit:cover;border:1px solid var(--line-strong);border-radius:var(--radius-sm);" />` : ''}
                <div style="flex:1 1 260px;display:flex;flex-direction:column;gap:8px;">
                  <h3 class="serif-heading" style="font-size:1.875rem;">${esc(info.name)}</h3>
                  ${info.description ? `<p class="meta-label">${esc(info.description)}</p>` : ''}
                  <p class="body-copy">${esc(info.bio || 'Kein Wikipedia-Eintrag gefunden.')}</p>
                  ${info.wikipedia_url ? `<a href="${esc(info.wikipedia_url)}" target="_blank" rel="noopener noreferrer" class="btn btn--outline btn--sm" style="align-self:flex-start;">Wikipedia (${esc((info.wikipedia_lang || 'de').toUpperCase())}) <span aria-hidden="true">↗</span></a>` : ''}
                </div>
              </div>
              <section class="panel" style="margin-top:8px;">
                <div class="panel-head">
                  <h3 class="shelf-title">In deiner Bibliothek</h3>
                  <span class="meta-label">${info.books.length} ${info.books.length === 1 ? 'Buch' : 'Bücher'}</span>
                </div>
                <div class="file-list">
                  ${info.books.map((b) => `
                    <div class="file-row">
                      <div class="file-row-info">
                        <span class="file-row-name">${esc(b.title)}</span>
                        <span class="meta-label">${esc(statusLabel(b.status))}${b.rating ? `, ${fmtStars(b.rating)}` : ''}</span>
                      </div>
                      <a href="#/book/${esc(b.id)}" class="btn btn--outline btn--sm" data-close-modal>Öffnen</a>
                    </div>
                  `).join('')}
                </div>
              </section>
            `;
            body.querySelectorAll('[data-close-modal]').forEach((a) => a.addEventListener('click', () => closeModal(false)));
          })
          .catch((err) => {
            body.innerHTML = `
              <div class="alert-box" role="alert">
                <strong>Autorenprofil konnte nicht geladen werden</strong>
                <span>Ursache: ${esc(err?.message || 'Wikipedia-Abfrage fehlgeschlagen.')}</span>
                <button type="button" class="btn btn--outline btn--sm" id="author-retry" style="align-self:flex-start;">Erneut versuchen</button>
              </div>`;
            $('#author-retry', body)?.addEventListener('click', loadAuthor);
          });
      };
      loadAuthor();
    });
  }

  // ─── READING GOAL MODAL (MULTI-GOALS) ───
  function openGoalModal(year, existing) {
    openModal(`Leseziele ${year}`, (body) => {
      body.innerHTML = `
        <form id="goal-form">
          <div class="form-grid" style="margin-bottom:14px;">
            <div class="field">
              <label for="goal-books">Bücher (${year})</label>
              <input type="number" id="goal-books" class="input" min="0" max="5000" value="${esc(existing?.target_books ?? '')}" placeholder="z. B. 24" />
            </div>
            <div class="field">
              <label for="goal-pages">Seiten (${year})</label>
              <input type="number" id="goal-pages" class="input" min="0" max="1000000" value="${esc(existing?.target_pages ?? '')}" placeholder="z. B. 8000" />
            </div>
            <div class="field">
              <label for="goal-pages-day">Seiten pro Tag</label>
              <input type="number" id="goal-pages-day" class="input" min="0" max="5000" value="${esc(existing?.target_pages_per_day ?? '')}" placeholder="z. B. 30" />
            </div>
            <div class="field">
              <label for="goal-pages-month">Seiten pro Monat</label>
              <input type="number" id="goal-pages-month" class="input" min="0" max="100000" value="${esc(existing?.target_pages_per_month ?? '')}" placeholder="z. B. 800" />
            </div>
            <div class="field">
              <label for="goal-streak">Lesestreak (Tage)</label>
              <input type="number" id="goal-streak" class="input" min="0" max="3660" value="${esc(existing?.target_streak ?? '')}" placeholder="z. B. 14" />
            </div>
            <div class="field">
              <label for="goal-series">Serien beendet</label>
              <input type="number" id="goal-series" class="input" min="0" max="500" value="${esc(existing?.target_series ?? '')}" placeholder="z. B. 3" />
            </div>
            <div class="field">
              <label for="goal-backlog">Backlog abgearbeitet (Bücher)</label>
              <input type="number" id="goal-backlog" class="input" min="0" max="5000" value="${esc(existing?.target_backlog ?? '')}" placeholder="z. B. 5" />
            </div>
            <div class="field">
              <label for="goal-high-rated">Bücher über 4 Sterne</label>
              <input type="number" id="goal-high-rated" class="input" min="0" max="5000" value="${esc(existing?.target_high_rated ?? '')}" placeholder="z. B. 6" />
            </div>
            <div class="field">
              <label for="goal-authors">Verschiedene Autoren</label>
              <input type="number" id="goal-authors" class="input" min="0" max="5000" value="${esc(existing?.target_authors ?? '')}" placeholder="z. B. 15" />
            </div>
            <div class="field">
              <label for="goal-genres">Verschiedene Genres</label>
              <input type="number" id="goal-genres" class="input" min="0" max="200" value="${esc(existing?.target_genres ?? '')}" placeholder="z. B. 6" />
            </div>
            <div class="field">
              <label for="goal-continents">Kontinente (1–6)</label>
              <input type="number" id="goal-continents" class="input" min="0" max="6" value="${esc(existing?.target_continents ?? '')}" placeholder="z. B. 4" />
            </div>
          </div>
          <p class="body-copy" style="margin-bottom:14px;">Leere Felder bleiben inaktiv. Alle leer = Ziele für ${year} entfernen.</p>
          <div class="form-actions">
            <button type="submit" class="btn btn--primary" title="Leseziele speichern">Ziele speichern</button>
          </div>
        </form>
      `;
      $('#goal-form', body).addEventListener('submit', async (e) => {
        e.preventDefault();
        const numOrNull = (sel) => {
          const v = $(sel, body)?.value.trim();
          return v ? Number(v) : null;
        };
        try {
          await api.saveGoal(year, {
            target_books: numOrNull('#goal-books'),
            target_pages: numOrNull('#goal-pages'),
            target_pages_per_day: numOrNull('#goal-pages-day'),
            target_pages_per_month: numOrNull('#goal-pages-month'),
            target_streak: numOrNull('#goal-streak'),
            target_series: numOrNull('#goal-series'),
            target_backlog: numOrNull('#goal-backlog'),
            target_high_rated: numOrNull('#goal-high-rated'),
            target_authors: numOrNull('#goal-authors'),
            target_genres: numOrNull('#goal-genres'),
            target_continents: numOrNull('#goal-continents'),
          });
          toast(`Leseziele ${year} gespeichert.`, 'ok');
          closeModal();
          onGoalSaved?.();
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    });
  }

  return {
    openQuickRateModal,
    openShelvesModal,
    openSuggestionsModal,
    openAuthorModal,
    openGoalModal,
  };
}
