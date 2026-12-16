// Lesezeit pro Buch (T86). Der Server rechnet Gesamt- und Restzeit aus dem persönlichen Tempo;
// dieses Modul formatiert nur. Die Werte sind privat und erscheinen nie in öffentlichen Ansichten.
import { formatDate } from './dates.js';

/** Minuten als „45 Min.“, „6 Std.“ oder „2 Std. 10 Min.“. */
export function formatMinutes(minutes) {
  const total = Math.max(0, Math.round(Number(minutes) || 0));
  if (total < 60) return `${total} Min.`;
  const hours = Math.floor(total / 60);
  const rest = total % 60;
  return rest === 0 ? `${hours} Std.` : `${hours} Std. ${rest} Min.`;
}

/** Kurzfassung fürs Karten-Overlay: Restzeit, sonst Gesamtzeit. Leer ohne Seitenzahl. */
export function readingTimeShort(rt) {
  if (!rt) return '';
  if (rt.left_minutes != null) return `noch ${formatMinutes(rt.left_minutes)}`;
  return `ca. ${formatMinutes(rt.total_minutes)}`;
}

/** Zeile für die Detailseite, z. B. „ca. 6 Std. · noch 2 Std. 10 Min. · Fertig etwa 09/01/2027“. */
export function readingTimeSummary(rt) {
  if (!rt) return '';
  const parts = [`ca. ${formatMinutes(rt.total_minutes)}`];
  if (rt.left_minutes != null) parts.push(`noch ${formatMinutes(rt.left_minutes)}`);
  if (rt.finish_date) parts.push(`Fertig etwa ${formatDate(rt.finish_date)}`);
  if (rt.estimated) parts.push('geschätzt');
  return parts.join(' · ');
}

/** Gesamtzeit in Minuten für Sortierung; Bücher ohne Schätzung kommen ans Ende. */
export function totalMinutesForSort(book) {
  const total = book?.reading_time?.total_minutes;
  return Number.isFinite(total) ? total : Number.MAX_SAFE_INTEGER;
}
