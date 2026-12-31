// Funktions-Tour (T87). Dynamisch geladen, ohne Bibliothek. Schritte sind Daten: Route, Selektor,
// Titel und Text. Hervorhebung am echten Element, fehlende oder verborgene Elemente werden
// übersprungen. Mobil ist die Sprechblase ein Bottom-Sheet. Auf dem Handy gibt es keine Seitenleiste:
// Schritte mit `desktopOnly` entfallen dort, Schritte mit `mobileOnly` zeigen die Ziele der unteren Leiste und „Mehr“.
import { html, render } from '/kit/js/dom.js';
import { api } from './api.js';

const MOBILE_MQ = window.matchMedia('(max-width: 960px)');
const REDUCED_MQ = window.matchMedia('(prefers-reduced-motion: reduce)');
const WAIT_MS = 4000; // nach einem Seitenwechsel (Inhalte laden nach)
const WAIT_SAME_MS = 600; // Ziel auf der schon geöffneten Seite
const GAP = 14;

// Datenliste der Tour. `sel` darf mehrere Selektoren mit Komma enthalten (erster sichtbarer gewinnt).
export const TOUR_STEPS = [
  { route: '#/', sel: '#gs-root', title: 'Seitenleiste', text: 'Hier liegen Darstellung, Suche, Ansicht, Aktionen und Einstellungen. Die Suche findet Bücher, Regale, Tags und Einstellungen.', desktopOnly: true },
  { route: '#/', sel: '#mobile-bottom-nav', title: 'Untere Leiste', text: 'Fünf Ziele: Übersicht, Bücher, Suche, Entdecken und Mehr. Unter Mehr liegen Statistik, Zitate, Regale, Tags und Einstellungen.', mobileOnly: true },
  { route: '#/', sel: '#btn-open-add', title: 'Buch hinzufügen', text: 'Mit „+ Buch“ scannst du eine ISBN, suchst nach Titel oder Autor oder lädst eine Datei hoch.', mobileOnly: true },
  { route: '#/', sel: '.book-card', title: 'Buchkarten', text: 'Ein Klick öffnet das Buch. Mit der rechten Maustaste öffnest du das Schnellmenü.', mobileText: 'Lang auf eine Karte drücken öffnet das Schnellmenü.' },
  { route: '#/', sel: '.shelf-section', title: 'Regale', text: 'Regale ordnen Bücher nach Themen oder Status. Mit R wechselst du zur Normalansicht.', mobileText: 'Regale ordnen Bücher nach Themen oder Status. Im Filter-Blatt wechselst du zur Normalansicht.' },
  { route: '#/', sel: '#btn-manage-tags', title: 'Tags', text: 'Tags sind farbige Schlagwörter. Du vergibst sie pro Buch und filterst danach.', desktopOnly: true },
  { route: '#/mehr', sel: '#more-tags-row', title: 'Tags', text: 'Tags sind farbige Schlagwörter. Du vergibst sie pro Buch und filterst danach.', mobileOnly: true },
  { route: '#/', sel: '#btn-mobile-filters, #filter-owner', title: 'Filter', text: 'Filter schränken die Liste ein, zum Beispiel nach Besitz, Genre oder Tag.' },
  { route: '#/suche', sel: '#search-input', title: 'Suche', text: 'Die Suche findet Bücher, Regale, Tags und Einstellungen. Darunter startest du eine Volltextsuche in deinen Büchern.', mobileOnly: true },
  { route: '#/discover', sel: '#booklists-section', title: 'Bestenlisten', text: 'Bestenlisten zeigen bekannte Titel. Bücher, die bei dir schon stehen, erkennst du sofort.' },
  { route: 'book', needsBook: true, sel: '#btn-share-book', title: 'Teilen und QR-Code', text: 'Teilen erzeugt einen Link und einen QR-Code zur Buchseite. Die Freigabe lässt sich widerrufen.' },
  { route: '#/quotes', sel: '#view-root .page-head', title: 'Zitate', text: 'Zitate sammelst du aus deinen Büchern oder importierst sie aus Kindle-Clippings.' },
  { route: '#/stats', sel: '#view-root .page-head', title: 'Statistik', text: 'Die Statistik zeigt Lesezeiten und Ziele. Ganz unten speicherst oder teilst du sie als PNG.' },
  { route: '#/settings/hilfe', sel: '#sec-tastenbefehle', title: 'Tastenbefehle', text: 'Mit ? siehst du alle Kürzel, zum Beispiel G und S für die Statistik.', desktopOnly: true },
  { route: '#/settings/hilfe', sel: '#sec-einrichtung', title: 'Einrichtung und Tour', text: 'Die Einrichtung und diese Tour startest du jederzeit wieder.' },
  { route: '#/', sel: '#btn-open-public-requests', title: 'Anfragen und Ablage', text: 'Als Admin siehst du hier Buchanfragen und die Ablage für öffentliche Downloads.', adminOnly: true, desktopOnly: true },
  { route: '#/mehr', sel: '#more-requests-row', title: 'Anfragen und Ablage', text: 'Als Admin siehst du unter Mehr Buchanfragen und die Ablage für öffentliche Downloads.', adminOnly: true, mobileOnly: true },
];

