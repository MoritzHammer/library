// Teil „Verwaltung“ der Buchseite: Besitzart, Sichtbarkeit, Teilen, Gemeinsam lesen, Dateien,
// Cover und Metadaten, Serie, Abgleich, Sync-Diagnose und Geräte, ganz unten „Buch löschen“.
// Aktionen stehen als Zeilen mit Text. Nicht eigene Bücher zeigen nur das, was dort erlaubt ist.

import { api } from './api.js';
import { toastRestorable } from './trash-tool.js';
import { removeBookOffline, downloadBookOffline, getOfflineBookInfo, getOfflineStorageEstimate, getTotalOfflineBytes } from './offline-books.js';
import { mountBookReadEntry } from './group-reads.js';
import { mountEditionsPanel } from './works.js';
import { openCoverModal, openEditMetaModal, openEnrichModal, shareBook, showShareQr } from './book-modals.js';
import { bindSyncPanels, renderSyncPanelsHtml } from './book-sync.js';
import { formatName } from './book-state.js';
import { $, confirmDialog, esc, fmtSize, fmtStars, toast } from './ui.js';

function isOwnBook(book) {
  return book.is_mine !== false;
}

function ownershipButtons(d) {
  const items = [
    ['none', 'Ohne', 'Nicht im eigenen Besitz (z. B. Wunschliste)'],
    ['physical', 'Physisch', 'Gedrucktes Buch im eigenen Regal'],
    ['digital', 'Digital', 'Als E-Book vorhanden'],
    ['both', 'Beides', 'Physisch und als E-Book vorhanden'],
    ['library', 'Bücherei', 'Aus der Bücherei ausgeliehen'],
  ];
  return items.map(([v, label, title]) => `<button type="button" data-own="${v}" aria-pressed="${d.ownership === v}" title="${esc(title)}">${label}</button>`).join('');
}

function fileRowsHtml(book, ctx) {
  const offlineInfo = getOfflineBookInfo(book.id, ctx.currentUsername);
  const own = isOwnBook(book);
  return book.files.map((f) => {
    const isFileOffline = Boolean(offlineInfo && offlineInfo.fileId === f.id);
    const rows = [];
    if (f.format === 'epub') {
      rows.push(`<a class="manage-row" href="#/read/${esc(book.id)}/${esc(f.id)}" title="EPUB im integrierten Browser-Reader öffnen"><span class="manage-row-label">Lesen</span></a>`);
      rows.push(isFileOffline
        ? `<button type="button" class="manage-row" data-offline-remove="${esc(f.id)}" title="Offline gespeichertes Buch entfernen"><span class="manage-row-label">Offline entfernen</span><span class="manage-row-hint">${esc(fmtSize(offlineInfo.bytes))} auf diesem Gerät</span></button>`
        : `<button type="button" class="manage-row" data-offline-save="${esc(f.id)}" title="Alle Kapitel und Bilder dieses EPUBs für die Offline-Nutzung speichern"><span class="manage-row-label">Offline speichern</span></button>`);
    }
    rows.push(`<a class="manage-row" href="${api.fileDownloadUrl(book.id, f.id)}" aria-label="Datei ${esc(f.original_name)} herunterladen"><span class="manage-row-label">Herunterladen</span></a>`);
    if (f.format === 'epub' && own) {
      rows.push(`<button type="button" class="manage-row" data-write-meta="${esc(f.id)}" title="Titel, Autoren, Serie, Sprache, ISBN, Beschreibung und Cover in die Datei schreiben"><span class="manage-row-label">In Datei schreiben</span></button>`);
      rows.push(`<button type="button" class="manage-row" data-repair-check="${esc(f.id)}" title="EPUB auf typische Fehler prüfen, ändert nichts"><span class="manage-row-label">Prüfen</span></button>`);
      if (f.has_original) rows.push(`<button type="button" class="manage-row" data-restore-orig="${esc(f.id)}" title="Die gesicherte Originaldatei zurückholen"><span class="manage-row-label">Original wiederherstellen</span></button>`);
    }
    if (own) rows.push(`<button type="button" class="manage-row manage-row--danger" data-del-file="${esc(f.id)}" title="Datei aus diesem Buch entfernen"><span class="manage-row-label">Entfernen</span></button>`);
    return `
      <div class="file-block">
        <div class="file-row-info">
          <span class="file-row-name">${esc(f.original_name)}</span>
          <span class="meta-label file-meta"><span>${esc(formatName(f.format))}</span><span>${fmtSize(f.file_size)}</span></span>
        </div>
        <div class="manage-list">${rows.join('')}</div>
      </div>`;
  }).join('');
}

