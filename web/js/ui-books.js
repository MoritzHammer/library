// Bausteine rund um Bücher: Cover, Status, Priorität, Bewertung, Trefferkarten und Buchformular.
import { html } from '/kit/js/dom.js';
import { api } from './api.js';
import { formatDayMonth, todayIso } from './dates.js';
import { getCoverPrefs } from './cover-prefs.js';
import { coverPlaceholderHtml } from './cover-placeholders.js';
import { accentFor, fmtDateDe, fmtDateTimeDe, fmtStars } from './ui.js';

// ─── BOOK CARD & PRIORITY HELPERS ───
// Platzhalter-Cover (T71): Stil aus den Cover-Einstellungen. Echte Cover werden nur bei aktiver Vorschau-Option ersetzt.
export function coverFallbackHtml({ id, title, author, accent }) {
  return coverPlaceholderHtml({
    style: getCoverPrefs().placeholderStyle,
    id,
    title,
    author: author || 'Ohne Autor',
    accent,
  });
}

export function renderCoverMarkup(book, thumb = true) {
  const author = (book.authors || [])[0] || '';
  const prefs = getCoverPrefs();
  if (book.has_cover && !prefs.placeholdersForAll) {
    return html`<img class="book-cover-img" src="${api.coverUrl(book, thumb)}" alt="Cover von ${book.title}" data-book-id="${book.id}" data-title="${book.title}" data-author="${author || 'Ohne Autor'}" data-accent="${accentFor(book.id)}" loading="lazy" width="360" height="540" />`;
  }
  return coverFallbackHtml({ id: book.id, title: book.title, author, accent: accentFor(book.id) });
}

export function progressPercent(book) {
  if (book.status !== 'reading' || !book.current_page || !book.page_count || book.page_count <= 0) return null;
  return Math.min(100, Math.max(1, Math.round((book.current_page / book.page_count) * 100)));
}

export function daysUntilDue(ymd) {
  if (!ymd || ymd.length < 10) return null;
  const [y, m, d] = ymd.slice(0, 10).split('-').map(Number);
  if (!y || !m || !d) return null;
  const now = new Date();
  const todayUtc = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const dueUtc = Date.UTC(y, m - 1, d);
  return Math.round((dueUtc - todayUtc) / 86400000);
}

export function renderDueBadge(ymd) {
  const diff = daysUntilDue(ymd);
  if (diff === null) return '';
  if (diff < 0) return html`<span class="badge badge--abandoned" title="Leihfrist abgelaufen am ${fmtDateDe(ymd)}">Überfällig (${Math.abs(diff)} T.)</span>`;
  if (diff === 0) return html`<span class="badge badge--abandoned" title="Heute fällig (${fmtDateDe(ymd)})">Heute fällig</span>`;
  if (diff <= 3) return html`<span class="badge badge--abandoned" title="Fällig am ${fmtDateDe(ymd)}">Noch ${diff} T.</span>`;
  if (diff <= 14) return html`<span class="badge badge--library" title="Fällig am ${fmtDateDe(ymd)}">Noch ${diff} T.</span>`;
  return html`<span class="badge badge--library" title="Fällig am ${fmtDateDe(ymd)}">Bis ${formatDayMonth(ymd)}</span>`;
}

export function priorityConfig(status, ownership, onWishlist) {
  if (status === 'reading') {
    return {
      mode: 'active',
      label: 'Lesepriorität (1–10)',
      highHint: 'Als Nächstes',
      lowHint: 'Irgendwann',
      showOnCover: false,
      hideField: true,
      badgePrefix: '',
      badgeTitlePrefix: 'Lesepriorität',
    };
  }
  if (status === 'read') {
    return {
      mode: 'reread',
      label: 'Wann wieder lesen Priorität (1–10)',
      highHint: 'Bald wieder',
      lowHint: 'Irgendwann',
      showOnCover: false,
      hideField: false,
      badgePrefix: '',
      badgeTitlePrefix: 'Wann wieder lesen Priorität',
    };
  }
  if (ownership && ownership !== 'none') {
    return {
      mode: 'reading',
      label: 'Lesepriorität (1–10)',
      highHint: 'Als Nächstes',
      lowHint: 'Irgendwann',
      showOnCover: true,
      hideField: false,
      badgePrefix: 'Prio',
      badgeTitlePrefix: 'Lesepriorität',
    };
  }
  if (onWishlist) {
    return {
      mode: 'wishlist',
      label: 'Wunschlisten-Priorität (1–10)',
      highHint: 'Unbedingt',
      lowHint: 'Irgendwann',
      showOnCover: true,
      hideField: false,
      badgePrefix: 'Wunsch',
      badgeTitlePrefix: 'Wunsch-Priorität',
    };
  }
  return {
    mode: 'reading',
    label: 'Lesepriorität (1–10)',
    highHint: 'Als Nächstes',
    lowHint: 'Irgendwann',
    showOnCover: true,
    hideField: false,
    badgePrefix: 'Prio',
    badgeTitlePrefix: 'Lesepriorität',
  };
}

