//! Per-user sync tokens (user-scoped OPDS & KOSync) and daily reading activity logs
//! (powers the minimalist Dashboard Quick-Action, GitHub-style Heatmap, Streaks & reading speed).

use std::collections::{BTreeMap, HashSet};

use chrono::{Duration, NaiveDate};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::{FromRow, SqlitePool};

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
    pub first_date: String,
    pub last_date: String,
}

#[derive(Debug, Serialize)]
pub struct ActivitySummary {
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

pub async fn delete_log(db: &SqlitePool, user_id: i64, log_id: &str) -> AppResult<()> {
    let res = sqlx::query("DELETE FROM reading_logs WHERE id = ? AND user_id = ?")
        .bind(log_id)
        .bind(user_id)
        .execute(db)
        .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    Ok(())
}

pub async fn get_summary(db: &SqlitePool, user_id: i64, days: i64) -> AppResult<ActivitySummary> {
    let today_str = today();
    let today_date = parse_date(&today_str).unwrap_or_else(|| chrono::Local::now().date_naive());
    let span = days.clamp(30, 730);
    let since_str = (today_date - Duration::days(span)).format("%Y-%m-%d").to_string();

    #[derive(FromRow)]
    struct DayRow {
        log_date: String,
        pages: i64,
        minutes: i64,
        entries: i64,
    }

    let day_rows: Vec<DayRow> = sqlx::query_as(
        "SELECT log_date, SUM(pages_read) AS pages, SUM(minutes_read) AS minutes, COUNT(*) AS entries
         FROM reading_logs
         WHERE user_id = ? AND log_date >= ?
         GROUP BY log_date
         ORDER BY log_date ASC",
    )
    .bind(user_id)
    .bind(&since_str)
    .fetch_all(db)
    .await?;

    // All distinct active dates (for accurate all-time streak & total days).
    let all_dates_raw: Vec<String> = sqlx::query_scalar(
        "SELECT DISTINCT log_date FROM reading_logs WHERE user_id = ? ORDER BY log_date ASC",
    )
    .bind(user_id)
    .fetch_all(db)
    .await?;
    let (current_streak, longest_streak) = compute_streaks(&all_dates_raw, today_date);

    let mut day_map: BTreeMap<String, DayRow> = BTreeMap::new();
    for r in day_rows {
        day_map.insert(r.log_date.clone(), r);
    }

    let (today_pages, today_minutes, today_entries) = day_map
        .get(&today_str)
        .map(|r| (r.pages, r.minutes, r.entries))
        .unwrap_or((0, 0, 0));

    let daily: Vec<DailyActivity> = day_map
        .into_values()
        .map(|r| {
            // Intensity score combines pages and minutes (e.g. 20 pages or 20 min => level 2, 80+ => level 4).
            let score = r.pages + r.minutes;
            let level = if score <= 0 && r.entries == 0 {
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
                date: r.log_date,
                pages: r.pages,
                minutes: r.minutes,
                entries: r.entries,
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
         LIMIT 15",
    )
    .bind(user_id)
    .fetch_all(db)
    .await?;

    let book_speeds = speed_rows
        .into_iter()
        .map(|s| {
            let pph = if s.total_pages > 0 && s.total_minutes >= 5 {
                Some(((s.total_pages as f64) / (s.total_minutes as f64 / 60.0) * 10.0).round() / 10.0)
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
                first_date: s.first_date,
                last_date: s.last_date,
            }
        })
        .collect();

    Ok(ActivitySummary {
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
}
