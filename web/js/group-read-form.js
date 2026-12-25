// Gemeinsam lesen: Formular und Dialog für eine neue Runde.
import { html, render } from '/kit/js/dom.js';
import { api } from './api.js';
import { $, closeModal, openModal } from './ui.js';

// ─── FORMULAR ───

export function roundFormHtml(v = {}, { withBook = false, bookOptions = [], fromBook = false } = {}) {
  const authors = Array.isArray(v.authors) ? v.authors.join(', ') : (v.authors || '');
  const bookFields = fromBook ? html`<p class="meta-label">Titel, Autor, ISBN und Seiten kommen aus diesem Buch.</p>` : html`
      <div class="field">
        <label for="read-title">Titel</label>
        <input id="read-title" class="input" type="text" maxlength="300" required value="${v.title || ''}" />
      </div>
      <div class="field">
        <label for="read-authors">Autor</label>
        <input id="read-authors" class="input" type="text" maxlength="300" placeholder="Mehrere mit Komma trennen" value="${authors}" />
      </div>
      <div class="form-grid">
        <div class="field">
          <label for="read-isbn">ISBN (optional)</label>
          <input id="read-isbn" class="input" type="text" maxlength="20" value="${v.isbn13 || ''}" />
        </div>
        <div class="field">
          <label for="read-pages">Seiten (optional)</label>
          <input id="read-pages" class="input" type="number" min="0" max="100000" inputmode="numeric" value="${v.page_count ?? ''}" />
        </div>
      </div>`;
  const bookField = withBook ? html`
    <div class="field">
      <label for="read-book">Buch aus deiner Bibliothek</label>
      <select id="read-book" class="input">
        <option value="">Kein Buch, Titel von Hand eingeben</option>
        ${bookOptions.map((b) => html`<option value="${b.id}"${v.book_id === b.id ? ' selected' : ''}>${b.title}${(b.authors || []).length ? ` · ${b.authors.join(', ')}` : ''}</option>`)}
      </select>
    </div>` : '';
  return html`
    <form id="read-form" novalidate>
      ${bookField}
      ${bookFields}
      <div class="field">
        <label for="read-target">Zieldatum (optional)</label>
        <input id="read-target" class="input" type="date" value="${v.target_date || ''}" />
      </div>
      <div class="field">
        <label for="read-note">Notiz (optional)</label>
        <textarea id="read-note" class="input" rows="3" maxlength="2000">${v.note || ''}</textarea>
      </div>
      <p class="form-error" id="read-error" role="alert" hidden></p>
      <div class="form-actions">
        <button type="button" class="btn btn--outline" id="read-cancel">Abbrechen</button>
        <button type="submit" class="btn btn--primary" id="read-save">${v.submit || 'Runde anlegen'}</button>
      </div>
    </form>`;
}

export function readFormValues(root) {
  const title = $('#read-title', root)?.value.trim() || '';
  const authors = ($('#read-authors', root)?.value || '').split(',').map((s) => s.trim()).filter(Boolean);
  const pagesRaw = ($('#read-pages', root)?.value || '').trim();
  return {
    title,
    authors,
    isbn13: $('#read-isbn', root)?.value.trim() || null,
    page_count: pagesRaw === '' ? null : Number(pagesRaw),
    target_date: $('#read-target', root).value || null,
    note: $('#read-note', root).value.trim() || null,
  };
}

export function showFormError(root, msg) {
  const el = $('#read-error', root);
  el.textContent = msg;
  el.hidden = false;
}

async function ownBooksForPicker() {
  try {
    const books = await api.listBooks({ scope: 'mine' });
    return Array.isArray(books) ? books.filter((b) => b && b.id && b.title).slice(0, 300) : [];
  } catch {
    return [];
  }
}

/** Anlegen-Dialog. Mit `bookId` entsteht die Runde als Kopie dieses Buchs. */
export async function openCreateReadDialog({ bookId = null, toast, onCreated } = {}) {
  const books = bookId ? [] : await ownBooksForPicker();
  openModal('Gemeinsam lesen', (body) => {
    render(body, html`${roundFormHtml({ submit: 'Runde anlegen' }, { withBook: !bookId, bookOptions: books, fromBook: Boolean(bookId) })}`);
    const form = $('#read-form', body);
    const bookSel = $('#read-book', body);
    if (bookSel) {
      bookSel.addEventListener('change', () => {
        const picked = books.find((b) => b.id === bookSel.value);
        if (picked) {
          $('#read-title', body).value = picked.title || '';
          $('#read-authors', body).value = (picked.authors || []).join(', ');
          $('#read-isbn', body).value = picked.isbn13 || '';
          $('#read-pages', body).value = picked.page_count ?? '';
        }
      });
    }
    $('#read-cancel', body).addEventListener('click', () => closeModal());
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const values = readFormValues(body);
      const selectedBook = bookSel ? bookSel.value : bookId;
      if (!selectedBook && !values.title) {
        showFormError(body, 'Bitte gib einen Titel an.');
        $('#read-title', body)?.focus();
        return;
      }
      const payload = selectedBook
        ? { book_id: selectedBook, target_date: values.target_date, note: values.note }
        : values;
      $('#read-save', body).disabled = true;
      try {
        const created = await api.circleReadCreate(payload);
        closeModal();
        toast?.('Runde angelegt. Lade jetzt Leute ein.', 'ok');
        if (typeof onCreated === 'function') onCreated(created);
        else location.hash = `#/circle/reads/${created.round.id}`;
      } catch (err) {
        $('#read-save', body).disabled = false;
        showFormError(body, err.message || 'Die Runde konnte nicht angelegt werden.');
      }
    });
    $('#read-title', body)?.focus();
  }, { wide: true });
}
