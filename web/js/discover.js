import { html, render } from '/kit/js/dom.js';
import { fragment } from './html.js';
import { accentFor, coverFallbackHtml } from './ui.js';

// Discover Tab (Paket 5): Deterministic Recommendation Engine (zero AI/ML) & Book Universe Map.

const MOODS = [
  { id: 'all', label: 'Alle', title: 'Empfehlungen für alle Stimmungen anzeigen' },
  { id: 'spannend', label: 'Spannend', title: 'Spannende und fesselnde Bücher bevorzugen' },
  { id: 'episch', label: 'Episch', title: 'Umfangreiche und epische Werke bevorzugen' },
  { id: 'kurz', label: 'Kurz', title: 'Kürzere Bücher für zwischendurch bevorzugen' },
  { id: 'tief', label: 'Tiefgründig', title: 'Tiefgründige Lektüre bevorzugen' },
  { id: 'wissen', label: 'Wissen', title: 'Sachbücher und Wissenstitel bevorzugen' },
];

const CLUSTER_COLORS = [
  '#1858C8', '#D92B2B', '#D99B04', '#1F8A4C', '#B45309',
  '#0891B2', '#DB2777', '#EA580C', '#0369A1', '#0D9488',
];

const SOURCES = [
  { id: 'zufall', label: 'Zufall', title: 'Quelle zufällig wählen' },
  { id: 'npr', label: 'NPR', title: 'Aus „Books We Love“ von NPR, ab 2013' },
  { id: 'fivebooks', label: 'Five Books', title: 'Aus einem zufälligen Interview von Five Books' },
  { id: 'preise', label: 'Buchpreise', title: 'Preisträger von Buchpreis, Booker, Pulitzer, Goncourt, Hugo und weiteren' },
];

// Eingeklappte Bereiche bleiben pro Gerät gemerkt.
const CLOSED_KEY = 'bib_discover_closed';

function readClosed() {
  try {
    const ids = JSON.parse(localStorage.getItem(CLOSED_KEY) || '[]');
    return new Set(Array.isArray(ids) ? ids : []);
  } catch {
    return new Set();
  }
}

function saveClosed(closed) {
  try {
    localStorage.setItem(CLOSED_KEY, JSON.stringify([...closed]));
  } catch { /* Speicher nicht verfügbar: Zustand gilt nur für diese Ansicht. */ }
}

function sectionHtml({ id, title, meta = '', label = title, body }, closed) {
  return html`
    <section class="panel disc-panel" aria-label="${label}"${id === 'bestenlisten' ? html` id="booklists-section"` : ''}>
      <details data-disc-section="${id}"${closed.has(id) ? '' : ' open'}>
        <summary class="disc-sum">
          <span class="disc-sum-text">
            <h2 class="shelf-title">${title}</h2>
            ${meta ? html`<span class="meta-label">${meta}</span>` : ''}
          </span>
        </summary>
        <div class="disc-body">${body}</div>
      </details>
    </section>`;
}

function renderSurpriseCard(b, coverProxyFn) {
  const author = (b.authors || [])[0] || '';
  const thumb = b.cover_url
    ? html`<img src="${coverProxyFn(b.cover_url)}" alt="Cover von ${b.title}" width="120" height="180" />`
    : coverFallbackHtml({ id: b.title, title: b.title, author, accent: accentFor(b.title) });
  return html`
    <article class="dash-reading-card disc-surprise-card">
      <div class="dash-reading-thumb">${thumb}</div>
      <div class="dash-reading-info">
        <strong class="disc-surprise-title">${b.title}</strong>
        <span class="meta-label">${(b.authors || []).join(', ') || 'Unbekannt'}${b.published_year ? `, ${b.published_year}` : ''}</span>
        <span class="meta-label u-mt-s1">${b.reason}</span>
        <div class="dash-reading-actions">
          <button type="button" class="btn btn--outline btn--sm" data-surprise-wish title="Dieses Buch auf deine Wunschliste setzen">+ Wunschliste</button>
          <a class="btn btn--outline btn--sm" href="${b.source_url}" target="_blank" rel="noopener noreferrer" title="Empfehlung bei der Quelle öffnen">${b.source === 'preise' ? 'Wikidata' : b.source_label} <span aria-hidden="true">↗</span></a>
        </div>
      </div>
    </article>`;
}

