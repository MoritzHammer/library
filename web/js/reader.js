// Built-in lightweight EPUB reader (inspired by Tome & Stump).
import { api } from './api.js';

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

export async function mountReader(container, { bookId, fileId, onProgressSaved }) {
  container.innerHTML = '<div class="state-box"><p class="meta-label">Öffne EPUB-Reader …</p></div>';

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
          <button type="button" class="btn btn--outline" id="reader-retry">Erneut versuchen</button>
          <a href="#/book/${esc(bookId)}" class="btn btn--primary">Zurück zum Buch</a>
        </div>
      </div>`;
    container.querySelector('#reader-retry')?.addEventListener('click', () => {
      mountReader(container, { bookId, fileId, onProgressSaved });
    });
    return () => {};
  }

  let currentIdx = Math.min(Math.max(0, book.current_chapter || 0), Math.max(0, toc.total_chapters - 1));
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
          <button type="button" class="icon-btn" id="reader-fs-dec" aria-label="Schrift verkleinern">A−</button>
          <button type="button" class="icon-btn" id="reader-fs-inc" aria-label="Schrift vergrößern">A+</button>
        </div>
      </div>

      <article class="reader-page" id="reader-content" style="font-size:${fontSize}px;">
        <p class="meta-label">Lade Kapitel …</p>
      </article>

      <div class="reader-foot">
        <button type="button" class="btn btn--outline" id="reader-prev"><span aria-hidden="true">←</span> Vorheriges Kapitel</button>
        <span class="meta-label" id="reader-pos"></span>
        <button type="button" class="btn btn--primary" id="reader-next">Nächstes Kapitel <span aria-hidden="true">→</span></button>
      </div>
    </div>
  `;

  const contentEl = container.querySelector('#reader-content');
  const tocSelect = container.querySelector('#reader-toc-select');
  const prevBtn = container.querySelector('#reader-prev');
  const nextBtn = container.querySelector('#reader-next');
  const posEl = container.querySelector('#reader-pos');

  async function loadChapter(idx) {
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
      if (onProgressSaved) onProgressSaved();
    } catch (err) {
      contentEl.innerHTML = `
        <div class="alert-box">
          <span>${esc(err.message)}</span>
          <button type="button" class="btn btn--outline btn--sm" id="reader-ch-retry" style="align-self:flex-start;">Erneut versuchen</button>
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
  await loadChapter(currentIdx);

  return () => window.removeEventListener('keydown', onKey);
}
