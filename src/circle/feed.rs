use serde::Serialize;
use serde_json::{json, Value};
use sqlx::{FromRow, SqlitePool};

use crate::{
    error::{AppError, AppResult},
    state::AppState,
    util::now_iso,
};

/// Ereignisse im In-Process-Broadcast-Channel fuer Server-Sent Events (/api/circle/stream).
#[derive(Debug, Clone)]
pub enum CircleBroadcastEvent {
    Activity {
        event_id: i64,
        actor_id: i64,
    },
    ActivityDeleted {
        event_id: i64,
        actor_id: i64,
    },
    Notification {
        user_id: i64,
        kind: String,
        reference_id: i64,
    },
}

// ─── ACTIVITY FEED & EVENT EMISSION ───

pub async fn record_event(
    state: &AppState,
    actor_id: i64,
    event_type: &str,
    book_id: Option<&str>,
    quote_id: Option<&str>,
    payload: Value,
) -> AppResult<i64> {
    let payload_str = serde_json::to_string(&payload).unwrap_or_else(|_| "{}".to_string());
    let event_id: i64 = sqlx::query_scalar(
        "INSERT INTO activity_events (actor_id, event_type, book_id, quote_id, payload_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         RETURNING id",
    )
    .bind(actor_id)
    .bind(event_type)
    .bind(book_id)
    .bind(quote_id)
    .bind(&payload_str)
    .bind(now_iso())
    .fetch_one(&state.db)
    .await?;

    let _ = state.circle_tx.send(CircleBroadcastEvent::Activity {
        event_id,
        actor_id,
    });
    Ok(event_id)
}

#[derive(Debug, Serialize, Clone)]
pub struct FeedItem {
    pub id: i64,
    pub actor_id: i64,
    pub actor_username: String,
    pub actor_display_name: Option<String>,
    pub event_type: String,
    pub book_id: Option<String>,
    pub quote_id: Option<String>,
    pub payload: Value,
    pub has_cover: bool,
    pub cover_version: i64,
    pub catalog_mode: String,
    pub has_files: bool,
    pub is_lent: bool,
    pub can_direct_clone: bool,
    pub can_request_ebook: bool,
    pub can_request_loan: bool,
    pub already_owned: bool,
    /// true, wenn der Betrachter selbst der Urheber ist (eigener Beitrag, löschbar).
    pub is_own: bool,
    pub created_at: String,
}

#[derive(Debug, Serialize)]
pub struct FeedResponse {
    pub items: Vec<FeedItem>,
    pub next_cursor: Option<i64>,
}

#[derive(FromRow)]
struct FeedRow {
    id: i64,
    actor_id: i64,
    actor_username: String,
    actor_display_name: Option<String>,
    event_type: String,
    book_id: Option<String>,
    quote_id: Option<String>,
    payload_json: String,
    created_at: String,
    catalog_mode: String,
    share_ratings: bool,
    has_cover: bool,
    cover_version: i64,
    isbn13: Option<String>,
    ownership: Option<String>,
    lent_to: Option<String>,
    has_files: bool,
}

const FEED_SELECT: &str = r#"
    SELECT ae.id,
           ae.actor_id,
           u.username AS actor_username,
           u.display_name AS actor_display_name,
           ae.event_type,
           ae.book_id,
           ae.quote_id,
           ae.payload_json,
           ae.created_at,
           COALESCE(s.catalog_mode, 'private') AS catalog_mode,
           COALESCE(s.share_ratings, 0) AS share_ratings,
           COALESCE(b.has_cover, 0) AS has_cover,
           COALESCE(b.cover_version, 0) AS cover_version,
           b.isbn13,
           rs.ownership,
           rs.lent_to,
           EXISTS(SELECT 1 FROM book_files bf WHERE bf.book_id = ae.book_id) AS has_files
    FROM activity_events ae
    LEFT JOIN user_follows uf ON uf.follower_id = ? AND uf.followee_id = ae.actor_id
    JOIN users u ON u.id = ae.actor_id
    LEFT JOIN user_sharing_settings s ON s.user_id = ae.actor_id
    LEFT JOIN books b ON b.id = ae.book_id
    LEFT JOIN reading_states rs ON rs.book_id = ae.book_id AND rs.user_id = ae.actor_id
    LEFT JOIN book_quotes q ON q.id = ae.quote_id
    WHERE (ae.actor_id = ? OR uf.follower_id IS NOT NULL)
      AND (
            ae.actor_id = ?
            OR (
                (
                    ae.book_id IS NULL
                    OR (b.id IS NOT NULL AND b.internal_visibility != 'private' AND COALESCE(rs.is_private, 0) = 0)
                )
                AND (
                    (ae.event_type IN ('started', 'finished') AND s.share_reading_status = 1)
                    OR (ae.event_type = 'rated' AND s.share_ratings = 1)
                    OR (ae.event_type = 'quoted' AND s.share_quotes = 1 AND (ae.quote_id IS NULL OR COALESCE(q.is_shared, 0) = 1))
                    OR (ae.event_type = 'added' AND s.catalog_mode != 'private')
                )
            )
          )
"#;

