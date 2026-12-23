//! Per-user sync tokens (user-scoped OPDS & KOSync) and daily reading activity logs
//! (powers the minimalist Dashboard Quick-Action, GitHub-style Heatmap, Streaks & reading speed).

use std::collections::{BTreeMap, HashMap, HashSet};

use chrono::{Duration, NaiveDate};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::{FromRow, SqliteConnection, SqlitePool};

use crate::{
    error::{AppError, AppResult},
    util::{clean, new_id, now_iso, parse_date, today},
};

// ─── USER SYNC TOKENS ───

fn generate_sync_token() -> String {
    let mut h = Sha256::new();
    h.update(new_id().as_bytes());
    h.update(b":");
    h.update(new_id().as_bytes());
    h.update(now_iso().as_bytes());
    let digest = h.finalize();
    hex::encode(&digest[..16])
}

pub async fn ensure_user_sync_token(db: &SqlitePool, user_id: i64) -> AppResult<String> {
    let existing: Option<Option<String>> = sqlx::query_scalar("SELECT sync_token FROM users WHERE id = ?")
        .bind(user_id)
        .fetch_optional(db)
        .await?;
    if let Some(Some(tok)) = existing {
        if !tok.trim().is_empty() {
            return Ok(tok);
        }
    }
    let tok = generate_sync_token();
    sqlx::query("UPDATE users SET sync_token = ? WHERE id = ?")
        .bind(&tok)
        .bind(user_id)
        .execute(db)
        .await?;
    Ok(tok)
}

pub async fn rotate_user_sync_token(db: &SqlitePool, user_id: i64) -> AppResult<String> {
    let tok = generate_sync_token();
    sqlx::query("UPDATE users SET sync_token = ? WHERE id = ?")
        .bind(&tok)
        .bind(user_id)
        .execute(db)
        .await?;
    tracing::info!(user_id, "rotated user OPDS/KOSync token");
    Ok(tok)
}

pub async fn find_user_by_sync_token(db: &SqlitePool, token: &str) -> AppResult<Option<(i64, String, Option<String>)>> {
    let clean_tok = token.trim();
    if clean_tok.is_empty() {
        return Ok(None);
    }
    let row: Option<(i64, String, Option<String>)> = sqlx::query_as(
        "SELECT id, username, display_name FROM users WHERE sync_token = ? LIMIT 1",
    )
    .bind(clean_tok)
    .fetch_optional(db)
    .await?;
    Ok(row)
}

// ─── READING LOGS, STREAKS & DAILY HEATMAP DATA ───

#[derive(Debug, Deserialize)]
pub struct ReadingLogInput {
    pub book_id: Option<String>,
    #[serde(alias = "date")]
    pub log_date: Option<String>,
    #[serde(default)]
    pub pages_read: i64,
    #[serde(default)]
    pub minutes_read: i64,
    pub note: Option<String>,
    /// When true (default) and book_id + pages_read > 0 are provided, advances reading_states.current_page.
    #[serde(default = "default_true")]
    pub update_book_progress: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Serialize, FromRow, Clone)]
pub struct ReadingLogItem {
    pub id: String,
    pub book_id: Option<String>,
    pub book_title: Option<String>,
    pub log_date: String,
    pub pages_read: i64,
    pub minutes_read: i64,
    pub source: String,
    pub note: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Serialize, Clone)]
pub struct DailyActivity {
    pub date: String,
    pub pages: i64,
    pub minutes: i64,
    pub entries: i64,
    /// True when derived retroactively from started_at/finished_at dates (no explicit daily log on that day).
    pub estimated: bool,
    /// Heatmap intensity 0..=4
    pub level: u8,
}

#[derive(Debug, Serialize, Clone)]
pub struct BookSpeedEntry {
    pub book_id: String,
    pub title: String,
    pub days_active: i64,
    pub total_pages: i64,
    pub total_minutes: i64,
    pub pages_per_hour: Option<f64>,
    pub pages_per_day: Option<f64>,
    pub first_date: String,
    pub last_date: String,
}

#[derive(Debug, Serialize)]
pub struct ActivitySummary {
    pub year: Option<i32>,
    pub today: String,
    pub today_pages: i64,
    pub today_minutes: i64,
    pub today_entries: i64,
    pub current_streak: i64,
    pub longest_streak: i64,
    pub total_reading_days: i64,
    pub daily: Vec<DailyActivity>,
    pub recent: Vec<ReadingLogItem>,
    pub book_speeds: Vec<BookSpeedEntry>,
}

