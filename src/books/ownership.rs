use sqlx::SqlitePool;

use crate::{
    error::{AppError, AppResult},
    util::now_iso,
};

use super::*;

/// Sets per-user physical/digital/library ownership without modifying reading progress or notes.
pub async fn set_ownership(db: &SqlitePool, user_id: i64, book_id: &str, raw_ownership: &str) -> AppResult<()> {
    set_ownership_inner(db, user_id, book_id, raw_ownership, None).await
}

pub async fn set_ownership_with_undo(
    db: &SqlitePool,
    user_id: i64,
    book_id: &str,
    raw_ownership: &str,
    group_id: &str,
) -> AppResult<()> {
    set_ownership_inner(db, user_id, book_id, raw_ownership, Some(group_id)).await
}

async fn set_ownership_inner(
    db: &SqlitePool,
    user_id: i64,
    book_id: &str,
    raw_ownership: &str,
    undo_group_id: Option<&str>,
) -> AppResult<()> {
    let ownership = normalize_ownership(raw_ownership)
        .ok_or_else(|| AppError::bad("Unbekannte Besitzart (none, physical, digital, both, library)."))?;
    let prev_ownership: Option<String> = sqlx::query_scalar(
        "SELECT ownership FROM reading_states WHERE user_id = ? AND book_id = ?",
    )
    .bind(user_id)
    .bind(book_id)
    .fetch_optional(db)
    .await?;
    let old_own = prev_ownership.unwrap_or_else(|| "none".to_string());
    let now = now_iso();
    sqlx::query(
        "INSERT INTO reading_states (user_id, book_id, status, ownership, updated_at)
         VALUES (?, ?, 'unread', ?, ?)
         ON CONFLICT(user_id, book_id) DO UPDATE SET
            ownership = excluded.ownership,
            updated_at = excluded.updated_at",
    )
    .bind(user_id)
    .bind(book_id)
    .bind(ownership)
    .bind(&now)
    .execute(db)
    .await?;
    if let Some(gid) = undo_group_id {
        if ownership != old_own {
            record_undo_entry(
                db,
                user_id,
                gid,
                book_id,
                "ownership",
                Some(&old_own),
                Some(ownership),
                &now,
            )
            .await?;
        }
    }
    if is_owned_in_library(ownership) {
        let _ = crate::shelves::remove_from_wishlist(db, user_id, book_id).await;
    }
    Ok(())
}

/// Sets per-user private flag without modifying reading progress or notes.
pub async fn set_private(db: &SqlitePool, user_id: i64, book_id: &str, is_private: bool) -> AppResult<()> {
    sqlx::query(
        "INSERT INTO reading_states (user_id, book_id, status, is_private, updated_at)
         VALUES (?, ?, 'unread', ?, ?)
         ON CONFLICT(user_id, book_id) DO UPDATE SET
            is_private = excluded.is_private,
            updated_at = excluded.updated_at",
    )
    .bind(user_id)
    .bind(book_id)
    .bind(is_private)
    .bind(now_iso())
    .execute(db)
    .await?;
    Ok(())
}

/// Upgrades per-user ownership to 'digital' (or 'both' if already 'physical') when an e-book file is attached.
/// Also removes the book from the user's wishlist since it is now in the library.
pub async fn mark_digital_owned(db: &SqlitePool, user_id: i64, book_id: &str) -> AppResult<()> {
    sqlx::query(
        "INSERT INTO reading_states (user_id, book_id, status, ownership, updated_at)
         VALUES (?, ?, 'unread', 'digital', ?)
         ON CONFLICT(user_id, book_id) DO UPDATE SET
            ownership = CASE
                WHEN reading_states.ownership = 'physical' THEN 'both'
                WHEN reading_states.ownership IN ('none', 'library') THEN 'digital'
                ELSE reading_states.ownership
            END,
            updated_at = excluded.updated_at",
    )
    .bind(user_id)
    .bind(book_id)
    .bind(now_iso())
    .execute(db)
    .await?;
    let _ = crate::shelves::remove_from_wishlist(db, user_id, book_id).await;
    Ok(())
}

/// Upgrades per-user ownership to 'physical' (or 'both' if already 'digital' or files exist).
/// Also removes the book from the user's wishlist since it is now owned.
pub async fn mark_physical_owned(db: &SqlitePool, user_id: i64, book_id: &str) -> AppResult<()> {
    let has_file: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM book_files WHERE book_id = ?")
        .bind(book_id)
        .fetch_one(db)
        .await
        .unwrap_or(0);
    let insert_own = if has_file > 0 { "both" } else { "physical" };
    sqlx::query(
        "INSERT INTO reading_states (user_id, book_id, status, ownership, updated_at)
         VALUES (?, ?, 'unread', ?, ?)
         ON CONFLICT(user_id, book_id) DO UPDATE SET
            ownership = CASE
                WHEN reading_states.ownership IN ('digital', 'both') OR ? > 0 THEN 'both'
                ELSE 'physical'
            END,
            updated_at = excluded.updated_at",
    )
    .bind(user_id)
    .bind(book_id)
    .bind(insert_own)
    .bind(now_iso())
    .bind(has_file)
    .execute(db)
    .await?;
    let _ = crate::shelves::remove_from_wishlist(db, user_id, book_id).await;
    Ok(())
}

