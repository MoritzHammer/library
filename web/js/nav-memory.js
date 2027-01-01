// Zurück-Navigation mit Gedächtnis. Jeder Verlaufseintrag bekommt in history.state eine ID
// und die ID des Eintrags, von dem aus er geöffnet wurde (parent). Beim Verlassen wird der
// Stand gesichert (Scrollposition, Filter, Ansicht, geladene Karten, Regal-Scrollposition),
// beim Zurückkehren wiederhergestellt. Gespeichert wird nur in sessionStorage (pro Tab).

const STORE_KEY = 'bib_nav_memory';
const MAX_ENTRIES = 80;
const RESTORE_MS = 2500;
const RESTORE_TICK_MS = 50;
const USER_EVENTS = ['wheel', 'touchstart', 'pointerdown', 'keydown'];

let hooks = { getExtra: () => null, applyExtra: () => {} };
let currentId = null;
let restoreToken = 0;
let restoreTimer = 0;

function readStore() {
  try { return JSON.parse(sessionStorage.getItem(STORE_KEY) || '{}') || {}; } catch { return {}; }
}

function writeStore(map) {
  const keys = Object.keys(map);
  for (const k of keys.slice(0, Math.max(0, keys.length - MAX_ENTRIES))) delete map[k];
  try { sessionStorage.setItem(STORE_KEY, JSON.stringify(map)); } catch { /* ohne Speicher keine Erinnerung */ }
}

function updateEntry(id, patch) {
  if (!id) return;
  const map = readStore();
  map[id] = { ...(map[id] || {}), ...patch };
  writeStore(map);
}

function newId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function historyState() {
  return history.state && typeof history.state === 'object' ? history.state : {};
}

// Horizontale Position jeder Regalreihe, in Reihenfolge und mit Titel als Prüfung.
function horizontalPositions() {
  return [...document.querySelectorAll('#view-root .shelf-section')].map((sec) => ({
    k: sec.querySelector('.shelf-title')?.textContent?.trim() || '',
    x: Math.round(sec.querySelector('.shelf-row')?.scrollLeft || 0),
  }));
}

function applyHorizontal(list) {
  if (!Array.isArray(list) || !list.length) return;
  const sections = [...document.querySelectorAll('#view-root .shelf-section')];
  list.forEach((r, i) => {
    const sec = sections[i];
    if (!sec || (sec.querySelector('.shelf-title')?.textContent?.trim() || '') !== r.k) return;
    const row = sec.querySelector('.shelf-row');
    if (row && r.x) row.scrollLeft = r.x;
  });
}

// Sichert den Stand des Eintrags, den wir gerade verlassen. Muss vor dem Umrendern laufen.
function capture() {
  if (!currentId) return;
  updateEntry(currentId, {
    y: Math.round(window.scrollY),
    h: horizontalPositions(),
    extra: hooks.getExtra(),
  });
}

function endRestore() {
  restoreToken++;
  clearTimeout(restoreTimer);
  USER_EVENTS.forEach((ev) => window.removeEventListener(ev, endRestore, true));
}

// Stellt die Position nach dem Rendern wieder her, solange Inhalte (Cover, Bücher) nachladen.
// Sobald der Nutzer selbst scrollt, eine Taste drückt oder klickt, bricht der Versuch ab.
function restoreScroll(y, h) {
  endRestore();
  const token = restoreToken;
  const started = performance.now();
  USER_EVENTS.forEach((ev) => window.addEventListener(ev, endRestore, { capture: true, passive: true }));
  const step = () => {
    if (token !== restoreToken) return;
    applyHorizontal(h);
    if (Math.abs(window.scrollY - y) > 1) window.scrollTo(0, y);
    if (performance.now() - started >= RESTORE_MS) { endRestore(); return; }
    restoreTimer = setTimeout(step, RESTORE_TICK_MS);
  };
  step();
}