export function renderManageHtml(book, ctx) {
  const d = ctx.d;
  const mine = isOwnBook(book);
  const auth = ctx.state.me?.auth_mode && ctx.state.me.auth_mode !== 'none';
  return `
    <section class="panel book-block" aria-label="Besitzart">
      <div class="panel-head"><h2 class="panel-title">Besitzart</h2></div>
      <div class="seg-group" id="ownership-seg" role="group" aria-label="Besitzart">${ownershipButtons(d)}</div>
      <div class="reading-grid book-sub" id="detail-library-due-wrap" ${d.ownership === 'library' || book.library_due_at ? '' : 'hidden'}>
        <div class="field">
          <label for="input-library-due">Bücherei-Leihfrist (Rückgabe bis)</label>
          <input type="date" id="input-library-due" class="input" value="${esc(book.library_due_at || '')}" />
        </div>
        <div class="book-inline-action">
          <a href="${api.bookDueIcsUrl(book.id)}" class="btn btn--outline btn--sm" id="btn-due-ics" ${book.library_due_at ? '' : 'hidden'}>Als Termin (.ics)</a>
        </div>
      </div>
      <div class="reading-grid book-sub" id="detail-lent-wrap" ${d.ownership === 'physical' || d.ownership === 'both' || book.lent_to ? '' : 'hidden'}>
        <div class="field">
          <label for="input-lent-to">Verliehen an</label>
          <input type="text" id="input-lent-to" class="input" maxlength="120" value="${esc(book.lent_to || '')}" placeholder="Name (leer = im eigenen Regal)" />
        </div>
        <div class="field">
          <label for="input-lent-at">Verliehen am</label>
          <input type="date" id="input-lent-at" class="input" value="${esc(book.lent_at || '')}" />
        </div>
        <div class="book-inline-action">
          <button type="button" class="btn btn--outline btn--sm" id="btn-return-lent" title="Buch als zurückerhalten markieren" ${book.lent_to ? '' : 'hidden'}>Zurückerhalten</button>
        </div>
      </div>
    </section>

    <section class="panel book-block" aria-label="Sichtbarkeit">
      <div class="panel-head"><h2 class="panel-title">Sichtbarkeit</h2></div>
      <label class="checkbox-row">
        <input type="checkbox" id="input-private" ${d.private ? 'checked' : ''} />
        <span class="check-text"><span class="check-title">Privat</span><span class="hint">Nicht auf der öffentlichen Seite zeigen.</span></span>
      </label>
      ${mine ? `
      <label class="checkbox-row">
        <input type="checkbox" id="input-shared" ${book.is_shared ? 'checked' : ''} />
        <span class="check-text"><span class="check-title">Für andere freigeben</span><span class="hint">In der Bibliothek sichtbar. Ohne Haken siehst nur du dieses Buch. Der Lesekreis ist getrennt.</span></span>
      </label>
      ${auth ? `
      <div class="field book-sub">
        <label for="input-internal-vis">Sichtbarkeit im Lesekreis</label>
        <select id="input-internal-vis" class="select" style="width:100%;">
          <option value="inherit" ${(book.internal_visibility || 'inherit') === 'inherit' ? 'selected' : ''}>Wie globale Lesekreis-Einstellung</option>
          <option value="private" ${book.internal_visibility === 'private' ? 'selected' : ''}>Privat (im Lesekreis verbergen)</option>
          <option value="internal" ${book.internal_visibility === 'internal' ? 'selected' : ''}>Im Lesekreis sichtbar</option>
        </select>
      </div>` : ''}` : ''}
    </section>

    ${mine ? `
    <section class="panel book-block" aria-label="Ausgaben">
      <details class="book-fold" id="detail-editions-fold">
        <summary>Ausgaben dieses Werks</summary>
        <div id="detail-editions-panel"></div>
      </details>
    </section>

    <section class="panel book-block" aria-label="Teilen">
      <details class="book-fold" open>
        <summary>Teilen &amp; QR-Code</summary>
        <div class="manage-list" style="margin-top:10px;">
          <button type="button" class="manage-row" id="btn-share-book"><span class="manage-row-label">Link teilen</span><span class="manage-row-hint">Öffentliche Buchseite als Link</span></button>
          <button type="button" class="manage-row" id="btn-share-qr"><span class="manage-row-label">QR-Code anzeigen</span><span class="manage-row-hint">Zum Scannen, mit Widerruf</span></button>
        </div>
      </details>
    </section>` : ''}

    ${auth ? `
    <section class="panel book-block" aria-label="Gemeinsam lesen">
      <details class="book-fold" open>
        <summary>Gemeinsam lesen</summary>
        <div style="margin-top:10px;">
          <div id="detail-circle-peers" class="circle-peers-row" hidden></div>
          <div id="detail-group-read" class="group-read-entry" hidden></div>
        </div>
      </details>
    </section>` : ''}

    <section class="panel book-block" aria-label="E-Book-Dateien">
      <div class="panel-head">
        <h2 class="panel-title">Dateien</h2>
        <span class="meta-label">${book.files.length}</span>
      </div>
      ${book.files.length ? `
        <div class="file-list" id="detail-files-list">
          ${fileRowsHtml(book, ctx)}
        </div>
        <p class="meta-label" id="detail-offline-summary" style="margin-top:8px;" hidden></p>
      ` : `
        <p class="meta-label book-sub">Noch keine E-Book-Datei hinterlegt.</p>
      `}
      ${mine ? `
      <div class="manage-list book-sub">
        <button type="button" class="manage-row" id="btn-attach-file"><span class="manage-row-label">Datei hochladen</span><span class="manage-row-hint">EPUB, MOBI oder AZW3</span></button>
        <input type="file" id="attach-file-input" multiple hidden />
        ${(ctx.state.me?.is_admin && book.files.some((f) => f.format === 'epub' || f.format === 'mobi'))
          ? `<button type="button" class="manage-row" id="btn-queue-drop-book"><span class="manage-row-label">Als .mobi in die öffentliche Ablage</span><span class="manage-row-hint">Wird über Nacht konvertiert</span></button>`
          : ''}
      </div>` : ''}
    </section>

    ${mine ? `
    <section class="panel book-block" aria-label="Cover und Metadaten">
      <div class="panel-head"><h2 class="panel-title">Cover &amp; Metadaten</h2></div>
      <div class="manage-list">
        <button type="button" class="manage-row" id="btn-change-cover"><span class="manage-row-label">Cover ändern</span></button>
        <button type="button" class="manage-row" id="btn-edit-meta"><span class="manage-row-label">Metadaten bearbeiten</span></button>
        <button type="button" class="manage-row" id="btn-enrich-meta"><span class="manage-row-label">Metadaten abgleichen</span><span class="manage-row-hint">Aus Google Books, DNB oder OpenLibrary</span></button>
      </div>
    </section>

    <section class="panel book-block" aria-label="Serie">
      <div class="panel-head"><h2 class="panel-title">Serie</h2></div>
      <div class="manage-list">
        <button type="button" class="manage-row" id="btn-book-assign-series"><span class="manage-row-label">Serie wählen</span><span class="manage-row-hint">Bücher zur Serie auswählen</span></button>
        <button type="button" class="manage-row" id="btn-book-discover-series"><span class="manage-row-label">Serie prüfen</span></button>
      </div>
    </section>` : ''}

    <details class="panel book-block manage-more book-fold" id="detail-manage-more">
      <summary class="book-fold-head">Sync-Diagnose und Geräte</summary>
      ${renderSyncPanelsHtml(book, ctx)}
    </details>

    ${mine ? `
    <div class="manage-danger">
      <button type="button" class="btn btn--danger" id="btn-delete-book" title="Buch löschen">Buch löschen</button>
    </div>` : ''}`;
}

