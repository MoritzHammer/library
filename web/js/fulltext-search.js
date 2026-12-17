// Textsuche in den eigenen EPUBs (#/textsuche?q=...): Treffer nach Buch, Ausschnitte mit Hervorhebung.
import { api } from './api.js';

const MIN_CHARS = 3;
const PAGE = 10;

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

// Baut den Ausschnitt aus Klartext und Zeichenpositionen. Kein HTML vom Server, alles wird escaped.
export function snippetHtml(text, marks) {
  const chars = Array.from(String(text ?? ''));
  const sorted = (Array.isArray(marks) ? marks : [])
    .filter((m) => Array.isArray(m) && m.length === 2)
    .sort((a, b) => a[0] - b[0]);
  let out = '';
  let pos = 0;
  for (const [s, e] of sorted) {
    if (s < pos || e <= s || e > chars.length) continue;
    out += esc(chars.slice(pos, s).join(''));
    out += `<mark>${esc(chars.slice(s, e).join(''))}</mark>`;
    pos = e;
  }
  out += esc(chars.slice(pos).join(''));
  return out;
}

function status(host, msg, tone = '') {
  const el = host.querySelector('#ft-status');
  if (!el) return;
  el.textContent = msg;
  el.className = `ft-status meta-label ${tone}`.trim();
}

function offlineMessage() {
  return 'Du bist offline. Die Textsuche braucht eine Verbindung.';
}

function bookCard(b) {
  const authors = Array.isArray(b.authors) && b.authors.length ? `<p class="ft-authors meta-label">${esc(b.authors.join(', '))}</p>` : '';
  const cover = b.has_cover
    ? `<img class="ft-cover" src="/api/books/${encodeURIComponent(b.book_id)}/cover?v=${encodeURIComponent(b.cover_version ?? 0)}" alt="" width="48" height="72" loading="lazy" />`
    : '<span class="ft-cover ft-cover--empty" aria-hidden="true"></span>';
  const stellen = (b.stellen || []).map((s) => {
    const [start, end] = [s.chapter_start ?? 0, s.chapter_end ?? 0];
    const href = `#/read/${encodeURIComponent(b.book_id)}/${encodeURIComponent(s.file_id)}?ch=${encodeURIComponent(s.chapter_idx)}&find=${start}-${end}`;
    return `<li class="ft-stelle-item">
      <a class="ft-stelle" href="${esc(href)}" title="Im Buch an dieser Stelle öffnen">
        <span class="ft-chapter meta-label">${esc(s.chapter_title || `Kapitel ${Number(s.chapter_idx) + 1}`)}</span>
        <span class="ft-snippet">${snippetHtml(s.text, s.marks)}</span>
      </a>
    </li>`;
  }).join('');
  const count = Number(b.chapter_count) || 0;
  return `
    <article class="ft-book panel" aria-label="${esc(b.title)}">
      <div class="ft-book-head">
        ${cover}
        <div class="ft-book-titles">
          <h2 class="ft-title"><a href="#/book/${encodeURIComponent(b.book_id)}">${esc(b.title)}</a></h2>
          ${authors}
          <p class="ft-count meta-label">${count} Kapitel mit Treffer</p>
        </div>
      </div>
      <ul class="ft-stellen">${stellen}</ul>
    </article>`;
}

export async function renderFulltextSearch({ viewRoot, hash, toast = () => {} }) {
  const query = new URLSearchParams(String(hash).split('?')[1] || '');
  const q = (query.get('q') || '').trim();

  viewRoot.innerHTML = `
    <div class="page-head">
      <div class="page-head-titles">
        <h1 class="section-title">In Büchern suchen</h1>
        <p class="meta-label">Sucht im Text deiner E-Books. Ein Klick öffnet die Stelle im Reader.</p>
      </div>
    </div>
    <form class="ft-form" id="ft-form" role="search">
      <label class="meta-label" for="ft-input">Suchbegriff</label>
      <div class="ft-form-row">
        <input type="search" id="ft-input" class="input" value="${esc(q)}" minlength="${MIN_CHARS}" autocomplete="off" placeholder="z. B. Bücherei oder „genaue Wortfolge“" />
        <button type="submit" class="btn btn--primary">Suchen</button>
      </div>
    </form>
    <p class="ft-status meta-label" id="ft-status" role="status" aria-live="polite"></p>
    <div id="ft-results" class="ft-results"></div>`;

  const form = viewRoot.querySelector('#ft-form');
  const input = viewRoot.querySelector('#ft-input');
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const v = input.value.trim();
    if (!v) {
      status(viewRoot, 'Bitte einen Suchbegriff eingeben.', 'is-error');
      input.focus();
      return;
    }
    if (v.replace(/[^\p{L}\p{N}]/gu, '').length < MIN_CHARS) {
      status(viewRoot, `Bitte mindestens ${MIN_CHARS} Zeichen eingeben.`, 'is-error');
      input.focus();
      return;
    }
    location.hash = `#/textsuche?q=${encodeURIComponent(v)}`;
  });

  if (!q) {
    status(viewRoot, 'Gib einen Begriff ein, zum Beispiel einen Namen oder ein Wort aus dem Buch.');
    return;
  }
  await runSearch(viewRoot, q, 0, [], toast);
}

async function runSearch(host, q, offset, previous, toast) {
  const results = host.querySelector('#ft-results');
  if (offset === 0) {
    results.innerHTML = '';
    status(host, 'Suche läuft …');
  }
  let data;
  try {
    data = await api.fulltextSearch(q, { offset, limit: PAGE });
  } catch (err) {
    if (!navigator.onLine || err instanceof TypeError) {
      status(host, offlineMessage(), 'is-error');
    } else if (err && err.status === 400) {
      status(host, err.message, 'is-error');
    } else {
      status(host, 'Die Suche ist gerade nicht möglich. Bitte versuche es später erneut.', 'is-error');
    }
    return;
  }
  if (data.state === 'disabled') {
    status(host, 'Die Textsuche ist ausgeschaltet. Ein Admin kann sie in den Einstellungen wieder einschalten.');
    return;
  }
  if (data.state !== 'ready') {
    status(host, 'Die Textsuche ist gerade nicht bereit. Bitte später erneut versuchen.', 'is-error');
    return;
  }
  const books = Array.isArray(data.books) ? data.books : [];
  const all = [...previous, ...books];
  if (!all.length) {
    const msg = data.indexing
      ? `Keine Treffer für „${q}“. Die Suche wird noch aufgebaut, daher fehlen vielleicht Bücher.`
      : `Keine Treffer für „${q}“.`;
    status(host, msg);
    results.innerHTML = '';
    return;
  }
  status(host, `${data.total_books} ${data.total_books === 1 ? 'Buch' : 'Bücher'} gefunden`);
  const more = data.has_more
    ? `<button type="button" class="btn btn--outline" id="ft-more">Weitere Bücher</button>`
    : '';
  results.innerHTML = `${all.map(bookCard).join('')}${more}`;
  host.querySelector('#ft-more')?.addEventListener('click', () => {
    runSearch(host, q, offset + books.length, all, toast);
  });
}
