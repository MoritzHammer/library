// Hörbuch-Seite (#/hoeren/Buch/Datei): EPUB vorlesen lassen und als Audio auf diesem Gerät speichern.
import { html, render } from '/kit/js/dom.js';
import { api } from './api.js';
import { makeChapters, makerState, onMaker, sameBook, stopMaking } from './audiobook-maker.js';
import {
  closeBook, jumpTo, onPlayer, openBook, pause, play, playerState, readPosition, readRate, seek, setRate, skip,
} from './audiobook-player.js';
import { chapterInfos, isDone, listBooks, readMeta, removeBookAudio, saveMeta } from './audiobook-store.js';
import { setOfflineUser } from './offline-books.js';
import { readStoredActiveUser } from './offline-store.js';
import { createPageMap, readLocalPosition, startPosition } from './reader-position.js';
import { $, confirmDialog, fmtSize, toast } from './ui.js';

const VOICES = [['de', 'Deutsch'], ['en', 'Englisch']];
const RATES = [0.8, 1, 1.2, 1.4, 1.6, 1.8, 2];
const VOICE_HINT = 'Beim ersten Mal lädt dein Gerät einmalig die Stimme (rund 95 MB).';
const langKey = (bookId) => `mh_audio_lang_v1:${bookId}`;

function readLang(bookId) {
  try {
    const saved = localStorage.getItem(langKey(bookId));
    return VOICES.some(([code]) => code === saved) ? saved : null;
  } catch { return null; }
}

function fmtTime(seconds) {
  const s = Math.max(0, Math.floor(seconds || 0));
  const parts = [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60];
  const pad = (n) => String(n).padStart(2, '0');
  return parts[0] ? `${parts[0]}:${pad(parts[1])}:${pad(parts[2])}` : `${parts[1]}:${pad(parts[2])}`;
}

function fmtRest(ms) {
  const min = Math.ceil(ms / 60000);
  return min < 60 ? `noch etwa ${min} Min.` : `noch etwa ${Math.floor(min / 60)} Std. ${min % 60} Min.`;
}

function stepText(progress) {
  if (progress.step === 'server') return 'Der Server holt die Stimme. Das passiert nur einmal.';
  if (progress.step === 'voice') return `Stimme wird geladen: ${progress.percent} %`;
  if (progress.step === 'text') return 'Kapitel werden geladen …';
  if (progress.step === 'start') return 'Stimme startet …';
  return '';
}

/** Lädt Titel und Kapitel vom Server, ohne Netz aus dem, was beim letzten Mal gespeichert wurde. */
async function loadBook(user, bookId, fileId) {
  const saved = readLang(bookId);
  try {
    const [book, toc] = await Promise.all([api.getBook(bookId), api.readerToc(bookId, fileId)]);
    const language = String(book.language || '').toLowerCase();
    const lang = saved || (/^en/.test(language) ? 'en' : 'de');
    const pageCount = book.page_count || null;
    const map = createPageMap(toc, pageCount);
    const start = startPosition(book, { map, toc, pageCount, local: readLocalPosition(bookId, fileId) });
    return {
      lang,
      meta: { title: book.title, author: (book.authors || []).join(', '), chapters: toc.chapters.map((c) => c.title), cover: Boolean(book.has_cover) },
      startChapter: start.chapter, // Kapitel der eingetragenen Buchseite
      foreign: Boolean(language) && !/^(de|ger|deu|en)/.test(language),
    };
  } catch (err) {
    for (const lang of saved ? [saved] : VOICES.map(([code]) => code)) {
      const meta = await readMeta({ user, bookId, fileId, lang }).catch(() => null);
      if (meta) return { lang, meta, startChapter: 0, foreign: false };
    }
    throw err;
  }
}

/** Startet die App ohne Netz nicht (etwa direkt nach einem Update), bleiben die Hörbücher trotzdem erreichbar. */
export async function mountOfflineStart(root) {
  if (location.hash.startsWith('#/hoeren/')) {
    const [bookId, fileId] = location.hash.slice('#/hoeren/'.length).split('/').map(decodeURIComponent);
    await mountAudiobook(root, { bookId, fileId, username: '' });
    return;
  }
  const books = await listBooks(readStoredActiveUser());
  if (!books.length || !root.isConnected) return;
  const box = document.createElement('section');
  box.className = 'panel u-mt-s2';
  render(box, html`
    <h2 class="panel-title">Hörbücher auf diesem Gerät</h2>
    <div class="list">${books.map((b) => html`<a class="list-row" href="#/hoeren/${b.bookId}/${b.fileId}"><span class="list-row-title">${b.title}</span></a>`)}</div>`);
  root.append(box);
}