/**
 * Zuletzt vom Server geladene Werte. Wird beim Speichern als `base` mitgeschickt, damit der Server nur
 * wirklich geänderte Felder übernimmt und ein alter Tab keinen neueren Stand (z. B. vom Kindle) überschreibt.
 */
export function readingBase(b) {
  const keys = ['status', 'ownership', 'rating', 'current_page', 'started_at', 'finished_at', 'notes',
    'is_private', 'wishlist_rank', 'library_due_at', 'lent_to', 'lent_at'];
  return Object.fromEntries(keys.filter((k) => b?.[k] !== undefined).map((k) => [k, b[k]]));
}

/** Priorität nach einem Statuswechsel: Sie gilt nur für den Status, in dem sie vergeben wurde (wie am Server). */
export function rankAfterStatus(prevStatus, nextStatus, rank) {
  const active = (s) => s === 'reading' || s === 'read';
  return prevStatus !== nextStatus && (active(prevStatus) || active(nextStatus)) ? null : rank;
}

export function renderPriorityOptions(selectedRank, cfg) {
  return html`
    <option value="">Ohne Rang</option>
    ${Array.from({ length: 10 }, (_, idx) => 10 - idx).map((n) => {
      const hint = n === 10 ? ` (${cfg.highHint})` : n === 1 ? ` (${cfg.lowHint})` : '';
      return html`<option value="${n}" ${selectedRank === n ? 'selected' : ''}>${n} / 10${hint}</option>`;
    })}
  `;
}

export function daysSince(iso) {
  if (!iso || typeof iso !== 'string') return null;
  const d = new Date(iso.slice(0, 10) + 'T12:00:00');
  if (Number.isNaN(d.getTime())) return null;
  return Math.max(0, Math.floor((Date.now() - d.getTime()) / 86400000));
}

export function bookAgeLabel(book, wishlistShelfId = null) {
  const onWl = Boolean(wishlistShelfId && (book.shelf_ids || []).includes(wishlistShelfId));
  if (book.status === 'unread') {
    const days = daysSince(book.added_at || book.created_at);
    if (days == null || days < 7) return '';
    const dur = days >= 730
      ? `${Math.floor(days / 365)} Jahren`
      : days >= 365
        ? '1 Jahr'
        : `${days} Tagen`;
    return onWl && book.ownership === 'none'
      ? `Seit ${dur} auf Wunschliste`
      : `Seit ${dur} ungelesen`;
  }
  if (book.status === 'reading') {
    const days = daysSince(book.started_at || book.added_at || book.created_at);
    if (days == null || days < 14) return '';
    return `Seit ${days} Tagen am Lesen`;
  }
  return '';
}

export function fmtRelativeAgo(epochSec) {
  if (!epochSec) return '';
  const diffSec = Math.max(0, Math.floor(Date.now() / 1000) - epochSec);
  if (diffSec < 60) return 'gerade eben';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `vor ${mins} Min.`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 48) return `vor ${hrs} Std.`;
  const days = Math.floor(hrs / 24);
  return `vor ${days} Tagen`;
}

// ─── RATING & BOOK FORM HELPERS ───
export function nextStarRating(star, currentRating) {
  const full = star * 2;
  const half = star * 2 - 1;
  if (star === 1) return 2;
  return currentRating === full ? half : full;
}

