// Built-in lightweight EPUB reader (inspired by Tome & Stump).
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
import { esc, fmtSize } from './ui.js';
import { mountTextView, openHighlightList } from './reader-text.js';
import { mountTimerButton } from './reading-timer.js';

function buildChapterSrcdoc(html, fontSize, night, typo = {}) {
  const fontStack = typo.family === 'sans'
    ? '"Instrument Sans", system-ui, -apple-system, sans-serif'
    : '"Instrument Serif", Georgia, "Times New Roman", serif';
  const lineHeight = typo.lineHeight || '1.72';
  const measure = typo.measure || '68ch';
  const palette = night
    ? {
        scheme: 'dark',
        bg: '#101113',
        surface: '#181A1F',
        ink: '#F2EFE9',
        ink2: '#D5D0C6',
        muted: '#A39E94',
        link: '#6CA0FF',
        line: 'rgba(242, 239, 233, 0.16)',
      }
    : {
        scheme: 'light',
        bg: '#F5F2EC',
        surface: '#EAE5DC',
        ink: '#111111',
        ink2: '#2B2926',
        muted: '#54504A',
        link: '#144DB3',
        line: 'rgba(17, 17, 17, 0.14)',
      };
  const bodyHtml = html && html.trim() ? html : '<p class="reader-empty">(Leeres Kapitel)</p>';
  return `<!DOCTYPE html>
<html lang="de">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<style>
  :root { color-scheme: ${palette.scheme}; }
  *, *::before, *::after { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    background: ${palette.bg};
    color: ${palette.ink};
  }
  body {
    font-family: ${fontStack};
    font-size: ${fontSize}px;
    line-height: ${lineHeight};
    padding: clamp(18px, 4vw, 44px);
    -webkit-font-smoothing: antialiased;
  }
  .reader-doc {
    max-width: ${measure};
    margin-inline: auto;
    overflow-wrap: break-word;
  }
  h1, h2, h3, h4, h5, h6 {
    font-family: "Instrument Sans", system-ui, -apple-system, sans-serif;
    line-height: 1.2;
    margin: 1.3em 0 0.5em;
    color: ${palette.ink};
  }
  h1 { font-size: 1.55em; }
  h2 { font-size: 1.3em; }
  h3 { font-size: 1.15em; }
  p { margin: 0 0 1em; color: ${palette.ink}; }
  a { color: ${palette.link}; text-decoration: underline; }
  img { max-width: 100%; height: auto; display: block; margin: 1.2em auto; }
  blockquote {
    margin: 1.2em 0;
    padding-left: 1em;
    border-left: 3px solid ${palette.line};
    color: ${palette.ink2};
  }
  pre, code {
    font-family: ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace;
    font-size: 0.88em;
    background: ${palette.surface};
  }
  pre { padding: 12px; overflow-x: auto; border-radius: 4px; }
  code { padding: 0.1em 0.3em; border-radius: 3px; }
  pre code { padding: 0; background: none; }
  table { border-collapse: collapse; max-width: 100%; overflow-x: auto; display: block; margin: 1em 0; }
  th, td { border: 1px solid ${palette.line}; padding: 6px 10px; text-align: left; }
  hr { border: 0; border-top: 1px solid ${palette.line}; margin: 1.6em 0; }
  .reader-empty { color: ${palette.muted}; }
  mark.hl { color: #111111; padding: 0 0.08em; border-radius: 3px; }
  mark.hl-yellow { background: #FFE066; }
  mark.hl-green { background: #9EE6A8; }
  mark.hl-blue { background: #9CC8FF; }
  mark.hl-pink { background: #FFB3D1; }
</style>
</head>
<body><article class="reader-doc">${bodyHtml}</article></body>
</html>`;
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

  document.body.classList.add('is-reader-mode');

  function scrollStorageKey(idx) {
    return `mh_reader_scroll:${bookId}:${fileId}:${idx}`;
  }

  function readSavedScroll(idx) {
    try {
      const raw = localStorage.getItem(scrollStorageKey(idx));
      if (raw == null) return 0;
      const n = Number(raw);
      return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
    } catch {
      return 0;
    }
  }

  function writeSavedScroll(idx, y) {
    try {
      const val = Math.max(0, Math.round(y));
      if (val > 0) localStorage.setItem(scrollStorageKey(idx), String(val));
      else localStorage.removeItem(scrollStorageKey(idx));
    } catch {}
  }

  async function loadAndMount() {
    retryAbort?.abort();
    retryAbort = null;
    activeCleanup?.();
    activeCleanup = null;

    container.innerHTML = '<div class="state-box"><p class="meta-label">Öffne EPUB-Reader …</p></div>';
    // Vor allen Netzwerkzugriffen lesen: Eine parallel laufende Übertragung beim
    // App-Start darf den lokal jüngsten Stand nicht verdrängen.
    const pending = pendingFor(bookId);

    let book;
    let toc;
    let offlineInfo = null;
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
      container.innerHTML = `
        <div class="state-box">
          <h1 class="serif-heading">EPUB konnte nicht geöffnet werden.</h1>
          <p class="body-copy">${esc(err.message)}</p>
          <div class="form-actions">
            <button type="button" class="btn btn--outline" id="reader-retry" title="EPUB erneut laden">Erneut versuchen</button>
            <a href="#/book/${esc(bookId)}" class="btn btn--primary" data-nav-back>Zurück zum Buch</a>
          </div>
        </div>`;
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
    const startChapter = pending && pending.fileId === fileId ? pending.chapter : (book.current_chapter || 0);
    const wantedChapter = openChapter != null ? openChapter : startChapter;
    let currentIdx = Math.min(Math.max(0, wantedChapter), Math.max(0, toc.total_chapters - 1));
    const savedFs = Number(localStorage.getItem('mh_reader_fs') || '18');
    let fontSize = Number.isFinite(savedFs) ? Math.min(28, Math.max(14, savedFs)) : 18;
    let currentChapterHtml = '';
    let loadedChapterIdx = null;
    let chapterReady = false;
    let scrollTimer = null;
    let chRetryAbort = null;

    container.innerHTML = `
      <div class="reader-shell">
        <div class="reader-bar">
          <a href="#/book/${esc(bookId)}" class="btn btn--outline btn--sm" data-nav-back><span aria-hidden="true">←</span> Buchdetails</a>
          ${isOfflineAvailable ? `<span class="badge badge--read" id="reader-offline-badge" title="Buch ist vollständig offline verfügbar (${esc(fmtSize(offlineInfo.bytes))}). Fortschritt wird bei Verbindung synchronisiert.">Offline verfügbar</span>` : ''}
          <div class="reader-bar-center">
            <label for="reader-toc-select" style="position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap;">Kapitel auswählen</label>
            <select id="reader-toc-select" class="select" aria-label="Kapitel auswählen">
              ${toc.chapters.map((c) => `<option value="${c.index}">${esc(c.title)}</option>`).join('')}
            </select>
          </div>
          <div class="reader-bar-right">
            <span class="meta-label reader-sync" id="reader-sync" role="status" aria-live="polite"></span>
            <button type="button" class="btn btn--outline btn--sm" id="reader-timer-btn" title="Lesezeit mit Timer erfassen">Lesen starten</button>
            <button type="button" class="btn btn--outline btn--sm" id="reader-text-toggle" aria-pressed="${textMode ? 'true' : 'false'}" title="Textansicht zum Markieren öffnen (Taste M)">${textMode ? 'Fertig' : 'Markieren'}</button>
            <button type="button" class="icon-btn" id="reader-hl-list" aria-label="Markierungen" title="Markierungen und Notizen anzeigen"><span aria-hidden="true">☰</span></button>
            <button type="button" class="icon-btn" id="reader-ff" aria-label="Schriftart wechseln" title="Schriftart (Serif / Sans) wechseln"><span aria-hidden="true">Aa</span></button>
            <button type="button" class="icon-btn" id="reader-lh" aria-label="Zeilenabstand wechseln" title="Zeilenabstand wechseln"><span aria-hidden="true">↕</span></button>
            <button type="button" class="icon-btn" id="reader-w" aria-label="Textbreite wechseln" title="Textbreite wechseln"><span aria-hidden="true">↔</span></button>
            <button type="button" class="icon-btn" id="reader-fs-dec" aria-label="Schrift verkleinern" title="Schriftgröße verkleinern"><span aria-hidden="true">A−</span></button>
            <button type="button" class="icon-btn" id="reader-fs-inc" aria-label="Schrift vergrößern" title="Schriftgröße vergrößern"><span aria-hidden="true">A+</span></button>
          </div>
        </div>

        <div id="reader-conflict" hidden></div>
        <div class="state-box" id="reader-state"><p class="meta-label">Lade Kapitel …</p></div>
        <iframe class="reader-frame" id="reader-content" sandbox="" title="Kapitelinhalt" width="900" height="640" hidden></iframe>
        <div class="reader-text-host" id="reader-text-host" hidden></div>

        <div class="reader-foot">
          <button type="button" class="btn btn--outline" id="reader-prev" title="Zum vorherigen Kapitel blättern"><span aria-hidden="true">←</span> Vorheriges Kapitel</button>
          <span class="meta-label" id="reader-pos"></span>
          <button type="button" class="btn btn--primary" id="reader-next" title="Zum nächsten Kapitel blättern">Nächstes Kapitel <span aria-hidden="true">→</span></button>
        </div>
      </div>
    `;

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
    textHost.style.setProperty('--reader-fs', `${fontSize}px`);
    textView = mountTextView(textHost, {
      bookId,
      fileId,
      onChanged: () => {
        if (!disposed && textMode) loadChapter(currentIdx, { save: false, keepY: window.scrollY });
      },
    });

    function isNightMode() {
      return document.body.classList.contains('is-night');
    }

    let typo = {
      family: (() => { try { return localStorage.getItem('mh_reader_ff') || 'serif'; } catch { return 'serif'; } })(),
      lineHeight: (() => { try { return localStorage.getItem('mh_reader_lh') || '1.72'; } catch { return '1.72'; } })(),
      measure: (() => { try { return localStorage.getItem('mh_reader_w') || '68ch'; } catch { return '68ch'; } })(),
    };

    function renderChapterFrame() {
      textHost.style.setProperty('--reader-fs', `${fontSize}px`);
      if (!frameEl || frameEl.hidden) return;
      frameEl.srcdoc = buildChapterSrcdoc(currentChapterHtml, fontSize, isNightMode(), typo);
    }

    function saveCurrentScroll() {
      if (textMode || !chapterReady || loadedChapterIdx === null) return;
      writeSavedScroll(loadedChapterIdx, window.scrollY || document.documentElement.scrollTop || 0);
    }

    function onScroll() {
      if (!chapterReady || loadedChapterIdx === null) return;
      if (scrollTimer) clearTimeout(scrollTimer);
      scrollTimer = setTimeout(() => {
        scrollTimer = null;
        saveCurrentScroll();
      }, 120);
    }

    function onVisibilityChange() {
      if (document.visibilityState === 'hidden') saveCurrentScroll();
    }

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

    async function loadTextChapter(idx, { save = true, keepY = null } = {}) {
      frameEl.hidden = true;
      stateEl.hidden = false;
      stateEl.innerHTML = '<p class="meta-label">Lade Text …</p>';
      textHost.hidden = true;
      let data;
      try {
        data = await api.readerChapterText(bookId, fileId, idx);
      } catch (err) {
        if (disposed || currentIdx !== idx) return;
        stateEl.innerHTML = `
          <div class="alert-box" role="alert">
            <strong>Textansicht nicht verfügbar</strong>
            <span>${esc(navigator.onLine === false ? 'Die Textansicht braucht eine Verbindung. Zum Lesen bitte „Markieren“ beenden.' : err.message)}</span>
          </div>`;
        return;
      }
      if (disposed || currentIdx !== idx) return;
      stateEl.hidden = true;
      textHost.hidden = false;
      loadedChapterIdx = idx;
      const focusId = pendingFocusId;
      pendingFocusId = null;
      const find = pendingFind;
      pendingFind = null;
      textView.render(data, { focusId, find });
      if (!focusId && !find) window.scrollTo({ top: keepY ?? 0, behavior: 'auto' });
      chapterReady = true;
      if (save) {
        if (!queueProgress({ bookId, fileId, chapter: idx, totalChapters: toc.total_chapters })) {
          showSync('Lesestand kann in diesem Browser nicht vorgemerkt werden', 'error');
        }
        flushPending();
      }
    }

    function setTextMode(on, { focusId = null } = {}) {
      textMode = on;
      if (focusId) pendingFocusId = focusId;
      textToggle.textContent = on ? 'Fertig' : 'Markieren';
      textToggle.setAttribute('aria-pressed', on ? 'true' : 'false');
      if (!on) textView.close();
      loadChapter(currentIdx, { save: false });
    }

    async function loadChapter(idx, { save = true, keepY = null } = {}) {
      if (toc.total_chapters === 0) {
        prevBtn.disabled = true;
        nextBtn.disabled = true;
        posEl.textContent = '0 / 0';
        frameEl.hidden = true;
        stateEl.hidden = false;
        stateEl.innerHTML = '<p class="body-copy">Dieses EPUB enthält keine lesbaren Kapitel.</p>';
        return;
      }
      if (idx < 0 || idx >= toc.total_chapters) return;

      saveCurrentScroll();
      chapterReady = false;
      loadedChapterIdx = null;
      chRetryAbort?.abort();
      chRetryAbort = null;

      currentIdx = idx;
      tocSelect.value = String(idx);
      prevBtn.disabled = idx === 0;
      nextBtn.disabled = idx >= toc.total_chapters - 1;
      posEl.textContent = `Kapitel ${idx + 1} / ${toc.total_chapters}`;

      if (textMode) {
        await loadTextChapter(idx, { save, keepY });
        return;
      }
      textHost.hidden = true;
      frameEl.hidden = true;
      stateEl.hidden = false;
      stateEl.innerHTML = '<p class="meta-label">Lade Kapitel …</p>';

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

        let html = ch.html || '';
        if (usedOfflineCache || navigator.onLine === false) {
          html = await hydrateOfflineChapterAssets(html, bookId, fileId);
          if (disposed || currentIdx !== idx) return;
        }

        currentChapterHtml = html;
        stateEl.hidden = true;
        frameEl.hidden = false;
        renderChapterFrame();

        const targetY = readSavedScroll(idx);
        loadedChapterIdx = idx;
        requestAnimationFrame(() => {
          if (disposed || loadedChapterIdx !== idx) return;
          window.scrollTo({ top: targetY, behavior: targetY > 0 ? 'auto' : 'smooth' });
          chapterReady = true;
        });

        if (save) {
          // Erst vormerken (dauerhaft), dann übertragen. Erfolg meldet erst die Serverbestätigung.
          if (!queueProgress({ bookId, fileId, chapter: idx, totalChapters: toc.total_chapters })) {
            showSync('Lesestand kann in diesem Browser nicht vorgemerkt werden', 'error');
          }
          flushPending();
        }
      } catch (err) {
        if (disposed || currentIdx !== idx) return;
        frameEl.hidden = true;
        frameEl.removeAttribute('srcdoc');
        stateEl.hidden = false;
        stateEl.innerHTML = `
          <div class="alert-box" role="alert">
            <strong>Kapitel konnte nicht geladen werden</strong>
            <span>${esc(err.message)}</span>
            <button type="button" class="btn btn--outline btn--sm" id="reader-ch-retry" style="align-self:flex-start;" title="Kapitel erneut laden">Erneut versuchen</button>
          </div>`;
        chRetryAbort = new AbortController();
        stateEl.querySelector('#reader-ch-retry')?.addEventListener(
          'click',
          () => {
            if (!disposed) loadChapter(idx, { save });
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

    const syncReaderTypo = () => saveUiPref({
      readerPrefs: { fs: fontSize, ff: typo.family, lh: typo.lineHeight, w: typo.measure },
    });
    container.querySelector('#reader-ff')?.addEventListener('click', () => {
      typo.family = typo.family === 'serif' ? 'sans' : 'serif';
      try { localStorage.setItem('mh_reader_ff', typo.family); } catch {}
      syncReaderTypo();
      renderChapterFrame();
    });
    container.querySelector('#reader-lh')?.addEventListener('click', () => {
      const steps = ['1.45', '1.72', '1.95'];
      typo.lineHeight = steps[(steps.indexOf(typo.lineHeight) + 1) % steps.length];
      try { localStorage.setItem('mh_reader_lh', typo.lineHeight); } catch {}
      syncReaderTypo();
      renderChapterFrame();
    });
    container.querySelector('#reader-w')?.addEventListener('click', () => {
      const steps = ['56ch', '68ch', '82ch'];
      typo.measure = steps[(steps.indexOf(typo.measure) + 1) % steps.length];
      try { localStorage.setItem('mh_reader_w', typo.measure); } catch {}
      syncReaderTypo();
      renderChapterFrame();
    });
    container.querySelector('#reader-fs-dec').addEventListener('click', () => {
      fontSize = Math.max(14, fontSize - 2);
      try { localStorage.setItem('mh_reader_fs', String(fontSize)); } catch {}
      syncReaderTypo();
      renderChapterFrame();
    });
    container.querySelector('#reader-fs-inc').addEventListener('click', () => {
      fontSize = Math.min(28, fontSize + 2);
      try { localStorage.setItem('mh_reader_fs', String(fontSize)); } catch {}
      syncReaderTypo();
      renderChapterFrame();
    });

    function onKey(e) {
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (e.target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
      if (e.key === 'm' || e.key === 'M') {
        e.preventDefault();
        setTextMode(!textMode);
      } else if (e.key === 'ArrowLeft') loadChapter(currentIdx - 1);
      else if (e.key === 'ArrowRight') loadChapter(currentIdx + 1);
    }

    const themeObserver = new MutationObserver(() => {
      renderChapterFrame();
    });
    themeObserver.observe(document.body, { attributes: true, attributeFilter: ['class'] });

    window.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('pagehide', saveCurrentScroll);
    document.addEventListener('visibilitychange', onVisibilityChange);

    activeCleanup = () => {
      if (scrollTimer) {
        clearTimeout(scrollTimer);
        scrollTimer = null;
      }
      saveCurrentScroll();
      textView?.destroy();
      chRetryAbort?.abort();
      chRetryAbort = null;
      themeObserver.disconnect();
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('pagehide', saveCurrentScroll);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      offStatus();
    };

    // Konflikt kann schon vor dem Öffnen (oder während des Ladens) entstanden sein.
    const conflictNow = pendingFor(bookId)?.conflict;
    if (conflictNow) {
      await loadChapter(currentIdx, { save: false });
      if (!disposed) {
        showSync('Lesestand nicht übernommen: Konflikt', 'conflict');
        showConflict(conflictNow);
      }
    } else if (pending && pending.fileId === fileId && pending.chapter === currentIdx) {
      // Vorgemerkten Stand nicht neu stempeln: Sein Zeitpunkt ist der Moment des Lesens
      // und entscheidet bei Konflikten mit anderen Geräten.
      await loadChapter(currentIdx, { save: false });
      if (!disposed) flushPending();
    } else {
      await loadChapter(currentIdx);
    }
  }

  function cleanupAll() {
    disposed = true;
    retryAbort?.abort();
    retryAbort = null;
    activeCleanup?.();
    activeCleanup = null;
    document.body.classList.remove('is-reader-mode');
  }

  await loadAndMount();
  return cleanupAll;
}
