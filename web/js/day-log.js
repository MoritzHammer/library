// Dialog „Leseeinträge eines Tages“: ansehen, korrigieren, ergänzen, löschen.
// Geöffnet aus der Lesewoche und der letzten Aktivität. Ändert nie den Seitenstand im Buch.

import { api } from './api.js';
import { formatDate, todayIso } from './dates.js';
import { esc, openModal, toast } from './ui.js';

const SOURCES = { koreader: 'KOReader', timer: 'Timer', page: 'Seitenstand', quick: 'Schnellzugriff' };
const WEEKDAYS = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];

function shiftDay(ymd, days) {
  const d = new Date(`${ymd}T12:00:00`);
  d.setDate(d.getDate() + days);
  return todayIso(d);
}

function dayTitle(ymd) {
  return `${WEEKDAYS[new Date(`${ymd}T12:00:00`).getDay()]}, ${formatDate(ymd)}`;
}

function bookOptions(books, item) {
  const opt = (b) => `<option value="${esc(b.id)}" ${b.id === item?.book_id ? 'selected' : ''}>${esc(b.title)}</option>`;
  const byTitle = (a, b) => String(a.title).localeCompare(String(b.title), 'de');
  const reading = books.filter((b) => b.status === 'reading').sort(byTitle);
  const rest = books.filter((b) => b.status !== 'reading').sort(byTitle);
  const missing = item?.book_id && !books.some((b) => b.id === item.book_id)
    ? opt({ id: item.book_id, title: item.book_title || 'Buch' })
    : '';
  return `<option value="">Ohne Buch</option>${missing}
    ${reading.length ? `<optgroup label="Wird gelesen">${reading.map(opt).join('')}</optgroup>` : ''}
    ${rest.length ? `<optgroup label="Weitere Bücher">${rest.map(opt).join('')}</optgroup>` : ''}`;
}

function formHtml(books, date, item = null) {
  const key = item ? item.id : 'neu';
  return `
    <form class="day-log-form" data-form="${esc(key)}" novalidate>
      <div class="field">
        <label for="dayl-book-${esc(key)}">Buch</label>
        <select class="select" id="dayl-book-${esc(key)}" name="book">${bookOptions(books, item)}</select>
      </div>
      <div class="day-log-fields">
        <div class="field">
          <label for="dayl-pages-${esc(key)}">Seiten</label>
          <input class="input" id="dayl-pages-${esc(key)}" name="pages" type="number" inputmode="numeric" min="0" max="10000" value="${item?.pages_read || ''}" />
        </div>
        <div class="field">
          <label for="dayl-minutes-${esc(key)}">Minuten</label>
          <input class="input" id="dayl-minutes-${esc(key)}" name="minutes" type="number" inputmode="numeric" min="0" max="1440" value="${item?.minutes_read || ''}" />
        </div>
        <div class="field">
          <label for="dayl-date-${esc(key)}">Datum</label>
          <input class="input" id="dayl-date-${esc(key)}" name="date" type="date" max="${todayIso()}" value="${esc(item?.log_date || date)}" />
        </div>
      </div>
      <p class="rt-error" role="alert" data-error hidden></p>
      <div class="form-actions">
        <button type="button" class="btn btn--outline btn--sm" data-cancel>Abbrechen</button>
        <button type="submit" class="btn btn--primary btn--sm">Speichern</button>
      </div>
    </form>`;
}

function amount(item) {
  return [
    item.pages_read ? `${item.pages_read} Seiten` : '',
    item.minutes_read ? `${item.minutes_read} Min.` : '',
    SOURCES[item.source] || '',
  ].filter(Boolean).join(', ');
}

