// Tagebuch (#/tagebuch): Verlauf der gelesenen Bücher nach Monaten, als Liste oder als Cover.
// Jahr, Bewertung und wie viel aufgeklappt ist stehen in der Adresse, damit Zurück von einem Buch dort weitergeht.

import { $, html, render } from '/kit/js/dom.js';
import { emptyState } from '/kit/js/shapes.js';
import { request } from './api.js';
import { formatDate, todayIso } from './dates.js';
import { fmtStars, renderCoverMarkup } from './ui.js';

const VIEW_KEY = 'bib_diary_view';
const STEP = 60;
const RATINGS = [['10', '5 Sterne'], ['8', 'Ab 4 Sternen'], ['6', 'Ab 3 Sternen'], ['4', 'Ab 2 Sternen'], ['0', 'Ohne Bewertung']];

const named = (iso, options) => new Date(`${iso}T12:00`).toLocaleDateString('de-DE', options);
const plural = (n) => (n === 1 ? '1 Eintrag' : `${n} Einträge`);
const bookLink = (e) => `#/book/${encodeURIComponent(e.id)}`;
const cover = (e) => html`<span class="book-cover-frame">${renderCoverMarkup(e)}</span>`;
const stars = (e) => (e.rating ? html`<span class="diary-stars">${fmtStars(e.rating)}</span>` : '');

/** Die Einträge kommen nach Datum sortiert, neueste zuerst. */
function byMonth(entries) {
  const groups = [];
  for (const entry of entries) {
    const name = named(entry.finished_on, { month: 'long', year: 'numeric' });
    if (groups.at(-1)?.name !== name) groups.push({ name, entries: [] });
    groups.at(-1).entries.push(entry);
  }
  return groups;
}

const row = (e) => html`
  <li><a class="list-row diary-row" href="${bookLink(e)}">
    <span class="visually-hidden">Beendet am ${formatDate(e.finished_on)}</span>
    <span class="diary-day" aria-hidden="true"><span class="big-number">${Number(e.finished_on.slice(8))}</span><span class="meta-label">${named(e.finished_on, { weekday: 'short' })}</span></span>
    ${cover(e)}
    <span class="grow diary-main"><span class="list-row-title">${e.title}</span><span class="meta-label">${[e.authors.join(', '), e.page_count ? `${e.page_count} Seiten` : ''].filter(Boolean).join(' · ')}</span></span>
    ${stars(e)}
  </a></li>`;

const card = (e) => html`
  <li><a class="poster-card" href="${bookLink(e)}">
    <span class="visually-hidden">${e.title}</span>
    ${cover(e)}
    <span class="row row--between"><span class="meta-label">${formatDate(e.finished_on)}</span>${stars(e)}</span>
  </a></li>`;

/** Was am selben Tag in einem früheren Jahr beendet wurde. Es zählt nur das Jahr, das am nächsten liegt. */
function lookBack(entries) {
  const now = todayIso();
  const then = entries.filter((e) => e.finished_on.slice(5) === now.slice(5) && e.finished_on < now);
  const year = then[0]?.finished_on.slice(0, 4);
  return { years: now.slice(0, 4) - year, entries: then.filter((e) => e.finished_on.startsWith(year)) };
}

const memory = ({ years, entries }) => html`
  <section class="stack stack--tight" aria-labelledby="diary-memory"><h2 class="shelf-title" id="diary-memory">Heute vor ${years === 1 ? 'einem Jahr' : `${years} Jahren`}</h2>
    <ul class="diary-memories">${entries.map((e) => html`<li><a class="diary-memory" href="${bookLink(e)}">${cover(e)}<span class="diary-main"><span class="list-row-title">${e.title}</span>${stars(e)}</span></a></li>`)}</ul></section>`;

const headHtml = (meta = '', share = '') => html`<div class="page-head"><div><h1 class="section-title">Tagebuch</h1></div><div class="row"><span class="meta-label" role="status">${meta}</span>${share}</div></div>`;

const select = (name, label, options, value) => html`<select class="select" data-filter="${name}" aria-label="${label}">${options.map(([v, text]) => html`<option value="${v}" ${v === value ? 'selected' : ''}>${text}</option>`)}</select>`;

