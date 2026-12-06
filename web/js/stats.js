// Statistics view: yearly reading goals (Tome-inspired), KPIs, monthly SVG bar charts, genres, ratings, authors.

const MONTHS_DE = ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'];

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

function fmtInt(n) {
  return new Intl.NumberFormat('de-DE').format(Math.round(n || 0));
}

function fmtDec(n, digits = 1) {
  if (n === null || n === undefined) return '–';
  return new Intl.NumberFormat('de-DE', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(n);
}

function monthShort(ym, multiYear) {
  const [y, m] = ym.split('-');
  const label = MONTHS_DE[Number(m) - 1] || m;
  return multiYear ? `${label} ${y.slice(2)}` : label;
}

function renderBarChartSvg(points, valueKey, accentClass, unitLabel) {
  if (!points.length) {
    return '<p class="body-copy">Noch keine gelesenen Bücher mit Abschlussdatum in diesem Zeitraum.</p>';
  }
  const multiYear = new Set(points.map((p) => p.month.slice(0, 4))).size > 1;
  const maxVal = Math.max(1, ...points.map((p) => p[valueKey] || 0));
  const width = Math.max(560, points.length * 46);
  const height = 210;
  const padTop = 26;
  const padBottom = 30;
  const plotH = height - padTop - padBottom;
  const step = width / points.length;
  const barW = Math.max(14, Math.min(34, step * 0.62));

  const gridLines = [0, 0.5, 1].map((frac) => {
    const y = padTop + plotH * (1 - frac);
    return `<line class="chart-gridline" x1="0" y1="${y.toFixed(1)}" x2="${width}" y2="${y.toFixed(1)}" />`;
  }).join('');

  const bars = points.map((p, i) => {
    const val = p[valueKey] || 0;
    const h = val > 0 ? Math.max(4, (val / maxVal) * plotH) : 0;
    const x = i * step + (step - barW) / 2;
    const y = padTop + plotH - h;
    const cx = x + barW / 2;
    const label = monthShort(p.month, multiYear);
    return `
      <g>
        <title>${esc(p.month)}: ${fmtInt(val)} ${esc(unitLabel)}</title>
        <rect class="chart-bar ${accentClass}" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="2" />
        ${val > 0 ? `<text class="chart-val" x="${cx.toFixed(1)}" y="${(y - 6).toFixed(1)}" text-anchor="middle">${fmtInt(val)}</text>` : ''}
        <text class="chart-label" x="${cx.toFixed(1)}" y="${(height - 8).toFixed(1)}" text-anchor="middle">${esc(label)}</text>
      </g>`;
  }).join('');

  return `
    <div style="overflow-x:auto;">
      <svg class="chart-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(unitLabel)} pro Monat">
        ${gridLines}
        ${bars}
      </svg>
    </div>`;
}

function renderGoalSection(data, selectedYear) {
  const nowYear = new Date().getFullYear();
  const goalYear = selectedYear && selectedYear !== 'all' ? Number(selectedYear) : nowYear;
  const g = data.goal;
  const readInYear = selectedYear && selectedYear !== 'all' ? data.totals.period_books_read : data.totals.read_books;
  const pagesInYear = selectedYear && selectedYear !== 'all' ? data.totals.period_pages_read : data.totals.all_time_pages_read;

  const yearFrac = goalYear === nowYear
    ? Math.max(0.02, (Date.now() - new Date(nowYear, 0, 1).getTime()) / (365.25 * 86400000))
    : 1;

  const paceText = (current, target, unit) => {
    if (!target || goalYear !== nowYear) return '';
    const expected = target * yearFrac;
    const diff = Math.round(current - expected);
    if (diff > 0) return ` · ${fmtInt(diff)} ${unit} voraus`;
    if (diff < 0) return ` · ${fmtInt(Math.abs(diff))} ${unit} hinter Schnitt`;
    return ' · genau im Plan';
  };

  return `
    <section class="panel" style="margin-bottom:24px;" aria-label="Jahres-Leseziel">
      <div class="panel-head">
        <div>
          <h2 class="shelf-title">Leseziel ${goalYear}</h2>
          <span class="meta-label">${g && (g.target_books || g.target_pages) ? 'Aktiver Fortschritt' : 'Noch kein Ziel festgelegt'}</span>
        </div>
        <button type="button" class="btn btn--outline btn--sm" id="btn-edit-goal">Ziel bearbeiten</button>
      </div>
      ${g && (g.target_books || g.target_pages) ? `
        <div class="charts-grid" style="margin-bottom:0;">
          ${g.target_books ? `
            <div class="bar-item">
              <div class="bar-item-head">
                <strong>Bücherziel: ${fmtInt(readInYear)} / ${fmtInt(g.target_books)}</strong>
                <span class="meta-label">${Math.min(100, Math.round((readInYear / g.target_books) * 100))}%${paceText(readInYear, g.target_books, 'Bücher')}</span>
              </div>
              <div class="bar-track"><div class="bar-fill bar-fill--red" style="width:${Math.min(100, (readInYear / g.target_books) * 100).toFixed(1)}%"></div></div>
            </div>
          ` : ''}
          ${g.target_pages ? `
            <div class="bar-item">
              <div class="bar-item-head">
                <strong>Seitenziel: ${fmtInt(pagesInYear)} / ${fmtInt(g.target_pages)}</strong>
                <span class="meta-label">${Math.min(100, Math.round((pagesInYear / g.target_pages) * 100))}%${paceText(pagesInYear, g.target_pages, 'Seiten')}</span>
              </div>
              <div class="bar-track"><div class="bar-fill bar-fill--blue" style="width:${Math.min(100, (pagesInYear / g.target_pages) * 100).toFixed(1)}%"></div></div>
            </div>
          ` : ''}
        </div>
      ` : '<p class="body-copy">Setze dir ein Bücher- oder Seitenziel für das Jahr, um deinen Lesefortschritt und das Tempo im Blick zu behalten.</p>'}
    </section>
  `;
}

export function renderStatsView(container, data, { year, mode, onFilterChange, onEditGoal }) {
  const t = data.totals;
  const yearsOptions = [
    `<option value="all" ${!year || year === 'all' ? 'selected' : ''}>Alle Jahre</option>`,
    ...data.available_years.map((y) => `<option value="${y}" ${String(year) === String(y) ? 'selected' : ''}>${y}</option>`),
  ].join('');

  const maxGenreBooks = Math.max(1, ...data.genres.map((g) => g.books));
  const maxRatingCount = Math.max(1, ...data.ratings.map((r) => r.count));
  const maxAuthorBooks = Math.max(1, ...data.authors.map((a) => a.books));
  const periodLabel = year && year !== 'all' ? `Zeitraum ${year}` : 'Gesamter Zeitraum';
  const goalYear = year && year !== 'all' ? Number(year) : new Date().getFullYear();

  container.innerHTML = `
    <div class="page-head">
      <div>
        <p class="meta-label">Auswertung · ${esc(periodLabel)}</p>
        <h1 class="section-title">LESESTATISTIK</h1>
      </div>
      <div class="page-head-meta">
        <label class="meta-label" for="stats-year">Jahr</label>
        <select id="stats-year" class="select">${yearsOptions}</select>
        <div class="seg-group" role="group" aria-label="Seiten-Zuordnung">
          <button type="button" data-mode="finished" aria-pressed="${mode === 'finished'}">Abschlussmonat</button>
          <button type="button" data-mode="spread" aria-pressed="${mode === 'spread'}">Anteilig / Tag</button>
        </div>
      </div>
    </div>

    ${renderGoalSection(data, year)}

    <section class="kpi-grid" aria-label="Kennzahlen">
      <div class="kpi-card kpi-card--red">
        <span class="meta-label">Gelesen (${year && year !== 'all' ? esc(year) : 'Gesamt'})</span>
        <span class="kpi-value">${fmtInt(t.period_books_read)}</span>
        <span class="kpi-sub">Gesamt gelesen: ${fmtInt(t.read_books)} · Aktiv: ${fmtInt(t.reading_books)}</span>
      </div>
      <div class="kpi-card kpi-card--blue">
        <span class="meta-label">Gelesene Seiten</span>
        <span class="kpi-value">${fmtInt(t.period_pages_read)}</span>
        <span class="kpi-sub">Ø ${t.avg_pages_per_book ? fmtInt(t.avg_pages_per_book) : '–'} Seiten / Buch · Alle Jahre: ${fmtInt(t.all_time_pages_read)}</span>
      </div>
      <div class="kpi-card kpi-card--yellow">
        <span class="meta-label">Ø Bewertung</span>
        <span class="kpi-value">${t.avg_rating ? fmtDec(t.avg_rating, 2) + ' ★' : '–'}</span>
        <span class="kpi-sub">Skala 1,0 bis 5,0 in 0,5-Schritten</span>
      </div>
      <div class="kpi-card">
        <span class="meta-label">Lesetempo</span>
        <span class="kpi-value">${t.pages_per_day ? fmtDec(t.pages_per_day, 1) : '–'}</span>
        <span class="kpi-sub">Seiten / Tag · Ø ${t.avg_days_per_book ? fmtDec(t.avg_days_per_book, 1) + ' Tage' : '–'} pro Buch</span>
      </div>
      <div class="kpi-card">
        <span class="meta-label">Bibliotheksbestand</span>
        <span class="kpi-value">${fmtInt(t.total_books)}</span>
        <span class="kpi-sub">${fmtInt(t.books_with_files)} mit Datei · ${fmtInt(t.books_without_files)} ohne Datei · ${fmtInt(t.unread_books)} ungelesen${t.abandoned_books ? ` · ${fmtInt(t.abandoned_books)} abgebrochen` : ''}</span>
      </div>
    </section>

    <section class="charts-grid" aria-label="Monatsdiagramme">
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
        ${data.genres.length ? `
          <div class="bar-list">
            ${data.genres.map((g) => `
              <div class="bar-item">
                <div class="bar-item-head">
                  <strong>${esc(g.name)}</strong>
                  <span class="meta-label">${fmtInt(g.books)} ${g.books === 1 ? 'Buch' : 'Bücher'} · ${fmtInt(g.pages)} S.${g.avg_rating ? ` · ${fmtDec(g.avg_rating, 1)} ★` : ''}</span>
                </div>
                <div class="bar-track"><div class="bar-fill bar-fill--blue" style="width:${(g.books / maxGenreBooks * 100).toFixed(1)}%"></div></div>
              </div>
            `).join('')}
          </div>
        ` : '<p class="body-copy">Noch keine gelesenen Bücher mit Genre vorhanden.</p>'}
      </article>

      <article class="panel">
        <div class="panel-head">
          <h2 class="shelf-title">Bewertungen</h2>
          <span class="meta-label">1,0 – 5,0 Sterne</span>
        </div>
        <div class="bar-list">
          ${[...data.ratings].reverse().map((r) => `
            <div class="bar-item">
              <div class="bar-item-head">
                <strong>${fmtDec(r.stars, 1)} ★</strong>
                <span class="meta-label">${fmtInt(r.count)}</span>
              </div>
              <div class="bar-track"><div class="bar-fill bar-fill--yellow" style="width:${(r.count / maxRatingCount * 100).toFixed(1)}%"></div></div>
            </div>
          `).join('')}
        </div>
      </article>
    </section>

    <section class="charts-grid" aria-label="Autoren und Rekorde">
      <article class="panel">
        <div class="panel-head">
          <h2 class="shelf-title">Meistgelesene Autoren</h2>
          <span class="meta-label">Top ${data.authors.length}</span>
        </div>
        ${data.authors.length ? `
          <div class="bar-list">
            ${data.authors.map((a) => `
              <div class="bar-item">
                <div class="bar-item-head">
                  <strong>${esc(a.name)}</strong>
                  <span class="meta-label">${fmtInt(a.books)} ${a.books === 1 ? 'Buch' : 'Bücher'} · ${fmtInt(a.pages)} S.${a.avg_rating ? ` · ${fmtDec(a.avg_rating, 1)} ★` : ''}</span>
                </div>
                <div class="bar-track"><div class="bar-fill bar-fill--red" style="width:${(a.books / maxAuthorBooks * 100).toFixed(1)}%"></div></div>
              </div>
            `).join('')}
          </div>
        ` : '<p class="body-copy">Noch keine gelesenen Bücher.</p>'}
      </article>

      <article class="panel">
        <div class="panel-head">
          <h2 class="shelf-title">Eckdaten &amp; Rekorde</h2>
          <span class="meta-label">${esc(periodLabel)}</span>
        </div>
        <div class="meta-strip">
          <div class="meta-cell">
            <span class="meta-label">Längstes Buch</span>
            ${t.longest_book ? `<a href="#/book/${esc(t.longest_book.id)}"><strong>${esc(t.longest_book.title)}</strong></a><span class="meta-label">${fmtInt(t.longest_book.value)} Seiten</span>` : '<strong>–</strong>'}
          </div>
          <div class="meta-cell">
            <span class="meta-label">Kürzestes Buch</span>
            ${t.shortest_book ? `<a href="#/book/${esc(t.shortest_book.id)}"><strong>${esc(t.shortest_book.title)}</strong></a><span class="meta-label">${fmtInt(t.shortest_book.value)} Seiten</span>` : '<strong>–</strong>'}
          </div>
          <div class="meta-cell">
            <span class="meta-label">Schnellste Lektüre</span>
            ${t.fastest_read ? `<a href="#/book/${esc(t.fastest_read.id)}"><strong>${esc(t.fastest_read.title)}</strong></a><span class="meta-label">${fmtInt(t.fastest_read.value)} ${t.fastest_read.value === 1 ? 'Tag' : 'Tage'}</span>` : '<strong>–</strong>'}
          </div>
        </div>
      </article>
    </section>

    <section class="panel" aria-label="Zuletzt beendet">
      <div class="panel-head">
        <h2 class="shelf-title">Zuletzt gelesene Bücher</h2>
        <span class="meta-label">${data.recent_finished.length} Einträge</span>
      </div>
      ${data.recent_finished.length ? `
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
              ${data.recent_finished.map((b) => `
                <tr>
                  <td data-label="Titel"><a href="#/book/${esc(b.id)}">${esc(b.title)}</a></td>
                  <td data-label="Autor">${esc((b.authors || []).join(', ') || '–')}</td>
                  <td data-label="Begonnen">${esc(b.started_at || '–')}</td>
                  <td data-label="Beendet">${esc(b.finished_at || '–')}</td>
                  <td data-label="Seiten">${b.page_count ? fmtInt(b.page_count) : '–'}</td>
                  <td data-label="Bewertung">${b.rating ? fmtDec(b.rating / 2, 1) + ' ★' : '–'}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      ` : '<p class="body-copy">Markiere ein Buch als „Gelesen“, damit es in der Statistik auftaucht.</p>'}
    </section>
  `;

  container.querySelector('#stats-year').addEventListener('change', (e) => {
    onFilterChange({ year: e.target.value, mode });
  });
  container.querySelectorAll('[data-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      onFilterChange({ year, mode: btn.dataset.mode });
    });
  });
  container.querySelector('#btn-edit-goal')?.addEventListener('click', () => {
    if (onEditGoal) onEditGoal(goalYear, data.goal);
  });
}