pub async fn log_reading(
    db: &SqlitePool,
    user_id: i64,
    input: ReadingLogInput,
    source: &str,
) -> AppResult<ReadingLogItem> {
    let date_str = match clean(input.log_date) {
        Some(d) => {
            if parse_date(&d).is_none() {
                return Err(AppError::bad("Ungültiges Datum (erwartet JJJJ-MM-TT)."));
            }
            d
        }
        None => today(),
    };
    let pages = input.pages_read.clamp(0, 10_000);
    let minutes = input.minutes_read.clamp(0, 1440);
    let book_id = clean(input.book_id);
    let note = clean(input.note).map(|s| s.chars().take(300).collect::<String>());

    if pages == 0 && minutes == 0 && note.is_none() {
        return Err(AppError::bad("Bitte mindestens gelesene Seiten, Minuten oder eine Notiz angeben."));
    }

    if let Some(ref bid) = book_id {
        crate::visibility::ensure_accessible(db, user_id, bid).await?;
    }

    let id = new_id();
    let now = now_iso();
    sqlx::query(
        "INSERT INTO reading_logs (id, user_id, book_id, log_date, pages_read, minutes_read, source, note, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(user_id)
    .bind(&book_id)
    .bind(&date_str)
    .bind(pages)
    .bind(minutes)
    .bind(source)
    .bind(&note)
    .bind(&now)
    .execute(db)
    .await?;

    // Optionally advance book progress when logging pages on a specific book.
    if input.update_book_progress && pages > 0 {
        if let Some(ref bid) = book_id {
            let book_pages: Option<Option<i64>> = sqlx::query_scalar("SELECT page_count FROM books WHERE id = ?")
                .bind(bid)
                .fetch_optional(db)
                .await?;
            if let Some(max_pages) = book_pages {
                let prev: Option<(String, Option<i64>, Option<String>)> = sqlx::query_as(
                    "SELECT status, current_page, started_at FROM reading_states WHERE user_id = ? AND book_id = ?",
                )
                .bind(user_id)
                .bind(bid)
                .fetch_optional(db)
                .await?;
                let (prev_status, prev_page, prev_started) =
                    prev.unwrap_or(("unread".into(), None, None));
                let mut next_page = prev_page.unwrap_or(0) + pages;
                if let Some(mp) = max_pages {
                    if mp > 0 && next_page > mp {
                        next_page = mp;
                    }
                }
                let next_status = if max_pages.is_some_and(|mp| mp > 0 && next_page >= mp) {
                    "read"
                } else if prev_status == "unread" || prev_status == "abandoned" {
                    "reading"
                } else {
                    prev_status.as_str()
                };
                let started_at = prev_started.or_else(|| Some(date_str.clone()));
                let finished_at = if next_status == "read" {
                    Some(date_str.clone())
                } else {
                    None
                };
                let _ = sqlx::query(
                    "INSERT INTO reading_states (user_id, book_id, status, current_page, started_at, finished_at, updated_at)
                     VALUES (?, ?, ?, ?, ?, ?, ?)
                     ON CONFLICT(user_id, book_id) DO UPDATE SET
                        status = excluded.status,
                        current_page = excluded.current_page,
                        started_at = COALESCE(reading_states.started_at, excluded.started_at),
                        finished_at = COALESCE(reading_states.finished_at, excluded.finished_at),
                        updated_at = excluded.updated_at",
                )
                .bind(user_id)
                .bind(bid)
                .bind(next_status)
                .bind(next_page)
                .bind(&started_at)
                .bind(&finished_at)
                .bind(&now)
                .execute(db)
                .await;
            }
        }
    }

    crate::stats::invalidate_pace(user_id);

    tracing::info!(
        user_id,
        book_id = book_id.as_deref().unwrap_or("-"),
        date = %date_str,
        pages,
        minutes,
        source,
        "reading activity logged"
    );

    let item: ReadingLogItem = sqlx::query_as(
        "SELECT l.id, l.book_id, b.title AS book_title, l.log_date, l.pages_read, l.minutes_read, l.source, l.note, l.created_at
         FROM reading_logs l
         LEFT JOIN books b ON b.id = l.book_id
         WHERE l.id = ?",
    )
    .bind(&id)
    .fetch_one(db)
    .await?;
    Ok(item)
}

/// Prüft ein Datum für Leseaktivität; ohne Angabe heute. Zukünftige Tage sind nicht erlaubt.
pub fn past_or_today(date: Option<String>) -> AppResult<String> {
    let now = today();
    let Some(raw) = clean(date) else { return Ok(now) };
    let day = parse_date(&raw)
        .ok_or_else(|| AppError::bad("Ungültiges Datum (erwartet JJJJ-MM-TT)."))?
        .format("%Y-%m-%d")
        .to_string();
    if day > now {
        return Err(AppError::bad("Das Datum liegt in der Zukunft."));
    }
    Ok(day)
}

/// Quelle der Leselogs, die aus dem Feld „Aktuelle Seite“ der Buchseite entstehen.
const PAGE_SOURCE: &str = "page";
/// Obergrenze für den allerersten Seitenstand eines Buchs (wie bei KOReader).
const FIRST_PAGE_CAP: i64 = 200;

/// Seiten, die eine Änderung des Lesestands auf der Buchseite bedeutet. Negativ bei Korrekturen nach unten.
pub fn page_change(
    prev_status: &str,
    prev_page: Option<i64>,
    status: &str,
    page: Option<i64>,
    finished_today: bool,
    book_has_logs: bool,
) -> i64 {
    match (status, prev_page, page) {
        ("reading" | "abandoned", Some(old), Some(new)) => new - old,
        ("reading" | "abandoned", None, Some(new)) if !book_has_logs => new.clamp(0, FIRST_PAGE_CAP),
        // Beendet: nur der Rest eines laufenden Buchs zählt, nicht das Nachtragen alter Bücher.
        ("read", Some(old), Some(new)) if prev_status == "reading" && finished_today => (new - old).max(0),
        _ => 0,
    }
}

/// Verrechnet `delta` Seiten mit dem Tageseintrag des Buchs (ein Eintrag je Buch und Tag, nie unter 0).
/// Gibt die tatsächlich verbuchte Änderung zurück, damit sie sich rückgängig machen lässt.
pub async fn apply_page_change(
    conn: &mut SqliteConnection,
    user_id: i64,
    book_id: &str,
    date: &str,
    delta: i64,
) -> AppResult<i64> {
    if delta == 0 {
        return Ok(0);
    }
    let existing: Option<(String, i64)> = sqlx::query_as(
        "SELECT id, pages_read FROM reading_logs
         WHERE user_id = ? AND book_id = ? AND log_date = ? AND source = ? LIMIT 1",
    )
    .bind(user_id)
    .bind(book_id)
    .bind(date)
    .bind(PAGE_SOURCE)
    .fetch_optional(&mut *conn)
    .await?;
    let before = existing.as_ref().map_or(0, |(_, p)| *p);
    let after = (before + delta).clamp(0, 10_000);
    match existing {
        Some((id, _)) if after == 0 => {
            sqlx::query("DELETE FROM reading_logs WHERE id = ?").bind(id).execute(&mut *conn).await?;
        }
        Some((id, _)) => {
            sqlx::query("UPDATE reading_logs SET pages_read = ? WHERE id = ?")
                .bind(after)
                .bind(id)
                .execute(&mut *conn)
                .await?;
        }
        None if after > 0 => {
            sqlx::query(
                "INSERT INTO reading_logs (id, user_id, book_id, log_date, pages_read, minutes_read, source, created_at)
                 VALUES (?, ?, ?, ?, ?, 0, ?, ?)",
            )
            .bind(new_id())
            .bind(user_id)
            .bind(book_id)
            .bind(date)
            .bind(after)
            .bind(PAGE_SOURCE)
            .bind(now_iso())
            .execute(&mut *conn)
            .await?;
        }
        None => {}
    }
    crate::stats::invalidate_pace(user_id);
    Ok(after - before)
}

const LOG_COLUMNS: &str = "SELECT l.id, l.book_id, b.title AS book_title, l.log_date, l.pages_read, l.minutes_read, l.source, l.note, l.created_at
     FROM reading_logs l LEFT JOIN books b ON b.id = l.book_id";

/// Alle Einträge eines Tages, älteste zuerst.
pub async fn logs_of_day(db: &SqlitePool, user_id: i64, date: &str) -> AppResult<Vec<ReadingLogItem>> {
    let day = past_or_today(Some(date.to_string()))?;
    let sql = format!("{LOG_COLUMNS} WHERE l.user_id = ? AND l.log_date = ? ORDER BY l.created_at, l.id");
    Ok(sqlx::query_as(sqlx::AssertSqlSafe(sql)).bind(user_id).bind(day).fetch_all(db).await?)
}

#[derive(Debug, Deserialize)]
pub struct LogEdit {
    pub book_id: Option<String>,
    pub log_date: String,
    pub pages_read: i64,
    pub minutes_read: i64,
}

/// Korrigiert einen Eintrag. Der Seitenstand im Buch bleibt unverändert.
pub async fn update_log(db: &SqlitePool, user_id: i64, log_id: &str, edit: LogEdit) -> AppResult<ReadingLogItem> {
    let day = past_or_today(Some(edit.log_date))?;
    if !(0..=10_000).contains(&edit.pages_read) || !(0..=1440).contains(&edit.minutes_read) {
        return Err(AppError::bad("Seiten oder Minuten sind ungültig."));
    }
    if edit.pages_read == 0 && edit.minutes_read == 0 {
        return Err(AppError::bad("Bitte Seiten oder Minuten angeben."));
    }
    let book_id = clean(edit.book_id);
    if let Some(ref bid) = book_id {
        crate::visibility::ensure_accessible(db, user_id, bid).await?;
    }
    let res = sqlx::query(
        "UPDATE reading_logs SET book_id = ?, log_date = ?, pages_read = ?, minutes_read = ? WHERE id = ? AND user_id = ?",
    )
    .bind(&book_id)
    .bind(&day)
    .bind(edit.pages_read)
    .bind(edit.minutes_read)
    .bind(log_id)
    .bind(user_id)
    .execute(db)
    .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    crate::stats::invalidate_pace(user_id);
    let sql = format!("{LOG_COLUMNS} WHERE l.id = ?");
    Ok(sqlx::query_as(sqlx::AssertSqlSafe(sql)).bind(log_id).fetch_one(db).await?)
}

async fn page_debt(conn: &mut SqliteConnection, user_id: i64, book_id: &str) -> AppResult<i64> {
    let debt: Option<i64> = sqlx::query_scalar(
        "SELECT page_debt FROM reading_states WHERE user_id = ? AND book_id = ? AND page_debt_date = ?",
    )
    .bind(user_id)
    .bind(book_id)
    .bind(today())
    .fetch_optional(&mut *conn)
    .await?;
    Ok(debt.unwrap_or(0).max(0))
}

async fn set_page_debt(conn: &mut SqliteConnection, user_id: i64, book_id: &str, debt: i64) -> AppResult<()> {
    sqlx::query("UPDATE reading_states SET page_debt = ?, page_debt_date = ? WHERE user_id = ? AND book_id = ?")
        .bind(debt.max(0))
        .bind(today())
        .bind(user_id)
        .bind(book_id)
        .execute(&mut *conn)
        .await?;
    Ok(())
}

/// Seiten, die ein Gerät neu meldet. Ein Rücksprung wird nur gemerkt; was danach bis zum alten Stand
/// wieder aufgeholt wird, zählt nicht erneut.
pub async fn device_pages(conn: &mut SqliteConnection, user_id: i64, book_id: &str, delta: i64) -> AppResult<i64> {
    if delta == 0 {
        return Ok(0);
    }
    let debt = page_debt(&mut *conn, user_id, book_id).await?;
    if delta < 0 {
        set_page_debt(conn, user_id, book_id, debt - delta).await?;
        return Ok(0);
    }
    let caught_up = delta.min(debt);
    if caught_up > 0 {
        set_page_debt(conn, user_id, book_id, debt - caught_up).await?;
    }
    Ok(delta - caught_up)
}

/// Verbuchte Seiten und Änderung der gemerkten Rückschritte, damit sich beides rückgängig machen lässt.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct PageBooking {
    pub pages: i64,
    pub debt: i64,
}

