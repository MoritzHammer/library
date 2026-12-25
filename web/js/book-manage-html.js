// Buchseite, Teil Verwaltung: Aufbau der Seite.
import { html } from '/kit/js/dom.js';
import { api } from './api.js';
import { getOfflineBookInfo } from './offline-books.js';
import { renderSyncPanelsHtml } from './book-sync.js';
import { formatName } from './book-state.js';
import { fmtSize } from './ui.js';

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
  return items.map(([v, label, title]) => html`<button type="button" data-own="${v}" aria-pressed="${d.ownership === v}" title="${title}">${label}</button>`);
}

export function fileRowsHtml(book, ctx) {
  const offlineInfo = getOfflineBookInfo(book.id, ctx.currentUsername);
  const own = isOwnBook(book);
  return book.files.map((f) => {
    const isFileOffline = Boolean(offlineInfo && offlineInfo.fileId === f.id);
    const rows = [];
    if (f.format === 'epub') {
      rows.push(html`<a class="manage-row" href="#/read/${book.id}/${f.id}" title="EPUB im integrierten Browser-Reader öffnen"><span class="manage-row-label">Lesen</span></a>`);
      rows.push(isFileOffline
        ? html`<button type="button" class="manage-row" data-offline-remove="${f.id}" title="Offline gespeichertes Buch entfernen"><span class="manage-row-label">Offline entfernen</span><span class="manage-row-hint">${fmtSize(offlineInfo.bytes)} auf diesem Gerät</span></button>`
        : html`<button type="button" class="manage-row" data-offline-save="${f.id}" title="Alle Kapitel und Bilder dieses EPUBs für die Offline-Nutzung speichern"><span class="manage-row-label">Offline speichern</span></button>`);
    }
    rows.push(html`<a class="manage-row" href="${api.fileDownloadUrl(book.id, f.id)}" aria-label="Datei ${f.original_name} herunterladen"><span class="manage-row-label">Herunterladen</span></a>`);
    if (f.format === 'epub' && own) {
      rows.push(html`<button type="button" class="manage-row" data-write-meta="${f.id}" title="Titel, Autoren, Serie, Sprache, ISBN, Beschreibung und Cover in die Datei schreiben"><span class="manage-row-label">In Datei schreiben</span></button>`);
      rows.push(html`<button type="button" class="manage-row" data-repair-check="${f.id}" title="EPUB auf typische Fehler prüfen, ändert nichts"><span class="manage-row-label">Prüfen</span></button>`);
      if (f.has_original) rows.push(html`<button type="button" class="manage-row" data-restore-orig="${f.id}" title="Die gesicherte Originaldatei zurückholen"><span class="manage-row-label">Original wiederherstellen</span></button>`);
    }
    if (own) rows.push(html`<button type="button" class="manage-row manage-row--danger" data-del-file="${f.id}" title="Datei aus diesem Buch entfernen"><span class="manage-row-label">Entfernen</span></button>`);
    return html`
      <div class="file-block">
        <div class="file-row-info">
          <span class="file-row-name">${f.original_name}</span>
          <span class="meta-label file-meta"><span>${formatName(f.format)}</span><span>${fmtSize(f.file_size)}</span></span>
        </div>
        <div class="manage-list">${rows}</div>
      </div>`;
  });
}

