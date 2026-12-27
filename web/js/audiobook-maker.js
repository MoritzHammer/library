// Erzeugt Kapitel für Kapitel Audio und legt jedes Stück sofort ab. Es läuft immer nur ein Auftrag.
// Nach einer Unterbrechung geht es beim ersten fehlenden Stück weiter.
import { api } from './api.js';
import { speakPart, stopEngine } from './audiobook-engine.js';
import { chapterInfos, isDone, savePart } from './audiobook-store.js';
import { chapterParts, partLength } from './audiobook-text.js';
import { readOfflineCachedJson } from './offline-books.js';

let job = null;
let wakeLock = null;
const listeners = new Set();

/** cb(event): { type: 'part', book, chapter, info } nach jedem Stück, sonst { type: 'state' }. */
export function onMaker(cb) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}
const emit = (event) => { for (const cb of [...listeners]) cb(event); };

export const sameBook = (a, b) => Boolean(a && b)
  && a.user === b.user && a.bookId === b.bookId && a.fileId === b.fileId && a.lang === b.lang;

/** Stand des laufenden Auftrags oder null. */
export function makerState() {
  if (!job) return null;
  const { book, whole, chapter, progress, doneChars, totalChars, madeChars, madeMs } = job;
  const msPerChar = madeChars > 0 ? madeMs / madeChars : 0;
  return {
    book, whole, chapter, progress,
    percent: totalChars ? Math.floor((doneChars / totalChars) * 100) : 0,
    restMs: totalChars && msPerChar ? (totalChars - doneChars) * msPerChar : 0,
  };
}

async function keepAwake() {
  if (!job || wakeLock || document.visibilityState !== 'visible' || !navigator.wakeLock) return;
  try {
    const lock = await navigator.wakeLock.request('screen');
    if (!job) { lock.release().catch(() => {}); return; }
    wakeLock = lock;
    lock.addEventListener('release', () => { if (wakeLock === lock) wakeLock = null; });
  } catch { /* Stromsparmodus: Dann schaltet sich der Bildschirm wie gewohnt ab. */ }
}
document.addEventListener('visibilitychange', keepAwake);

async function loadParts(mine, chapter) {
  if (mine.plans.has(chapter)) return mine.plans.get(chapter);
  const { bookId, fileId } = mine.book;
  let data;
  try {
    data = await api.readerChapter(bookId, fileId, chapter);
  } catch (err) {
    data = await readOfflineCachedJson(`/api/books/${encodeURIComponent(bookId)}/files/${encodeURIComponent(fileId)}/chapter/${chapter}`);
    if (!data) throw err;
  }
  const parts = chapterParts(data.html);
  mine.plans.set(chapter, parts);
  return parts;
}

/** Für das ganze Buch vorab alle Texte holen: Danach stimmen Prozent und Restzeit, und das Netz darf weg. */
async function planWholeBook(mine) {
  mine.progress = { step: 'text' };
  emit({ type: 'state' });
  let total = 0;
  let done = 0;
  for (const chapter of [...mine.queue].sort((a, b) => a - b)) {
    const parts = await loadParts(mine, chapter);
    if (job !== mine) return;
    const have = mine.infos.get(chapter);
    parts.forEach((part, i) => {
      total += partLength(part);
      if (have?.total === parts.length && i < have.seconds.length) done += partLength(part);
    });
  }
  mine.totalChars = total;
  mine.doneChars = done;
}

async function makeNextPart(mine, chapter) {
  const parts = await loadParts(mine, chapter);
  if (job !== mine) return;
  const old = mine.infos.get(chapter);
  const info = old?.total === parts.length ? old : { total: parts.length, seconds: [], bytes: 0 };
  const index = info.seconds.length;
  let next = info;
  if (index < parts.length) {
    const onProgress = (progress) => {
      if (job !== mine) return;
      mine.progress = progress;
      emit({ type: 'state' });
    };
    let started = performance.now();
    const { buffer, seconds } = await speakPart(mine.book.lang, parts[index], (p) => {
      started = performance.now(); // Laden der Stimme zählt nicht zur Rechenzeit
      onProgress(p);
    });
    if (job !== mine) return;
    mine.madeMs += performance.now() - started;
    mine.madeChars += partLength(parts[index]);
    mine.doneChars += partLength(parts[index]);
    next = { total: parts.length, seconds: [...info.seconds, seconds], bytes: info.bytes + buffer.byteLength };
    await savePart(mine.book, chapter, index, buffer, next);
  } else {
    await savePart(mine.book, chapter, 0, null, next); // leeres Kapitel merken
  }
  mine.infos.set(chapter, next);
  mine.progress = { step: 'speak' };
  emit({ type: 'part', book: mine.book, chapter, info: next });
}

function describe(err) {
  if (err?.name === 'QuotaExceededError') return 'Der Speicher auf diesem Gerät ist voll. Entferne Audio von anderen Büchern.';
  return err?.message || 'Das Audio konnte nicht erzeugt werden.';
}

async function run(mine) {
  let error = null;
  try {
    mine.infos = await chapterInfos(mine.book);
    keepAwake();
    if (mine.whole) await planWholeBook(mine);
    while (job === mine) {
      // Die Reihenfolge kann sich nach jedem Stück ändern, wenn beim Hören gesprungen wird.
      const chapter = mine.queue.find((c) => !isDone(mine.infos.get(c)));
      if (chapter === undefined) break;
      mine.chapter = chapter;
      await makeNextPart(mine, chapter);
    }
  } catch (err) {
    if (job === mine) error = describe(err);
  }
  if (job !== mine) return;
  stopMaking();
  emit({ type: 'end', book: mine.book, whole: mine.whole, error });
}

/** Erzeugt die Kapitel in dieser Reihenfolge. Ein laufender Auftrag für das ganze Buch zieht sie nur vor. */
export function makeChapters(book, chapters, { whole = false } = {}) {
  if (job && sameBook(job.book, book)) {
    if (!whole || job.whole) {
      job.queue = job.whole ? [...new Set([...chapters, ...job.queue])] : [...chapters];
      return;
    }
  }
  if (job && !sameBook(job.book, book)) stopEngine();
  job = {
    book, whole, queue: [...chapters], infos: new Map(), plans: new Map(), chapter: null,
    progress: { step: 'start' }, doneChars: 0, totalChars: 0, madeChars: 0, madeMs: 0,
  };
  run(job);
  emit({ type: 'state' });
}

export function stopMaking() {
  job = null;
  stopEngine();
  wakeLock?.release().catch(() => {});
  wakeLock = null;
  emit({ type: 'state' });
}