impl PageBooking {
    pub fn encode(self) -> String {
        format!("{}/{}", self.pages, self.debt)
    }

    /// Liest auch das Format aus v0.3.47 (nur Seiten).
    pub fn decode(raw: &str) -> Option<Self> {
        let (pages, debt) = raw.split_once('/').unwrap_or((raw, "0"));
        Some(Self { pages: pages.parse().ok()?, debt: debt.parse().ok()? })
    }
}

/// Verbucht eine Änderung des Seitenstands von Hand oder im Reader. Ein Rückschritt korrigiert zuerst
/// den Tageseintrag; was darüber hinausgeht, wird gemerkt und beim nächsten Fortschritt abgezogen.
pub async fn book_page_change(
    conn: &mut SqliteConnection,
    user_id: i64,
    book_id: &str,
    date: &str,
    delta: i64,
) -> AppResult<PageBooking> {
    if delta == 0 {
        return Ok(PageBooking::default());
    }
    let before = page_debt(&mut *conn, user_id, book_id).await?;
    if delta > 0 {
        let caught_up = delta.min(before);
        let pages = apply_page_change(&mut *conn, user_id, book_id, date, delta - caught_up).await?;
        if caught_up > 0 {
            set_page_debt(conn, user_id, book_id, before - caught_up).await?;
        }
        return Ok(PageBooking { pages, debt: -caught_up });
    }
    let pages = apply_page_change(&mut *conn, user_id, book_id, date, delta).await?;
    let open = pages - delta;
    if open > 0 {
        set_page_debt(conn, user_id, book_id, before + open).await?;
    }
    Ok(PageBooking { pages, debt: open })
}