/** `estimated` nennt Tage, deren Seiten nur aus dem Lesebeginn geschätzt sind. */
export function openDayLog({ date, books = [], estimated = new Set(), onChanged }) {
  let day = date;
  let items = [];
  let editing = null; // Eintrags-ID, 'neu' oder null
  let changed = false;
  let request = 0;

  openModal('Leseeinträge', (modalBody) => {
    // Eigener Behälter: Der Dialog-Host wird wiederverwendet und darf keine Listener behalten.
    const body = document.createElement('div');
    body.className = 'day-log';
    modalBody.appendChild(body);
    const paint = (state = 'ok', message = '') => {
      const isToday = day >= todayIso();
      const pages = items.reduce((s, i) => s + i.pages_read, 0);
      let list = '';
      if (state === 'laden') list = '<p class="meta-label" role="status">Lädt …</p>';
      else if (state === 'fehler') list = `<div class="alert-box" role="alert"><strong>Einträge nicht geladen</strong><span>${esc(message)}</span><button type="button" class="btn btn--outline btn--sm" data-retry>Erneut versuchen</button></div>`;
      else if (!items.length) list = `<p class="hint">${estimated.has(day) ? 'Kein Eintrag. Die Seiten an diesem Tag sind aus dem Lesebeginn geschätzt.' : 'Für diesen Tag ist nichts eingetragen.'}</p>`;
      else {
        list = `<ul class="day-log-list">${items.map((i) => `<li>${editing === i.id ? formHtml(books, day, i) : `
          <div class="day-log-row">
            <span class="day-log-info"><strong>${esc(i.book_title || 'Allgemeines Lesen')}</strong><span class="meta-label">${esc(amount(i))}</span></span>
            <button type="button" class="btn btn--outline btn--sm" data-edit="${esc(i.id)}" aria-label="${esc(i.book_title || 'Allgemeines Lesen')} bearbeiten">Bearbeiten</button>
            <button type="button" class="icon-btn" data-delete="${esc(i.id)}" aria-label="Eintrag löschen: ${esc(i.book_title || 'Allgemeines Lesen')}" title="Eintrag löschen"><span aria-hidden="true">✕</span></button>
          </div>`}</li>`).join('')}</ul>`;
      }
      body.innerHTML = `
        <div class="day-log-nav">
          <button type="button" class="icon-btn" data-day="-1" aria-label="Tag davor" title="Tag davor"><span aria-hidden="true">←</span></button>
          <span class="day-log-day" aria-live="polite"><strong>${esc(dayTitle(day))}</strong><span class="meta-label">${pages} Seiten eingetragen</span></span>
          <button type="button" class="icon-btn" data-day="1" aria-label="Tag danach" title="Tag danach" ${isToday ? 'disabled' : ''}><span aria-hidden="true">→</span></button>
        </div>
        ${list}
        ${editing === 'neu' ? formHtml(books, day) : state === 'ok' ? '<button type="button" class="btn btn--outline" data-new>Eintrag hinzufügen</button>' : ''}
        <p class="hint">Der Seitenstand im Buch bleibt dabei unverändert.</p>`;
    };

    const load = async () => {
      const mine = ++request;
      editing = null;
      items = [];
      paint('laden');
      try {
        const res = await api.getActivityDay(day);
        if (mine !== request) return;
        items = res;
        paint();
      } catch (err) {
        if (mine === request) paint('fehler', err.message);
      }
    };

    // Die Übersicht dahinter wird erst beim Schließen neu geladen, sonst springt der Dialog zu.
    const done = async (message) => {
      changed = true;
      toast(message, 'ok');
      await load();
    };
    const observer = new MutationObserver(() => {
      if (!host.hidden && document.contains(body)) return;
      observer.disconnect();
      if (changed) onChanged?.();
    });
    const host = modalBody.closest('#modal-backdrop');
    if (host) observer.observe(host, { attributes: true, attributeFilter: ['hidden'] });

    const onClick = async (e) => {
      const t = e.target instanceof Element ? e.target.closest('button') : null;
      if (!t) return;
      if (t.dataset.day) {
        day = shiftDay(day, Number(t.dataset.day));
        await load();
        body.querySelector(`[data-day="${t.dataset.day}"]:not(:disabled)`)?.focus();
      } else if ('retry' in t.dataset) await load();
      else if ('cancel' in t.dataset) {
        editing = null;
        paint();
      } else if ('new' in t.dataset || t.dataset.edit) {
        editing = t.dataset.edit || 'neu';
        paint();
        body.querySelector('[name="pages"]')?.focus();
      } else if (t.dataset.delete) {
        const item = items.find((i) => i.id === t.dataset.delete);
        t.disabled = true;
        try {
          await api.deleteActivity(item.id);
          await done('Eintrag gelöscht.');
        } catch (err) {
          t.disabled = false;
          toast(err.message, 'error');
        }
      }
    };

    const onSubmit = async (e) => {
      e.preventDefault();
      const form = e.target;
      const fields = form.elements;
      const pages = Number(fields.pages.value || 0);
      const minutes = Number(fields.minutes.value || 0);
      const error = form.querySelector('[data-error]');
      const fail = (msg) => { error.textContent = msg; error.hidden = false; };
      if (!Number.isInteger(pages) || !Number.isInteger(minutes) || pages < 0 || minutes < 0 || pages + minutes === 0) {
        fail('Bitte Seiten oder Minuten als ganze Zahl eintragen.');
        return;
      }
      if (!fields.date.value || fields.date.value > todayIso()) {
        fail('Bitte ein Datum bis heute wählen.');
        return;
      }
      const payload = { book_id: fields.book.value || null, log_date: fields.date.value, pages_read: pages, minutes_read: minutes };
      const submit = form.querySelector('[type="submit"]');
      submit.disabled = true;
      try {
        if (form.dataset.form === 'neu') await api.logActivity({ ...payload, update_book_progress: false });
        else await api.updateActivity(form.dataset.form, payload);
        await done('Eintrag gespeichert.');
      } catch (err) {
        submit.disabled = false;
        fail(err.message);
      }
    };

    body.addEventListener('click', onClick);
    body.addEventListener('submit', onSubmit);
    load();
  });
}
