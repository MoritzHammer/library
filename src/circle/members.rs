use serde::Serialize;
use sqlx::{FromRow, SqlitePool};

use crate::{
    error::{AppError, AppResult},
    util::now_iso,
};

// ─── MEMBERS & FOLLOWS ───

#[derive(Debug, Serialize, Clone)]
pub struct CurrentReadingInfo {
    pub book_id: String,
    pub title: String,
    pub authors: Vec<String>,
    pub has_cover: bool,
    pub cover_version: i64,
    pub progress_percent: Option<i64>,
}

#[derive(Debug, Serialize, Clone)]
pub struct CircleMember {
    pub user_id: i64,
    pub username: String,
    pub display_name: Option<String>,
    pub is_following: bool,
    pub catalog_mode: String,
    pub share_reading_status: bool,
    pub share_ratings: bool,
    pub share_quotes: bool,
    pub share_wishlist: bool,
    pub book_count: i64,
    pub currently_reading: Option<CurrentReadingInfo>,
}

#[derive(FromRow)]
struct MemberRow {
    user_id: i64,
    username: String,
    display_name: Option<String>,
    is_following: bool,
    catalog_mode: String,
    share_reading_status: bool,
    share_ratings: bool,
    share_quotes: bool,
    share_wishlist: bool,
}

#[derive(FromRow)]
struct ReadingNowRow {
    user_id: i64,
    book_id: String,
    title: String,
    authors: String,
    has_cover: bool,
    cover_version: i64,
    current_page: Option<i64>,
    page_count: Option<i64>,
    ko_pct: Option<f64>,
}

pub(super) fn compute_progress_pct(ko_pct: Option<f64>, current_page: Option<i64>, page_count: Option<i64>) -> Option<i64> {
    if let Some(p) = ko_pct {
        if p.is_finite() && p >= 0.0 {
            let pct = if p <= 1.0 { (p * 100.0).round() } else { p.round() };
            return Some((pct as i64).clamp(0, 100));
        }
    }
    if let (Some(cur), Some(total)) = (current_page, page_count) {
        if total > 0 && cur >= 0 {
            return Some(((cur as f64 / total as f64) * 100.0).round().clamp(0.0, 100.0) as i64);
        }
    }
    None
}

