// Abschnitte der Statistik: Heatmap, Leseziel, Lese-DNA, Ungelesenes und Jahresrückblick.
import { html } from '/kit/js/dom.js';
import { goalProgress } from './goals.js';
import { goalListHtml } from './goal-list.js';
import { MONTHS_DE, fmtDateDe, fmtDec, fmtInt, todayIso } from './stats-format.js';

// ─── 3.1 GITHUB-STYLE READING HEATMAP & STREAKS (RETROACTIVE & PAST-YEAR COMPATIBLE) ───
export function renderHeatmapSection(activity, books, selectedYear) {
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
      cells.push(html`<span class="hm-cell hm-cell--empty" aria-hidden="true"></span>`);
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
      cells.push(html`<button type="button" class="u-p-0 hm-cell hm-cell--${lvl}" tabindex="-1" title="${tip}" aria-label="${tip}" data-hm-date="${iso}" data-hm-idx="${cellCount}"></button>`);
      cellCount += 1;
    }
    cursor.setDate(cursor.getDate() + 1);
  }

  const totalCols = Math.ceil(cells.length / 7);
  const monthCells = Array.from({ length: totalCols }, (_, i) => {
    const found = monthLabels.find((ml) => ml.col === i);
    return html`<span>${found ? found.label : ''}</span>`;
  });

  const curStreak = activity?.current_streak || 0;
  const maxStreak = activity?.longest_streak || 0;
  const totalDays = activity?.total_reading_days || 0;
  const speeds = activity?.book_speeds || [];

  const selectableBooks = [...(books || [])]
    .sort((a, b) => {
      const score = (x) => (x.status === 'reading' ? 0 : x.status === 'unread' ? 1 : 2);
      return score(a) - score(b) || a.title.localeCompare(b.title, 'de');
    });

  return html`
    <section class="panel u-mb-s6" aria-label="Lesetage-Heatmap und Streaks">
      <div class="panel-head">
        <div>
          <h2 class="shelf-title">Lesetage &amp; Streaks</h2>
          <span class="meta-label">${rangeSubtitle}</span>
        </div>
        <div class="hm-streak-pills">
          <span class="hm-pill ${curStreak > 0 ? 'hm-pill--hot' : ''}">Serie <strong>${fmtInt(curStreak)} T.</strong></span>
          <span class="hm-pill">Rekord <strong>${fmtInt(maxStreak)} T.</strong></span>
          <span class="hm-pill">Aktiv <strong>${fmtInt(totalDays)} T.</strong></span>
          <button type="button" class="btn btn--outline btn--sm" id="btn-toggle-backdate" title="Lesetag manuell oder rückwirkend eintragen">+ Lesetag nachtragen</button>
        </div>
      </div>

      <form class="hm-backdate" id="hm-backdate-form" hidden>
        <div class="u-grow field">
          <label for="hm-book">Buch (optional)</label>
          <select id="hm-book" class="select">
            <option value="">Allgemein / Analoges Buch</option>
            ${selectableBooks.map((b) => html`<option value="${b.id}">${b.title}</option>`)}
          </select>
        </div>
        <div class="u-w-date field">
          <label for="hm-date">Datum</label>
          <input type="date" id="hm-date" class="input" value="${todayIso()}" required />
        </div>
        <div class="u-w-num field">
          <label for="hm-pages">Seiten</label>
          <input type="number" id="hm-pages" class="input" min="0" max="5000" placeholder="30" />
        </div>
        <div class="u-w-num field">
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
            ${cells}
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

      ${speeds.length ? html`
        <details class="u-mt-s3">
          <summary class="meta-label u-pointer u-bold">Lesedauer &amp; Tempo pro Buch (${speeds.length})</summary>
          <div class="recent-table-wrap u-mt-s2">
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
                ${speeds.slice(0, 15).map((s) => html`
                  <tr>
                    <td data-label="Buch"><a href="#/book/${s.book_id}">${s.title}</a></td>
                    <td data-label="Zeitraum">${fmtDateDe(s.first_date)} – ${fmtDateDe(s.last_date)}</td>
                    <td data-label="Lesetage">${fmtInt(s.days_active)}</td>
                    <td data-label="Seiten">${s.total_pages ? fmtInt(s.total_pages) : '–'}</td>
                    <td data-label="Minuten">${s.total_minutes ? fmtInt(s.total_minutes) : '–'}</td>
                    <td data-label="Tempo">${s.pages_per_hour ? `${fmtDec(s.pages_per_hour, 1)} S./Std.` : (s.pages_per_day ? `${fmtDec(s.pages_per_day, 1)} S./Tag` : '–')}</td>
                  </tr>
                `)}
              </tbody>
            </table>
          </div>
        </details>
      ` : ''}
    </section>
  `;
}

