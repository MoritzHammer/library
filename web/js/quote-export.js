// Zitate als Markdown oder CSV speichern.
import { formatDate } from './dates.js';
import { quoteCats } from './quote-tools.js';

export function sourceLabel(src) {
  if (src === 'koreader') return 'KOReader';
  if (src === 'kindle') return 'Kindle';
  return '';
}

const downloadFile = (filename, content, mime) => {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

export function exportQuotesMd(quotes) {
  const byBook = new Map();
  for (const q of quotes) {
    const key = `${q.book_title || 'Unbekannt'}${q.book_authors?.length ? ` (${q.book_authors.join(', ')})` : ''}`;
    if (!byBook.has(key)) byBook.set(key, []);
    byBook.get(key).push(q);
  }
  const lines = ['# Zitate', ''];
  for (const [bookLabel, list] of byBook) {
    lines.push(`## ${bookLabel}`, '');
    for (const q of list) {
      lines.push(`> ${String(q.quote_text || '').replace(/\n/g, '\n> ')}`);
      const meta = [q.page_ref, q.rating != null ? `${q.rating}/10` : '', quoteCats(q).join(', '), formatDate(q.created_at)].filter(Boolean).join(' | ');
      if (meta) lines.push(`*${meta}*`);
      if (q.note) lines.push('', q.note);
      lines.push('');
    }
  }
  downloadFile('zitate.md', lines.join('\n'), 'text/markdown;charset=utf-8');
}

export function exportQuotesCsv(quotes) {
  const csvCell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const header = ['Buch', 'Autoren', 'Zitat', 'Notiz', 'Seite', 'Bewertung', 'Kategorien', 'Quelle', 'Datum'].map(csvCell).join(',');
  const rows = quotes.map((q) => [
    q.book_title,
    (q.book_authors || []).join('; '),
    q.quote_text,
    q.note || '',
    q.page_ref || '',
    q.rating ?? '',
    quoteCats(q).join('; '),
    sourceLabel(q.source),
    formatDate(q.created_at),
  ].map(csvCell).join(','));
  downloadFile('zitate.csv', [header, ...rows].join('\n'), 'text/csv;charset=utf-8');
}
