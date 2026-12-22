use std::{collections::HashMap, sync::{Mutex, OnceLock}, time::{Duration as StdDuration, Instant}};
use chrono::{Duration, NaiveDate};
use serde::Serialize;
use sqlx::SqlitePool;
use crate::{error::AppResult, util::parse_date};

// ─── LESEZEIT PRO BUCH (T86) ───

/// Auswertungsfenster für das persönliche Lesetempo.
pub const PACE_WINDOW_DAYS: i64 = 180;
/// Mindestens so viele brauchbare Leselogs, sonst Standardwert.
const PACE_MIN_LOGS: usize = 3;
/// Mindestens so viele gelesene Minuten in brauchbaren Logs, sonst Standardwert.
const PACE_MIN_MINUTES: f64 = 60.0;
/// Standardtempo in Seiten pro Minute (mit Hinweis „geschätzt“).
const PACE_DEFAULT_PPM: f64 = 1.0;
/// Plausible Grenzen in Seiten pro Minute; darüber oder darunter gilt ein Log als Ausreißer.
const PACE_MIN_RATE: f64 = 0.05;
const PACE_MAX_RATE: f64 = 10.0;
/// Untergrenze für das Tagestempo (gleiche Regel wie `backlog.basis_pages_per_day`).
const PACE_DEFAULT_PPD: f64 = 25.0;
/// Fenster für das aktuelle Tagestempo.
const RECENT_DAYS: i64 = 28;
/// Pro Nutzer zwischengespeichert; zusätzlich bei jedem Leselog invalidiert.
const PACE_CACHE_TTL: StdDuration = StdDuration::from_secs(600);

/// Persönliches Lesetempo eines Nutzers.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct ReadingPace {
    /// Seiten pro Minute (gewichteter Median aus den Leselogs).
    pub pages_per_minute: f64,
    /// `true`, wenn zu wenig Daten vorliegen und der Standardwert gilt.
    pub estimated: bool,
    /// Tagestempo in Seiten pro Tag, wie `basis_pages_per_day` in der Statistik.
    pub pages_per_day: f64,
}

/// Lesezeit eines Buchs. Gesamt- und Restzeit in Minuten, Fertig-Datum als JJJJ-MM-TT.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ReadingTime {
    pub total_minutes: i64,
    /// Restzeit; fehlt bei gelesenen oder abgebrochenen Büchern.
    pub left_minutes: Option<i64>,
    /// Voraussichtliches Fertig-Datum aus dem Tagestempo.
    pub finish_date: Option<String>,
    /// Das Tempo ist ein Standardwert.
    pub estimated: bool,
}

/// Gewichteter Median der Seiten pro Minute. Gewicht ist die Lesedauer, Ausreißer fallen weg.
/// Eingabe: (gelesene Seiten, gelesene Minuten) je Log. Rückgabe: (Seiten pro Minute, geschätzt).
pub fn pages_per_minute_from_logs(logs: &[(i64, i64)]) -> (f64, bool) {
    let mut rates: Vec<(f64, f64)> = logs
        .iter()
        .filter(|(p, m)| *p > 0 && *m > 0)
        .map(|(p, m)| (*p as f64 / *m as f64, *m as f64))
        .filter(|(rate, _)| (PACE_MIN_RATE..=PACE_MAX_RATE).contains(rate))
        .collect();
    let total_minutes: f64 = rates.iter().map(|(_, w)| w).sum();
    if rates.len() < PACE_MIN_LOGS || total_minutes < PACE_MIN_MINUTES {
        return (PACE_DEFAULT_PPM, true);
    }
    rates.sort_by(|a, b| a.0.total_cmp(&b.0));
    let half = total_minutes / 2.0;
    let mut acc = 0.0;
    for (rate, weight) in &rates {
        acc += weight;
        if acc >= half {
            return (*rate, false);
        }
    }
    (rates.last().map(|r| r.0).unwrap_or(PACE_DEFAULT_PPM), false)
}

/// Rechenweg für ein Buch. `None`, wenn keine Seitenzahl bekannt ist.
pub fn book_reading_time(
    page_count: Option<i64>,
    current_page: Option<i64>,
    status: &str,
    pace: &ReadingPace,
    today: NaiveDate,
) -> Option<ReadingTime> {
    let pages = page_count.filter(|&p| p > 0)?;
    let ppm = pace.pages_per_minute.max(f64::MIN_POSITIVE);
    let mut out = ReadingTime {
        total_minutes: (pages as f64 / ppm).round() as i64,
        left_minutes: None,
        finish_date: None,
        estimated: pace.estimated,
    };
    if status == "read" || status == "abandoned" {
        return Some(out);
    }
    let read = current_page.unwrap_or(0).clamp(0, pages);
    let left = pages - read;
    if left == 0 {
        return Some(out);
    }
    out.left_minutes = Some((left as f64 / ppm).round() as i64);
    if pace.pages_per_day > 0.0 {
        let days = (left as f64 / pace.pages_per_day).ceil().max(1.0) as i64;
        out.finish_date = Some((today + Duration::days(days)).format("%Y-%m-%d").to_string());
    }
    Some(out)
}

