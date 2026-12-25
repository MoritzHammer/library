// Gemeinsames für Zitate auf der Zitate- und der Buchseite: Kategorien wählen und verwalten, öffentlich teilen.

import { html, render } from '/kit/js/dom.js';
import { api } from './api.js';
import { openShareDialog } from './share-dialog.js';
import { $, confirmDialog, openModal, toast } from './ui.js';

/** Vorschläge, solange jemand sie nicht übernommen hat. */
const SUGGESTED = ['Weisheit', 'Stil', 'Charakter', 'Weltbau', 'Humor', 'Merksatz', 'Kritik'];

const same = (a, b) => a.toLocaleLowerCase('de') === b.toLocaleLowerCase('de');
const has = (list, name) => list.some((n) => same(n, name));

export const quoteCats = (q) => (Array.isArray(q.categories) ? q.categories : []);

function splitNames(raw) {
  return String(raw || '').split(',').map((n) => n.trim()).filter(Boolean);
}

/**
 * Auswahl mehrerer Kategorien. `all` sind die eigenen Namen, ohne eigene erscheinen die Vorschläge.
 * Gibt `{ get, setAll }` zurück. `get` nimmt auch einen noch nicht bestätigten Namen aus dem Feld mit.
 */
export function mountCategoryPicker(host, { inputId, all = [], selected = [] }) {
  let names = [];
  let chosen = [...selected];
  render(host, html`
    <div class="quote-cat-bar" role="group" aria-label="Kategorien wählen" data-cat-chips></div>
    <div class="quote-cat-new">
      <input type="text" id="${inputId}" class="input" maxlength="200" placeholder="Neue Kategorie, mehrere mit Komma" enterkeyhint="done" autocomplete="off" />
      <button type="button" class="btn btn--outline btn--sm" data-cat-add title="Kategorie hinzufügen">Hinzufügen</button>
    </div>`);
  const chips = $('[data-cat-chips]', host);
  const input = $('input', host);

  const paint = () => {
    render(chips, html`${names.map((n) => html`<button type="button" class="quote-cat-chip" data-cat-pick="${n}" aria-pressed="${has(chosen, n)}">${n}</button>`)}`);
  };
  const setAll = (list) => {
    names = list.length ? [...list] : [...SUGGESTED];
    for (const n of chosen) if (!has(names, n)) names.push(n);
    paint();
  };
  const addTyped = () => {
    for (const n of splitNames(input.value)) {
      const known = names.find((k) => same(k, n));
      if (!known) names.push(n);
      if (!has(chosen, n)) chosen.push(known || n);
    }
    input.value = '';
    paint();
  };

  chips.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-cat-pick]');
    if (!btn) return;
    const n = btn.dataset.catPick;
    chosen = has(chosen, n) ? chosen.filter((c) => !same(c, n)) : [...chosen, n];
    btn.setAttribute('aria-pressed', String(has(chosen, n)));
  });
  $('[data-cat-add]', host).addEventListener('click', () => { addTyped(); input.focus(); });
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    addTyped();
  });
  setAll(all);
  return { get: () => { addTyped(); return [...chosen]; }, setAll };
}

