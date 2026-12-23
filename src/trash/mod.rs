//! Papierkorb: Gelöschte und zusammengeführte Bücher bleiben `KEEP_DAYS` Tage wiederherstellbar.
//!
//! Statt alle Abfragen auf `books` um „nicht gelöscht“ zu ergänzen, wird das Buch wirklich gelöscht.
//! Vorher sichert `snapshot::capture` alle Zeilen, die am Buch hängen, als JSON in `book_trash`.
//! Die Dateien wandern nach DATA_DIR/trash/{id}/ und beim Wiederherstellen an ihren alten Platz.

mod api;
mod files;
mod restore;
mod snapshot;

pub use api::*;
pub use snapshot::Snapshot;

use serde::{Deserialize, Serialize};
use sqlx::SqliteConnection;

use crate::{
    error::{AppError, AppResult},
    state::AppState,
    util::{new_id, now_iso},
};

pub const KEEP_DAYS: i64 = 30;

/// Inhalt von `book_trash.snapshot`.
#[derive(Serialize, Deserialize)]
struct TrashData {
    /// Das gelöschte bzw. im anderen aufgegangene Buch.
    book: Snapshot,
    /// Nur beim Zusammenführen: das behaltene Buch vorher und nachher.
    keep_before: Option<Snapshot>,
    keep_after: Option<Snapshot>,
}

async fn insert_row(
    conn: &mut SqliteConnection,
    user_id: i64,
    kind: &str,
    keep: Option<(&str, &str)>,
    data: &TrashData,
) -> AppResult<String> {
    let id = new_id();
    let (count, size) = data.book.file_totals();
    sqlx::query(
        "INSERT INTO book_trash (id, user_id, kind, book_id, title, authors, keep_id, keep_title,
                                 file_count, file_size, snapshot, deleted_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(user_id)
    .bind(kind)
    .bind(&data.book.book_id)
    .bind(data.book.book_text("title"))
    .bind(data.book.book_text("authors"))
    .bind(keep.map(|k| k.0))
    .bind(keep.map(|k| k.1))
    .bind(count)
    .bind(size)
    .bind(to_json(data)?)
    .bind(now_iso())
    .execute(conn)
    .await?;
    Ok(id)
}

fn to_json(data: &TrashData) -> AppResult<String> {
    serde_json::to_string(data).map_err(|e| AppError::Internal(e.into()))
}

/// Löscht ein Buch und legt es in den Papierkorb des Nutzers. Rechte prüft der Aufrufer.
/// Gibt `false` zurück, wenn es das Buch nicht gibt.
pub async fn delete_book(state: &AppState, user_id: i64, book_id: &str) -> AppResult<bool> {
    let mut tx = crate::util::begin_write(&state.db).await?;
    let Some(book) = snapshot::capture(&mut tx, book_id).await? else {
        return Ok(false);
    };
    let paths = book.file_paths();
    let data = TrashData { book, keep_before: None, keep_after: None };
    let trash_id = insert_row(&mut tx, user_id, "delete", None, &data).await?;
    sqlx::query("DELETE FROM books WHERE id = ?").bind(book_id).execute(&mut *tx).await?;
    crate::books::cleanup_genres(&mut tx).await?;
    tx.commit().await?;
    files::stash(state, &trash_id, book_id, &paths).await;
    Ok(true)
}

/// Zustand beider Bücher vor dem Zusammenführen. Aufrufen, bevor `merge_books` etwas ändert.
pub struct MergeCapture {
    drop: Snapshot,
    keep: Snapshot,
}

pub async fn capture_merge(conn: &mut SqliteConnection, keep_id: &str, drop_id: &str) -> AppResult<MergeCapture> {
    let keep = snapshot::capture(&mut *conn, keep_id).await?.ok_or(AppError::NotFound)?;
    let drop = snapshot::capture(&mut *conn, drop_id).await?.ok_or(AppError::NotFound)?;
    Ok(MergeCapture { drop, keep })
}

/// Legt das Zusammenführen in derselben Transaktion im Papierkorb ab.
/// Liefert die Eintrags-ID und die Dateien, die am behaltenen Buch nicht gebraucht werden (doppelt vorhanden).
pub async fn store_merge(conn: &mut SqliteConnection, user_id: i64, cap: MergeCapture) -> AppResult<(String, Vec<String>)> {
    let after = snapshot::capture(&mut *conn, &cap.keep.book_id).await?.ok_or(AppError::NotFound)?;
    let kept = after.file_paths();
    let unused = cap.drop.file_paths().into_iter().filter(|p| !kept.contains(p)).collect();
    let keep_id = cap.keep.book_id.clone();
    let keep_title = cap.keep.book_text("title");
    let data = TrashData { book: cap.drop, keep_before: Some(cap.keep), keep_after: Some(after) };
    let id = insert_row(conn, user_id, "merge", Some((&keep_id, &keep_title)), &data).await?;
    Ok((id, unused))
}

/// Nach dem Commit des Zusammenführens: übrige Dateien und Cover des entfernten Buchs sichern.
pub async fn finish_merge(state: &AppState, trash_id: &str, drop_id: &str, unused: &[String]) {
    files::stash(state, trash_id, drop_id, unused).await;
}

/// Hält fest, was die Nacharbeiten (Besitzart, Wunschliste) am behaltenen Buch noch geändert haben.
pub async fn refresh_merge(state: &AppState, trash_id: &str, keep_id: &str) -> AppResult<()> {
    let mut tx = crate::util::begin_write(&state.db).await?;
    let raw: String =
        sqlx::query_scalar("SELECT snapshot FROM book_trash WHERE id = ?").bind(trash_id).fetch_one(&mut *tx).await?;
    let mut data: TrashData = serde_json::from_str(&raw).map_err(|e| AppError::Internal(e.into()))?;
    data.keep_after = snapshot::capture(&mut tx, keep_id).await?;
    sqlx::query("UPDATE book_trash SET snapshot = ? WHERE id = ?")
        .bind(to_json(&data)?)
        .bind(trash_id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(())
}

/// Entfernt Einträge, die älter als `KEEP_DAYS` Tage sind, samt Dateien. Läuft jede Nacht.
pub async fn purge_expired(state: &AppState) -> AppResult<usize> {
    let limit = (chrono::Utc::now() - chrono::Duration::days(KEEP_DAYS)).format("%Y-%m-%dT%H:%M:%SZ").to_string();
    let ids: Vec<String> = sqlx::query_scalar("DELETE FROM book_trash WHERE deleted_at < ? RETURNING id")
        .bind(limit)
        .fetch_all(&state.db)
        .await?;
    for id in &ids {
        files::remove(state, id).await;
    }
    // Ordner ohne Eintrag (z. B. nach dem Löschen eines Nutzers).
    let known: Vec<String> = sqlx::query_scalar("SELECT id FROM book_trash").fetch_all(&state.db).await?;
    files::remove_unknown(state, &known).await;
    Ok(ids.len())
}

#[cfg(test)]
mod tests;
