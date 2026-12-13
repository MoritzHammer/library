// Built-in lightweight EPUB reader (inspired by Tome & Stump).
import { api } from './api.js';
import { formatDateTime } from './dates.js';
import {
  flushPending, onProgressStatus, pendingFor, queueProgress, resolveConflict,
} from './progress-sync.js';

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

export async function mountReader(container, { bookId, fileId, onProgressSaved }) {
  container.innerHTML = '<div class="state-box"><p class="meta-label">Öffne EPUB-Reader …</p></div>';
  // Vor allen Netzwerkzugriffen lesen: Eine parallel laufende Übertragung beim
  // App-Start darf den lokal jüngsten Stand nicht verdrängen.
  const pending = pendingFor(bookId);

  let book;
  let toc;
  try {
    [book, toc] = await Promise.all([api.getBook(bookId), api.readerToc(bookId, fileId)]);
  } catch (err) {
    container.innerHTML = `
      <div class="state-box">
        <h1 class="serif-heading">EPUB konnte nicht geöffnet werden.</h1>
        <p class="body-copy">${esc(err.message)}</p>
        <div class="form-actions">
          <button type="button" class="btn btn--outline" id="reader-retry" title="EPUB erneut laden">Erneut versuchen</button>
          <a href="#/book/${esc(bookId)}" class="btn btn--primary">Zurück zum Buch</a>
        </div>
      </div>`;
    container.querySelector('#reader-retry')?.addEventListener('click', () => {
      mountReader(container, { bookId, fileId, onProgressSaved });
    });
    return () => {};
  }

  // Ein vorgemerkter, noch nicht bestätigter Stand dieses Geräts ist der jüngste lokale Stand.
  const startChapter = pending && pending.fileId === fileId ? pending.chapter : (book.current_chapter || 0);
  let currentIdx = Math.min(Math.max(0, startChapter), Math.max(0, toc.total_chapters - 1));
  let fontSize = Number(localStorage.getItem('mh_reader_fs') || '18');

  container.innerHTML = `
    <div class="reader-shell">
      <div class="reader-bar">
        <a href="#/book/${esc(bookId)}" class="btn btn--outline btn--sm"><span aria-hidden="true">←</span> Buchdetails</a>
        <div class="reader-bar-center">
          <select id="reader-toc-select" class="select" aria-label="Kapitel auswählen">
            ${toc.chapters.map((c) => `<option value="${c.index}">${esc(c.title)}</option>`).join('')}
          </select>
        </div>
        <div class="reader-bar-right">
          <span class="meta-label reader-sync" id="reader-sync" role="status" aria-live="polite"></span>
          <button type="button" class="icon-btn" id="reader-fs-dec" aria-label="Schrift verkleinern" title="Schriftgröße verkleinern">A−</button>
          <button type="button" class="icon-btn" id="reader-fs-inc" aria-label="Schrift vergrößern" title="Schriftgröße vergrößern">A+</button>
        </div>
      </div>

      <div id="reader-conflict" hidden></div>
      <article class="reader-page" id="reader-content" style="font-size:${fontSize}px;">
        <p class="meta-label">Lade Kapitel …</p>
      </article>

      <div class="reader-foot">
        <button type="button" class="btn btn--outline" id="reader-prev" title="Zum vorherigen Kapitel blättern"><span aria-hidden="true">←</span> Vorheriges Kapitel</button>
        <span class="meta-label" id="reader-pos"></span>
        <button type="button" class="btn btn--primary" id="reader-next" title="Zum nächsten Kapitel blättern">Nächstes Kapitel <span aria-hidden="true">→</span></button>
      </div>
    </div>
  `;

  const contentEl = container.querySelector('#reader-content');
  const tocSelect = container.querySelector('#reader-toc-select');
  const prevBtn = container.querySelector('#reader-prev');
  const nextBtn = container.querySelector('#reader-next');
  const posEl = container.querySelector('#reader-pos');
  const syncEl = container.querySelector('#reader-sync');
  const conflictEl = container.querySelector('#reader-conflict');

  function showSync(text, kind = '') {
    syncEl.textContent = text;
    syncEl.dataset.state = kind;
  }

  function showConflict(server) {
    const serverCh = Number.isInteger(server?.current_chapter) ? server.current_chapter : null;
    const when = server?.updated_at ? ` (Stand ${esc(formatDateTime(server.updated_at))})` : '';
    conflictEl.hidden = false;
    conflictEl.innerHTML = `
      <div class="alert-box" role="alert">
        <strong>Neuerer Lesestand auf einem anderen Gerät</strong>
        <span>Dort: ${serverCh !== null ? `Kapitel ${serverCh + 1}` : 'unbekannt'}${when}. Hier: Kapitel ${currentIdx + 1}.</span>
        <div class="form-actions" style="margin-top:6px;">
          <button type="button" class="btn btn--primary btn--sm" id="reader-keep-local" title="Aktuellen Lesestand dieses Geräts behalten">Hier weiterlesen</button>
          ${serverCh !== null ? `<button type="button" class="btn btn--outline btn--sm" id="reader-use-server" title="Zum neueren Lesestand des anderen Geräts springen">Zu Kapitel ${serverCh + 1} springen</button>` : ''}
        </div>
      </div>`;
    conflictEl.querySelector('#reader-keep-local')?.addEventListener('click', async () => {
      conflictEl.hidden = true;
      showSync('Speichere …', 'pending');
      await resolveConflict(bookId, 'keep-local');
    });
    conflictEl.querySelector('#reader-use-server')?.addEventListener('click', async () => {
      conflictEl.hidden = true;
      await resolveConflict(bookId, 'use-server');
      loadChapter(serverCh, { save: false });
    });
  }

  const offStatus = onProgressStatus((id, st) => {
    if (id !== bookId) return;
    if (st.state === 'saved') {
      showSync('Lesestand gespeichert', 'saved');
      if (onProgressSaved) onProgressSaved();
    } else if (st.state === 'pending') {
      showSync(navigator.onLine === false || !st.message
        ? 'Lesestand vorgemerkt, wird übertragen, sobald du online bist'
        : 'Lesestand noch nicht gespeichert, neuer Versuch folgt', 'pending');
    } else if (st.state === 'conflict') {
      showSync('Lesestand nicht übernommen: Konflikt', 'conflict');
      showConflict(st.server);
    } else if (st.state === 'rejected') {
      showSync(`Lesestand nicht gespeichert: ${st.message || 'Fehler'}`, 'error');
    }
  });

  async function loadChapter(idx, { save = true } = {}) {
    if (idx < 0 || idx >= toc.total_chapters) return;
    currentIdx = idx;
    tocSelect.value = String(idx);
    prevBtn.disabled = idx === 0;
    nextBtn.disabled = idx >= toc.total_chapters - 1;
    posEl.textContent = `Kapitel ${idx + 1} / ${toc.total_chapters}`;
    contentEl.innerHTML = '<p class="meta-label">Lade Kapitel …</p>';
    try {
      const ch = await api.readerChapter(bookId, fileId, idx);
      contentEl.innerHTML = ch.html || '<p class="body-copy">(Leeres Kapitel)</p>';
      window.scrollTo({ top: 0, behavior: 'smooth' });
      if (save) {
        // Erst vormerken (dauerhaft), dann übertragen. Erfolg meldet erst die Serverbestätigung.
        if (!queueProgress({ bookId, fileId, chapter: idx, totalChapters: toc.total_chapters })) {
          showSync('Lesestand kann in diesem Browser nicht vorgemerkt werden', 'error');
        }
        flushPending();
      }
    } catch (err) {
      contentEl.innerHTML = `
        <div class="alert-box">
          <span>${esc(err.message)}</span>
          <button type="button" class="btn btn--outline btn--sm" id="reader-ch-retry" style="align-self:flex-start;" title="Kapitel erneut laden">Erneut versuchen</button>
        </div>`;
      contentEl.querySelector('#reader-ch-retry')?.addEventListener('click', () => loadChapter(idx));
    }
  }

  tocSelect.addEventListener('change', (e) => loadChapter(Number(e.target.value)));
  prevBtn.addEventListener('click', () => loadChapter(currentIdx - 1));
  nextBtn.addEventListener('click', () => loadChapter(currentIdx + 1));

  container.querySelector('#reader-fs-dec').addEventListener('click', () => {
    fontSize = Math.max(14, fontSize - 2);
    contentEl.style.fontSize = `${fontSize}px`;
    try { localStorage.setItem('mh_reader_fs', String(fontSize)); } catch {}
  });
  container.querySelector('#reader-fs-inc').addEventListener('click', () => {
    fontSize = Math.min(28, fontSize + 2);
    contentEl.style.fontSize = `${fontSize}px`;
    try { localStorage.setItem('mh_reader_fs', String(fontSize)); } catch {}
  });

  function onKey(e) {
    if (e.target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
    if (e.key === 'ArrowLeft') loadChapter(currentIdx - 1);
    else if (e.key === 'ArrowRight') loadChapter(currentIdx + 1);
  }
  window.addEventListener('keydown', onKey);
  // Konflikt kann schon vor dem Öffnen (oder während des Ladens) entstanden sein.
  const conflictNow = pendingFor(bookId)?.conflict;
  if (conflictNow) {
    await loadChapter(currentIdx, { save: false });
    showSync('Lesestand nicht übernommen: Konflikt', 'conflict');
    showConflict(conflictNow);
  } else if (pending && pending.fileId === fileId && pending.chapter === currentIdx) {
    // Vorgemerkten Stand nicht neu stempeln: Sein Zeitpunkt ist der Moment des Lesens
    // und entscheidet bei Konflikten mit anderen Geräten.
    await loadChapter(currentIdx, { save: false });
    flushPending();
  } else {
    await loadChapter(currentIdx);
  }

  return () => {
    window.removeEventListener('keydown', onKey);
    offStatus();
  };
}