function renderRecCard(b, coverUrlFn) {
  const thumb = b.has_cover
    ? html`<img src="${coverUrlFn(b, true)}" alt="Cover von ${b.title}" loading="lazy" width="120" height="180" />`
    : coverFallbackHtml({ id: b.id || b.title, title: b.title, author: (b.authors || [])[0] || '', accent: accentFor(b.id || b.title) });
  return html`
    <article class="dash-reading-card">
      <a class="dash-reading-thumb" href="#/book/${b.id}">${thumb}</a>
      <div class="dash-reading-info">
        <a class="dash-reading-title" href="#/book/${b.id}">${b.title}</a>
        <span class="meta-label">${(b.authors || []).join(', ') || 'Unbekannt'}${b.page_count ? `, ${b.page_count} Seiten` : ''}</span>
        <div class="continent-chips u-mt-s2">
          ${(b.reasons || []).slice(0, 3).map((r) => html`<span class="u-text-xs u-px-s2 continent-chip">${r}</span>`)}
        </div>
      </div>
    </article>
  `;
}

function renderUniverseSvg(universe, filterGenre, filterStatus) {
  const nodes = (universe?.nodes || []).filter((n) => {
    if (filterGenre !== 'all' && n.genre !== filterGenre) return false;
    if (filterStatus !== 'all' && n.status !== filterStatus) return false;
    return true;
  });
  if (!nodes.length) {
    return html`<p class="body-copy">Keine Bücher für diesen Filter im Buchuniversum. Setze Genre- oder Statusfilter zurück, um alle Bücher zu sehen.</p>`;
  }

  const width = 920;
  const height = 520;
  const cx = width / 2;
  const cy = height / 2;

  // Assign deterministic cluster centers per genre
  const genreList = [...new Set(nodes.map((n) => n.genre))];
  const colorOf = new Map();
  const centerOf = new Map();
  const byGenre = new Map();
  for (const n of nodes) {
    if (!byGenre.has(n.genre)) byGenre.set(n.genre, []);
    byGenre.get(n.genre).push(n);
  }

  genreList.forEach((g, idx) => {
    colorOf.set(g, CLUSTER_COLORS[idx % CLUSTER_COLORS.length]);
    if (genreList.length === 1) {
      centerOf.set(g, { x: cx, y: cy });
    } else {
      const angle = (idx / genreList.length) * Math.PI * 2 - Math.PI / 2;
      const rx = Math.min(340, 150 + genreList.length * 22);
      const ry = Math.min(185, 95 + genreList.length * 14);
      centerOf.set(g, {
        x: cx + Math.cos(angle) * rx,
        y: cy + Math.sin(angle) * ry,
      });
    }
  });

  // Deterministic phyllotaxis (sunflower spiral) placement around each genre centroid
  const pos = new Map();
  const golden = 2.399963229728653;
  for (const [g, list] of byGenre.entries()) {
    const c = centerOf.get(g);
    list.forEach((n, i) => {
      const r = i === 0 ? 0 : 32 + Math.sqrt(i) * 38;
      const a = i * golden;
      const x = Math.max(36, Math.min(width - 36, c.x + Math.cos(a) * r));
      const y = Math.max(36, Math.min(height - 36, c.y + Math.sin(a) * r));
      pos.set(n.id, { x, y, node: n, color: colorOf.get(g) });
    });
  }

  const nodeIds = new Set(nodes.map((n) => n.id));
  const edgesSvg = (universe.edges || [])
    .filter((e) => nodeIds.has(e.source) && nodeIds.has(e.target))
    .map((e) => {
      const a = pos.get(e.source);
      const b = pos.get(e.target);
      if (!a || !b) return '';
      const cls = e.kind === 'series'
        ? 'uni-edge uni-edge--series'
        : e.kind === 'author'
          ? 'uni-edge uni-edge--author'
          : 'uni-edge uni-edge--genre';
      return html`<line class="${cls}" x1="${a.x.toFixed(1)}" y1="${a.y.toFixed(1)}" x2="${b.x.toFixed(1)}" y2="${b.y.toFixed(1)}" />`;
    });

  const labelsSvg = genreList.map((g) => {
    const c = centerOf.get(g);
    const col = colorOf.get(g);
    return html`<text class="uni-cluster-label" x="${c.x.toFixed(1)}" y="${Math.max(18, c.y - 42).toFixed(1)}" text-anchor="middle" fill="${col}">${g}</text>`;
  });

  const nodesSvg = nodes.map((n) => {
    const p = pos.get(n.id);
    const radius = n.status === 'read' ? (n.rating && n.rating >= 9 ? 9.5 : 7.5) : (n.status === 'reading' ? 8.5 : 5.5);
    const opacity = n.status === 'unread' ? '0.62' : '1';
    const stroke = n.status === 'reading' ? 'var(--ink)' : 'var(--paper)';
    const tip = `${n.title} (${n.author}) · ${n.genre}${n.series ? ` · Reihe: ${n.series}` : ''}${n.rating ? ` · ${(n.rating / 2).toFixed(1)} ★` : ''}`;
    return html`
      <a href="#/book/${n.id}" class="uni-node-link" data-uni-title="${n.title}" data-uni-meta="${`${n.author} · ${n.genre}${n.series ? ` · ${n.series}` : ''}`}">
        <title>${tip}</title>
        <circle class="uni-node-hit" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="22" fill="transparent" />
        <circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${radius}" fill="${p.color}" fill-opacity="${opacity}" stroke="${stroke}" stroke-width="1.6" />
      </a>`;
  });

  return html`
    <div class="universe-wrap">
      <svg class="universe-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="Buchuniversum-Karte">
        ${edgesSvg}
        ${labelsSvg}
        ${nodesSvg}
      </svg>
    </div>
    <div class="hm-legend u-mt-s2">
      <span class="meta-label" id="uni-hover-info">Ein Tipp auf einen Punkt öffnet das Buch.</span>
      <span class="meta-label">Linien: <strong class="u-red">Reihe</strong>, <strong class="u-blue">Autor</strong>, Genre</span>
    </div>
  `;
}

