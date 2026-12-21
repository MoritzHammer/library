// Statistics view: GitHub-style Reading Heatmap & Streaks, Multi-Target Reading Goals,
// Reading DNA (Leseprofil), KPIs, monthly SVG bar charts, genres, ratings, authors & speeds.

import { goalProgress } from './goals.js';
import { formatDate } from './dates.js';
import { esc, openModal } from './ui.js';
import { mountTierlist } from './tierlist.js';
import { goalListHtml, mountGoalList } from './goal-list.js';

const MONTHS_DE = ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'];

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

function fmtDateDe(iso) {
  if (!iso || typeof iso !== 'string') return '–';
  return formatDate(iso, '–');
}

function todayIso() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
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

// ─── 3.1 GITHUB-STYLE READING HEATMAP & STREAKS (RETROACTIVE & PAST-YEAR COMPATIBLE) ───
function renderHeatmapSection(activity, books, selectedYear) {
  const dailyMap = new Map();
  for (const d of (activity?.daily || [])) {
    dailyMap.set(d.date, d);
  }

  const parsedYear = selectedYear && selectedYear !== 'all' ? Number(selectedYear) : null;
  let start;
  let end;
  let rangeSubtitle;
  if (parsedYear && parsedYear >= 1900 && parsedYear <= 2200) {
    start = new Date(parsedYear, 0, 1, 12, 0, 0);
    end = new Date(parsedYear, 11, 31, 12, 0, 0);
    rangeSubtitle = `Jahr ${parsedYear}, aus KOReader, Lesezeiträumen und eigenen Einträgen`;
  } else {
    end = new Date();
    end.setHours(12, 0, 0, 0);
    start = new Date(end);
    start.setDate(start.getDate() - 364);
    rangeSubtitle = 'Letzte 12 Monate, aus KOReader, Lesezeiträumen und eigenen Einträgen';
  }

  // Rewind grid start to Monday (Mon=0..Sun=6) while remembering exact range start
  const rangeStart = new Date(start);
  const startMonOffset = (start.getDay() + 6) % 7;
  start.setDate(start.getDate() - startMonOffset);

  const cells = [];
  const monthLabels = [];
  let lastMonth = -1;
  let colIdx = 0;
  let cellCount = 0;
  const cursor = new Date(start);

  while (cursor <= end || (cursor.getDay() + 6) % 7 !== 0) {
    const dow = (cursor.getDay() + 6) % 7;
    if (dow === 0) {
      const m = cursor.getMonth();
      if (m !== lastMonth && cursor >= rangeStart && cursor <= end) {
        monthLabels.push({ col: colIdx, label: MONTHS_DE[m] });
        lastMonth = m;
      } else if (colIdx === 0 && parsedYear) {
        monthLabels.push({ col: 0, label: MONTHS_DE[0] });
        lastMonth = 0;
      }
      colIdx += 1;
    }

    if (cursor < rangeStart || cursor > end) {
      cells.push('<span class="hm-cell hm-cell--empty" aria-hidden="true"></span>');
    } else {
      const y = cursor.getFullYear();
      const m = String(cursor.getMonth() + 1).padStart(2, '0');
      const day = String(cursor.getDate()).padStart(2, '0');
      const iso = `${y}-${m}-${day}`;
      const info = dailyMap.get(iso);
      const lvl = info ? Math.min(4, Math.max(0, info.level || 0)) : 0;
      const tip = info
        ? `${fmtDateDe(iso)}: ${fmtInt(info.pages)} Seiten${info.minutes ? `, ${fmtInt(info.minutes)} Min.` : ''}${info.estimated ? ' (aus Lesezeitraum)' : ''}`
        : `${fmtDateDe(iso)}: keine Leseaktivität`;
      cells.push(`<button type="button" class="hm-cell hm-cell--${lvl}" style="padding:0;" tabindex="-1" title="${esc(tip)}" aria-label="${esc(tip)}" data-hm-date="${esc(iso)}" data-hm-idx="${cellCount}"></button>`);
      cellCount += 1;
    }
    cursor.setDate(cursor.getDate() + 1);
  }

  const totalCols = Math.ceil(cells.length / 7);
  const monthCells = Array.from({ length: totalCols }, (_, i) => {
    const found = monthLabels.find((ml) => ml.col === i);
    return `<span>${found ? esc(found.label) : ''}</span>`;
  }).join('');

  const curStreak = activity?.current_streak || 0;
  const maxStreak = activity?.longest_streak || 0;
  const totalDays = activity?.total_reading_days || 0;
  const speeds = activity?.book_speeds || [];

  const selectableBooks = [...(books || [])]
    .sort((a, b) => {
      const score = (x) => (x.status === 'reading' ? 0 : x.status === 'unread' ? 1 : 2);
      return score(a) - score(b) || a.title.localeCompare(b.title, 'de');
    });

  return `
    <section class="panel" style="margin-bottom:24px;" aria-label="Lesetage-Heatmap und Streaks">
      <div class="panel-head">
        <div>
          <h2 class="shelf-title">Lesetage &amp; Streaks</h2>
          <span class="meta-label">${esc(rangeSubtitle)}</span>
        </div>
        <div class="hm-streak-pills">
          <span class="hm-pill ${curStreak > 0 ? 'hm-pill--hot' : ''}">Serie <strong>${fmtInt(curStreak)} T.</strong></span>
          <span class="hm-pill">Rekord <strong>${fmtInt(maxStreak)} T.</strong></span>
          <span class="hm-pill">Aktiv <strong>${fmtInt(totalDays)} T.</strong></span>
          <button type="button" class="btn btn--outline btn--sm" id="btn-toggle-backdate" title="Lesetag manuell oder rückwirkend eintragen">+ Lesetag nachtragen</button>
        </div>
      </div>

      <form id="hm-backdate-form" hidden style="display:flex;flex-wrap:wrap;gap:10px;align-items:flex-end;margin-bottom:14px;padding:12px;border:1px solid var(--line);border-radius:var(--radius-sm);background:var(--paper-2);">
        <div class="field" style="flex:1 1 200px;">
          <label for="hm-book">Buch (optional)</label>
          <select id="hm-book" class="select">
            <option value="">Allgemein / Analoges Buch</option>
            ${selectableBooks.map((b) => `<option value="${esc(b.id)}">${esc(b.title)}</option>`).join('')}
          </select>
        </div>
        <div class="field" style="flex:0 0 140px;">
          <label for="hm-date">Datum</label>
          <input type="date" id="hm-date" class="input" value="${todayIso()}" required />
        </div>
        <div class="field" style="flex:0 0 100px;">
          <label for="hm-pages">Seiten</label>
          <input type="number" id="hm-pages" class="input" min="0" max="5000" placeholder="30" />
        </div>
        <div class="field" style="flex:0 0 100px;">
          <label for="hm-minutes">Minuten</label>
          <input type="number" id="hm-minutes" class="input" min="0" max="1440" placeholder="45" />
        </div>
        <button type="submit" class="btn btn--primary btn--sm" title="Lesetag speichern">Speichern</button>
      </form>

      <div class="hm-mobile-calendar" id="hm-mobile-cal" aria-label="Monatskalender der Lesetage"></div>

      <div class="heatmap-scroll">
        <div class="heatmap-inner">
          <div class="heatmap-months" aria-hidden="true">${monthCells}</div>
          <div class="heatmap-days-axis" aria-hidden="true">
            <span>Mo</span><span></span><span>Mi</span><span></span><span>Fr</span><span></span><span>So</span>
          </div>
          <div class="heatmap-grid" id="hm-year-grid" role="grid" aria-label="Aktivitäts-Heatmap (Pfeiltasten zum Wechseln)">
            ${cells.join('')}
          </div>
        </div>
      </div>

      <div class="hm-legend">
        <span class="meta-label">Klicke auf einen Tag zum Nachtragen (auch rückwirkend)</span>
        <span class="hm-legend-scale">
          Weniger
          <span class="hm-cell hm-cell--0"></span>
          <span class="hm-cell hm-cell--1"></span>
          <span class="hm-cell hm-cell--2"></span>
          <span class="hm-cell hm-cell--3"></span>
          <span class="hm-cell hm-cell--4"></span>
          Mehr
        </span>
      </div>

      ${speeds.length ? `
        <details style="margin-top:14px;">
          <summary class="meta-label" style="cursor:pointer;font-weight:700;">Lesedauer &amp; Tempo pro Buch (${speeds.length})</summary>
          <div class="recent-table-wrap" style="margin-top:10px;">
            <table class="recent-table">
              <thead>
                <tr>
                  <th>Buch</th>
                  <th>Zeitraum</th>
                  <th>Lesetage</th>
                  <th>Seiten</th>
                  <th>Minuten</th>
                  <th>Tempo</th>
                </tr>
              </thead>
              <tbody>
                ${speeds.slice(0, 15).map((s) => `
                  <tr>
                    <td data-label="Buch"><a href="#/book/${esc(s.book_id)}">${esc(s.title)}</a></td>
                    <td data-label="Zeitraum">${fmtDateDe(s.first_date)} – ${fmtDateDe(s.last_date)}</td>
                    <td data-label="Lesetage">${fmtInt(s.days_active)}</td>
                    <td data-label="Seiten">${s.total_pages ? fmtInt(s.total_pages) : '–'}</td>
                    <td data-label="Minuten">${s.total_minutes ? fmtInt(s.total_minutes) : '–'}</td>
                    <td data-label="Tempo">${s.pages_per_hour ? `${fmtDec(s.pages_per_hour, 1)} S./Std.` : (s.pages_per_day ? `${fmtDec(s.pages_per_day, 1)} S./Tag` : '–')}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        </details>
      ` : ''}
    </section>
  `;
}

// ─── 3.2 MULTI-TARGET READING GOALS ───
function renderGoalSection(data, selectedYear) {
  const nowYear = new Date().getFullYear();
  const progress = goalProgress(data, selectedYear && selectedYear !== 'all' ? Number(selectedYear) : nowYear);
  const goalYear = progress.year;
  const g = data.goal;
  const p = data.goal_progress || {};
  const t = data.totals;
  const readInYear = progress.booksRead;
  const pagesInYear = progress.pagesRead;

  const yearFrac = goalYear === nowYear
    ? Math.max(0.02, (Date.now() - new Date(nowYear, 0, 1).getTime()) / (365.25 * 86400000))
    : 1;

  const paceText = (current, target, unit) => {
    if (!target || goalYear !== nowYear) return '';
    const expected = target * yearFrac;
    const diff = Math.round(current - expected);
    if (diff > 0) return `, ${fmtInt(diff)} ${unit} voraus`;
    if (diff < 0) return `, ${fmtInt(Math.abs(diff))} ${unit} hinter Schnitt`;
    return ', genau im Plan';
  };

  const goals = [];
  if (g?.target_books) {
    goals.push({
      label: 'Bücher',
      current: readInYear,
      target: g.target_books,
      cls: 'bar-fill--red',
      extra: paceText(readInYear, g.target_books, 'Bücher'),
    });
  }
  if (g?.target_pages) {
    goals.push({
      label: 'Seiten',
      current: pagesInYear,
      target: g.target_pages,
      cls: 'bar-fill--blue',
      extra: paceText(pagesInYear, g.target_pages, 'Seiten'),
    });
  }
  if (g?.target_pages_per_day) {
    goals.push({
      label: 'Seiten / Tag (heute)',
      current: p.pages_today || 0,
      target: g.target_pages_per_day,
      cls: 'bar-fill--yellow',
      extra: '',
    });
  }
  if (g?.target_pages_per_month) {
    goals.push({
      label: 'Seiten / Monat',
      current: p.pages_this_month || 0,
      target: g.target_pages_per_month,
      cls: 'bar-fill--blue',
      extra: '',
    });
  }
  if (g?.target_streak) {
    goals.push({
      label: 'Lesestreak (Tage)',
      current: p.current_streak || 0,
      target: g.target_streak,
      cls: 'bar-fill--red',
      extra: `, Rekord ${p.max_streak || 0} Tage`,
    });
  }
  if (g?.target_series) {
    goals.push({
      label: 'Serien beendet',
      current: p.series_completed || 0,
      target: g.target_series,
      cls: 'bar-fill--yellow',
      extra: '',
    });
  }
  if (g?.target_backlog) {
    goals.push({
      label: 'Backlog abgearbeitet',
      current: p.backlog_cleared || 0,
      target: g.target_backlog,
      cls: 'bar-fill--blue',
      extra: '',
    });
  }
  if (g?.target_high_rated) {
    goals.push({
      label: 'Bücher > 4 Sterne',
      current: p.high_rated_read || 0,
      target: g.target_high_rated,
      cls: 'bar-fill--red',
      extra: '',
    });
  }
  if (g?.target_authors) {
    goals.push({
      label: 'Autoren',
      current: t.distinct_authors_read || 0,
      target: g.target_authors,
      cls: 'bar-fill--yellow',
      extra: '',
    });
  }
  if (g?.target_genres) {
    goals.push({
      label: 'Genres',
      current: t.distinct_genres_read || 0,
      target: g.target_genres,
      cls: 'bar-fill--blue',
      extra: '',
    });
  }
  if (g?.target_continents) {
    goals.push({
      label: 'Kontinente',
      current: t.distinct_continents_read || 0,
      target: g.target_continents,
      cls: 'bar-fill--red',
      extra: '',
    });
  }

  const continents = data.continents || [];
  const uncached = data.uncached_authors || 0;

  return `
    <section class="panel" style="margin-bottom:24px;" aria-label="Jahres-Leseziele">
      <div class="panel-head">
        <div>
          <h2 class="shelf-title">Leseziele ${goalYear}</h2>
          <span class="meta-label">${goals.length ? `${goals.length} aktive Ziele` : 'Bücher, Seiten, Tag/Monat, Streak, Serien, Backlog, >4★, Vielfalt'}</span>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          ${uncached > 0 ? `<button type="button" class="btn btn--outline btn--sm" id="btn-enrich-continents" title="Fragt Herkunft von bis zu 15 Autoren per Wikidata ab">Kontinente prüfen (${uncached})</button>` : ''}
          <button type="button" class="btn btn--outline btn--sm" id="btn-edit-goal" title="Jährliche Leseziele bearbeiten">Ziele bearbeiten</button>
          ${goalYear === nowYear ? `<button type="button" class="btn btn--outline btn--sm" id="btn-plan-next-year" title="Leseziele für ${nowYear + 1} festlegen">Ziele ${nowYear + 1}</button>` : ''}
        </div>
      </div>

      ${goals.length ? `
        <div class="charts-grid" style="margin-bottom:0;">
          ${goals.map((item) => {
            const pct = Math.min(100, (item.current / item.target) * 100);
            return `
              <div class="bar-item">
                <div class="bar-item-head">
                  <strong>${esc(item.label)}: ${fmtInt(item.current)} / ${fmtInt(item.target)}</strong>
                  <span class="meta-label">${Math.round(pct)}%${esc(item.extra)}</span>
                </div>
                <div class="bar-track"><div class="bar-fill ${item.cls}" style="width:${pct.toFixed(1)}%"></div></div>
              </div>
            `;
          }).join('')}
        </div>
      ` : '<p class="body-copy">Setze dir Ziele für Bücher, Seiten (Jahr/Monat/Tag), Lesestreak, Serien, Backlog, Bücher über 4 Sterne, Autoren, Genres oder Kontinente.</p>'}

      ${goalListHtml()}

      ${continents.length ? `
        <div class="continent-chips" aria-label="Gelesene Kontinente">
          ${continents.map((c) => `
            <span class="continent-chip">
              <strong>${esc(c.name)}</strong>
              <span class="meta-label">${fmtInt(c.books)} ${c.books === 1 ? 'Buch' : 'Bücher'}</span>
            </span>
          `).join('')}
        </div>
      ` : ''}
    </section>
  `;
}

// ─── 3.3 READING DNA (LESEPROFIL) ───
function renderReadingDnaSection(dna) {
  if (!dna) return '';
  const hasGenres = dna.top_genres?.length > 0;
  const hasLengths = dna.length_buckets?.some((b) => b.count > 0);
  const hasDecades = dna.decades?.length > 0;

  return `
    <section class="panel" style="margin-bottom:24px;" aria-label="Leseprofil (Reading DNA)">
      <div class="panel-head">
        <div>
          <h2 class="shelf-title">Leseprofil (Reading DNA)</h2>
          <span class="meta-label">Aus Genres, Buchumfang, Tempo &amp; Epochen</span>
        </div>
        ${dna.favorite_decade ? `<span class="badge">Favorit: ${esc(dna.favorite_decade)}</span>` : ''}
      </div>

      <div class="dna-hero">
        <div>
          <span class="meta-label">Lesetyp</span>
          <div class="dna-archetype-title">${esc(dna.archetype || 'Lesestart')}</div>
          <p class="body-copy" style="margin-top:2px;">${esc(dna.archetype_hint || '')}</p>
        </div>
        <div class="hm-streak-pills">
          <span class="hm-pill">Ø Umfang <strong>${dna.avg_pages ? `${fmtInt(dna.avg_pages)} S.` : '–'}</strong></span>
          <span class="hm-pill">Ø Wertung <strong>${dna.avg_rating ? `${fmtDec(dna.avg_rating, 1)} ★` : '–'}</strong></span>
          <span class="hm-pill">Tempo <strong>${dna.pace_pages_per_day ? `${fmtDec(dna.pace_pages_per_day, 0)} S./T.` : '–'}</strong></span>
        </div>
      </div>

      <div class="dna-cols">
        <div>
          <div class="dna-subhead">Genre-DNA</div>
          ${hasGenres ? `
            <div class="bar-list">
              ${dna.top_genres.map((g) => `
                <div class="bar-item">
                  <div class="bar-item-head">
                    <strong>${esc(g.label)}</strong>
                    <span class="meta-label">${Math.round(g.share_pct)}% (${fmtInt(g.count)})</span>
                  </div>
                  <div class="bar-track"><div class="bar-fill bar-fill--blue" style="width:${g.share_pct.toFixed(1)}%"></div></div>
                </div>
              `).join('')}
            </div>
          ` : '<p class="meta-label">Noch keine Genres erfasst. Ergänze Genres bei deinen gelesenen Büchern, um die Verteilung zu sehen.</p>'}
        </div>

        <div>
          <div class="dna-subhead">Bevorzugter Umfang</div>
          ${hasLengths ? `
            <div class="bar-list">
              ${dna.length_buckets.map((b) => `
                <div class="bar-item">
                  <div class="bar-item-head">
                    <strong>${esc(b.label)}</strong>
                    <span class="meta-label">${Math.round(b.share_pct)}% (${fmtInt(b.count)})</span>
                  </div>
                  <div class="bar-track"><div class="bar-fill bar-fill--red" style="width:${b.share_pct.toFixed(1)}%"></div></div>
                </div>
              `).join('')}
            </div>
          ` : '<p class="meta-label">Keine Seitenzahlen vorhanden. Trage Seitenzahlen bei deinen gelesenen Büchern ein.</p>'}
        </div>

        <div>
          <div class="dna-subhead">Erscheinungs-Epochen</div>
          ${hasDecades ? `
            <div class="bar-list">
              ${dna.decades.map((d) => `
                <div class="bar-item">
                  <div class="bar-item-head">
                    <strong>${esc(d.label)}</strong>
                    <span class="meta-label">${Math.round(d.share_pct)}% (${fmtInt(d.count)})</span>
                  </div>
                  <div class="bar-track"><div class="bar-fill bar-fill--yellow" style="width:${d.share_pct.toFixed(1)}%"></div></div>
                </div>
              `).join('')}
            </div>
          ` : '<p class="meta-label">Keine Erscheinungsjahre vorhanden. Ergänze Erscheinungsjahre bei deinen gelesenen Büchern.</p>'}
        </div>
      </div>
    </section>
  `;
}

function renderBacklogSection(backlog, totals) {
  if (!backlog || !backlog.unread_books) return '';
  const yrs = backlog.estimated_years != null
    ? `${fmtDec(backlog.estimated_years, 1)} ${backlog.estimated_years === 1 ? 'Jahr' : 'Jahre'}`
    : '–';
  return `
    <section class="panel" style="margin-bottom:24px;" aria-label="Backlog-Kennzahlen">
      <div class="panel-head">
        <div>
          <h2 class="shelf-title">Backlog-Kennzahlen</h2>
          <span class="meta-label">Bei aktuellem Tempo (${fmtDec(backlog.basis_pages_per_day, 1)} S./Tag)</span>
        </div>
        <span class="hm-pill hm-pill--hot">Restzeit <strong>${esc(yrs)}</strong></span>
      </div>
      <div class="meta-strip">
        <div class="meta-cell">
          <span class="meta-label">Gesamtbestand</span>
          <strong>${fmtInt(totals.total_books)} Bücher</strong>
          <span class="meta-label">${fmtInt(totals.read_books)} gelesen, ${fmtInt(backlog.unread_books)} ungelesen</span>
        </div>
        <div class="meta-cell">
          <span class="meta-label">Ungelesene Seiten</span>
          <strong>${fmtInt(backlog.unread_pages)} S.</strong>
          <span class="meta-label">${backlog.unread_books_with_pages < backlog.unread_books ? `inkl. Schätzung für ${fmtInt(backlog.unread_books - backlog.unread_books_with_pages)} ohne Seitenzahl` : 'exakte Seitenzahlen'}</span>
        </div>
        <div class="meta-cell">
          <span class="meta-label">Bis alles gelesen ist</span>
          <strong>${esc(yrs)}</strong>
          <span class="meta-label">Basis: Ø ${fmtDec(backlog.basis_pages_per_day, 1)} Seiten / Tag</span>
        </div>
      </div>
    </section>
  `;
}

function buildWrappedData(data, activity, year) {
  const t = data.totals;
  if (!t || !t.period_books_read) return null;
  const label = year && year !== 'all' ? `Lesejahr ${year}` : 'Leserückblick Gesamt';
  const topAuthor = data.authors?.[0] || null;
  const topGenre = data.genres?.[0] || null;
  const topRated = (data.recent_finished || [])
    .filter((b) => (b.rating || 0) >= 9)
    .sort((a, b) => (b.rating || 0) - (a.rating || 0))
    .slice(0, 3);
  const streak = activity?.longest_streak || 0;

  const lines = [
    `${label}`,
    `- ${fmtInt(t.period_books_read)} Bücher · ${fmtInt(t.period_pages_read)} Seiten${t.avg_rating ? ` · Ø ${fmtDec(t.avg_rating, 1)} ★` : ''}`,
  ];
  if (topGenre) lines.push(`- Top-Genre: ${topGenre.name} (${fmtInt(topGenre.books)})`);
  if (topAuthor) lines.push(`- Meistgelesen: ${topAuthor.name} (${fmtInt(topAuthor.books)})`);
  if (t.longest_book) lines.push(`- Längstes Buch: ${t.longest_book.title} (${fmtInt(t.longest_book.value)} S.)`);
  if (streak > 1) lines.push(`- Längste Leseserie: ${fmtInt(streak)} Tage`);
  if (topRated.length) lines.push(`- Highlights: ${topRated.map((b) => b.title).join(', ')}`);

  return {
    label,
    books: t.period_books_read,
    pages: t.period_pages_read,
    avgRating: t.avg_rating,
    topAuthor,
    topGenre,
    topRated,
    longestBook: t.longest_book,
    streak,
    shareText: lines.join('\n'),
  };
}

function renderWrappedSection(wrapped) {
  if (!wrapped) return '';
  return `
    <section class="panel wrapped-card" aria-label="Jahresrückblick">
      <div class="panel-head">
        <div>
          <span class="badge badge--reading">Rückblick</span>
          <h2 class="shelf-title" style="margin-top:6px;">${esc(wrapped.label)}</h2>
        </div>
        <button type="button" class="btn btn--outline btn--sm" id="btn-copy-wrapped" title="Zusammenfassung als Text in die Zwischenablage kopieren">Als Text kopieren</button>
      </div>
      <div class="wrapped-grid">
        <div class="wrapped-stat">
          <span class="meta-label">Gelesen</span>
          <strong>${fmtInt(wrapped.books)} ${wrapped.books === 1 ? 'Buch' : 'Bücher'}</strong>
          <span class="meta-label">${fmtInt(wrapped.pages)} Seiten</span>
        </div>
        <div class="wrapped-stat">
          <span class="meta-label">Top-Genre</span>
          <strong>${wrapped.topGenre ? esc(wrapped.topGenre.name) : '–'}</strong>
          <span class="meta-label">${wrapped.topGenre ? `${fmtInt(wrapped.topGenre.books)} Bücher` : ''}</span>
        </div>
        <div class="wrapped-stat">
          <span class="meta-label">Meistgelesener Autor</span>
          <strong>${wrapped.topAuthor ? esc(wrapped.topAuthor.name) : '–'}</strong>
          <span class="meta-label">${wrapped.topAuthor ? `${fmtInt(wrapped.topAuthor.books)} Bücher` : ''}</span>
        </div>
        <div class="wrapped-stat">
          <span class="meta-label">Ø Bewertung &amp; Serie</span>
          <strong>${wrapped.avgRating ? `${fmtDec(wrapped.avgRating, 1)} ★` : '–'}</strong>
          <span class="meta-label">${wrapped.streak > 1 ? `Rekord: ${fmtInt(wrapped.streak)} Tage` : (wrapped.longestBook ? `Max: ${fmtInt(wrapped.longestBook.value)} S.` : '')}</span>
        </div>
      </div>
      ${wrapped.topRated.length ? `
        <div class="wrapped-highlights">
          <span class="meta-label">Highlights:</span>
          ${wrapped.topRated.map((b) => `<a href="#/book/${esc(b.id)}" class="wrapped-chip">${esc(b.title)} (${fmtDec(b.rating / 2, 1)} ★)</a>`).join('')}
        </div>
      ` : ''}
      <div class="form-actions" style="margin-top:14px;">
        <button type="button" class="btn btn--sm" id="btn-tierlist">Tierliste der gelesenen Bücher erstellen</button>
      </div>
    </section>
  `;
}

export function renderStatsView(
  container,
  data,
  { year, mode, activity, books, me, onFilterChange, onEditGoal, onLogActivity, onEnrichContinents },
) {
  const t = data.totals;
  const wrapped = buildWrappedData(data, activity, year);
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

    <nav class="tag-bar" aria-label="Bereiche" style="margin-bottom:16px;">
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
        <span class="meta-label">Gelesen (${year && year !== 'all' ? esc(year) : 'Gesamt'})</span>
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
        <span class="kpi-value">${t.avg_rating ? fmtDec(t.avg_rating, 2) + '&nbsp;★' : '–'}</span>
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
        ${data.genres.length ? `
          <div class="bar-list">
            ${data.genres.map((g) => `
              <div class="bar-item">
                <div class="bar-item-head">
                  <strong>${esc(g.name)}</strong>
                  <span class="meta-label">${fmtInt(g.books)} ${g.books === 1 ? 'Buch' : 'Bücher'}, ${fmtInt(g.pages)} Seiten${g.avg_rating ? `, ${fmtDec(g.avg_rating, 1)} ★` : ''}</span>
                </div>
                <div class="bar-track"><div class="bar-fill bar-fill--blue" style="width:${(g.books / maxGenreBooks * 100).toFixed(1)}%"></div></div>
              </div>
            `).join('')}
          </div>
        ` : '<p class="body-copy">Noch keine gelesenen Bücher mit Genre vorhanden. Markiere Bücher als „Gelesen“ und hinterlege Genres.</p>'}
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
                  <span class="meta-label">${fmtInt(a.books)} ${a.books === 1 ? 'Buch' : 'Bücher'}, ${fmtInt(a.pages)} Seiten${a.avg_rating ? `, ${fmtDec(a.avg_rating, 1)} ★` : ''}</span>
                </div>
                <div class="bar-track"><div class="bar-fill bar-fill--red" style="width:${(a.books / maxAuthorBooks * 100).toFixed(1)}%"></div></div>
              </div>
            `).join('')}
          </div>
        ` : '<p class="body-copy">Noch keine gelesenen Bücher in diesem Zeitraum. Markiere ein Buch als „Gelesen“ oder wähle „Alle Jahre“.</p>'}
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
        dayButtons.push('<span class="hm-cal-day hm-cal-day--pad" aria-hidden="true"></span>');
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
        dayButtons.push(`<button type="button" class="hm-cal-day hm-cell--${lvl}${todayCls}" tabindex="-1" data-cal-date="${esc(iso)}" aria-label="${esc(tip)}" title="${esc(tip)}">${d}</button>`);
      }

      mobileCal.innerHTML = `
        <div class="hm-cal-head">
          <button type="button" class="btn btn--outline btn--sm" id="hm-cal-prev" aria-label="Vorheriger Monat">‹</button>
          <span class="hm-cal-title">${esc(monthLabel)}</span>
          <button type="button" class="btn btn--outline btn--sm" id="hm-cal-next" aria-label="Nächster Monat">›</button>
        </div>
        <div class="hm-cal-weekdays" aria-hidden="true">
          <span>Mo</span><span>Di</span><span>Mi</span><span>Do</span><span>Fr</span><span>Sa</span><span>So</span>
        </div>
        <div class="hm-cal-days" role="grid" aria-label="Lesekalender ${esc(monthLabel)}">${dayButtons.join('')}</div>
      `;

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
