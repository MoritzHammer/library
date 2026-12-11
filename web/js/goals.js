// Gemeinsame Berechnung für Jahresziele. Dashboard und Statistik nutzen
// ausschließlich `goal_progress` aus /api/stats, damit beide Ansichten
// dieselbe Definition (Abschlussdatum im Zieljahr) verwenden.

export function goalProgress(stats, fallbackYear = new Date().getFullYear()) {
  const p = stats?.goal_progress || {};
  const g = stats?.goal || {};
  const targetBooks = Number(g.target_books) || 0;
  const targetPages = Number(g.target_pages) || 0;
  const booksRead = Number(p.books_read) || 0;
  const pagesRead = Number(p.pages_read) || 0;
  const pct = (current, target) => (target > 0 ? Math.min(100, Math.round((current / target) * 100)) : null);
  return {
    year: Number(p.year) || fallbackYear,
    booksRead,
    pagesRead,
    targetBooks,
    targetPages,
    booksPct: pct(booksRead, targetBooks),
    pagesPct: pct(pagesRead, targetPages),
  };
}
