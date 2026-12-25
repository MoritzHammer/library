// Buchseite: lädt das Buch, setzt Kopf, Umschalter und die vier Teile zusammen und verbindet sie.
// Die Teile liegen in web/js/book-*.js. Der gewählte Teil steht in der Adresse (?teil=).

import { html, render } from '/kit/js/dom.js';
import { api } from './api.js';
import { navBack } from './nav-memory.js';
import { setOfflineUser } from './offline-books.js';
import { TAG_PALETTE } from './tags.js';
import { bookAgeLabel, wireTablistKeys } from './ui.js';
import { renderHeroHtml, bindHero } from './book-hero.js';
import { renderOverviewHtml, bindOverview } from './book-overview.js';
import { renderReadingHtml, bindReading } from './book-reading.js';
import { renderQuotesHtml, bindQuotes } from './book-quotes.js';
import { renderManageHtml, bindManage } from './book-manage.js';
import {
  currentPartFor,
  partFromQuery,
  partPanelOpen,
  renderPartTabsHtml,
  setPartInUrl,
  syncBookInState,
} from './book-state.js';

export function createBookDetailModule({
  state,
  getViewRoot,
  renderBookCard,
  refreshLibrary,
  openShelvesModal,
  openSeriesAssignModal,
  openBookSeriesDiscoverModal,
  openAuthorModal,
  openAddModal,
}) {
  let activeDetailToken = 0;
  let activeDetailCleanup = null;

  /** Zeichnet die Buchseite. `arg` ist die Buch-ID, optional mit „?teil=…“ aus der Adresse. */
  async function renderBookDetail(arg) {
    const viewRoot = getViewRoot();
    const [rawId, query] = String(arg).split('?');
    let bookId = rawId;
    try { bookId = decodeURIComponent(rawId); } catch { /* unverändert lassen */ }

    if (activeDetailCleanup) {
      activeDetailCleanup();
      activeDetailCleanup = null;
    }
    const navToken = ++activeDetailToken;
    const extraCleanups = [];
    const cleanup = () => {
      if (navToken === activeDetailToken) activeDetailToken += 1;
      extraCleanups.splice(0).forEach((fn) => fn());
    };
    activeDetailCleanup = cleanup;

    render(viewRoot, html`<div class="state-box"><p class="meta-label">Lade Buchdetails …</p></div>`);
    let book;
    try {
      book = await api.getBook(bookId);
    } catch (err) {
      if (navToken !== activeDetailToken || !viewRoot.isConnected) return cleanup;
      render(viewRoot, html`
        <div class="state-box">
          <h1 class="serif-heading">Buch nicht gefunden.</h1>
          <p class="body-copy">${err.message}</p>
          <div class="form-actions">
            <button type="button" class="btn btn--outline" id="detail-retry" title="Buchdetails erneut laden">Erneut versuchen</button>
            <a href="${navBack().href}" class="btn btn--primary" data-nav-back>${navBack().label}</a>
          </div>
        </div>`);
      document.querySelector('#detail-retry')?.addEventListener('click', () => renderBookDetail(bookId));
      return cleanup;
    }
    if (navToken !== activeDetailToken || !viewRoot.isConnected) return cleanup;
    syncBookInState(state, book);
    const currentUsername = state.me?.username || '';
    if (currentUsername) setOfflineUser(currentUsername);

    const wlId = state.me?.wishlist_shelf_id;
    const d = {
      status: book.status,
      ownership: book.ownership || 'none',
      rating: book.rating,
      private: Boolean(book.is_private),
      wishlistRank: book.wishlist_rank || null,
      planTargetDate: book.plan_target_date || '',
      planPaused: Boolean(book.plan_paused),
      shelves: new Set(book.shelf_ids || []),
      tags: new Set((book.tags || []).map((t) => t.id)),
      tagColor: TAG_PALETTE[0],
    };
    const loaded = new Set();
    let activePart = queryPart(query) || currentPartFor(book.id);

    const ctx = {
      book,
      d,
      state,
      viewRoot,
      wlId,
      currentUsername,
      renderBookCard,
      refreshLibrary,
      openShelvesModal,
      openSeriesAssignModal,
      openBookSeriesDiscoverModal,
      openAuthorModal,
      openAddModal,
      ageLabel: bookAgeLabel(book, wlId),
      navToken,
      isMounted: () => navToken === activeDetailToken && Boolean(viewRoot.querySelector('.book-page')) && document.body.contains(viewRoot),
      rerender: () => (viewRoot.isConnected ? renderBookDetail(book.id) : undefined),
      addCleanup: (fn) => extraCleanups.push(fn),
      isLoaded: (p) => loaded.has(p),
      setPart: (p) => setPart(p, true),
      getPart: () => activePart,
    };

    const back = navBack();
    const panel = (p, markup) => html`${partPanelOpen(p, activePart)}${markup}</div>`;
    render(viewRoot, html`
      <div class="book-page" data-book-id="${book.id}">
        ${renderHeroHtml(book, back)}
        <div class="book-tabs-wrap">${renderPartTabsHtml(activePart)}</div>
        ${panel('ueberblick', renderOverviewHtml(book, ctx))}
        ${panel('lesen', renderReadingHtml(book, ctx))}
        ${panel('zitate', renderQuotesHtml(book, ctx))}
        ${panel('verwaltung', renderManageHtml(book, ctx))}
      </div>`);

    bindHero(ctx);
    bindReading(ctx);
    const overview = bindOverview(ctx);
    bindQuotes(ctx);
    const manage = bindManage(ctx);

    const tablist = viewRoot.querySelector('.book-tabs');
    tablist?.querySelectorAll('[role="tab"]').forEach((tab) => {
      tab.addEventListener('click', () => setPart(tab.dataset.part, true));
    });
    if (tablist) wireTablistKeys(tablist, '[role="tab"]', (tab) => setPart(tab.dataset.part, true));

    function showPartLoads(p) {
      if (loaded.has(p)) return;
      loaded.add(p);
      if (p === 'ueberblick') overview.onShow();
      if (p === 'verwaltung') manage.onShow();
    }

    /** Wechselt den Teil ohne neues Rendern; schreibt die Adresse ohne neuen Verlaufseintrag. */
    function setPart(p, writeUrl) {
      if (!['ueberblick', 'lesen', 'zitate', 'verwaltung'].includes(p)) return;
      activePart = p;
      viewRoot.querySelectorAll('.book-tab').forEach((tab) => {
        const on = tab.dataset.part === p;
        tab.setAttribute('aria-selected', String(on));
        tab.tabIndex = on ? 0 : -1;
        if (on && document.activeElement && tab.contains(document.activeElement)) tab.focus();
      });
      viewRoot.querySelectorAll('.book-part').forEach((el) => {
        el.hidden = el.id !== `book-part-${p}`;
      });
      if (writeUrl) setPartInUrl(book.id, p);
      showPartLoads(p);
    }

    setPart(activePart, false);
    return cleanup;
  }

  return { renderBookDetail };
}

function queryPart(query) {
  return partFromQuery(query);
}