// ─── 3.2 MULTI-TARGET READING GOALS ───
export function renderGoalSection(data, selectedYear) {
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

  return html`
    <section class="panel u-mb-s6" aria-label="Jahres-Leseziele">
      <div class="panel-head">
        <div>
          <h2 class="shelf-title">Leseziele ${goalYear}</h2>
          <span class="meta-label">${goals.length ? `${goals.length} aktive Ziele` : html`Bücher, Seiten, Tag/Monat, Streak, Serien, Backlog, >4★, Vielfalt`}</span>
        </div>
        <div class="u-flex u-gap-s2 u-wrap">
          ${uncached > 0 ? html`<button type="button" class="btn btn--outline btn--sm" id="btn-enrich-continents" title="Fragt Herkunft von bis zu 15 Autoren per Wikidata ab">Kontinente prüfen (${uncached})</button>` : ''}
          <button type="button" class="btn btn--outline btn--sm" id="btn-edit-goal" title="Jährliche Leseziele bearbeiten">Ziele bearbeiten</button>
          ${goalYear === nowYear ? html`<button type="button" class="btn btn--outline btn--sm" id="btn-plan-next-year" title="Leseziele für ${nowYear + 1} festlegen">Ziele ${nowYear + 1}</button>` : ''}
        </div>
      </div>

      ${goals.length ? html`
        <div class="charts-grid u-mb-0">
          ${goals.map((item) => {
            const pct = Math.min(100, (item.current / item.target) * 100);
            return html`
              <div class="bar-item">
                <div class="bar-item-head">
                  <strong>${item.label}: ${fmtInt(item.current)} / ${fmtInt(item.target)}</strong>
                  <span class="meta-label">${Math.round(pct)}%${item.extra}</span>
                </div>
                <div class="bar-track"><div class="bar-fill ${item.cls}" data-vars="--value:${pct.toFixed(1)}%"></div></div>
              </div>
            `;
          })}
        </div>
      ` : html`<p class="body-copy">Setze dir Ziele für Bücher, Seiten (Jahr/Monat/Tag), Lesestreak, Serien, Backlog, Bücher über 4 Sterne, Autoren, Genres oder Kontinente.</p>`}

      ${goalListHtml()}

      ${continents.length ? html`
        <div class="continent-chips" aria-label="Gelesene Kontinente">
          ${continents.map((c) => html`
            <span class="continent-chip">
              <strong>${c.name}</strong>
              <span class="meta-label">${fmtInt(c.books)} ${c.books === 1 ? 'Buch' : 'Bücher'}</span>
            </span>
          `)}
        </div>
      ` : ''}
    </section>
  `;
}

// ─── 3.3 READING DNA (LESEPROFIL) ───
export function renderReadingDnaSection(dna) {
  if (!dna) return '';
  const hasGenres = dna.top_genres?.length > 0;
  const hasLengths = dna.length_buckets?.some((b) => b.count > 0);
  const hasDecades = dna.decades?.length > 0;

  return html`
    <section class="panel u-mb-s6" aria-label="Leseprofil (Reading DNA)">
      <div class="panel-head">
        <div>
          <h2 class="shelf-title">Leseprofil (Reading DNA)</h2>
          <span class="meta-label">Aus Genres, Buchumfang, Tempo &amp; Epochen</span>
        </div>
        ${dna.favorite_decade ? html`<span class="badge">Favorit: ${dna.favorite_decade}</span>` : ''}
      </div>

      <div class="dna-hero">
        <div>
          <span class="meta-label">Lesetyp</span>
          <div class="dna-archetype-title">${dna.archetype || 'Lesestart'}</div>
          <p class="body-copy u-mt-s1">${dna.archetype_hint || ''}</p>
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
          ${hasGenres ? html`
            <div class="bar-list">
              ${dna.top_genres.map((g) => html`
                <div class="bar-item">
                  <div class="bar-item-head">
                    <strong>${g.label}</strong>
                    <span class="meta-label">${Math.round(g.share_pct)}% (${fmtInt(g.count)})</span>
                  </div>
                  <div class="bar-track"><div class="bar-fill bar-fill--blue" data-vars="--value:${g.share_pct.toFixed(1)}%"></div></div>
                </div>
              `)}
            </div>
          ` : html`<p class="meta-label">Noch keine Genres erfasst. Ergänze Genres bei deinen gelesenen Büchern, um die Verteilung zu sehen.</p>`}
        </div>

        <div>
          <div class="dna-subhead">Bevorzugter Umfang</div>
          ${hasLengths ? html`
            <div class="bar-list">
              ${dna.length_buckets.map((b) => html`
                <div class="bar-item">
                  <div class="bar-item-head">
                    <strong>${b.label}</strong>
                    <span class="meta-label">${Math.round(b.share_pct)}% (${fmtInt(b.count)})</span>
                  </div>
                  <div class="bar-track"><div class="bar-fill bar-fill--red" data-vars="--value:${b.share_pct.toFixed(1)}%"></div></div>
                </div>
              `)}
            </div>
          ` : html`<p class="meta-label">Keine Seitenzahlen vorhanden. Trage Seitenzahlen bei deinen gelesenen Büchern ein.</p>`}
        </div>

        <div>
          <div class="dna-subhead">Erscheinungs-Epochen</div>
          ${hasDecades ? html`
            <div class="bar-list">
              ${dna.decades.map((d) => html`
                <div class="bar-item">
                  <div class="bar-item-head">
                    <strong>${d.label}</strong>
                    <span class="meta-label">${Math.round(d.share_pct)}% (${fmtInt(d.count)})</span>
                  </div>
                  <div class="bar-track"><div class="bar-fill bar-fill--yellow" data-vars="--value:${d.share_pct.toFixed(1)}%"></div></div>
                </div>
              `)}
            </div>
          ` : html`<p class="meta-label">Keine Erscheinungsjahre vorhanden. Ergänze Erscheinungsjahre bei deinen gelesenen Büchern.</p>`}
        </div>
      </div>
    </section>
  `;
}