let run = null;

// Startet die Tour. `state.me` bestimmt Admin-Schritte.
export async function startTour({ state } = {}) {
  if (run) return;
  const isAdmin = Boolean(state?.me?.is_admin);
  const mobile = MOBILE_MQ.matches;
  const steps = TOUR_STEPS.filter((s) => (!s.adminOnly || isAdmin) && (!s.desktopOnly || !mobile) && (!s.mobileOnly || mobile));
  const root = document.createElement('div');
  root.className = 'tour';
  render(root, html`
    <div class="tour-spot" aria-hidden="true"></div>
    <section class="tour-bubble" role="dialog" aria-modal="true" aria-labelledby="tour-title" aria-describedby="tour-text">
      <header class="tour-head">
        <span class="tour-count meta-label" id="tour-count"></span>
        <button type="button" class="btn btn--outline btn--sm" id="tour-end" title="Tour beenden">Beenden</button>
      </header>
      <h2 class="tour-title" id="tour-title" tabindex="-1"></h2>
      <p class="tour-text" id="tour-text"></p>
      <footer class="tour-foot">
        <button type="button" class="btn btn--outline" id="tour-prev" title="Vorheriger Schritt">Zurück</button>
        <button type="button" class="btn btn--primary" id="tour-next" title="Nächster Schritt"></button>
      </footer>
    </section>`);
  document.body.append(root);
  document.body.classList.add('is-guided', 'is-tour');
  run = {
    root,
    steps,
    state,
    index: 0,
    current: null,
    startHash: location.hash || '#/',
    lastFocus: document.activeElement,
    bookId: null,
    token: 0,
    busy: false,
  };
  root.querySelector('#tour-end').addEventListener('click', () => endTour());
  root.querySelector('#tour-prev').addEventListener('click', () => move(-1));
  root.querySelector('#tour-next').addEventListener('click', () => move(1));
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('resize', reposition);
  window.addEventListener('scroll', reposition, { capture: true, passive: true });
  await show(0, 1);
}

async function move(delta) {
  if (!run || run.busy) return;
  const target = run.index + delta;
  if (delta > 0 && target >= run.steps.length) {
    endTour();
    return;
  }
  await show(target, delta);
}

// Zeigt den ersten erreichbaren Schritt ab `from` in Richtung `dir`.
async function show(from, dir) {
  const token = ++run.token;
  run.busy = true;
  try {
    await findStep(from, dir, token);
  } finally {
    if (run) run.busy = false;
  }
}

async function findStep(from, dir, token) {
  let i = from;
  while (run && i >= 0 && i < run.steps.length) {
    const step = run.steps[i];
    const before = location.hash || '#/';
    if (step.route === 'book') {
      if (!run.bookId) run.bookId = await firstOwnBookId();
      if (token !== run.token) return;
      if (!run.bookId) { i += dir; continue; }
      // Der Teilen-Knopf liegt im Teil „Verwaltung“ der Buchseite.
      setHash(`#/book/${encodeURIComponent(run.bookId)}?teil=verwaltung`);
    } else {
      setHash(step.route);
    }
    const el = await waitFor(step.sel, (location.hash || '#/') === before ? WAIT_SAME_MS : WAIT_MS);
    if (token !== run.token) return;
    if (!el) { i += dir; continue; }
    renderStep(i, el);
    return;
  }
  if (run && token === run.token && dir > 0) endTour();
}

async function firstOwnBookId() {
  try {
    const books = await api.listBooks();
    return books.find((b) => b.is_mine !== false)?.id || null;
  } catch {
    return null;
  }
}

function setHash(hash) {
  if (location.hash !== hash) location.hash = hash;
}

function findVisible(sel) {
  for (const part of sel.split(',')) {
    const el = document.querySelector(part.trim());
    if (el && el.getClientRects().length > 0) return el;
  }
  return null;
}

// Wartet kurz auf asynchron gerendertes Ziel.
async function waitFor(sel, limit) {
  const started = Date.now();
  while (Date.now() - started < limit) {
    const el = findVisible(sel);
    if (el) return el;
    await new Promise((r) => setTimeout(r, 60));
  }
  return null;
}

