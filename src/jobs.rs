//! Nightly job queue, EPUB->MOBI conversion for public drops, Anna's Archive batch fetches,
//! daily SQLite `VACUUM INTO` backups, and public drop-box TTL pruning.

use std::{
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};

use axum::{
    body::Body,
    extract::{Extension, Path as AxumPath, State},
    http::{header, HeaderValue, StatusCode},
    response::Response,
    Json,
};
use chrono::{NaiveDate, NaiveDateTime, Timelike, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::{FromRow, SqlitePool};
use tokio::io::AsyncWriteExt;
use tokio_util::io::ReaderStream;

use crate::{
    auth::CurrentUser,
    error::{AppError, AppResult},
    ingest,
    providers::annas,
    public_drops::{self, AdminUploadItemResult},
    state::AppState,
    util::{clean, content_disposition_attachment, new_id, now_iso, today},
};

static QUEUE_RUNNING: AtomicBool = AtomicBool::new(false);

struct RunGuard;

impl RunGuard {
    fn acquire() -> Option<Self> {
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

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NightlySettings {
    pub nightly_job_time: String,
    pub public_drops_ttl_days: i64,
    pub backup_keep_days: i64,
    /// Datum des letzten erfolgreichen Tageslaufs (lokal, YYYY-MM-DD).
    pub last_run_date: Option<String>,
    pub last_run_summary: Option<String>,
    /// Letzter Startversuch des Tageslaufs (lokal, YYYY-MM-DDTHH:MM:SS).
    pub last_attempt_at: Option<String>,
    /// Fehler des letzten Versuchs; leer nach Erfolg.
    pub last_error: Option<String>,
    /// Versuche am Tag des letzten Versuchs.
    pub attempts_today: u32,
}

#[derive(Debug, Deserialize)]
pub struct UpdateNightlySettingsBody {
    pub nightly_job_time: Option<String>,
    pub public_drops_ttl_days: Option<i64>,
    pub backup_keep_days: Option<i64>,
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
pub struct BackupFileInfo {
    pub filename: String,
    pub size_bytes: u64,
    pub modified_at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct QueueRunReport {
    /// Fehler bei Wartung (Ablage-Bereinigung, Backup). `None`, wenn alles lief.
    pub maintenance_error: Option<String>,
    pub processed: usize,
    pub succeeded: usize,
    pub failed: usize,
    pub paused_for_quota: bool,
    pub expired_drops_removed: usize,
    pub backup_created: Option<String>,
    pub summary: String,
}

#[derive(Debug, Serialize)]
pub struct DropFromLibraryResult {
    pub converted_from_epub: bool,
    pub upload: AdminUploadItemResult,
}

// ─── SETTINGS ───

pub async fn get_setting(db: &SqlitePool, key: &str) -> Option<String> {
    sqlx::query_scalar::<_, String>("SELECT value FROM app_settings WHERE key = ?")
        .bind(key)
        .fetch_optional(db)
        .await
        .ok()
        .flatten()
}

pub async fn set_setting(db: &SqlitePool, key: &str, value: &str) -> AppResult<()> {
    sqlx::query(
        "INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    )
    .bind(key)
    .bind(value)
    .bind(now_iso())
    .execute(db)
    .await?;
    Ok(())
}

pub fn validate_hhmm(raw: &str) -> AppResult<String> {
    let t = raw.trim();
    if t.eq_ignore_ascii_case("off") || t.is_empty() {
        return Ok("off".into());
    }
    let parts: Vec<&str> = t.split(':').collect();
    if parts.len() != 2 {
        return Err(AppError::bad("Uhrzeit muss im Format HH:MM (z. B. 03:00) oder 'off' sein."));
    }
    let hh: u32 = parts[0]
        .parse()
        .map_err(|_| AppError::bad("Ungültige Stunde in der Uhrzeit."))?;
    let mm: u32 = parts[1]
        .parse()
        .map_err(|_| AppError::bad("Ungültige Minute in der Uhrzeit."))?;
    if hh > 23 || mm > 59 {
        return Err(AppError::bad("Uhrzeit muss zwischen 00:00 und 23:59 liegen."));
    }
    Ok(format!("{hh:02}:{mm:02}"))
}

pub async fn load_settings(db: &SqlitePool) -> NightlySettings {
    let nightly_job_time = get_setting(db, "nightly_job_time")
        .await
        .unwrap_or_else(|| "03:00".into());
    let public_drops_ttl_days = get_setting(db, "public_drops_ttl_days")
        .await
        .and_then(|v| v.parse::<i64>().ok())
        .unwrap_or(7)
        .clamp(0, 365);
    let backup_keep_days = get_setting(db, "backup_keep_days")
        .await
        .and_then(|v| v.parse::<i64>().ok())
        .unwrap_or(7)
        .clamp(0, 90);
    let last_run_date = get_setting(db, "nightly_last_run_date").await;
    let last_run_summary = get_setting(db, "nightly_last_run_summary").await;
    let sched = load_scheduler_state(db).await;
    let last_error = get_setting(db, "nightly_last_error").await.filter(|v| !v.is_empty());
    NightlySettings {
        nightly_job_time,
        public_drops_ttl_days,
        backup_keep_days,
        last_run_date,
        last_run_summary,
        last_attempt_at: sched.last_attempt_at.map(|t| t.format(LOCAL_TS_FMT).to_string()),
        last_error,
        attempts_today: sched.attempts,
    }
}

pub async fn save_settings(db: &SqlitePool, body: UpdateNightlySettingsBody) -> AppResult<NightlySettings> {
    if let Some(t) = body.nightly_job_time {
        let valid = validate_hhmm(&t)?;
        set_setting(db, "nightly_job_time", &valid).await?;
    }
    if let Some(ttl) = body.public_drops_ttl_days {
        if !(0..=365).contains(&ttl) {
            return Err(AppError::bad("Ablaufzeit für die Ablage muss zwischen 0 und 365 Tagen liegen."));
        }
        set_setting(db, "public_drops_ttl_days", &ttl.to_string()).await?;
    }
    if let Some(keep) = body.backup_keep_days {
        if !(0..=90).contains(&keep) {
            return Err(AppError::bad("Backup-Aufbewahrung muss zwischen 0 und 90 Tagen liegen."));
        }
        set_setting(db, "backup_keep_days", &keep.to_string()).await?;
    }
    Ok(load_settings(db).await)
}

// ─── SQLITE BACKUPS (VACUUM INTO) ───

fn is_valid_backup_filename(name: &str) -> bool {
    if name.len() != 25 || !name.starts_with("library-") || !name.ends_with(".sqlite") {
        return false;
    }
    let date_part = &name[8..18];
    let bytes = date_part.as_bytes();
    bytes.len() == 10
        && bytes[4] == b'-'
        && bytes[7] == b'-'
        && bytes
            .iter()
            .enumerate()
            .all(|(i, b)| i == 4 || i == 7 || b.is_ascii_digit())
}

pub async fn list_backups(state: &AppState) -> AppResult<Vec<BackupFileInfo>> {
    let dir = state.config.backups_dir();
    if !dir.exists() {
        return Ok(Vec::new());
    }
    let mut entries = tokio::fs::read_dir(&dir).await?;
    let mut out = Vec::new();
    while let Some(entry) = entries.next_entry().await? {
        let name = entry.file_name().to_string_lossy().to_string();
        if !is_valid_backup_filename(&name) {
            continue;
        }
        let Ok(meta) = entry.metadata().await else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        let modified_at = meta.modified().ok().map(|st| {
            let dt: chrono::DateTime<Utc> = st.into();
            dt.format("%Y-%m-%dT%H:%M:%SZ").to_string()
        });
        out.push(BackupFileInfo {
            filename: name,
            size_bytes: meta.len(),
            modified_at,
        });
    }
    out.sort_by(|a, b| b.filename.cmp(&a.filename));
    Ok(out)
}

pub async fn run_sqlite_backup(state: &AppState, keep_days: i64) -> AppResult<BackupFileInfo> {
    let dir = state.config.backups_dir();
    tokio::fs::create_dir_all(&dir).await?;
    let filename = format!("library-{}.sqlite", today());
    let final_path = dir.join(&filename);
    let tmp_path = dir.join(format!("{filename}.{}.tmp", new_id()));
    let _ = tokio::fs::remove_file(&tmp_path).await;

    let tmp_str = tmp_path.to_string_lossy().to_string();
    sqlx::query("VACUUM INTO ?")
        .bind(&tmp_str)
        .execute(&state.db)
        .await
        .map_err(|e| AppError::Internal(anyhow::anyhow!("SQLite-Backup fehlgeschlagen: {e}")))?;

    let _ = tokio::fs::remove_file(&final_path).await;
    tokio::fs::rename(&tmp_path, &final_path).await?;
    let meta = tokio::fs::metadata(&final_path).await?;

    if keep_days > 0 {
        let all = list_backups(state).await.unwrap_or_default();
        for stale in all.into_iter().skip(keep_days as usize) {
            let _ = tokio::fs::remove_file(dir.join(&stale.filename)).await;
        }
    }

    Ok(BackupFileInfo {
        filename,
        size_bytes: meta.len(),
        modified_at: Some(now_iso()),
    })
}

// ─── PUBLIC DROPS TTL PRUNING ───

pub async fn prune_expired_public_drops(state: &AppState, ttl_days: i64) -> AppResult<usize> {
    if ttl_days <= 0 {
        return Ok(0);
    }
    let cutoff = (Utc::now() - chrono::Duration::days(ttl_days))
        .format("%Y-%m-%dT%H:%M:%SZ")
        .to_string();
    let expired: Vec<(String, String)> = sqlx::query_as(
        "SELECT id, storage_path FROM public_drop_files WHERE created_at < ?",
    )
    .bind(&cutoff)
    .fetch_all(&state.db)
    .await?;

    if expired.is_empty() {
        return Ok(0);
    }

    let dir = state.config.public_drops_dir();
    for (id, rel) in &expired {
        sqlx::query("DELETE FROM public_drop_files WHERE id = ?")
            .bind(id)
            .execute(&state.db)
            .await?;
        let _ = tokio::fs::remove_file(dir.join(rel)).await;
    }
    Ok(expired.len())
}

// ─── LIBRARY -> PUBLIC DROP-BOX (COPY .MOBI OR CONVERT .EPUB -> .MOBI) ───

fn safe_mobi_filename(title: &str, authors: &[String]) -> String {
    let base = if let Some(first_author) = authors.first().filter(|a| !a.trim().is_empty()) {
        format!("{} - {}", title.trim(), first_author.trim())
    } else {
        title.trim().to_string()
    };
    let stem: String = base
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || matches!(c, ' ' | '-' | '_' | '(' | ')') {
                c
            } else {
                '_'
            }
        })
        .take(100)
        .collect();
    let stem = stem.trim().trim_matches('.');
    format!("{}.mobi", if stem.is_empty() { "ebook" } else { stem })
}

fn parse_authors_json(raw: &str) -> Vec<String> {
    serde_json::from_str::<Vec<String>>(raw)
        .unwrap_or_default()
        .into_iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect()
}

pub async fn copy_or_convert_book_to_drop(
    state: &AppState,
    uploader_user_id: i64,
    book_id: &str,
    request_id: Option<&str>,
) -> AppResult<DropFromLibraryResult> {
    let (title, authors_raw): (String, String) =
        sqlx::query_as("SELECT title, authors FROM books WHERE id = ?")
            .bind(book_id)
            .fetch_optional(&state.db)
            .await?
            .ok_or(AppError::NotFound)?;

    let authors = parse_authors_json(&authors_raw);

    let files: Vec<(String, String, String)> = sqlx::query_as(
        "SELECT format, file_path, original_name FROM book_files WHERE book_id = ?",
    )
    .bind(book_id)
    .fetch_all(&state.db)
    .await?;

    if files.is_empty() {
        return Err(AppError::bad("Für dieses Buch ist keine E-Book-Datei hinterlegt."));
    }

    let mobi_file = files.iter().find(|(fmt, _, _)| fmt.eq_ignore_ascii_case("mobi"));
    let epub_file = files.iter().find(|(fmt, _, _)| fmt.eq_ignore_ascii_case("epub"));

    let (mobi_bytes, out_name, converted_from_epub) = if let Some((_, rel, orig)) = mobi_file {
        let abs = state.config.books_dir().join(rel);
        let bytes = tokio::fs::read(&abs)
            .await
            .map_err(|_| AppError::bad("Die hinterlegte .mobi-Datei wurde nicht gefunden."))?;
        let name = if orig.to_ascii_lowercase().ends_with(".mobi") {
            orig.clone()
        } else {
            safe_mobi_filename(&title, &authors)
        };
        (bytes, name, false)
    } else if let Some((_, rel, _)) = epub_file {
        let abs = state.config.books_dir().join(rel);
        if !abs.exists() {
            return Err(AppError::bad("Die hinterlegte .epub-Datei wurde nicht gefunden."));
        }
        let cover_bytes = tokio::fs::read(crate::covers::cover_path(state, book_id, false))
            .await
            .ok();
        let t_clone = title.clone();
        let a_clone = authors.clone();
        let ext_bin = state.config.ebook_convert_bin.clone();
        let bytes = tokio::task::spawn_blocking(move || {
            crate::ebook::convert::convert_epub_to_mobi(
                &abs,
                Some(&t_clone),
                &a_clone,
                cover_bytes.as_deref(),
                ext_bin.as_deref(),
            )
        })
        .await
        .map_err(|_| AppError::Internal(anyhow::anyhow!("Konvertierungs-Task abgebrochen")))?
        .map_err(|e| AppError::Internal(anyhow::anyhow!("EPUB->MOBI Konvertierung fehlgeschlagen: {e}")))?;

        (bytes, safe_mobi_filename(&title, &authors), true)
    } else {
        return Err(AppError::bad(
            "Dieses Buch hat weder eine .mobi- noch eine .epub-Datei zum Konvertieren.",
        ));
    };

    let upload = public_drops::store_drop_file(state, Some(uploader_user_id), &out_name, &mobi_bytes).await?;

    if let Some(req_id) = request_id.map(str::trim).filter(|s| !s.is_empty()) {
        let _ = sqlx::query(
            "UPDATE public_book_requests SET status = 'fulfilled', updated_at = ? WHERE id = ?",
        )
        .bind(now_iso())
        .bind(req_id)
        .execute(&state.db)
        .await;
    }

    Ok(DropFromLibraryResult {
        converted_from_epub,
        upload,
    })
}

// ─── NIGHTLY JOB QUEUE ───

pub async fn count_missing_physical_books(db: &SqlitePool, user_id: i64) -> i64 {
    sqlx::query_scalar(
        "SELECT COUNT(*) FROM books b
         JOIN reading_states rs ON rs.book_id = b.id AND rs.user_id = ?
         WHERE rs.ownership IN ('physical', 'both')
           AND NOT EXISTS (SELECT 1 FROM book_files bf WHERE bf.book_id = b.id)",
    )
    .bind(user_id)
    .fetch_one(db)
    .await
    .unwrap_or(0)
}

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
             WHERE user_id = ? AND kind = 'annas_to_library'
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
    annas_enabled: bool,
    body: EnqueueJobBody,
) -> AppResult<NightlyJob> {
    let kind = match body.kind.trim() {
        "epub_to_mobi_drop" => "epub_to_mobi_drop",
        "annas_to_drop" => "annas_to_drop",
        "annas_to_library" => "annas_to_library",
        _ => return Err(AppError::bad("Unbekannter Job-Typ.")),
    };

    if matches!(kind, "epub_to_mobi_drop" | "annas_to_drop") && !is_admin {
        return Err(AppError::Forbidden("Nur für den Admin erlaubt.".into()));
    }
    if matches!(kind, "annas_to_drop" | "annas_to_library") && !annas_enabled {
        return Err(AppError::NotConfigured(
            "Anna's Archive ist deaktiviert. Zum Aktivieren ANNAS_ENABLED=true in der Konfiguration setzen.".into(),
        ));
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

    match kind {
        "epub_to_mobi_drop" | "annas_to_library" => {
            if book_id.is_none() {
                return Err(AppError::bad("Für diesen Job muss ein Buch ausgewählt sein."));
            }
        }
        "annas_to_drop" => {
            if query_title.is_none() && query_isbn.is_none() {
                return Err(AppError::bad("Bitte Titel oder ISBN für die Anna's-Archive-Suche angeben."));
            }
        }
        _ => {}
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
        _ if kind == "annas_to_library" => "epub",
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

pub async fn enqueue_missing_physical_books(
    db: &SqlitePool,
    user_id: i64,
    annas_enabled: bool,
) -> AppResult<usize> {
    if !annas_enabled {
        return Err(AppError::NotConfigured(
            "Anna's Archive ist deaktiviert. Zum Aktivieren ANNAS_ENABLED=true in der Konfiguration setzen.".into(),
        ));
    }
    let rows: Vec<(String, String, String, Option<String>)> = sqlx::query_as(
        "SELECT b.id, b.title, b.authors, COALESCE(b.isbn13, b.isbn10)
         FROM books b
         JOIN reading_states rs ON rs.book_id = b.id AND rs.user_id = ?
         WHERE rs.ownership IN ('physical', 'both')
           AND NOT EXISTS (SELECT 1 FROM book_files bf WHERE bf.book_id = b.id)
           AND NOT EXISTS (
               SELECT 1 FROM nightly_jobs nj
               WHERE nj.book_id = b.id
                 AND nj.kind = 'annas_to_library'
                 AND nj.status IN ('queued', 'running')
           )
         ORDER BY b.title COLLATE NOCASE ASC",
    )
    .bind(user_id)
    .fetch_all(db)
    .await?;

    let mut added = 0usize;
    let now = now_iso();
    for (book_id, title, authors_raw, isbn) in rows {
        let authors = parse_authors_json(&authors_raw);
        let author = if authors.is_empty() {
            None
        } else {
            Some(authors.into_iter().take(2).collect::<Vec<_>>().join(", "))
        };

        sqlx::query(
            "INSERT INTO nightly_jobs
                (id, user_id, kind, book_id, request_id, query_title, query_author, query_isbn,
                 preferred_format, status, result_message, created_at, updated_at, completed_at)
             VALUES (?, ?, 'annas_to_library', ?, NULL, ?, ?, ?, 'epub', 'queued', NULL, ?, ?, NULL)",
        )
        .bind(new_id())
        .bind(user_id)
        .bind(&book_id)
        .bind(&title)
        .bind(&author)
        .bind(&isbn)
        .bind(&now)
        .bind(&now)
        .execute(db)
        .await?;
        added += 1;
    }
    Ok(added)
}

async fn finish_job(db: &SqlitePool, id: &str, status: &str, msg: &str) {
    let now = now_iso();
    let _ = sqlx::query(
        "UPDATE nightly_jobs SET status = ?, result_message = ?, updated_at = ?, completed_at = ? WHERE id = ?",
    )
    .bind(status)
    .bind(msg)
    .bind(&now)
    .bind(&now)
    .bind(id)
    .execute(db)
    .await;
}

async fn defer_job(db: &SqlitePool, id: &str, msg: &str) {
    let _ = sqlx::query(
        "UPDATE nightly_jobs SET status = 'queued', result_message = ?, updated_at = ? WHERE id = ?",
    )
    .bind(msg)
    .bind(now_iso())
    .bind(id)
    .execute(db)
    .await;
}

fn build_annas_query(job: &NightlyJob) -> String {
    if let Some(isbn) = job.query_isbn.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        return isbn.to_string();
    }
    let mut parts = Vec::new();
    if let Some(t) = job.query_title.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        parts.push(t);
    }
    if let Some(a) = job.query_author.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        parts.push(a);
    }
    parts.join(" ")
}

async fn run_single_job(state: &AppState, job: &NightlyJob) -> Result<String, (&'static str, String)> {
    let uid = match job.user_id {
        Some(id) => id,
        None => sqlx::query_scalar::<_, i64>("SELECT id FROM users ORDER BY id ASC LIMIT 1")
            .fetch_optional(&state.db)
            .await
            .ok()
            .flatten()
            .unwrap_or(1),
    };

    match job.kind.as_str() {
        "epub_to_mobi_drop" => {
            let Some(ref bid) = job.book_id else {
                return Err(("failed", "Kein Buch verknüpft.".into()));
            };
            match copy_or_convert_book_to_drop(state, uid, bid, job.request_id.as_deref()).await {
                Ok(res) => {
                    let action = if res.converted_from_epub {
                        "EPUB nach .mobi konvertiert und in Ablage bereitgestellt"
                    } else {
                        ".mobi aus Bibliothek in Ablage kopiert"
                    };
                    Ok(format!("{action} ({})", res.upload.filename))
                }
                Err(err) => Err(("failed", err.to_string())),
            }
        }
        "annas_to_drop" => {
            if !state.config.annas_enabled {
                return Err((
                    "failed",
                    "Anna's Archive ist deaktiviert (ANNAS_ENABLED=true erforderlich).".into(),
                ));
            }
            if state.config.annas_secret_key.is_none() {
                return Err((
                    "failed",
                    "ANNAS_SECRET_KEY ist nicht gesetzt (kein automatischer Download möglich).".into(),
                ));
            }
            let query = build_annas_query(job);
            if query.is_empty() {
                return Err(("failed", "Kein Suchbegriff vorhanden.".into()));
            }
            let dl = match annas::search_and_download_best(state, &query, &["mobi", "epub"]).await {
                Ok(Ok(book)) => book,
                Ok(Err("quota_exhausted")) => {
                    return Err((
                        "quota_exhausted",
                        "Anna's Archive Tageslimit aufgebraucht. Bleibt für morgen in der Queue.".into(),
                    ));
                }
                Ok(Err("not_found")) => {
                    return Err((
                        "failed",
                        format!("Kein passendes .mobi/.epub bei Anna's Archive gefunden ({query})."),
                    ));
                }
                Ok(Err(_)) => {
                    return Err(("failed", "Download über Anna's Archive fehlgeschlagen.".into()));
                }
                Err(err) => return Err(("failed", err.to_string())),
            };

            let (final_bytes, final_name, note) = if dl.format == "mobi" {
                (dl.bytes, dl.filename, "Direkt als .mobi heruntergeladen und abgelegt")
            } else {
                let tmp_epub = state.config.tmp_dir().join(format!("aa_conv_{}.epub", new_id()));
                let mut f = tokio::fs::File::create(&tmp_epub)
                    .await
                    .map_err(|e| ("failed", format!("Temp-Datei fehlgeschlagen: {e}")))?;
                f.write_all(&dl.bytes)
                    .await
                    .map_err(|e| ("failed", format!("Schreiben fehlgeschlagen: {e}")))?;
                let _ = f.flush().await;
                drop(f);

                let fallback_title = job.query_title.clone();
                let fallback_authors: Vec<String> = job.query_author.iter().cloned().collect();
                let ext_bin = state.config.ebook_convert_bin.clone();
                let path_for_conv = tmp_epub.clone();
                let converted = tokio::task::spawn_blocking(move || {
                    crate::ebook::convert::convert_epub_to_mobi(
                        &path_for_conv,
                        fallback_title.as_deref(),
                        &fallback_authors,
                        None,
                        ext_bin.as_deref(),
                    )
                })
                .await;
                let _ = tokio::fs::remove_file(&tmp_epub).await;

                match converted {
                    Ok(Ok(mobi_bytes)) => {
                        let stem = Path::new(&dl.filename)
                            .file_stem()
                            .and_then(|s| s.to_str())
                            .unwrap_or("ebook");
                        (
                            mobi_bytes,
                            format!("{stem}.mobi"),
                            "EPUB geladen, nach .mobi konvertiert und abgelegt",
                        )
                    }
                    Ok(Err(e)) => {
                        return Err(("failed", format!("EPUB->MOBI Konvertierung fehlgeschlagen: {e}")));
                    }
                    Err(_) => return Err(("failed", "Konvertierungs-Task abgebrochen.".into())),
                }
            };

            public_drops::store_drop_file(state, Some(uid), &final_name, &final_bytes)
                .await
                .map_err(|e| ("failed", e.to_string()))?;

            if let Some(ref req_id) = job.request_id {
                let _ = sqlx::query(
                    "UPDATE public_book_requests SET status = 'fulfilled', updated_at = ? WHERE id = ?",
                )
                .bind(now_iso())
                .bind(req_id)
                .execute(&state.db)
                .await;
            }
            Ok(format!("{note} ({final_name})"))
        }
        "annas_to_library" => {
            if !state.config.annas_enabled {
                return Err((
                    "failed",
                    "Anna's Archive ist deaktiviert (ANNAS_ENABLED=true erforderlich).".into(),
                ));
            }
            if state.config.annas_secret_key.is_none() {
                return Err((
                    "failed",
                    "ANNAS_SECRET_KEY ist nicht gesetzt (kein automatischer Download möglich).".into(),
                ));
            }
            let Some(ref bid) = job.book_id else {
                return Err(("failed", "Kein Buch verknüpft.".into()));
            };
            // Skip gracefully if the book already got a file in the meantime.
            let has_file: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM book_files WHERE book_id = ?")
                .bind(bid)
                .fetch_one(&state.db)
                .await
                .unwrap_or(0);
            if has_file > 0 {
                return Ok("Buch hat bereits eine E-Book-Datei.".into());
            }

            let query = build_annas_query(job);
            if query.is_empty() {
                return Err(("failed", "Kein Suchbegriff vorhanden.".into()));
            }
            let formats: [&str; 3] = match job.preferred_format.as_str() {
                "mobi" => ["mobi", "epub", "azw3"],
                "azw3" => ["azw3", "epub", "mobi"],
                _ => ["epub", "mobi", "azw3"],
            };

            let dl = match annas::search_and_download_best(state, &query, &formats).await {
                Ok(Ok(book)) => book,
                Ok(Err("quota_exhausted")) => {
                    return Err((
                        "quota_exhausted",
                        "Anna's Archive Tageslimit aufgebraucht. Bleibt für morgen in der Queue.".into(),
                    ));
                }
                Ok(Err("not_found")) => {
                    // If ISBN lookup yielded nothing, retry once with title + author.
                    if job.query_isbn.is_some() && job.query_title.is_some() {
                        let fallback_q = format!(
                            "{} {}",
                            job.query_title.as_deref().unwrap_or(""),
                            job.query_author.as_deref().unwrap_or("")
                        );
                        let fallback_q = fallback_q.trim();
                        if !fallback_q.is_empty() {
                            match annas::search_and_download_best(state, fallback_q, &formats).await {
                                Ok(Ok(book)) => book,
                                Ok(Err("quota_exhausted")) => {
                                    return Err((
                                        "quota_exhausted",
                                        "Anna's Archive Tageslimit aufgebraucht. Bleibt für morgen in der Queue.".into(),
                                    ));
                                }
                                _ => {
                                    return Err((
                                        "failed",
                                        format!("Kein E-Book bei Anna's Archive gefunden ({fallback_q})."),
                                    ));
                                }
                            }
                        } else {
                            return Err(("failed", format!("Kein E-Book gefunden ({query}).")));
                        }
                    } else {
                        return Err(("failed", format!("Kein E-Book bei Anna's Archive gefunden ({query}).")));
                    }
                }
                Ok(Err(_)) => return Err(("failed", "Download fehlgeschlagen.".into())),
                Err(err) => return Err(("failed", err.to_string())),
            };

            let tmp_path = state.config.tmp_dir().join(format!("aa_lib_{}", new_id()));
            let mut f = tokio::fs::File::create(&tmp_path)
                .await
                .map_err(|e| ("failed", format!("Temp-Datei fehlgeschlagen: {e}")))?;
            f.write_all(&dl.bytes)
                .await
                .map_err(|e| ("failed", format!("Schreiben fehlgeschlagen: {e}")))?;
            let _ = f.flush().await;
            drop(f);

            match ingest::ingest_temp_file(state, uid, tmp_path, &dl.filename, Some(bid), Some(&dl.md5)).await {
                Ok(_) => Ok(format!("Datei geladen und angehängt ({})", dl.filename)),
                Err(AppError::Conflict { .. }) => Ok("Identische Datei ist bereits in der Bibliothek.".into()),
                Err(err) => Err(("failed", err.to_string())),
            }
        }
        _ => Err(("failed", "Unbekannter Job-Typ.".into())),
    }
}

/// Runs nightly maintenance (expired drops cleanup + daily SQLite backup) and drains the job queue
/// strictly sequentially. Safe against concurrent triggers via `QUEUE_RUNNING`.
pub async fn run_nightly_cycle(state: &AppState, include_maintenance: bool) -> AppResult<QueueRunReport> {
    let Some(guard) = RunGuard::acquire() else {
        return Err(AppError::bad("Ein Nacht-Job-Lauf ist bereits aktiv."));
    };
    run_cycle_locked(state, include_maintenance, guard).await
}

/// Führt den Lauf aus, während der Aufrufer den Queue-Lock hält.
async fn run_cycle_locked(
    state: &AppState,
    include_maintenance: bool,
    _guard: RunGuard,
) -> AppResult<QueueRunReport> {
    let settings = load_settings(&state.db).await;
    let mut expired_drops_removed = 0usize;
    let mut backup_created: Option<String> = None;
    let mut maintenance_errors: Vec<String> = Vec::new();
    let mut integrity: Option<ingest::ImportIntegrityReport> = None;

    if include_maintenance {
        match prune_expired_public_drops(state, settings.public_drops_ttl_days).await {
            Ok(n) => expired_drops_removed = n,
            Err(err) => {
                tracing::warn!(error = %err, "nightly public drop pruning failed");
                maintenance_errors.push(format!("Ablage-Bereinigung: {err}"));
            }
        }
        if settings.backup_keep_days > 0 {
            match run_sqlite_backup(state, settings.backup_keep_days).await {
                Ok(info) => backup_created = Some(info.filename),
                Err(err) => {
                    tracing::warn!(error = %err, "nightly SQLite backup failed");
                    maintenance_errors.push(format!("Backup: {err}"));
                }
            }
        }
        // Zurückgebliebene Importartefakte (T05). Dateien jünger als 1 h bleiben unberührt.
        match ingest::check_import_integrity(state, Duration::from_secs(3600)).await {
            Ok(report) => integrity = Some(report),
            Err(err) => {
                tracing::warn!(error = %err, "nightly import integrity check failed");
                maintenance_errors.push(format!("Integritätscheck: {err}"));
            }
        }
    }
    let maintenance_error = if maintenance_errors.is_empty() {
        None
    } else {
        Some(maintenance_errors.join(" · "))
    };

    // Recover any stale `running` jobs from a previous crash back to `queued`.
    let _ = sqlx::query("UPDATE nightly_jobs SET status = 'queued' WHERE status = 'running'")
        .execute(&state.db)
        .await;

    let queued: Vec<NightlyJob> = sqlx::query_as(
        "SELECT id, user_id, kind, book_id, request_id, query_title, query_author, query_isbn,
                preferred_format, status, result_message, created_at, updated_at, completed_at
         FROM nightly_jobs
         WHERE status = 'queued'
         ORDER BY CASE kind WHEN 'epub_to_mobi_drop' THEN 0 WHEN 'annas_to_drop' THEN 1 ELSE 2 END,
                  created_at ASC",
    )
    .fetch_all(&state.db)
    .await?;

    let mut processed = 0usize;
    let mut succeeded = 0usize;
    let mut failed = 0usize;
    let mut paused_for_quota = false;

    for job in queued {
        let is_annas = matches!(job.kind.as_str(), "annas_to_drop" | "annas_to_library");
        if is_annas && paused_for_quota {
            continue;
        }

        let _ = sqlx::query("UPDATE nightly_jobs SET status = 'running', updated_at = ? WHERE id = ?")
            .bind(now_iso())
            .bind(&job.id)
            .execute(&state.db)
            .await;

        processed += 1;
        match run_single_job(state, &job).await {
            Ok(msg) => {
                finish_job(&state.db, &job.id, "done", &msg).await;
                succeeded += 1;
            }
            Err(("quota_exhausted", msg)) => {
                defer_job(&state.db, &job.id, &msg).await;
                paused_for_quota = true;
            }
            Err((_, msg)) => {
                finish_job(&state.db, &job.id, "failed", &msg).await;
                failed += 1;
            }
        }

        // Polite sequential spacing for Anna's Archive to avoid CDN edge mismatch & throttling.
        if is_annas && !paused_for_quota {
            tokio::time::sleep(Duration::from_secs(2)).await;
        }
    }

    let mut summary_parts = vec![format!("{succeeded} erledigt")];
    if failed > 0 {
        summary_parts.push(format!("{failed} fehlgeschlagen"));
    }
    if paused_for_quota {
        summary_parts.push("Anna's Tageslimit erreicht (Rest morgen)".into());
    }
    if expired_drops_removed > 0 {
        summary_parts.push(format!("{expired_drops_removed} abgelaufene Ablage-Dateien entfernt"));
    }
    if let Some(ref b) = backup_created {
        summary_parts.push(format!("Backup {b}"));
    }
    if let Some(ref r) = integrity {
        if r.orphan_files_quarantined > 0 {
            summary_parts.push(format!("{} verwaiste Importdateien in Quarantäne", r.orphan_files_quarantined));
        }
        if !r.missing_file_ids.is_empty() {
            summary_parts.push(format!("{} Dateieinträge ohne Datei", r.missing_file_ids.len()));
        }
    }
    if maintenance_error.is_some() {
        summary_parts.push("Wartung fehlgeschlagen".into());
    }
    let summary = summary_parts.join(" · ");

    let _ = set_setting(&state.db, "nightly_last_run_summary", &summary).await;

    tracing::info!(
        processed,
        succeeded,
        failed,
        paused_for_quota,
        expired_drops_removed,
        ?backup_created,
        "nightly job cycle finished"
    );

    Ok(QueueRunReport {
        maintenance_error,
        processed,
        succeeded,
        failed,
        paused_for_quota,
        expired_drops_removed,
        backup_created,
        summary,
    })
}

fn minutes_since_midnight(hhmm: &str) -> Option<i32> {
    let (h, m) = hhmm.split_once(':')?;
    let hh: i32 = h.parse().ok()?;
    let mm: i32 = m.parse().ok()?;
    if (0..=23).contains(&hh) && (0..=59).contains(&mm) {
        Some(hh * 60 + mm)
    } else {
        None
    }
}

// ─── SCHEDULER (T03) ───
//
// Regeln:
// - Fällig, sobald die lokale Uhrzeit die Zielzeit erreicht hat und für den
//   heutigen Tag noch kein erfolgreicher Lauf gespeichert ist. Es gibt kein
//   Zeitfenster: Ein Neustart nach der Zielzeit holt den Lauf nach.
//   Mehrere verpasste Tage werden zu einem Lauf zusammengefasst.
// - Versuch, Erfolg und Fehler werden getrennt gespeichert. Erst ein Lauf ohne
//   Wartungsfehler setzt das Erfolgsdatum.
// - Höchstens NIGHTLY_MAX_ATTEMPTS Versuche pro Tag mit NIGHTLY_RETRY_MINUTES
//   Abstand. Ein belegter Queue-Lock zählt nicht als Versuch.

pub const NIGHTLY_MAX_ATTEMPTS: u32 = 3;
pub const NIGHTLY_RETRY_MINUTES: i64 = 30;
const LOCAL_TS_FMT: &str = "%Y-%m-%dT%H:%M:%S";

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SchedulerState {
    pub last_success_date: Option<NaiveDate>,
    pub attempts_date: Option<NaiveDate>,
    pub attempts: u32,
    pub last_attempt_at: Option<NaiveDateTime>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SchedulerDecision {
    Disabled,
    NotYetDue,
    AlreadyDone,
    RetryLater,
    GiveUpToday,
    Busy,
    Run,
}

/// Reine Entscheidungsfunktion, unabhängig von Uhr und Datenbank testbar.
pub fn scheduler_decision(now: NaiveDateTime, schedule: &str, st: &SchedulerState) -> SchedulerDecision {
    if schedule.trim().eq_ignore_ascii_case("off") {
        return SchedulerDecision::Disabled;
    }
    let Some(target_min) = minutes_since_midnight(schedule.trim()) else {
        return SchedulerDecision::Disabled;
    };
    let today = now.date();
    if st.last_success_date.is_some_and(|d| d >= today) {
        return SchedulerDecision::AlreadyDone;
    }
    let now_min = (now.hour() * 60 + now.minute()) as i32;
    if now_min < target_min {
        return SchedulerDecision::NotYetDue;
    }
    let attempts = if st.attempts_date == Some(today) { st.attempts } else { 0 };
    if attempts >= NIGHTLY_MAX_ATTEMPTS {
        return SchedulerDecision::GiveUpToday;
    }
    if attempts > 0 {
        if let Some(last) = st.last_attempt_at {
            if now.signed_duration_since(last) < chrono::Duration::minutes(NIGHTLY_RETRY_MINUTES) {
                return SchedulerDecision::RetryLater;
            }
        }
    }
    SchedulerDecision::Run
}

pub async fn load_scheduler_state(db: &SqlitePool) -> SchedulerState {
    let last_success_date = get_setting(db, "nightly_last_run_date")
        .await
        .and_then(|v| NaiveDate::parse_from_str(v.trim(), "%Y-%m-%d").ok());
    let last_attempt_at = get_setting(db, "nightly_last_attempt_at")
        .await
        .and_then(|v| NaiveDateTime::parse_from_str(v.trim(), LOCAL_TS_FMT).ok());
    let (attempts_date, attempts) = get_setting(db, "nightly_attempts")
        .await
        .and_then(|v| {
            let (d, n) = v.split_once(':')?;
            Some((NaiveDate::parse_from_str(d, "%Y-%m-%d").ok()?, n.parse::<u32>().ok()?))
        })
        .map(|(d, n)| (Some(d), n))
        .unwrap_or((None, 0));
    SchedulerState {
        last_success_date,
        attempts_date,
        attempts,
        last_attempt_at,
    }
}

async fn record_attempt(db: &SqlitePool, now: NaiveDateTime) -> AppResult<()> {
    let st = load_scheduler_state(db).await;
    let today = now.date();
    let attempts = if st.attempts_date == Some(today) { st.attempts + 1 } else { 1 };
    set_setting(db, "nightly_attempts", &format!("{}:{attempts}", today.format("%Y-%m-%d"))).await?;
    set_setting(db, "nightly_last_attempt_at", &now.format(LOCAL_TS_FMT).to_string()).await?;
    Ok(())
}

async fn record_success(db: &SqlitePool, day: NaiveDate) -> AppResult<()> {
    set_setting(db, "nightly_last_run_date", &day.format("%Y-%m-%d").to_string()).await?;
    set_setting(db, "nightly_last_error", "").await?;
    Ok(())
}

async fn record_failure(db: &SqlitePool, msg: &str) -> AppResult<()> {
    set_setting(db, "nightly_last_error", msg).await
}

/// Ein Scheduler-Schritt. `now` ist die lokale Zeit; in Tests frei wählbar.
pub async fn scheduler_tick(state: &AppState, now: NaiveDateTime) -> SchedulerDecision {
    let settings = load_settings(&state.db).await;
    let st = load_scheduler_state(&state.db).await;
    let decision = scheduler_decision(now, &settings.nightly_job_time, &st);
    if decision != SchedulerDecision::Run {
        return decision;
    }
    // Lock vor dem Zählen holen: ein laufender manueller Lauf verbraucht keinen Versuch.
    let Some(guard) = RunGuard::acquire() else {
        return SchedulerDecision::Busy;
    };
    if let Err(err) = record_attempt(&state.db, now).await {
        tracing::warn!(error = %err, "could not record nightly attempt");
        return SchedulerDecision::RetryLater;
    }
    match run_cycle_locked(state, true, guard).await {
        Ok(report) => match report.maintenance_error {
            None => {
                if let Err(err) = record_success(&state.db, now.date()).await {
                    tracing::warn!(error = %err, "could not record nightly success");
                }
            }
            Some(msg) => {
                tracing::warn!(error = %msg, "nightly maintenance failed, will retry");
                let _ = record_failure(&state.db, &msg).await;
            }
        },
        Err(err) => {
            tracing::warn!(error = %err, "scheduled nightly cycle failed, will retry");
            let _ = record_failure(&state.db, &err.to_string()).await;
        }
    }
    SchedulerDecision::Run
}

/// Spawns a lightweight 1-minute scheduler loop. See the rules above.
pub fn spawn_scheduler(state: AppState) {
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(60));
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        // Skip the immediate startup tick so boot stays instant.
        interval.tick().await;
        let mut cover_day: Option<chrono::NaiveDate> = None;
        loop {
            interval.tick().await;
            let now = chrono::Local::now().naive_local();
            // Bestenlisten-Cover: beim Start (erster Tick) und danach einmal pro Tag, im Hintergrund.
            if cover_day != Some(now.date()) {
                cover_day = Some(now.date());
                let cover_state = state.clone();
                tokio::spawn(async move { crate::booklists::run_cover_pass(&cover_state).await });
            }
            let decision = scheduler_tick(&state, now).await;
            if matches!(decision, SchedulerDecision::GiveUpToday) {
                tracing::debug!("nightly cycle gave up for today after max attempts");
            }
        }
    });
}

// ─── HTTP HANDLERS ───

fn require_admin(state: &AppState, user: &CurrentUser) -> AppResult<()> {
    if !state.config.is_admin(&user.username) {
        return Err(AppError::Forbidden("Nur für den Admin erlaubt.".into()));
    }
    Ok(())
}

pub async fn api_list_jobs(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
) -> AppResult<Json<Value>> {
    let is_admin = state.config.is_admin(&user.username);
    let settings = load_settings(&state.db).await;
    let jobs = list_jobs_db(&state.db, user.id, is_admin).await?;
    let backups = if is_admin {
        list_backups(&state).await.unwrap_or_default()
    } else {
        Vec::new()
    };
    let missing_physical_count = count_missing_physical_books(&state.db, user.id).await;
    // Nachtzeit-Einstellungen sind Admin-Verwaltung und gehen Nicht-Admins nicht an.
    let settings_out = if is_admin { json!(settings) } else { Value::Null };
    Ok(Json(json!({
        "settings": settings_out,
        "jobs": jobs,
        "running": is_queue_running(),
        "backups": backups,
        "missing_physical_count": missing_physical_count,
        "is_admin": is_admin,
        "annas_enabled": state.config.annas_enabled,
        "annas_key_configured": state.config.annas_enabled && state.config.annas_secret_key.is_some(),
        "annas_legacy_config": state.config.annas_legacy_config(),
    })))
}

pub async fn api_update_settings(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Json(body): Json<UpdateNightlySettingsBody>,
) -> AppResult<Json<NightlySettings>> {
    require_admin(&state, &user)?;
    Ok(Json(save_settings(&state.db, body).await?))
}

pub async fn api_enqueue_job(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Json(body): Json<EnqueueJobBody>,
) -> AppResult<(StatusCode, Json<NightlyJob>)> {
    let is_admin = state.config.is_admin(&user.username);
    let job = enqueue_job_db(&state.db, user.id, is_admin, state.config.annas_enabled, body).await?;
    Ok((StatusCode::CREATED, Json(job)))
}

pub async fn api_enqueue_missing_physical(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
) -> AppResult<Json<Value>> {
    let added = enqueue_missing_physical_books(&state.db, user.id, state.config.annas_enabled).await?;
    Ok(Json(json!({ "added": added })))
}

pub async fn api_run_jobs_now(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
) -> AppResult<Json<Value>> {
    require_admin(&state, &user)?;
    if is_queue_running() {
        return Err(AppError::bad("Ein Nacht-Job-Lauf ist bereits aktiv."));
    }
    let bg = state.clone();
    tokio::spawn(async move {
        if let Err(err) = run_nightly_cycle(&bg, false).await {
            tracing::warn!(error = %err, "manual queue run failed");
        }
    });
    Ok(Json(json!({ "started": true })))
}

pub async fn api_delete_job(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    AxumPath(id): AxumPath<String>,
) -> AppResult<StatusCode> {
    let is_admin = state.config.is_admin(&user.username);
    let res = if is_admin {
        sqlx::query("DELETE FROM nightly_jobs WHERE id = ? AND status != 'running'")
            .bind(&id)
            .execute(&state.db)
            .await?
    } else {
        sqlx::query("DELETE FROM nightly_jobs WHERE id = ? AND user_id = ? AND status != 'running'")
            .bind(&id)
            .bind(user.id)
            .execute(&state.db)
            .await?
    };
    if res.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    Ok(StatusCode::NO_CONTENT)
}

pub async fn api_clear_finished_jobs(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
) -> AppResult<StatusCode> {
    let is_admin = state.config.is_admin(&user.username);
    if is_admin {
        sqlx::query("DELETE FROM nightly_jobs WHERE status IN ('done', 'failed')")
            .execute(&state.db)
            .await?;
    } else {
        sqlx::query("DELETE FROM nightly_jobs WHERE user_id = ? AND status IN ('done', 'failed')")
            .bind(user.id)
            .execute(&state.db)
            .await?;
    }
    Ok(StatusCode::NO_CONTENT)
}

pub async fn api_run_backup_now(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
) -> AppResult<Json<BackupFileInfo>> {
    require_admin(&state, &user)?;
    let settings = load_settings(&state.db).await;
    let info = run_sqlite_backup(&state, settings.backup_keep_days).await?;
    Ok(Json(info))
}

pub async fn api_download_backup(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    AxumPath(filename): AxumPath<String>,
) -> AppResult<Response> {
    require_admin(&state, &user)?;
    if !is_valid_backup_filename(&filename) {
        return Err(AppError::bad("Ungültiger Backup-Dateiname."));
    }
    let abs = state.config.backups_dir().join(&filename);
    let file = tokio::fs::File::open(&abs).await.map_err(|_| AppError::NotFound)?;
    let disp = content_disposition_attachment(&filename, "sqlite");
    let body = Body::from_stream(ReaderStream::new(file));
    let mut resp = Response::new(body);
    let hdrs = resp.headers_mut();
    hdrs.insert(header::CONTENT_TYPE, HeaderValue::from_static("application/vnd.sqlite3"));
    if let Ok(v) = HeaderValue::from_str(&disp) {
        hdrs.insert(header::CONTENT_DISPOSITION, v);
    }
    hdrs.insert(header::CACHE_CONTROL, HeaderValue::from_static("private, no-store"));
    Ok(resp)
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;
    use std::io::Write;
    use std::sync::Arc;
    use tokio::sync::Semaphore;

    async fn test_state(tag: &str) -> (AppState, i64) {
        let dir = std::env::temp_dir().join(format!("lib_jobs_{tag}_{}", new_id()));
        std::fs::create_dir_all(&dir).unwrap();
        let db_file = dir.join("library.sqlite");
        let db_url = format!("sqlite://{}?mode=rwc", db_file.display());
        let db = SqlitePoolOptions::new()
            .max_connections(1)
            .connect(&db_url)
            .await
            .unwrap();
        sqlx::migrate!("./migrations").run(&db).await.unwrap();
        let uid: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES ('moritz') RETURNING id")
            .fetch_one(&db)
            .await
            .unwrap();

        let cfg = crate::config::Config {
            bind_addr: "127.0.0.1:0".into(),
            data_dir: dir,
            database_url: db_url,
            auth_mode: crate::config::AuthMode::None,
            header_user: axum::http::HeaderName::from_static("remote-user"),
            header_name: axum::http::HeaderName::from_static("remote-name"),
            header_email: axum::http::HeaderName::from_static("remote-email"),
            default_user: "moritz".into(),
            admin_user: "moritz".into(),
            trusted_proxies: Vec::new(),
            google_api_key: None,
            annas_enabled: false,
            annas_base_url: None,
            annas_secret_key: None,
            max_upload_bytes: 1024 * 1024,
            page_chars: 1800,
            allow_private_urls: false,
            ingest_interval_secs: 0,
            opds_token: None,
            hardcover_api_key: None,
            koreader_sync_key: None,
            public_drops_pin: None,
            public_drops_allow_anonymous: false,
            ebook_convert_bin: None,
            logout_url: None,
        };
        let state = AppState {
            db,
            config: Arc::new(cfg),
            http: reqwest::Client::new(),
            user_cache: Arc::default(),
            suggestion_limiter: Arc::default(),
            cover_semaphore: Arc::new(Semaphore::new(2)),
            circle_tx: tokio::sync::broadcast::channel(16).0,
            circle_sse_counts: Arc::default(),
        };
        std::fs::create_dir_all(state.config.books_dir()).unwrap();
        std::fs::create_dir_all(state.config.public_drops_dir()).unwrap();
        std::fs::create_dir_all(state.config.backups_dir()).unwrap();
        (state, uid)
    }

    fn at(d: &str, hm: &str) -> NaiveDateTime {
        NaiveDateTime::parse_from_str(&format!("{d}T{hm}:00"), LOCAL_TS_FMT).unwrap()
    }
    fn day(d: &str) -> NaiveDate {
        NaiveDate::parse_from_str(d, "%Y-%m-%d").unwrap()
    }

    #[test]
    fn scheduler_runs_after_restart_outside_old_window() {
        let st = SchedulerState { last_success_date: Some(day("2026-12-10")), ..Default::default() };
        // Vorher nur 03:00 bis 03:15. Jetzt holt ein Start um 14:30 den Lauf nach.
        assert_eq!(scheduler_decision(at("2026-12-11", "14:30"), "03:00", &st), SchedulerDecision::Run);
        assert_eq!(scheduler_decision(at("2026-12-11", "02:59"), "03:00", &st), SchedulerDecision::NotYetDue);
        assert_eq!(scheduler_decision(at("2026-12-11", "03:00"), "03:00", &st), SchedulerDecision::Run);
    }

    #[test]
    fn scheduler_collapses_missed_days_and_handles_day_change() {
        // Mehrere Tage verpasst: ein einziger Lauf heute nach Zielzeit.
        let st = SchedulerState { last_success_date: Some(day("2026-12-01")), ..Default::default() };
        assert_eq!(scheduler_decision(at("2026-12-11", "03:05"), "03:00", &st), SchedulerDecision::Run);
        // Erfolg kurz vor Mitternacht, nach Tageswechsel wieder fällig ab Zielzeit.
        let st = SchedulerState { last_success_date: Some(day("2026-12-10")), ..Default::default() };
        assert_eq!(scheduler_decision(at("2026-12-10", "23:59"), "23:30", &st), SchedulerDecision::AlreadyDone);
        assert_eq!(scheduler_decision(at("2026-12-11", "00:01"), "23:30", &st), SchedulerDecision::NotYetDue);
        assert_eq!(scheduler_decision(at("2026-12-11", "23:31"), "23:30", &st), SchedulerDecision::Run);
        // Uhr zurückgestellt: Erfolg in der "Zukunft" gilt als erledigt.
        let st = SchedulerState { last_success_date: Some(day("2026-12-12")), ..Default::default() };
        assert_eq!(scheduler_decision(at("2026-12-11", "04:00"), "03:00", &st), SchedulerDecision::AlreadyDone);
    }

    #[test]
    fn scheduler_disabled_and_invalid_schedule() {
        let st = SchedulerState::default();
        assert_eq!(scheduler_decision(at("2026-12-11", "04:00"), "off", &st), SchedulerDecision::Disabled);
        assert_eq!(scheduler_decision(at("2026-12-11", "04:00"), "OFF", &st), SchedulerDecision::Disabled);
        assert_eq!(scheduler_decision(at("2026-12-11", "04:00"), "25:00", &st), SchedulerDecision::Disabled);
    }

    #[test]
    fn scheduler_retries_with_backoff_and_limit() {
        let mut st = SchedulerState {
            last_success_date: Some(day("2026-12-10")),
            attempts_date: Some(day("2026-12-11")),
            attempts: 1,
            last_attempt_at: Some(at("2026-12-11", "03:00")),
        };
        assert_eq!(scheduler_decision(at("2026-12-11", "03:10"), "03:00", &st), SchedulerDecision::RetryLater);
        assert_eq!(scheduler_decision(at("2026-12-11", "03:30"), "03:00", &st), SchedulerDecision::Run);
        st.attempts = NIGHTLY_MAX_ATTEMPTS;
        assert_eq!(scheduler_decision(at("2026-12-11", "09:00"), "03:00", &st), SchedulerDecision::GiveUpToday);
        // Versuche von gestern zählen heute nicht.
        st.attempts_date = Some(day("2026-12-10"));
        assert_eq!(scheduler_decision(at("2026-12-11", "09:00"), "03:00", &st), SchedulerDecision::Run);
    }

    // Einziger Test, der den globalen Queue-Lock benutzt (Tests laufen parallel).
    #[tokio::test]
    async fn scheduler_tick_records_attempts_errors_and_success() {
        let (state, _uid) = test_state("sched").await;
        save_settings(
            &state.db,
            UpdateNightlySettingsBody {
                nightly_job_time: Some("03:00".into()),
                public_drops_ttl_days: None,
                backup_keep_days: Some(2),
            },
        )
        .await
        .unwrap();

        // Vor der Zielzeit passiert nichts.
        assert_eq!(scheduler_tick(&state, at("2026-12-11", "02:00")).await, SchedulerDecision::NotYetDue);
        assert_eq!(load_scheduler_state(&state.db).await.attempts, 0);

        // Belegter Lock: kein Versuch verbraucht, kein Erfolg gespeichert.
        {
            let _held = RunGuard::acquire().expect("lock frei");
            assert_eq!(scheduler_tick(&state, at("2026-12-11", "03:01")).await, SchedulerDecision::Busy);
        }
        let st = load_scheduler_state(&state.db).await;
        assert_eq!(st.attempts, 0);
        assert_eq!(st.last_success_date, None);

        // Backup schlägt fehl (Datei statt Ordner): Versuch und Fehler gespeichert, kein Erfolg.
        let backups = state.config.backups_dir();
        std::fs::remove_dir_all(&backups).unwrap();
        std::fs::write(&backups, b"kein ordner").unwrap();
        assert_eq!(scheduler_tick(&state, at("2026-12-11", "03:02")).await, SchedulerDecision::Run);
        let settings = load_settings(&state.db).await;
        assert_eq!(settings.attempts_today, 1);
        assert!(settings.last_error.as_deref().unwrap_or("").contains("Backup"));
        assert_eq!(settings.last_run_date, None);

        // Wiederholung erst nach Wartezeit.
        assert_eq!(scheduler_tick(&state, at("2026-12-11", "03:10")).await, SchedulerDecision::RetryLater);

        // Problem behoben: späterer Versuch gelingt, Fehler wird geleert.
        std::fs::remove_file(&backups).unwrap();
        std::fs::create_dir_all(&backups).unwrap();
        assert_eq!(scheduler_tick(&state, at("2026-12-11", "03:40")).await, SchedulerDecision::Run);
        let settings = load_settings(&state.db).await;
        assert_eq!(settings.last_run_date.as_deref(), Some("2026-12-11"));
        assert_eq!(settings.last_error, None);
        assert_eq!(settings.attempts_today, 2);
        assert_eq!(list_backups(&state).await.unwrap().len(), 1);

        // Doppelte Ticks danach: kein zweiter erfolgreicher Lauf am selben Tag.
        assert_eq!(scheduler_tick(&state, at("2026-12-11", "03:41")).await, SchedulerDecision::AlreadyDone);
        assert_eq!(scheduler_tick(&state, at("2026-12-11", "23:59")).await, SchedulerDecision::AlreadyDone);
        assert_eq!(load_scheduler_state(&state.db).await.attempts, 2);

        // Deaktivierter Zeitplan läuft am Folgetag nicht.
        save_settings(
            &state.db,
            UpdateNightlySettingsBody {
                nightly_job_time: Some("off".into()),
                public_drops_ttl_days: None,
                backup_keep_days: None,
            },
        )
        .await
        .unwrap();
        assert_eq!(scheduler_tick(&state, at("2026-12-12", "04:00")).await, SchedulerDecision::Disabled);
    }

    #[tokio::test]
    async fn settings_backup_and_ttl_pruning_work() {
        let (state, uid) = test_state("maint").await;

        let saved = save_settings(
            &state.db,
            UpdateNightlySettingsBody {
                nightly_job_time: Some("04:15".into()),
                public_drops_ttl_days: Some(5),
                backup_keep_days: Some(3),
            },
        )
        .await
        .unwrap();
        assert_eq!(saved.nightly_job_time, "04:15");
        assert_eq!(saved.public_drops_ttl_days, 5);
        assert_eq!(saved.backup_keep_days, 3);

        // SQLite VACUUM INTO backup produces a valid non-empty file.
        let b = run_sqlite_backup(&state, 3).await.unwrap();
        assert!(is_valid_backup_filename(&b.filename));
        assert!(b.size_bytes > 4096);
        let list = list_backups(&state).await.unwrap();
        assert_eq!(list.len(), 1);

        // Expired public drop gets pruned while fresh drop remains.
        let fresh = public_drops::store_drop_file(&state, Some(uid), "fresh.mobi", b"fresh")
            .await
            .unwrap();
        let old = public_drops::store_drop_file(&state, Some(uid), "old.mobi", b"old")
            .await
            .unwrap();
        let old_id = old.file.unwrap().id;
        sqlx::query("UPDATE public_drop_files SET created_at = '2020-01-01T00:00:00Z' WHERE id = ?")
            .bind(&old_id)
            .execute(&state.db)
            .await
            .unwrap();

        let removed = prune_expired_public_drops(&state, 5).await.unwrap();
        assert_eq!(removed, 1);
        let remaining = public_drops::list_drop_files_db(&state.db).await.unwrap();
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0].id, fresh.file.unwrap().id);

        let _ = std::fs::remove_dir_all(&state.config.data_dir);
    }

    #[tokio::test]
    async fn epub_to_mobi_drop_and_missing_physical_enqueue_work() {
        let (state, uid) = test_state("queue").await;

        // Create a minimal valid EPUB on disk and attach it to book 1.
        let epub_rel = "sample.epub";
        let epub_abs = state.config.books_dir().join(epub_rel);
        {
            let f = std::fs::File::create(&epub_abs).unwrap();
            let mut zip = zip::ZipWriter::new(f);
            let opts = zip::write::SimpleFileOptions::default();
            zip.start_file("META-INF/container.xml", opts).unwrap();
            zip.write_all(br#"<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>"#).unwrap();
            zip.start_file("content.opf", opts).unwrap();
            zip.write_all(br#"<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Der Steppenwolf</dc:title><dc:creator>Hermann Hesse</dc:creator></metadata><manifest><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>"#).unwrap();
            zip.start_file("c1.xhtml", opts).unwrap();
            zip.write_all(r#"<html><body><h1>Kapitel 1</h1><p>Nur für Verrückte.</p></body></html>"#.as_bytes()).unwrap();
            zip.finish().unwrap();
        }

        let b1 = new_id();
        let b2 = new_id();
        let now = now_iso();
        sqlx::query("INSERT INTO books (id, title, created_at, updated_at) VALUES (?, 'Der Steppenwolf', ?, ?)")
            .bind(&b1).bind(&now).bind(&now).execute(&state.db).await.unwrap();
        sqlx::query("INSERT INTO book_files (id, book_id, format, file_path, original_name, file_size, sha256) VALUES (?, ?, 'epub', ?, 'steppenwolf.epub', 500, 'sha1')")
            .bind(new_id()).bind(&b1).bind(epub_rel).execute(&state.db).await.unwrap();

        // Book 2 is physical without any file.
        sqlx::query("INSERT INTO books (id, title, created_at, updated_at) VALUES (?, 'Siddhartha', ?, ?)")
            .bind(&b2).bind(&now).bind(&now).execute(&state.db).await.unwrap();
        sqlx::query("INSERT INTO reading_states (user_id, book_id, status, ownership, updated_at) VALUES (?, ?, 'read', 'physical', ?)")
            .bind(uid).bind(&b2).bind(&now).execute(&state.db).await.unwrap();

        assert_eq!(count_missing_physical_books(&state.db, uid).await, 1);
        // Disabled by default: enqueue_missing_physical_books returns NotConfigured.
        assert!(matches!(
            enqueue_missing_physical_books(&state.db, uid, false).await,
            Err(AppError::NotConfigured(_))
        ));
        assert_eq!(enqueue_missing_physical_books(&state.db, uid, true).await.unwrap(), 1);
        // Second call is idempotent.
        assert_eq!(enqueue_missing_physical_books(&state.db, uid, true).await.unwrap(), 0);

        // Create a public request and fulfill it via copy_or_convert_book_to_drop.
        let reqs = public_drops::create_requests_db(
            &state.db,
            public_drops::SubmitPublicRequestsBody {
                requester_name: Some("Lena".into()),
                note: None,
                website: None,
                books: vec![public_drops::RequestedBookItem {
                    title: "Der Steppenwolf".into(),
                    author: Some("Hermann Hesse".into()),
                }],
            },
        )
        .await
        .unwrap();

        let res = copy_or_convert_book_to_drop(&state, uid, &b1, Some(&reqs[0].id))
            .await
            .unwrap();
        assert!(res.converted_from_epub);
        assert!(res.upload.ok);
        assert!(res.upload.is_mobi);

        let status: String = sqlx::query_scalar("SELECT status FROM public_book_requests WHERE id = ?")
            .bind(&reqs[0].id)
            .fetch_one(&state.db)
            .await
            .unwrap();
        assert_eq!(status, "fulfilled");

        let _ = std::fs::remove_dir_all(&state.config.data_dir);
    }

    #[tokio::test]
    async fn annas_jobs_rejected_and_blocked_when_disabled() {
        let (mut state, uid) = test_state("annas_disabled").await;
        let mut cfg = (*state.config).clone();
        cfg.annas_secret_key = Some("legacy-secret".into());
        cfg.annas_base_url = Some("http://127.0.0.1:1".into());
        cfg.annas_enabled = false;
        state.config = Arc::new(cfg);

        let bid = new_id();
        let now = now_iso();
        sqlx::query("INSERT INTO books (id, title, added_by, created_at, updated_at) VALUES (?, 'Testbuch', ?, ?, ?)")
            .bind(&bid)
            .bind(uid)
            .bind(&now)
            .bind(&now)
            .execute(&state.db)
            .await
            .unwrap();

        // Enqueueing Anna's jobs fails when disabled.
        assert!(matches!(
            enqueue_job_db(
                &state.db,
                uid,
                true,
                false,
                EnqueueJobBody {
                    kind: "annas_to_drop".into(),
                    book_id: None,
                    request_id: None,
                    query_title: Some("Testbuch".into()),
                    query_author: None,
                    query_isbn: None,
                    preferred_format: Some("mobi".into()),
                },
            )
            .await,
            Err(AppError::NotConfigured(_))
        ));
        assert!(matches!(
            enqueue_job_db(
                &state.db,
                uid,
                true,
                false,
                EnqueueJobBody {
                    kind: "annas_to_library".into(),
                    book_id: Some(bid.clone()),
                    request_id: None,
                    query_title: None,
                    query_author: None,
                    query_isbn: None,
                    preferred_format: Some("epub".into()),
                },
            )
            .await,
            Err(AppError::NotConfigured(_))
        ));

        // Local epub_to_mobi_drop still works when Anna's is disabled.
        let local_job = enqueue_job_db(
            &state.db,
            uid,
            true,
            false,
            EnqueueJobBody {
                kind: "epub_to_mobi_drop".into(),
                book_id: Some(bid.clone()),
                request_id: None,
                query_title: None,
                query_author: None,
                query_isbn: None,
                preferred_format: Some("mobi".into()),
            },
        )
        .await
        .unwrap();
        assert_eq!(local_job.kind, "epub_to_mobi_drop");

        // Pre-existing queued Anna's jobs fail cleanly without network calls.
        let pre_drop = NightlyJob {
            id: new_id(),
            user_id: Some(uid),
            kind: "annas_to_drop".into(),
            book_id: None,
            request_id: None,
            query_title: Some("Testbuch".into()),
            query_author: None,
            query_isbn: None,
            preferred_format: "mobi".into(),
            status: "queued".into(),
            result_message: None,
            created_at: now.clone(),
            updated_at: now.clone(),
            completed_at: None,
        };
        let err_drop = run_single_job(&state, &pre_drop).await.unwrap_err();
        assert_eq!(err_drop.0, "failed");
        assert!(err_drop.1.contains("ANNAS_ENABLED=true"));

        let pre_lib = NightlyJob {
            kind: "annas_to_library".into(),
            book_id: Some(bid),
            ..pre_drop
        };
        let err_lib = run_single_job(&state, &pre_lib).await.unwrap_err();
        assert_eq!(err_lib.0, "failed");
        assert!(err_lib.1.contains("ANNAS_ENABLED=true"));

        let _ = std::fs::remove_dir_all(&state.config.data_dir);
    }
}