fn map_feed_row(
    viewer_id: i64,
    r: FeedRow,
    viewer_cloned_ids: &std::collections::HashSet<String>,
    viewer_isbns: &std::collections::HashSet<String>,
) -> FeedItem {
    let is_own = r.actor_id == viewer_id;
    let mut payload: Value = serde_json::from_str(&r.payload_json).unwrap_or_else(|_| json!({}));
    // Never leak rating on 'finished' events if actor revoked share_ratings.
    if !r.share_ratings {
        if let Some(obj) = payload.as_object_mut() {
            obj.remove("rating");
        }
    }
    let already_owned = r
        .book_id
        .as_deref()
        .map(|bid| viewer_cloned_ids.contains(bid))
        .unwrap_or(false)
        || r.isbn13
            .as_deref()
            .map(|i| viewer_isbns.contains(i))
            .unwrap_or(false);
    let is_physical = matches!(r.ownership.as_deref(), Some("physical" | "both"));
    let is_lent = r.lent_to.as_deref().is_some_and(|s| !s.trim().is_empty());
    let has_book = r.book_id.is_some();
    // Eigene Beiträge verweisen auf das eigene Buch: keine Klon- oder Anfrage-Aktionen.
    let can_direct_clone =
        !is_own && has_book && r.catalog_mode == "direct_clone" && r.has_files && !already_owned;
    let can_request_ebook =
        !is_own && has_book && r.catalog_mode == "metadata" && r.has_files && !already_owned;
    let can_request_loan = !is_own && has_book && r.catalog_mode != "private" && is_physical;

    FeedItem {
        id: r.id,
        actor_id: r.actor_id,
        actor_username: r.actor_username,
        actor_display_name: r.actor_display_name,
        event_type: r.event_type,
        book_id: r.book_id,
        quote_id: r.quote_id,
        payload,
        has_cover: r.has_cover,
        cover_version: r.cover_version,
        catalog_mode: r.catalog_mode,
        has_files: r.has_files,
        is_lent,
        can_direct_clone,
        can_request_ebook,
        can_request_loan,
        already_owned,
        is_own,
        created_at: r.created_at,
    }
}

pub async fn list_feed(
    db: &SqlitePool,
    viewer_id: i64,
    cursor: Option<i64>,
    limit: i64,
) -> AppResult<FeedResponse> {
    let take = limit.clamp(1, 50);
    let sql = format!(
        "{FEED_SELECT} AND (? IS NULL OR ae.id < ?) ORDER BY ae.id DESC LIMIT ?"
    );
    let rows: Vec<FeedRow> = sqlx::query_as(sqlx::AssertSqlSafe(sql.as_str()))
        .bind(viewer_id)
        .bind(viewer_id)
        .bind(viewer_id)
        .bind(cursor)
        .bind(cursor)
        .bind(take + 1)
        .fetch_all(db)
        .await?;

    let has_more = rows.len() as i64 > take;
    let sliced: Vec<FeedRow> = rows.into_iter().take(take as usize).collect();

    let viewer_cloned_ids: std::collections::HashSet<String> = sqlx::query_scalar(
        "SELECT cloned_from_book_id FROM books WHERE added_by = ? AND cloned_from_book_id IS NOT NULL",
    )
    .bind(viewer_id)
    .fetch_all(db)
    .await
    .unwrap_or_default()
    .into_iter()
    .collect();

    let viewer_isbns: std::collections::HashSet<String> = sqlx::query_scalar(
        "SELECT isbn13 FROM books WHERE added_by = ? AND isbn13 IS NOT NULL AND TRIM(isbn13) != ''",
    )
    .bind(viewer_id)
    .fetch_all(db)
    .await
    .unwrap_or_default()
    .into_iter()
    .collect();

    let items: Vec<FeedItem> = sliced
        .into_iter()
        .map(|r| map_feed_row(viewer_id, r, &viewer_cloned_ids, &viewer_isbns))
        .collect();
    let next_cursor = if has_more {
        items.last().map(|i| i.id)
    } else {
        None
    };

    Ok(FeedResponse { items, next_cursor })
}

/// Liefert ein einzelnes gefiltertes Feed-Event fuer SSE, falls der Betrachter es sehen darf.
pub async fn get_feed_item_for_viewer(
    db: &SqlitePool,
    viewer_id: i64,
    event_id: i64,
) -> AppResult<Option<FeedItem>> {
    let sql = format!("{FEED_SELECT} AND ae.id = ? LIMIT 1");
    let row: Option<FeedRow> = sqlx::query_as(sqlx::AssertSqlSafe(sql.as_str()))
        .bind(viewer_id)
        .bind(viewer_id)
        .bind(viewer_id)
        .bind(event_id)
        .fetch_optional(db)
        .await?;
    let Some(r) = row else {
        return Ok(None);
    };
    let viewer_cloned_ids: std::collections::HashSet<String> = sqlx::query_scalar(
        "SELECT cloned_from_book_id FROM books WHERE added_by = ? AND cloned_from_book_id IS NOT NULL",
    )
    .bind(viewer_id)
    .fetch_all(db)
    .await
    .unwrap_or_default()
    .into_iter()
    .collect();
    let viewer_isbns: std::collections::HashSet<String> = sqlx::query_scalar(
        "SELECT isbn13 FROM books WHERE added_by = ? AND isbn13 IS NOT NULL AND TRIM(isbn13) != ''",
    )
    .bind(viewer_id)
    .fetch_all(db)
    .await
    .unwrap_or_default()
    .into_iter()
    .collect();
    Ok(Some(map_feed_row(viewer_id, r, &viewer_cloned_ids, &viewer_isbns)))
}

/// Löscht einen eigenen Feed-Beitrag. Fremde oder unbekannte IDs liefern 404,
/// damit die Existenz fremder Beiträge nicht preisgegeben wird.
pub async fn delete_feed_event(state: &AppState, viewer_id: i64, event_id: i64) -> AppResult<()> {
    let result = sqlx::query("DELETE FROM activity_events WHERE id = ? AND actor_id = ?")
        .bind(event_id)
        .bind(viewer_id)
        .execute(&state.db)
        .await?;
    if result.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    let _ = state.circle_tx.send(CircleBroadcastEvent::ActivityDeleted {
        event_id,
        actor_id: viewer_id,
    });
    Ok(())
}
