// Statistik: Kennzahlen, Lesetage und Monate zuerst, danach Ziele, Leseprofil und Ranglisten zum Aufklappen.

import { html, render } from '/kit/js/dom.js';
import { openModal } from './ui.js';
import { mountTierlist } from './tierlist.js';
import { mountGoalList } from './goal-list.js';
import { MONTHS_DE, barsHtml, booksText, fmtDateDe, fmtDec, fmtInt, renderBarChartSvg, todayIso } from './stats-format.js';
import { foldHtml, isPhone, readFolds, wireFolds } from './fold.js';
import { buildWrappedData, renderBacklogSection, renderGoalSection, renderHeatmapSection, renderReadingDnaSection, renderWrappedSection } from './stats-sections.js';

const FOLD_KEY = 'bib_stats_closed';
// Ohne gemerkte Wahl: am Handy alles zu, sonst nur die Ranglisten.
const LISTS = ['genres', 'bewertungen', 'autoren', 'rekorde', 'beendet'];
const ALL = ['lesejahr', 'ziele', 'leseprofil', 'ungelesen', ...LISTS];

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

  const goalYear = year && year !== 'all' ? Number(year) : new Date().getFullYear();
  const closed = readFolds(FOLD_KEY, isPhone() ? ALL : LISTS);
  const record = (label, item, text) => html`
    <div class="meta-cell">
      <span class="meta-label">${label}</span>
      ${item ? html`<a href="#/book/${item.id}"><strong>${item.title}</strong></a><span class="meta-label">${text}</span>` : html`<strong>–</strong>`}
    </div>`;
  const bookBars = (list) => barsHtml(list.map((x) => ({
    name: x.name,
    text: `${booksText(x.books)}, ${fmtInt(x.pages)} Seiten${x.avg_rating ? `, ${fmtDec(x.avg_rating, 1)} ★` : ''}`,
    value: x.books,
  })));
  const ratedCount = data.ratings.reduce((sum, r) => sum + r.count, 0);

  // Zuerst, was man täglich ansieht. Ranglisten und Details liegen darunter in aufklappbaren Bereichen.
  const folds = [
    { id: 'lesejahr', ...renderWrappedSection(wrapped) },
    { id: 'ziele', ...renderGoalSection(data, year) },
    { id: 'leseprofil', ...renderReadingDnaSection(data.reading_dna) },
    { id: 'ungelesen', ...renderBacklogSection(data.backlog, t) },
    {
      id: 'genres',
      title: 'Genres',
      meta: data.genres.length ? `${data.genres.length} ${data.genres.length === 1 ? 'Genre' : 'Genres'}` : 'Noch keine',
      body: data.genres.length ? bookBars(data.genres) : html`<p class="body-copy">Noch keine gelesenen Bücher mit Genre vorhanden. Markiere Bücher als „Gelesen“ und hinterlege Genres.</p>`,
    },
    {
      id: 'bewertungen',
      title: 'Bewertungen',
      meta: ratedCount ? `${booksText(ratedCount)} bewertet` : 'Noch keine',
      body: barsHtml([...data.ratings].reverse().map((r) => ({ name: `${fmtDec(r.stars, 1)} ★`, text: fmtInt(r.count), value: r.count })), { tone: 'yellow' }),
    },
    {
      id: 'autoren',
      title: 'Autoren',
      meta: data.authors.length ? `Die ${data.authors.length} meistgelesenen` : 'Noch keine',
      body: data.authors.length ? bookBars(data.authors) : html`<p class="body-copy">Noch keine gelesenen Bücher in diesem Zeitraum. Markiere ein Buch als „Gelesen“ oder wähle „Alle Jahre“.</p>`,
    },
    {
      id: 'rekorde',
      title: 'Rekorde',
      meta: 'Längstes, kürzestes und schnellstes Buch',
      body: html`
        <div class="meta-strip">
          ${record('Längstes Buch', t.longest_book, `${fmtInt(t.longest_book?.value)} Seiten`)}
          ${record('Kürzestes Buch', t.shortest_book, `${fmtInt(t.shortest_book?.value)} Seiten`)}
          ${record('Am schnellsten gelesen', t.fastest_read, `${fmtInt(t.fastest_read?.value)} ${t.fastest_read?.value === 1 ? 'Tag' : 'Tage'}`)}
        </div>`,
    },
    {
      id: 'beendet',
      title: 'Zuletzt gelesen',
      meta: booksText(data.recent_finished.length),
      body: data.recent_finished.length ? html`
        <div class="recent-table-wrap">
          <table class="recent-table">
            <thead><tr><th>Titel</th><th>Autor</th><th>Begonnen</th><th>Beendet</th><th>Seiten</th><th>Bewertung</th></tr></thead>
            <tbody>
              ${data.recent_finished.map((b) => html`
                <tr>
                  <td data-label="Titel"><a href="#/book/${b.id}">${b.title}</a></td>
                  <td data-label="Autor">${(b.authors || []).join(', ') || '–'}</td>
                  <td data-label="Begonnen">${fmtDateDe(b.started_at)}</td>
                  <td data-label="Beendet">${fmtDateDe(b.finished_at)}</td>
                  <td data-label="Seiten">${b.page_count ? fmtInt(b.page_count) : '–'}</td>
                  <td data-label="Bewertung">${b.rating ? `${fmtDec(b.rating / 2, 1)} ★` : '–'}</td>
                </tr>
              `)}
            </tbody>
          </table>
        </div>` : html`<p class="body-copy">Markiere ein Buch als „Gelesen“, damit es in der Statistik auftaucht.</p>`,
    },
  ].filter((f) => f.title);

  render(container, html`
    <div class="page-head">
      <div>
        <h1 class="section-title">Statistik</h1>
      </div>
      <div class="page-head-meta">
        <label class="meta-label" for="stats-year">Jahr</label>
        <select id="stats-year" class="select">${yearsOptions}</select>
        <button type="button" class="btn btn--outline btn--sm" id="btn-year-review" title="Jahresrückblick als Bilderserie zum Durchblättern">Jahresrückblick</button>
      </div>
    </div>

    <section class="kpi-grid" aria-label="Kennzahlen">
      <div class="kpi-card kpi-card--red">
        <span class="meta-label">Gelesen (${year && year !== 'all' ? year : 'Gesamt'})</span>
        <span class="kpi-value">${fmtInt(t.period_books_read)}</span>
        <span class="kpi-sub">${fmtInt(t.read_books)} insgesamt</span>
      </div>
      <div class="kpi-card kpi-card--blue">
        <span class="meta-label">Gelesene Seiten</span>
        <span class="kpi-value">${fmtInt(t.period_pages_read)}</span>
        <span class="kpi-sub">Ø ${t.avg_pages_per_book ? fmtInt(t.avg_pages_per_book) : '–'} je Buch</span>
      </div>
      <div class="kpi-card kpi-card--yellow">
        <span class="meta-label">Ø Bewertung</span>
        <span class="kpi-value">${t.avg_rating ? html`${fmtDec(t.avg_rating, 2)}&nbsp;★` : '–'}</span>
        <span class="kpi-sub">von 5 Sternen</span>
      </div>
      <div class="kpi-card">
        <span class="meta-label">Autoren</span>
        <span class="kpi-value">${fmtInt(t.distinct_authors_read || 0)}</span>
        <span class="kpi-sub">in ${fmtInt(t.distinct_genres_read || 0)} Genres</span>
      </div>
    </section>

    ${renderHeatmapSection(activity, books, year)}

    <section class="charts-grid" aria-label="Bücher und Seiten pro Monat">
      <article class="panel">
        <div class="panel-head">
          <h2 class="panel-title">Bücher pro Monat</h2>
          <span class="meta-label">${booksText(t.period_books_read)}</span>
        </div>
        ${renderBarChartSvg(data.monthly, 'books', 'Bücher')}
      </article>
      <article class="panel">
        <div class="panel-head">
          <h2 class="panel-title">Seiten pro Monat</h2>
          <div class="seg-group" role="group" aria-label="Seiten zuordnen">
            <button type="button" data-mode="finished" aria-pressed="${mode === 'finished'}" title="Alle Seiten zählen im Monat, in dem du das Buch beendet hast">Am Ende</button>
            <button type="button" data-mode="spread" aria-pressed="${mode === 'spread'}" title="Seiten anteilig auf die Lesetage verteilen">Verteilt</button>
          </div>
        </div>
        ${renderBarChartSvg(data.monthly, 'pages', 'Seiten')}
      </article>
    </section>

    ${folds.map((f) => foldHtml(f, closed))}

    <div class="stats-foot">
      <button type="button" class="btn btn--outline btn--sm" id="btn-export-png" title="Lesestatistik als PNG-Bild speichern oder teilen">Als PNG</button>
    </div>
  `);
  wireFolds(container, FOLD_KEY, closed);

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
