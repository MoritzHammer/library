// Fertiges Audio auf diesem Gerät (IndexedDB), getrennt nach Nutzer. Bewusst nicht im Speicher des Service
// Workers: Den leert jedes Update und jede abgelaufene Anmeldung, und das Erzeugen dauert lange.

const DB_NAME = 'bibliothek-hoerbuch';
const PARTS = 'parts';
const CHAPTERS = 'chapters';
let opening = null;

function openDb() {
  opening ??= new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('Dieser Browser kann kein Audio speichern.'));
      return;
    }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore(PARTS);
      req.result.createObjectStore(CHAPTERS);
    };
    req.onsuccess = () => {
      req.result.onclose = () => { opening = null; };
      resolve(req.result);
    };
    req.onerror = () => reject(req.error);
  }).catch((err) => { opening = null; throw err; });
  return opening;
}

async function run(stores, mode, work) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, mode);
    const req = work(tx);
    tx.oncomplete = () => resolve(req?.result);
    tx.onabort = () => reject(tx.error || new Error('Speichern abgebrochen.'));
    tx.onerror = () => reject(tx.error);
  });
}

// Schlüssel sind Listen; ein leeres Array sortiert hinter allen Zahlen und Texten.
const within = (prefix) => IDBKeyRange.bound(prefix, [...prefix, []]);
const bookKey = ({ user, bookId, fileId, lang }) => [user, bookId, fileId, lang];

/** Speichert ein Stück und den Stand des Kapitels zusammen. info: { total, seconds: [], bytes } */
export function savePart(book, chapter, index, buffer, info) {
  return run([PARTS, CHAPTERS], 'readwrite', (tx) => {
    if (buffer) tx.objectStore(PARTS).put(buffer, [...bookKey(book), chapter, index]);
    tx.objectStore(CHAPTERS).put(info, [...bookKey(book), chapter]);
  });
}

/** Stand je Kapitel: Map(Kapitel -> { total, seconds, bytes }). */
export async function chapterInfos(book) {
  const range = within(bookKey(book));
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const store = db.transaction(CHAPTERS).objectStore(CHAPTERS);
    const keys = store.getAllKeys(range);
    const values = store.getAll(range);
    values.onsuccess = () => resolve(new Map(keys.result
      .map((k, i) => [k[k.length - 1], values.result[i]])
      .filter(([chapter]) => typeof chapter === 'number')));
    values.onerror = () => reject(values.error);
  });
}

/** Titel, Autor und Kapitelnamen, damit das Hörbuch auch ohne Netz spielt. */
export const saveMeta = (book, meta) => run([CHAPTERS], 'readwrite', (tx) => tx.objectStore(CHAPTERS).put(meta, [...bookKey(book), 'meta']));
export const readMeta = (book) => run([CHAPTERS], 'readonly', (tx) => tx.objectStore(CHAPTERS).get([...bookKey(book), 'meta']));

/** Alle Hörbücher eines Nutzers mit gespeicherten Angaben: [{ bookId, fileId, title, author }]. */
export async function listBooks(user) {
  const range = within([user]);
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const store = db.transaction(CHAPTERS).objectStore(CHAPTERS);
    const keys = store.getAllKeys(range);
    const values = store.getAll(range);
    values.onsuccess = () => {
      const books = new Map();
      keys.result.forEach(([, bookId, fileId, , chapter], i) => {
        if (chapter === 'meta') books.set(bookId, { bookId, fileId, title: values.result[i].title, author: values.result[i].author });
      });
      resolve([...books.values()]);
    };
    values.onerror = () => reject(values.error);
  });
}

export function readPart(book, chapter, index) {
  return run([PARTS], 'readonly', (tx) => tx.objectStore(PARTS).get([...bookKey(book), chapter, index]));
}

export function readChapter(book, chapter) {
  return run([PARTS], 'readonly', (tx) => tx.objectStore(PARTS).getAll(within([...bookKey(book), chapter])));
}

function removeRange(prefix) {
  if (typeof indexedDB === 'undefined') return Promise.resolve();
  return run([PARTS, CHAPTERS], 'readwrite', (tx) => {
    tx.objectStore(PARTS).delete(within(prefix));
    tx.objectStore(CHAPTERS).delete(within(prefix));
  });
}

export const removeBookAudio = (user, bookId) => removeRange([user, bookId]);
export const removeUserAudio = (user) => removeRange([user]);

export const isDone = (info) => Boolean(info) && info.seconds.length >= info.total;
export const duration = (info) => (info ? info.seconds.reduce((a, b) => a + b, 0) : 0);