export function renderHalfStars(currentRating) {
  let markup = '';
  for (let star = 1; star <= 5; star++) {
    const leftVal = star * 2 - 1;
    const rightVal = star * 2;
    const fill = currentRating >= rightVal ? 'full' : currentRating === leftVal ? 'half' : 'empty';
    const gradId = `sg-${star}-${Math.random().toString(36).slice(2, 6)}`;
    const fillAttr = fill === 'full' ? 'var(--yellow)' : fill === 'half' ? `url(#${gradId})` : 'none';
    const nextVal = nextStarRating(star, currentRating);
    const label = `${(nextVal / 2).toFixed(1).replace('.', ',')} Sterne wählen`;
    markup = html`${markup}${html`
      <button type="button" class="star-btn" data-star="${star}" aria-label="${label}" title="${label} (erneut klicken für halben Stern)">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          ${fill === 'half' ? html`<defs><linearGradient id="${gradId}"><stop offset="50%" stop-color="var(--yellow)"/><stop offset="50%" stop-color="transparent"/></linearGradient></defs>` : ''}
          <path d="M12 2.4l2.9 6 6.6.9-4.8 4.6 1.2 6.6L12 17.3 6.1 20.5l1.2-6.6-4.8-4.6 6.6-.9L12 2.4z"
                fill="${fillAttr}" stroke="var(--ink)" stroke-width="1.6" stroke-linejoin="round"/>
        </svg>
      </button>`}`;
  }
  return markup;
}

export function renderRatingHistoryHtml(history) {
  if (!history || !history.length) {
    return html`<p class="meta-label u-mt-s1">Noch keine Sternbewertungen protokolliert. Wähle oben 1 bis 5 Sterne, um eine Bewertung festzuhalten.</p>`;
  }
  return html`
    <ol class="rating-history-list">
      ${history.map((entry, idx) => {
        const prev = history[idx + 1];
        let deltaHtml = '';
        if (prev && entry.rating != null && prev.rating != null && entry.rating !== prev.rating) {
          const diff = (entry.rating - prev.rating) / 2;
          const sign = diff > 0 ? '+' : '−';
          const cls = diff > 0 ? 'rh-delta--up' : 'rh-delta--down';
          deltaHtml = html`<span class="rh-delta ${cls}">${sign}${Math.abs(diff).toFixed(1).replace('.', ',')} ★</span>`;
        }
        return html`
          <li class="rating-history-item">
            <span class="meta-label">${fmtDateTimeDe(entry.changed_at)}</span>
            <span class="rating-history-val">
              ${entry.rating != null ? html`<strong>${fmtStars(entry.rating)}</strong>` : html`<span class="meta-label">Bewertung entfernt</span>`}
              ${deltaHtml}
            </span>
          </li>`;
      })}
    </ol>`;
}

export function renderMetaResultCard(c, idx, actionLabel, showOwned = true, showQuickRead = false) {
  const thumb = c.cover_url
    ? html`<img class="result-thumb" src="${api.proxyCoverUrl(c.cover_url)}" alt="${c.title}" loading="lazy" width="64" height="96" />`
    : html`<div class="result-thumb"></div>`;
  const bits = [
    c.source,
    (c.authors || []).join(', '),
    c.published_date,
    c.page_count ? `${c.page_count} Seiten` : null,
    c.isbn13,
  ].filter(Boolean).join(', ');

  return html`
    <div class="result-card">
      ${thumb}
      <div class="result-info">
        <div class="result-title">
          ${c.title}
          ${showOwned && c.existing_book_id ? html` <span class="badge badge--read">Bereits vorhanden</span>` : ''}
        </div>
        <div class="result-meta">${bits}</div>
        ${c.genres?.length ? html`<div class="result-meta">Genres: ${c.genres.join(', ')}</div>` : ''}
      </div>
      <div class="result-actions u-flex u-gap-s2 u-wrap">
        ${showOwned && c.existing_book_id ? html`<a href="#/book/${c.existing_book_id}" class="btn btn--outline btn--sm" data-close-modal>Öffnen</a>` : ''}
        ${showQuickRead ? html`<button type="button" class="btn btn--outline btn--sm" data-mwish="${idx}" title="Buch direkt auf die Wunschliste setzen">+ Wunschliste</button>` : ''}
        ${showQuickRead ? html`<button type="button" class="btn btn--outline btn--sm" data-mread="${idx}" title="Buch direkt als gelesen eintragen"><span aria-hidden="true">✓</span> Gelesen</button>` : ''}
        <button type="button" class="btn btn--outline btn--sm" data-midx="${idx}" title="${actionLabel === 'Übernehmen' ? 'Metadaten dieses Treffers übernehmen' : 'Buch zur Bibliothek hinzufügen'}">${actionLabel}</button>
      </div>
    </div>`;
}

