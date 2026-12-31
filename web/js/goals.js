// Gemeinsame Berechnung für Jahresziele. Dashboard und Statistik nutzen
// ausschließlich `goal_progress` aus /api/stats, damit beide Ansichten
// dieselbe Definition (Abschlussdatum im Zieljahr) verwenden.

/** „40 % geschafft“, „Ziel erreicht“ oder „Ziel erreicht, 7 mehr“. */
export function goalText(current, target) {
  if (current < target) return `${Math.round((current / target) * 100)} % geschafft`;
  return current > target ? `Ziel erreicht, ${(current - target).toLocaleString('de-DE')} mehr` : 'Ziel erreicht';
}

export function goalProgress(stats, fallbackYear = new Date().getFullYear()) {
  const p = stats?.goal_progress || {};
  const g = stats?.goal || {};
  const targetBooks = Number(g.target_books) || 0;
  const targetPages = Number(g.target_pages) || 0;
  const targetPagesPerDay = Number(g.target_pages_per_day) || 0;
  const targetPagesPerMonth = Number(g.target_pages_per_month) || 0;
  const targetStreak = Number(g.target_streak) || 0;
  const targetSeries = Number(g.target_series) || 0;
  const targetBacklog = Number(g.target_backlog) || 0;
  const targetHighRated = Number(g.target_high_rated) || 0;
  const booksRead = Number(p.books_read) || 0;
  const pagesRead = Number(p.pages_read) || 0;
  const pagesToday = Number(p.pages_today) || 0;
  const pagesThisMonth = Number(p.pages_this_month) || 0;
  const currentStreak = Number(p.current_streak) || 0;
  const maxStreak = Number(p.max_streak) || 0;
  const seriesCompleted = Number(p.series_completed) || 0;
  const backlogCleared = Number(p.backlog_cleared) || 0;
  const highRatedRead = Number(p.high_rated_read) || 0;
  const list = Array.isArray(stats?.goal_books) ? stats.goal_books : [];
  const listTotal = list.length;
  const listDone = list.filter((i) => i.done).length;
  const pct = (current, target) => (target > 0 ? Math.min(100, Math.round((current / target) * 100)) : null);
  return {
    year: Number(p.year) || fallbackYear,
    booksRead,
    pagesRead,
    targetBooks,
    targetPages,
    booksPct: pct(booksRead, targetBooks),
    pagesPct: pct(pagesRead, targetPages),
    pagesToday,
    pagesThisMonth,
    currentStreak,
    maxStreak,
    seriesCompleted,
    backlogCleared,
    highRatedRead,
    targetPagesPerDay,
    targetPagesPerMonth,
    targetStreak,
    targetSeries,
    targetBacklog,
    targetHighRated,
    pagesPerDayPct: pct(pagesToday, targetPagesPerDay),
    pagesPerMonthPct: pct(pagesThisMonth, targetPagesPerMonth),
    streakPct: pct(currentStreak, targetStreak),
    seriesPct: pct(seriesCompleted, targetSeries),
    backlogPct: pct(backlogCleared, targetBacklog),
    highRatedPct: pct(highRatedRead, targetHighRated),
    listTotal,
    listDone,
    listPct: pct(listDone, listTotal),
  };
}
