// Leseliste zum Jahresziel: konkrete Bücher, die man in einem Jahr lesen will.
// Wird im Abschnitt „Leseziele“ der Statistik eingehängt. Erledigt ist ein
// Eintrag, wenn das Buch im Zieljahr beendet wurde (Server liefert `done`).

import { api } from './api.js';
import { openModal, closeModal, toast } from './ui.js';


function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

function authorsText(authors) {
  if (Array.isArray(authors)) return authors.join(', ');
  return String(authors || '');
}

function statusLabel(item) {
  if (item.done) return 'Gelesen';
  if (item.status === 'reading') return 'Liest gerade';
  if (item.status === 'read') return 'Gelesen (anderes Jahr)';
  if (item.status === 'abandoned') return 'Abgebrochen';
  return 'Offen';
}

/** Jahre zur Auswahl: das Zieljahr und, im laufenden Jahr, auch das nächste. */
function yearChoices(baseYear) {
  const now = new Date().getFullYear();
  return baseYear === now ? [now, now + 1] : [baseYear];
}

/** Platzhalter, den `mountGoalList` füllt. */
export function goalListHtml() {
  return '<div class="goal-list" id="goal-list" aria-live="polite"></div>';
}

/**
 * Füllt den Platzhalter.
 * @param {HTMLElement} el
 * @param {{ year: number, books: Array, initial?: Array }} opts
 *   `initial`: bereits mit /api/stats geladene Liste für `year` (spart einen Abruf).
 */
export function mountGoalList(el, { year, books, initial = null }) {
  if (!el) return;
  const choices = yearChoices(year);
  let activeYear = year;
  let items = Array.isArray(initial) ? initial : null;

  const render = () => {
    const list = items || [];
    const done = list.filter((i) => i.done).length;
    const pct = list.length ? Math.round((done / list.length) * 100) : 0;
    el.innerHTML = `
      <div class="goal-list-head">
        <div class="goal-list-title">
          <strong>Leseliste</strong>
          ${choices.length > 1 ? `
            <div class="seg-group" role="group" aria-label="Jahr der Leseliste">
              ${choices.map((y) => `<button type="button" data-gl-year="${y}" aria-pressed="${y === activeYear}">${y}</button>`).join('')}
            </div>
          ` : `<span class="meta-label">${activeYear}</span>`}
        </div>
        <button type="button" class="btn btn--outline btn--sm" id="btn-goal-list-add" title="Buch zur Leseliste ${activeYear} hinzufügen">Buch hinzufügen</button>
      </div>
      ${items === null ? '<p class="meta-label">Lädt …</p>' : list.length ? `
        <div class="bar-item">
          <div class="bar-item-head">
            <strong>${done} / ${list.length} gelesen</strong>
            <span class="meta-label">${pct}%</span>
          </div>
          <div class="bar-track"><div class="bar-fill bar-fill--red" style="width:${pct}%"></div></div>
        </div>
        <ol class="goal-list-items">
          ${list.map((i) => `
            <li class="goal-list-item${i.done ? ' is-done' : ''}">
              <span class="goal-list-mark" aria-hidden="true">${i.done ? '✓' : ''}</span>
              <span class="goal-list-text">
                <a href="#/book/${esc(i.book_id)}">${esc(i.title)}</a>
                <span class="meta-label">${esc(authorsText(i.authors) || '–')} · ${esc(statusLabel(i))}</span>
              </span>
              <button type="button" class="btn btn--outline btn--sm" data-gl-remove="${esc(i.book_id)}" title="Von der Leseliste ${activeYear} entfernen" aria-label="„${esc(i.title)}“ entfernen">Entfernen</button>
            </li>
          `).join('')}
        </ol>
      ` : `<p class="body-copy">Noch keine Bücher für ${activeYear} geplant. Lege fest, welche Bücher du lesen willst.</p>`}
    `;
    bind();
  };

  const load = async () => {
    items = null;
    render();
    try {
      items = await api.getGoalBooks(activeYear);
    } catch (err) {
      items = [];
      toast(err.message, 'error');
    }
    if (el.isConnected) render();
  };

  const bind = () => {
    el.querySelectorAll('[data-gl-year]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const y = Number(btn.dataset.glYear);
        if (y === activeYear) return;
        activeYear = y;
        load();
      });
    });
    el.querySelectorAll('[data-gl-remove]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          items = await api.removeGoalBook(activeYear, btn.dataset.glRemove);
          render();
        } catch (err) {
          btn.disabled = false;
          toast(err.message, 'error');
        }
      });
    });
    el.querySelector('#btn-goal-list-add')?.addEventListener('click', () => {
      openGoalBookPicker({
        year: activeYear,
        books: books || [],
        exclude: new Set((items || []).map((i) => i.book_id)),
        onAdded: (fresh) => { items = fresh; if (el.isConnected) render(); },
      });
    });
  };

  if (items === null) load();
  else render();
}

/** Auswahldialog: durchsucht die geladene Bibliothek (Titel und Autor). */
export function openGoalBookPicker({ year, books, exclude, onAdded }) {
  openModal(`Leseliste ${year}`, (body) => {
    body.innerHTML = `
      <div class="field">
        <label for="gl-search">Buch suchen</label>
        <input type="search" id="gl-search" class="input" placeholder="Titel oder Autor" autocomplete="off" />
      </div>
      <p class="meta-label">Auch Bücher von der Wunschliste lassen sich wählen. <span id="gl-count"></span></p>
      <ul class="goal-pick-list" id="gl-results"></ul>
    `;
    const input = body.querySelector('#gl-search');
    const results = body.querySelector('#gl-results');
    const count = body.querySelector('#gl-count');
    const show = () => {
      const q = input.value.trim().toLowerCase();
      const hits = books
        .filter((b) => !exclude.has(b.id))
        .filter((b) => !q
          || String(b.title || '').toLowerCase().includes(q)
          || authorsText(b.authors).toLowerCase().includes(q))
        .sort((a, b) => {
          // Ungelesene zuerst, dann alphabetisch.
          const ra = a.status === 'read' ? 1 : 0;
          const rb = b.status === 'read' ? 1 : 0;
          return ra - rb || String(a.title).localeCompare(String(b.title), 'de');
        });
      count.textContent = `${hits.length} ${hits.length === 1 ? 'Buch' : 'Bücher'}`;
      results.innerHTML = hits.length ? hits.map((b) => `
        <li>
          <button type="button" class="goal-pick" data-gl-add="${esc(b.id)}">
            <strong>${esc(b.title)}</strong>
            <span class="meta-label">${esc(authorsText(b.authors) || '–')}</span>
          </button>
        </li>
      `).join('') : '<li class="meta-label">Keine passenden Bücher.</li>';
    };

    results.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-gl-add]');
      if (!btn) return;
      btn.disabled = true;
      try {
        const fresh = await api.addGoalBook(year, btn.dataset.glAdd);
        exclude.add(btn.dataset.glAdd);
        btn.closest('li')?.remove();
        toast(`Zur Leseliste ${year} hinzugefügt.`, 'ok');
        onAdded?.(fresh);
      } catch (err) {
        btn.disabled = false;
        toast(err.message, 'error');
      }
    });
    input.addEventListener('input', show);
    input.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });
    show();
    input.focus();
  });
}
