// Wiedergabe des Hörbuchs. Es gibt genau einen Player für die ganze App, er spielt beim Blättern weiter.
// Ein fertiges Kapitel läuft als eine Datei. Entsteht es noch, laufen seine Stücke nacheinander.
import { makeChapters, onMaker, sameBook } from './audiobook-maker.js';
import { chapterInfos, duration, isDone, readChapter, readPart } from './audiobook-store.js';

const RATE_KEY = 'mh_audio_rate';
const SAVE_MS = 5000;
const positionKey = (book) => `mh_audio_pos_v1:${book.user}:${book.bookId}`;

const audio = new Audio();
audio.preload = 'auto';
const listeners = new Set();

let now = null; // { book, meta, chapter, info, part (null = ganzes Kapitel), offset }
let wantPlay = false;
let token = 0;
let currentUrl = '';
let ahead = null; // nächste Tondatei, schon geladen: Bei gesperrtem Handy bleibt nach dem Ende kaum Zeit
let lastSave = 0;
let failure = '';

export function onPlayer(cb) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}
const emit = () => { for (const cb of [...listeners]) cb(); };

export function readPosition(book) {
  try {
    const pos = JSON.parse(localStorage.getItem(positionKey(book)) || 'null');
    return pos && pos.fileId === book.fileId && Number.isInteger(pos.chapter) ? pos : null;
  } catch { return null; }
}

function savePosition() {
  if (!now) return;
  lastSave = Date.now();
  try {
    localStorage.setItem(positionKey(now.book), JSON.stringify({ fileId: now.book.fileId, chapter: now.chapter, seconds: Math.floor(position()) }));
  } catch { /* dann beginnt das Kapitel beim nächsten Mal von vorn */ }
}

export function readRate() {
  let saved = null;
  try { saved = localStorage.getItem(RATE_KEY); } catch { /* Standard */ }
  const rate = Number(saved);
  return rate >= 0.5 && rate <= 3 ? rate : 1;
}

export function setRate(rate) {
  try { localStorage.setItem(RATE_KEY, String(rate)); } catch { /* gilt bis zum Neuladen */ }
  audio.defaultPlaybackRate = rate;
  audio.playbackRate = rate;
  updateSession();
}

const position = () => (now ? now.offset + (now.ready ? audio.currentTime || 0 : now.seekTo || 0) : 0);

export function playerState() {
  if (!now) return null;
  return {
    book: now.book, meta: now.meta, chapter: now.chapter, position: position(), duration: duration(now.info),
    complete: isDone(now.info), playing: wantPlay, waiting: wantPlay && !now.ready, failure,
  };
}

const blobUrl = (buffers) => URL.createObjectURL(new Blob(buffers, { type: 'audio/mpeg' }));

function dropAhead() {
  if (ahead) URL.revokeObjectURL(ahead.url);
  ahead = null;
}

function setSource(url) {
  audio.src = url;
  if (currentUrl) URL.revokeObjectURL(currentUrl);
  currentUrl = url;
  audio.playbackRate = readRate();
}

