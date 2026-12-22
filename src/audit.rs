//! Protokoll für Löschungen und Zusammenführungen im globalen Bestand (T34 / F19).
//!
//! Das Protokoll ist bewusst „best effort“: Ein Schreibfehler wird geloggt, bricht die
//! bereits ausgeführte Aktion aber nicht ab (Datei und Datensatz sind dann schon weg).

use sqlx::SqlitePool;

use crate::{
    auth::CurrentUser,
    util::{new_id, now_iso},
};

pub const BOOK_DELETE: &str = "book_delete";
pub const BOOK_FILE_DELETE: &str = "book_file_delete";
pub const BOOK_MERGE: &str = "book_merge";
pub const BOOK_RESTORE: &str = "book_restore";
pub const BOOK_PURGE: &str = "book_purge";
pub const BOOK_SPLIT: &str = "book_split";

/// Titel eines Buchs, solange es noch existiert (vor dem Löschen aufrufen).
pub async fn book_title(db: &SqlitePool, book_id: &str) -> Option<String> {
    sqlx::query_scalar("SELECT title FROM books WHERE id = ?")
        .bind(book_id)
        .fetch_optional(db)
        .await
        .ok()
        .flatten()
}

/// Schreibt einen Protokolleintrag mit Nutzer und Zeitpunkt.
pub async fn record(
    db: &SqlitePool,
    user: &CurrentUser,
    action: &str,
    book_id: &str,
    book_title: Option<&str>,
    detail: Option<&str>,
) {
    let res = sqlx::query(
        "INSERT INTO audit_log (id, user_id, username, action, book_id, book_title, detail, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(new_id())
    .bind(user.id)
    .bind(&user.username)
    .bind(action)
    .bind(book_id)
    .bind(book_title)
    .bind(detail)
    .bind(now_iso())
    .execute(db)
    .await;
    match res {
        Ok(_) => tracing::info!(user = %user.username, action, book_id, "audit"),
        Err(e) => tracing::warn!(error = %e, action, book_id, "audit log write failed"),
    }
}