export function bindManage(ctx) {
  const { book, d } = ctx;
  const root = ctx.viewRoot;
  const isMounted = ctx.isMounted;
  const q = (sel) => $(sel, root);
  const todayStr = () => {
    const n = new Date();
    return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`;
  };

  // ─── Besitzart ───
  function syncOwnershipSeg() {
    root.querySelector('#ownership-seg')?.querySelectorAll('[data-own]').forEach((b) => {
      b.setAttribute('aria-pressed', String(b.dataset.own === d.ownership));
    });
  }
  ctx.syncOwnershipSeg = syncOwnershipSeg;

  function syncOwnershipSubfields() {
    const dueWrap = q('#detail-library-due-wrap');
    const dueEl = q('#input-library-due');
    const dueIcsBtn = q('#btn-due-ics');
    const lentWrap = q('#detail-lent-wrap');
    const lentToEl = q('#input-lent-to');
    const returnLentBtn = q('#btn-return-lent');
    if (dueWrap) dueWrap.hidden = !(d.ownership === 'library' || Boolean(dueEl?.value));
    if (dueIcsBtn) dueIcsBtn.hidden = !dueEl?.value;
    if (lentWrap) lentWrap.hidden = !(d.ownership === 'physical' || d.ownership === 'both' || Boolean(lentToEl?.value.trim()));
    if (returnLentBtn) returnLentBtn.hidden = !lentToEl?.value.trim();
  }
  ctx.syncOwnershipSubfields = syncOwnershipSubfields;

  root.querySelector('#ownership-seg')?.querySelectorAll('[data-own]').forEach((btn) => {
    btn.addEventListener('click', () => {
      d.ownership = btn.dataset.own;
      syncOwnershipSeg();
      syncOwnershipSubfields();
      ctx.syncDetailPriorityUi();
      ctx.saveReadingState(true, false);
    });
  });

  q('#input-library-due')?.addEventListener('change', () => {
    syncOwnershipSubfields();
    ctx.saveReadingState(true, false);
  });
  const lentToEl = q('#input-lent-to');
  const lentAtEl = q('#input-lent-at');
  lentToEl?.addEventListener('blur', () => {
    if (lentToEl.value.trim() && lentAtEl && !lentAtEl.value) lentAtEl.value = todayStr();
    syncOwnershipSubfields();
    ctx.saveReadingState(true, false);
  });
  lentAtEl?.addEventListener('change', () => ctx.saveReadingState(true, false));
  q('#btn-return-lent')?.addEventListener('click', () => {
    if (lentToEl) lentToEl.value = '';
    if (lentAtEl) lentAtEl.value = '';
    syncOwnershipSubfields();
    ctx.saveReadingState(false, false);
  });

  // ─── Sichtbarkeit ───
  q('#input-private')?.addEventListener('change', (e) => {
    d.private = e.target.checked;
    ctx.saveReadingState(true, false);
  });

  q('#input-shared')?.addEventListener('change', async (e) => {
    const box = e.target;
    const want = box.checked;
    box.disabled = true;
    try {
      const saved = await api.setBookSharing(book.id, want);
      if (!isMounted()) return;
      book.is_shared = Boolean(saved.is_shared);
      toast(book.is_shared ? 'Buch für andere Nutzer freigegeben.' : 'Buch ist wieder nur für dich sichtbar.', 'ok');
    } catch (err) {
      box.checked = !want;
      toast(err.message, 'error');
    } finally {
      box.disabled = false;
    }
  });

  q('#input-internal-vis')?.addEventListener('change', async (e) => {
    const sel = e.target;
    const prev = book.internal_visibility || 'inherit';
    const next = sel.value;
    sel.disabled = true;
    try {
      await api.setBookInternalVisibility(book.id, next);
      if (!isMounted()) return;
      book.internal_visibility = next;
      toast('Lesekreis-Sichtbarkeit gespeichert.', 'ok');
    } catch (err) {
      sel.value = prev;
      toast(err.message, 'error');
    } finally {
      sel.disabled = false;
    }
  });

  // ─── Teilen ───
  q('#btn-share-book')?.addEventListener('click', () => shareBook(book));
  q('#btn-share-qr')?.addEventListener('click', () => showShareQr(book));

  // ─── Lesekreis ───
  const auth = ctx.state.me?.auth_mode && ctx.state.me.auth_mode !== 'none';
  if (auth) {
    const peersBox = q('#detail-circle-peers');
    if (peersBox) {
      api.circleBookPeers(book.id).then((peers) => {
        if (!isMounted() || !Array.isArray(peers) || !peers.length) return;
        peersBox.hidden = false;
        peersBox.innerHTML = `<span class="meta-label">Auch im Lesekreis bei</span>` + peers.map((p) => {
          const name = (p.display_name && p.display_name.trim()) ? p.display_name.trim() : p.username;
          const stars = p.rating ? ` (${fmtStars(p.rating)})` : '';
          return `<a href="#/circle" class="chip-meta">${esc(name)}${esc(stars)}</a>`;
        }).join('');
      }).catch(() => {});
    }
    mountBookReadEntry(q('#detail-group-read'), book, { toast, isMounted }).catch(() => {});
  }

  // ─── Dateien ───
  async function updateOfflineSummary() {
    const summaryEl = q('#detail-offline-summary');
    if (!summaryEl || !isMounted()) return;
    const totalBytes = getTotalOfflineBytes(ctx.currentUsername);
    const est = await getOfflineStorageEstimate(ctx.currentUsername);
    if (!isMounted()) return;
    if (totalBytes <= 0 && !est.warning) {
      summaryEl.hidden = true;
      summaryEl.textContent = '';
      return;
    }
    const parts = [];
    if (totalBytes > 0) parts.push(`Offline-Speicher belegt: ${fmtSize(totalBytes)}`);
    if (est.warning) parts.push(est.warning);
    summaryEl.hidden = false;
    summaryEl.textContent = parts.join(', ');
  }

  // Ergebnis der Prüfung unter der Datei. „Reparieren“ erscheint nur bei behebbaren Befunden.
  function showRepairReport(rowEl, fileId, rep) {
    if (!rowEl) return;
    rowEl.nextElementSibling?.classList.contains('file-repair-report') && rowEl.nextElementSibling.remove();
    const items = rep.issues.length
      ? rep.issues.map((i) => `<li>${i.fixed ? 'Behebbar' : 'Nicht automatisch behebbar'}: ${esc(i.detail)}</li>`).join('')
      : '<li>Keine Probleme gefunden.</li>';
    const box = document.createElement('div');
    box.className = 'file-repair-report';
    box.innerHTML = `
      <p class="meta-label">${rep.fixable} ${rep.fixable === 1 ? 'Problem' : 'Probleme'} behebbar, ${rep.unfixable} nicht automatisch behebbar</p>
      <ul class="meta-label" style="margin:6px 0 8px 18px;">${items}</ul>
      ${rep.fixable ? `<button type="button" class="btn btn--primary btn--sm" data-repair-apply="${esc(fileId)}" title="Behebbare Probleme korrigieren, das Original bleibt als Sicherung erhalten">Reparieren</button>` : ''}`;
    rowEl.after(box);
    box.querySelector('[data-repair-apply]')?.addEventListener('click', async (ev) => {
      ev.currentTarget.disabled = true;
      try {
        const res = await api.applyFileRepair(book.id, fileId);
        toast(res.message, 'ok');
        if (isMounted()) ctx.rerender();
      } catch (err) {
        ev.currentTarget.disabled = false;
        toast(err.message, 'error');
      }
    });
  }

  function refreshFileList() {
    const listEl = q('#detail-files-list');
    if (!listEl || !isMounted()) return;
    listEl.innerHTML = fileRowsHtml(book, ctx);
    bindFileListHandlers();
    updateOfflineSummary();
  }

  function bindFileListHandlers() {
    const listEl = q('#detail-files-list');
    if (!listEl) return;

    listEl.querySelectorAll('[data-write-meta]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const ok = await confirmDialog({
          title: 'Metadaten in EPUB schreiben',
          message: 'Die aktuellen Metadaten werden in die EPUB-Datei geschrieben. Das Original bleibt als Sicherung erhalten.',
          confirmLabel: 'Metadaten schreiben',
        });
        if (!ok) return;
        btn.disabled = true;
        try {
          const res = await api.writeFileMetadata(book.id, btn.dataset.writeMeta);
          toast(res.message, 'ok');
          if (isMounted()) ctx.rerender();
        } catch (err) {
          btn.disabled = false;
          toast(err.message, 'error');
        }
      });
    });

    listEl.querySelectorAll('[data-restore-orig]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const ok = await confirmDialog({
          title: 'Original wiederherstellen',
          message: 'Die Datei wird auf das gesicherte Original zurückgesetzt. Änderungen aus der Bibliothek in der Datei gehen dabei verloren.',
          confirmLabel: 'Original wiederherstellen',
          danger: true,
        });
        if (!ok) return;
        try {
          await api.restoreFileOriginal(book.id, btn.dataset.restoreOrig);
          toast('Original wiederhergestellt.', 'ok');
          if (isMounted()) ctx.rerender();
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    });

    listEl.querySelectorAll('[data-repair-check]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          const rep = await api.checkFileRepair(book.id, btn.dataset.repairCheck);
          showRepairReport(btn.closest('.file-block'), btn.dataset.repairCheck, rep);
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    });

    listEl.querySelectorAll('[data-del-file]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const ok = await confirmDialog({
          title: 'Datei entfernen',
          message: 'Diese Datei wird endgültig entfernt. Der Bucheintrag bleibt erhalten.',
          confirmLabel: 'Datei entfernen',
          danger: true,
        });
        if (!ok) return;
        const delId = btn.dataset.delFile;
        try {
          await api.deleteFile(book.id, delId);
          const curOff = getOfflineBookInfo(book.id, ctx.currentUsername);
          if (curOff && curOff.fileId === delId) {
            await removeBookOffline(book.id, { username: ctx.currentUsername }).catch(() => {});
          }
          toast('Datei entfernt.', 'ok');
          if (isMounted()) ctx.rerender();
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    });

    listEl.querySelectorAll('[data-offline-save]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const fileId = btn.dataset.offlineSave;
        const actionsEl = btn.parentElement;
        const controller = new AbortController();
        btn.disabled = true;
        btn.querySelector('.manage-row-label').textContent = 'Speichere … 0%';
        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'manage-row';
        cancelBtn.innerHTML = '<span class="manage-row-label">Abbrechen</span>';
        cancelBtn.title = 'Laufenden Offline-Download abbrechen';
        cancelBtn.addEventListener('click', () => {
          cancelBtn.disabled = true;
          controller.abort();
        });
        if (actionsEl) actionsEl.insertBefore(cancelBtn, btn.nextSibling);

        try {
          const info = await downloadBookOffline(
            book.id,
            fileId,
            (p) => {
              if (!isMounted()) return;
              if (p.chaptersTotal > 0 && p.phase === 'chapters') {
                btn.querySelector('.manage-row-label').textContent = `Speichere … ${p.percent}% (${p.chaptersDone}/${p.chaptersTotal})`;
              } else if (p.assetsTotal > 0 && p.phase === 'assets') {
                btn.querySelector('.manage-row-label').textContent = `Speichere … ${p.percent}% (Bilder ${p.assetsDone}/${p.assetsTotal})`;
              } else {
                btn.querySelector('.manage-row-label').textContent = `Speichere … ${p.percent}%`;
              }
            },
            { title: book.title, username: ctx.currentUsername, signal: controller.signal },
          );
          if (!isMounted()) return;
          refreshFileList();
          toast(`„${book.title}“ offline gespeichert (${fmtSize(info.bytes)}).`, 'ok');
          if (info.storageWarning) {
            toast(info.storageWarning, 'info', { duration: 7000 });
          }
        } catch (err) {
          if (!isMounted()) return;
          cancelBtn.remove();
          btn.disabled = false;
          btn.querySelector('.manage-row-label').textContent = 'Offline speichern';
          toast(err?.message || 'Offline-Download fehlgeschlagen.', controller.signal.aborted ? 'info' : 'error');
        }
      });
    });

    listEl.querySelectorAll('[data-offline-remove]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          await removeBookOffline(book.id, { username: ctx.currentUsername });
          if (!isMounted()) return;
          refreshFileList();
          toast(`Offline-Daten für „${book.title}“ entfernt.`, 'ok');
        } catch (err) {
          if (!isMounted()) return;
          btn.disabled = false;
          toast(err?.message || 'Offline-Daten konnten nicht entfernt werden.', 'error');
        }
      });
    });
  }

  bindFileListHandlers();
  updateOfflineSummary();

  q('#btn-attach-file')?.addEventListener('click', () => {
    q('#attach-file-input')?.click();
  });
  q('#attach-file-input')?.addEventListener('change', async (e) => {
    const files = [...(e.target.files || [])];
    e.target.value = '';
    if (!files.length) return;
    try {
      const res = await api.uploadBooks(files, book.id);
      const okCount = res.filter((r) => r.ok).length;
      const errors = res.filter((r) => !r.ok).map((r) => `${r.filename}: ${r.error}`);
      if (okCount) toast(`${okCount} Datei(en) hinzugefügt.`, 'ok');
      if (errors.length) toast(errors.join(' | '), 'error');
      if (isMounted()) ctx.rerender();
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  // ─── Cover, Metadaten, Serie, Abgleich ───
  q('#btn-change-cover')?.addEventListener('click', () => openCoverModal(book, ctx));
  q('#btn-edit-meta')?.addEventListener('click', () => openEditMetaModal(book, ctx));
  q('#btn-book-discover-series')?.addEventListener('click', () => ctx.openBookSeriesDiscoverModal(book));
  q('#btn-book-assign-series')?.addEventListener('click', () => ctx.openSeriesAssignModal(book.series || ''));
  q('#btn-enrich-meta')?.addEventListener('click', () => openEnrichModal(book, ctx));

  q('#btn-queue-drop-book')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      await api.adminDropFromLibrary({ book_id: book.id, mode: 'queue' });
      toast('Buch für die Nacht-Konvertierung (.mobi Ablage) eingereiht.', 'ok');
      btn.querySelector('.manage-row-label').textContent = 'In Ablage-Queue';
    } catch (err) {
      toast(err.message, 'error');
      btn.disabled = false;
    }
  });

  q('#btn-delete-book')?.addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: 'Buch löschen',
      message: `„${book.title}“ samt Dateien löschen? Im Papierkorb bleibt es 30 Tage wiederherstellbar.`,
      confirmLabel: 'Buch löschen',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.deleteBook(book.id);
      await removeBookOffline(book.id, { username: ctx.currentUsername }).catch(() => {});
      toastRestorable('Buch gelöscht.', book.id, async () => {
        await ctx.refreshLibrary();
        const hash = `#/book/${encodeURIComponent(book.id)}`;
        if (location.hash === hash) window.dispatchEvent(new Event('hashchange'));
        else location.hash = hash;
      });
      await ctx.refreshLibrary();
      location.hash = '#/';
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  // ─── Sync-Diagnose und Geräte: erst laden, wenn der Bereich geöffnet wird ───
  const editionsFold = q('#detail-editions-fold');
  let editionsMounted = false;
  editionsFold?.addEventListener('toggle', () => {
    if (!editionsFold.open || editionsMounted) return;
    editionsMounted = true;
    const box = q('#detail-editions-panel');
    if (box) mountEditionsPanel(box, book.id, { isMounted, onChange: () => ctx.refreshLibrary() }).catch(() => {});
  });

  const sync = bindSyncPanels(ctx);
  const more = q('#detail-manage-more');
  more?.addEventListener('toggle', () => {
    if (more.open) sync.onShow();
  });

  return {
    onShow() {},
  };
}