/** Kurze Stille beim Tippen: iOS erlaubt spätere Wiedergabe nur, wenn dieses Element schon gespielt hat. */
function unlock() {
  const bytes = new Uint8Array(44 + 800).fill(128, 44); // 0,1 s Stille, 8 kHz, 8 Bit
  const view = new DataView(bytes.buffer);
  const text = (at, value) => [...value].forEach((c, i) => { bytes[at + i] = c.charCodeAt(0); });
  text(0, 'RIFF'); view.setUint32(4, 836, true); text(8, 'WAVEfmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, 8000, true); view.setUint32(28, 8000, true); view.setUint16(32, 1, true); view.setUint16(34, 8, true);
  text(36, 'data'); view.setUint32(40, 800, true);
  setSource(URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' })));
  audio.play().catch(() => {});
}

async function start() {
  if (!wantPlay) return;
  try {
    await audio.play();
  } catch (err) {
    if (err?.name !== 'NotAllowedError') return; // Quelle inzwischen gewechselt
    wantPlay = false;
    emit();
  }
}

/** Holt die Quelle für eine Stelle: ganzes Kapitel, wenn fertig, sonst das passende Stück. null = noch nicht erzeugt. */
async function sourceFor(book, chapter, info, seconds) {
  if (isDone(info)) return { url: blobUrl(await readChapter(book, chapter)), part: null, offset: 0, at: seconds };
  let offset = 0;
  const list = info?.seconds || [];
  for (let part = 0; part < list.length; part += 1) {
    if (seconds < offset + list[part]) return { url: blobUrl([await readPart(book, chapter, part)]), part, offset, at: seconds - offset };
    offset += list[part];
  }
  return null;
}

function applySource(source) {
  now.part = source.part;
  now.offset = source.offset;
  now.ready = true;
  setSource(source.url);
  now.startAt = source.at;
  if (source.at > 0) audio.currentTime = source.at;
  start();
  prepareAhead();
}

/** Lädt das folgende Stück oder den Anfang des nächsten Kapitels im Voraus. */
async function prepareAhead() {
  if (!now?.ready) return;
  const mine = token;
  dropAhead();
  const { book, chapter, info, part } = now;
  if (part !== null && part + 1 < info.total) {
    if (part + 1 >= info.seconds.length) return;
    const url = blobUrl([await readPart(book, chapter, part + 1)]);
    const next = { url, chapter, info, part: part + 1, offset: now?.offset + info.seconds[part] };
    if (mine === token && now?.part === part) ahead = next;
    else URL.revokeObjectURL(url);
    return;
  }
  const infos = await chapterInfos(book);
  for (let next = chapter + 1; next < now?.meta.chapters.length; next += 1) {
    const nextInfo = infos.get(next);
    if (isDone(nextInfo) && nextInfo.total === 0) continue; // nichts vorzulesen
    const source = await sourceFor(book, next, nextInfo, 0);
    if (!source) return;
    if (mine === token && now?.chapter === chapter && now.part === part) ahead = { ...source, chapter: next, info: nextInfo };
    else URL.revokeObjectURL(source.url);
    return;
  }
}

/** Bestellt dieses und das nächste Kapitel, falls sie noch fehlen. */
async function orderAudio(mine) {
  const { book, chapter, meta } = now;
  const infos = await chapterInfos(book);
  if (mine !== token || !wantPlay) return;
  const wanted = [chapter, chapter + 1].filter((c) => c < meta.chapters.length && !isDone(infos.get(c)));
  if (wanted.length) makeChapters(book, wanted);
}

async function go(chapter, seconds = 0) {
  const mine = ++token;
  dropAhead();
  Object.assign(now, { chapter, info: null, part: null, offset: 0, ready: false, seekTo: seconds });
  audio.pause();
  updateSession();
  emit();
  const infos = await chapterInfos(now.book);
  if (mine !== token) return;
  now.info = infos.get(chapter) || null;
  if (isDone(now.info) && now.info.total === 0) {
    if (chapter + 1 < now.meta.chapters.length) await go(chapter + 1);
    else finish();
    return;
  }
  const done = isDone(now.info);
  const source = await sourceFor(now.book, chapter, now.info, done ? Math.min(seconds, Math.max(0, duration(now.info) - 1)) : seconds);
  if (mine !== token) {
    if (source) URL.revokeObjectURL(source.url);
    return;
  }
  if (source) applySource(source);
  if (wantPlay) await orderAudio(mine);
  emit();
}

function finish() {
  wantPlay = false;
  audio.pause();
  emit();
}

function onEnded() {
  if (!now?.ready) return; // Stille vom Entsperren
  if (ahead) {
    const next = ahead;
    ahead = null;
    const newChapter = next.chapter !== now.chapter;
    Object.assign(now, { chapter: next.chapter, info: next.info });
    applySource({ ...next, at: 0 });
    updateSession();
    savePosition();
    if (newChapter) orderAudio(token).catch(() => {});
    emit();
    return;
  }
  const chapterOver = now.part === null || now.part + 1 >= now.info.total;
  if (!chapterOver) {
    // Das nächste Stück entsteht noch; onMaker spielt es, sobald es da ist.
    now.seekTo = 0;
    now.offset += now.info.seconds[now.part];
    now.ready = false;
    emit();
    go(now.chapter, now.offset).catch(fail);
  } else if (now.chapter + 1 < now.meta.chapters.length) {
    go(now.chapter + 1).catch(fail);
  } else finish();
}

function fail(err) {
  failure = err?.message || 'Die Wiedergabe ist fehlgeschlagen.';
  finish();
}

onMaker((event) => {
  if (!now || !sameBook(event.book, now.book)) return;
  if (event.type === 'end' && event.error && !now.ready) { fail(new Error(event.error)); return; }
  if (event.type !== 'part') return;
  if (ahead?.chapter === event.chapter) ahead.info = event.info;
  if (event.chapter === now.chapter) {
    now.info = event.info;
    if (!now.ready) {
      const reached = isDone(event.info) || duration(event.info) > (now.offset + (now.seekTo || 0));
      if (reached) go(now.chapter, now.offset + (now.seekTo || 0)).catch(fail);
    } else if (!ahead) prepareAhead().catch(() => {});
    emit();
  } else if (now.ready && !ahead) prepareAhead().catch(() => {});
});

/** Wählt Buch und Stelle, ohne zu spielen. Läuft dasselbe Buch schon, bleibt alles, wie es ist. */
export async function openBook(book, meta, start) {
  if (now && sameBook(now.book, book)) {
    now.meta = meta;
    return;
  }
  pause();
  failure = '';
  now = { book, meta, chapter: 0, info: null, part: null, offset: 0, ready: false, seekTo: 0 };
  await go(Math.min(Math.max(0, start.chapter), Math.max(0, meta.chapters.length - 1)), start.seconds || 0);
}

/** Muss direkt aus einem Tippen heraus laufen (siehe unlock). */
export function play() {
  if (!now) return;
  failure = '';
  wantPlay = true;
  if (now.ready) {
    start();
    orderAudio(token).catch(fail);
    emit();
    return;
  }
  unlock();
  go(now.chapter, now.offset + (now.seekTo || 0)).catch(fail);
}

export function pause() {
  wantPlay = false;
  audio.pause();
  savePosition();
  emit();
}

export function jumpTo(chapter, seconds = 0) {
  if (!now || chapter < 0 || chapter >= now.meta.chapters.length) return;
  failure = '';
  if (wantPlay) unlock();
  go(chapter, seconds).then(savePosition).catch(fail);
}

export function seek(seconds) {
  if (!now) return;
  const end = duration(now.info);
  const target = Math.max(0, isDone(now.info) ? Math.min(seconds, Math.max(0, end - 1)) : Math.min(seconds, Math.max(0, end - 0.5)));
  if (now.ready && now.part === null) {
    audio.currentTime = target;
    savePosition();
    updateSession();
    emit();
  } else if (now.info) go(now.chapter, target).then(savePosition).catch(fail);
}
export const skip = (seconds) => seek(position() + seconds);

/** Beendet die Wiedergabe, zum Beispiel weil das Audio gelöscht wird. */
export function closeBook() {
  token += 1;
  wantPlay = false;
  audio.pause();
  audio.removeAttribute('src');
  if (currentUrl) URL.revokeObjectURL(currentUrl);
  currentUrl = '';
  dropAhead();
  now = null;
  if ('mediaSession' in navigator) navigator.mediaSession.metadata = null;
  emit();
}

/** Titel und Tasten auf dem Sperrbildschirm und am Kopfhörer. */
function updateSession() {
  if (!('mediaSession' in navigator) || !now) return;
  const session = navigator.mediaSession;
  const { book, meta, chapter } = now;
  if (typeof MediaMetadata !== 'undefined') {
    session.metadata = new MediaMetadata({
      title: meta.chapters[chapter] || `Kapitel ${chapter + 1}`,
      artist: meta.author,
      album: meta.title,
      artwork: meta.cover ? [{ src: `/api/books/${encodeURIComponent(book.bookId)}/cover`, sizes: '512x512' }] : [],
    });
  }
  const end = duration(now.info);
  if (now.ready && end > 0 && session.setPositionState) {
    try { session.setPositionState({ duration: end, playbackRate: readRate(), position: Math.min(position(), end) }); } catch { /* nur Anzeige */ }
  }
}

if ('mediaSession' in navigator) {
  const actions = {
    play, pause,
    seekbackward: () => skip(-15),
    seekforward: () => skip(30),
    seekto: (e) => seek(e.seekTime),
    previoustrack: () => now && jumpTo(now.chapter - 1),
    nexttrack: () => now && jumpTo(now.chapter + 1),
  };
  for (const [name, handler] of Object.entries(actions)) {
    try { navigator.mediaSession.setActionHandler(name, handler); } catch { /* Taste kennt der Browser nicht */ }
  }
}

audio.addEventListener('ended', onEnded);
audio.addEventListener('loadedmetadata', () => {
  // Safari vergisst eine Stelle, die vor dem Laden gesetzt wurde.
  if (now?.ready && now.startAt > 0 && Math.abs(audio.currentTime - now.startAt) > 1) audio.currentTime = now.startAt;
  if (now) now.startAt = 0;
  updateSession();
});
audio.addEventListener('timeupdate', () => {
  if (!now?.ready) return;
  if (Date.now() - lastSave > SAVE_MS) savePosition();
  emit();
});
// Anruf, Kopfhörer gezogen oder Taste am Gerät: Das Element hält an, ohne dass pause() lief.
audio.addEventListener('pause', () => {
  if (wantPlay && now?.ready && audio.paused && !audio.ended) {
    wantPlay = false;
    savePosition();
    emit();
  }
});
audio.addEventListener('play', () => { if (now?.ready && !wantPlay) { wantPlay = true; emit(); } });
audio.addEventListener('error', () => { if (now?.ready && audio.getAttribute('src')) fail(new Error('Dieses Audio lässt sich nicht abspielen.')); });
window.addEventListener('pagehide', savePosition);