/// Ensures every book on a user's "Kindle" shelf OR with attached e-book files (and without
/// a "Physisch" tag) is automatically marked 'digital' (or 'both' if also physical).
pub async fn sync_kindle_digital_ownership(db: &SqlitePool) -> AppResult<()> {
    let now = now_iso();
    let mut tx = crate::util::begin_write(db).await?;

    // 1. Books explicitly on a "Physisch" shelf -> physical (or both if files exist)
    sqlx::query(
        "INSERT INTO reading_states (user_id, book_id, status, ownership, updated_at)
         SELECT DISTINCT s.user_id, sb.book_id, 'unread',
                CASE WHEN EXISTS (SELECT 1 FROM book_files bf WHERE bf.book_id = sb.book_id)
                     THEN 'both' ELSE 'physical' END,
                ?
         FROM shelf_books sb
         JOIN shelves s ON s.id = sb.shelf_id
         WHERE LOWER(TRIM(s.name)) IN ('physisch', 'physical')
         ON CONFLICT(user_id, book_id) DO UPDATE SET
             ownership = CASE
                 WHEN reading_states.ownership IN ('digital', 'both')
                      OR EXISTS (SELECT 1 FROM book_files bf WHERE bf.book_id = reading_states.book_id)
                 THEN 'both'
                 ELSE 'physical'
             END,
             updated_at = excluded.updated_at
         WHERE reading_states.ownership != CASE
                 WHEN reading_states.ownership IN ('digital', 'both')
                      OR EXISTS (SELECT 1 FROM book_files bf WHERE bf.book_id = reading_states.book_id)
                 THEN 'both'
                 ELSE 'physical'
             END",
    )
    .bind(&now)
    .execute(&mut *tx)
    .await?;

    // 2. Books on a user's "Kindle" shelf -> digital (or both if physical)
    sqlx::query(
        "INSERT INTO reading_states (user_id, book_id, status, ownership, updated_at)
         SELECT DISTINCT s.user_id, sb.book_id, 'unread', 'digital', ?
         FROM shelf_books sb
         JOIN shelves s ON s.id = sb.shelf_id
         WHERE LOWER(TRIM(s.name)) = 'kindle'
         ON CONFLICT(user_id, book_id) DO UPDATE SET
             ownership = CASE
                 WHEN reading_states.ownership = 'physical' THEN 'both'
                 WHEN reading_states.ownership IN ('none', 'library') THEN 'digital'
                 ELSE reading_states.ownership
             END,
             updated_at = excluded.updated_at
         WHERE reading_states.ownership IN ('physical', 'none', 'library')",
    )
    .bind(&now)
    .execute(&mut *tx)
    .await?;

    // 3. Books with attached files and without a physical ownership/tag -> automatically 'digital'
    sqlx::query(
        "INSERT INTO reading_states (user_id, book_id, status, ownership, updated_at)
         SELECT u.id, b.id, 'unread', 'digital', ?
         FROM users u
         JOIN books b ON EXISTS (SELECT 1 FROM book_files bf WHERE bf.book_id = b.id)
         LEFT JOIN reading_states rs ON rs.user_id = u.id AND rs.book_id = b.id
         WHERE COALESCE(rs.ownership, 'none') NOT IN ('digital', 'both', 'physical', 'library')
           AND NOT EXISTS (
               SELECT 1 FROM shelf_books sb
               JOIN shelves s ON s.id = sb.shelf_id
               WHERE s.user_id = u.id
                 AND sb.book_id = b.id
                 AND LOWER(TRIM(s.name)) IN ('physisch', 'physical')
           )
         ON CONFLICT(user_id, book_id) DO UPDATE SET
             ownership = CASE
                 WHEN reading_states.ownership = 'physical' THEN 'both'
                 WHEN reading_states.ownership IN ('none', 'library') THEN 'digital'
                 ELSE reading_states.ownership
             END,
             updated_at = excluded.updated_at
         WHERE reading_states.ownership IN ('physical', 'none', 'library')",
    )
    .bind(&now)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    let _ = crate::shelves::prune_owned_from_wishlists(db).await;
    Ok(())
}
