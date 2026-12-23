use sqlx::SqlitePool;

use crate::{
    error::{AppError, AppResult},
    util::{clean, new_id, now_iso},
};

use super::*;

pub async fn create_session(
    db: &SqlitePool,
    user_id: i64,
    book_id: &str,
    input: SessionInput,
) -> AppResult<ReadingSession> {
    use crate::util::parse_date;

    let exists: Option<String> = sqlx::query_scalar("SELECT id FROM books WHERE id = ?")
        .bind(book_id)
        .fetch_optional(db)
        .await?;
    if exists.is_none() {
        return Err(AppError::NotFound);
    }

    let started = clean(input.started_at);
    let finished = clean(input.finished_at);
    for (label, value) in [("Beginn", &started), ("Ende", &finished)] {
        if let Some(v) = value {
            if parse_date(v).is_none() {
                return Err(AppError::bad(format!("Das Datum für {label} ist ungültig.")));
            }
        }
    }
    if let (Some(s), Some(f)) = (started.as_deref().and_then(parse_date), finished.as_deref().and_then(parse_date)) {
        if f < s {
            return Err(AppError::bad("Das Enddatum liegt vor dem Beginn."));
        }
    }
    if let Some(r) = input.rating {
        if !(2..=10).contains(&r) {
            return Err(AppError::bad("Die Bewertung muss zwischen 1 und 5 Sternen liegen."));
        }
    }
    let notes = clean(input.notes).map(|s| s.chars().take(1000).collect::<String>());
    let id = new_id();
    let now = now_iso();

    sqlx::query(
        "INSERT INTO reading_sessions (id, user_id, book_id, started_at, finished_at, rating, notes, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(user_id)
    .bind(book_id)
    .bind(&started)
    .bind(&finished)
    .bind(input.rating)
    .bind(&notes)
    .bind(&now)
    .execute(db)
    .await?;

    Ok(ReadingSession {
        id,
        started_at: started,
        finished_at: finished,
        rating: input.rating,
        notes,
        created_at: now,
    })
}

pub async fn delete_session(db: &SqlitePool, user_id: i64, book_id: &str, session_id: &str) -> AppResult<()> {
    let res = sqlx::query("DELETE FROM reading_sessions WHERE id = ? AND user_id = ? AND book_id = ?")
        .bind(session_id)
        .bind(user_id)
        .bind(book_id)
        .execute(db)
        .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    Ok(())
}

/// Archives the current completed read into reading_sessions (if not already recorded) and starts a fresh re-read.
pub async fn start_reread(db: &SqlitePool, user_id: i64, book_id: &str) -> AppResult<BookDetail> {
    use crate::util::today;

    let cur = summary(db, user_id, book_id).await?;
    let now = now_iso();
    if cur.status == "read" {
        let already: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM reading_sessions
             WHERE user_id = ? AND book_id = ? AND COALESCE(finished_at, '') = COALESCE(?, '')",
        )
        .bind(user_id)
        .bind(book_id)
        .bind(&cur.finished_at)
        .fetch_one(db)
        .await
        .unwrap_or(0);
        if already == 0 {
            let _ = sqlx::query(
                "INSERT INTO reading_sessions (id, user_id, book_id, started_at, finished_at, rating, notes, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, NULL, ?)",
            )
            .bind(new_id())
            .bind(user_id)
            .bind(book_id)
            .bind(&cur.started_at)
            .bind(&cur.finished_at)
            .bind(cur.rating)
            .bind(&now)
            .execute(db)
            .await;
        }
    }

    let start_day = today();
    sqlx::query(
        "INSERT INTO reading_states (user_id, book_id, status, started_at, finished_at, current_page, updated_at)
         VALUES (?, ?, 'reading', ?, NULL, 0, ?)
         ON CONFLICT(user_id, book_id) DO UPDATE SET
            status = 'reading',
            started_at = excluded.started_at,
            finished_at = NULL,
            current_page = 0,
            page_debt = 0,
            updated_at = excluded.updated_at",
    )
    .bind(user_id)
    .bind(book_id)
    .bind(&start_day)
    .bind(&now)
    .execute(db)
    .await?;

    detail(db, user_id, book_id).await
}