pub async fn undo_page_booking(
    conn: &mut SqliteConnection,
    user_id: i64,
    book_id: &str,
    date: &str,
    booking: PageBooking,
) -> AppResult<()> {
    apply_page_change(&mut *conn, user_id, book_id, date, -booking.pages).await?;
    if booking.debt != 0 {
        let now = page_debt(&mut *conn, user_id, book_id).await?;
        set_page_debt(conn, user_id, book_id, now - booking.debt).await?;
    }
    Ok(())
}

pub async fn delete_log(db: &SqlitePool, user_id: i64, log_id: &str) -> AppResult<()> {
    let res = sqlx::query("DELETE FROM reading_logs WHERE id = ? AND user_id = ?")
        .bind(log_id)
        .bind(user_id)
        .execute(db)
        .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    crate::stats::invalidate_pace(user_id);
    Ok(())
}

pub async fn get_summary(
    db: &SqlitePool,
    user_id: i64,
    days: i64,
    year: Option<i32>,
) -> AppResult<ActivitySummary> {
    let today_str = today();
    let today_date = parse_date(&today_str).unwrap_or_else(|| chrono::Local::now().date_naive());
    let (window_start, window_end) = match year {
        Some(y) if (1900..=2200).contains(&y) => (
            NaiveDate::from_ymd_opt(y, 1, 1).unwrap_or(today_date),
            NaiveDate::from_ymd_opt(y, 12, 31).unwrap_or(today_date),
        ),
        _ => {
            let span = days.clamp(30, 730);
            (today_date - Duration::days(span), today_date)
        }
    };

    #[derive(Default)]
    struct DayAccum {
        pages: f64,
        minutes: i64,
        explicit_entries: i64,
        estimated_entries: i64,
    }

    #[derive(FromRow)]
    struct ExplicitDayRow {
        log_date: String,
        pages: i64,
        minutes: i64,
        entries: i64,
    }

    // 1. All explicit reading_logs for accurate all-time streaks & exact daily totals.
    let explicit_rows: Vec<ExplicitDayRow> = sqlx::query_as(
        "SELECT log_date, SUM(pages_read) AS pages, SUM(minutes_read) AS minutes, COUNT(*) AS entries
         FROM reading_logs
         WHERE user_id = ?
         GROUP BY log_date
         ORDER BY log_date ASC",
    )
    .bind(user_id)
    .fetch_all(db)
    .await?;

    // Je Buch: erster protokollierter Tag und Summe der protokollierten Seiten.
    let books_with_logs: HashMap<String, (Option<NaiveDate>, i64)> = sqlx::query_as::<_, (String, String, i64)>(
        "SELECT book_id, MIN(log_date), SUM(pages_read) FROM reading_logs
         WHERE user_id = ? AND book_id IS NOT NULL GROUP BY book_id",
    )
    .bind(user_id)
    .fetch_all(db)
    .await?
    .into_iter()
    .map(|(id, first, pages)| (id, (parse_date(&first), pages)))
    .collect();

    let mut all_days: BTreeMap<NaiveDate, DayAccum> = BTreeMap::new();
    for r in explicit_rows {
        if let Some(d) = parse_date(&r.log_date) {
            let acc = all_days.entry(d).or_default();
            acc.pages += r.pages as f64;
            acc.minutes += r.minutes;
            acc.explicit_entries += r.entries;
        }
    }

    // 2. Retroactive backfill from historical reading_states & reading_sessions so past years
    //    and imported books (BookBuddy+/Goodreads) immediately populate the heatmap & streaks!
    #[derive(FromRow)]
    struct HistPeriod {
        book_id: String,
        title: String,
        page_count: Option<i64>,
        started_at: Option<String>,
        finished_at: Option<String>,
        status: String,
    }

    let mut periods: Vec<HistPeriod> = sqlx::query_as(
        "SELECT rs.book_id, b.title, b.page_count, rs.started_at, rs.finished_at, rs.status
         FROM reading_states rs
         JOIN books b ON b.id = rs.book_id
         WHERE rs.user_id = ?
           AND (rs.started_at IS NOT NULL OR rs.finished_at IS NOT NULL)",
    )
    .bind(user_id)
    .fetch_all(db)
    .await?;

    let session_periods: Vec<HistPeriod> = sqlx::query_as(
        "SELECT s.book_id, b.title, b.page_count, s.started_at, s.finished_at, 'read' AS status
         FROM reading_sessions s
         JOIN books b ON b.id = s.book_id
         WHERE s.user_id = ?
           AND (s.started_at IS NOT NULL OR s.finished_at IS NOT NULL)",
    )
    .bind(user_id)
    .fetch_all(db)
    .await
    .unwrap_or_default();

    // Avoid duplicating the exact same (book_id, started_at, finished_at) across reading_states & reading_sessions.
    let mut seen_periods: HashSet<(String, Option<String>, Option<String>)> = HashSet::new();
    periods.extend(session_periods);

    let mut historical_speeds: Vec<BookSpeedEntry> = Vec::new();
    for p in periods {
        if !seen_periods.insert((p.book_id.clone(), p.started_at.clone(), p.finished_at.clone())) {
            continue;
        }
        let has_explicit = books_with_logs.contains_key(&p.book_id);
        let started = p.started_at.as_deref().and_then(parse_date);
        let finished = p.finished_at.as_deref().and_then(parse_date);
        let total_pages = p.page_count.filter(|&v| v > 0);

        // Spread historical book across its reading range if it doesn't already have explicit reading_logs.
        if !has_explicit {
            match (started, finished) {
                (Some(s), Some(f)) if f >= s => {
                    let span_days = (f - s).num_days() + 1;
                    if span_days <= 180 {
                        let per_day = total_pages
                            .map(|pg| (pg as f64 / span_days as f64).max(1.0))
                            .unwrap_or(20.0);
                        let mut cur = s;
                        while cur <= f {
                            if cur <= today_date {
                                let acc = all_days.entry(cur).or_default();
                                acc.pages += per_day;
                                acc.estimated_entries += 1;
                            }
                            cur += Duration::days(1);
                        }
                    } else {
                        // Very long span (>6 months): mark start & finish days so we don't paint solid green.
                        for d in [s, f] {
                            if d <= today_date {
                                let acc = all_days.entry(d).or_default();
                                acc.pages += total_pages.map(|pg| (pg as f64) / 2.0).unwrap_or(25.0);
                                acc.estimated_entries += 1;
                            }
                        }
                    }
                }
                (_, Some(f)) if f <= today_date => {
                    let acc = all_days.entry(f).or_default();
                    acc.pages += total_pages.unwrap_or(30) as f64;
                    acc.estimated_entries += 1;
                }
                (Some(s), None) if p.status == "reading" && s <= today_date => {
                    let acc = all_days.entry(s).or_default();
                    acc.pages += 20.0;
                    acc.estimated_entries += 1;
                }
                _ => {}
            }
        }

        // Erst später protokolliert: Die Tage vor dem ersten Eintrag bleiben geschätzt erhalten,
        // sonst verschwände der Lesebeginn, sobald der erste echte Eintrag dazukommt.
        if let (Some((Some(first_log), logged)), Some(s)) = (books_with_logs.get(&p.book_id), started) {
            if s < *first_log {
                match finished {
                    Some(f) if f >= *first_log => {
                        let gap_days = (*first_log - s).num_days();
                        let rest = total_pages.unwrap_or(0) - logged;
                        if rest > 0 && gap_days <= 180 {
                            for i in 0..gap_days {
                                let acc = all_days.entry(s + Duration::days(i)).or_default();
                                acc.pages += rest as f64 / gap_days as f64;
                                acc.estimated_entries += 1;
                            }
                        }
                    }
                    None if p.status == "reading" => {
                        let acc = all_days.entry(s).or_default();
                        acc.pages += 20.0;
                        acc.estimated_entries += 1;
                    }
                    _ => {}
                }
            }
        }

        // Also build historical speed entry if no explicit logs exist for this book.
        if !has_explicit {
            if let (Some(s), Some(f)) = (started, finished) {
                if f >= s {
                    let span_days = (f - s).num_days() + 1;
                    let pages = total_pages.unwrap_or(0);
                    let ppd = if pages > 0 {
                        Some(((pages as f64 / span_days as f64) * 10.0).round() / 10.0)
                    } else {
                        None
                    };
                    historical_speeds.push(BookSpeedEntry {
                        book_id: p.book_id,
                        title: p.title,
                        days_active: span_days,
                        total_pages: pages,
                        total_minutes: 0,
                        pages_per_hour: None,
                        pages_per_day: ppd,
                        first_date: s.format("%Y-%m-%d").to_string(),
                        last_date: f.format("%Y-%m-%d").to_string(),
                    });
                }
            }
        }
    }

    let all_dates_raw: Vec<String> = all_days.keys().map(|d| d.format("%Y-%m-%d").to_string()).collect();
    let (current_streak, longest_streak) = compute_streaks(&all_dates_raw, today_date);

    let (today_pages, today_minutes, today_entries) = all_days
        .get(&today_date)
        .map(|a| (a.pages.round() as i64, a.minutes, a.explicit_entries + a.estimated_entries))
        .unwrap_or((0, 0, 0));

    let daily: Vec<DailyActivity> = all_days
        .range(window_start..=window_end)
        .map(|(d, a)| {
            let pages_i = a.pages.round() as i64;
            let entries = a.explicit_entries + a.estimated_entries;
            let score = pages_i + a.minutes;
            let level = if score <= 0 && entries == 0 {
                0
            } else if score < 15 {
                1
            } else if score < 40 {
                2
            } else if score < 90 {
                3
            } else {
                4
            };
            DailyActivity {
                date: d.format("%Y-%m-%d").to_string(),
                pages: pages_i,
                minutes: a.minutes,
                entries,
                estimated: a.explicit_entries == 0 && a.estimated_entries > 0,
                level,
            }
        })
        .collect();

    let recent: Vec<ReadingLogItem> = sqlx::query_as(
        "SELECT l.id, l.book_id, b.title AS book_title, l.log_date, l.pages_read, l.minutes_read, l.source, l.note, l.created_at
         FROM reading_logs l
         LEFT JOIN books b ON b.id = l.book_id
         WHERE l.user_id = ?
         ORDER BY l.log_date DESC, l.created_at DESC
         LIMIT 25",
    )
    .bind(user_id)
    .fetch_all(db)
    .await?;

    #[derive(FromRow)]
    struct SpeedRow {
        book_id: String,
        title: String,
        days_active: i64,
        total_pages: i64,
        total_minutes: i64,
        first_date: String,
        last_date: String,
    }
    let speed_rows: Vec<SpeedRow> = sqlx::query_as(
        "SELECT l.book_id, b.title,
                COUNT(DISTINCT l.log_date) AS days_active,
                SUM(l.pages_read) AS total_pages,
                SUM(l.minutes_read) AS total_minutes,
                MIN(l.log_date) AS first_date,
                MAX(l.log_date) AS last_date
         FROM reading_logs l
         JOIN books b ON b.id = l.book_id
         WHERE l.user_id = ? AND l.book_id IS NOT NULL
         GROUP BY l.book_id, b.title
         ORDER BY last_date DESC
         LIMIT 20",
    )
    .bind(user_id)
    .fetch_all(db)
    .await?;

    let mut book_speeds: Vec<BookSpeedEntry> = speed_rows
        .into_iter()
        .map(|s| {
            let pph = if s.total_pages > 0 && s.total_minutes >= 5 {
                Some(((s.total_pages as f64) / (s.total_minutes as f64 / 60.0) * 10.0).round() / 10.0)
            } else {
                None
            };
            let ppd = if s.total_pages > 0 && s.days_active > 0 {
                Some(((s.total_pages as f64 / s.days_active as f64) * 10.0).round() / 10.0)
            } else {
                None
            };
            BookSpeedEntry {
                book_id: s.book_id,
                title: s.title,
                days_active: s.days_active,
                total_pages: s.total_pages,
                total_minutes: s.total_minutes,
                pages_per_hour: pph,
                pages_per_day: ppd,
                first_date: s.first_date,
                last_date: s.last_date,
            }
        })
        .collect();

    book_speeds.extend(historical_speeds);
    book_speeds.sort_by(|a, b| b.last_date.cmp(&a.last_date));
    book_speeds.truncate(20);

    Ok(ActivitySummary {
        year,
        today: today_str,
        today_pages,
        today_minutes,
        today_entries,
        current_streak,
        longest_streak,
        total_reading_days: all_dates_raw.len() as i64,
        daily,
        recent,
        book_speeds,
    })
}

