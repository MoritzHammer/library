// Offline eintragen und später senden. Nur für Änderungen, die auch Stunden später noch richtig sind.
// Jeder Auftrag trägt eine Kennung (X-Kit-Once). Kam er beim ersten Mal doch an, wirkt er kein zweites Mal.
// Er gehört dem Nutzer, der ihn angelegt hat, und wird nie unter einem anderen Namen gesendet.
// Ereignis 'kit:outbox', sobald sich die Liste ändert.
import { api } from './api.js';
import { $, html, render } from './dom.js';
import { banner } from './shell.js';
import { openModal, toast } from './ui.js';

const KEY = 'mh_outbox';
// Der Server ist nicht da oder überlastet. Alles andere ist eine Antwort, die sich durch Warten nicht ändert.
const TEMPORARY = new Set([0, 429, 502, 503, 504]);
const RETRY_MIN = 30_000;
const RETRY_MAX = 600_000;
/** Ergebnis von sendOrKeep, wenn der Auftrag wartet. */
export const QUEUED = Object.freeze({ queued: true });

let owner = null;
let flushing = null;
let timer = null;
let pause = RETRY_MIN;
const answers = new Map();

function read() {
  try {
    const list = JSON.parse(localStorage.getItem(KEY));
    return Array.isArray(list) ? list : [];
  } catch { return []; }
}

/** false, wenn das Gerät nichts speichern kann. Dann gilt der Auftrag nicht als angenommen. */
function write(list) {
  try {
    if (list.length) localStorage.setItem(KEY, JSON.stringify(list));
    else localStorage.removeItem(KEY);
  } catch { return false; }
  dispatchEvent(new CustomEvent('kit:outbox'));
  return true;
}

const without = (id) => read().filter((item) => item.id !== id);
const mine = () => read().filter((item) => item.user === owner);
const deliver = ({ method, url, body, id }) => api[method === 'DELETE' ? 'del' : method.toLowerCase()](url, method === 'DELETE' ? { body, once: id } : body, { once: id });
const many = (n, one, more) => (n === 1 ? `1 ${one}` : `${n} ${more}`);

/** Immer frisch gefragt: Inzwischen kann jemand anderes angemeldet sein. */
async function whoami() {
  try { owner = (await api.get('/api/me', { cache: 'no-store' })).username; } catch { /* offline: der zuletzt bekannte Nutzer */ }
  return owner;
}

/** Eigene wartende Aufträge, auf Wunsch nur zu einer Adresse, damit die Ansicht sie zeigen kann: [{ method, url, body, label }]. */
export const pending = (url = null) => mine().filter((item) => !item.error && (!url || item.url === url));

/**
 * Sendet sofort oder merkt sich den Auftrag, wenn der Server nicht erreichbar ist. Ergebnis: die Antwort oder QUEUED.
 * Lehnt der Server ab, kommt der Fehler wie bei api. label steht in der Liste der wartenden Einträge.
 */
export async function sendOrKeep(method, url, body, { label }) {
  if (!owner) await whoami();
  const item = { id: crypto.randomUUID(), user: owner, method, url, body, label, at: Date.now() };
  if (!owner || !pending().length) {
    try {
      return await deliver(item);
    } catch (err) {
      if (!owner || !TEMPORARY.has(err.status) || !keep(item)) throw err;
    }
    toast('Gespeichert. Wird gesendet, sobald der Server erreichbar ist.');
    planRetry();
    return QUEUED;
  }
  // Es wartet schon etwas: hinten anstellen, damit die Reihenfolge stimmt.
  if (!keep(item)) throw new Error('Auf diesem Gerät ist kein Platz mehr zum Zwischenspeichern.');
  await flushing;
  await flushOutbox();
  const failed = read().find((i) => i.id === item.id && i.error);
  if (failed) { write(without(item.id)); throw new Error(failed.error); }
  if (!answers.has(item.id)) return QUEUED;
  const answer = answers.get(item.id);
  answers.delete(item.id);
  return answer;
}

function keep(item) {
  // Zweimal dasselbe Objekt geändert: Der neue Stand ersetzt den alten.
  const same = (i) => item.method === 'PUT' && i.method === 'PUT' && i.url === item.url && i.user === item.user;
  return write([...read().filter((i) => !same(i)), item]);
}

/** Sendet Wartendes der Reihe nach. Zwei offene Tabs wechseln sich ab, statt dasselbe zu senden. */
export function flushOutbox() {
  flushing ??= (navigator.locks ? navigator.locks.request(KEY, run) : run()).finally(() => { flushing = null; });
  return flushing;
}

