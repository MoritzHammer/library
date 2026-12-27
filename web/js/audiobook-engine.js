// Lädt die Stimme auf das Gerät und bedient den Worker, der Text zu MP3 macht.
import { request } from './api.js';

// Gleicher Name in sw.js. Bleibt über Updates erhalten; erhöhen, wenn sich eine Datei unter gleichem Namen ändert.
const SPEECH_CACHE = 'bibliothek-speech-v1';
const POLL_MS = 2000;
const filesKey = (lang) => `mh_speech_files_v1:${lang}`;

let worker = null;
let workerLang = '';
let starting = null;
let seq = 0;
const waiting = new Map();

const urlOf = (name) => `/api/speech/${name}`;
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

function readKnownFiles(lang) {
  try { return JSON.parse(localStorage.getItem(filesKey(lang)) || 'null'); } catch { return null; }
}

/** Fragt den Server nach den Dateien. Beim allerersten Mal lädt er sie selbst erst herunter (state 'loading'). */
async function askServer(lang, onProgress) {
  for (;;) {
    const status = await request(`/api/speech/${encodeURIComponent(lang)}/prepare`, { method: 'POST' });
    if (status.state === 'ready') {
      const known = { voice: status.voice, files: status.files };
      try { localStorage.setItem(filesKey(lang), JSON.stringify(known)); } catch { /* dann beim nächsten Mal neu fragen */ }
      return known;
    }
    if (status.state === 'error') throw new Error(status.message);
    onProgress({ step: 'server' });
    await wait(POLL_MS);
  }
}

async function readWithProgress(resp, onBytes) {
  if (!resp.body?.getReader) return resp.blob();
  const reader = resp.body.getReader();
  const chunks = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return new Blob(chunks);
    chunks.push(value);
    onBytes(value.length);
  }
}

async function downloadFiles(files, onProgress) {
  if (typeof caches === 'undefined') return; // ohne sicheren Kontext: Der Worker lädt direkt vom Server
  const cache = await caches.open(SPEECH_CACHE);
  const missing = [];
  for (const file of files) if (!(await cache.match(urlOf(file.name)))) missing.push(file);
  const total = missing.reduce((sum, f) => sum + f.bytes, 0);
  let loaded = 0;
  for (const file of missing) {
    const resp = await fetch(urlOf(file.name)); // kit-ok: große Dateien mit Fortschritt in den Offline-Speicher
    if (!resp.ok) throw new Error(`Die Stimme konnte nicht geladen werden (Status ${resp.status}).`);
    const type = resp.headers.get('content-type') || 'application/octet-stream';
    const blob = await readWithProgress(resp, (n) => {
      loaded += n;
      onProgress({ step: 'voice', percent: Math.min(100, Math.round((loaded / total) * 100)) });
    });
    if (blob.size !== file.bytes) throw new Error('Die Stimme wurde unvollständig geladen. Bitte noch einmal versuchen.');
    await cache.put(urlOf(file.name), new Response(blob, { headers: { 'Content-Type': type, 'Content-Length': String(blob.size) } }));
  }
}

function call(message) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    waiting.set(id, { resolve, reject });
    worker.postMessage({ ...message, id });
  });
}

function failAll(message) {
  for (const { reject } of waiting.values()) reject(new Error(message));
  waiting.clear();
}

/** Gibt den Speicher der Stimme wieder frei (am Handy mehrere hundert MB). */
export function stopEngine() {
  worker?.terminate();
  worker = null;
  workerLang = '';
  starting = null;
  failAll('Angehalten.');
}

async function start(lang, onProgress) {
  let known = null;
  try {
    known = await askServer(lang, onProgress);
  } catch (err) {
    known = readKnownFiles(lang);
    // Ohne Netz reicht es, wenn die Stimme schon einmal geladen wurde.
    if (!known || navigator.onLine !== false) throw err;
  }
  await downloadFiles(known.files, onProgress);
  onProgress({ step: 'start' });
  worker = new Worker('/js/audiobook-worker.js');
  workerLang = lang;
  worker.onmessage = ({ data }) => {
    const entry = waiting.get(data.id);
    waiting.delete(data.id);
    if (data.ok) entry?.resolve(data.result);
    else entry?.reject(new Error(data.message));
  };
  worker.onerror = () => {
    stopEngine();
  };
  await call({ type: 'init', voiceFile: known.voice, espeak: lang === 'en' ? 'en-us' : lang });
}

/** Macht aus Sätzen ein Stück MP3: { buffer, seconds }. Startet die Stimme beim ersten Aufruf. */
export async function speakPart(lang, sentences, onProgress) {
  if (starting && workerLang && workerLang !== lang) stopEngine();
  starting ??= start(lang, onProgress);
  const mine = starting;
  try {
    await mine;
  } catch (err) {
    if (starting === mine) stopEngine();
    throw err;
  }
  return call({ type: 'part', sentences });
}