/** Eigene Kategorien anlegen, umbenennen, zusammenlegen und löschen. `onChanged` läuft nach jeder Änderung. */
export function openCategoryManager({ categories, onChanged }) {
  openModal('Kategorien bearbeiten', (body) => {
    const paint = (cats) => {
      const names = cats.map((c) => c.name);
      const missing = SUGGESTED.filter((n) => !has(names, n));
      render(body, html`
        <form class="quote-cat-new" id="cat-add-form">
          <input type="text" id="cat-add-input" class="input" maxlength="200" placeholder="Neue Kategorie, mehrere mit Komma" aria-label="Neue Kategorien" autocomplete="off" />
          <button type="submit" class="btn btn--primary btn--sm" title="Kategorien anlegen">Hinzufügen</button>
        </form>
        ${missing.length ? html`
          <div class="quote-cat-bar" role="group" aria-label="Vorschläge">
            ${missing.map((n) => html`<button type="button" class="quote-cat-chip" data-cat-suggest="${n}" title="${n} anlegen"><span aria-hidden="true">+&nbsp;</span>${n}</button>`)}
          </div>` : ''}
        ${cats.length ? html`
          <ul class="quote-cat-list">
            ${cats.map((c) => html`
              <li>
                <input type="text" class="input" data-cat-rename="${c.id}" value="${c.name}" maxlength="48" aria-label="Name von ${c.name}" autocomplete="off" />
                <span class="meta-label">${c.count} ${c.count === 1 ? 'Zitat' : 'Zitate'}</span>
                <button type="button" class="btn btn--danger btn--sm" data-cat-del="${c.id}" title="${c.name} löschen, Zitate bleiben erhalten">Löschen</button>
              </li>`)}
          </ul>
          <p class="meta-label">Zum Umbenennen den Namen ändern und Enter drücken.</p>` : html`<p class="body-copy">Noch keine eigenen Kategorien.</p>`}`);

      const run = async (fn, msg) => {
        try {
          const next = await fn();
          toast(msg, 'ok');
          paint(next);
          await onChanged?.(next);
        } catch (err) {
          toast(err.message, 'error');
          paint(cats);
        }
      };
      $('#cat-add-form', body).addEventListener('submit', (e) => {
        e.preventDefault();
        const list = splitNames($('#cat-add-input', body).value);
        if (list.length) run(() => api.addQuoteCategories(list), list.length === 1 ? 'Kategorie angelegt.' : 'Kategorien angelegt.');
      });
      body.querySelectorAll('[data-cat-suggest]').forEach((b) => b.addEventListener('click', () => {
        run(() => api.addQuoteCategories([b.dataset.catSuggest]), 'Kategorie angelegt.');
      }));
      body.querySelectorAll('[data-cat-rename]').forEach((inp) => {
        const cat = cats.find((c) => String(c.id) === inp.dataset.catRename);
        inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); inp.blur(); } });
        inp.addEventListener('change', async () => {
          const name = inp.value.trim();
          if (!name || name === cat.name) { inp.value = cat.name; return; }
          const other = cats.find((c) => c.id !== cat.id && same(c.name, name));
          if (other) {
            const ok = await confirmDialog({
              title: 'Kategorien zusammenlegen',
              message: `„${other.name}“ gibt es schon. Beide Kategorien zusammenlegen?`,
              confirmLabel: 'Zusammenlegen',
            });
            if (!ok) { inp.value = cat.name; return; }
          }
          run(() => api.renameQuoteCategory(cat.id, name), other ? 'Kategorien zusammengelegt.' : 'Kategorie umbenannt.');
        });
      });
      body.querySelectorAll('[data-cat-del]').forEach((b) => b.addEventListener('click', async () => {
        const cat = cats.find((c) => String(c.id) === b.dataset.catDel);
        if (cat.count) {
          const ok = await confirmDialog({
            title: 'Kategorie löschen',
            message: `„${cat.name}“ löschen? Die ${cat.count === 1 ? 'Zuordnung bei einem Zitat' : `Zuordnungen bei ${cat.count} Zitaten`} geht verloren, Zitate bleiben erhalten.`,
            confirmLabel: 'Kategorie löschen',
            danger: true,
          });
          if (!ok) return;
        }
        run(() => api.deleteQuoteCategory(cat.id), 'Kategorie gelöscht.');
      }));
    };
    paint(categories);
  });
}

export function quoteShareButtonHtml(q) {
  return html`<button type="button" class="btn btn--outline btn--sm" data-public-quote="${q.id}" aria-pressed="${q.is_public ? 'true' : 'false'}" title="${q.is_public ? 'Öffentlicher Link ist aktiv: anzeigen oder widerrufen' : 'Öffentliche Seite mit Zitat und Buch erstellen'}">${q.is_public ? 'Öffentlich geteilt' : 'Öffentlich teilen'}</button>`;
}

/** Holt oder erstellt den Link und zeigt ihn. `onChange(isPublic)` hält die Liste aktuell. */
export async function shareQuote(q, onChange) {
  try {
    const res = await api.createQuoteShare(q.id);
    openShareDialog({
      heading: 'Zitat öffentlich teilen',
      path: res.path,
      title: `Zitat aus ${q.book_title || 'einem Buch'}`,
      alt: 'QR-Code zum Zitat',
      hint: 'Wer den Link hat, sieht das Zitat und eine Seite zum Buch. Notiz, Bewertung, Kategorien und Datei bleiben privat.',
      expiresAt: res.expires_at || null,
      setExpiry: (days) => api.createQuoteShare(q.id, days),
      revoke: () => api.revokeQuoteShare(q.id),
      onRevoked: () => onChange(false),
    });
    if (!q.is_public) onChange(true);
  } catch (err) {
    toast(err.message, 'error');
  }
}
