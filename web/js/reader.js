// Built-in lightweight EPUB reader (inspired by Tome & Stump).
import { html, render } from '/kit/js/dom.js';
import { api } from './api.js';
import { formatDateTime } from './dates.js';
import { saveUiPref } from './ui-sync.js';
import {
  getOfflineBookInfo,
  hydrateOfflineChapterAssets,
  readOfflineCachedJson,
  setOfflineUser,
} from './offline-books.js';
import {
  flushPending, onProgressStatus, pendingFor, queueProgress, resolveConflict,
} from './progress-sync.js';
import { chapterDocument, openReaderSettings, readReaderPrefs } from '/kit/js/reader.js';
import { fmtSize } from './ui.js';
import {
  createPageMap, readLocalPosition, scrollToPosition, startPosition, trackFrame, writeLocalPosition,
} from './reader-position.js';
import { mountTextView, openHighlightList } from './reader-text.js';
import { mountTimerButton } from './reading-timer.js';
import { mountReaderBars } from './reader-bars.js';

// Styles des Kapitels als Text: Der abgeschottete Rahmen kommt nicht an den Service Worker, offline fehlte sonst das Aussehen.
let chapterCss = null;
function loadChapterCss() {
  chapterCss ??= Promise.all(['/kit/css/tokens.css', '/kit/css/reader-page.css'].map(async (url) => {
    const resp = await fetch(url); // kit-ok: lädt Stylesheets als Text
    if (!resp.ok) throw new Error(`${url}: ${resp.status}`);
    return resp.text();
  })).then((parts) => parts.join('\n')).catch(() => { chapterCss = null; return ''; });
  return chapterCss;
}

