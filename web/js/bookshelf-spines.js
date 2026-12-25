// Buchrücken-Ansicht für die Bücher-Seite: Regale (Bretter), vertikale Reihenfolge
// und deterministische SVG-Rückenmotive in allen 10 Platzhalter-Stilen.

import { html, render } from '/kit/js/dom.js';
import { accentForId } from './cover-placeholders.js';
import { saveUiPref } from './ui-sync.js';
import { EXTRA_DECO_SVGS, HANGING_VINE_SVGS, PLANT_OVERHANG_SVG, PLANT_SVGS, SPINE_ART, STACK_DECO_SVGS, hash, int, pick, rng } from './spine-art.js';
import { bookInShelf, buildBoards, formatSeriesNum, readCollapsedSet, writeBoardOrder, writeCollapsedSet } from './spine-boards.js';

const DISPLAY_KEY = 'bib_books_display';

const DECO_KEY = 'bib_spine_deco';

const DISPLAY_EVENT = 'bib:books-display';

export function getBooksDisplayMode() {
  try {
    return localStorage.getItem(DISPLAY_KEY) === 'spines' ? 'spines' : 'cover';
  } catch {
    return 'cover';
  }
}

export function setBooksDisplayMode(mode) {
  const normalized = mode === 'spines' ? 'spines' : 'cover';
  try {
    localStorage.setItem(DISPLAY_KEY, normalized);
  } catch {
    // Ignorieren, falls Speicher gesperrt ist.
  }
  saveUiPref({ booksDisplay: normalized });
  document.dispatchEvent(new CustomEvent(DISPLAY_EVENT, { detail: { mode: normalized } }));
  return normalized;
}

export function getSpineDecoEnabled() {
  try {
    return localStorage.getItem(DECO_KEY) !== '0';
  } catch {
    return true;
  }
}

export function setSpineDecoEnabled(enabled) {
  const val = enabled ? '1' : '0';
  try {
    localStorage.setItem(DECO_KEY, val);
  } catch {
    // Ignorieren, falls Speicher gesperrt ist.
  }
  saveUiPref({ spineDeco: Boolean(enabled) });
  return Boolean(enabled);
}

function spineWidthPx(book, r) {
  const pages = Number(book.page_count);
  if (Number.isFinite(pages) && pages > 0) {
    const clamped = Math.max(120, Math.min(750, pages));
    return Math.round(36 + ((clamped - 120) / (750 - 120)) * (64 - 36));
  }
  return int(r, 40, 52);
}

function spineTooltipText(book) {
  const parts = [];
  if (book.author) parts.push(book.author);
  const pages = Number(book.page_count);
  if (Number.isFinite(pages) && pages > 0) parts.push(`${pages} S.`);
  if (book.status === 'reading' && Number(book.current_page) > 0 && Number.isFinite(pages) && pages > 0) {
    const pct = Math.min(100, Math.round((Number(book.current_page) / pages) * 100));
    parts.push(`${pct} % gelesen`);
  }
  const rating = Number(book.rating);
  if (Number.isFinite(rating) && rating > 0) parts.push(`${rating}/10`);
  if (book.lent_to) parts.push(`Verliehen an ${book.lent_to}`);
  return parts.join(' · ');
}