export function renderDiscoverView(
  container,
  { recs, universe, mood, coverUrlFn, coverProxyFn, onMoodChange, onLoadExternal, onDrawSurprise, onAddWishlist },
) {
  let activeGenre = 'all';
  let activeStatus = 'all';
  const closed = readClosed();

  render(container, html`
    <div class="page-head">
      <div>
        <h1 class="section-title">Entdecken</h1>
      </div>
      <div class="page-head-meta">
        <div class="seg-group" role="group" aria-label="Stimmung wählen">
          ${MOODS.map((m) => html`
            <button type="button" data-mood="${m.id}" aria-pressed="${mood === m.id}" title="${m.title}">${m.label}</button>
          `)}
        </div>
      </div>
    </div>

    ${(recs.top_genres?.length || recs.favorite_authors?.length) ? html`
      <div class="continent-chips u-m-0 u-mb-s4">
        ${(recs.top_genres || []).slice(0, 4).map((g) => html`<span class="continent-chip">Genre: <strong>${g}</strong></span>`)}
        ${(recs.favorite_authors || []).slice(0, 3).map((a) => html`<span class="continent-chip">Autor: <strong>${a}</strong></span>`)}
      </div>
    ` : ''}

    ${sectionHtml({
      id: 'ueberraschung',
      title: 'Überraschungsbuch',
      meta: 'Ein Buch, das noch nicht in deiner Bibliothek ist',
      body: html`
        <div class="disc-surprise-bar">
          <div class="seg-group" role="group" aria-label="Quelle wählen">
            ${SOURCES.map((q, i) => html`<button type="button" data-surprise-source="${q.id}" aria-pressed="${i === 0}" title="${q.title}">${q.label}</button>`)}
          </div>
          <button type="button" class="btn btn--primary btn--sm" id="btn-surprise-draw" title="Ein zufälliges Buch aus der gewählten Quelle ziehen">Buch ziehen</button>
        </div>
        <div id="surprise-body" role="status" aria-live="polite"></div>`,
    }, closed)}

    ${sectionHtml({
      id: 'regal',
      title: 'Aus deinem Regal',
      label: 'Empfehlungen aus deinem Regal',
      meta: `${recs.from_library.length} Treffer`,
      body: recs.from_library.length ? html`
        <div class="dash-reading-grid">
          ${recs.from_library.map((b) => renderRecCard(b, coverUrlFn))}
        </div>
      ` : html`<p class="meta-label">Noch keine passenden ungelesenen Bücher gefunden. Füge weitere ungelesene Bücher oder Genres hinzu oder wähle eine andere Stimmung.</p>`,
    }, closed)}

    ${recs.co_readers?.length ? sectionHtml({
      id: 'mitleser',
      title: `Leser von „${recs.co_readers[0].seed_title}“ lasen auch`,
      label: 'Leser lasen auch',
      meta: 'Lokal',
      body: html`
        <div class="dash-reading-grid">
          ${recs.co_readers.map((c) => renderRecCard(c.book, coverUrlFn))}
        </div>`,
    }, closed) : ''}

    ${sectionHtml({
      id: 'bestenlisten',
      title: 'Bestenlisten',
      meta: 'Bücher importieren oder auf die Wunschliste setzen',
      body: html`<div id="booklists-host"></div>`,
    }, closed)}

    ${sectionHtml({
      id: 'openlibrary',
      title: 'OpenLibrary-Empfehlungen',
      label: 'Neue Entdeckungen per OpenLibrary',
      meta: 'Ähnliche Autoren und Genres',
      body: html`
        <div id="discover-external-body">
          <p class="meta-label">Empfehlungen bei Bedarf laden.</p>
        </div>
        <button type="button" class="btn btn--primary btn--sm disc-load" id="btn-load-external" title="Passende Buchempfehlungen über OpenLibrary laden">Empfehlungen laden</button>`,
    }, closed)}

    ${sectionHtml({
      id: 'links',
      title: 'Linksammlung',
      meta: 'Seiten mit Buchempfehlungen',
      body: html`<div id="links-host"></div>`,
    }, closed)}

    ${sectionHtml({
      id: 'universum',
      title: 'Buchuniversum',
      label: 'Buchuniversum-Karte',
      meta: `${universe?.nodes?.length || 0} Bücher in ${universe?.clusters?.length || 0} Genres`,
      body: html`
        <div class="disc-filters">
          <select id="uni-genre-filter" class="select" aria-label="Genre im Buchuniversum">
            <option value="all">Alle Genres</option>
            ${(universe?.clusters || []).map((c) => html`<option value="${c.genre}">${c.genre} (${c.count})</option>`)}
          </select>
          <select id="uni-status-filter" class="select" aria-label="Status im Buchuniversum">
            <option value="all">Alle Status</option>
            <option value="read">Gelesen</option>
            <option value="reading">Wird gelesen</option>
            <option value="unread">Ungelesen</option>
          </select>
        </div>
        <div id="universe-canvas-host">${renderUniverseSvg(universe, activeGenre, activeStatus)}</div>`,
    }, closed)}
  `);

  container.querySelectorAll('[data-mood]').forEach((btn) => {
    btn.addEventListener('click', () => onMoodChange(btn.dataset.mood));
  });

  container.querySelectorAll('[data-disc-section]').forEach((el) => {
    el.addEventListener('toggle', () => {
      if (el.open) closed.delete(el.dataset.discSection);
      else closed.add(el.dataset.discSection);
      saveClosed(closed);
    });
  });

  let surpriseSource = SOURCES[0].id;
  const sourceBtns = container.querySelectorAll('[data-surprise-source]');
  sourceBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      surpriseSource = btn.dataset.surpriseSource;
      sourceBtns.forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
    });
  });
  const drawBtn = container.querySelector('#btn-surprise-draw');
  drawBtn?.addEventListener('click', async () => {
    const host = container.querySelector('#surprise-body');
    drawBtn.disabled = true;
    render(host, html`<p class="meta-label">Ziehe ein Buch …</p>`);
    try {
      const book = await onDrawSurprise(surpriseSource);
      render(host, html`${renderSurpriseCard(book, coverProxyFn)}`);
      drawBtn.textContent = 'Noch eins ziehen';
      const wish = host.querySelector('[data-surprise-wish]');
      wish.addEventListener('click', async () => {
        wish.disabled = true;
        try {
          await onAddWishlist(book);
          wish.textContent = 'Auf Wunschliste';
        } catch (err) {
          wish.disabled = false;
          wish.after(fragment(html`<span class="meta-label" role="alert">${err.message}</span>`));
        }
      });
    } catch (err) {
      render(host, html`<div class="alert-box"><span>${err.message}</span></div>`);
    } finally {
      drawBtn.disabled = false;
    }
  });

  function bindUniverseHover() {
    const infoEl = container.querySelector('#uni-hover-info');
    if (!infoEl) return;
    const show = (node) => {
      render(infoEl, html`<strong>${node.dataset.uniTitle}</strong> · ${node.dataset.uniMeta}`);
    };
    container.querySelectorAll('.uni-node-link').forEach((node) => {
      node.addEventListener('mouseenter', () => show(node));
      node.addEventListener('focus', () => show(node));
    });
  }
  bindUniverseHover();

  function redrawUniverse() {
    const host = container.querySelector('#universe-canvas-host');
    if (!host) return;
    render(host, html`${renderUniverseSvg(universe, activeGenre, activeStatus)}`);
    bindUniverseHover();
  }
  container.querySelector('#uni-genre-filter')?.addEventListener('change', (e) => {
    activeGenre = e.target.value;
    redrawUniverse();
  });
  container.querySelector('#uni-status-filter')?.addEventListener('change', (e) => {
    activeStatus = e.target.value;
    redrawUniverse();
  });

  container.querySelector('#btn-load-external')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const host = container.querySelector('#discover-external-body');
    if (!host || !onLoadExternal) return;
    btn.disabled = true;
    render(host, html`<p class="meta-label">Suche passende Bücher über OpenLibrary …</p>`);
    try {
      const items = await onLoadExternal(mood);
      if (!items?.length) {
        render(host, html`<p class="meta-label">Keine neuen externen Vorschläge für diese Stimmung gefunden. Wähle eine andere Stimmung oder ergänze weitere Bücher und Genres in deiner Bibliothek.</p>`);
        return;
      }
      render(host, html`
        <div class="dash-reading-grid">
          ${items.map((it, idx) => html`
            <article class="dash-reading-card">
              <div class="dash-reading-thumb">
                ${it.cover_url ? html`<img src="${coverProxyFn(it.cover_url)}" alt="Cover von ${it.title}" loading="lazy" width="120" height="180" />` : coverFallbackHtml({ id: it.id || it.title, title: it.title, author: (it.authors || [])[0] || it.author || '', accent: accentFor(it.id || it.title) })}
              </div>
              <div class="dash-reading-info">
                <span class="dash-reading-title">${it.title}</span>
                <span class="meta-label">${(it.authors || []).join(', ') || 'Unbekannt'}${it.published_year ? ` · ${it.published_year}` : ''}${it.score_avg ? ` · ★ ${it.score_avg.toFixed(1)}` : ''}</span>
                <span class="meta-label u-mt-s1">${it.reason}</span>
                <div class="dash-reading-actions">
                  <button type="button" class="btn btn--outline btn--sm" data-ext-wl="${idx}" title="Diesen Vorschlag auf deine Wunschliste setzen">+ Wunschliste</button>
                </div>
              </div>
            </article>
          `)}
        </div>`);
      host.querySelectorAll('[data-ext-wl]').forEach((wlBtn) => {
        wlBtn.addEventListener('click', async () => {
          const item = items[Number(wlBtn.dataset.extWl)];
          if (!item || !onAddWishlist) return;
          wlBtn.disabled = true;
          try {
            await onAddWishlist(item);
            wlBtn.textContent = 'Auf Wunschliste';
          } catch {
            wlBtn.disabled = false;
          }
        });
      });
    } catch (err) {
      render(host, html`<p class="meta-label">OpenLibrary-Empfehlungen konnten nicht geladen werden: ${err.message}. Prüfe die Verbindung und versuche es erneut.</p>`);
    } finally {
      btn.disabled = false;
    }
  });
}
