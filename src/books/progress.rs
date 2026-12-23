use serde::Serialize;
use sqlx::SqlitePool;

use crate::{
    error::{AppError, AppResult},
    util::now_iso,
};

/// Updates only the chapter/page reading position (called by the built-in EPUB reader).
/// Gespeicherter Reader-Fortschritt eines Nutzers für ein Buch.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct ReaderProgressState {
    pub current_chapter: Option<i64>,
    pub current_page: Option<i64>,
    pub updated_at: Option<String>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum ReaderProgressOutcome {
    Saved(ReaderProgressState),
    /// Auf dem Server liegt ein neuerer, abweichender Stand (z. B. von KOReader).
    Conflict(ReaderProgressState),
}

async fn load_reader_progress(db: &SqlitePool, user_id: i64, book_id: &str) -> AppResult<Option<ReaderProgressState>> {
    let row: Option<(Option<i64>, Option<i64>, String)> = sqlx::query_as(
        "SELECT current_chapter, current_page, updated_at FROM reading_states WHERE user_id = ? AND book_id = ?",
    )
    .bind(user_id)
    .bind(book_id)
    .fetch_optional(db)
    .await?;
    Ok(row.map(|(current_chapter, current_page, updated_at)| ReaderProgressState {
        current_chapter,
        current_page,
        updated_at: Some(updated_at),
    }))
}

/// true, wenn `server` zeitlich nach `client` liegt. Unlesbare Werte gelten nicht als neuer.
pub(super) fn server_is_newer(server: &str, client: &str) -> bool {
    match (
        chrono::DateTime::parse_from_rfc3339(server.trim()),
        chrono::DateTime::parse_from_rfc3339(client.trim()),
    ) {
        (Ok(s), Ok(c)) => s > c,
        _ => false,
    }
}

/// Explizites Speichern des Reader-Fortschritts (T07).
///
/// `client_updated_at` ist der Zeitpunkt, zu dem der Client den Stand erzeugt
/// hat (bei Offline-Updates der Zeitpunkt des Lesens). Ist der Serverstand
/// neuer und zeigt auf ein anderes Kapitel, wird nicht überschrieben, sondern
/// ein Konflikt gemeldet. `force` überschreibt bewusst.
pub async fn save_reader_progress_checked(
    db: &SqlitePool,
    user_id: i64,
    book_id: &str,
    chapter: i64,
    total_chapters: i64,
    client_updated_at: Option<&str>,
    force: bool,
) -> AppResult<ReaderProgressOutcome> {
    if !force {
        if let (Some(current), Some(client)) = (load_reader_progress(db, user_id, book_id).await?, client_updated_at) {
            let newer = current.updated_at.as_deref().is_some_and(|u| server_is_newer(u, client));
            let differs = current.current_chapter.is_some_and(|c| c != chapter);
            if newer && differs {
                return Ok(ReaderProgressOutcome::Conflict(current));
            }
        }
    }
    save_reader_progress(db, user_id, book_id, chapter, total_chapters).await?;
    let saved = load_reader_progress(db, user_id, book_id)
        .await?
        .ok_or_else(|| AppError::Internal(anyhow::anyhow!("Fortschritt nach dem Speichern nicht gefunden")))?;
    Ok(ReaderProgressOutcome::Saved(saved))
}

/// Kapitel, die beim Weiterblättern höchstens als gelesen gelten. Größere Schritte sind Sprünge im Verzeichnis.
const MAX_READ_STEP: i64 = 3;

/// Gelesene Seiten beim Wechsel von Kapitel `from` zu `to`: Öffnen allein zählt nicht, erst das
/// Weiterblättern. Zurückblättern zieht dieselben Seiten wieder ab.
pub(super) fn chapter_step_pages(from: i64, to: i64, total: i64, pages: i64) -> i64 {
    if total <= 1 || pages <= 0 || (to - from).abs() > MAX_READ_STEP {
        return 0;
    }
    let start = |ch: i64| (ch as f64 / total as f64 * pages as f64).round() as i64;
    start(to) - start(from)
}

pub async fn save_reader_progress(
    db: &SqlitePool,
    user_id: i64,
    book_id: &str,
    chapter: i64,
    total_chapters: i64,
) -> AppResult<()> {
    use crate::util::today;
    let book_pages: Option<Option<i64>> = sqlx::query_scalar("SELECT page_count FROM books WHERE id = ?")
        .bind(book_id)
        .fetch_optional(db)
        .await?;
    let Some(pages) = book_pages else {
        return Err(AppError::NotFound);
    };
    let est_page = pages.map(|p| {
        if total_chapters <= 1 {
            p
        } else {
            (((chapter + 1) as f64 / total_chapters as f64) * p as f64).round().clamp(1.0, p as f64) as i64
        }
    });
    let now = now_iso();
    let today_str = today();
    let prev: Option<(String, Option<i64>)> =
        sqlx::query_as("SELECT status, current_chapter FROM reading_states WHERE user_id = ? AND book_id = ?")
            .bind(user_id)
            .bind(book_id)
            .fetch_optional(db)
            .await?;
    sqlx::query(
        "INSERT INTO reading_states (user_id, book_id, status, current_page, current_chapter, started_at, updated_at)
         VALUES (?, ?, 'reading', ?, ?, ?, ?)
         ON CONFLICT(user_id, book_id) DO UPDATE SET
            status = CASE WHEN reading_states.status = 'unread' THEN 'reading' ELSE reading_states.status END,
            started_at = COALESCE(reading_states.started_at, excluded.started_at),
            current_page = COALESCE(excluded.current_page, reading_states.current_page),
            current_chapter = excluded.current_chapter,
            updated_at = excluded.updated_at",
    )
    .bind(user_id)
    .bind(book_id)
    .bind(est_page)
    .bind(chapter)
    .bind(&today_str)
    .bind(&now)
    .execute(db)
    .await?;
    let _ = crate::shelves::remove_from_up_next(db, user_id, book_id).await;

    if let (Some((status, Some(from))), Some(p)) = (prev, pages) {
        if status != "read" {
            let delta = chapter_step_pages(from, chapter, total_chapters, p);
            let mut tx = crate::util::begin_write(db).await?;
            crate::activity::book_page_change(&mut tx, user_id, book_id, &today_str, delta).await?;
            tx.commit().await?;
        }
    }
    Ok(())
}
