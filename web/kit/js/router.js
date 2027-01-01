// Hash-Router. Jede Ansicht bekommt einen eigenen Bereich: Späte Antworten einer verlassenen
// Ansicht landen im entfernten Bereich und können die neue nicht überschreiben.
import { $, html, render } from './dom.js';

function match(pattern, path) {
  const a = pattern.split('/').filter(Boolean);
  const b = path.split('/').filter(Boolean);
  if (a.length !== b.length) return null;
  const params = {};
  for (let i = 0; i < a.length; i++) {
    if (a[i].startsWith(':')) {
      try { params[a[i].slice(1)] = decodeURIComponent(b[i]); } catch { return null; }
    } else if (a[i] !== b[i]) return null;
  }
  return params;
}

/**
 * routes: [{ path: '/film/:id', tab: 'tagebuch', title: 'Film', view(ctx) }]
 * tab darf eine Funktion sein, wenn eine Seite von mehreren Zielen aus erreichbar ist.
 * ctx: { root, params, query, signal, onLeave(fn) }. signal an api.get weitergeben, dann bricht die
 * Anfrage beim Verlassen ab.
 */
export function startRouter({ routes, appName, home = '/' }) {
  let root = $('#view-root');
  let controller = null;
  let cleanups = [];
  let first = true;

  async function go() {
    controller?.abort();
    for (const fn of cleanups) { try { fn(); } catch (err) { console.error(err); } }
    cleanups = [];
    controller = new AbortController();
    const { signal } = controller;

    const next = root.cloneNode(false);
    root.replaceWith(next);
    root = next;
    const mine = next;

    const [path, search = ''] = (location.hash.slice(1) || home).split('?');
    let params = null;
    const route = routes.find((r) => (params = match(r.path, path)));
    const tab = typeof route?.tab === 'function' ? route.tab() : route?.tab;
    for (const link of document.querySelectorAll('[data-tab]')) {
      if (tab && link.dataset.tab === tab) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    // Am Handy gehört alles, was nicht in der unteren Leiste steht, zu „Mehr“.
    const nav = $('.bottom-nav');
    if (tab && nav && !$('[aria-current="page"]', nav)) $('[data-tab="mehr"]', nav)?.setAttribute('aria-current', 'page');
    document.title = route?.title ? `${route.title} · ${appName}` : appName;
    if (!first) { scrollTo(0, 0); $('#main')?.focus({ preventScroll: true }); }
    first = false;

    if (!route) {
      render(mine, html`<div class="state-box"><h1 class="section-title">Nicht gefunden</h1><p class="body-copy">Diese Seite gibt es nicht.</p><a class="btn" href="#${home}">Zur Startseite</a></div>`);
      return;
    }
    const onLeave = (fn) => { if (signal.aborted) fn(); else cleanups.push(fn); };
    try {
      await route.view({ root: mine, params, query: new URLSearchParams(search), signal, onLeave });
    } catch (err) {
      if (signal.aborted) return;
      console.error(err);
      render(mine, html`
        <div class="alert-box" role="alert">
          <strong>Diese Seite konnte nicht geöffnet werden</strong>
          <span>${err?.message || 'Unbekannter Fehler'}</span>
          <button type="button" class="btn" data-retry>Erneut versuchen</button>
        </div>`);
      $('[data-retry]', mine).addEventListener('click', go);
    }
  }

  addEventListener('hashchange', (e) => {
    // Zwei Wechsel kurz hintereinander melden sich einzeln, da steht die zweite Adresse schon. Nur ihre eigene Meldung zählt,
    // sonst entsteht die Ansicht doppelt, und was man gerade tippt, ist weg.
    if (e.newURL && new URL(e.newURL).hash !== location.hash) return;
    go();
  });
  go();
  return { reload: go };
}