function renderStep(index, el) {
  run.index = index;
  run.current = el;
  const step = run.steps[index];
  const mobile = MOBILE_MQ.matches;
  const total = run.steps.length;
  const last = index === total - 1;
  const { root } = run;
  root.querySelector('#tour-count').textContent = `Schritt ${index + 1} von ${total}`;
  root.querySelector('#tour-title').textContent = step.title;
  root.querySelector('#tour-text').textContent = mobile && step.mobileText ? step.mobileText : step.text;
  const prev = root.querySelector('#tour-prev');
  prev.hidden = index === 0;
  const next = root.querySelector('#tour-next');
  next.textContent = last ? 'Fertig' : 'Weiter';
  // Mobil verdeckt das Bottom-Sheet die untere Hälfte, hohe Ziele beginnen immer oben.
  const top = mobile || el.offsetHeight > window.innerHeight * 0.6;
  el.style.scrollMarginTop = '88px';
  el.scrollIntoView({ block: top ? 'start' : 'center', behavior: REDUCED_MQ.matches ? 'auto' : 'smooth' });
  el.style.scrollMarginTop = '';
  next.focus({ preventScroll: true });
  // Scrollen, Drawer-Animation und nachladende Inhalte verschieben das Ziel: kurz nachführen.
  const until = performance.now() + 900;
  const follow = () => {
    if (!run || run.current !== el) return;
    reposition();
    if (performance.now() < until) requestAnimationFrame(follow);
  };
  follow();
}

// Hervorhebung und Sprechblase am Ziel. Die Blase bleibt im Fenster; mobil ist sie unten fixiert.
function reposition() {
  if (!run || !run.current) return;
  const el = run.current;
  const spot = run.root.querySelector('.tour-spot');
  const bubble = run.root.querySelector('.tour-bubble');
  if (!el.isConnected || el.getClientRects().length === 0) return;
  const r = el.getBoundingClientRect();
  const pad = 6;
  spot.style.left = `${Math.max(0, r.left - pad)}px`;
  spot.style.top = `${Math.max(0, r.top - pad)}px`;
  spot.style.width = `${Math.min(window.innerWidth, r.width + pad * 2)}px`;
  spot.style.height = `${Math.min(window.innerHeight, r.height + pad * 2)}px`;
  if (MOBILE_MQ.matches) {
    bubble.style.left = '';
    bubble.style.top = '';
    return;
  }
  const bw = bubble.offsetWidth;
  const bh = bubble.offsetHeight;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  let left = r.left + r.width / 2 - bw / 2;
  left = Math.min(Math.max(12, left), Math.max(12, vw - bw - 12));
  let top = r.bottom + GAP;
  if (top + bh > vh - 12) top = r.top - GAP - bh;
  top = Math.min(Math.max(12, top), Math.max(12, vh - bh - 12));
  bubble.style.left = `${Math.round(left)}px`;
  bubble.style.top = `${Math.round(top)}px`;
}

function onKey(e) {
  if (!run) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    endTour();
    return;
  }
  const typing = e.target instanceof Element && e.target.closest('input, textarea, select, [contenteditable="true"]');
  if (!typing && e.key === 'ArrowRight') { e.preventDefault(); move(1); return; }
  if (!typing && e.key === 'ArrowLeft') { e.preventDefault(); if (run.index > 0) move(-1); return; }
  if (e.key === 'Tab') {
    const focusable = [...run.root.querySelectorAll('.tour-bubble button:not([hidden]):not([disabled])')];
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (e.shiftKey && (document.activeElement === first || !run.root.contains(document.activeElement))) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (document.activeElement === last || !run.root.contains(document.activeElement))) {
      e.preventDefault();
      first.focus();
    }
  }
}

// Räumt alles auf, stellt die Ausgangsroute wieder her und speichert den Abschluss.
export function endTour() {
  if (!run) return;
  const { root, startHash, lastFocus, state } = run;
  run = null;
  window.removeEventListener('keydown', onKey, true);
  window.removeEventListener('resize', reposition);
  window.removeEventListener('scroll', reposition, { capture: true });
  root.remove();
  document.body.classList.remove('is-guided', 'is-tour');
  setHash(startHash);
  if (state?.me) state.me.tour_done = true;
  api.setOnboarding({ tour_done: true }).catch(() => {});
  if (lastFocus && lastFocus.isConnected) lastFocus.focus?.({ preventScroll: true });
}

// Für Tests und Hilfsaufrufe.
export function isTourRunning() {
  return Boolean(run);
}

