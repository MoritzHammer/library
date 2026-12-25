// Statistics view: GitHub-style Reading Heatmap & Streaks, Multi-Target Reading Goals,
// Reading DNA (Leseprofil), KPIs, monthly SVG bar charts, genres, ratings, authors & speeds.

import { html, render } from '/kit/js/dom.js';
import { openModal } from './ui.js';
import { mountTierlist } from './tierlist.js';
import { mountGoalList } from './goal-list.js';
import { MONTHS_DE, fmtDateDe, fmtDec, fmtInt, renderBarChartSvg, todayIso } from './stats-format.js';
import { buildWrappedData, renderBacklogSection, renderGoalSection, renderHeatmapSection, renderReadingDnaSection, renderWrappedSection } from './stats-sections.js';

export function renderStatsView(
  container,
  data,
  { year, mode, activity, books, me, onFilterChange, onEditGoal, onLogActivity, onEnrichContinents },
) {
  const t = data.totals;
  const wrapped = buildWrappedData(data, activity, year);
  const yearsOptions = [
    html`<option value="all" ${!year || year === 'all' ? 'selected' : ''}>Alle Jahre</option>`,
    ...data.available_years.map((y) => html`<option value="${y}" ${String(year) === String(y) ? 'selected' : ''}>${y}</option>`),
  ];

  const maxGenreBooks = Math.max(1, ...data.genres.map((g) => g.books));
  const maxRatingCount = Math.max(1, ...data.ratings.map((r) => r.count));
  const maxAuthorBooks = Math.max(1, ...data.authors.map((a) => a.books));
  const periodLabel = year && year !== 'all' ? `Zeitraum ${year}` : 'Gesamter Zeitraum';
  const goalYear = year && year !== 'all' ? Number(year) : new Date().getFullYear();

  render(container, html`
    <div class="page-head">
      <div>
        <h1 class="section-title">Statistik</h1>
      </div>
      <div class="page-head-meta">
        <label class="meta-label" for="stats-year">Jahr</label>
        <select id="stats-year" class="select">${yearsOptions}</select>
        <div class="seg-group" role="group" aria-label="Seiten-Zuordnung">
          <button type="button" data-mode="finished" aria-pressed="${mode === 'finished'}" title="Seiten vollständig dem Abschlussmonat zurechnen">Abschlussmonat</button>
          <button type="button" data-mode="spread" aria-pressed="${mode === 'spread'}" title="Seiten anteilig auf die Lesetage verteilen">Anteilig / Tag</button>
        </div>
        <button type="button" class="btn btn--outline btn--sm" id="btn-export-png" title="Lesestatistik als PNG-Bild speichern oder teilen">Als PNG</button>
        <button type="button" class="btn btn--outline btn--sm" id="btn-year-review" title="Jahresrückblick als Bilderserie zum Durchblättern">Jahresrückblick</button>
      </div>
    </div>

    <nav class="tag-bar u-mb-s4" aria-label="Bereiche">
      <button type="button" class="tag-chip" data-stats-jump="stats-sec-goals">Ziele</button>
      <button type="button" class="tag-chip" data-stats-jump="stats-sec-dna">Leseprofil</button>
      <button type="button" class="tag-chip" data-stats-jump="stats-sec-kpi">Kennzahlen</button>
      <button type="button" class="tag-chip" data-stats-jump="stats-sec-charts">Monate</button>
    </nav>

    ${renderWrappedSection(wrapped)}

    ${renderHeatmapSection(activity, books, year)}

    <div id="stats-sec-goals">${renderGoalSection(data, year)}</div>

    <div id="stats-sec-dna">${renderReadingDnaSection(data.reading_dna)}</div>

    ${renderBacklogSection(data.backlog, t)}

    <section class="kpi-grid" id="stats-sec-kpi" aria-label="Kennzahlen">
      <div class="kpi-card kpi-card--red">
        <span class="meta-label">Gelesen (${year && year !== 'all' ? year : 'Gesamt'})</span>
        <span class="kpi-value">${fmtInt(t.period_books_read)}</span>
        <span class="kpi-sub">${fmtInt(t.read_books)} insgesamt</span>
      </div>
      <div class="kpi-card kpi-card--blue">
        <span class="meta-label">Gelesene Seiten</span>
        <span class="kpi-value">${fmtInt(t.period_pages_read)}</span>
        <span class="kpi-sub">Ø ${t.avg_pages_per_book ? fmtInt(t.avg_pages_per_book) : '–'} Seiten pro Buch</span>
      </div>
      <div class="kpi-card kpi-card--yellow">
        <span class="meta-label">Ø Bewertung</span>
        <span class="kpi-value">${t.avg_rating ? html`${fmtDec(t.avg_rating, 2)}&nbsp;★` : '–'}</span>
        <span class="kpi-sub">Skala 1,0 bis 5,0</span>
      </div>
      <div class="kpi-card">
        <span class="meta-label">Vielfalt</span>
        <span class="kpi-value">${fmtInt(t.distinct_authors_read || 0)}</span>
        <span class="kpi-sub">Autoren, ${fmtInt(t.distinct_genres_read || 0)} Genres</span>
      </div>
      <div class="kpi-card">
        <span class="meta-label">Bestand</span>
        <span class="kpi-value">${fmtInt(t.total_books)}</span>
        <span class="kpi-sub">${fmtInt(t.books_with_files)} digital, ${fmtInt(t.unread_books)} ungelesen</span>
      </div>
    </section>

    <section class="charts-grid" id="stats-sec-charts" aria-label="Monatsdiagramme">
      <article class="panel">
        <div class="panel-head">
          <h2 class="shelf-title">Bücher pro Monat</h2>
          <span class="meta-label">${fmtInt(t.period_books_read)} Bücher</span>
        </div>
        ${renderBarChartSvg(data.monthly, 'books', 'chart-bar--red', 'Bücher')}
      </article>
      <article class="panel">
        <div class="panel-head">
          <h2 class="shelf-title">Seiten pro Monat</h2>
          <span class="meta-label">${mode === 'spread' ? 'Anteilig über Lesezeitraum' : 'Nach Abschlussdatum'}</span>
        </div>
        ${renderBarChartSvg(data.monthly, 'pages', '', 'Seiten')}
      </article>
    </section>

    <section class="charts-grid" aria-label="Genres und Bewertungen">
      <article class="panel">
        <div class="panel-head">
          <h2 class="shelf-title">Genres</h2>
          <span class="meta-label">${data.genres.length} Kategorien</span>
        </div>
        ${data.genres.length ? html`
          <div class="bar-list">
            ${data.genres.map((g) => html`
              <div class="bar-item">
                <div class="bar-item-head">
                  <strong>${g.name}</strong>
                  <span class="meta-label">${fmtInt(g.books)} ${g.books === 1 ? 'Buch' : 'Bücher'}, ${fmtInt(g.pages)} Seiten${g.avg_rating ? `, ${fmtDec(g.avg_rating, 1)} ★` : ''}</span>
                </div>
                <div class="bar-track"><div class="bar-fill bar-fill--blue" data-vars="--value:${(g.books / maxGenreBooks * 100).toFixed(1)}%"></div></div>
              </div>
            `)}
          </div>
        ` : html`<p class="body-copy">Noch keine gelesenen Bücher mit Genre vorhanden. Markiere Bücher als „Gelesen“ und hinterlege Genres.</p>`}
      </article>

      <article class="panel">
        <div class="panel-head">
          <h2 class="shelf-title">Bewertungen</h2>
          <span class="meta-label">1,0 – 5,0 Sterne</span>
        </div>
        <div class="bar-list">
          ${[...data.ratings].reverse().map((r) => html`
            <div class="bar-item">
              <div class="bar-item-head">
                <strong>${fmtDec(r.stars, 1)} ★</strong>
                <span class="meta-label">${fmtInt(r.count)}</span>
              </div>
              <div class="bar-track"><div class="bar-fill bar-fill--yellow" data-vars="--value:${(r.count / maxRatingCount * 100).toFixed(1)}%"></div></div>
            </div>
          `)}
        </div>
      </article>
    </section>

    <section class="charts-grid" aria-label="Autoren und Rekorde">
      <article class="panel">
        <div class="panel-head">
          <h2 class="shelf-title">Meistgelesene Autoren</h2>
          <span class="meta-label">Top ${data.authors.length}</span>
        </div>
        ${data.authors.length ? html`
          <div class="bar-list">
            ${data.authors.map((a) => html`
              <div class="bar-item">
                <div class="bar-item-head">
                  <strong>${a.name}</strong>
                  <span class="meta-label">${fmtInt(a.books)} ${a.books === 1 ? 'Buch' : 'Bücher'}, ${fmtInt(a.pages)} Seiten${a.avg_rating ? `, ${fmtDec(a.avg_rating, 1)} ★` : ''}</span>
                </div>
                <div class="bar-track"><div class="bar-fill bar-fill--red" data-vars="--value:${(a.books / maxAuthorBooks * 100).toFixed(1)}%"></div></div>
              </div>
            `)}
          </div>
        ` : html`<p class="body-copy">Noch keine gelesenen Bücher in diesem Zeitraum. Markiere ein Buch als „Gelesen“ oder wähle „Alle Jahre“.</p>`}
      </article>

      <article class="panel">
        <div class="panel-head">
          <h2 class="shelf-title">Eckdaten &amp; Rekorde</h2>
          <span class="meta-label">${periodLabel}</span>
        </div>
        <div class="meta-strip">
          <div class="meta-cell">
            <span class="meta-label">Längstes Buch</span>
            ${t.longest_book ? html`<a href="#/book/${t.longest_book.id}"><strong>${t.longest_book.title}</strong></a><span class="meta-label">${fmtInt(t.longest_book.value)} Seiten</span>` : html`<strong>–</strong>`}
          </div>
          <div class="meta-cell">
            <span class="meta-label">Kürzestes Buch</span>
            ${t.shortest_book ? html`<a href="#/book/${t.shortest_book.id}"><strong>${t.shortest_book.title}</strong></a><span class="meta-label">${fmtInt(t.shortest_book.value)} Seiten</span>` : html`<strong>–</strong>`}
          </div>
          <div class="meta-cell">
            <span class="meta-label">Schnellste Lektüre</span>
            ${t.fastest_read ? html`<a href="#/book/${t.fastest_read.id}"><strong>${t.fastest_read.title}</strong></a><span class="meta-label">${fmtInt(t.fastest_read.value)} ${t.fastest_read.value === 1 ? 'Tag' : 'Tage'}</span>` : html`<strong>–</strong>`}
          </div>
        </div>
      </article>
    </section>

    <section class="panel" aria-label="Zuletzt beendet">
      <div class="panel-head">
        <h2 class="shelf-title">Zuletzt gelesene Bücher</h2>
        <span class="meta-label">${data.recent_finished.length} Einträge</span>
      </div>
      ${data.recent_finished.length ? html`
        <div class="recent-table-wrap">
          <table class="recent-table">
            <thead>
              <tr>
                <th>Titel</th>
                <th>Autor</th>
                <th>Begonnen</th>
                <th>Beendet</th>
                <th>Seiten</th>
                <th>Bewertung</th>
              </tr>
            </thead>
            <tbody>
              ${data.recent_finished.map((b) => html`
                <tr>
                  <td data-label="Titel"><a href="#/book/${b.id}">${b.title}</a></td>
                  <td data-label="Autor">${(b.authors || []).join(', ') || '–'}</td>
                  <td data-label="Begonnen">${b.started_at || '–'}</td>
                  <td data-label="Beendet">${b.finished_at || '–'}</td>
                  <td data-label="Seiten">${b.page_count ? fmtInt(b.page_count) : '–'}</td>
                  <td data-label="Bewertung">${b.rating ? fmtDec(b.rating / 2, 1) + ' ★' : '–'}</td>
                </tr>
              `)}
            </tbody>
          </table>
        </div>
      ` : html`<p class="body-copy">Markiere ein Buch als „Gelesen“, damit es in der Statistik auftaucht.</p>`}
    </section>
  `);

  container.querySelectorAll('[data-stats-jump]').forEach((btn) => {
    btn.addEventListener('click', () => {
      container.querySelector(`#${btn.dataset.statsJump}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  });

  container.querySelector('#stats-year').addEventListener('change', (e) => {
    onFilterChange({ year: e.target.value, mode });
  });
  container.querySelectorAll('[data-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      onFilterChange({ year, mode: btn.dataset.mode });
    });
  });
  container.querySelector('#btn-export-png')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const prev = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Erstelle PNG …';
    try {
      const { exportStatsPng } = await import('./stats-export.js');
      await exportStatsPng({ data, activity, year, displayName: me?.display_name || me?.username || '' });
      btn.textContent = prev;
    } catch {
      btn.textContent = 'PNG fehlgeschlagen';
      setTimeout(() => { btn.textContent = prev; }, 1800);
    } finally {
      btn.disabled = false;
    }
  });
  container.querySelector('#btn-year-review')?.addEventListener('click', async () => {
    const { openYearReview } = await import('./year-review.js');
    openYearReview({ data, activity, year, displayName: me?.display_name || me?.username || '' });
  });
  container.querySelector('#btn-tierlist')?.addEventListener('click', () => {
    openModal(`Tierliste ${goalYear}`, (body) => { mountTierlist(body, books || [], goalYear); }, { full: true });
  });
  mountGoalList(container.querySelector('#goal-list'), {
    year: goalYear,
    books,
    initial: Array.isArray(data.goal_books) ? data.goal_books : null,
  });
  container.querySelector('#btn-edit-goal')?.addEventListener('click', () => {
    if (onEditGoal) onEditGoal(goalYear, data.goal);
  });
  container.querySelector('#btn-plan-next-year')?.addEventListener('click', () => {
    onFilterChange({ year: String(new Date().getFullYear() + 1), mode });
  });

  // Backdate form toggle & click-on-heatmap-day shortcut
  const backdateForm = container.querySelector('#hm-backdate-form');
  const dateInput = container.querySelector('#hm-date');
  const openBackdateFor = (iso) => {
    if (!backdateForm || !dateInput) return;
    dateInput.value = iso;
    backdateForm.hidden = false;
    container.querySelector('#hm-pages')?.focus();
  };
  container.querySelector('#btn-toggle-backdate')?.addEventListener('click', () => {
    if (!backdateForm) return;
    backdateForm.hidden = !backdateForm.hidden;
    if (!backdateForm.hidden) container.querySelector('#hm-pages')?.focus();
  });

  // T96: Ein Tab-Stopp mit Pfeiltasten für die Jahres-Heatmap (Desktop)
  const yearGrid = container.querySelector('#hm-year-grid');
  if (yearGrid) {
    const hmCells = [...yearGrid.querySelectorAll('button[data-hm-date]')];
    const isMobileCal = window.matchMedia('(max-width: 720px)').matches;
    if (hmCells.length) {
      const todayStr = todayIso();
      let activeIdx = hmCells.findIndex((c) => c.dataset.hmDate === todayStr);
      if (activeIdx < 0) activeIdx = hmCells.length - 1;
      if (!isMobileCal) hmCells[activeIdx].tabIndex = 0;

      const setActive = (nextIdx, focus = true) => {
        const clamped = Math.max(0, Math.min(hmCells.length - 1, nextIdx));
        hmCells[activeIdx].tabIndex = -1;
        activeIdx = clamped;
        hmCells[activeIdx].tabIndex = 0;
        if (focus) hmCells[activeIdx].focus();
      };

      hmCells.forEach((cell, idx) => {
        cell.addEventListener('click', () => {
          setActive(idx, false);
          openBackdateFor(cell.dataset.hmDate);
        });
      });

      yearGrid.addEventListener('keydown', (e) => {
        if (isMobileCal) return;
        let delta = 0;
        if (e.key === 'ArrowDown') delta = 1;
        else if (e.key === 'ArrowUp') delta = -1;
        else if (e.key === 'ArrowRight') delta = 7;
        else if (e.key === 'ArrowLeft') delta = -7;
        else if (e.key === 'Home') { e.preventDefault(); setActive(0); return; }
        else if (e.key === 'End') { e.preventDefault(); setActive(hmCells.length - 1); return; }
        else return;
        e.preventDefault();
        setActive(activeIdx + delta);
      });
    }
  }

  // T96: Mobiler Monatskalender (>= 40 px Tage, 1 Tab-Stopp mit Pfeiltasten)
  const mobileCal = container.querySelector('#hm-mobile-cal');
  if (mobileCal) {
    const dailyMap = new Map();
    for (const d of (activity?.daily || [])) dailyMap.set(d.date, d);
    const todayStr = todayIso();
    const now = new Date();
    const parsedYear = year && year !== 'all' ? Number(year) : null;
    let calYear = parsedYear && parsedYear >= 1900 && parsedYear <= 2200 ? parsedYear : now.getFullYear();
    let calMonth = (parsedYear && parsedYear !== now.getFullYear()) ? 11 : now.getMonth();

    const renderMonthCal = () => {
      const first = new Date(calYear, calMonth, 1, 12, 0, 0);
      const daysInMonth = new Date(calYear, calMonth + 1, 0).getDate();
      const leadEmpty = (first.getDay() + 6) % 7;
      const monthLabel = `${MONTHS_DE[calMonth]} ${calYear}`;
      const dayButtons = [];
      for (let i = 0; i < leadEmpty; i += 1) {
        dayButtons.push(html`<span class="hm-cal-day hm-cal-day--pad" aria-hidden="true"></span>`);
      }
      for (let d = 1; d <= daysInMonth; d += 1) {
        const mStr = String(calMonth + 1).padStart(2, '0');
        const dStr = String(d).padStart(2, '0');
        const iso = `${calYear}-${mStr}-${dStr}`;
        const info = dailyMap.get(iso);
        const lvl = info ? Math.min(4, Math.max(0, info.level || 0)) : 0;
        const tip = info
          ? `${fmtDateDe(iso)}: ${fmtInt(info.pages)} Seiten${info.minutes ? `, ${fmtInt(info.minutes)} Min.` : ''}`
          : `${fmtDateDe(iso)}: keine Leseaktivität`;
        const todayCls = iso === todayStr ? ' is-today' : '';
        dayButtons.push(html`<button type="button" class="hm-cal-day hm-cell--${lvl}${todayCls}" tabindex="-1" data-cal-date="${iso}" aria-label="${tip}" title="${tip}">${d}</button>`);
      }

      render(mobileCal, html`
        <div class="hm-cal-head">
          <button type="button" class="btn btn--outline btn--sm" id="hm-cal-prev" aria-label="Vorheriger Monat">‹</button>
          <span class="hm-cal-title">${monthLabel}</span>
          <button type="button" class="btn btn--outline btn--sm" id="hm-cal-next" aria-label="Nächster Monat">›</button>
        </div>
        <div class="hm-cal-weekdays" aria-hidden="true">
          <span>Mo</span><span>Di</span><span>Mi</span><span>Do</span><span>Fr</span><span>Sa</span><span>So</span>
        </div>
        <div class="hm-cal-days" role="grid" aria-label="Lesekalender ${monthLabel}">${dayButtons}</div>
      `);

      mobileCal.querySelector('#hm-cal-prev')?.addEventListener('click', () => {
        calMonth -= 1;
        if (calMonth < 0) { calMonth = 11; calYear -= 1; }
        renderMonthCal();
      });
      mobileCal.querySelector('#hm-cal-next')?.addEventListener('click', () => {
        calMonth += 1;
        if (calMonth > 11) { calMonth = 0; calYear += 1; }
        renderMonthCal();
      });

      const dayBtns = [...mobileCal.querySelectorAll('button[data-cal-date]')];
      if (dayBtns.length) {
        let curIdx = dayBtns.findIndex((b) => b.dataset.calDate === todayStr);
        if (curIdx < 0) curIdx = 0;
        dayBtns[curIdx].tabIndex = 0;

        const moveFocus = (nextIdx, focus = true) => {
          const clamped = Math.max(0, Math.min(dayBtns.length - 1, nextIdx));
          dayBtns[curIdx].tabIndex = -1;
          curIdx = clamped;
          dayBtns[curIdx].tabIndex = 0;
          if (focus) dayBtns[curIdx].focus();
        };

        dayBtns.forEach((btn, idx) => {
          btn.addEventListener('click', () => {
            moveFocus(idx, false);
            openBackdateFor(btn.dataset.calDate);
          });
        });

        mobileCal.querySelector('.hm-cal-days')?.addEventListener('keydown', (e) => {
          let delta = 0;
          if (e.key === 'ArrowRight') delta = 1;
          else if (e.key === 'ArrowLeft') delta = -1;
          else if (e.key === 'ArrowDown') delta = 7;
          else if (e.key === 'ArrowUp') delta = -7;
          else if (e.key === 'Home') { e.preventDefault(); moveFocus(0); return; }
          else if (e.key === 'End') { e.preventDefault(); moveFocus(dayBtns.length - 1); return; }
          else return;
          e.preventDefault();
          moveFocus(curIdx + delta);
        });
      }
    };
    renderMonthCal();
  }
  backdateForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!onLogActivity) return;
    const bookId = container.querySelector('#hm-book')?.value || null;
    const date = dateInput?.value || todayIso();
    const pagesRaw = container.querySelector('#hm-pages')?.value.trim();
    const minsRaw = container.querySelector('#hm-minutes')?.value.trim();
    const pages = pagesRaw ? Number(pagesRaw) : 0;
    const minutes = minsRaw ? Number(minsRaw) : 0;
    if (pages <= 0 && minutes <= 0) return;
    const btn = backdateForm.querySelector('button[type="submit"]');
    if (btn) btn.disabled = true;
    try {
      await onLogActivity({ book_id: bookId, log_date: date, pages_read: pages, minutes_read: minutes });
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  container.querySelector('#btn-copy-wrapped')?.addEventListener('click', async (e) => {
    if (!wrapped?.shareText) return;
    const btn = e.currentTarget;
    try {
      await navigator.clipboard.writeText(wrapped.shareText);
      const prev = btn.textContent;
      btn.textContent = 'Kopiert';
      setTimeout(() => { btn.textContent = prev; }, 1800);
    } catch {
      btn.textContent = 'Kopieren fehlgeschlagen';
    }
  });

  // Enrich author continents via Wikidata on demand
  container.querySelector('#btn-enrich-continents')?.addEventListener('click', async (e) => {
    if (!onEnrichContinents) return;
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = 'Prüfe Wikidata …';
    try {
      await onEnrichContinents();
    } finally {
      btn.disabled = false;
    }
  });
}
