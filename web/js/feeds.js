// Dedicated RSS Book-Blog Feeds ("Feeds") Tab with curated presets and 1-click wishlist lookup.

import { api } from './api.js';

const $ = (sel, root = document) => root.querySelector(sel);

function esc(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function fmtDate(iso) {
  if (!iso) return '';
  const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}.${m[2]}.${m[1]}` : iso;
}

const feedState = {
  selectedFeedId: 'all',
  presetCategory: 'all', // all | booktok | de | en
  bundle: null,
  presetsOpen: false,
  refreshing: false,
};

export async function renderFeedsView({ viewRoot, toast, onOpenWishlistSearch }) {
  viewRoot.innerHTML = `
    <div class="page-head">
      <div>
        <span class="meta-label">Buchblogs, BookTok &amp; Rezensionen</span>
        <h1 class="section-title">Feeds</h1>
      </div>
    </div>
    <div class="state-box"><p class="meta-label">Lade RSS-Feeds …</p></div>
  `;

  try {
    feedState.bundle = await api.listFeeds();
    if (!feedState.bundle.feeds.length) {
      feedState.presetsOpen = true;
    }
  } catch (err) {
    viewRoot.innerHTML = `<div class="alert-box"><strong>Feeds konnten nicht geladen werden</strong><span>${esc(err.message)}</span></div>`;
    return;
  }

  paint({ viewRoot, toast, onOpenWishlistSearch });
}

function filterPresets(presets, cat) {
  if (cat === 'booktok') return presets.filter((p) => p.category.toLowerCase().includes('booktok'));
  if (cat === 'de') return presets.filter((p) => p.category.toLowerCase().includes('deutsch'));
  if (cat === 'en') return presets.filter((p) => p.category.toLowerCase().includes('englisch') || p.category.toLowerCase().includes('community'));
  return presets;
}

function paint({ viewRoot, toast, onOpenWishlistSearch }) {
  const { feeds, items, presets } = feedState.bundle;
  const subscribedUrls = new Set(feeds.map((f) => f.url.replace(/\/+$/, '').toLowerCase()));
  const visibleItems = feedState.selectedFeedId === 'all'
    ? items
    : items.filter((i) => i.feed_id === feedState.selectedFeedId);
  const visiblePresets = filterPresets(presets, feedState.presetCategory);

  viewRoot.innerHTML = `
    <div class="page-head">
      <div>
        <span class="meta-label">${feeds.length} Abonnierte Feeds · ${items.length} Artikel</span>
        <h1 class="section-title">Buch-Feeds &amp; BookTok</h1>
      </div>
      <div class="page-head-meta">
        <button type="button" class="btn btn--outline btn--sm" id="btn-toggle-presets" aria-expanded="${feedState.presetsOpen}">
          ${feedState.presetsOpen ? 'Empfehlungen schließen' : '+ Buchblogs & BookTok'}
        </button>
        <button type="button" class="btn btn--primary btn--sm" id="btn-refresh-feeds" ${feedState.refreshing || !feeds.length ? 'disabled' : ''}>
          ${feedState.refreshing ? 'Aktualisiere …' : 'Alle aktualisieren'}
        </button>
      </div>
    </div>

    ${feedState.presetsOpen ? `
      <section class="panel" aria-label="Empfohlene Buchblogs und BookTok-Feeds" style="margin-bottom:24px;">
        <div class="panel-head">
          <h2 class="shelf-title">Empfohlene Buchblogs &amp; BookTok</h2>
          <div class="seg-group" role="group" aria-label="Feed-Kategorie filtern">
            <button type="button" data-preset-cat="all" aria-pressed="${feedState.presetCategory === 'all'}">Alle (${presets.length})</button>
            <button type="button" data-preset-cat="booktok" aria-pressed="${feedState.presetCategory === 'booktok'}">BookTok</button>
            <button type="button" data-preset-cat="de" aria-pressed="${feedState.presetCategory === 'de'}">Deutsch</button>
            <button type="button" data-preset-cat="en" aria-pressed="${feedState.presetCategory === 'en'}">Englisch</button>
          </div>
        </div>
        <div class="feed-preset-grid">
          ${visiblePresets.map((p) => {
            const subbed = subscribedUrls.has(p.url.replace(/\/+$/, '').toLowerCase());
            return `
              <div class="feed-preset-card">
                <div>
                  <span class="meta-label">${esc(p.category)}</span>
                  <strong class="feed-preset-title">${esc(p.title)}</strong>
                  <p class="result-meta">${esc(p.description)}</p>
                </div>
                <div style="display:flex;gap:8px;align-items:center;justify-content:space-between;margin-top:8px;">
                  <a href="${esc(p.site_url)}" target="_blank" rel="noopener noreferrer" class="meta-label" style="text-decoration:underline;">Website <span aria-hidden="true">↗</span></a>
                  <button type="button" class="btn ${subbed ? 'btn--outline' : 'btn--primary'} btn--sm" data-add-preset="${esc(p.url)}" data-preset-title="${esc(p.title)}" data-preset-site="${esc(p.site_url)}" data-preset-cat="${esc(p.category)}" ${subbed ? 'disabled' : ''}>
                    ${subbed ? 'Abonniert' : 'Abonnieren'}
                  </button>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      </section>
    ` : ''}

    <section class="panel" aria-label="Eigenen RSS-Feed hinzufügen" style="margin-bottom:24px;">
      <form id="feed-add-form" class="feed-add-form">
        <input type="url" id="feed-url-input" class="input" required placeholder="Eigene RSS- oder Atom-Feed-URL (z. B. https://blog.de/feed/) …" aria-label="RSS-Feed-URL" />
        <input type="text" id="feed-title-input" class="input" style="max-width:220px;" placeholder="Name (optional)" aria-label="Feed-Name" />
        <button type="submit" class="btn btn--primary btn--sm">Feed hinzufügen</button>
      </form>
      ${feeds.length ? `
        <div class="feed-pill-list" style="margin-top:14px;">
          <button type="button" class="shelf-toggle" data-feed-filter="all" aria-pressed="${feedState.selectedFeedId === 'all'}">
            Alle Feeds (${items.length})
          </button>
          ${feeds.map((f) => `
            <span class="feed-pill-wrap">
              <button type="button" class="shelf-toggle" data-feed-filter="${esc(f.id)}" aria-pressed="${feedState.selectedFeedId === f.id}" title="${f.last_error ? `Fehler: ${esc(f.last_error)}` : `Zuletzt geladen: ${fmtDate(f.last_fetched_at) || 'noch nicht'}`}">
                ${esc(f.title)} (${f.item_count})${f.last_error ? ' !' : ''}
              </button>
              <button type="button" class="icon-btn feed-del-btn" data-del-feed="${esc(f.id)}" aria-label="${esc(f.title)} entfernen" title="Feed entfernen">✕</button>
            </span>
          `).join('')}
        </div>
      ` : ''}
    </section>

    ${visibleItems.length ? `
      <div class="feed-items-list">
        ${visibleItems.map((item) => `
          <article class="feed-item-card">
            <div class="feed-item-meta">
              <span class="badge badge--nofile">${esc(item.feed_title)}</span>
              ${item.published_at ? `<span class="meta-label">${esc(fmtDate(item.published_at))}</span>` : ''}
            </div>
            <h2 class="feed-item-title">
              <a href="${esc(item.link)}" target="_blank" rel="noopener noreferrer">${esc(item.title)}</a>
            </h2>
            ${item.summary ? `<p class="body-copy" style="max-width:none;">${esc(item.summary)}</p>` : ''}
            <div class="feed-item-actions">
              <button type="button" class="btn btn--primary btn--sm" data-wish-hint="${esc(item.book_hint || item.title)}">
                + Buch suchen / Wunschliste
              </button>
              <a href="${esc(item.link)}" target="_blank" rel="noopener noreferrer" class="btn btn--outline btn--sm">
                Artikel lesen <span aria-hidden="true">↗</span>
              </a>
            </div>
          </article>
        `).join('')}
      </div>
    ` : `
      <div class="state-box">
        <h2 class="serif-heading">${feeds.length ? 'Noch keine Artikel geladen' : 'Noch keine Buchblogs abonniert'}</h2>
        <p class="body-copy">
          ${feeds.length
            ? 'Klicke oben auf „Alle aktualisieren“, um die neuesten Buchtipps abzurufen.'
            : 'Abonniere oben per 1-Klick einen der empfohlenen Buchblogs oder füge eine eigene RSS-URL hinzu.'}
        </p>
      </div>
    `}
  `;

  $('#btn-toggle-presets', viewRoot)?.addEventListener('click', () => {
    feedState.presetsOpen = !feedState.presetsOpen;
    paint({ viewRoot, toast, onOpenWishlistSearch });
  });

  viewRoot.querySelectorAll('[data-preset-cat]').forEach((btn) => {
    btn.addEventListener('click', () => {
      feedState.presetCategory = btn.dataset.presetCat || 'all';
      paint({ viewRoot, toast, onOpenWishlistSearch });
    });
  });

  $('#btn-refresh-feeds', viewRoot)?.addEventListener('click', async () => {
    feedState.refreshing = true;
    paint({ viewRoot, toast, onOpenWishlistSearch });
    try {
      const rep = await api.refreshFeeds();
      feedState.bundle = await api.listFeeds();
      let msg = `${rep.refreshed} Feed(s) aktualisiert, ${rep.new_items} neue Artikel.`;
      if (rep.errors?.length) msg += ` (${rep.errors.length} fehlgeschlagen)`;
      toast(msg, rep.errors?.length ? 'info' : 'ok');
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      feedState.refreshing = false;
      paint({ viewRoot, toast, onOpenWishlistSearch });
    }
  });

  $('#feed-add-form', viewRoot)?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const url = $('#feed-url-input', viewRoot).value.trim();
    const title = $('#feed-title-input', viewRoot).value.trim() || null;
    if (!url) return;
    toast('Abonniere und lade Feed …');
    try {
      await api.addFeed({ url, title });
      feedState.bundle = await api.listFeeds();
      toast('Feed abonniert.', 'ok');
      paint({ viewRoot, toast, onOpenWishlistSearch });
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  viewRoot.querySelectorAll('[data-add-preset]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      btn.textContent = 'Lädt …';
      try {
        await api.addFeed({
          url: btn.dataset.addPreset,
          title: btn.dataset.presetTitle,
          site_url: btn.dataset.presetSite,
          category: btn.dataset.presetCat,
        });
        feedState.bundle = await api.listFeeds();
        toast(`„${btn.dataset.presetTitle}“ abonniert.`, 'ok');
        paint({ viewRoot, toast, onOpenWishlistSearch });
      } catch (err) {
        toast(err.message, 'error');
        btn.disabled = false;
        btn.textContent = 'Abonnieren';
      }
    });
  });

  viewRoot.querySelectorAll('[data-feed-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      feedState.selectedFeedId = btn.dataset.feedFilter;
      paint({ viewRoot, toast, onOpenWishlistSearch });
    });
  });

  viewRoot.querySelectorAll('[data-del-feed]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.delFeed;
      if (!confirm('Dieses Feed-Abo samt zwischengespeicherten Artikeln entfernen?')) return;
      try {
        await api.deleteFeed(id);
        if (feedState.selectedFeedId === id) feedState.selectedFeedId = 'all';
        feedState.bundle = await api.listFeeds();
        toast('Feed entfernt.', 'ok');
        paint({ viewRoot, toast, onOpenWishlistSearch });
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  });

  viewRoot.querySelectorAll('[data-wish-hint]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const hint = btn.dataset.wishHint || '';
      onOpenWishlistSearch?.(hint);
    });
  });
}