export async function mountAudiobook(root, { bookId, fileId, username }) {
  const user = setOfflineUser(username) || readStoredActiveUser();
  render(root, html`<div class="state-box"><p class="meta-label">Öffne Hörbuch …</p></div>`);
  let loaded;
  try {
    loaded = await loadBook(user, bookId, fileId);
  } catch (err) {
    render(root, html`
      <div class="state-box">
        <h1 class="serif-heading">Hörbuch konnte nicht geöffnet werden.</h1>
        <p class="body-copy">${err.message}</p>
        <a href="#/book/${bookId}" class="btn btn--primary" data-nav-back>Zurück zum Buch</a>
      </div>`);
    return () => {};
  }
  const { meta, foreign } = loaded;
  let book = { user, bookId, fileId, lang: loaded.lang };
  let infos = new Map();
  let failure = '';
  let seeking = false;

  render(root, html`
    <div class="ab-page">
      <a href="#/book/${bookId}" class="detail-back" data-nav-back><span aria-hidden="true">←</span> Zurück zum Buch</a>
      <header>
        <h1 class="detail-title">${meta.title}</h1>
        <p class="detail-authors">${meta.author || 'Unbekannter Autor'}</p>
      </header>

      <section class="panel" aria-label="Wiedergabe">
        <label class="field"><span class="meta-label">Kapitel</span><select class="select" id="ab-chapter"></select></label>
        <div>
          <input type="range" class="ab-seek" id="ab-seek" min="0" max="0" step="1" value="0" aria-label="Stelle im Kapitel">
          <div class="ab-times meta-label"><span id="ab-pos">0:00</span><span id="ab-dur"></span></div>
        </div>
        <div class="ab-controls">
          <button type="button" class="btn btn--outline" id="ab-back" title="15 Sekunden zurück" aria-label="15 Sekunden zurück">−15 s</button>
          <button type="button" class="btn btn--primary" id="ab-play" title="Hörbuch abspielen oder anhalten">Abspielen</button>
          <button type="button" class="btn btn--outline" id="ab-fwd" title="30 Sekunden vor" aria-label="30 Sekunden vor">+30 s</button>
        </div>
        <p class="body-copy ab-status" id="ab-status" role="status"></p>
        <div class="ab-options">
          <label class="field"><span class="meta-label">Tempo</span>
            <select class="select" id="ab-rate">${RATES.map((r) => html`<option value="${r}">${String(r).replace('.', ',')}x</option>`)}</select></label>
          <label class="field"><span class="meta-label">Stimme</span>
            <select class="select" id="ab-voice">${VOICES.map(([code, label]) => html`<option value="${code}">${label}</option>`)}</select></label>
        </div>
        ${foreign ? html`<p class="body-copy">Für die Sprache dieses Buchs gibt es noch keine passende Stimme.</p>` : ''}
      </section>

      <section class="panel" aria-label="Ohne Netz hören">
        <h2 class="panel-title">Ohne Netz hören</h2>
        <p class="body-copy" id="ab-saved"></p>
        <div class="progress" id="ab-bar" hidden><span></span></div>
        <p class="body-copy" id="ab-work" role="status"></p>
        <div class="form-actions">
          <button type="button" class="btn btn--danger" id="ab-remove" title="Audio dieses Buchs von diesem Gerät löschen" hidden>Audio löschen</button>
          <button type="button" class="btn btn--outline" id="ab-save"></button>
        </div>
      </section>
    </div>`);

  const el = (id) => $(`#ab-${id}`, root);
  const chapterSelect = el('chapter');
  el('rate').value = String(readRate());
  el('voice').value = book.lang;

  function paintChapters() {
    const chosen = playerState()?.chapter ?? 0;
    render(chapterSelect, html`${meta.chapters.map((title, i) => html`<option value="${i}">${title}${isDone(infos.get(i)) ? ' ✓' : ''}</option>`)}`);
    chapterSelect.value = String(chosen);
  }

  function paintPlayer() {
    const state = playerState();
    if (!state) return;
    if (document.activeElement !== chapterSelect) chapterSelect.value = String(state.chapter);
    el('play').textContent = state.playing ? 'Pause' : 'Abspielen';
    if (!seeking) {
      el('seek').max = String(Math.floor(state.duration));
      el('seek').value = String(Math.floor(state.position));
      el('pos').textContent = fmtTime(state.position);
    }
    el('dur').textContent = state.duration ? `${fmtTime(state.duration)}${state.complete ? '' : ' bisher'}` : '';
    const making = makerState();
    const step = making && sameBook(making.book, book) ? stepText(making.progress) : '';
    el('status').textContent = state.failure || (state.waiting ? step || 'Wird vorbereitet …' : '');
  }

  function paintStorage() {
    const making = makerState();
    const mine = making && sameBook(making.book, book) ? making : null;
    const saving = Boolean(mine?.whole);
    const all = meta.chapters.length;
    const done = [...infos.values()].filter(isDone).length;
    const bytes = [...infos.values()].reduce((sum, i) => sum + i.bytes, 0);
    const complete = done >= all;
    el('saved').textContent = complete
      ? `Das ganze Buch ist auf diesem Gerät (${fmtSize(bytes)}).`
      : `${done} von ${all} Kapiteln auf diesem Gerät${bytes ? ` (${fmtSize(bytes)})` : ''}.`;
    el('bar').hidden = !saving;
    el('bar').firstElementChild.style.setProperty('--value', `${mine?.percent || 0}%`);
    const lines = [];
    if (saving) {
      lines.push(stepText(mine.progress) || `${mine.percent} %${mine.restMs ? `, ${fmtRest(mine.restMs)}` : ''}`);
      lines.push('Lass diese Seite offen und den Bildschirm an. Nach einer Unterbrechung geht es an derselben Stelle weiter.');
    } else if (failure) lines.push(failure);
    else if (!complete) lines.push(`Dein Gerät spricht das Buch selbst ein. Das dauert, am besten am Ladegerät und im WLAN. ${VOICE_HINT}`);
    el('work').textContent = lines.join(' ');
    el('save').hidden = complete;
    el('save').textContent = saving ? 'Anhalten' : done ? 'Weiter herunterladen' : 'Buch herunterladen';
    el('remove').hidden = !infos.size;
  }

  async function refresh() {
    const wanted = book;
    const next = await chapterInfos(book).catch(() => new Map());
    if (book !== wanted) return;
    infos = next;
    paintChapters();
    paintPlayer();
    paintStorage();
  }

  async function openAt(start) {
    await openBook(book, meta, start);
    await refresh();
  }

  const offMaker = onMaker((event) => {
    if (event.type === 'part' && sameBook(event.book, book)) {
      infos.set(event.chapter, event.info);
      if (isDone(event.info)) paintChapters();
    }
    if (event.type === 'end' && sameBook(event.book, book)) {
      failure = event.error || '';
      if (event.whole && !event.error) toast(`„${meta.title}“ ist jetzt ohne Netz hörbar.`, 'ok');
    }
    paintPlayer();
    paintStorage();
  });
  const offPlayer = onPlayer(paintPlayer);

  const keepMeta = () => saveMeta(book, meta).catch(() => {});

  el('play').addEventListener('click', () => {
    if (playerState()?.playing) { pause(); return; }
    play();
    keepMeta();
  });
  el('back').addEventListener('click', () => skip(-15));
  el('fwd').addEventListener('click', () => skip(30));
  chapterSelect.addEventListener('change', () => { jumpTo(Number(chapterSelect.value)); chapterSelect.blur(); });
  el('seek').addEventListener('input', (e) => { seeking = true; el('pos').textContent = fmtTime(Number(e.target.value)); });
  el('seek').addEventListener('change', (e) => { seeking = false; seek(Number(e.target.value)); });
  el('rate').addEventListener('change', (e) => setRate(Number(e.target.value)));
  el('voice').addEventListener('change', async (e) => {
    const making = makerState();
    if (making && sameBook(making.book, book)) stopMaking();
    const chapter = playerState()?.chapter || 0;
    book = { ...book, lang: e.target.value };
    try { localStorage.setItem(langKey(bookId), book.lang); } catch { /* gilt bis zum Neuladen */ }
    failure = '';
    await openAt({ chapter, seconds: 0 }); // andere Stimme, andere Längen
  });
  el('save').addEventListener('click', () => {
    if (makerState()?.whole && sameBook(makerState().book, book)) { stopMaking(); return; }
    failure = '';
    navigator.storage?.persist?.().catch(() => {}); // bittet den Browser, das Audio nicht von selbst zu löschen
    keepMeta();
    const first = playerState()?.chapter || 0;
    const order = meta.chapters.map((_, i) => i);
    makeChapters(book, [...order.slice(first), ...order.slice(0, first)], { whole: true });
  });
  el('remove').addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: 'Audio löschen', message: `Das Audio zu „${meta.title}“ von diesem Gerät löschen? Es müsste danach neu erzeugt werden.`,
      confirmLabel: 'Audio löschen', danger: true,
    });
    if (!ok) return;
    const chapter = playerState()?.chapter || 0;
    if (sameBook(makerState()?.book, book)) stopMaking();
    closeBook();
    try {
      await removeBookAudio(user, bookId);
      toast('Audio gelöscht.', 'ok');
    } catch (err) {
      toast(err.message, 'error');
    }
    await openAt({ chapter, seconds: 0 });
  });

  try {
    await openAt(readPosition(book) || { chapter: loaded.startChapter, seconds: 0 });
  } catch (err) {
    el('status').textContent = err.message;
  }
  return () => {
    offMaker();
    offPlayer();
  };
}