pub async fn list_members(db: &SqlitePool, viewer_id: i64) -> AppResult<Vec<CircleMember>> {
    let rows: Vec<MemberRow> = sqlx::query_as(
        r#"
        SELECT u.id AS user_id,
               u.username,
               u.display_name,
               EXISTS(
                   SELECT 1 FROM user_follows uf
                   WHERE uf.follower_id = ? AND uf.followee_id = u.id
               ) AS is_following,
               s.catalog_mode,
               s.share_reading_status,
               s.share_ratings,
               s.share_quotes,
               s.share_wishlist
        FROM users u
        JOIN user_sharing_settings s ON s.user_id = u.id
        WHERE u.id != ?
          AND (
              s.catalog_mode != 'private'
              OR s.share_reading_status = 1
              OR s.share_ratings = 1
              OR s.share_quotes = 1
              OR s.share_wishlist = 1
          )
        ORDER BY is_following DESC, LOWER(COALESCE(NULLIF(TRIM(u.display_name), ''), u.username)) ASC
        "#,
    )
    .bind(viewer_id)
    .bind(viewer_id)
    .fetch_all(db)
    .await?;

    if rows.is_empty() {
        return Ok(Vec::new());
    }

    let mut book_counts: std::collections::HashMap<i64, i64> = std::collections::HashMap::new();
    if rows.iter().any(|r| r.catalog_mode != "private") {
        let count_rows: Vec<(i64, i64)> = sqlx::query_as(
            r#"
            SELECT b.added_by AS user_id, COUNT(*) AS cnt
            FROM books b
            JOIN user_sharing_settings s ON s.user_id = b.added_by
            LEFT JOIN reading_states rs ON rs.book_id = b.id AND rs.user_id = b.added_by
            WHERE b.added_by != ?
              AND s.catalog_mode != 'private'
              AND b.internal_visibility != 'private'
              AND COALESCE(rs.is_private, 0) = 0
            GROUP BY b.added_by
            "#,
        )
        .bind(viewer_id)
        .fetch_all(db)
        .await?;
        for (uid, cnt) in count_rows {
            book_counts.insert(uid, cnt);
        }
    }

    let mut reading_now: std::collections::HashMap<i64, CurrentReadingInfo> = std::collections::HashMap::new();
    if rows.iter().any(|r| r.share_reading_status) {
        let now_rows: Vec<ReadingNowRow> = sqlx::query_as(
            r#"
            WITH ranked AS (
                SELECT b.added_by AS user_id,
                       b.id AS book_id,
                       b.title,
                       b.authors,
                       b.has_cover,
                       b.cover_version,
                       rs.current_page,
                       b.page_count,
                       ROW_NUMBER() OVER (
                           PARTITION BY b.added_by
                           ORDER BY rs.updated_at DESC
                       ) AS rn
                FROM books b
                JOIN user_sharing_settings s ON s.user_id = b.added_by
                JOIN reading_states rs ON rs.book_id = b.id AND rs.user_id = b.added_by
                WHERE b.added_by != ?
                  AND s.share_reading_status = 1
                  AND rs.status = 'reading'
                  AND b.internal_visibility != 'private'
                  AND COALESCE(rs.is_private, 0) = 0
            )
            SELECT r.user_id,
                   r.book_id,
                   r.title,
                   r.authors,
                   r.has_cover,
                   r.cover_version,
                   r.current_page,
                   r.page_count,
                   (
                       SELECT ks.percentage
                       FROM koreader_sync_history ks
                       WHERE ks.user_id = r.user_id AND ks.book_id = r.book_id
                       ORDER BY ks.timestamp DESC
                       LIMIT 1
                   ) AS ko_pct
            FROM ranked r
            WHERE r.rn = 1
            "#,
        )
        .bind(viewer_id)
        .fetch_all(db)
        .await?;

        for c in now_rows {
            let progress_percent = compute_progress_pct(c.ko_pct, c.current_page, c.page_count);
            reading_now.insert(
                c.user_id,
                CurrentReadingInfo {
                    book_id: c.book_id,
                    title: c.title,
                    authors: serde_json::from_str(&c.authors).unwrap_or_default(),
                    has_cover: c.has_cover,
                    cover_version: c.cover_version,
                    progress_percent,
                },
            );
        }
    }

    let mut out = Vec::with_capacity(rows.len());
    for r in rows {
        let book_count = if r.catalog_mode != "private" {
            book_counts.get(&r.user_id).copied().unwrap_or(0)
        } else {
            0
        };
        let currently_reading = if r.share_reading_status {
            reading_now.remove(&r.user_id)
        } else {
            None
        };

        out.push(CircleMember {
            user_id: r.user_id,
            username: r.username,
            display_name: r.display_name,
            is_following: r.is_following,
            catalog_mode: r.catalog_mode,
            share_reading_status: r.share_reading_status,
            share_ratings: r.share_ratings,
            share_quotes: r.share_quotes,
            share_wishlist: r.share_wishlist,
            book_count,
            currently_reading,
        });
    }

    Ok(out)
}

pub async fn follow_user(db: &SqlitePool, follower_id: i64, followee_id: i64) -> AppResult<()> {
    if follower_id == followee_id {
        return Err(AppError::bad("Du kannst dir nicht selbst folgen."));
    }
    let exists: Option<i64> = sqlx::query_scalar("SELECT id FROM users WHERE id = ?")
        .bind(followee_id)
        .fetch_optional(db)
        .await?;
    if exists.is_none() {
        return Err(AppError::NotFound);
    }
    sqlx::query(
        "INSERT OR IGNORE INTO user_follows (follower_id, followee_id, created_at) VALUES (?, ?, ?)",
    )
    .bind(follower_id)
    .bind(followee_id)
    .bind(now_iso())
    .execute(db)
    .await?;
    Ok(())
}

pub async fn unfollow_user(db: &SqlitePool, follower_id: i64, followee_id: i64) -> AppResult<()> {
    sqlx::query("DELETE FROM user_follows WHERE follower_id = ? AND followee_id = ?")
        .bind(follower_id)
        .bind(followee_id)
        .execute(db)
        .await?;
    Ok(())
}

/// Schnelle Einzelabfrage fuer den SSE-Follow-Vorfilter.
pub async fn is_following(db: &SqlitePool, follower_id: i64, followee_id: i64) -> bool {
    sqlx::query_scalar::<_, i64>(
        "SELECT 1 FROM user_follows WHERE follower_id = ? AND followee_id = ? LIMIT 1",
    )
    .bind(follower_id)
    .bind(followee_id)
    .fetch_optional(db)
    .await
    .ok()
    .flatten()
    .is_some()
}