export async function mountReader(container, { bookId, fileId, onProgressSaved, openChapter = null, openHighlight = null, openFind = null }) {
  let disposed = false;
  let activeCleanup = null;
  let retryAbort = null;
  // Textansicht zum Markieren (T82): Sandbox bleibt; Text kommt als Absätze vom Server.
  let textMode = Boolean(openHighlight || openFind);
  let pendingFocusId = openHighlight || null;
  // Treffer aus der Volltextsuche: Zeichenbereich im Kapitel (nur beim ersten Laden).
  let pendingFind = openFind;
  let textView = null;

  document.documentElement.classList.add('is-reading');

  async function loadAndMount() {
    retryAbort?.abort();
    retryAbort = null;
    activeCleanup?.();
    activeCleanup = null;

    render(container, html`<div class="state-box"><p class="meta-label">Öffne EPUB-Reader …</p></div>`);
    // Vor allen Netzwerkzugriffen lesen: Eine parallel laufende Übertragung beim
    // App-Start darf den lokal jüngsten Stand nicht verdrängen.
    const pending = pendingFor(bookId);

    let book;
    let toc;
    let offlineInfo = null;
    let bookFromCache = false;
    try {
      const [meRes, bookRes, tocRes] = await Promise.allSettled([
        api.me(),
        api.getBook(bookId),
        api.readerToc(bookId, fileId),
      ]);
      if (meRes.status === 'fulfilled' && meRes.value?.username) {
        setOfflineUser(meRes.value.username);
      } else {
        const cachedMe = await readOfflineCachedJson('/api/me');
        if (cachedMe?.username) setOfflineUser(cachedMe.username);
      }
      offlineInfo = getOfflineBookInfo(bookId);

      if (bookRes.status === 'fulfilled') {
        book = bookRes.value;
      } else {
        bookFromCache = true;
        book = await readOfflineCachedJson(`/api/books/${encodeURIComponent(bookId)}`);
        if (!book && offlineInfo && (!offlineInfo.fileId || offlineInfo.fileId === fileId)) {
          book = { id: bookId, title: offlineInfo.title, current_chapter: 0 };
        }
        if (!book) throw bookRes.reason;
      }

      if (tocRes.status === 'fulfilled') {
        toc = tocRes.value;
      } else {
        toc = await readOfflineCachedJson(
          `/api/books/${encodeURIComponent(bookId)}/files/${encodeURIComponent(fileId)}/toc`,
        );
        if (!toc) throw tocRes.reason;
      }
    } catch (err) {
      if (disposed) return;
      render(container, html`
        <div class="state-box">
          <h1 class="serif-heading">EPUB konnte nicht geöffnet werden.</h1>
          <p class="body-copy">${err.message}</p>
          <div class="form-actions">
            <button type="button" class="btn btn--outline" id="reader-retry" title="EPUB erneut laden">Erneut versuchen</button>
            <a href="#/book/${bookId}" class="btn btn--primary" data-nav-back>Zurück zum Buch</a>
          </div>
        </div>`);
      retryAbort = new AbortController();
      container.querySelector('#reader-retry')?.addEventListener(
        'click',
        () => {
          if (!disposed) loadAndMount();
        },
        { once: true, signal: retryAbort.signal },
      );
      return;
    }
    if (disposed) return;

    const isOfflineAvailable = Boolean(offlineInfo && (!offlineInfo.fileId || offlineInfo.fileId === fileId));

    // Ein vorgemerkter, noch nicht bestätigter Stand dieses Geräts ist der jüngste lokale Stand.
    const pageCount = book.page_count || null;
    const map = createPageMap(toc, pageCount);
    const lastIdx = Math.max(0, toc.total_chapters - 1);
    const positionFor = (state) => startPosition(state, { map, toc, pageCount, local: readLocalPosition(bookId, fileId) });
    const ownPending = pending && pending.fileId === fileId ? pending : null;
    let start;
    if (openChapter != null) start = { chapter: openChapter, at: 0, page: null };
    else if (ownPending) start = { chapter: ownPending.chapter, at: ownPending.at || 0, page: ownPending.page ?? null };
    else start = positionFor(book);
    let currentIdx = Math.min(Math.max(0, start.chapter), lastIdx);
    let currentAt = 0;
    let currentPage = null;
    let savedPage = null;
    let prefs = readReaderPrefs();
    const css = await loadChapterCss();
    if (disposed) return;
    let currentChapterHtml = '';
    let chRetryAbort = null;

    render(container, html`
      <div class="reader-shell">
        <div class="reader-bar">
          <a href="#/book/${bookId}" class="btn btn--outline btn--sm" data-nav-back><span aria-hidden="true">←</span> Buchdetails</a>
          ${isOfflineAvailable ? html`<span class="badge badge--read" id="reader-offline-badge" title="Buch ist vollständig offline verfügbar (${fmtSize(offlineInfo.bytes)}). Fortschritt wird bei Verbindung synchronisiert.">Offline verfügbar</span>` : ''}
          <div class="reader-bar-center">
            <label class="sr-only" for="reader-toc-select">Kapitel auswählen</label>
            <select id="reader-toc-select" class="select" aria-label="Kapitel auswählen">
              ${toc.chapters.map((c) => html`<option value="${c.index}">${c.title}</option>`)}
            </select>
          </div>
          <div class="reader-bar-right">
            <span class="meta-label reader-sync" id="reader-sync" role="status" aria-live="polite"></span>
            <button type="button" class="btn btn--outline btn--sm" id="reader-timer-btn" title="Lesezeit mit Timer erfassen">Lesen starten</button>
            <button type="button" class="btn btn--outline btn--sm" id="reader-text-toggle" aria-pressed="${textMode ? 'true' : 'false'}" title="Textansicht zum Markieren öffnen (Taste M)">${textMode ? 'Fertig' : 'Markieren'}</button>
            <button type="button" class="icon-btn" id="reader-hl-list" aria-label="Markierungen" title="Markierungen und Notizen anzeigen"><span aria-hidden="true">☰</span></button>
            <button type="button" class="btn btn--outline btn--sm" id="reader-settings" title="Schrift, Größe, Abstand und Breite einstellen">Schrift</button>
          </div>
        </div>

        <div id="reader-conflict" hidden></div>
        <div class="state-box" id="reader-state"><p class="meta-label">Lade Kapitel …</p></div>
        <iframe class="reader-frame" id="reader-content" sandbox="allow-same-origin" title="Kapitelinhalt" width="900" height="640" hidden></iframe>
        <div class="reader-text-host" id="reader-text-host" hidden></div>

        <div class="reader-foot">
          <button type="button" class="btn btn--outline" id="reader-prev" title="Zum vorherigen Kapitel blättern"><span aria-hidden="true">←</span> Vorheriges Kapitel</button>
          <span class="meta-label" id="reader-pos"></span>
          <button type="button" class="btn btn--primary" id="reader-next" title="Zum nächsten Kapitel blättern">Nächstes Kapitel <span aria-hidden="true">→</span></button>
        </div>
        <button type="button" class="reader-show" id="reader-show" title="Leisten wieder einblenden"><span id="reader-show-pos"></span><span>Leisten zeigen</span></button>
      </div>
    `);

    const frameEl = container.querySelector('#reader-content');
    const stateEl = container.querySelector('#reader-state');
    const tocSelect = container.querySelector('#reader-toc-select');
    const prevBtn = container.querySelector('#reader-prev');
    const nextBtn = container.querySelector('#reader-next');
    const posEl = container.querySelector('#reader-pos');
    const syncEl = container.querySelector('#reader-sync');
    const conflictEl = container.querySelector('#reader-conflict');
    const textHost = container.querySelector('#reader-text-host');
    const textToggle = container.querySelector('#reader-text-toggle');
    const hlListBtn = container.querySelector('#reader-hl-list');
    mountTimerButton(container.querySelector('#reader-timer-btn'), { bookId });
    textHost.style.setProperty('--reader-fs', `${prefs.size}px`);
    textView = mountTextView(textHost, {
      bookId,
      fileId,
      onChanged: () => {
        if (!disposed && textMode) reloadChapter({ keepY: window.scrollY });
      },
    });

    function renderChapterFrame() {
      textHost.style.setProperty('--reader-fs', `${prefs.size}px`);
      if (!frameEl || frameEl.hidden) return;
      frameEl.srcdoc = chapterDocument(currentChapterHtml, prefs, { css });
    }

    const bars = mountReaderBars({ shell: container.querySelector('.reader-shell'), frame: frameEl, showBtn: container.querySelector('#reader-show') });

    function showPosition() {
      const page = currentPage === null ? '' : `, Seite ${currentPage}${pageCount ? ` / ${pageCount}` : ''}`;
      posEl.textContent = `Kapitel ${currentIdx + 1} / ${toc.total_chapters}${page}`;
      container.querySelector('#reader-show-pos').textContent = posEl.textContent;
    }

    // Erst vormerken (dauerhaft), dann übertragen. Erfolg meldet erst die Serverbestätigung.
    function savePosition() {
      savedPage = currentPage;
      writeLocalPosition(bookId, fileId, { chapter: currentIdx, at: currentAt, page: currentPage });
      const entry = { bookId, fileId, chapter: currentIdx, totalChapters: toc.total_chapters, page: currentPage, at: currentAt };
      if (!queueProgress(entry)) showSync('Lesestand kann in diesem Browser nicht vorgemerkt werden', 'error');
      return flushPending();
    }

    let saveTimer = null;
    const tracker = trackFrame(frameEl, {
      onMove: ({ at, atEnd }) => {
        currentAt = at;
        currentPage = map.pageAt(currentIdx, atEnd && currentIdx === lastIdx ? 1 : at);
        writeLocalPosition(bookId, fileId, { chapter: currentIdx, at, page: currentPage });
        showPosition();
        clearTimeout(saveTimer);
        // Beim schnellen Durchblättern nicht jede Seite übertragen.
        saveTimer = setTimeout(saveIfMoved, 1500);
      },
    });

    function saveIfMoved() {
      clearTimeout(saveTimer);
      // Einen offenen Konflikt entscheidet der Leser, nicht das Weiterscrollen.
      if (currentPage === savedPage || pendingFor(bookId)?.conflict) return null;
      return savePosition();
    }

    function saveNow() {
      tracker.sample();
      return saveIfMoved();
    }

    function onVisibilityChange() {
      if (document.visibilityState === 'hidden') saveNow();
    }

    function showSync(text, kind = '') {
      syncEl.textContent = text;
      syncEl.dataset.state = kind;
    }

    function showConflict(server) {
      const serverCh = Number.isInteger(server?.current_chapter) ? server.current_chapter : null;
      const target = server?.current_page != null && map.hasPages ? `Seite ${server.current_page}` : (serverCh !== null ? `Kapitel ${serverCh + 1}` : null);
      const here = target?.startsWith('Seite') && currentPage !== null ? `Seite ${currentPage}` : `Kapitel ${currentIdx + 1}`;
      const when = server?.updated_at ? ` (Stand ${formatDateTime(server.updated_at)})` : '';
      conflictEl.hidden = false;
      render(conflictEl, html`
        <div class="alert-box" role="alert">
          <strong>Neuerer Lesestand auf einem anderen Gerät</strong>
          <span>Dort: ${target || 'unbekannt'}${when}. Hier: ${here}.</span>
          <div class="form-actions u-mt-s2">
            <button type="button" class="btn btn--primary btn--sm" id="reader-keep-local" title="Aktuellen Lesestand dieses Geräts behalten">Hier weiterlesen</button>
            ${target ? html`<button type="button" class="btn btn--outline btn--sm" id="reader-use-server" title="Zum neueren Lesestand des anderen Geräts springen">Zu ${target} springen</button>` : ''}
          </div>
        </div>`);
      conflictEl.querySelector('#reader-keep-local')?.addEventListener('click', async () => {
        conflictEl.hidden = true;
        showSync('Speichere …', 'pending');
        await resolveConflict(bookId, 'keep-local');
      });
      conflictEl.querySelector('#reader-use-server')?.addEventListener('click', async () => {
        conflictEl.hidden = true;
        await resolveConflict(bookId, 'use-server');
        const pos = positionFor(server);
        loadChapter(pos.chapter, { ...pos, save: false });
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

    async function loadTextChapter(idx, { save, keepY }) {
      frameEl.hidden = true;
      stateEl.hidden = false;
      render(stateEl, html`<p class="meta-label">Lade Text …</p>`);
      textHost.hidden = true;
      let data;
      try {
        data = await api.readerChapterText(bookId, fileId, idx);
      } catch (err) {
        if (disposed || currentIdx !== idx) return;
        render(stateEl, html`
          <div class="alert-box" role="alert">
            <strong>Textansicht nicht verfügbar</strong>
            <span>${navigator.onLine === false ? 'Die Textansicht braucht eine Verbindung. Zum Lesen bitte „Markieren“ beenden.' : err.message}</span>
          </div>`);
        return;
      }
      if (disposed || currentIdx !== idx) return;
      stateEl.hidden = true;
      textHost.hidden = false;
      const focusId = pendingFocusId;
      pendingFocusId = null;
      const find = pendingFind;
      pendingFind = null;
      textView.render(data, { focusId, find });
      if (keepY !== null) window.scrollTo(0, keepY);
      else if (!focusId && !find) scrollToPosition(window, textHost, currentAt);
      if (save) savePosition();
    }

    /** Dasselbe Kapitel an derselben Stelle neu aufbauen. */
    function reloadChapter({ keepY = null } = {}) {
      saveNow();
      return loadChapter(currentIdx, { at: currentAt, page: currentPage, save: false, keepY });
    }

    function setTextMode(on, { focusId = null } = {}) {
      textMode = on;
      if (focusId) pendingFocusId = focusId;
      textToggle.textContent = on ? 'Fertig' : 'Markieren';
      textToggle.setAttribute('aria-pressed', on ? 'true' : 'false');
      if (!on) textView.close();
      reloadChapter();
    }

    async function loadChapter(idx, { save = true, keepY = null, at = 0, page = null } = {}) {
      if (toc.total_chapters === 0) {
        prevBtn.disabled = true;
        nextBtn.disabled = true;
        posEl.textContent = '0 / 0';
        frameEl.hidden = true;
        stateEl.hidden = false;
        render(stateEl, html`<p class="body-copy">Dieses EPUB enthält keine lesbaren Kapitel.</p>`);
        return;
      }
      if (idx < 0 || idx >= toc.total_chapters) return;

      clearTimeout(saveTimer);
      chRetryAbort?.abort();
      chRetryAbort = null;

      currentIdx = idx;
      currentAt = at;
      currentPage = page ?? map.pageAt(idx, at);
      if (!save) savedPage = currentPage;
      tracker.expect(at);
      tocSelect.value = String(idx);
      prevBtn.disabled = idx === 0;
      nextBtn.disabled = idx >= toc.total_chapters - 1;
      showPosition();

      if (textMode) {
        await loadTextChapter(idx, { save, keepY });
        return;
      }
      textHost.hidden = true;
      frameEl.hidden = true;
      stateEl.hidden = false;
      render(stateEl, html`<p class="meta-label">Lade Kapitel …</p>`);

      try {
        let ch;
        let usedOfflineCache = false;
        try {
          ch = await api.readerChapter(bookId, fileId, idx);
        } catch (netErr) {
          const cachedCh = await readOfflineCachedJson(
            `/api/books/${encodeURIComponent(bookId)}/files/${encodeURIComponent(fileId)}/chapter/${idx}`,
          );
          if (!cachedCh) throw netErr;
          ch = cachedCh;
          usedOfflineCache = true;
        }
        if (disposed || currentIdx !== idx) return;

        let markup = ch.html || '';
        if (usedOfflineCache || navigator.onLine === false) {
          markup = await hydrateOfflineChapterAssets(markup, bookId, fileId);
          if (disposed || currentIdx !== idx) return;
        }

        currentChapterHtml = markup;
        stateEl.hidden = true;
        frameEl.hidden = false;
        renderChapterFrame();

        window.scrollTo(0, 0);
        if (save) savePosition();
      } catch (err) {
        if (disposed || currentIdx !== idx) return;
        frameEl.hidden = true;
        frameEl.removeAttribute('srcdoc');
        stateEl.hidden = false;
        render(stateEl, html`
          <div class="alert-box" role="alert">
            <strong>Kapitel konnte nicht geladen werden</strong>
            <span>${err.message}</span>
            <button type="button" class="btn btn--outline btn--sm u-self-start" id="reader-ch-retry" title="Kapitel erneut laden">Erneut versuchen</button>
          </div>`);
        chRetryAbort = new AbortController();
        stateEl.querySelector('#reader-ch-retry')?.addEventListener(
          'click',
          () => {
            if (!disposed) loadChapter(idx, { save, at, page });
          },
          { once: true, signal: chRetryAbort.signal },
        );
      }
    }

    tocSelect.addEventListener('change', (e) => loadChapter(Number(e.target.value)));
    prevBtn.addEventListener('click', () => loadChapter(currentIdx - 1));
    nextBtn.addEventListener('click', () => loadChapter(currentIdx + 1));

    textToggle.addEventListener('click', () => setTextMode(!textMode));
    hlListBtn.addEventListener('click', () => {
      openHighlightList({
        bookId,
        fileId,
        chapters: toc.chapters,
        opener: hlListBtn,
        onJump: ({ chapter_idx, id }) => {
          setTextMode(true, { focusId: id });
          if (chapter_idx !== currentIdx) {
            loadChapter(chapter_idx, { save: false });
          }
        },
      });
    });

    container.querySelector('#reader-settings').addEventListener('click', () => openReaderSettings({
      onChange: (next) => {
        prefs = next;
        saveUiPref({ readerPrefs: { fs: prefs.size, ff: prefs.font, lh: prefs.leading, w: prefs.measure } });
        renderChapterFrame();
      },
    }));

    function onKey(e) {
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (e.target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
      if (e.key === 'm' || e.key === 'M') {
        e.preventDefault();
        setTextMode(!textMode);
      } else if (e.key === 'ArrowLeft') loadChapter(currentIdx - 1);
      else if (e.key === 'ArrowRight') loadChapter(currentIdx + 1);
    }

    window.addEventListener('kit:theme', renderChapterFrame);

    window.addEventListener('keydown', onKey);
    window.addEventListener('pagehide', saveNow);
    document.addEventListener('visibilitychange', onVisibilityChange);

    activeCleanup = () => {
      // Zurück auf der Buchseite soll die zuletzt gelesene Seite stehen.
      saveNow()?.then(() => onProgressSaved?.());
      clearTimeout(saveTimer);
      tracker.stop();
      bars.stop();
      textView?.destroy();
      chRetryAbort?.abort();
      chRetryAbort = null;
      window.removeEventListener('kit:theme', renderChapterFrame);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pagehide', saveNow);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      offStatus();
    };

    // Konflikt kann schon vor dem Öffnen (oder während des Ladens) entstanden sein.
    const conflictNow = pendingFor(bookId)?.conflict;
    // Einen vorgemerkten Stand nicht neu stempeln: Sein Zeitpunkt ist der Moment des Lesens und entscheidet bei
    // Konflikten. Offline kann der geladene Stand alt sein, und ein Sprung zu einem Zitat ist kein Lesen.
    const save = !conflictNow && !ownPending && openChapter == null && !bookFromCache && navigator.onLine !== false;
    await loadChapter(currentIdx, { ...start, save });
    if (disposed) return;
    if (conflictNow) {
      showSync('Lesestand nicht übernommen: Konflikt', 'conflict');
      showConflict(conflictNow);
    } else if (ownPending) flushPending();
  }

  function cleanupAll() {
    disposed = true;
    retryAbort?.abort();
    retryAbort = null;
    activeCleanup?.();
    activeCleanup = null;
    document.documentElement.classList.remove('is-reading');
  }

  await loadAndMount();
  return cleanupAll;
}