fn compute_streaks(dates_raw: &[String], today_date: NaiveDate) -> (i64, i64) {
    let mut parsed: Vec<NaiveDate> = dates_raw
        .iter()
        .filter_map(|s| parse_date(s))
        .collect();
    parsed.sort();
    parsed.dedup();
    if parsed.is_empty() {
        return (0, 0);
    }

    let mut longest = 1i64;
    let mut run = 1i64;
    for win in parsed.windows(2) {
        if (win[1] - win[0]).num_days() == 1 {
            run += 1;
            if run > longest {
                longest = run;
            }
        } else {
            run = 1;
        }
    }

    let set: HashSet<NaiveDate> = parsed.into_iter().collect();
    let mut cursor = if set.contains(&today_date) {
        today_date
    } else if set.contains(&(today_date - Duration::days(1))) {
        today_date - Duration::days(1)
    } else {
        return (0, longest);
    };
    let mut current = 0i64;
    while set.contains(&cursor) {
        current += 1;
        cursor -= Duration::days(1);
    }
    (current, longest.max(current))
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;

    #[test]
    fn streaks_compute_current_and_longest() {
        let today = NaiveDate::from_ymd_opt(2026, 12, 7).unwrap();
        let dates = vec![
            "2026-11-01".into(),
            "2026-11-02".into(),
            "2026-11-03".into(),
            "2026-11-04".into(),
            "2026-12-05".into(),
            "2026-12-06".into(),
            "2026-12-07".into(),
        ];
        assert_eq!(compute_streaks(&dates, today), (3, 4));

        // Still keeps active streak if user read yesterday (today not yet logged).
        let yesterday_only = vec!["2026-12-05".into(), "2026-12-06".into()];
        assert_eq!(compute_streaks(&yesterday_only, today), (2, 2));

        // Broken if last reading day was 2 days ago.
        let broken = vec!["2026-12-04".into(), "2026-12-05".into()];
        assert_eq!(compute_streaks(&broken, today), (0, 2));
    }

    #[tokio::test]
    async fn retroactive_heatmap_populates_past_books_and_years() {
        let db = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::migrate!("./migrations").run(&db).await.unwrap();

        let uid: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES ('hist') RETURNING id")
            .fetch_one(&db)
            .await
            .unwrap();

        sqlx::query(
            "INSERT INTO books (id, title, authors, page_count, created_at, updated_at)
             VALUES ('b-2024', 'Dune', '[\"Frank Herbert\"]', 600, '2024-03-01', '2024-03-01')",
        )
        .execute(&db)
        .await
        .unwrap();

        sqlx::query(
            "INSERT INTO reading_states (user_id, book_id, status, started_at, finished_at, updated_at)
             VALUES (?, 'b-2024', 'read', '2024-03-01', '2024-03-06', '2024-03-06')",
        )
        .bind(uid)
        .execute(&db)
        .await
        .unwrap();

        let sum = get_summary(&db, uid, 365, Some(2024)).await.unwrap();
        assert_eq!(sum.year, Some(2024));
        assert_eq!(sum.daily.len(), 6);
        assert!(sum.daily.iter().all(|d| d.estimated && d.pages == 100 && d.level == 4));
        assert_eq!(sum.longest_streak, 6);
        assert_eq!(sum.book_speeds.len(), 1);
        assert_eq!(sum.book_speeds[0].pages_per_day, Some(100.0));
    }

    async fn db_with_book(status: &str, started: &str, finished: Option<&str>) -> (SqlitePool, i64) {
        let db = SqlitePoolOptions::new().max_connections(1).connect("sqlite::memory:").await.unwrap();
        sqlx::migrate!("./migrations").run(&db).await.unwrap();
        let uid: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES ('gap') RETURNING id")
            .fetch_one(&db)
            .await
            .unwrap();
        sqlx::query("INSERT INTO books (id, title, authors, page_count, created_at, updated_at) VALUES ('b', 'Papier', '[]', 300, '2024-03-01', '2024-03-01')")
            .execute(&db)
            .await
            .unwrap();
        sqlx::query("INSERT INTO reading_states (user_id, book_id, status, started_at, finished_at, updated_at) VALUES (?, 'b', ?, ?, ?, '2024-03-01')")
            .bind(uid)
            .bind(status)
            .bind(started)
            .bind(finished)
            .execute(&db)
            .await
            .unwrap();
        (db, uid)
    }

    #[tokio::test]
    async fn first_log_keeps_the_start_day() {
        let (db, uid) = db_with_book("reading", "2024-03-04", None).await;
        let mut conn = db.acquire().await.unwrap();
        apply_page_change(&mut conn, uid, "b", "2024-03-05", 30).await.unwrap();
        drop(conn);
        let sum = get_summary(&db, uid, 365, Some(2024)).await.unwrap();
        let days: Vec<_> = sum.daily.iter().map(|d| (d.date.as_str(), d.pages, d.estimated)).collect();
        assert_eq!(days, vec![("2024-03-04", 20, true), ("2024-03-05", 30, false)]);
    }

    #[tokio::test]
    async fn finished_book_spreads_only_unlogged_pages_before_first_log() {
        let (db, uid) = db_with_book("read", "2024-03-01", Some("2024-03-03")).await;
        let mut conn = db.acquire().await.unwrap();
        apply_page_change(&mut conn, uid, "b", "2024-03-03", 100).await.unwrap();
        drop(conn);
        let sum = get_summary(&db, uid, 365, Some(2024)).await.unwrap();
        assert_eq!(sum.daily.iter().map(|d| d.pages).collect::<Vec<_>>(), vec![100, 100, 100]);
    }

    #[test]
    fn page_change_counts_progress_but_not_cataloguing() {
        assert_eq!(page_change("reading", Some(40), "reading", Some(62), false, true), 22);
        assert_eq!(page_change("reading", Some(62), "reading", Some(60), false, true), -2);
        assert_eq!(page_change("reading", None, "reading", Some(35), false, false), 35);
        assert_eq!(page_change("reading", None, "reading", Some(350), false, false), 200);
        assert_eq!(page_change("reading", None, "reading", Some(35), false, true), 0);
        assert_eq!(page_change("reading", Some(280), "read", Some(300), true, true), 20);
        assert_eq!(page_change("reading", Some(280), "read", Some(300), false, true), 0);
        assert_eq!(page_change("unread", None, "read", Some(300), true, false), 0);
        assert_eq!(page_change("reading", Some(50), "unread", None, false, true), 0);
    }
}
