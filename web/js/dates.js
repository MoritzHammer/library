// Einheitliche Datumsanzeige TT/MM/JJJJ (T20).
// Reine Kalenderdaten (YYYY-MM-DD) werden als Text zerlegt und nie über
// Date/Zeitzonen umgerechnet, damit das Datum bei Zeitzonenwechsel stabil
// bleibt. Zeitstempel mit Uhrzeit werden in die lokale Zeit umgerechnet.

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const HAS_TIME = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/;
const pad = (n) => String(n).padStart(2, '0');

function parts(value) {
  if (value === null || value === undefined || value === '') return null;
  const s = String(value).trim();
  const m = s.match(DATE_ONLY);
  if (m) return { y: m[1], m: m[2], d: m[3], dt: null };
  if (HAS_TIME.test(s)) {
    const dt = new Date(s);
    if (!Number.isNaN(dt.getTime())) {
      return { y: String(dt.getFullYear()), m: pad(dt.getMonth() + 1), d: pad(dt.getDate()), dt };
    }
  }
  const loose = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (loose) return { y: loose[1], m: loose[2], d: loose[3], dt: null };
  return null;
}

/** "2026-12-11" oder Zeitstempel -> "11/12/2026". Unlesbare Werte -> fallback bzw. Originaltext. */
export function formatDate(value, fallback = '') {
  if (value === null || value === undefined || value === '') return fallback;
  const p = parts(value);
  return p ? `${p.d}/${p.m}/${p.y}` : String(value);
}

/** Kurzform ohne Jahr: "11/12". */
export function formatDayMonth(value, fallback = '') {
  const p = parts(value);
  return p ? `${p.d}/${p.m}` : fallback;
}

/** Zeitstempel -> "11/12/2026 08:15" in lokaler Zeit; reine Daten ohne Uhrzeit. */
export function formatDateTime(value, fallback = '') {
  if (value === null || value === undefined || value === '') return fallback;
  const p = parts(value);
  if (!p) return String(value);
  if (!p.dt) return `${p.d}/${p.m}/${p.y}`;
  return `${p.d}/${p.m}/${p.y} ${pad(p.dt.getHours())}:${pad(p.dt.getMinutes())}`;
}

/** Heutiges Kalenderdatum in lokaler Zeit als YYYY-MM-DD (nicht UTC). */
export function todayIso(now = new Date()) {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}