export function renderManageHtml(book, ctx) {
  const d = ctx.d;
  const mine = isOwnBook(book);
  const auth = ctx.state.me?.auth_mode && ctx.state.me.auth_mode !== 'none';
  return html`
    <section class="panel book-block" aria-label="Besitzart">
      <div class="panel-head"><h2 class="panel-title">Besitzart</h2></div>
      <div class="seg-group" id="ownership-seg" role="group" aria-label="Besitzart">${ownershipButtons(d)}</div>
      <div class="reading-grid book-sub" id="detail-library-due-wrap" ${d.ownership === 'library' || book.library_due_at ? '' : 'hidden'}>
        <div class="field">
          <label for="input-library-due">Bücherei-Leihfrist (Rückgabe bis)</label>
          <input type="date" id="input-library-due" class="input" value="${book.library_due_at || ''}" />
        </div>
        <div class="book-inline-action">
          <a href="${api.bookDueIcsUrl(book.id)}" class="btn btn--outline btn--sm" id="btn-due-ics" ${book.library_due_at ? '' : 'hidden'}>Als Termin (.ics)</a>
        </div>
      </div>
      <div class="reading-grid book-sub" id="detail-lent-wrap" ${d.ownership === 'physical' || d.ownership === 'both' || book.lent_to ? '' : 'hidden'}>
        <div class="field">
          <label for="input-lent-to">Verliehen an</label>
          <input type="text" id="input-lent-to" class="input" maxlength="120" value="${book.lent_to || ''}" placeholder="Name (leer = im eigenen Regal)" />
        </div>
        <div class="field">
          <label for="input-lent-at">Verliehen am</label>
          <input type="date" id="input-lent-at" class="input" value="${book.lent_at || ''}" />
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
      ${mine ? html`
      <label class="checkbox-row">
        <input type="checkbox" id="input-shared" ${book.is_shared ? 'checked' : ''} />
        <span class="check-text"><span class="check-title">Für andere freigeben</span><span class="hint">In der Bibliothek sichtbar. Ohne Haken siehst nur du dieses Buch. Der Lesekreis ist getrennt.</span></span>
      </label>
      ${auth ? html`
      <div class="field book-sub">
        <label for="input-internal-vis">Sichtbarkeit im Lesekreis</label>
        <select id="input-internal-vis" class="select u-w-full">
          <option value="inherit" ${(book.internal_visibility || 'inherit') === 'inherit' ? 'selected' : ''}>Wie globale Lesekreis-Einstellung</option>
          <option value="private" ${book.internal_visibility === 'private' ? 'selected' : ''}>Privat (im Lesekreis verbergen)</option>
          <option value="internal" ${book.internal_visibility === 'internal' ? 'selected' : ''}>Im Lesekreis sichtbar</option>
        </select>
      </div>` : ''}` : ''}
    </section>

    ${mine ? html`
    <section class="panel book-block" aria-label="Ausgaben">
      <details class="book-fold" id="detail-editions-fold">
        <summary>Ausgaben dieses Werks</summary>
        <div id="detail-editions-panel"></div>
      </details>
    </section>

    <section class="panel book-block" aria-label="Teilen">
      <details class="book-fold" open>
        <summary>Teilen &amp; QR-Code</summary>
        <div class="manage-list u-mt-s2">
          <button type="button" class="manage-row" id="btn-share-book"><span class="manage-row-label">Link teilen</span><span class="manage-row-hint">Öffentliche Buchseite als Link</span></button>
          <button type="button" class="manage-row" id="btn-share-qr"><span class="manage-row-label">QR-Code anzeigen</span><span class="manage-row-hint">Zum Scannen, mit Widerruf</span></button>
        </div>
      </details>
    </section>` : ''}

    ${auth ? html`
    <section class="panel book-block" aria-label="Gemeinsam lesen">
      <details class="book-fold" open>
        <summary>Gemeinsam lesen</summary>
        <div class="u-mt-s2">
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
      ${book.files.length ? html`
        <div class="file-list" id="detail-files-list">
          ${fileRowsHtml(book, ctx)}
        </div>
        <p class="meta-label u-mt-s2" id="detail-offline-summary" hidden></p>
      ` : html`
        <p class="meta-label book-sub">Noch keine E-Book-Datei hinterlegt.</p>
      `}
      ${mine ? html`
      <div class="manage-list book-sub">
        <button type="button" class="manage-row" id="btn-attach-file"><span class="manage-row-label">Datei hochladen</span><span class="manage-row-hint">EPUB, MOBI oder AZW3</span></button>
        <input type="file" id="attach-file-input" multiple hidden />
        ${(ctx.state.me?.is_admin && book.files.some((f) => f.format === 'epub' || f.format === 'mobi'))
          ? html`<button type="button" class="manage-row" id="btn-queue-drop-book"><span class="manage-row-label">Als .mobi in die öffentliche Ablage</span><span class="manage-row-hint">Wird über Nacht konvertiert</span></button>`
          : ''}
      </div>` : ''}
    </section>

    ${mine ? html`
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

    ${mine ? html`
    <div class="manage-danger">
      <button type="button" class="btn btn--danger" id="btn-delete-book" title="Buch löschen">Buch löschen</button>
    </div>` : ''}`;
}
