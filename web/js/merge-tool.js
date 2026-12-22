// Einstellungsblock "Bücher zusammenführen": zwei eigene Bücher selbst suchen, wählen und verbinden.
// Links steht das Buch, das bleibt; rechts das Buch, das darin aufgeht und danach gelöscht wird.
// Die Automatik "Duplikate erkennen" (modals.js) nutzt denselben Endpunkt.

import { api } from './api.js';
import { $, confirmDialog, esc, toast } from './ui.js';

const MAX_HITS = 8;
const STATUS = { unread: 'Ungelesen', reading: 'Wird gelesen', read: 'Gelesen', abandoned: 'Abgebrochen' };
const OWNERSHIP = { physical: 'Physisch', digital: 'Digital', both: 'Physisch und digital', library: 'Bücherei' };

const SLOTS = [
  { key: 'keep', label: 'Dieses Buch behalten' },
  { key: 'drop', label: 'Mit diesem Buch zusammenführen' },
];

const fold = (s) => String(s ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const authorsText = (b) => (b.authors || []).join(', ') || 'Unbekannter Autor';

/** Eigene Bücher, in denen jedes Suchwort in Titel, Autor, Reihe oder ISBN vorkommt. */
export function findBooks(books, query, excludeId = null) {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const q = words.join(' ');
  return books
    .filter((b) => b.id !== excludeId)
    .filter((b) => {
      const hay = fold([b.title, b.subtitle, (b.authors || []).join(' '), b.series, b.isbn13].filter(Boolean).join(' '));
      return words.every((w) => hay.includes(w));
    })
    .sort((a, b) => Number(fold(b.title).startsWith(q)) - Number(fold(a.title).startsWith(q))
      || String(a.title).localeCompare(String(b.title), 'de', { numeric: true }));
}

function coverHtml(b) {
  return b.has_cover
    ? `<img class="dup-cover" src="${esc(api.coverUrl(b, true))}" alt="" loading="lazy" width="52" height="78" />`
    : `<span class="dup-cover dup-cover--empty" aria-hidden="true">${esc((b.title || '?').slice(0, 1).toUpperCase())}</span>`;
}

function metaText(b) {
  return [
    STATUS[b.status] || STATUS.unread,
    OWNERSHIP[b.ownership],
    (b.formats || []).join(' / '),
    b.page_count ? `${b.page_count} S.` : '',
  ].filter(Boolean).join(' · ');
}

function bookInfoHtml(b) {
  return `${coverHtml(b)}
    <span class="merge-info">
      <strong>${esc(b.title)}</strong>
      <span class="merge-sub">${esc(authorsText(b))}</span>
      <span class="merge-sub">${esc(metaText(b))}</span>
    </span>`;
}

/** @param {HTMLElement} host @param {{ refreshLibrary: () => Promise<void> }} deps */
export function renderMergeBlock(host, { refreshLibrary }) {
  let books = null;
  let busy = false;
  const picked = { keep: null, drop: null };
  const other = (key) => (key === 'keep' ? 'drop' : 'keep');

  host.innerHTML = `
    <section class="panel settings-panel" id="sec-zusammenfuehren">
      <h2 class="panel-title">Bücher zusammenführen</h2>
      <p class="hint">Zwei Bücher suchen und zu einem machen.</p>
      <div class="merge-grid">
        ${SLOTS.map((s) => `<div class="merge-slot" data-merge-slot="${s.key}"></div>`).join('')}
      </div>
      <p class="hint" data-merge-note hidden>Dateien, Zitate, Regale, Tags und Lesezeiten wandern mit. Bei Unterschieden gelten die Angaben des behaltenen Buchs.</p>
      <div class="form-actions">
        <button type="button" class="btn btn--outline btn--sm" data-merge-swap title="Behaltenes und anderes Buch vertauschen" disabled>Tauschen</button>
        <button type="button" class="btn btn--primary btn--sm" data-merge-run title="Beide Bücher zusammenführen" disabled>Zusammenführen</button>
      </div>
    </section>`;

  const slotEl = (key) => $(`[data-merge-slot="${key}"]`, host);
  const swapBtn = $('[data-merge-swap]', host);
  const runBtn = $('[data-merge-run]', host);

  const updateActions = () => {
    const ready = Boolean(picked.keep && picked.drop) && !busy;
    swapBtn.disabled = !ready;
    runBtn.disabled = !ready;
    $('[data-merge-note]', host).hidden = !(picked.keep && picked.drop);
    host.querySelectorAll('[data-merge-clear]').forEach((b) => { b.disabled = busy; });
  };

  const showHits = (key) => {
    const input = $('input', slotEl(key));
    if (!input) return;
    const list = $('[data-merge-hits]', slotEl(key));
    const count = $('[data-merge-count]', slotEl(key));
    if (!input.value.trim()) {
      list.innerHTML = '';
      count.textContent = '';
      return;
    }
    if (books === null) {
      count.textContent = 'Lädt …';
      return;
    }
    const hits = findBooks(books, input.value, picked[other(key)]?.id);
    list.innerHTML = hits.slice(0, MAX_HITS).map((b) => `
      <li><button type="button" class="merge-pick" data-merge-pick="${esc(b.id)}">${bookInfoHtml(b)}</button></li>`).join('');
    if (!hits.length) count.textContent = 'Keine passenden Bücher.';
    else if (hits.length > MAX_HITS) count.textContent = `${MAX_HITS} von ${hits.length} Treffern. Suche genauer eingrenzen.`;
    else count.textContent = hits.length === 1 ? '1 Treffer' : `${hits.length} Treffer`;
  };

  const renderSlot = (key) => {
    const el = slotEl(key);
    const { label } = SLOTS.find((s) => s.key === key);
    const book = picked[key];
    if (book) {
      el.innerHTML = `
        <p class="merge-label">${label}</p>
        <div class="merge-chosen" data-merge-chosen="${esc(book.id)}">${bookInfoHtml(book)}</div>
        <button type="button" class="btn btn--outline btn--sm" data-merge-clear title="Anderes Buch wählen" aria-label="„${esc(book.title)}“ durch ein anderes Buch ersetzen">Ändern</button>`;
      $('[data-merge-clear]', el).addEventListener('click', () => {
        picked[key] = null;
        renderSlot(key);
        $('input', el).focus();
      });
    } else {
      el.innerHTML = `
        <div class="field">
          <label for="merge-search-${key}">${label}</label>
          <input type="search" id="merge-search-${key}" class="input" placeholder="Titel, Autor oder ISBN" autocomplete="off" />
        </div>
        <p class="merge-sub" data-merge-count role="status"></p>
        <ul class="merge-hits" data-merge-hits></ul>`;
      $('input', el).addEventListener('input', () => showHits(key));
      $('[data-merge-hits]', el).addEventListener('click', (e) => {
        const btn = e.target.closest('[data-merge-pick]');
        const hit = btn && books.find((b) => b.id === btn.dataset.mergePick);
        if (!hit) return;
        picked[key] = hit;
        renderSlot(key);
        // Die Trefferliste nebenan darf das gerade gewählte Buch nicht mehr anbieten.
        showHits(other(key));
        const next = $('input', slotEl(other(key)));
        (next || runBtn).focus();
      });
    }
    updateActions();
  };

  // Immer die eigenen Bücher laden: state.books folgt dem Filter der Bücherseite (z. B. nur geteilte).
  const loadBooks = async () => {
    try {
      books = (await api.listBooks()).filter((b) => b.is_mine !== false);
    } catch (err) {
      books = [];
      toast(err.message, 'error');
    }
    SLOTS.forEach((s) => showHits(s.key));
  };

  swapBtn.addEventListener('click', () => {
    [picked.keep, picked.drop] = [picked.drop, picked.keep];
    SLOTS.forEach((s) => renderSlot(s.key));
  });

  runBtn.addEventListener('click', async () => {
    const { keep, drop } = picked;
    const ok = await confirmDialog({
      title: 'Bücher zusammenführen',
      message: `„${drop.title}“ geht in „${keep.title}“ auf und wird danach gelöscht. Das lässt sich nicht rückgängig machen.`,
      confirmLabel: 'Zusammenführen',
      danger: true,
    });
    if (!ok || busy) return;
    busy = true;
    updateActions();
    try {
      await api.mergeDuplicates(keep.id, drop.id);
    } catch (err) {
      busy = false;
      updateActions();
      toast(err.message, 'error');
      return;
    }
    busy = false;
    picked.keep = null;
    picked.drop = null;
    books = null;
    SLOTS.forEach((s) => renderSlot(s.key));
    toast('Bücher zusammengeführt.', 'ok', {
      actionLabel: 'Buch öffnen',
      onAction: () => { location.hash = `#/book/${encodeURIComponent(keep.id)}`; },
    });
    await Promise.all([loadBooks(), refreshLibrary().catch((err) => toast(err.message, 'error'))]);
  });

  SLOTS.forEach((s) => renderSlot(s.key));
  loadBooks();
}
