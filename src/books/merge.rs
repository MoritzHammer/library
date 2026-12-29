use sqlx::FromRow;

use crate::{
    error::{AppError, AppResult},
    util::now_iso,
};

use super::*;

fn combine_ownership(keep: &str, drop_own: &str) -> &'static str {
    match (keep, drop_own) {
        ("both", _) | (_, "both") => "both",
        ("physical", "digital") | ("digital", "physical") => "both",
        ("physical", _) | (_, "physical") => "physical",
        ("digital", _) | (_, "digital") => "digital",
        ("library", _) | (_, "library") => "library",
        _ => "none",
    }
}

/// Merges `drop_id` into `keep_id`, preserving all e-book files, shelves, genres, quotes,
/// reading sessions, activity logs, suggestions, and non-empty metadata, then moves `drop_id` to the trash.
pub async fn merge_books(
    state: &crate::state::AppState,
    user_id: i64,
    keep_id: &str,
    drop_id: &str,
) -> AppResult<BookDetail> {
    let db = &state.db;
    if keep_id.trim().is_empty() || drop_id.trim().is_empty() || keep_id == drop_id {
        return Err(AppError::bad("Bitte zwei unterschiedliche Bücher zum Zusammenführen wählen."));
    }

    // Zusammenführen darf nur der Besitzer beider Bücher; fremde Bücher bleiben unsichtbar (404).
    let keep_exists: Option<i64> = sqlx::query_scalar("SELECT has_cover FROM books WHERE id = ? AND added_by = ?")
        .bind(keep_id)
        .bind(user_id)
        .fetch_optional(db)
        .await?;
    let drop_exists: Option<i64> = sqlx::query_scalar("SELECT has_cover FROM books WHERE id = ? AND added_by = ?")
        .bind(drop_id)
        .bind(user_id)
        .fetch_optional(db)
        .await?;
    let (Some(keep_has_cover), Some(drop_has_cover)) = (keep_exists, drop_exists) else {
        return Err(AppError::NotFound);
    };

    // If keeper has no cover yet and dropped book has one, copy its cover files over first.
    let mut copied_cover = false;
    if keep_has_cover == 0 && drop_has_cover != 0 {
        let src_full = crate::covers::cover_path(state, drop_id, false);
        let src_thumb = crate::covers::cover_path(state, drop_id, true);
        let dst_full = crate::covers::cover_path(state, keep_id, false);
        let dst_thumb = crate::covers::cover_path(state, keep_id, true);
        if tokio::fs::copy(&src_full, &dst_full).await.is_ok() {
            let _ = tokio::fs::copy(&src_thumb, &dst_thumb).await;
            copied_cover = true;
        }
    }

    let mut tx = crate::util::begin_write(db).await?;
    // Stand beider Bücher für den Papierkorb, damit sich das Zusammenführen rückgängig machen lässt.
    let before = crate::trash::capture_merge(&mut tx, keep_id, drop_id).await?;

    // 1. Move non-duplicate e-book files to keep_id (skip exact same sha256 already on keep_id).
    sqlx::query(
        "DELETE FROM book_files
         WHERE book_id = ?
           AND sha256 IN (SELECT sha256 FROM book_files WHERE book_id = ?)",
    )
    .bind(drop_id)
    .bind(keep_id)
    .execute(&mut *tx)
    .await?;
    sqlx::query("UPDATE book_files SET book_id = ? WHERE book_id = ?")
        .bind(keep_id)
        .bind(drop_id)
        .execute(&mut *tx)
        .await?;

    // 2. Merge shelves, genres, quotes, sessions, history, activity, queues & suggestions.
    sqlx::query(
        "INSERT OR IGNORE INTO shelf_books (shelf_id, book_id, added_at)
         SELECT shelf_id, ?, added_at FROM shelf_books WHERE book_id = ?",
    )
    .bind(keep_id)
    .bind(drop_id)
    .execute(&mut *tx)
    .await?;

    // Leseliste zum Jahresziel wandert mit (Position und Jahr bleiben erhalten).
    sqlx::query(
        "INSERT OR IGNORE INTO reading_goal_books (user_id, year, book_id, position, added_at)
         SELECT user_id, year, ?, position, added_at FROM reading_goal_books WHERE book_id = ?",
    )
    .bind(keep_id)
    .bind(drop_id)
    .execute(&mut *tx)
    .await?;

    // Plätze in der Top 10 wandern mit. Steht das behaltene Buch schon in der Liste, gilt sein Platz.
    sqlx::query(
        "INSERT OR IGNORE INTO top_ten (user_id, year, book_id, position)
         SELECT user_id, year, ?, position FROM top_ten WHERE book_id = ?",
    )
    .bind(keep_id)
    .bind(drop_id)
    .execute(&mut *tx)
    .await?;

    // Eigene Tags des Nutzers wandern mit (fremde Tags bleiben beim Nutzer der Zuordnung).
    sqlx::query(
        "INSERT OR IGNORE INTO book_tags (book_id, tag_id)
         SELECT ?, bt.tag_id FROM book_tags bt JOIN tags t ON t.id = bt.tag_id
         WHERE bt.book_id = ? AND t.user_id = ?",
    )
    .bind(keep_id)
    .bind(drop_id)
    .bind(user_id)
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        "INSERT OR IGNORE INTO book_genres (book_id, genre_id)
         SELECT ?, genre_id FROM book_genres WHERE book_id = ?",
    )
    .bind(keep_id)
    .bind(drop_id)
    .execute(&mut *tx)
    .await?;

    for table in [
        "book_quotes",
        "reading_sessions",
        "rating_history",
        "reading_logs",
        "reading_timers",
        "koreader_sync_history",
        "group_read_members",
    ] {
        let sql = format!("UPDATE {table} SET book_id = ? WHERE book_id = ?");
        sqlx::query(sqlx::AssertSqlSafe(sql.as_str()))
            .bind(keep_id)
            .bind(drop_id)
            .execute(&mut *tx)
            .await?;
    }
    // Teilen-Links und Lesekreis-Anfragen hängen per CASCADE am Buch und gingen sonst mit ihm verloren.
    // Mehrere aktive Links sind unkritisch: Widerrufen gilt immer für alle Links des Buchs.
    for table in ["book_shares", "internal_requests"] {
        let sql = format!("UPDATE {table} SET book_id = ? WHERE book_id = ?");
        sqlx::query(sqlx::AssertSqlSafe(sql.as_str()))
            .bind(keep_id)
            .bind(drop_id)
            .execute(&mut *tx)
            .await?;
    }
    sqlx::query("UPDATE book_suggestions SET accepted_book_id = ? WHERE accepted_book_id = ?")
        .bind(keep_id)
        .bind(drop_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("UPDATE OR IGNORE wishlist_reservations SET book_id = ? WHERE book_id = ?")
        .bind(keep_id)
        .bind(drop_id)
        .execute(&mut *tx)
        .await?;

    // 3. Merge reading_states per user (combining ownership & backfilling missing fields).
    #[derive(FromRow)]
    struct RsRow {
        user_id: i64,
        status: String,
        ownership: String,
        rating: Option<i64>,
        current_page: Option<i64>,
        current_chapter: Option<i64>,
        started_at: Option<String>,
        finished_at: Option<String>,
        notes: Option<String>,
        wishlist_rank: Option<i64>,
        library_due_at: Option<String>,
        lent_to: Option<String>,
        lent_at: Option<String>,
        plan_target_date: Option<String>,
        plan_paused: bool,
        is_private: i64,
        updated_at: String,
    }
    let drop_states: Vec<RsRow> = sqlx::query_as(
        "SELECT user_id, status, ownership, rating, current_page, current_chapter,
                started_at, finished_at, notes, wishlist_rank, library_due_at,
                lent_to, lent_at, plan_target_date, plan_paused, is_private, updated_at
         FROM reading_states WHERE book_id = ?",
    )
    .bind(drop_id)
    .fetch_all(&mut *tx)
    .await?;

    for ds in drop_states {
        let keep_state: Option<RsRow> = sqlx::query_as(
            "SELECT user_id, status, ownership, rating, current_page, current_chapter,
                    started_at, finished_at, notes, wishlist_rank, library_due_at,
                    lent_to, lent_at, plan_target_date, plan_paused, is_private, updated_at
             FROM reading_states WHERE user_id = ? AND book_id = ?",
        )
        .bind(ds.user_id)
        .bind(keep_id)
        .fetch_optional(&mut *tx)
        .await?;

        if let Some(ks) = keep_state {
            let status = if ks.status == "unread" && ds.status != "unread" {
                ds.status
            } else {
                ks.status
            };
            let ownership = combine_ownership(&ks.ownership, &ds.ownership);
            let notes = match (ks.notes, ds.notes) {
                (Some(a), Some(b)) if !a.trim().is_empty() && !b.trim().is_empty() && a != b => {
                    Some(format!("{a}\n\n{b}"))
                }
                (Some(a), _) if !a.trim().is_empty() => Some(a),
                (_, Some(b)) if !b.trim().is_empty() => Some(b),
                _ => None,
            };
            let ks_has_plan = ks.plan_target_date.is_some();
            let next_plan_date = ks.plan_target_date.or(ds.plan_target_date);
            let next_plan_paused = if ks_has_plan {
                ks.plan_paused
            } else if next_plan_date.is_some() {
                ds.plan_paused
            } else {
                false
            };
            sqlx::query(
                "UPDATE reading_states SET
                    status = ?, ownership = ?,
                    rating = COALESCE(rating, ?),
                    current_page = COALESCE(current_page, ?),
                    current_chapter = COALESCE(current_chapter, ?),
                    started_at = COALESCE(started_at, ?),
                    finished_at = COALESCE(finished_at, ?),
                    notes = ?,
                    wishlist_rank = COALESCE(wishlist_rank, ?),
                    library_due_at = COALESCE(library_due_at, ?),
                    lent_to = COALESCE(lent_to, ?),
                    lent_at = COALESCE(lent_at, ?),
                    plan_target_date = ?,
                    plan_paused = ?,
                    updated_at = ?
                 WHERE user_id = ? AND book_id = ?",
            )
            .bind(status)
            .bind(ownership)
            .bind(ds.rating)
            .bind(ds.current_page)
            .bind(ds.current_chapter)
            .bind(ds.started_at)
            .bind(ds.finished_at)
            .bind(notes)
            .bind(ds.wishlist_rank)
            .bind(ds.library_due_at)
            .bind(ds.lent_to)
            .bind(ds.lent_at)
            .bind(next_plan_date)
            .bind(next_plan_paused)
            .bind(now_iso())
            .bind(ds.user_id)
            .bind(keep_id)
            .execute(&mut *tx)
            .await?;
        } else {
            sqlx::query(
                "INSERT INTO reading_states
                    (user_id, book_id, status, ownership, rating, current_page, current_chapter,
                     started_at, finished_at, notes, wishlist_rank, library_due_at, lent_to, lent_at,
                     plan_target_date, plan_paused, is_private, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            )
            .bind(ds.user_id)
            .bind(keep_id)
            .bind(ds.status)
            .bind(ds.ownership)
            .bind(ds.rating)
            .bind(ds.current_page)
            .bind(ds.current_chapter)
            .bind(ds.started_at)
            .bind(ds.finished_at)
            .bind(ds.notes)
            .bind(ds.wishlist_rank)
            .bind(ds.library_due_at)
            .bind(ds.lent_to)
            .bind(ds.lent_at)
            .bind(ds.plan_target_date)
            .bind(ds.plan_paused)
            .bind(ds.is_private)
            .bind(ds.updated_at)
            .execute(&mut *tx)
            .await?;
        }
    }

    // 4. Backfill missing scalar metadata on keep_id from drop_id.
    sqlx::query(
        "UPDATE books SET
            subtitle       = COALESCE(NULLIF(TRIM(subtitle), ''), (SELECT subtitle FROM books WHERE id = ?)),
            isbn13         = COALESCE(NULLIF(TRIM(isbn13), ''), (SELECT isbn13 FROM books WHERE id = ?)),
            isbn10         = COALESCE(NULLIF(TRIM(isbn10), ''), (SELECT isbn10 FROM books WHERE id = ?)),
            publisher      = COALESCE(NULLIF(TRIM(publisher), ''), (SELECT publisher FROM books WHERE id = ?)),
            published_date = COALESCE(NULLIF(TRIM(published_date), ''), (SELECT published_date FROM books WHERE id = ?)),
            language       = COALESCE(NULLIF(TRIM(language), ''), (SELECT language FROM books WHERE id = ?)),
            description    = COALESCE(NULLIF(TRIM(description), ''), (SELECT description FROM books WHERE id = ?)),
            page_count     = COALESCE(page_count, (SELECT page_count FROM books WHERE id = ?)),
            series         = COALESCE(NULLIF(TRIM(series), ''), (SELECT series FROM books WHERE id = ?)),
            series_index   = COALESCE(series_index, (SELECT series_index FROM books WHERE id = ?)),
            has_cover      = CASE WHEN ? = 1 THEN 1 ELSE has_cover END,
            cover_version  = CASE WHEN ? = 1 THEN cover_version + 1 ELSE cover_version END,
            updated_at     = ?
         WHERE id = ?",
    )
    .bind(drop_id)
    .bind(drop_id)
    .bind(drop_id)
    .bind(drop_id)
    .bind(drop_id)
    .bind(drop_id)
    .bind(drop_id)
    .bind(drop_id)
    .bind(drop_id)
    .bind(drop_id)
    .bind(i64::from(copied_cover))
    .bind(i64::from(copied_cover))
    .bind(now_iso())
    .bind(keep_id)
    .execute(&mut *tx)
    .await?;

    // 4b. Werk-Zuordnung (T16): Übernimmt das Behaltene die Gruppe des entfernten Buchs,
    // sofern es noch keine hat. Sonst fällt die Zuordnung mit dem Löschen weg.
    sqlx::query("UPDATE OR IGNORE work_books SET book_id = ? WHERE book_id = ? AND user_id = ?")
        .bind(keep_id)
        .bind(drop_id)
        .bind(user_id)
        .execute(&mut *tx)
        .await?;

    // 5. Delete the merged duplicate book row (cascading obsolete joins).
    sqlx::query("DELETE FROM books WHERE id = ?")
        .bind(drop_id)
        .execute(&mut *tx)
        .await?;

    let (trash_id, unused_files) = crate::trash::store_merge(&mut tx, user_id, before).await?;
    tx.commit().await?;
    crate::trash::finish_merge(state, &trash_id, drop_id, &unused_files).await;

    // Ensure digital/wishlist invariants remain clean after merge.
    let _ = sync_kindle_digital_ownership(db).await;
    let _ = crate::shelves::prune_owned_from_wishlists(db).await;
    if let Err(err) = crate::trash::refresh_merge(state, &trash_id, keep_id).await {
        tracing::warn!(error = %err, "could not refresh merge snapshot");
    }
    tracing::info!(user_id, keep_id, drop_id, "merged duplicate books");

    detail(db, user_id, keep_id).await
}