export async function renderDiaryView(root, hash) {
  let all;
  try {
    all = await request('/api/diary');
  } catch (err) {
    render(root, html`${headHtml()}<p class="alert-box" role="alert">${err.message}</p>`);
    return;
  }
  if (!all.length) {
    render(root, html`${headHtml()}${emptyState({
      title: 'Noch nichts eingetragen',
      text: 'Hier steht jedes Buch, das du mit Enddatum als gelesen markierst.',
      action: html`<a class="btn" href="#/">Zu deinen Büchern</a>`,
    })}`);
    return;
  }

  const years = [...new Set(all.map((e) => e.finished_on.slice(0, 4)))];
  const query = new URLSearchParams(hash.split('?')[1] || '');
  const known = (options, value) => (options.includes(value) ? value : '');
  let year = known(years, query.get('jahr'));
  let rating = known(RATINGS.map(([v]) => v), query.get('sterne'));
  let limit = Math.max(STEP, Number(query.get('zeigen')) || 0);
  const back = lookBack(all);

  const matches = (e) => (!year || e.finished_on.startsWith(year)) && (!rating || (rating === '0' ? !e.rating : e.rating >= Number(rating)));

  const remember = () => {
    const next = new URLSearchParams();
    if (year) next.set('jahr', year);
    if (rating) next.set('sterne', rating);
    if (limit > STEP) next.set('zeigen', limit);
    history.replaceState(history.state, '', next.size ? `#/tagebuch?${next}` : '#/tagebuch');
  };

  const draw = () => {
    const grid = localStorage.getItem(VIEW_KEY) === 'cover';
    const filtered = Boolean(year || rating);
    const entries = all.filter(matches);
    const shown = entries.slice(0, limit);
    const left = entries.length - shown.length;
    render(root, html`
      ${headHtml(filtered ? `${entries.length} von ${plural(all.length)}` : plural(all.length), html`<a class="btn btn--sm" href="#/teilen${year ? `?was=jahr/${year}` : ''}">${year ? `${year} teilen` : 'Regale teilen'}</a>`)}
      <div class="stack stack--loose${grid ? '' : ' narrow'}">
        ${back.entries.length && !filtered ? memory(back) : ''}
        <div class="diary-tools">
          <div class="seg-group" role="group" aria-label="Ansicht">
            <button type="button" data-diary-view="liste" aria-pressed="${!grid}">Liste</button><button type="button" data-diary-view="cover" aria-pressed="${grid}">Cover</button>
          </div>
          ${select('jahr', 'Jahr', [['', 'Alle Jahre'], ...years.map((y) => [y, y])], year)}
          ${select('sterne', 'Bewertung', [['', 'Alle Sterne'], ...RATINGS], rating)}
        </div>
        ${!entries.length ? emptyState({ title: 'Kein Eintrag passt', action: html`<button type="button" class="btn" data-clear>Filter zurücksetzen</button>` })
          : grid ? html`<ul class="poster-grid diary-grid">${shown.map(card)}</ul>`
            : byMonth(shown).map((group) => html`<section class="stack stack--tight"><h2 class="shelf-title">${group.name}</h2><ul class="list">${group.entries.map(row)}</ul></section>`)}
        ${left ? html`<div class="pub-more"><button type="button" class="btn" data-more>Weitere ${Math.min(left, STEP)} anzeigen</button></div>` : ''}
      </div>`);
  };

  root.addEventListener('change', (e) => {
    const name = e.target.dataset?.filter;
    if (!name) return;
    if (name === 'jahr') year = e.target.value;
    else rating = e.target.value;
    limit = STEP;
    remember();
    draw();
    $(`[data-filter="${name}"]`, root).focus();
  });
  root.addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    if (btn.dataset.diaryView) {
      localStorage.setItem(VIEW_KEY, btn.dataset.diaryView);
      draw();
      $(`[data-diary-view="${btn.dataset.diaryView}"]`, root).focus();
    } else if ('clear' in btn.dataset) {
      year = '';
      rating = '';
      remember();
      draw();
      $('[data-filter]', root).focus();
    } else if ('more' in btn.dataset) {
      const first = limit;
      limit += STEP;
      remember();
      draw();
      root.querySelectorAll('.diary-row, .diary-grid .poster-card')[first]?.focus({ preventScroll: true });
    }
  });
  draw();
}