export function renderBookFormHtml(b = {}, submitLabel = 'Buch anlegen', isNew = false) {
  const defaultAdded = (b.added_at || b.created_at || todayIso()).slice(0, 10);
  return html`
    <form id="book-meta-form">
      <div class="form-grid u-mb-s3">
        <div class="field"><label for="bf-title">Titel *</label><input id="bf-title" name="title" class="input" value="${b.title || ''}" required /></div>
        <div class="field"><label for="bf-sub">Untertitel</label><input id="bf-sub" name="subtitle" class="input" value="${b.subtitle || ''}" /></div>
        <div class="field"><label for="bf-authors">Autoren (kommagetrennt)</label><input id="bf-authors" name="authors" class="input" value="${(b.authors || []).join(', ')}" /></div>
        <div class="field"><label for="bf-genres">Genres (kommagetrennt)</label><input id="bf-genres" name="genres" class="input" value="${(b.genres || []).join(', ')}" placeholder="z. B. Sci-Fi, Sachbuch" /></div>
        <div class="field"><label for="bf-pages">Seitenzahl</label><input id="bf-pages" name="page_count" type="number" min="0" max="100000" class="input" value="${b.page_count ?? ''}" /></div>
        <div class="field"><label for="bf-isbn">ISBN-10 / ISBN-13</label><input id="bf-isbn" name="isbn13" class="input" value="${b.isbn13 || b.isbn10 || ''}" /></div>
        <div class="field"><label for="bf-pub">Verlag</label><input id="bf-pub" name="publisher" class="input" value="${b.publisher || ''}" /></div>
        <div class="field"><label for="bf-date">Erscheinungsjahr / -datum</label><input id="bf-date" name="published_date" class="input" value="${b.published_date || ''}" placeholder="2024" /></div>
        <div class="field"><label for="bf-added">Hinzugefügt am</label><input id="bf-added" name="added_at" type="date" class="input" value="${defaultAdded}" /></div>
        <div class="field"><label for="bf-lang">Sprache (z. B. de, en)</label><input id="bf-lang" name="language" class="input" value="${b.language || ''}" /></div>
        <div class="field"><label for="bf-series">Reihe</label><input id="bf-series" name="series" class="input" value="${b.series || ''}" /></div>
        <div class="field"><label for="bf-sidx">Band-Nr.</label><input id="bf-sidx" name="series_index" type="number" step="0.5" class="input" value="${b.series_index ?? ''}" /></div>
        ${isNew ? html`
          <div class="field">
            <label for="bf-ownership">Besitzart</label>
            <select id="bf-ownership" name="ownership" class="select u-w-full">
              <option value="none">Ohne Angabe</option>
              <option value="physical">Physisch (Buch im Regal)</option>
              <option value="digital">Digital (E-Book)</option>
              <option value="both">Physisch &amp; Digital</option>
              <option value="library">Bücherei (Geliehen)</option>
            </select>
          </div>
        ` : ''}
      </div>
      ${isNew ? html`
        <label class="checkbox-row u-mb-s2">
          <input type="checkbox" id="bf-wishlist" name="add_to_wishlist" value="1" />
          <span>Direkt auf meine Standard-Wunschliste setzen</span>
        </label>
      ` : ''}
      <div class="field u-mb-s3">
        <label for="bf-desc">Beschreibung</label>
        <textarea id="bf-desc" name="description" class="textarea">${b.description || ''}</textarea>
      </div>
      <div class="form-actions">
        <button type="submit" class="btn btn--primary" title="${submitLabel}">${submitLabel}</button>
      </div>
    </form>`;
}

export function readBookForm(form) {
  const fd = new FormData(form);
  const splitList = (key) => String(fd.get(key) || '').split(',').map((s) => s.trim()).filter(Boolean);
  const pagesRaw = String(fd.get('page_count') || '').trim();
  const sidxRaw = String(fd.get('series_index') || '').trim();
  const ownership = fd.has('ownership') ? String(fd.get('ownership') || 'none') : undefined;
  return {
    title: String(fd.get('title') || ''),
    subtitle: String(fd.get('subtitle') || '') || null,
    authors: splitList('authors'),
    genres: splitList('genres'),
    page_count: pagesRaw ? Number(pagesRaw) : null,
    page_count_source: pagesRaw ? 'manual' : null,
    isbn13: String(fd.get('isbn13') || '') || null,
    publisher: String(fd.get('publisher') || '') || null,
    published_date: String(fd.get('published_date') || '') || null,
    added_at: String(fd.get('added_at') || '').trim() || null,
    language: String(fd.get('language') || '') || null,
    series: String(fd.get('series') || '') || null,
    series_index: sidxRaw ? Number(sidxRaw) : null,
    description: String(fd.get('description') || '') || null,
    ...(ownership !== undefined ? { ownership } : {}),
    ...(form.querySelector('#bf-wishlist') ? { add_to_wishlist: form.querySelector('#bf-wishlist').checked } : {}),
  };
}
