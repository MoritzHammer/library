// Reader-Fortschritt explizit speichern und offline vormerken (T07).
//
// Jeder Stand wird zuerst in localStorage vorgemerkt (überlebt Browserneustart)
// und dann per PUT /api/books/{id}/reader-progress übertragen. Erst eine
// Serverbestätigung entfernt den Eintrag. Pro Buch wird nur der jüngste Stand
// gehalten. Liefert der Server 409, liegt auf einem anderen Gerät ein neuerer
// Stand; der Eintrag bleibt als Konflikt stehen, bis der Nutzer entscheidet.

import { api, ApiError } from './api.js';

const KEY = 'mh_reader_pending_v1';
const listeners = new Set();
let flushing = null;
// Letzte Serverbestätigung je Buch: Daran erkennt der Server den eigenen Stand, auch wenn die Uhr des Geräts nachgeht.
const confirmedAt = new Map();

function readAll() {
  try {
    const raw = localStorage.getItem(KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeAll(all) {
  try {
    localStorage.setItem(KEY, JSON.stringify(all));
    return true;
  } catch {
    return false;
  }
}

function emit(bookId, status) {
  for (const fn of listeners) {
    try { fn(bookId, status); } catch { /* Listener-Fehler ignorieren */ }
  }
}

/** Status-Listener: fn(bookId, { state, entry?, server?, message? }). Rückgabe: Abmelden. */
export function onProgressStatus(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function pendingFor(bookId) {
  return readAll()[bookId] || null;
}

export function pendingCount() {
  return Object.keys(readAll()).length;
}

/** Stand vormerken. Liefert false, wenn der Browser nichts speichern kann. */
export function queueProgress({ bookId, fileId, chapter, totalChapters, page = null, at = 0, clientUpdatedAt = new Date().toISOString() }) {
  const all = readAll();
  all[bookId] = { bookId, fileId, chapter, totalChapters, page, at, clientUpdatedAt, conflict: null };
  const ok = writeAll(all);
  emit(bookId, { state: 'pending', entry: all[bookId] });
  return ok;
}

export function discardPending(bookId, onlyIfUpdatedAt = null) {
  const all = readAll();
  if (!all[bookId]) return;
  if (onlyIfUpdatedAt && all[bookId].clientUpdatedAt !== onlyIfUpdatedAt) return;
  delete all[bookId];
  writeAll(all);
}

async function sendOne(entry, { force = false } = {}) {
  try {
    const res = await api.saveReaderProgress(entry.bookId, {
      chapter: entry.chapter,
      total_chapters: entry.totalChapters,
      page: entry.page ?? null,
      base_updated_at: confirmedAt.get(entry.bookId) || null,
      client_updated_at: entry.clientUpdatedAt,
      force,
    });
    if (res?.progress?.updated_at) confirmedAt.set(entry.bookId, res.progress.updated_at);
    // Nur entfernen, wenn inzwischen kein neuerer Stand vorgemerkt wurde.
    discardPending(entry.bookId, entry.clientUpdatedAt);
    emit(entry.bookId, { state: 'saved', entry, server: res?.progress || null });
    return 'saved';
  } catch (err) {
    if (err instanceof ApiError && err.status === 409) {
      const all = readAll();
      if (all[entry.bookId] && all[entry.bookId].clientUpdatedAt === entry.clientUpdatedAt) {
        all[entry.bookId].conflict = err.data?.server || {};
        writeAll(all);
      }
      emit(entry.bookId, { state: 'conflict', entry, server: err.data?.server || null, message: err.message });
      return 'conflict';
    }
    const offline = !(err instanceof ApiError) || err.status >= 500 || err.status === 503;
    if (!offline && err instanceof ApiError && err.status >= 400 && err.status < 500) {
      // Dauerhafte Ablehnung (z. B. Buch gelöscht): nicht endlos wiederholen.
      discardPending(entry.bookId, entry.clientUpdatedAt);
      emit(entry.bookId, { state: 'rejected', entry, message: err.message });
      return 'rejected';
    }
    emit(entry.bookId, { state: 'pending', entry, message: err.message });
    return 'pending';
  }
}

/** Überträgt alle vorgemerkten Stände ohne Konflikt. Parallele Aufrufe teilen sich einen Lauf. */
export function flushPending() {
  if (flushing) return flushing;
  flushing = (async () => {
    const results = [];
    const sent = new Set();
    // Während einer Übertragung kann ein neuerer Stand dazukommen; er geht im selben Lauf mit.
    for (;;) {
      const entry = Object.values(readAll()).find((e) => !e.conflict && !sent.has(`${e.bookId} ${e.clientUpdatedAt}`));
      if (!entry) return results;
      sent.add(`${entry.bookId} ${entry.clientUpdatedAt}`);
      results.push(await sendOne(entry));
    }
  })().finally(() => { flushing = null; });
  return flushing;
}

/** Konflikt lösen: 'keep-local' überschreibt den Server, 'use-server' verwirft den lokalen Stand. */
export async function resolveConflict(bookId, choice) {
  const entry = pendingFor(bookId);
  if (!entry) return null;
  if (choice === 'use-server') {
    discardPending(bookId);
    emit(bookId, { state: 'saved', entry, server: entry.conflict });
    return 'discarded';
  }
  return sendOne({ ...entry, conflict: null }, { force: true });
}

let started = false;
/** Einmal beim App-Start: bei Online-Wechsel und Rückkehr in den Tab übertragen. */
export function startProgressSync() {
  if (started) return;
  started = true;
  window.addEventListener('online', () => { flushPending(); });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') flushPending();
  });
  flushPending();
}