const LABELS = [
  ['#/dashboard', 'Zurück zur Übersicht'],
  ['#/discover', 'Zurück zu Entdecken'],
  ['#/booklist/', 'Zurück zur Bestenliste'],
  ['#/stats', 'Zurück zu Statistik'],
  ['#/top', 'Zurück zur Top 10'],
  ['#/tagebuch', 'Zurück zum Tagebuch'],
  ['#/teilen', 'Zurück zu Regale teilen'],
  ['#/quotes', 'Zurück zu Zitate'],
  ['#/circle', 'Zurück zum Lesekreis'],
  ['#/settings', 'Zurück zu Einstellungen'],
  ['#/book/', 'Zurück zum Buch'],
  ['#/read/', 'Zurück zum Reader'],
  ['#/hoeren/', 'Zurück zum Hörbuch'],
];

export function labelFor(hash) {
  const h = hash || '#/';
  const hit = LABELS.find(([prefix]) => h.startsWith(prefix));
  return hit ? hit[1] : 'Zurück zu Bücher';
}

// Am Handy gehört zu „Mehr“ oder „Suche“, was dort nicht selbst in der Leiste steht.
const MOBILE_TAB_OF = { quotes: 'mehr', stats: 'mehr', tagebuch: 'mehr', circle: 'mehr', settings: 'mehr', mehr: 'mehr', textsuche: 'suche', suche: 'suche' };

/** Markiert das offene Ziel oben und in der unteren Leiste. */
export function updateNavActive(tab) {
  document.querySelectorAll('[data-tab]').forEach((a) => {
    const target = a.closest('#mobile-bottom-nav') ? (MOBILE_TAB_OF[tab] ?? tab) : tab;
    if (a.dataset.tab === target) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
}

/** Ziel des Zurück-Knopfs: der Eintrag, von dem aus diese Seite geöffnet wurde, sonst die Bücher-Übersicht. */
export function navBack() {
  const parent = historyState().parent || null;
  const parentHash = parent ? readStore()[parent]?.hash : null;
  if (parentHash) return { href: parentHash, label: labelFor(parentHash), internal: true };
  return { href: '#/', label: labelFor('#/'), internal: false };
}

/** Wird am Anfang von route() aufgerufen. Liefert den Plan, den finishRoute() nach dem Rendern braucht. */
export function beginRoute() {
  const hash = location.hash || '#/';
  const st = historyState();
  let id = st.navId || null;
  let isNew = false;
  if (!id) {
    // Neuer Verlaufseintrag (Klick, Adresse, erster Aufruf). Von einem Reader aus gibt es keinen Vorgänger,
    // sonst führt Zurück vom Buch wieder in den Reader und von dort wieder ins Buch.
    isNew = true;
    id = newId();
    const prevHash = currentId ? readStore()[currentId]?.hash || '' : '';
    const parent = prevHash.startsWith('#/read/') ? null : currentId;
    history.replaceState({ ...st, navId: id, parent }, '', location.href);
  }
  const same = id === currentId;
  if (!same) {
    capture();
    endRestore();
  }
  const h = same ? horizontalPositions() : null;
  const y = window.scrollY;
  currentId = id;
  updateEntry(id, { hash });
  if (same) return { mode: 'keep', y, h };
  if (isNew) {
    window.scrollTo(0, 0);
    return { mode: 'top' };
  }
  const snap = readStore()[id];
  if (!snap) {
    window.scrollTo(0, 0);
    return { mode: 'top' };
  }
  hooks.applyExtra(snap.extra || null);
  return { mode: 'restore', y: snap.y || 0, h: snap.h || [] };
}

/** Wird nach dem Rendern aufgerufen (auch nach Fehlern). */
export function finishRoute(plan) {
  if (!plan || plan.mode === 'top') return;
  restoreScroll(plan.y || 0, plan.h || []);
}

/** Einmal beim App-Start: Browser-Scrollwiederherstellung aus, Rücksprung-Klicks, Sicherung beim Verlassen der Seite. */
export function initNavMemory(options = {}) {
  hooks = { ...hooks, ...options };
  try { history.scrollRestoration = 'manual'; } catch { /* ältere Browser */ }
  window.addEventListener('pagehide', capture);
  document.addEventListener('click', (e) => {
    const a = e.target instanceof Element ? e.target.closest('a[data-nav-back]') : null;
    if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (!navBack().internal) return;
    e.preventDefault();
    history.back();
  });
}
