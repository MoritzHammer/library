// Top 10 des Jahres (#/top?jahr=2026): die besten Bücher selbst wählen, aus dem, was in dem Jahr beendet wurde.

import { $, html, render } from '/kit/js/dom.js';
import { request } from './api.js';
import { navBack } from './nav-memory.js';
import { fmtStars, openModal, registerModalBeforeClose, renderCoverMarkup, toast } from './ui.js';

const MAX = 10;

const icon = (path) => html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="${path}"/></svg>`;
const cover = (book) => html`<div class="book-cover-frame">${renderCoverMarkup(book)}</div>`;

function headHtml(years = [], year = null) {
  const back = navBack();
  return html`
    <a href="${back.internal ? back.href : '#/stats'}" class="detail-back" data-nav-back><span aria-hidden="true">←</span> ${back.internal ? back.label : 'Zurück zu Statistik'}</a>
    <div class="page-head">
      <div><h1 class="section-title">Top 10</h1></div>
      ${years.length ? html`<div class="page-head-meta"><select class="select" data-year aria-label="Jahr">${years.map((y) => html`<option value="${y}" ${y === year ? 'selected' : ''}>${y}</option>`)}</select></div>` : ''}
    </div>`;
}

export async function renderTopTenView(root, hash) {
  let all;
  try {
    all = await request('/api/top-ten');
  } catch (err) {
    render(root, html`${headHtml()}<p class="alert-box" role="alert">${err.message}</p>`);
    return;
  }
  const years = [...new Set(all.map((b) => b.year))];
  if (!years.length) {
    render(root, html`${headHtml()}
      <div class="state-box"><h2 class="panel-title">Noch nichts zu wählen</h2><p class="body-copy">Sobald du ein Buch mit Enddatum gelesen hast, wählst du hier deine Top 10 des Jahres.</p></div>`);
    return;
  }
  const wanted = Number(new URLSearchParams(hash.split('?')[1] || '').get('jahr'));
  let year = [wanted, new Date().getFullYear()].find((y) => years.includes(y)) ?? years[0];
  render(root, html`${headHtml(years, year)}<div class="top-page" data-choice></div>`);

  // Je Jahr eine Liste. Gezeigt wird sofort, gespeichert der Reihe nach.
  const lists = new Map();
  const listOf = (y) => {
    if (!lists.has(y)) {
      const books = all.filter((b) => b.year === y);
      const top = books.filter((b) => b.position);
      const byRating = [...books].sort((a, b) => (b.rating || 0) - (a.rating || 0) || a.title.localeCompare(b.title, 'de'));
      lists.set(y, { year: y, books: byRating, top, saved: top, queue: Promise.resolve() });
    }
    return lists.get(y);
  };
  let redrawDialog = null;

  const show = (list) => { if (list.year === year) draw(); redrawDialog?.(); };
  const save = (list, next) => {
    list.top = next;
    show(list);
    list.queue = list.queue.then(async () => {
      try {
        await request(`/api/top-ten/${list.year}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ book_ids: next.map((b) => b.id) }),
        });
        list.saved = next;
      } catch (err) {
        toast(err.message, 'error');
        // Wartet schon eine neuere Auswahl, entscheidet die.
        if (list.top === next) { list.top = list.saved; show(list); }
      }
    });
  };

  const edit = () => {
    const list = listOf(year);
    openModal(`Top 10 ${year}`, (el) => {
      redrawDialog = () => {
        const { top } = list;
        render(el, top.length ? html`<ul class="list">${top.map((b, i) => html`
          <li class="list-row top-row">
            <select class="select" data-place="${i}" aria-label="Platz von ${b.title}">${top.map((_, n) => html`<option value="${n}" ${n === i ? 'selected' : ''}>${n + 1}</option>`)}</select>
            ${cover(b)}
            <span class="top-row-main"><span class="list-row-title">${b.title}</span><span class="meta-label">${fmtStars(b.rating)}</span></span>
            <button type="button" class="icon-btn" data-remove="${i}" aria-label="${b.title} entfernen" title="Entfernen">${icon('M5 5l14 14M19 5L5 19')}</button>
          </li>`)}</ul>`
          : html`<p class="body-copy">Alle Plätze sind frei.</p>`);
      };
      redrawDialog();
    });
    const el = $('#modal-body');
    const focus = (selector) => ($(selector, el) ?? $('#modal-close')).focus();
    const listeners = new AbortController();
    el.addEventListener('change', (e) => {
      const from = Number(e.target.dataset.place);
      const to = Number(e.target.value);
      const next = [...list.top];
      next.splice(to, 0, ...next.splice(from, 1));
      save(list, next);
      focus(`[data-place="${to}"]`);
    }, listeners);
    el.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-remove]');
      if (!btn) return;
      const i = Number(btn.dataset.remove);
      const before = list.top;
      save(list, before.filter((_, n) => n !== i));
      focus(`[data-remove="${Math.min(i, before.length - 2)}"]`);
      toast(`„${before[i].title}“ entfernt.`, { actionLabel: 'Rückgängig', onAction: () => save(list, before) });
    }, listeners);
    const off = registerModalBeforeClose(() => {
      off();
      listeners.abort();
      redrawDialog = null;
      // Der Knopf, der den Dialog geöffnet hat, wurde beim Ändern neu gezeichnet.
      setTimeout(() => { if (!root.contains(document.activeElement)) ($('[data-change]', root) ?? $('[data-year]', root))?.focus(); });
    });
  };

  const share = async () => {
    const { top } = listOf(year);
    try {
      const { shareTopTen } = await import('./top-ten-share.js');
      await shareTopTen(top, year);
    } catch {
      toast('Das Bild konnte nicht erstellt werden.', 'error');
    }
  };

  function draw() {
    const list = listOf(year);
    const { top, books } = list;
    const rest = books.filter((b) => !top.some((t) => t.id === b.id));
    const full = top.length >= MAX;
    const el = $('[data-choice]', root);
    render(el, html`
      <section class="top-section" aria-label="Deine Top 10">
        <div class="top-head"><h2 class="shelf-title">Meine Top 10 Bücher ${year}</h2>${top.length ? html`<div class="top-actions">
          <button type="button" class="icon-btn" data-share aria-label="Top 10 teilen" title="Teilen">${icon('M12 15V4M7 8l5-5 5 5M5 13v7h14v-7')}</button>
          <button type="button" class="icon-btn" data-change aria-label="Top 10 ändern" title="Reihenfolge ändern oder entfernen">${icon('M4 20l1-5L16 4l4 4L9 19zM13 7l4 4')}</button></div>` : ''}</div>
        <ol class="top-wall top-places">${Array.from({ length: MAX }, (_, i) => top[i]).map((b, i) => html`<li>${b
          ? html`<a href="#/book/${b.id}" aria-label="Platz ${i + 1}: ${b.title}">${cover(b)}<span class="top-rank" aria-hidden="true">${i + 1}</span></a>`
          : html`<span class="top-empty"><span class="visually-hidden">Platz ${i + 1} ist frei</span><span aria-hidden="true">${i + 1}</span></span>`}</li>`)}</ol>
      </section>
      <section class="top-section" aria-label="Zur Auswahl">
        <h2 class="shelf-title">Gelesen in ${year}</h2>
        ${rest.length ? html`<p class="meta-label">${full ? 'Alle zehn Plätze sind vergeben.' : `Tippe an, was auf Platz ${top.length + 1} soll.`}</p>
          <ul class="top-wall">${rest.map((b) => html`<li><button type="button" class="top-add" data-add="${b.id}" aria-label="${b.title} auf Platz ${Math.min(top.length + 1, MAX)}" ${full ? 'disabled' : ''}>
            ${cover(b)}${b.rating ? html`<span class="badge">${fmtStars(b.rating)}</span>` : ''}</button></li>`)}</ul>`
          : html`<p class="body-copy">Alles Gelesene ist dabei, ${books.length} ${books.length === 1 ? 'Buch' : 'Bücher'}.</p>`}
      </section>`);
    $('[data-change]', el)?.addEventListener('click', edit);
    $('[data-share]', el)?.addEventListener('click', share);
    el.querySelectorAll('[data-add]').forEach((btn, i) => btn.addEventListener('click', () => {
      const book = books.find((b) => b.id === btn.dataset.add);
      save(list, [...list.top, book]);
      const next = el.querySelectorAll('[data-add]:not(:disabled)');
      (next[Math.min(i, next.length - 1)] ?? $('[data-change]', el)).focus({ preventScroll: true });
      toast(`„${book.title}“ steht auf Platz ${list.top.length}.`, { kind: 'ok', actionLabel: 'Rückgängig', onAction: () => save(list, list.top.filter((b) => b !== book)) });
    }));
  }

  $('[data-year]', root).addEventListener('change', (e) => {
    year = Number(e.target.value);
    history.replaceState(history.state, '', `#/top?jahr=${year}`);
    draw();
  });
  draw();
}
