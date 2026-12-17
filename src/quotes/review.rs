//! Zitate wiederholen (Spaced Repetition): feste Abstände je Stufe, Tageslimit und nur eigene Zitate.
//! Datumsangaben kommen als lokaler Tag (`YYYY-MM-DD`) von außen, damit die Logik testbar bleibt.

use chrono::Days;
use serde::Serialize;
use sqlx::SqlitePool;

use crate::{
    error::{AppError, AppResult},
    util::parse_date,
};

/// Abstände in Tagen je Stufe: Stufe 0 = 1 Tag, Stufe 5 = 90 Tage.
pub const REVIEW_INTERVALS: [i64; 6] = [1, 3, 7, 16, 35, 90];
/// Höchstens so viele Zitate pro lokalem Tag.
pub const DAILY_REVIEW_LIMIT: i64 = 5;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReviewResult {
    Again,
    Known,
}

impl ReviewResult {
    pub fn parse(raw: &str) -> AppResult<Self> {
        match raw.trim() {
            "again" => Ok(Self::Again),
            "known" => Ok(Self::Known),
            _ => Err(AppError::bad("Unbekanntes Ergebnis.")),
        }
    }
}

/// Neue Stufe nach einer Antwort. `None` = Zitat wurde noch nie wiederholt (zählt wie Stufe 0).
/// „Bald wieder“ setzt auf Stufe 0, „Kenne ich“ geht eine Stufe weiter (höchstens Stufe 5).
pub fn next_stage(current: Option<i64>, result: ReviewResult) -> i64 {
    match result {
        ReviewResult::Again => 0,
        ReviewResult::Known => match current {
            None => 1,
            Some(stage) => (stage + 1).min(REVIEW_INTERVALS.len() as i64 - 1),
        },
    }
}

/// Fälligkeitsdatum: `today` plus Abstand der Stufe.
pub fn due_date_for(today: &str, stage: i64) -> AppResult<String> {
    let day = parse_date(today).ok_or_else(|| AppError::bad("Ungültiges Datum."))?;
    let idx = stage.clamp(0, REVIEW_INTERVALS.len() as i64 - 1) as usize;
    let due = day
        .checked_add_days(Days::new(REVIEW_INTERVALS[idx] as u64))
        .ok_or_else(|| AppError::bad("Ungültiges Datum."))?;
    Ok(due.format("%Y-%m-%d").to_string())
}

#[derive(Debug, Serialize, Clone)]
pub struct ReviewItem {
    pub id: String,
    pub quote_text: String,
    pub note: Option<String>,
    pub book_id: String,
    pub book_title: String,
    pub book_authors: Vec<String>,
    pub page_ref: Option<String>,
    /// Stufe 0 bei neuen Zitaten (ohne Eintrag).
    pub stage: i64,
    pub is_new: bool,
    pub due_on: Option<String>,
}

#[derive(Debug, Serialize, Clone)]
pub struct ReviewQueue {
    /// Höchstens so viele Zitate, wie heute noch übrig sind (Tageslimit minus erledigte).
    pub items: Vec<ReviewItem>,
    pub done_today: i64,
    /// Alle heute fälligen Zitate, auch die über das Tageslimit hinaus.
    pub due_total: i64,
    pub daily_limit: i64,
}

#[derive(Debug, Serialize, Clone)]
pub struct ReviewRecorded {
    pub stage: i64,
    pub due_on: String,
}

#[derive(sqlx::FromRow)]
struct DueRow {
    id: String,
    quote_text: String,
    note: Option<String>,
    book_id: String,
    book_title: String,
    book_authors: String,
    page_ref: Option<String>,
    stage: Option<i64>,
    due_on: Option<String>,
}

/// Fällige Zitate des Nutzers für den lokalen Tag `today`: erst überfällige (älteste zuerst),
/// dann neue Zitate. Zitate und Reader-Markierungen zählen, sofern ein Text vorhanden ist.
pub async fn review_queue(db: &SqlitePool, user_id: i64, today: &str) -> AppResult<ReviewQueue> {
    let vis = crate::visibility::accessible("b", user_id);
    let sql = format!(
        r#"
        SELECT q.id, q.quote_text, q.note, q.book_id, b.title AS book_title,
               b.authors AS book_authors, q.page_ref, r.stage, r.due_on
        FROM book_quotes q
        JOIN books b ON b.id = q.book_id
        LEFT JOIN quote_reviews r ON r.user_id = q.user_id AND r.quote_id = q.id
        WHERE q.user_id = ?
          AND {vis}
          AND TRIM(q.quote_text) != ''
          AND (r.quote_id IS NULL OR r.due_on <= ?)
        ORDER BY (r.quote_id IS NULL) ASC, r.due_on ASC, q.created_at ASC
        "#
    );
    let rows: Vec<DueRow> = sqlx::query_as(sqlx::AssertSqlSafe(sql.as_str())).bind(user_id).bind(today).fetch_all(db).await?;
    let done_today: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM quote_reviews WHERE user_id = ? AND last_seen_on = ?",
    )
    .bind(user_id)
    .bind(today)
    .fetch_one(db)
    .await?;

    let due_total = rows.len() as i64;
    let remaining = (DAILY_REVIEW_LIMIT - done_today).max(0) as usize;
    let items = rows
        .into_iter()
        .take(remaining)
        .map(|r| ReviewItem {
            id: r.id,
            quote_text: r.quote_text,
            note: r.note,
            book_id: r.book_id,
            book_title: r.book_title,
            book_authors: serde_json::from_str(&r.book_authors).unwrap_or_default(),
            page_ref: r.page_ref,
            stage: r.stage.unwrap_or(0),
            is_new: r.stage.is_none(),
            due_on: r.due_on,
        })
        .collect();

    Ok(ReviewQueue { items, done_today, due_total, daily_limit: DAILY_REVIEW_LIMIT })
}

/// Speichert eine Antwort. Nur eigene Zitate mit Text und sichtbarem Buch, sonst 404.
pub async fn record_review(
    db: &SqlitePool,
    user_id: i64,
    quote_id: &str,
    result: ReviewResult,
    today: &str,
) -> AppResult<ReviewRecorded> {
    let vis = crate::visibility::accessible("b", user_id);
    let owned: Option<i64> = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
        "SELECT 1 FROM book_quotes q JOIN books b ON b.id = q.book_id
         WHERE q.id = ? AND q.user_id = ? AND {vis} AND TRIM(q.quote_text) != ''"
    )))
    .bind(quote_id)
    .bind(user_id)
    .fetch_optional(db)
    .await?;
    if owned.is_none() {
        return Err(AppError::NotFound);
    }

    let current: Option<i64> = sqlx::query_scalar(
        "SELECT stage FROM quote_reviews WHERE user_id = ? AND quote_id = ?",
    )
    .bind(user_id)
    .bind(quote_id)
    .fetch_optional(db)
    .await?;

    let stage = next_stage(current, result);
    let due_on = due_date_for(today, stage)?;
    sqlx::query(
        "INSERT INTO quote_reviews (user_id, quote_id, stage, due_on, last_seen_on)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (user_id, quote_id) DO UPDATE SET
           stage = excluded.stage, due_on = excluded.due_on, last_seen_on = excluded.last_seen_on",
    )
    .bind(user_id)
    .bind(quote_id)
    .bind(stage)
    .bind(&due_on)
    .bind(today)
    .execute(db)
    .await?;

    Ok(ReviewRecorded { stage, due_on })
}