/// Aktuelles Tagestempo. `None` bei weniger als drei Lesetagen oder unter zwei Seiten am Tag.
/// Gerechnet wird ab dem ersten Eintrag im Fenster, mindestens über eine Woche.
pub fn recent_pages_per_day(pages: i64, active_days: i64, first: Option<NaiveDate>, today: NaiveDate) -> Option<f64> {
    let span = ((today - first?).num_days() + 1).clamp(7, RECENT_DAYS);
    let ppd = pages as f64 / span as f64;
    (active_days >= 3 && ppd >= 2.0).then_some(ppd)
}

fn pace_cache() -> &'static Mutex<HashMap<i64, (Instant, ReadingPace)>> {
    static CACHE: OnceLock<Mutex<HashMap<i64, (Instant, ReadingPace)>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Verwirft das zwischengespeicherte Tempo eines Nutzers (nach Leselog anlegen oder löschen).
pub fn invalidate_pace(user_id: i64) {
    if let Ok(mut cache) = pace_cache().lock() {
        cache.remove(&user_id);
    }
}

/// Persönliches Tempo: eine Abfrage für Leselogs, eine für abgeschlossene Bücher, danach gecacht.
pub async fn reading_pace(db: &SqlitePool, user_id: i64) -> AppResult<ReadingPace> {
    if let Ok(cache) = pace_cache().lock() {
        if let Some((at, pace)) = cache.get(&user_id) {
            if at.elapsed() < PACE_CACHE_TTL {
                return Ok(*pace);
            }
        }
    }

    let since = (chrono::Local::now().date_naive() - Duration::days(PACE_WINDOW_DAYS))
        .format("%Y-%m-%d")
        .to_string();
    let logs: Vec<(i64, i64)> = sqlx::query_as(
        "SELECT pages_read, minutes_read FROM reading_logs
         WHERE user_id = ? AND log_date >= ? AND pages_read > 0 AND minutes_read > 0",
    )
    .bind(user_id)
    .bind(&since)
    .fetch_all(db)
    .await?;
    let (pages_per_minute, estimated) = pages_per_minute_from_logs(&logs);

    // Tagestempo wie in `compute`: Seiten abgeschlossener Bücher geteilt durch Lesetage.
    let finished_sql = format!(
        "SELECT b.page_count, rs.started_at, rs.finished_at
         FROM reading_states rs JOIN books b ON b.id = rs.book_id
         WHERE rs.user_id = ? AND rs.status = 'read' AND b.page_count > 0
           AND rs.started_at IS NOT NULL AND rs.finished_at IS NOT NULL AND {}",
        crate::visibility::own("b", user_id)
    );
    let finished: Vec<(i64, String, String)> = sqlx::query_as(sqlx::AssertSqlSafe(finished_sql.as_str())).bind(user_id).fetch_all(db).await?;
    let (mut pages_sum, mut days_sum) = (0i64, 0i64);
    for (pages, started, finished) in finished {
        if let (Some(s), Some(f)) = (parse_date(&started), parse_date(&finished)) {
            if f >= s {
                pages_sum += pages;
                days_sum += (f - s).num_days() + 1;
            }
        }
    }
    let basis = if days_sum > 0 { pages_sum as f64 / days_sum as f64 } else { 0.0 };
    let average = if basis >= 2.0 { basis } else { PACE_DEFAULT_PPD };

    // Das aktuelle Tempo zählt mehr als alte Bücher: Seiten der letzten vier Wochen je Kalendertag.
    let now = chrono::Local::now().date_naive();
    let recent_since = (now - Duration::days(RECENT_DAYS - 1)).format("%Y-%m-%d").to_string();
    let recent: (i64, i64, Option<String>) = sqlx::query_as(
        "SELECT COALESCE(SUM(pages_read), 0), COUNT(DISTINCT log_date), MIN(log_date) FROM reading_logs
         WHERE user_id = ? AND log_date >= ? AND log_date <= ? AND pages_read > 0",
    )
    .bind(user_id)
    .bind(&recent_since)
    .bind(now.format("%Y-%m-%d").to_string())
    .fetch_one(db)
    .await?;
    let pages_per_day = recent_pages_per_day(recent.0, recent.1, recent.2.as_deref().and_then(parse_date), now)
        .unwrap_or(average);

    let pace = ReadingPace { pages_per_minute, estimated, pages_per_day };
    if let Ok(mut cache) = pace_cache().lock() {
        cache.insert(user_id, (Instant::now(), pace));
    }
    Ok(pace)
}

/// Setzt `reading_time` bei allen Büchern. Nur für Antworten an den eigenen Nutzer aufrufen.
pub async fn attach_reading_time(db: &SqlitePool, user_id: i64, books: &mut [crate::books::BookSummary]) -> AppResult<()> {
    if books.is_empty() {
        return Ok(());
    }
    let pace = reading_pace(db, user_id).await?;
    let today = chrono::Local::now().date_naive();
    for b in books.iter_mut() {
        b.reading_time = book_reading_time(b.page_count, b.current_page, &b.status, &pace, today);
    }
    Ok(())
}

