use serde::Serialize;
use sqlx::{FromRow, SqlitePool};

use crate::{
    error::AppResult,
    util::now_iso,
};

use super::*;

// ─── UNDO LOG (T24) ───

#[derive(Debug, Clone, Serialize)]
pub struct UndoConflict {
    pub book_id: String,
    pub title: Option<String>,
    pub reason: String,
    pub updated_at: Option<String>,
    pub last_device: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct UndoReport {
    pub group_id: Option<String>,
    pub restored_count: usize,
    pub restored_book_ids: Vec<String>,
    pub conflicts: Vec<UndoConflict>,
}

pub async fn record_undo_entry(
    db: &SqlitePool,
    user_id: i64,
    group_id: &str,
    book_id: &str,
    field: &str,
    old_value: Option<&str>,
    new_value: Option<&str>,
    created_at: &str,
) -> AppResult<()> {
    sqlx::query(
        "INSERT INTO book_undo_log (user_id, group_id, book_id, field, old_value, new_value, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(user_id)
    .bind(group_id)
    .bind(book_id)
    .bind(field)
    .bind(old_value)
    .bind(new_value)
    .bind(created_at)
    .execute(db)
    .await?;
    Ok(())
}

pub async fn get_user_book_shelf_ids(db: &SqlitePool, user_id: i64, book_id: &str) -> AppResult<Vec<String>> {
    let rows: Vec<String> = sqlx::query_scalar(
        "SELECT sb.shelf_id
         FROM shelf_books sb
         JOIN shelves s ON s.id = sb.shelf_id
         WHERE sb.book_id = ? AND s.user_id = ?
         ORDER BY sb.shelf_id ASC",
    )
    .bind(book_id)
    .bind(user_id)
    .fetch_all(db)
    .await?;
    Ok(rows)
}

pub async fn get_user_book_ownership(db: &SqlitePool, user_id: i64, book_id: &str) -> AppResult<String> {
    let own: Option<String> = sqlx::query_scalar(
        "SELECT ownership FROM reading_states WHERE user_id = ? AND book_id = ?",
    )
    .bind(user_id)
    .bind(book_id)
    .fetch_optional(db)
    .await?;
    Ok(own.unwrap_or_else(|| "none".to_string()))
}

pub async fn record_shelves_undo(
    db: &SqlitePool,
    user_id: i64,
    group_id: &str,
    book_id: &str,
    old_shelves: &[String],
    new_shelves: &[String],
    created_at: &str,
) -> AppResult<()> {
    let mut old_sorted = old_shelves.to_vec();
    old_sorted.sort();
    old_sorted.dedup();
    let mut new_sorted = new_shelves.to_vec();
    new_sorted.sort();
    new_sorted.dedup();
    if old_sorted == new_sorted {
        return Ok(());
    }
    let old_json = serde_json::to_string(&old_sorted).unwrap_or_else(|_| "[]".into());
    let new_json = serde_json::to_string(&new_sorted).unwrap_or_else(|_| "[]".into());
    record_undo_entry(
        db,
        user_id,
        group_id,
        book_id,
        "shelves",
        Some(&old_json),
        Some(&new_json),
        created_at,
    )
    .await
}

fn undo_field_priority(field: &str) -> u8 {
    match field {
        "status" => 0,
        "ownership" => 1,
        "current_page" => 2,
        "shelves" => 3,
        _ => 4,
    }
}

pub async fn undo_last_change(
    pool: &SqlitePool,
    user_id: i64,
    group_id: Option<String>,
) -> AppResult<UndoReport> {
    let target_group: Option<String> = match group_id.map(|g| g.trim().to_string()).filter(|g| !g.is_empty()) {
        Some(g) => {
            sqlx::query_scalar(
                "SELECT group_id FROM book_undo_log WHERE user_id = ? AND group_id = ? LIMIT 1",
            )
            .bind(user_id)
            .bind(&g)
            .fetch_optional(pool)
            .await?
        }
        None => {
            sqlx::query_scalar(
                "SELECT group_id FROM book_undo_log WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 1",
            )
            .bind(user_id)
            .fetch_optional(pool)
            .await?
        }
    };

    let Some(gid) = target_group else {
        return Ok(UndoReport {
            group_id: None,
            restored_count: 0,
            restored_book_ids: Vec::new(),
            conflicts: Vec::new(),
        });
    };

    #[derive(FromRow)]
    struct UndoRow {
        id: i64,
        book_id: String,
        field: String,
        old_value: Option<String>,
        new_value: Option<String>,
        created_at: String,
    }

    let rows: Vec<UndoRow> = sqlx::query_as(
        "SELECT id, book_id, field, old_value, new_value, created_at
         FROM book_undo_log
         WHERE user_id = ? AND group_id = ?
         ORDER BY id ASC",
    )
    .bind(user_id)
    .bind(&gid)
    .fetch_all(pool)
    .await?;

    let mut per_book: Vec<(String, Vec<UndoRow>)> = Vec::new();
    for row in rows {
        if let Some((_, list)) = per_book.iter_mut().find(|(bid, _)| *bid == row.book_id) {
            list.push(row);
        } else {
            let bid = row.book_id.clone();
            per_book.push((bid, vec![row]));
        }
    }

    let mut restored_book_ids: Vec<String> = Vec::new();
    let mut conflicts: Vec<UndoConflict> = Vec::new();

    for (book_id, mut entries) in per_book {
        let title: Option<String> = sqlx::query_scalar("SELECT title FROM books WHERE id = ?")
            .bind(&book_id)
            .fetch_optional(pool)
            .await?;

        if title.is_none() || crate::visibility::ensure_accessible(pool, user_id, &book_id).await.is_err() {
            conflicts.push(UndoConflict {
                book_id,
                title,
                reason: "Das Buch ist nicht mehr verfügbar oder nicht mehr freigegeben.".into(),
                updated_at: None,
                last_device: None,
            });
            continue;
        }

        let ref_created_at = entries
            .iter()
            .map(|e| e.created_at.as_str())
            .max()
            .unwrap_or("")
            .to_string();
        let undo_ts = chrono::DateTime::parse_from_rfc3339(ref_created_at.trim())
            .ok()
            .map(|dt| dt.timestamp());

        // 1. Check reading_states.updated_at for newer updates after created_at.
        let rs_updated_at: Option<String> = sqlx::query_scalar(
            "SELECT updated_at FROM reading_states WHERE user_id = ? AND book_id = ?",
        )
        .bind(user_id)
        .bind(&book_id)
        .fetch_optional(pool)
        .await?;

        if let Some(ref rs_upd) = rs_updated_at {
            if server_is_newer(rs_upd, &ref_created_at) {
                conflicts.push(UndoConflict {
                    book_id,
                    title,
                    reason: "Der Lesestand wurde nach dieser Änderung erneut aktualisiert.".into(),
                    updated_at: Some(rs_upd.clone()),
                    last_device: None,
                });
                continue;
            }
        }

        // 2. Check koreader_sync_history for newer device sync after created_at.
        let hist_newer: Option<(String, i64, String)> = sqlx::query_as(
            "SELECT device, timestamp, created_at
             FROM koreader_sync_history
             WHERE user_id = ?
               AND (book_id = ? OR document IN (
                   SELECT h.koreader_hash FROM book_file_hashes h JOIN book_files f ON f.id = h.book_file_id WHERE f.book_id = ?
               ))
             ORDER BY timestamp DESC, created_at DESC
             LIMIT 1",
        )
        .bind(user_id)
        .bind(&book_id)
        .bind(&book_id)
        .fetch_optional(pool)
        .await?;

        if let Some((dev, ts, ks_created)) = hist_newer {
            let newer_by_iso = server_is_newer(&ks_created, &ref_created_at);
            let newer_by_ts = undo_ts.is_some_and(|u| ts > u);
            if newer_by_iso || newer_by_ts {
                let clean_dev = if dev.trim().is_empty() {
                    "KOReader".to_string()
                } else {
                    dev.trim().to_string()
                };
                conflicts.push(UndoConflict {
                    book_id,
                    title,
                    reason: format!("Neuerer Sync-Stand von {} vorhanden.", clean_dev),
                    updated_at: Some(ks_created),
                    last_device: Some(clean_dev),
                });
                continue;
            }
        }

        // 3. Check koreader_sync active row for newer timestamp after created_at.
        let sync_newer: Option<(String, i64)> = sqlx::query_as(
            "SELECT ks.device, ks.timestamp
             FROM koreader_sync ks
             JOIN book_file_hashes bfh ON bfh.koreader_hash = ks.document JOIN book_files bf ON bf.id = bfh.book_file_id
             WHERE ks.user_id = ? AND bf.book_id = ?
             ORDER BY ks.timestamp DESC
             LIMIT 1",
        )
        .bind(user_id)
        .bind(&book_id)
        .fetch_optional(pool)
        .await?;

        if let Some((dev, ts)) = sync_newer {
            if undo_ts.is_some_and(|u| ts > u) {
                let clean_dev = if dev.trim().is_empty() {
                    "KOReader".to_string()
                } else {
                    dev.trim().to_string()
                };
                conflicts.push(UndoConflict {
                    book_id,
                    title,
                    reason: format!("Neuerer KOReader-Stand von {} vorhanden.", clean_dev),
                    updated_at: rs_updated_at,
                    last_device: Some(clean_dev),
                });
                continue;
            }
        }

        entries.sort_by_key(|e| (undo_field_priority(&e.field), e.id));
        let now = now_iso();
        let today_str = crate::util::today();
        let mut tx = crate::util::begin_write(pool).await?;

        for entry in &entries {
            match entry.field.as_str() {
                "status" => {
                    let old_status = entry.old_value.as_deref().unwrap_or("unread");
                    match old_status {
                        "unread" => {
                            sqlx::query(
                                "INSERT INTO reading_states (user_id, book_id, status, started_at, finished_at, current_page, updated_at)
                                 VALUES (?, ?, 'unread', NULL, NULL, NULL, ?)
                                 ON CONFLICT(user_id, book_id) DO UPDATE SET
                                    status = 'unread',
                                    started_at = NULL,
                                    finished_at = NULL,
                                    current_page = NULL,
                                    updated_at = excluded.updated_at",
                            )
                            .bind(user_id)
                            .bind(&book_id)
                            .bind(&now)
                            .execute(&mut *tx)
                            .await?;
                        }
                        "reading" => {
                            sqlx::query(
                                "INSERT INTO reading_states (user_id, book_id, status, started_at, finished_at, updated_at)
                                 VALUES (?, ?, 'reading', ?, NULL, ?)
                                 ON CONFLICT(user_id, book_id) DO UPDATE SET
                                    status = 'reading',
                                    started_at = COALESCE(reading_states.started_at, excluded.started_at),
                                    finished_at = NULL,
                                    updated_at = excluded.updated_at",
                            )
                            .bind(user_id)
                            .bind(&book_id)
                            .bind(&today_str)
                            .bind(&now)
                            .execute(&mut *tx)
                            .await?;
                        }
                        "abandoned" => {
                            sqlx::query(
                                "INSERT INTO reading_states (user_id, book_id, status, finished_at, updated_at)
                                 VALUES (?, ?, 'abandoned', NULL, ?)
                                 ON CONFLICT(user_id, book_id) DO UPDATE SET
                                    status = 'abandoned',
                                    finished_at = NULL,
                                    updated_at = excluded.updated_at",
                            )
                            .bind(user_id)
                            .bind(&book_id)
                            .bind(&now)
                            .execute(&mut *tx)
                            .await?;
                        }
                        "read" => {
                            sqlx::query(
                                "INSERT INTO reading_states (user_id, book_id, status, finished_at, updated_at)
                                 VALUES (?, ?, 'read', ?, ?)
                                 ON CONFLICT(user_id, book_id) DO UPDATE SET
                                    status = 'read',
                                    finished_at = COALESCE(reading_states.finished_at, excluded.finished_at),
                                    updated_at = excluded.updated_at",
                            )
                            .bind(user_id)
                            .bind(&book_id)
                            .bind(&today_str)
                            .bind(&now)
                            .execute(&mut *tx)
                            .await?;
                        }
                        _ => {}
                    }
                }
                "ownership" => {
                    let old_own = entry
                        .old_value
                        .as_deref()
                        .and_then(normalize_ownership)
                        .unwrap_or("none");
                    sqlx::query(
                        "INSERT INTO reading_states (user_id, book_id, status, ownership, updated_at)
                         VALUES (?, ?, 'unread', ?, ?)
                         ON CONFLICT(user_id, book_id) DO UPDATE SET
                            ownership = excluded.ownership,
                            updated_at = excluded.updated_at",
                    )
                    .bind(user_id)
                    .bind(&book_id)
                    .bind(old_own)
                    .bind(&now)
                    .execute(&mut *tx)
                    .await?;
                }
                "current_page" => {
                    let old_page: Option<i64> = entry
                        .old_value
                        .as_deref()
                        .and_then(|s| s.trim().parse::<i64>().ok());
                    sqlx::query(
                        "INSERT INTO reading_states (user_id, book_id, status, current_page, updated_at)
                         VALUES (?, ?, 'unread', ?, ?)
                         ON CONFLICT(user_id, book_id) DO UPDATE SET
                            current_page = excluded.current_page,
                            updated_at = excluded.updated_at",
                    )
                    .bind(user_id)
                    .bind(&book_id)
                    .bind(old_page)
                    .bind(&now)
                    .execute(&mut *tx)
                    .await?;
                }
                // Läuft nach "status", dessen Wechsel die Priorität per Trigger leert.
                "wishlist_rank" => {
                    let old_rank = entry.old_value.as_deref().and_then(|s| s.parse::<i64>().ok());
                    sqlx::query("UPDATE reading_states SET wishlist_rank = ? WHERE user_id = ? AND book_id = ?")
                        .bind(old_rank)
                        .bind(user_id)
                        .bind(&book_id)
                        .execute(&mut *tx)
                        .await?;
                }
                // old_value = Tag, new_value = verbuchte Seiten und gemerkte Rückschritte.
                "page_log" => {
                    let booked = entry.new_value.as_deref().and_then(crate::activity::PageBooking::decode);
                    if let (Some(date), Some(booking)) = (entry.old_value.as_deref(), booked) {
                        crate::activity::undo_page_booking(&mut tx, user_id, &book_id, date, booking).await?;
                    }
                }
                "shelves" => {
                    let old_shelves: Vec<String> = entry
                        .old_value
                        .as_deref()
                        .and_then(|s| serde_json::from_str(s).ok())
                        .unwrap_or_default();
                    sqlx::query(
                        "DELETE FROM shelf_books
                         WHERE book_id = ? AND shelf_id IN (SELECT id FROM shelves WHERE user_id = ?)",
                    )
                    .bind(&book_id)
                    .bind(user_id)
                    .execute(&mut *tx)
                    .await?;
                    for sid in old_shelves {
                        sqlx::query(
                            "INSERT OR IGNORE INTO shelf_books (shelf_id, book_id, added_at)
                             SELECT id, ?, ? FROM shelves WHERE id = ? AND user_id = ?",
                        )
                        .bind(&book_id)
                        .bind(&now)
                        .bind(&sid)
                        .bind(user_id)
                        .execute(&mut *tx)
                        .await?;
                    }
                }
                _ => {}
            }

            sqlx::query("DELETE FROM book_undo_log WHERE id = ? AND user_id = ?")
                .bind(entry.id)
                .bind(user_id)
                .execute(&mut *tx)
                .await?;
        }

        tx.commit().await?;
        restored_book_ids.push(book_id);
    }

    Ok(UndoReport {
        group_id: Some(gid),
        restored_count: restored_book_ids.len(),
        restored_book_ids,
        conflicts,
    })
}