export function renderBacklogSection(backlog, totals) {
  if (!backlog || !backlog.unread_books) return '';
  const yrs = backlog.estimated_years != null
    ? `${fmtDec(backlog.estimated_years, 1)} ${backlog.estimated_years === 1 ? 'Jahr' : 'Jahre'}`
    : '–';
  return html`
    <section class="panel u-mb-s6" aria-label="Backlog-Kennzahlen">
      <div class="panel-head">
        <div>
          <h2 class="shelf-title">Backlog-Kennzahlen</h2>
          <span class="meta-label">Bei aktuellem Tempo (${fmtDec(backlog.basis_pages_per_day, 1)} S./Tag)</span>
        </div>
        <span class="hm-pill hm-pill--hot">Restzeit <strong>${yrs}</strong></span>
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
          <strong>${yrs}</strong>
          <span class="meta-label">Basis: Ø ${fmtDec(backlog.basis_pages_per_day, 1)} Seiten / Tag</span>
        </div>
      </div>
    </section>
  `;
}

export function buildWrappedData(data, activity, year) {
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
    topTenHref: year && year !== 'all' ? `#/top?jahr=${year}` : '#/top',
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

export function renderWrappedSection(wrapped) {
  if (!wrapped) return '';
  return html`
    <section class="panel wrapped-card" aria-label="Jahresrückblick">
      <div class="panel-head">
        <div>
          <span class="badge badge--reading">Rückblick</span>
          <h2 class="shelf-title u-mt-s2">${wrapped.label}</h2>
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
          <strong>${wrapped.topGenre ? wrapped.topGenre.name : '–'}</strong>
          <span class="meta-label">${wrapped.topGenre ? `${fmtInt(wrapped.topGenre.books)} Bücher` : ''}</span>
        </div>
        <div class="wrapped-stat">
          <span class="meta-label">Meistgelesener Autor</span>
          <strong>${wrapped.topAuthor ? wrapped.topAuthor.name : '–'}</strong>
          <span class="meta-label">${wrapped.topAuthor ? `${fmtInt(wrapped.topAuthor.books)} Bücher` : ''}</span>
        </div>
        <div class="wrapped-stat">
          <span class="meta-label">Ø Bewertung &amp; Serie</span>
          <strong>${wrapped.avgRating ? `${fmtDec(wrapped.avgRating, 1)} ★` : '–'}</strong>
          <span class="meta-label">${wrapped.streak > 1 ? `Rekord: ${fmtInt(wrapped.streak)} Tage` : (wrapped.longestBook ? `Max: ${fmtInt(wrapped.longestBook.value)} S.` : '')}</span>
        </div>
      </div>
      ${wrapped.topRated.length ? html`
        <div class="wrapped-highlights">
          <span class="meta-label">Highlights:</span>
          ${wrapped.topRated.map((b) => html`<a href="#/book/${b.id}" class="wrapped-chip">${b.title} (${fmtDec(b.rating / 2, 1)} ★)</a>`)}
        </div>
      ` : ''}
      <div class="form-actions u-mt-s3">
        <a class="btn btn--sm" href="${wrapped.topTenHref}">Top 10 wählen</a>
        <button type="button" class="btn btn--sm" id="btn-tierlist">Tierliste der gelesenen Bücher erstellen</button>
      </div>
    </section>
  `;
}
