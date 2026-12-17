use std::sync::atomic::{AtomicBool, Ordering};

use serde::{Deserialize, Serialize};
use sqlx::{FromRow, SqlitePool};

use crate::{
    error::{AppError, AppResult},
    util::{clean, new_id, now_iso},
};

use super::*;

static QUEUE_RUNNING: AtomicBool = AtomicBool::new(false);

pub(super) struct RunGuard;

impl RunGuard {
    pub(super) fn acquire() -> Option<Self> {
        QUEUE_RUNNING
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .ok()
            .map(|_| Self)
    }
}

impl Drop for RunGuard {
    fn drop(&mut self) {
        QUEUE_RUNNING.store(false, Ordering::SeqCst);
    }
}

pub fn is_queue_running() -> bool {
    QUEUE_RUNNING.load(Ordering::SeqCst)
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct NightlyJob {
    pub id: String,
    pub user_id: Option<i64>,
    pub kind: String,
    pub book_id: Option<String>,
    pub request_id: Option<String>,
    pub query_title: Option<String>,
    pub query_author: Option<String>,
    pub query_isbn: Option<String>,
    pub preferred_format: String,
    pub status: String,
    pub result_message: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub completed_at: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct EnqueueJobBody {
    pub kind: String,
    pub book_id: Option<String>,
    pub request_id: Option<String>,
    pub query_title: Option<String>,
    pub query_author: Option<String>,
    pub query_isbn: Option<String>,
    pub preferred_format: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct QueueRunReport {
    /// Fehler bei Wartung (Ablage-Bereinigung, Backup). `None`, wenn alles lief.
    pub maintenance_error: Option<String>,
    pub processed: usize,
    pub succeeded: usize,
    pub failed: usize,
    pub expired_drops_removed: usize,
    pub backup_created: Option<String>,
    pub summary: String,
}

// ─── NIGHTLY JOB QUEUE ───

pub async fn list_jobs_db(db: &SqlitePool, user_id: i64, is_admin: bool) -> AppResult<Vec<NightlyJob>> {
    let rows: Vec<NightlyJob> = if is_admin {
        sqlx::query_as(
            "SELECT id, user_id, kind, book_id, request_id, query_title, query_author, query_isbn,
                    preferred_format, status, result_message, created_at, updated_at, completed_at
             FROM nightly_jobs
             ORDER BY CASE status WHEN 'running' THEN 0 WHEN 'queued' THEN 1 WHEN 'failed' THEN 2 ELSE 3 END,
                      created_at DESC
             LIMIT 150",
        )
        .fetch_all(db)
        .await?
    } else {
        sqlx::query_as(
            "SELECT id, user_id, kind, book_id, request_id, query_title, query_author, query_isbn,
                    preferred_format, status, result_message, created_at, updated_at, completed_at
             FROM nightly_jobs
             WHERE user_id = ?
             ORDER BY CASE status WHEN 'running' THEN 0 WHEN 'queued' THEN 1 WHEN 'failed' THEN 2 ELSE 3 END,
                      created_at DESC
             LIMIT 100",
        )
        .bind(user_id)
        .fetch_all(db)
        .await?
    };
    Ok(rows)
}

pub async fn enqueue_job_db(
    db: &SqlitePool,
    user_id: i64,
    is_admin: bool,
    body: EnqueueJobBody,
) -> AppResult<NightlyJob> {
    let kind = match body.kind.trim() {
        "epub_to_mobi_drop" => "epub_to_mobi_drop",
        _ => return Err(AppError::bad("Unbekannter Job-Typ.")),
    };

    if !is_admin {
        return Err(AppError::Forbidden("Nur für den Admin erlaubt.".into()));
    }

    let mut query_title = clean(body.query_title);
    let mut query_author = clean(body.query_author);
    let mut query_isbn = clean(body.query_isbn);
    let book_id = clean(body.book_id);
    let request_id = clean(body.request_id);

    if let Some(ref bid) = book_id {
        crate::visibility::ensure_accessible(db, user_id, bid).await?;
        let row: Option<(String, String, Option<String>)> = sqlx::query_as(
            "SELECT title, authors, COALESCE(isbn13, isbn10) FROM books WHERE id = ?",
        )
        .bind(bid)
        .fetch_optional(db)
        .await?;
        let (title, authors_raw, isbn) = row.ok_or(AppError::NotFound)?;
        if query_title.is_none() {
            query_title = Some(title);
        }
        if query_isbn.is_none() {
            query_isbn = isbn;
        }
        if query_author.is_none() {
            let authors = parse_authors_json(&authors_raw);
            if !authors.is_empty() {
                query_author = Some(authors.into_iter().take(2).collect::<Vec<_>>().join(", "));
            }
        }
    } else if let Some(ref rid) = request_id {
        let row: Option<(String, Option<String>)> = sqlx::query_as(
            "SELECT title, author FROM public_book_requests WHERE id = ?",
        )
        .bind(rid)
        .fetch_optional(db)
        .await?;
        if let Some((t, a)) = row {
            if query_title.is_none() {
                query_title = Some(t);
            }
            if query_author.is_none() {
                query_author = a;
            }
        }
    }

    if book_id.is_none() {
        return Err(AppError::bad("Für diesen Job muss ein Buch ausgewählt sein."));
    }

    // Avoid duplicate active queue entries for the same book/request + kind.
    if let Some(ref bid) = book_id {
        let existing: Option<NightlyJob> = sqlx::query_as(
            "SELECT id, user_id, kind, book_id, request_id, query_title, query_author, query_isbn,
                    preferred_format, status, result_message, created_at, updated_at, completed_at
             FROM nightly_jobs
             WHERE kind = ? AND book_id = ? AND status IN ('queued', 'running')
             LIMIT 1",
        )
        .bind(kind)
        .bind(bid)
        .fetch_optional(db)
        .await?;
        if let Some(job) = existing {
            return Ok(job);
        }
    } else if let Some(ref rid) = request_id {
        let existing: Option<NightlyJob> = sqlx::query_as(
            "SELECT id, user_id, kind, book_id, request_id, query_title, query_author, query_isbn,
                    preferred_format, status, result_message, created_at, updated_at, completed_at
             FROM nightly_jobs
             WHERE kind = ? AND request_id = ? AND status IN ('queued', 'running')
             LIMIT 1",
        )
        .bind(kind)
        .bind(rid)
        .fetch_optional(db)
        .await?;
        if let Some(job) = existing {
            return Ok(job);
        }
    }

    let preferred_format = match body.preferred_format.as_deref().map(str::trim) {
        Some("epub") => "epub",
        Some("azw3") => "azw3",
        Some("mobi") => "mobi",
        _ => "mobi",
    }
    .to_string();

    let id = new_id();
    let now = now_iso();
    sqlx::query(
        "INSERT INTO nightly_jobs
            (id, user_id, kind, book_id, request_id, query_title, query_author, query_isbn,
             preferred_format, status, result_message, created_at, updated_at, completed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', NULL, ?, ?, NULL)",
    )
    .bind(&id)
    .bind(user_id)
    .bind(kind)
    .bind(&book_id)
    .bind(&request_id)
    .bind(&query_title)
    .bind(&query_author)
    .bind(&query_isbn)
    .bind(&preferred_format)
    .bind(&now)
    .bind(&now)
    .execute(db)
    .await?;

    Ok(NightlyJob {
        id,
        user_id: Some(user_id),
        kind: kind.into(),
        book_id,
        request_id,
        query_title,
        query_author,
        query_isbn,
        preferred_format,
        status: "queued".into(),
        result_message: None,
        created_at: now.clone(),
        updated_at: now,
        completed_at: None,
    })
}