async function run() {
  if (!read().some((i) => !i.error) || !await whoami()) return;
  let sent = 0;
  let failed = 0;
  for (let item = pending()[0]; item; [item] = pending()) {
    try {
      answers.set(item.id, await deliver(item));
      write(without(item.id));
      sent++;
    } catch (err) {
      if (TEMPORARY.has(err.status) || err.status === 401) break;
      write(read().map((i) => (i.id === item.id ? { ...i, error: err.message } : i)));
      failed++;
    }
  }
  if (sent) pause = RETRY_MIN;
  if (failed) toast(`${many(failed, 'Änderung wurde', 'Änderungen wurden')} abgelehnt.`, { kind: 'error', actionLabel: 'Ansehen', onAction: openOutbox });
  else if (sent && !pending().length) toast(`${many(sent, 'Änderung', 'Änderungen')} gesendet.`, { kind: 'ok' });
  if (pending().length) planRetry();
}

function planRetry() {
  clearTimeout(timer);
  timer = setTimeout(flushOutbox, pause);
  pause = Math.min(pause * 2, RETRY_MAX);
}

const when = (at) => new Date(at).toLocaleString('de-DE', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });

/** Liste dessen, was wartet oder abgelehnt wurde. */
export function openOutbox() {
  const modal = openModal({ title: 'Noch nicht gesendet', body: html`<div data-list></div>` });
  const host = $('[data-list]', modal.el);
  const draw = () => {
    const items = mine();
    if (!items.length) { modal.close(); return; }
    render(host, html`<div class="stack">
      <p class="hint">Diese Änderungen liegen nur auf diesem Gerät, bis sie gesendet sind.</p>
      <ul class="list">${items.map((i) => html`<li class="list-row trash-row">
        <span class="grow"><span class="list-row-title">${i.label}</span><br><span class="meta-label">${when(i.at)}${i.error ? html`, abgelehnt: ${i.error}` : ', wartet'}</span></span>
        <button type="button" class="btn btn--danger" data-drop="${i.id}" aria-label="${i.label} verwerfen">Verwerfen</button></li>`)}</ul>
      <div class="form-actions"><button type="button" class="btn btn--primary" data-send>Jetzt senden</button></div></div>`);
  };
  host.addEventListener('click', async (e) => {
    const drop = e.target.closest('[data-drop]');
    if (drop) {
      const item = read().find((i) => i.id === drop.dataset.drop);
      write(without(drop.dataset.drop));
      if (item) toast(`„${item.label}“ verworfen.`, { actionLabel: 'Rückgängig', onAction: () => write([...read(), item]) });
      return;
    }
    const send = e.target.closest('[data-send]');
    if (!send) return;
    send.disabled = true;
    write(read().map(({ error, ...i }) => (i.user === owner ? i : { ...i, ...(error && { error }) })));
    await flushOutbox();
    if (pending().length) toast('Der Server ist noch nicht erreichbar.', { kind: 'error' });
  });
  const stop = new AbortController();
  addEventListener('kit:outbox', draw, { signal: stop.signal });
  modal.done.then(() => stop.abort());
  draw();
}

function showBanner() {
  const items = mine();
  if (!items.length) { $('#banner-outbox')?.remove(); return; }
  const failed = items.filter((i) => i.error).length;
  const text = failed ? `${many(failed, 'Änderung wurde', 'Änderungen wurden')} abgelehnt.` : `${many(items.length, 'Änderung wartet', 'Änderungen warten')} auf den Server.`;
  banner('banner-outbox', html`<span data-text></span><button type="button" class="btn">Ansehen</button>`);
  const el = $('#banner-outbox');
  if (!el) return;
  $('[data-text]', el).textContent = text;
  $('button', el).onclick = openOutbox;
}

/** Einmal beim Start, nach initShell(): zeigt Wartendes an und sendet es, sobald es geht. */
export async function initOutbox() {
  addEventListener('kit:outbox', showBanner);
  addEventListener('storage', (e) => { if (e.key === KEY) dispatchEvent(new CustomEvent('kit:outbox')); });
  const now = () => { pause = RETRY_MIN; if (read().length) flushOutbox(); };
  addEventListener('online', now);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) now(); });
  await whoami();
  if (!read().length) return;
  dispatchEvent(new CustomEvent('kit:outbox'));
  await flushOutbox();
}