function renderSpineBook(book, style, opts = {}) {
  const safeId = String(book.id ?? '');
  const safeTitle = String(book.title || 'Buch');
  const safeAuthor = String(book.author || '');
  const acc = accentForId(safeId);
  const r = rng(hash(`${safeId}|${safeTitle}`));
  const hScale = (int(r, 84, 100) / 100).toFixed(2);
  const wPx = spineWidthPx(book, r);
  const seriesNum = formatSeriesNum(book);
  const isLent = Boolean(book.lent_to);
  const isReading = book.status === 'reading';
  const isFavorite = Boolean(opts.favBookIds?.has(book.id))
    || Boolean(book.is_favorite)
    || (Number(book.rating) || 0) >= 9;
  const deco = opts.deco !== false;

  const artFn = SPINE_ART[style];
  const svgHtml = !isLent && artFn
    ? html`<svg class="spine-art cover-ph-art" viewBox="0 0 60 280" preserveAspectRatio="none" aria-hidden="true" focusable="false">${artFn(r)}</svg>`
    : '';
  const ariaParts = [safeTitle];
  if (safeAuthor) ariaParts.push(safeAuthor);
  if (book.series) ariaParts.push(`${book.series}${seriesNum ? ` #${seriesNum}` : ''}`);
  if (isFavorite) ariaParts.push('Favorit');
  if (isLent) ariaParts.push(`verliehen an ${book.lent_to}`);

  const classes = [
    'spine-book',
    `spine-book--${style}`,
    isLent ? 'is-lent' : '',
    isReading ? 'is-reading' : '',
    isFavorite ? 'is-favorite is-top-rated' : '',
    opts.tilted ? 'is-tilted' : '',
    opts.stacked ? 'is-stacked' : '',
  ].filter(Boolean).join(' ');

  const tipMeta = spineTooltipText(book);
  const bookmarkHtml = deco && isReading && !isLent && !opts.stacked
    ? html`<span class="spine-bookmark" aria-hidden="true"></span>`
    : '';
  const favHtml = isFavorite && !isLent
    ? html`<span class="spine-fav-star" aria-hidden="true">★</span><span class="spine-gold-band" aria-hidden="true"></span>`
    : '';
  const pagesNum = Number(book.page_count);
  const curPageNum = Number(book.current_page);
  const progressPct = isReading && !isLent && !opts.stacked && pagesNum > 0 && curPageNum > 0
    ? Math.min(100, Math.max(5, Math.round((curPageNum / pagesNum) * 100)))
    : 0;
  const progressHtml = progressPct > 0
    ? html`<span class="spine-progress" data-vars="--spine-pct:${progressPct}%;" aria-hidden="true"></span>`
    : '';

  return html`${[html`<a href="#/book/${safeId}" class="${classes}" data-book-id="${safeId}" data-accent="${acc}" data-vars="--spine-h:${hScale};--spine-w:${wPx}px;" aria-label="${ariaParts.join(', ')}">`,
    bookmarkHtml,
    html`<span class="spine-body">`,
    svgHtml,
    favHtml,
    html`<span class="spine-label">`,
    html`<span class="spine-title">${safeTitle}</span>`,
    html`${(opts.stacked || wPx >= 42) && safeAuthor ? html`<span class="spine-author">${safeAuthor}</span>` : ''}`,
    html`</span>`,
    html`${seriesNum ? html`<span class="spine-series-num">#${seriesNum}</span>` : ''}`,
    progressHtml,
    html`</span>`,
    html`<span class="spine-tooltip" aria-hidden="true">`,
    html`<strong class="spine-tooltip-title">${safeTitle}</strong>`,
    html`${tipMeta ? html`<span class="spine-tooltip-meta">${tipMeta}</span>` : ''}`,
    html`</span>`,
    html`</a>`]}`;
}

function computeLedgeLayout(containerWidth = 0) {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1200;
  const isCompact = vw <= 600;
  const rawBoardW = containerWidth > 0
    ? Math.min(1060, containerWidth)
    : Math.min(1060, Math.max(280, vw - (vw > 960 ? 300 : 28)));
  const rowInner = rawBoardW - (isCompact ? 32 : vw <= 960 ? 44 : 64);
  const reserve = isCompact ? 54 : 136;
  const maxWidth = isCompact
    ? Math.max(190, rowInner - reserve)
    : Math.min(840, Math.max(220, rowInner - reserve));
  return { isCompact, maxWidth };
}

// Gruppiert Bücher nach verfügbarer Brettbreite, damit Reihen auf schmalen Bildschirmen nicht ohne Brett umbrechen.
function packLedges(books, layout) {
  const ledges = [];
  let current = [];
  let widthSum = 0;
  const maxCount = 20;

  for (const book of books) {
    const r = rng(hash(`${String(book.id ?? '')}|${String(book.title || 'Buch')}`));
    const rawW = spineWidthPx(book, r);
    const w = layout.isCompact
      ? Math.max(28, Math.min(52, Math.round(rawW * 0.8))) + 2
      : rawW + 4;
    if (current.length > 0 && (widthSum + w > layout.maxWidth || current.length >= maxCount)) {
      ledges.push(current);
      current = [];
      widthSum = 0;
    }
    current.push(book);
    widthSum += w;
  }
  if (current.length > 0) ledges.push(current);
  return ledges;
}

function makePlantEl(svg, { flip = false, overhang = false } = {}) {
  const cls = [
    'spine-plant',
    flip ? 'is-flipped' : '',
    overhang ? 'spine-plant--overhang' : '',
  ].filter(Boolean).join(' ');
  return html`<span class="${cls}" aria-hidden="true">${svg}</span>`;
}

function renderLedges(boardId, books, style, boardIdx, decoOn, favBookIds, layout) {
  return packLedges(books, layout).map((group, idx) => {
    const r = rng(hash(`ledge|${boardId}|${idx}`));
    let standing = group;
    let stacked = [];
    if (decoOn && group.length >= 6 && r() < 0.5) {
      stacked = group.slice(-2);
      standing = group.slice(0, -2);
    }
    const tiltLast = decoOn && standing.length >= 3 && stacked.length === 0 && r() < 0.55;
    const showBookend = decoOn && !layout.isCompact && group.length <= 16 && stacked.length === 0 && !tiltLast;

    // Bestimmt Positionen für bündige In-Flow-Pflanzen/Deko auf dem Regalbrett.
    let midPlantAfter = -1;
    let midPlantHtml = '';
    let endDecoHtml = '';
    let stackDecoHtml = '';
    let hangingHtml = '';

    if (decoOn) {
      if (!layout.isCompact && standing.length >= 8) {
        midPlantAfter = int(r, 3, standing.length - 4);
        const plantFn = r() < 0.28 ? PLANT_OVERHANG_SVG : pick(r, PLANT_SVGS);
        midPlantHtml = makePlantEl(plantFn(), {
          flip: r() > 0.5,
          overhang: plantFn === PLANT_OVERHANG_SVG,
        });
      }

      if (stacked.length > 0) {
        const stackFn = pick(r, STACK_DECO_SVGS);
        stackDecoHtml = html`<span class="spine-stack-deco${r() > 0.5 ? ' is-flipped' : ''}" aria-hidden="true">${stackFn()}</span>`;
      } else if (group.length >= 3) {
        const useExtra = (boardIdx === 0 && idx === 0) || r() < 0.55;
        const endFn = useExtra
          ? (boardIdx === 0 && idx === 0 ? EXTRA_DECO_SVGS[0] : pick(r, EXTRA_DECO_SVGS))
          : (r() < 0.35 ? PLANT_OVERHANG_SVG : pick(r, PLANT_SVGS));
        endDecoHtml = makePlantEl(endFn(), {
          flip: r() > 0.5,
          overhang: endFn === PLANT_OVERHANG_SVG,
        });
      }

      // Ranken, die von oben über die Regalgrenze wachsen.
      if (idx > 0 || boardIdx > 0 || r() < 0.5) {
        const vineCount = standing.length >= 10 && r() < 0.55 ? 2 : 1;
        for (let v = 0; v < vineCount; v += 1) {
          const leftPct = v === 0 ? int(r, 4, 24) : int(r, 68, 88);
          const vineFn = pick(r, HANGING_VINE_SVGS);
          hangingHtml = html`${hangingHtml}${html`<span class="spine-hanging-vine${r() > 0.5 ? ' is-flipped' : ''}" data-vars="--left:${leftPct}%" aria-hidden="true">${vineFn()}</span>`}`;
        }
      }
    }

    const standingHtml = standing.map((b, bIdx) => {
      const bookHtml = renderSpineBook(b, style, {
        deco: decoOn,
        tilted: tiltLast && bIdx === standing.length - 1,
        favBookIds,
      });
      return bIdx === midPlantAfter ? html`${bookHtml}${midPlantHtml}` : bookHtml;
    });

    const stackHtml = stacked.length
      ? html`<div class="spine-stack">${stacked.map((b) => renderSpineBook(b, style, { deco: decoOn, stacked: true, favBookIds }))}${stackDecoHtml}</div>`
      : '';
    const bookendHtml = showBookend
      ? html`<span class="spine-bookend" aria-hidden="true"></span>`
      : '';

    return html`${[html`<div class="spine-ledge-group">`,
      hangingHtml,
      html`<div class="spine-row">${standingHtml}${stackHtml}${bookendHtml}${endDecoHtml}</div>`,
      html`<div class="spine-ledge" aria-hidden="true"></div>`,
      html`</div>`]}`;
  });
}

const ARROW_UP = html`<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="18 15 12 9 6 15"/></svg>`;
const ARROW_DOWN = html`<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>`;

export function renderSpineShelvesHtml({ books = [], shelves = [], placeholderStyle = 'typografisch', containerWidth = 0, sort = '' } = {}) {
  const boards = buildBoards(books, shelves, sort);
  if (!boards.length) {
    return html`<p class="muted spine-empty">Keine Bücher für diese Ansicht vorhanden.</p>`;
  }
  const measuredWidth = containerWidth || (typeof document !== 'undefined' ? (document.getElementById('overview-content')?.clientWidth || 0) : 0);
  const layout = computeLedgeLayout(measuredWidth);
  const favBookIds = new Set();
  for (const sh of shelves || []) {
    const name = String(sh.name || '').trim().toLowerCase();
    if (name === 'favoriten' || name === 'favorites') {
      for (const b of books) {
        if (bookInShelf(b, sh)) favBookIds.add(b.id);
      }
    }
  }
  const style = placeholderStyle || 'typografisch';
  const decoOn = getSpineDecoEnabled();
  const toolbar = html`${[html`<div class="spine-toolbar">`,
    html`<button type="button" class="btn btn--outline btn--sm spine-deco-toggle" data-spine-deco aria-pressed="${decoOn}" title="Pflanzen und Regal-Details ein- oder ausblenden">`,
    `Deko: ${decoOn ? 'Gemütlich' : 'Puristisch'}`,
    html`</button>`,
    html`</div>`]}`;

  return html`<div class="spine-boards">${toolbar}${boards.map((board, idx) => {
    const isFirst = idx === 0;
    const isLast = idx === boards.length - 1;
    const collapseBtn = board.id !== 'unread'
      ? html`<button type="button" class="icon-btn spine-move-btn spine-collapse-btn" data-spine-toggle-board="${board.id}" aria-expanded="${!board.collapsed}" aria-label="${board.collapsed ? 'Regal aufklappen' : 'Regal einklappen'}" title="${board.collapsed ? 'Regal aufklappen' : 'Regal einklappen'}">${board.collapsed ? ARROW_DOWN : ARROW_UP}</button>`
      : '';
    const head = html`${[html`<div class="spine-board-head">`,
      html`<div class="spine-board-meta">`,
      html`<h2 class="spine-board-title">${board.title}</h2>`,
      html`<span class="spine-board-count">${board.books.length}</span>`,
      html`</div>`,
      html`<div class="spine-board-actions">`,
      collapseBtn,
      html`<button type="button" class="icon-btn spine-move-btn" data-spine-move="up" data-board-id="${board.id}" aria-label="Regal nach oben verschieben" title="Regal nach oben verschieben"${isFirst ? ' disabled' : ''}>${ARROW_UP}</button>`,
      html`<button type="button" class="icon-btn spine-move-btn" data-spine-move="down" data-board-id="${board.id}" aria-label="Regal nach unten verschieben" title="Regal nach unten verschieben"${isLast ? ' disabled' : ''}>${ARROW_DOWN}</button>`,
      html`</div>`,
      html`</div>`]}`;
    const ledges = renderLedges(board.id, board.books, style, idx, decoOn, favBookIds, layout);
    let body;
    if (board.id === 'unread') {
      const label = board.collapsed
        ? `Ungelesene Bücher (${board.books.length}) anzeigen`
        : `Ungelesene Bücher (${board.books.length}) ausblenden`;
      body = html`<button type="button" class="btn btn--outline btn--sm spine-unread-toggle" data-spine-toggle-unread data-count="${board.books.length}" aria-expanded="${!board.collapsed}">${label}</button><div class="spine-unread-body"${board.collapsed ? ' hidden' : ''}>${ledges}</div>`;
    } else {
      body = html`<div class="spine-board-body"${board.collapsed ? ' hidden' : ''}>${ledges}</div>`;
    }
    return html`<section class="spine-board${board.collapsed ? ' is-collapsed' : ''}" data-board-id="${board.id}">${head}${body}</section>`;
  })}</div>`;
}

export function wireSpineShelves(container, { onRerender } = {}) {
  if (!container || container.dataset.spineWired === '1') return;
  container.dataset.spineWired = '1';

  let lastW = container.clientWidth || 0;
  let resizeTimer = 0;
  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver((entries) => {
      const w = Math.round(entries[0]?.contentRect?.width || container.clientWidth || 0);
      if (!w || Math.abs(w - lastW) < 36) return;
      lastW = w;
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        if (container.isConnected && getBooksDisplayMode() === 'spines') {
          onRerender?.();
        }
      }, 120);
    });
    ro.observe(container);
  }

  container.addEventListener('click', (e) => {
    const target = e.target instanceof Element ? e.target : null;
    if (!target) return;

    const decoBtn = target.closest('[data-spine-deco]');
    if (decoBtn) {
      setSpineDecoEnabled(!getSpineDecoEnabled());
      onRerender?.();
      return;
    }

    const moveBtn = target.closest('[data-spine-move]');
    if (moveBtn && !moveBtn.disabled) {
      const dir = moveBtn.dataset.spineMove;
      const boardId = moveBtn.dataset.boardId;
      const order = Array.from(container.querySelectorAll('.spine-board'))
        .map((el) => el.dataset.boardId)
        .filter(Boolean);
      const idx = order.indexOf(boardId);
      if (idx === -1) return;
      const nextIdx = dir === 'up' ? idx - 1 : idx + 1;
      if (nextIdx < 0 || nextIdx >= order.length) return;
      [order[idx], order[nextIdx]] = [order[nextIdx], order[idx]];
      writeBoardOrder(order);
      onRerender?.();
      return;
    }

    const boardToggle = target.closest('[data-spine-toggle-board]');
    if (boardToggle) {
      const board = boardToggle.closest('.spine-board');
      const boardId = boardToggle.dataset.spineToggleBoard;
      const body = board?.querySelector('.spine-board-body');
      if (!board || !body || !boardId) return;
      const expanded = body.hidden;
      body.hidden = !expanded;
      board.classList.toggle('is-collapsed', !expanded);
      boardToggle.setAttribute('aria-expanded', String(expanded));
      boardToggle.setAttribute('aria-label', expanded ? 'Regal einklappen' : 'Regal aufklappen');
      boardToggle.title = expanded ? 'Regal einklappen' : 'Regal aufklappen';
      render(boardToggle, html`${expanded ? ARROW_UP : ARROW_DOWN}`);
      const collapsedSet = readCollapsedSet();
      if (expanded) collapsedSet.delete(boardId);
      else collapsedSet.add(boardId);
      writeCollapsedSet(collapsedSet);
      return;
    }

    const unreadBtn = target.closest('[data-spine-toggle-unread]');
    if (unreadBtn) {
      const board = unreadBtn.closest('.spine-board');
      const body = board?.querySelector('.spine-unread-body');
      if (!body) return;
      const expanded = body.hidden;
      body.hidden = !expanded;
      board.classList.toggle('is-collapsed', !expanded);
      unreadBtn.setAttribute('aria-expanded', String(expanded));
      const count = unreadBtn.dataset.count || '';
      unreadBtn.textContent = expanded
        ? `Ungelesene Bücher (${count}) ausblenden`
        : `Ungelesene Bücher (${count}) anzeigen`;
      const collapsedSet = readCollapsedSet();
      if (expanded) collapsedSet.delete('unread');
      else collapsedSet.add('unread');
      writeCollapsedSet(collapsedSet);
    }
  });
}
