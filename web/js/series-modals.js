// Serien-Entdeckung & manuelle Serien-Zuordnung (aus app.js ausgelagert).

import { api } from './api.js';
import { $, closeModal, esc, openModal, promptDialog, toast } from './ui.js';

export function createSeriesModals({
  state,
  applySeriesAssignToState,
  refreshLibrary,
  renderOverview,
}) {
  // ─── SERIES DISCOVERY & MANUAL LIBRARY BOOK PICKER ───
  function renderSeriesDiscoverContent(container, res, fallbackSeriesName, onUpdated) {
    const seriesName = (res.series_name || fallbackSeriesName || '').trim();
    const vols = res.volumes || [];
    const suggested = res.suggested_library_books || [];
    const unlinkedMatched = vols.filter((v) => v.owned_book_id && !v.in_series_already);

    container.innerHTML = `
      <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;margin-bottom:12px;">
        <div>
          <strong style="font-size:0.9375rem;">${seriesName ? `Serie: ${esc(seriesName)}` : 'Serien-Ergebnis'}</strong>
          <span class="meta-label" style="margin-left:8px;">Quelle: ${esc(res.source || 'API')} · ${vols.length} ${vols.length === 1 ? 'Band' : 'Bände'} gefunden</span>
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:8px;">
          ${unlinkedMatched.length ? `<button type="button" class="btn btn--primary btn--sm" data-link-all-vols title="Alle passenden Bibliotheksbücher dieser Serie zuordnen">Alle ${unlinkedMatched.length} gefundenen Bibliotheksbücher zuordnen</button>` : ''}
          <button type="button" class="btn btn--outline btn--sm" data-open-manual-picker title="Bücher manuell aus der Bibliothek zur Serie hinzufügen">Manuell aus Bibliothek wählen</button>
        </div>
      </div>

      ${vols.length ? `
        <div class="result-list" style="margin-bottom:${suggested.length ? '14px' : '0'};">
          ${vols.map((v, idx) => {
            const volLabel = v.volume != null ? `Band ${String(v.volume).replace(/\.0$/, '')}` : `Eintrag ${idx + 1}`;
            const meta = [
              v.alt_title ? `Original: ${v.alt_title}` : '',
              (v.authors || []).join(', '),
              v.published_date || '',
            ].filter(Boolean).join(' · ');
            let statusHtml = '';
            let actionHtml = '';
            if (v.owned_book_id && v.in_series_already) {
              statusHtml = '<span class="badge badge--read">In Serie</span>';
              actionHtml = `<a href="#/book/${esc(v.owned_book_id)}" class="btn btn--outline btn--sm" title="Buchdetails öffnen">Öffnen</a>`;
            } else if (v.owned_book_id) {
              statusHtml = '<span class="badge badge--reading">In deiner Bibliothek</span>';
              actionHtml = `<button type="button" class="btn btn--primary btn--sm" data-link-vol="${idx}" title="Dieses Buch der Serie zuordnen">+ Zuordnen</button>`;
            } else {
              statusHtml = '<span class="badge badge--abandoned">Fehlt</span>';
              const searchQ = [v.title, (v.authors || [])[0] || ''].filter(Boolean).join(' ');
              actionHtml = `<button type="button" class="btn btn--outline btn--sm" data-search-missing="${esc(searchQ)}" title="Fehlenden Band suchen oder auf die Wunschliste setzen">Suchen / Wunschliste</button>`;
            }
            return `
              <div class="file-row">
                <div class="file-row-info">
                  <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
                    <span class="meta-label">${esc(volLabel)}</span>
                    <span class="file-row-name">${esc(v.title)}</span>
                    ${statusHtml}
                  </div>
                  ${meta ? `<span class="meta-label">${esc(meta)}</span>` : ''}
                  ${v.owned_title && v.owned_title !== v.title ? `<span class="meta-label">In Bibliothek als: „${esc(v.owned_title)}“</span>` : ''}
                </div>
                <div class="file-row-actions">${actionHtml}</div>
              </div>`;
          }).join('')}
        </div>
      ` : '<p class="body-copy" style="margin-bottom:12px;">Über die externen APIs wurden keine weiteren Bände gefunden. Du kannst Bücher jederzeit manuell aus deiner Bibliothek zuordnen.</p>'}

      ${suggested.length ? `
        <div style="padding-top:10px;border-top:1px dashed var(--line);">
          <p class="meta-label" style="margin-bottom:8px;">Weitere Bücher desselben Autors in deiner Bibliothek (noch nicht in dieser Serie):</p>
          <div class="result-list">
            ${suggested.map((sb) => `
              <div class="file-row">
                <div class="file-row-info">
                  <span class="file-row-name">${esc(sb.title)}</span>
                  <span class="meta-label">${esc((sb.authors || []).join(', '))}${sb.series ? ` · aktuell in „${esc(sb.series)}“` : ''}</span>
                </div>
                <button type="button" class="btn btn--outline btn--sm" data-link-suggested="${esc(sb.id)}" title="Dieses Buch zur Serie hinzufügen">+ Zur Serie</button>
              </div>
            `).join('')}
          </div>
        </div>
      ` : ''}
    `;

    container.querySelector('[data-open-manual-picker]')?.addEventListener('click', () => {
      openSeriesAssignModal(seriesName);
    });

    container.querySelector('[data-link-all-vols]')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      if (!seriesName) {
        openSeriesAssignModal('');
        return;
      }
      btn.disabled = true;
      try {
        const items = unlinkedMatched.map((v) => ({
          book_id: v.owned_book_id,
          series_index: v.volume ?? null,
        }));
        await api.assignSeries({ series_name: seriesName, items, remove_book_ids: [] });
        applySeriesAssignToState(seriesName, items, []);
        toast(`${items.length} Buch/Bücher der Serie „${seriesName}“ zugeordnet.`, 'ok');
        await onUpdated?.();
      } catch (err) {
        toast(err.message, 'error');
        btn.disabled = false;
      }
    });

    container.querySelectorAll('[data-link-vol]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const v = vols[Number(btn.dataset.linkVol)];
        if (!v || !v.owned_book_id) return;
        const targetName = seriesName || await promptDialog({
          title: 'Buchserie zuordnen',
          label: 'Name der Buchserie',
          defaultValue: v.title,
          confirmLabel: 'Zuordnen',
        });
        if (!targetName || !targetName.trim()) return;
        btn.disabled = true;
        try {
          const items = [{ book_id: v.owned_book_id, series_index: v.volume ?? null }];
          await api.assignSeries({
            series_name: targetName.trim(),
            items,
            remove_book_ids: [],
          });
          applySeriesAssignToState(targetName.trim(), items, []);
          toast(`„${v.owned_title || v.title}“ zugeordnet.`, 'ok');
          await onUpdated?.();
        } catch (err) {
          toast(err.message, 'error');
          btn.disabled = false;
        }
      });
    });

    container.querySelectorAll('[data-link-suggested]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const bid = btn.dataset.linkSuggested;
        const targetName = seriesName || await promptDialog({
          title: 'Buchserie zuordnen',
          label: 'Name der Buchserie',
          defaultValue: '',
          confirmLabel: 'Zuordnen',
        });
        if (!targetName || !targetName.trim()) return;
        btn.disabled = true;
        try {
          const items = [{ book_id: bid, series_index: null }];
          await api.assignSeries({
            series_name: targetName.trim(),
            items,
            remove_book_ids: [],
          });
          applySeriesAssignToState(targetName.trim(), items, []);
          toast(`Buch zur Serie „${targetName.trim()}“ hinzugefügt.`, 'ok');
          await onUpdated?.();
        } catch (err) {
          toast(err.message, 'error');
          btn.disabled = false;
        }
      });
    });

    container.querySelectorAll('[data-search-missing]').forEach((btn) => {
      btn.addEventListener('click', () => {
        openAddModal('search', { initialSearch: btn.dataset.searchMissing });
      });
    });
  }

  function openSeriesAssignModal(initialSeriesName = '') {
    const trimmedInit = initialSeriesName.trim();
    const initKey = trimmedInit.toLowerCase();

    // Map bookId -> { selected: bool, index: string }
    const selection = new Map();
    const originallyInSeries = new Set();
    for (const b of state.books) {
      const inThis = Boolean(initKey && (b.series || '').trim().toLowerCase() === initKey);
      if (inThis) originallyInSeries.add(b.id);
      selection.set(b.id, {
        selected: inThis,
        index: inThis && b.series_index != null ? String(b.series_index).replace(/\.0$/, '') : '',
      });
    }

    let query = '';
    let seriesNameVal = trimmedInit;

    openModal(trimmedInit ? `Serie bearbeiten: ${trimmedInit}` : 'Bücher zu einer Serie zuordnen', (body) => {
      function renderPicker() {
        const q = query.trim().toLowerCase();
        const filtered = state.books.filter((b) => {
          if (!q) return true;
          const hay = `${b.title} ${(b.authors || []).join(' ')} ${b.series || ''}`.toLowerCase();
          return hay.includes(q);
        });
        // Sort currently selected books first (by volume index), then remaining books alphabetically.
        filtered.sort((a, b) => {
          const sa = selection.get(a.id);
          const sb = selection.get(b.id);
          if (sa?.selected !== sb?.selected) return sa?.selected ? -1 : 1;
          if (sa?.selected && sb?.selected) {
            const na = parseFloat(sa.index) || 9999;
            const nb = parseFloat(sb.index) || 9999;
            if (na !== nb) return na - nb;
          }
          return a.title.localeCompare(b.title, 'de');
        });

        const selectedCount = [...selection.values()].filter((v) => v.selected).length;

        body.innerHTML = `
          <form id="series-assign-form" style="display:flex;flex-direction:column;gap:14px;">
            <div class="form-grid">
              <div class="field">
                <label for="sa-name">Serienname *</label>
                <input type="text" id="sa-name" class="input" required maxlength="120" value="${esc(seriesNameVal)}" placeholder="z. B. Dune" />
              </div>
              <div class="field">
                <label for="sa-filter">Bibliothek filtern (${selectedCount} ausgewählt)</label>
                <input type="search" id="sa-filter" class="input" value="${esc(query)}" placeholder="Titel oder Autor suchen …" />
              </div>
            </div>

            <div class="series-picker-list" style="max-height:360px;overflow-y:auto;display:flex;flex-direction:column;gap:8px;padding-right:4px;">
              ${filtered.length ? filtered.map((b) => {
                const st = selection.get(b.id) || { selected: false, index: '' };
                return `
                  <div class="file-row" style="gap:10px;align-items:center;">
                    <label class="checkbox-row" style="flex:1;min-width:0;">
                      <input type="checkbox" data-sa-check="${esc(b.id)}" ${st.selected ? 'checked' : ''} />
                      <span class="file-row-info" style="min-width:0;">
                        <span class="file-row-name">${esc(b.title)}</span>
                        <span class="meta-label">${esc((b.authors || []).join(', ') || 'Ohne Autor')}${b.series && b.series.toLowerCase() !== initKey ? ` · aktuell: ${esc(b.series)}` : ''}</span>
                      </span>
                    </label>
                    <input type="number" step="0.5" min="0.5" max="999" class="input" style="width:90px;padding:6px 8px;" placeholder="Band #" aria-label="Bandnummer für ${esc(b.title)}" data-sa-idx="${esc(b.id)}" value="${esc(st.index)}" />
                  </div>`;
              }).join('') : `
                <div class="empty-state">
                  <strong>Keine passenden Bücher gefunden.</strong>
                  <span class="meta-label">${query ? `Für „${esc(query)}“ gibt es keinen Treffer. Suchfeld leeren, um alle Bücher anzuzeigen.` : 'Noch keine Bücher in deiner Bibliothek vorhanden.'}</span>
                  ${query ? '<button type="button" class="btn btn--outline btn--sm" id="sa-clear-filter" style="margin-top:6px;">Suchfeld leeren</button>' : ''}
                </div>`}
            </div>

            <div class="form-actions" style="justify-content:space-between;align-items:center;">
              <span class="meta-label">${selectedCount} ${selectedCount === 1 ? 'Buch' : 'Bücher'} ausgewählt</span>
              <div style="display:flex;gap:8px;">
                <button type="button" class="btn btn--outline btn--sm" id="sa-cancel" title="Ohne Speichern schließen">Abbrechen</button>
                <button type="submit" class="btn btn--primary btn--sm" id="sa-save" title="Serienzuordnung speichern">Serie speichern</button>
              </div>
            </div>
          </form>
        `;

        $('#sa-clear-filter', body)?.addEventListener('click', () => {
          query = '';
          renderPicker();
          $('#sa-filter', body)?.focus();
        });
        $('#sa-name', body)?.addEventListener('input', (e) => { seriesNameVal = e.target.value; });
        const filterEl = $('#sa-filter', body);
        filterEl?.addEventListener('input', (e) => {
          query = e.target.value;
          const pos = e.target.selectionStart;
          renderPicker();
          const again = $('#sa-filter', body);
          if (again) { again.focus(); again.setSelectionRange(pos, pos); }
        });

        body.querySelectorAll('[data-sa-check]').forEach((cb) => {
          cb.addEventListener('change', () => {
            const bid = cb.dataset.saCheck;
            const st = selection.get(bid) || { selected: false, index: '' };
            st.selected = cb.checked;
            if (st.selected && !st.index) {
              // Auto-suggest next sequential volume number.
              const maxNum = [...selection.values()]
                .filter((v) => v.selected && v.index)
                .map((v) => parseFloat(v.index))
                .filter((n) => Number.isFinite(n))
                .reduce((m, n) => Math.max(m, n), 0);
              st.index = String(Math.floor(maxNum) + 1);
            }
            selection.set(bid, st);
            renderPicker();
          });
        });

        body.querySelectorAll('[data-sa-idx]').forEach((inp) => {
          inp.addEventListener('input', () => {
            const bid = inp.dataset.saIdx;
            const st = selection.get(bid) || { selected: false, index: '' };
            st.index = inp.value;
            if (inp.value.trim() && !st.selected) {
              st.selected = true;
              const cb = body.querySelector(`[data-sa-check="${CSS.escape(bid)}"]`);
              if (cb) cb.checked = true;
            }
            selection.set(bid, st);
          });
        });

        $('#sa-cancel', body)?.addEventListener('click', () => closeModal());
        $('#series-assign-form', body)?.addEventListener('submit', async (e) => {
          e.preventDefault();
          const name = seriesNameVal.trim();
          if (!name) {
            toast('Bitte einen Seriennamen eingeben.', 'error');
            $('#sa-name', body)?.focus();
            return;
          }
          const items = [];
          const removeIds = [];
          for (const [bid, st] of selection.entries()) {
            if (st.selected) {
              const num = st.index.trim() ? Number(st.index.replace(',', '.')) : null;
              items.push({ book_id: bid, series_index: Number.isFinite(num) && num > 0 ? num : null });
            } else if (originallyInSeries.has(bid)) {
              removeIds.push(bid);
            }
          }
          const saveBtn = $('#sa-save', body);
          if (saveBtn) saveBtn.disabled = true;
          try {
            await api.assignSeries({ series_name: name, items, remove_book_ids: removeIds });
            applySeriesAssignToState(name, items, removeIds);
            toast(`Serie „${name}“ gespeichert (${items.length} Bücher).`, 'ok');
            closeModal();
            if (location.hash.startsWith('#/book/')) {
              const bid = decodeURIComponent(location.hash.slice('#/book/'.length));
              await renderBookDetail(bid);
            } else {
              refreshOverviewSection();
            }
          } catch (err) {
            toast(err.message, 'error');
            if (saveBtn) saveBtn.disabled = false;
          }
        });
      }

      renderPicker();
    });
  }

  function openBookSeriesDiscoverModal(book) {
    openModal(`Serie prüfen: ${book.title}`, async (body) => {
      const load = async () => {
        body.innerHTML = '<p class="meta-label" role="status" aria-live="polite">Frage Wikidata &amp; OpenLibrary nach Serienteilen ab …</p>';
        try {
          const res = await api.discoverSeries({
            book_id: book.id,
            series: book.series || undefined,
            author: (book.authors || [])[0] || undefined,
          });
          renderSeriesDiscoverContent(body, res, book.series || res.series_name, async () => {
            closeModal();
            await renderBookDetail(book.id);
          });
        } catch (err) {
          body.innerHTML = `
            <div class="alert-box" role="alert">
              <strong>Serienabfrage fehlgeschlagen</strong>
              <span>Ursache: ${esc(err?.message || 'Externe Suche nicht erreichbar.')}</span>
              <div class="form-actions" style="justify-content:flex-start;padding-top:4px;">
                <button type="button" class="btn btn--outline btn--sm" id="bsd-retry">Erneut versuchen</button>
                <button type="button" class="btn btn--outline btn--sm" id="bsd-manual">Manuell zuordnen</button>
              </div>
            </div>`;
          $('#bsd-retry', body)?.addEventListener('click', load);
          $('#bsd-manual', body)?.addEventListener('click', () => openSeriesAssignModal(book.series || ''));
        }
      };
      await load();
    });
  }

  return {
    renderSeriesDiscoverContent,
    openSeriesAssignModal,
    openBookSeriesDiscoverModal,
  };
}
