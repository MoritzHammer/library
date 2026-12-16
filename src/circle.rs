//! Interne Bibliotheks-Kreise & Sharing (#/circle):
//! Sharing-Einstellungen, Folgen-Beziehungen, Katalogansicht, 1-Klick-Klonen,
//! interne Anfragen, Activity-Feed und SSE-Broadcast.

use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::{FromRow, SqlitePool};

use crate::{
    auth::CurrentUser,
    books,
    config::Config,
    error::{AppError, AppResult},
    state::AppState,
    util::{clean, new_id, now_iso, today},
    visibility,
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

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct SharingSettings {
    pub catalog_mode: String, // "private" | "metadata" | "direct_clone"
    pub share_reading_status: bool,
    pub share_ratings: bool,
    pub share_quotes: bool,
    pub share_wishlist: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<String>,
}

impl Default for SharingSettings {
    fn default() -> Self {
        Self {
            catalog_mode: "private".to_string(),
            share_reading_status: false,
            share_ratings: false,
            share_quotes: false,
            share_wishlist: false,
            updated_at: None,
        }
    }
}

#[derive(Debug, Deserialize)]
pub struct SharingSettingsInput {
    pub catalog_mode: String,
    #[serde(default)]
    pub share_reading_status: bool,
    #[serde(default)]
    pub share_ratings: bool,
    #[serde(default)]
    pub share_quotes: bool,
    #[serde(default)]
    pub share_wishlist: bool,
}

#[derive(FromRow)]
struct SettingsRow {
    catalog_mode: String,
    share_reading_status: bool,
    share_ratings: bool,
    share_quotes: bool,
    share_wishlist: bool,
    updated_at: String,
}

pub async fn get_settings(db: &SqlitePool, user_id: i64) -> AppResult<SharingSettings> {
    let row: Option<SettingsRow> = sqlx::query_as(
        "SELECT catalog_mode, share_reading_status, share_ratings, share_quotes, share_wishlist, updated_at
         FROM user_sharing_settings
         WHERE user_id = ?",
    )
    .bind(user_id)
    .fetch_optional(db)
    .await?;

    Ok(match row {
        Some(r) => SharingSettings {
            catalog_mode: r.catalog_mode,
            share_reading_status: r.share_reading_status,
            share_ratings: r.share_ratings,
            share_quotes: r.share_quotes,
            share_wishlist: r.share_wishlist,
            updated_at: Some(r.updated_at),
        },
        None => SharingSettings::default(),
    })
}

pub async fn save_settings(
    db: &SqlitePool,
    user_id: i64,
    input: SharingSettingsInput,
) -> AppResult<SharingSettings> {
    let mode = input.catalog_mode.trim().to_ascii_lowercase();
    if !matches!(mode.as_str(), "private" | "metadata" | "direct_clone") {
        return Err(AppError::bad(
            "Ungültiger Katalog-Modus (erlaubt: private, metadata, direct_clone).",
        ));
    }
    let now = now_iso();
    sqlx::query(
        "INSERT INTO user_sharing_settings (
            user_id, catalog_mode, share_reading_status, share_ratings, share_quotes, share_wishlist, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
            catalog_mode = excluded.catalog_mode,
            share_reading_status = excluded.share_reading_status,
            share_ratings = excluded.share_ratings,
            share_quotes = excluded.share_quotes,
            share_wishlist = excluded.share_wishlist,
            updated_at = excluded.updated_at",
    )
    .bind(user_id)
    .bind(&mode)
    .bind(input.share_reading_status as i64)
    .bind(input.share_ratings as i64)
    .bind(input.share_quotes as i64)
    .bind(input.share_wishlist as i64)
    .bind(&now)
    .execute(db)
    .await?;

    get_settings(db, user_id).await
}

pub async fn set_book_internal_visibility(
    db: &SqlitePool,
    cfg: &Config,
    user: &CurrentUser,
    book_id: &str,
    vis: &str,
) -> AppResult<String> {
    visibility::ensure_owner(db, cfg, user, book_id).await?;
    let norm = vis.trim().to_ascii_lowercase();
    if !matches!(norm.as_str(), "inherit" | "private" | "internal") {
        return Err(AppError::bad(
            "Ungültige Sichtbarkeit (erlaubt: inherit, private, internal).",
        ));
    }
    sqlx::query("UPDATE books SET internal_visibility = ?, updated_at = ? WHERE id = ?")
        .bind(&norm)
        .bind(now_iso())
        .bind(book_id)
        .execute(db)
        .await?;
    Ok(norm)
}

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

fn compute_progress_pct(ko_pct: Option<f64>, current_page: Option<i64>, page_count: Option<i64>) -> Option<i64> {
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

// ─── MEMBER CATALOG ───

#[derive(Debug, Serialize, Clone)]
pub struct CircleBookItem {
    pub id: String,
    pub title: String,
    pub subtitle: Option<String>,
    pub authors: Vec<String>,
    pub isbn13: Option<String>,
    pub series: Option<String>,
    pub series_index: Option<f64>,
    pub published_date: Option<String>,
    pub has_cover: bool,
    pub cover_version: i64,
    pub formats: Vec<String>,
    pub ownership: String,
    pub status: Option<String>,
    pub progress_percent: Option<i64>,
    pub rating: Option<i64>,
    pub notes: Option<String>,
    pub is_lent: bool,
    pub on_wishlist: bool,
    pub can_direct_clone: bool,
    pub can_request_ebook: bool,
    pub can_request_loan: bool,
    pub already_owned: bool,
}

#[derive(Debug, Serialize)]
pub struct MemberCatalogResponse {
    pub user_id: i64,
    pub username: String,
    pub display_name: Option<String>,
    pub catalog_mode: String,
    pub share_reading_status: bool,
    pub share_ratings: bool,
    pub share_wishlist: bool,
    pub is_following: bool,
    pub books: Vec<CircleBookItem>,
}

#[derive(FromRow)]
struct CatalogBookRow {
    id: String,
    title: String,
    subtitle: Option<String>,
    authors: String,
    isbn13: Option<String>,
    series: Option<String>,
    series_index: Option<f64>,
    published_date: Option<String>,
    has_cover: bool,
    cover_version: i64,
    page_count: Option<i64>,
    status: Option<String>,
    ownership: Option<String>,
    rating: Option<i64>,
    notes: Option<String>,
    current_page: Option<i64>,
    lent_to: Option<String>,
    formats: Option<String>,
    ko_pct: Option<f64>,
    on_wishlist: bool,
}

pub async fn list_member_books(
    db: &SqlitePool,
    viewer_id: i64,
    target_user_id: i64,
    query: Option<&str>,
) -> AppResult<MemberCatalogResponse> {
    let target_user: Option<(String, Option<String>)> =
        sqlx::query_as("SELECT username, display_name FROM users WHERE id = ?")
            .bind(target_user_id)
            .fetch_optional(db)
            .await?;
    let (username, display_name) = target_user.ok_or(AppError::NotFound)?;

    let settings = get_settings(db, target_user_id).await?;
    if viewer_id != target_user_id && settings.catalog_mode == "private" {
        return Err(AppError::Forbidden(
            "Dieser Nutzer hat seinen Katalog nicht für den Lesekreis freigegeben.".into(),
        ));
    }

    let is_following: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM user_follows WHERE follower_id = ? AND followee_id = ?)",
    )
    .bind(viewer_id)
    .bind(target_user_id)
    .fetch_one(db)
    .await
    .unwrap_or(false);

    let rows: Vec<CatalogBookRow> = sqlx::query_as(
        r#"
        SELECT b.id,
               b.title,
               b.subtitle,
               b.authors,
               b.isbn13,
               b.series,
               b.series_index,
               b.published_date,
               b.has_cover,
               b.cover_version,
               b.page_count,
               rs.status,
               rs.ownership,
               rs.rating,
               rs.notes,
               rs.current_page,
               rs.lent_to,
               (SELECT GROUP_CONCAT(DISTINCT bf.format) FROM book_files bf WHERE bf.book_id = b.id) AS formats,
               (
                   SELECT ks.percentage
                   FROM koreader_sync_history ks
                   WHERE ks.user_id = ? AND ks.book_id = b.id
                   ORDER BY ks.timestamp DESC
                   LIMIT 1
               ) AS ko_pct,
               EXISTS(
                   SELECT 1
                   FROM shelf_books sb
                   JOIN shelves sh ON sh.id = sb.shelf_id
                   WHERE sb.book_id = b.id AND sh.user_id = ? AND LOWER(sh.name) = 'wunschliste'
               ) AS on_wishlist
        FROM books b
        LEFT JOIN reading_states rs ON rs.book_id = b.id AND rs.user_id = ?
        WHERE b.added_by = ?
          AND b.internal_visibility != 'private'
          AND COALESCE(rs.is_private, 0) = 0
        ORDER BY b.created_at DESC
        "#,
    )
    .bind(target_user_id)
    .bind(target_user_id)
    .bind(target_user_id)
    .bind(target_user_id)
    .fetch_all(db)
    .await?;

    // Determine which books the viewer already owns (by cloned_from_book_id, isbn13, or file sha256).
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

    let q_norm = query
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty());

    let mut books_out = Vec::new();
    for r in rows {
        let mut formats: Vec<String> = r
            .formats
            .map(|f| f.split(',').map(str::to_string).collect())
            .unwrap_or_default();
        formats.sort();
        formats.dedup();
        let has_files = !formats.is_empty();
        let ownership = match r.ownership.as_deref().unwrap_or("none") {
            "both" => "both".to_string(),
            "physical" if has_files => "both".to_string(),
            "physical" => "physical".to_string(),
            "digital" => "digital".to_string(),
            "library" => "library".to_string(),
            _ if has_files => "digital".to_string(),
            _ => "none".to_string(),
        };

        // If the book is only a wishlist entry (not owned) and share_wishlist is off, hide it.
        if !settings.share_wishlist && r.on_wishlist && ownership == "none" {
            continue;
        }

        let authors: Vec<String> = serde_json::from_str(&r.authors).unwrap_or_default();
        if let Some(ref q) = q_norm {
            let hay = format!(
                "{} {} {} {}",
                r.title,
                r.subtitle.as_deref().unwrap_or(""),
                authors.join(" "),
                r.series.as_deref().unwrap_or("")
            )
            .to_lowercase();
            if !hay.contains(q) {
                continue;
            }
        }

        let already_owned = viewer_id == target_user_id
            || viewer_cloned_ids.contains(&r.id)
            || r.isbn13
                .as_deref()
                .map(|i| viewer_isbns.contains(i))
                .unwrap_or(false);

        let is_physical = matches!(ownership.as_str(), "physical" | "both");
        let can_direct_clone =
            viewer_id != target_user_id && settings.catalog_mode == "direct_clone" && has_files && !already_owned;
        let can_request_ebook =
            viewer_id != target_user_id && settings.catalog_mode == "metadata" && has_files && !already_owned;
        let can_request_loan = viewer_id != target_user_id && is_physical;

        books_out.push(CircleBookItem {
            id: r.id,
            title: r.title,
            subtitle: r.subtitle,
            authors,
            isbn13: r.isbn13,
            series: r.series,
            series_index: r.series_index,
            published_date: r.published_date,
            has_cover: r.has_cover,
            cover_version: r.cover_version,
            formats,
            ownership,
            status: if settings.share_reading_status {
                Some(r.status.unwrap_or_else(|| "unread".to_string()))
            } else {
                None
            },
            progress_percent: if settings.share_reading_status {
                compute_progress_pct(r.ko_pct, r.current_page, r.page_count)
            } else {
                None
            },
            rating: if settings.share_ratings { r.rating } else { None },
            notes: if settings.share_ratings { r.notes } else { None },
            is_lent: r.lent_to.as_deref().is_some_and(|s| !s.trim().is_empty()),
            on_wishlist: r.on_wishlist,
            can_direct_clone,
            can_request_ebook,
            can_request_loan,
            already_owned,
        });
    }

    Ok(MemberCatalogResponse {
        user_id: target_user_id,
        username,
        display_name,
        catalog_mode: settings.catalog_mode,
        share_reading_status: settings.share_reading_status,
        share_ratings: settings.share_ratings,
        share_wishlist: settings.share_wishlist,
        is_following,
        books: books_out,
    })
}

// ─── BOOK PEERS ("Auch bei ...") ───

#[derive(Debug, Serialize)]
pub struct BookPeer {
    pub user_id: i64,
    pub username: String,
    pub display_name: Option<String>,
    pub book_id: String,
    pub status: Option<String>,
    pub rating: Option<i64>,
}

#[derive(FromRow)]
struct PeerCandidateRow {
    user_id: i64,
    username: String,
    display_name: Option<String>,
    book_id: String,
    title: String,
    authors: String,
    isbn13: Option<String>,
    status: Option<String>,
    rating: Option<i64>,
    share_reading_status: bool,
    share_ratings: bool,
}

/// Extracts an accent- and umlaut-invariant ASCII LIKE pattern from a normalized title
/// so SQL can safely pre-filter candidate rows without missing umlaut/accent variants.
fn title_invariant_like_pattern(norm_title: &str) -> Option<String> {
    let chars: Vec<char> = norm_title
        .chars()
        .filter(|c| matches!(
            *c,
            'b' | 'd' | 'f' | 'g' | 'h' | 'j' | 'k' | 'l' | 'm' | 'p'
                | 'q' | 'r' | 't' | 'v' | 'w' | 'x' | 'z' | '0'..='9'
        ))
        .take(8)
        .collect();
    if chars.len() < 2 {
        return None;
    }
    let mut pat = String::with_capacity(chars.len() * 2 + 1);
    pat.push('%');
    for c in chars {
        pat.push(c);
        pat.push('%');
    }
    Some(pat)
}

pub async fn list_book_peers(db: &SqlitePool, viewer_id: i64, book_id: &str) -> AppResult<Vec<BookPeer>> {
    let source_sql = format!(
        "SELECT b.title, b.authors, b.isbn13 FROM books b WHERE b.id = ? AND {}",
        visibility::accessible("b", viewer_id)
    );
    let (src_title, src_authors_json, src_isbn13): (String, String, Option<String>) =
        sqlx::query_as(&source_sql)
            .bind(book_id)
            .fetch_optional(db)
            .await?
            .ok_or(AppError::NotFound)?;

    let clean_isbn = src_isbn13
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let src_norm_title = books::normalize_match_title(&src_title);
    if clean_isbn.is_none() && src_norm_title.is_empty() {
        return Ok(Vec::new());
    }
    let title_like = if src_norm_title.is_empty() {
        None
    } else {
        title_invariant_like_pattern(&src_norm_title)
    };

    let src_authors: Vec<String> = serde_json::from_str::<Vec<String>>(&src_authors_json)
        .unwrap_or_default()
        .into_iter()
        .map(|a| a.trim().to_lowercase())
        .filter(|a| !a.is_empty())
        .collect();

    let mut sql = String::from(
        r#"
        SELECT u.id AS user_id,
               u.username,
               u.display_name,
               b.id AS book_id,
               b.title,
               b.authors,
               b.isbn13,
               rs.status,
               rs.rating,
               s.share_reading_status,
               s.share_ratings
        FROM books b
        JOIN users u ON u.id = b.added_by
        JOIN user_sharing_settings s ON s.user_id = u.id
        LEFT JOIN reading_states rs ON rs.book_id = b.id AND rs.user_id = u.id
        WHERE b.added_by != ?
          AND b.internal_visibility != 'private'
          AND COALESCE(rs.is_private, 0) = 0
          AND s.catalog_mode != 'private'
        "#,
    );

    let mut binds: Vec<String> = Vec::new();
    match (&clean_isbn, &title_like) {
        (Some(isbn), Some(pat)) => {
            sql.push_str(" AND (b.isbn13 = ? OR TRIM(b.isbn13) = ? OR b.title LIKE ?)");
            binds.push(isbn.clone());
            binds.push(isbn.clone());
            binds.push(pat.clone());
        }
        (Some(isbn), None) if src_norm_title.is_empty() => {
            sql.push_str(" AND (b.isbn13 = ? OR TRIM(b.isbn13) = ?)");
            binds.push(isbn.clone());
            binds.push(isbn.clone());
        }
        (None, Some(pat)) => {
            sql.push_str(" AND b.title LIKE ?");
            binds.push(pat.clone());
        }
        _ => {}
    }

    let mut query = sqlx::query_as::<_, PeerCandidateRow>(&sql).bind(viewer_id);
    for b in &binds {
        query = query.bind(b);
    }
    let candidates = query.fetch_all(db).await?;

    let mut seen_users = std::collections::HashSet::new();
    let mut out = Vec::new();
    for c in candidates {
        if seen_users.contains(&c.user_id) {
            continue;
        }
        let isbn_match = match (clean_isbn.as_deref(), c.isbn13.as_deref()) {
            (Some(a), Some(b)) if a == b.trim() => true,
            _ => false,
        };
        let title_author_match = if isbn_match {
            true
        } else {
            let cand_title = books::normalize_match_title(&c.title);
            if !src_norm_title.is_empty() && cand_title == src_norm_title {
                let cand_authors: Vec<String> = serde_json::from_str::<Vec<String>>(&c.authors)
                    .unwrap_or_default()
                    .into_iter()
                    .map(|a| a.trim().to_lowercase())
                    .filter(|a| !a.is_empty())
                    .collect();
                src_authors.is_empty()
                    || cand_authors.is_empty()
                    || src_authors.iter().any(|sa| {
                        cand_authors
                            .iter()
                            .any(|ca| ca == sa || ca.contains(sa) || sa.contains(ca))
                    })
            } else {
                false
            }
        };
        if !title_author_match {
            continue;
        }
        seen_users.insert(c.user_id);
        out.push(BookPeer {
            user_id: c.user_id,
            username: c.username,
            display_name: c.display_name,
            book_id: c.book_id,
            status: if c.share_reading_status { c.status } else { None },
            rating: if c.share_ratings { c.rating } else { None },
        });
    }
    Ok(out)
}

/// Prueft, ob ein Buch-Cover fuer den Betrachter im Lesekreis sichtbar ist.
pub async fn can_view_circle_cover(db: &SqlitePool, viewer_id: i64, book_id: &str) -> AppResult<bool> {
    let row: Option<(Option<i64>, String, bool, Option<String>)> = sqlx::query_as(
        r#"
        SELECT b.added_by, b.internal_visibility, COALESCE(rs.is_private, 0) AS is_private, rs.status
        FROM books b
        LEFT JOIN reading_states rs ON rs.book_id = b.id AND rs.user_id = b.added_by
        WHERE b.id = ?
        "#,
    )
    .bind(book_id)
    .fetch_optional(db)
    .await?;

    let Some((owner_id, internal_vis, is_private, status)) = row else {
        return Ok(false);
    };
    if owner_id == Some(viewer_id) {
        return Ok(true);
    }
    if internal_vis == "private" || is_private {
        return Ok(false);
    }
    let Some(oid) = owner_id else {
        return Ok(false);
    };
    let s = get_settings(db, oid).await?;
    if s.catalog_mode != "private" {
        return Ok(true);
    }
    if s.share_reading_status && status.as_deref() == Some("reading") {
        return Ok(true);
    }
    if s.share_wishlist {
        let on_wishlist: bool = sqlx::query_scalar(
            "SELECT EXISTS(
                SELECT 1
                FROM shelf_books sb
                JOIN shelves sh ON sh.id = sb.shelf_id
                WHERE sb.book_id = ? AND sh.user_id = ? AND LOWER(sh.name) = 'wunschliste'
            )",
        )
        .bind(book_id)
        .bind(oid)
        .fetch_one(db)
        .await
        .unwrap_or(false);
        if on_wishlist {
            return Ok(true);
        }
    }
    if s.share_quotes {
        let has_shared_quote: bool = sqlx::query_scalar(
            "SELECT EXISTS(
                SELECT 1
                FROM book_quotes
                WHERE book_id = ? AND user_id = ? AND is_shared = 1
            )",
        )
        .bind(book_id)
        .bind(oid)
        .fetch_one(db)
        .await
        .unwrap_or(false);
        if has_shared_quote {
            return Ok(true);
        }
    }
    Ok(false)
}

// ─── 1-CLICK CLONING (HARDLINK + COPY FALLBACK) ───

async fn hard_link_or_copy(src: &Path, dst: &Path) -> std::io::Result<()> {
    if let Some(parent) = dst.parent() {
        tokio::fs::create_dir_all(parent).await?;
    }
    if tokio::fs::try_exists(dst).await.unwrap_or(false) {
        let _ = tokio::fs::remove_file(dst).await;
    }
    match tokio::fs::hard_link(src, dst).await {
        Ok(()) => Ok(()),
        Err(_) => {
            tokio::fs::copy(src, dst).await?;
            Ok(())
        }
    }
}

#[derive(FromRow)]
struct SourceBookRow {
    id: String,
    title: String,
    subtitle: Option<String>,
    authors: String,
    isbn13: Option<String>,
    isbn10: Option<String>,
    publisher: Option<String>,
    published_date: Option<String>,
    language: Option<String>,
    description: Option<String>,
    page_count: Option<i64>,
    page_count_source: Option<String>,
    series: Option<String>,
    series_index: Option<f64>,
    has_cover: bool,
    annas_md5: Option<String>,
    added_by: Option<i64>,
    internal_visibility: String,
    owner_is_private: bool,
}

#[derive(FromRow)]
struct SourceFileRow {
    format: String,
    file_path: String,
    original_name: String,
    file_size: i64,
    sha256: String,
}

#[derive(Debug, Serialize)]
pub struct CloneBookResult {
    pub book_id: String,
    pub title: String,
    pub files_cloned: usize,
}

/// Klont ein Buch (Metadaten, Genres, Cover, E-Book-Dateien per Hardlink/Copy)
/// in die eigene Bibliothek von `recipient_id`.
pub async fn clone_book(
    state: &AppState,
    recipient_id: i64,
    source_book_id: &str,
    require_direct_clone: bool,
) -> AppResult<CloneBookResult> {
    let src: SourceBookRow = sqlx::query_as(
        r#"
        SELECT b.id, b.title, b.subtitle, b.authors, b.isbn13, b.isbn10,
               b.publisher, b.published_date, b.language, b.description,
               b.page_count, b.page_count_source, b.series, b.series_index,
               b.has_cover, b.annas_md5, b.added_by, b.internal_visibility,
               COALESCE(rs.is_private, 0) AS owner_is_private
        FROM books b
        LEFT JOIN reading_states rs ON rs.book_id = b.id AND rs.user_id = b.added_by
        WHERE b.id = ?
        "#,
    )
    .bind(source_book_id)
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;

    let owner_id = src.added_by.ok_or_else(|| {
        AppError::Forbidden("Dieses Buch hat keinen Besitzer und kann nicht geklont werden.".into())
    })?;
    if owner_id == recipient_id {
        return Err(AppError::bad("Dieses Buch gehört bereits zu deiner Bibliothek."));
    }

    if require_direct_clone {
        if src.internal_visibility == "private" || src.owner_is_private {
            return Err(AppError::Forbidden(
                "Dieses Buch ist privat und nicht zur Übernahme freigegeben.".into(),
            ));
        }
        let owner_settings = get_settings(&state.db, owner_id).await?;
        if owner_settings.catalog_mode != "direct_clone" {
            return Err(AppError::Forbidden(
                "Der Besitzer erlaubt keine Direktübernahme. Bitte stelle stattdessen eine Anfrage.".into(),
            ));
        }
    }

    let source_files: Vec<SourceFileRow> = sqlx::query_as(
        "SELECT format, file_path, original_name, file_size, sha256
         FROM book_files WHERE book_id = ? ORDER BY uploaded_at ASC",
    )
    .bind(source_book_id)
    .fetch_all(&state.db)
    .await?;

    // Duplicate check for recipient: cloned_from_book_id, sha256, or isbn13.
    let existing_clone: Option<String> = sqlx::query_scalar(
        "SELECT id FROM books WHERE added_by = ? AND cloned_from_book_id = ? LIMIT 1",
    )
    .bind(recipient_id)
    .bind(source_book_id)
    .fetch_optional(&state.db)
    .await?;
    if let Some(eid) = existing_clone {
        return Err(AppError::Conflict {
            message: "Du hast dieses Buch bereits übernommen.".into(),
            existing_id: Some(eid),
        });
    }

    for f in &source_files {
        let existing_sha: Option<String> = sqlx::query_scalar(
            "SELECT bf.book_id
             FROM book_files bf
             JOIN books b ON b.id = bf.book_id
             WHERE b.added_by = ?1 AND ?2 IN (bf.sha256, bf.original_sha256)
             LIMIT 1",
        )
        .bind(recipient_id)
        .bind(&f.sha256)
        .fetch_optional(&state.db)
        .await?;
        if let Some(eid) = existing_sha {
            return Err(AppError::Conflict {
                message: "Eine identische E-Book-Datei liegt bereits in deiner Bibliothek.".into(),
                existing_id: Some(eid),
            });
        }
    }

    if let Some(ref isbn) = src.isbn13 {
        if !isbn.trim().is_empty() {
            let existing_isbn: Option<String> = sqlx::query_scalar(
                "SELECT id FROM books WHERE added_by = ? AND isbn13 = ? LIMIT 1",
            )
            .bind(recipient_id)
            .bind(isbn.trim())
            .fetch_optional(&state.db)
            .await?;
            if let Some(eid) = existing_isbn {
                return Err(AppError::Conflict {
                    message: "Ein Buch mit dieser ISBN ist bereits in deiner Bibliothek.".into(),
                    existing_id: Some(eid),
                });
            }
        }
    }

    let new_book_id = new_id();
    let now = now_iso();
    let added_today = today();

    // Link/copy e-book files first into books/{new_book_id}/ so DB stays consistent.
    let mut created_files: Vec<(String, String, String, String, i64, String)> = Vec::new();
    let mut created_paths: Vec<std::path::PathBuf> = Vec::new();
    for f in &source_files {
        let src_path = state.config.books_dir().join(&f.file_path);
        if !tokio::fs::try_exists(&src_path).await.unwrap_or(false) {
            continue;
        }
        let new_file_id = new_id();
        let rel_path = format!("{new_book_id}/{new_file_id}.{}", f.format);
        let dst_path = state.config.books_dir().join(&rel_path);
        if let Err(err) = hard_link_or_copy(&src_path, &dst_path).await {
            for p in &created_paths {
                let _ = tokio::fs::remove_file(p).await;
            }
            let _ = tokio::fs::remove_dir_all(state.config.books_dir().join(&new_book_id)).await;
            return Err(AppError::Internal(err.into()));
        }
        created_paths.push(dst_path);
        created_files.push((
            new_file_id,
            f.format.clone(),
            rel_path,
            f.original_name.clone(),
            f.file_size,
            f.sha256.clone(),
        ));
    }

    // Link/copy cover files if present.
    let new_book_dir = state.config.books_dir().join(&new_book_id);
    let mut created_covers: Vec<std::path::PathBuf> = Vec::new();
    let mut has_cover = false;
    if src.has_cover {
        let src_cover = state.config.covers_dir().join(format!("{source_book_id}.jpg"));
        let dst_cover = state.config.covers_dir().join(format!("{new_book_id}.jpg"));
        if tokio::fs::try_exists(&src_cover).await.unwrap_or(false)
            && hard_link_or_copy(&src_cover, &dst_cover).await.is_ok()
        {
            has_cover = true;
            created_covers.push(dst_cover);
            let src_thumb = state.config.covers_dir().join(format!("{source_book_id}_thumb.jpg"));
            let dst_thumb = state.config.covers_dir().join(format!("{new_book_id}_thumb.jpg"));
            if tokio::fs::try_exists(&src_thumb).await.unwrap_or(false)
                && hard_link_or_copy(&src_thumb, &dst_thumb).await.is_ok()
            {
                created_covers.push(dst_thumb);
            }
        }
    }

    let db_res: AppResult<()> = async {
        let mut tx = state.db.begin().await?;
        sqlx::query(
            r#"
            INSERT INTO books (
                id, title, subtitle, authors, isbn13, isbn10, publisher, published_date,
                language, description, page_count, page_count_source, series, series_index,
                has_cover, cover_version, annas_md5, added_by, added_at, created_at, updated_at,
                shared, internal_visibility, cloned_from_user_id, cloned_from_book_id
            ) VALUES (
                ?, ?, ?, ?, ?, ?, ?, ?,
                ?, ?, ?, ?, ?, ?,
                ?, ?, ?, ?, ?, ?, ?,
                0, 'inherit', ?, ?
            )
            "#,
        )
        .bind(&new_book_id)
        .bind(&src.title)
        .bind(&src.subtitle)
        .bind(&src.authors)
        .bind(&src.isbn13)
        .bind(&src.isbn10)
        .bind(&src.publisher)
        .bind(&src.published_date)
        .bind(&src.language)
        .bind(&src.description)
        .bind(src.page_count)
        .bind(&src.page_count_source)
        .bind(&src.series)
        .bind(src.series_index)
        .bind(has_cover as i64)
        .bind(if has_cover { 1i64 } else { 0i64 })
        .bind(&src.annas_md5)
        .bind(recipient_id)
        .bind(&added_today)
        .bind(&now)
        .bind(&now)
        .bind(owner_id)
        .bind(&src.id)
        .execute(&mut *tx)
        .await?;

        // Copy genres.
        sqlx::query(
            "INSERT OR IGNORE INTO book_genres (book_id, genre_id)
             SELECT ?, genre_id FROM book_genres WHERE book_id = ?",
        )
        .bind(&new_book_id)
        .bind(source_book_id)
        .execute(&mut *tx)
        .await?;

        // Insert book_files rows.
        for (fid, fmt, rel_path, orig_name, fsize, sha) in &created_files {
            sqlx::query(
                "INSERT INTO book_files (id, book_id, format, file_path, original_name, file_size, sha256, uploaded_by, uploaded_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            )
            .bind(fid)
            .bind(&new_book_id)
            .bind(fmt)
            .bind(rel_path)
            .bind(orig_name)
            .bind(fsize)
            .bind(sha)
            .bind(recipient_id)
            .bind(&now)
            .execute(&mut *tx)
            .await?;
        }

        if !created_files.is_empty() {
            sqlx::query(
                "INSERT INTO reading_states (user_id, book_id, status, ownership, updated_at)
                 VALUES (?, ?, 'unread', 'digital', ?)
                 ON CONFLICT(user_id, book_id) DO UPDATE SET ownership = 'digital', updated_at = excluded.updated_at",
            )
            .bind(recipient_id)
            .bind(&new_book_id)
            .bind(&now)
            .execute(&mut *tx)
            .await?;
        }

        tx.commit().await?;
        Ok(())
    }
    .await;

    if let Err(err) = db_res {
        for p in &created_paths {
            let _ = tokio::fs::remove_file(p).await;
        }
        let _ = tokio::fs::remove_dir_all(&new_book_dir).await;
        for p in &created_covers {
            let _ = tokio::fs::remove_file(p).await;
        }
        return Err(err);
    }

    let authors_vec: Vec<String> = serde_json::from_str(&src.authors).unwrap_or_default();
    let _ = record_event(
        state,
        recipient_id,
        "added",
        Some(&new_book_id),
        None,
        json!({
            "title": src.title,
            "authors": authors_vec,
        }),
    )
    .await;

    Ok(CloneBookResult {
        book_id: new_book_id,
        title: src.title,
        files_cloned: created_files.len(),
    })
}

// ─── INTERNAL REQUESTS & NOTIFICATIONS ───

#[derive(Debug, Serialize, Clone)]
pub struct InternalRequestView {
    pub id: i64,
    pub requester_id: i64,
    pub requester_username: String,
    pub requester_display_name: Option<String>,
    pub owner_id: i64,
    pub owner_username: String,
    pub owner_display_name: Option<String>,
    pub book_id: String,
    pub book_title: String,
    pub book_authors: Vec<String>,
    pub book_has_cover: bool,
    pub book_cover_version: i64,
    pub book_is_lent: bool,
    pub request_type: String,
    pub status: String,
    pub note: Option<String>,
    pub created_at: String,
    pub resolved_at: Option<String>,
}

#[derive(FromRow)]
struct RequestRow {
    id: i64,
    requester_id: i64,
    requester_username: String,
    requester_display_name: Option<String>,
    owner_id: i64,
    owner_username: String,
    owner_display_name: Option<String>,
    book_id: String,
    book_title: String,
    book_authors: String,
    book_has_cover: bool,
    book_cover_version: i64,
    book_is_lent: bool,
    request_type: String,
    status: String,
    note: Option<String>,
    created_at: String,
    resolved_at: Option<String>,
}

impl From<RequestRow> for InternalRequestView {
    fn from(r: RequestRow) -> Self {
        Self {
            id: r.id,
            requester_id: r.requester_id,
            requester_username: r.requester_username,
            requester_display_name: r.requester_display_name,
            owner_id: r.owner_id,
            owner_username: r.owner_username,
            owner_display_name: r.owner_display_name,
            book_id: r.book_id,
            book_title: r.book_title,
            book_authors: serde_json::from_str(&r.book_authors).unwrap_or_default(),
            book_has_cover: r.book_has_cover,
            book_cover_version: r.book_cover_version,
            book_is_lent: r.book_is_lent,
            request_type: r.request_type,
            status: r.status,
            note: r.note,
            created_at: r.created_at,
            resolved_at: r.resolved_at,
        }
    }
}

#[derive(Debug, Serialize)]
pub struct RequestsBundle {
    pub incoming: Vec<InternalRequestView>,
    pub outgoing: Vec<InternalRequestView>,
    pub unread_count: i64,
}

const REQUEST_SELECT: &str = r#"
    SELECT ir.id,
           ir.requester_id,
           req_u.username AS requester_username,
           req_u.display_name AS requester_display_name,
           ir.owner_id,
           own_u.username AS owner_username,
           own_u.display_name AS owner_display_name,
           ir.book_id,
           b.title AS book_title,
           b.authors AS book_authors,
           b.has_cover AS book_has_cover,
           b.cover_version AS book_cover_version,
           CASE WHEN TRIM(COALESCE(owner_rs.lent_to, '')) != '' THEN 1 ELSE 0 END AS book_is_lent,
           ir.request_type,
           ir.status,
           ir.note,
           ir.created_at,
           ir.resolved_at
    FROM internal_requests ir
    JOIN users req_u ON req_u.id = ir.requester_id
    JOIN users own_u ON own_u.id = ir.owner_id
    JOIN books b ON b.id = ir.book_id
    LEFT JOIN reading_states owner_rs ON owner_rs.book_id = ir.book_id AND owner_rs.user_id = ir.owner_id
"#;

pub async fn unread_notification_count(db: &SqlitePool, user_id: i64) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM notifications WHERE user_id = ? AND read_at IS NULL")
        .bind(user_id)
        .fetch_one(db)
        .await
        .unwrap_or(0)
}

pub async fn mark_notifications_read(db: &SqlitePool, user_id: i64) -> AppResult<u64> {
    let res = sqlx::query("UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL")
        .bind(now_iso())
        .bind(user_id)
        .execute(db)
        .await?;
    Ok(res.rows_affected())
}

pub async fn list_requests(db: &SqlitePool, user_id: i64) -> AppResult<RequestsBundle> {
    let incoming_sql = format!(
        "{REQUEST_SELECT} WHERE ir.owner_id = ? ORDER BY CASE WHEN ir.status = 'pending' THEN 0 ELSE 1 END, ir.created_at DESC LIMIT 100"
    );
    let outgoing_sql = format!(
        "{REQUEST_SELECT} WHERE ir.requester_id = ? ORDER BY ir.created_at DESC LIMIT 100"
    );
    let incoming: Vec<InternalRequestView> = sqlx::query_as::<_, RequestRow>(&incoming_sql)
        .bind(user_id)
        .fetch_all(db)
        .await?
        .into_iter()
        .map(InternalRequestView::from)
        .collect();
    let outgoing: Vec<InternalRequestView> = sqlx::query_as::<_, RequestRow>(&outgoing_sql)
        .bind(user_id)
        .fetch_all(db)
        .await?
        .into_iter()
        .map(InternalRequestView::from)
        .collect();
    let unread_count = unread_notification_count(db, user_id).await;
    Ok(RequestsBundle {
        incoming,
        outgoing,
        unread_count,
    })
}

async fn push_notification(
    state: &AppState,
    user_id: i64,
    kind: &str,
    reference_id: i64,
) -> AppResult<()> {
    sqlx::query(
        "INSERT INTO notifications (user_id, kind, reference_id, created_at) VALUES (?, ?, ?, ?)",
    )
    .bind(user_id)
    .bind(kind)
    .bind(reference_id)
    .bind(now_iso())
    .execute(&state.db)
    .await?;
    let _ = state.circle_tx.send(CircleBroadcastEvent::Notification {
        user_id,
        kind: kind.to_string(),
        reference_id,
    });
    Ok(())
}

pub async fn create_request(
    state: &AppState,
    requester_id: i64,
    book_id: &str,
    request_type: &str,
    note: Option<String>,
) -> AppResult<InternalRequestView> {
    let rtype = request_type.trim().to_ascii_lowercase();
    if !matches!(rtype.as_str(), "ebook_copy" | "physical_loan") {
        return Err(AppError::bad(
            "Ungültiger Anfragetyp (erlaubt: ebook_copy, physical_loan).",
        ));
    }

    let book_row: Option<(Option<i64>, String, bool, Option<String>)> = sqlx::query_as(
        r#"
        SELECT b.added_by, b.internal_visibility, COALESCE(rs.is_private, 0) AS is_private, rs.lent_to
        FROM books b
        LEFT JOIN reading_states rs ON rs.book_id = b.id AND rs.user_id = b.added_by
        WHERE b.id = ?
        "#,
    )
    .bind(book_id)
    .fetch_optional(&state.db)
    .await?;

    let (owner_opt, internal_vis, owner_is_private, lent_to) = book_row.ok_or(AppError::NotFound)?;
    let owner_id = owner_opt.ok_or_else(|| {
        AppError::Forbidden("Dieses Buch hat keinen Besitzer für Anfragen.".into())
    })?;
    if owner_id == requester_id {
        return Err(AppError::bad("Du kannst kein eigenes Buch anfragen."));
    }
    if internal_vis == "private" || owner_is_private {
        return Err(AppError::Forbidden("Dieses Buch ist privat.".into()));
    }
    let owner_settings = get_settings(&state.db, owner_id).await?;
    if owner_settings.catalog_mode == "private" {
        return Err(AppError::Forbidden(
            "Der Katalog dieses Nutzers ist privat.".into(),
        ));
    }

    if rtype == "physical_loan" {
        let already_lent = lent_to.as_deref().is_some_and(|s| !s.trim().is_empty());
        let active_loan_id: Option<i64> = sqlx::query_scalar(
            "SELECT id FROM internal_requests
             WHERE book_id = ? AND request_type = 'physical_loan' AND status = 'approved'
             LIMIT 1",
        )
        .bind(book_id)
        .fetch_optional(&state.db)
        .await?;
        if already_lent || active_loan_id.is_some() {
            return Err(AppError::Conflict {
                message: "Dieses Buch ist aktuell bereits verliehen.".into(),
                existing_id: None,
            });
        }
    }

    let dup: Option<i64> = sqlx::query_scalar(
        "SELECT id FROM internal_requests
         WHERE requester_id = ? AND book_id = ? AND request_type = ? AND status = 'pending'
         LIMIT 1",
    )
    .bind(requester_id)
    .bind(book_id)
    .bind(&rtype)
    .fetch_optional(&state.db)
    .await?;
    if dup.is_some() {
        return Err(AppError::Conflict {
            message: "Für dieses Buch läuft bereits eine offene Anfrage.".into(),
            existing_id: None,
        });
    }

    let clean_note = clean(note).map(|s| s.chars().take(400).collect::<String>());
    let now = now_iso();
    let req_id: i64 = sqlx::query_scalar(
        "INSERT INTO internal_requests (requester_id, owner_id, book_id, request_type, status, note, created_at)
         VALUES (?, ?, ?, ?, 'pending', ?, ?)
         RETURNING id",
    )
    .bind(requester_id)
    .bind(owner_id)
    .bind(book_id)
    .bind(&rtype)
    .bind(&clean_note)
    .bind(&now)
    .fetch_one(&state.db)
    .await?;

    let _ = push_notification(state, owner_id, "request_received", req_id).await;

    let sql = format!("{REQUEST_SELECT} WHERE ir.id = ?");
    let row: RequestRow = sqlx::query_as(&sql).bind(req_id).fetch_one(&state.db).await?;
    Ok(row.into())
}

#[derive(Debug, Serialize)]
pub struct RespondRequestResult {
    pub request: InternalRequestView,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cloned_book_id: Option<String>,
}

pub async fn respond_request(
    state: &AppState,
    owner_id: i64,
    request_id: i64,
    action: &str,
) -> AppResult<RespondRequestResult> {
    let act = action.trim().to_ascii_lowercase();
    if !matches!(act.as_str(), "approve" | "decline" | "return") {
        return Err(AppError::bad(
            "Ungültige Aktion (erlaubt: approve, decline, return).",
        ));
    }

    let req: Option<(i64, i64, String, String, String)> = sqlx::query_as(
        "SELECT requester_id, owner_id, book_id, request_type, status
         FROM internal_requests WHERE id = ?",
    )
    .bind(request_id)
    .fetch_optional(&state.db)
    .await?;
    let (requester_id, req_owner_id, book_id, request_type, status) =
        req.ok_or(AppError::NotFound)?;
    if req_owner_id != owner_id {
        return Err(AppError::Forbidden(
            "Nur der Besitzer darf auf diese Anfrage antworten.".into(),
        ));
    }

    let mut cloned_book_id: Option<String> = None;
    let now = now_iso();

    match act.as_str() {
        "approve" => {
            if status != "pending" {
                return Err(AppError::bad("Diese Anfrage wurde bereits bearbeitet."));
            }
            if request_type == "ebook_copy" {
                match clone_book(state, requester_id, &book_id, false).await {
                    Ok(res) => cloned_book_id = Some(res.book_id),
                    Err(AppError::Conflict { existing_id, .. }) => {
                        cloned_book_id = existing_id;
                    }
                    Err(e) => return Err(e),
                }
            } else if request_type == "physical_loan" {
                let current_lent_to: Option<String> = sqlx::query_scalar(
                    "SELECT lent_to FROM reading_states WHERE user_id = ? AND book_id = ?",
                )
                .bind(owner_id)
                .bind(&book_id)
                .fetch_optional(&state.db)
                .await?
                .flatten();
                if current_lent_to.as_deref().is_some_and(|s| !s.trim().is_empty()) {
                    return Err(AppError::Conflict {
                        message: "Dieses Buch ist aktuell bereits verliehen.".into(),
                        existing_id: None,
                    });
                }
                let requester_label: String = sqlx::query_scalar(
                    "SELECT COALESCE(NULLIF(TRIM(display_name), ''), username) FROM users WHERE id = ?",
                )
                .bind(requester_id)
                .fetch_one(&state.db)
                .await
                .unwrap_or_else(|_| format!("Nutzer #{requester_id}"));
                let lent_day = today();
                sqlx::query(
                    "INSERT INTO reading_states (user_id, book_id, status, lent_to, lent_at, updated_at)
                     VALUES (?, ?, 'unread', ?, ?, ?)
                     ON CONFLICT(user_id, book_id) DO UPDATE SET
                        lent_to = excluded.lent_to,
                        lent_at = excluded.lent_at,
                        updated_at = excluded.updated_at",
                )
                .bind(owner_id)
                .bind(&book_id)
                .bind(&requester_label)
                .bind(&lent_day)
                .bind(&now)
                .execute(&state.db)
                .await?;
            }
            sqlx::query("UPDATE internal_requests SET status = 'approved', resolved_at = ? WHERE id = ?")
                .bind(&now)
                .bind(request_id)
                .execute(&state.db)
                .await?;
            let _ = push_notification(state, requester_id, "request_approved", request_id).await;
        }
        "decline" => {
            if status != "pending" {
                return Err(AppError::bad("Diese Anfrage wurde bereits bearbeitet."));
            }
            sqlx::query("UPDATE internal_requests SET status = 'declined', resolved_at = ? WHERE id = ?")
                .bind(&now)
                .bind(request_id)
                .execute(&state.db)
                .await?;
            let _ = push_notification(state, requester_id, "request_declined", request_id).await;
        }
        "return" => {
            if request_type != "physical_loan" || status != "approved" {
                return Err(AppError::bad(
                    "Rückgabe ist nur für genehmigte physische Ausleihen möglich.",
                ));
            }
            sqlx::query(
                "UPDATE reading_states SET lent_to = NULL, lent_at = NULL, updated_at = ?
                 WHERE user_id = ? AND book_id = ?",
            )
            .bind(&now)
            .bind(owner_id)
            .bind(&book_id)
            .execute(&state.db)
            .await?;
            sqlx::query("UPDATE internal_requests SET status = 'returned', resolved_at = ? WHERE id = ?")
                .bind(&now)
                .bind(request_id)
                .execute(&state.db)
                .await?;
            let _ = push_notification(state, requester_id, "request_returned", request_id).await;
        }
        _ => unreachable!(),
    }

    let sql = format!("{REQUEST_SELECT} WHERE ir.id = ?");
    let row: RequestRow = sqlx::query_as(&sql).bind(request_id).fetch_one(&state.db).await?;
    Ok(RespondRequestResult {
        request: row.into(),
        cloned_book_id,
    })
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
    let rows: Vec<FeedRow> = sqlx::query_as(&sql)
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
    let row: Option<FeedRow> = sqlx::query_as(&sql)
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        auth::CurrentUser,
        books::{BookInput, ReadingInput},
        quotes::QuoteInput,
        test_support::test_state,
    };

    async fn create_user(db: &SqlitePool, username: &str, display_name: &str) -> i64 {
        sqlx::query_scalar(
            "INSERT INTO users (username, display_name) VALUES (?, ?) RETURNING id",
        )
        .bind(username)
        .bind(display_name)
        .fetch_one(db)
        .await
        .unwrap()
    }

    async fn add_book_with_file(
        state: &AppState,
        owner_id: i64,
        title: &str,
        isbn13: Option<&str>,
        ownership: &str,
        with_file: bool,
    ) -> String {
        let input = BookInput {
            title: title.to_string(),
            authors: vec!["Frank Herbert".to_string()],
            isbn13: isbn13.map(str::to_string),
            genres: vec!["Sci-Fi".to_string()],
            ..Default::default()
        };
        let mut tx = state.db.begin().await.unwrap();
        let bid = books::insert(&mut tx, &input, owner_id).await.unwrap();
        tx.commit().await.unwrap();

        if ownership != "none" {
            books::set_ownership(&state.db, owner_id, &bid, ownership)
                .await
                .unwrap();
        }

        if with_file {
            let fid = new_id();
            let rel = format!("{bid}/{fid}.epub");
            let full = state.config.books_dir().join(&rel);
            tokio::fs::create_dir_all(full.parent().unwrap()).await.unwrap();
            tokio::fs::write(&full, b"PK\x03\x04dummy-epub-content").await.unwrap();
            sqlx::query(
                "INSERT INTO book_files (id, book_id, format, file_path, original_name, file_size, sha256, uploaded_by, uploaded_at)
                 VALUES (?, ?, 'epub', ?, 'dune.epub', 22, ?, ?, ?)",
            )
            .bind(&fid)
            .bind(&bid)
            .bind(&rel)
            .bind(format!("sha-{bid}"))
            .bind(owner_id)
            .bind(now_iso())
            .execute(&state.db)
            .await
            .unwrap();
        }

        // Write dummy cover
        let cover_path = state.config.covers_dir().join(format!("{bid}.jpg"));
        tokio::fs::write(&cover_path, b"\xFF\xD8\xFFdummy-jpg").await.unwrap();
        sqlx::query("UPDATE books SET has_cover = 1, cover_version = 1 WHERE id = ?")
            .bind(&bid)
            .execute(&state.db)
            .await
            .unwrap();

        bid
    }

    #[tokio::test]
    async fn visibility_enforced_on_catalog_clone_and_request() {
        let (state, alice_id) = test_state("circle_vis").await;
        let bob_id = create_user(&state.db, "bob", "Bob").await;

        let book_id = add_book_with_file(&state, alice_id, "Dune", Some("9780441172719"), "digital", true).await;

        // Default is private: catalog, clone, and request must all return 403.
        assert!(matches!(
            list_member_books(&state.db, bob_id, alice_id, None).await,
            Err(AppError::Forbidden(_))
        ));
        assert!(matches!(
            clone_book(&state, bob_id, &book_id, true).await,
            Err(AppError::Forbidden(_))
        ));
        assert!(matches!(
            create_request(&state, bob_id, &book_id, "ebook_copy", None).await,
            Err(AppError::Forbidden(_))
        ));

        // Alice enables direct_clone globally, but marks this specific book as private.
        save_settings(
            &state.db,
            alice_id,
            SharingSettingsInput {
                catalog_mode: "direct_clone".into(),
                share_reading_status: true,
                share_ratings: true,
                share_quotes: true,
                share_wishlist: true,
            },
        )
        .await
        .unwrap();

        let alice_user = CurrentUser {
            id: alice_id,
            username: "moritz".into(),
            display_name: None,
        };
        set_book_internal_visibility(&state.db, &state.config, &alice_user, &book_id, "private")
            .await
            .unwrap();

        let cat = list_member_books(&state.db, bob_id, alice_id, None).await.unwrap();
        assert!(cat.books.is_empty(), "private book must be omitted from member catalog");
        assert!(matches!(
            clone_book(&state, bob_id, &book_id, true).await,
            Err(AppError::Forbidden(_))
        ));
        assert!(matches!(
            create_request(&state, bob_id, &book_id, "ebook_copy", None).await,
            Err(AppError::Forbidden(_))
        ));
    }

    #[tokio::test]
    async fn clone_creates_independent_copy_surviving_source_deletion() {
        let (state, alice_id) = test_state("circle_clone").await;
        let bob_id = create_user(&state.db, "bob", "Bob").await;

        let src_id = add_book_with_file(&state, alice_id, "Dune", Some("9780441172719"), "digital", true).await;
        save_settings(
            &state.db,
            alice_id,
            SharingSettingsInput {
                catalog_mode: "direct_clone".into(),
                share_reading_status: true,
                share_ratings: true,
                share_quotes: false,
                share_wishlist: false,
            },
        )
        .await
        .unwrap();

        // Isolation check BEFORE clone: Bob's own library does NOT include Alice's book.
        let bob_before = books::list_own(&state.db, bob_id).await.unwrap();
        assert!(bob_before.is_empty());

        // Clone to Bob.
        let cloned = clone_book(&state, bob_id, &src_id, true).await.unwrap();
        assert_eq!(cloned.files_cloned, 1);

        // Duplicate clone returns Conflict.
        assert!(matches!(
            clone_book(&state, bob_id, &src_id, true).await,
            Err(AppError::Conflict { .. })
        ));

        // Verify Bob's own library now has the cloned book.
        let bob_after = books::list_own(&state.db, bob_id).await.unwrap();
        assert_eq!(bob_after.len(), 1);
        assert_eq!(bob_after[0].id, cloned.book_id);

        // Delete Alice's book and files on disk.
        sqlx::query("DELETE FROM books WHERE id = ?")
            .bind(&src_id)
            .execute(&state.db)
            .await
            .unwrap();
        let _ = tokio::fs::remove_dir_all(state.config.books_dir().join(&src_id)).await;
        let _ = tokio::fs::remove_file(state.config.covers_dir().join(format!("{src_id}.jpg"))).await;

        // Bob's cloned file and cover MUST still exist and be readable!
        let bob_file_path: String = sqlx::query_scalar(
            "SELECT file_path FROM book_files WHERE book_id = ? LIMIT 1",
        )
        .bind(&cloned.book_id)
        .fetch_one(&state.db)
        .await
        .unwrap();
        let full_bob_file = state.config.books_dir().join(&bob_file_path);
        let bytes = tokio::fs::read(&full_bob_file).await.unwrap();
        assert_eq!(bytes, b"PK\x03\x04dummy-epub-content");

        let bob_cover = state.config.covers_dir().join(format!("{}.jpg", cloned.book_id));
        assert!(tokio::fs::try_exists(&bob_cover).await.unwrap());
    }

    #[tokio::test]
    async fn feed_follow_and_retroactive_revocation() {
        let (state, alice_id) = test_state("circle_feed").await;
        let bob_id = create_user(&state.db, "bob", "Bob").await;

        let book_id = add_book_with_file(&state, alice_id, "1984", None, "physical", false).await;
        save_settings(
            &state.db,
            alice_id,
            SharingSettingsInput {
                catalog_mode: "metadata".into(),
                share_reading_status: true,
                share_ratings: true,
                share_quotes: true,
                share_wishlist: false,
            },
        )
        .await
        .unwrap();

        let quote = crate::quotes::create_quote(
            &state.db,
            alice_id,
            &book_id,
            QuoteInput {
                quote_text: "Big Brother is watching you.".into(),
                page_ref: Some("S. 3".into()),
                note: None,
                is_favorite: true,
                is_shared: true,
                category: None,
                rating: None,
            },
        )
        .await
        .unwrap();

        record_event(
            &state,
            alice_id,
            "quoted",
            Some(&book_id),
            Some(&quote.id),
            json!({ "title": "1984", "quote_text": quote.quote_text }),
        )
        .await
        .unwrap();
        record_event(
            &state,
            alice_id,
            "finished",
            Some(&book_id),
            None,
            json!({ "title": "1984", "rating": 10 }),
        )
        .await
        .unwrap();

        // Before following: Bob's feed is empty.
        let feed_empty = list_feed(&state.db, bob_id, None, 20).await.unwrap();
        assert!(feed_empty.items.is_empty());

        // Follow Alice -> Bob sees both events.
        follow_user(&state.db, bob_id, alice_id).await.unwrap();
        let feed1 = list_feed(&state.db, bob_id, None, 20).await.unwrap();
        assert_eq!(feed1.items.len(), 2);

        // Alice revokes share_quotes and share_ratings -> quote event disappears immediately,
        // and rating is stripped from finished event!
        save_settings(
            &state.db,
            alice_id,
            SharingSettingsInput {
                catalog_mode: "metadata".into(),
                share_reading_status: true,
                share_ratings: false,
                share_quotes: false,
                share_wishlist: false,
            },
        )
        .await
        .unwrap();

        let feed2 = list_feed(&state.db, bob_id, None, 20).await.unwrap();
        assert_eq!(feed2.items.len(), 1);
        assert_eq!(feed2.items[0].event_type, "finished");
        assert!(feed2.items[0].payload.get("rating").is_none());

        // Unfollow -> feed empty again.
        unfollow_user(&state.db, bob_id, alice_id).await.unwrap();
        let feed3 = list_feed(&state.db, bob_id, None, 20).await.unwrap();
        assert!(feed3.items.is_empty());
    }

    #[tokio::test]
    async fn internal_requests_ebook_copy_and_physical_loan() {
        let (state, alice_id) = test_state("circle_req").await;
        let bob_id = create_user(&state.db, "bob", "Bob Leser").await;

        save_settings(
            &state.db,
            alice_id,
            SharingSettingsInput {
                catalog_mode: "metadata".into(),
                share_reading_status: true,
                share_ratings: true,
                share_quotes: false,
                share_wishlist: false,
            },
        )
        .await
        .unwrap();

        let ebook_id = add_book_with_file(&state, alice_id, "Hyperion", None, "digital", true).await;
        let phys_id = add_book_with_file(&state, alice_id, "Der Name des Windes", None, "physical", false).await;

        // 1. E-Book copy request -> approve -> clones book to Bob.
        let req1 = create_request(&state, bob_id, &ebook_id, "ebook_copy", Some("Darf ich lesen?".into()))
            .await
            .unwrap();
        assert_eq!(req1.status, "pending");
        assert_eq!(unread_notification_count(&state.db, alice_id).await, 1);

        let res1 = respond_request(&state, alice_id, req1.id, "approve").await.unwrap();
        assert_eq!(res1.request.status, "approved");
        assert!(res1.cloned_book_id.is_some());

        let bob_books = books::list_own(&state.db, bob_id).await.unwrap();
        assert_eq!(bob_books.len(), 1);
        assert_eq!(bob_books[0].title, "Hyperion");

        // 2. Physical loan request -> approve sets lent_to -> return clears lent_to.
        books::save_reading(
            &state.db,
            alice_id,
            &phys_id,
            ReadingInput {
                status: "read".into(),
                ownership: Some("physical".into()),
                ..Default::default()
            },
        )
        .await
        .unwrap();

        let req2 = create_request(&state, bob_id, &phys_id, "physical_loan", None)
            .await
            .unwrap();
        let res2 = respond_request(&state, alice_id, req2.id, "approve").await.unwrap();
        assert_eq!(res2.request.status, "approved");

        let lent_to: Option<String> = sqlx::query_scalar(
            "SELECT lent_to FROM reading_states WHERE user_id = ? AND book_id = ?",
        )
        .bind(alice_id)
        .bind(&phys_id)
        .fetch_one(&state.db)
        .await
        .unwrap();
        assert_eq!(lent_to.as_deref(), Some("Bob Leser"));

        let res3 = respond_request(&state, alice_id, req2.id, "return").await.unwrap();
        assert_eq!(res3.request.status, "returned");

        let lent_after: Option<String> = sqlx::query_scalar(
            "SELECT lent_to FROM reading_states WHERE user_id = ? AND book_id = ?",
        )
        .bind(alice_id)
        .bind(&phys_id)
        .fetch_one(&state.db)
        .await
        .unwrap();
        assert!(lent_after.is_none());
    }

    #[tokio::test]
    async fn can_view_circle_cover_respects_private_catalog_boundaries() {
        let (state, alice_id) = test_state("circle_cover_priv").await;
        let bob_id = create_user(&state.db, "bob", "Bob").await;

        let regular_book = add_book_with_file(&state, alice_id, "Geheimes Buch", None, "digital", false).await;
        let wishlist_book = add_book_with_file(&state, alice_id, "Wunschbuch", None, "none", false).await;
        let reading_book = add_book_with_file(&state, alice_id, "Aktuelle Lektuere", None, "digital", false).await;
        let quoted_book = add_book_with_file(&state, alice_id, "Zitiertes Buch", None, "digital", false).await;

        let wl_shelf = crate::shelves::ensure_default_wishlist(&state.db, alice_id)
            .await
            .unwrap();
        crate::shelves::set_book_shelves(&state.db, alice_id, &wishlist_book, &[wl_shelf])
            .await
            .unwrap();

        books::save_reading(
            &state.db,
            alice_id,
            &reading_book,
            ReadingInput {
                status: "reading".into(),
                ..Default::default()
            },
        )
        .await
        .unwrap();

        crate::quotes::create_quote(
            &state.db,
            alice_id,
            &quoted_book,
            QuoteInput {
                quote_text: "Geteiltes Zitat".into(),
                page_ref: None,
                note: None,
                is_favorite: false,
                is_shared: true,
                category: None,
                rating: None,
            },
        )
        .await
        .unwrap();

        // Catalog stays private, only share_wishlist enabled.
        save_settings(
            &state.db,
            alice_id,
            SharingSettingsInput {
                catalog_mode: "private".into(),
                share_reading_status: false,
                share_ratings: true,
                share_quotes: false,
                share_wishlist: true,
            },
        )
        .await
        .unwrap();

        assert!(
            !can_view_circle_cover(&state.db, bob_id, &regular_book).await.unwrap(),
            "non-wishlist book cover must be denied when catalog_mode is private"
        );
        assert!(
            can_view_circle_cover(&state.db, bob_id, &wishlist_book).await.unwrap(),
            "wishlist book cover must be allowed when share_wishlist is true"
        );
        assert!(
            !can_view_circle_cover(&state.db, bob_id, &reading_book).await.unwrap(),
            "reading book cover must be denied while share_reading_status is false"
        );
        assert!(
            !can_view_circle_cover(&state.db, bob_id, &quoted_book).await.unwrap(),
            "quoted book cover must be denied while share_quotes is false"
        );

        // Enable share_reading_status and share_quotes, still private catalog.
        save_settings(
            &state.db,
            alice_id,
            SharingSettingsInput {
                catalog_mode: "private".into(),
                share_reading_status: true,
                share_ratings: true,
                share_quotes: true,
                share_wishlist: false,
            },
        )
        .await
        .unwrap();

        assert!(
            !can_view_circle_cover(&state.db, bob_id, &regular_book).await.unwrap(),
            "regular unread book without shared quote must stay denied"
        );
        assert!(
            !can_view_circle_cover(&state.db, bob_id, &wishlist_book).await.unwrap(),
            "wishlist book must be denied once share_wishlist is turned off"
        );
        assert!(
            can_view_circle_cover(&state.db, bob_id, &reading_book).await.unwrap(),
            "currently reading book cover must be allowed when share_reading_status is true"
        );
        assert!(
            can_view_circle_cover(&state.db, bob_id, &quoted_book).await.unwrap(),
            "book with shared quote must be allowed when share_quotes is true"
        );
    }

    #[tokio::test]
    async fn list_book_peers_excludes_private_catalog_users() {
        let (state, alice_id) = test_state("circle_peers_priv").await;
        let bob_id = create_user(&state.db, "bob", "Bob").await;
        let carol_id = create_user(&state.db, "carol", "Carol").await;

        let alice_book = add_book_with_file(&state, alice_id, "Dune", Some("9780441172719"), "digital", false).await;
        let _bob_book = add_book_with_file(&state, bob_id, "Dune", Some("9780441172719"), "digital", false).await;
        let _carol_book = add_book_with_file(&state, carol_id, "Dune", Some("9780441172719"), "digital", false).await;

        // Bob keeps catalog private, even though share_ratings and share_reading_status are on.
        save_settings(
            &state.db,
            bob_id,
            SharingSettingsInput {
                catalog_mode: "private".into(),
                share_reading_status: true,
                share_ratings: true,
                share_quotes: false,
                share_wishlist: false,
            },
        )
        .await
        .unwrap();

        // Carol shares metadata catalog.
        save_settings(
            &state.db,
            carol_id,
            SharingSettingsInput {
                catalog_mode: "metadata".into(),
                share_reading_status: true,
                share_ratings: true,
                share_quotes: false,
                share_wishlist: false,
            },
        )
        .await
        .unwrap();

        let peers = list_book_peers(&state.db, alice_id, &alice_book).await.unwrap();
        assert_eq!(peers.len(), 1);
        assert_eq!(peers[0].user_id, carol_id);
    }

    #[tokio::test]
    async fn list_member_books_exposes_is_lent_without_borrower_name() {
        let (state, alice_id) = test_state("circle_lent_priv").await;
        let bob_id = create_user(&state.db, "bob", "Bob").await;

        save_settings(
            &state.db,
            alice_id,
            SharingSettingsInput {
                catalog_mode: "metadata".into(),
                share_reading_status: true,
                share_ratings: false,
                share_quotes: false,
                share_wishlist: false,
            },
        )
        .await
        .unwrap();

        let lent_book = add_book_with_file(&state, alice_id, "Verliehenes Buch", None, "physical", false).await;
        let free_book = add_book_with_file(&state, alice_id, "Freies Buch", None, "physical", false).await;

        books::save_reading(
            &state.db,
            alice_id,
            &lent_book,
            ReadingInput {
                status: "read".into(),
                ownership: Some("physical".into()),
                lent_to: Some(Some("Onkel Klaus".into())),
                ..Default::default()
            },
        )
        .await
        .unwrap();

        let cat = list_member_books(&state.db, bob_id, alice_id, None).await.unwrap();
        let json_str = serde_json::to_string(&cat).unwrap();
        assert!(
            !json_str.contains("Onkel Klaus") && !json_str.contains("lent_to"),
            "borrower name and lent_to field must never leak to other users: {json_str}"
        );

        let lent_item = cat.books.iter().find(|b| b.id == lent_book).unwrap();
        let free_item = cat.books.iter().find(|b| b.id == free_book).unwrap();
        assert!(lent_item.is_lent);
        assert!(!free_item.is_lent);
    }

    #[tokio::test]
    async fn list_members_batches_counts_and_reading_status() {
        let (state, alice_id) = test_state("circle_members_batch").await;
        let bob_id = create_user(&state.db, "bob", "Bob").await;
        let carol_id = create_user(&state.db, "carol", "Carol").await;

        save_settings(
            &state.db,
            bob_id,
            SharingSettingsInput {
                catalog_mode: "metadata".into(),
                share_reading_status: true,
                share_ratings: false,
                share_quotes: false,
                share_wishlist: false,
            },
        )
        .await
        .unwrap();
        save_settings(
            &state.db,
            carol_id,
            SharingSettingsInput {
                catalog_mode: "private".into(),
                share_reading_status: true,
                share_ratings: false,
                share_quotes: false,
                share_wishlist: false,
            },
        )
        .await
        .unwrap();

        let b_pub = add_book_with_file(&state, bob_id, "Bob Liest", None, "digital", false).await;
        let b_priv = add_book_with_file(&state, bob_id, "Bob Privat", None, "digital", false).await;
        let c_read = add_book_with_file(&state, carol_id, "Carol Liest", None, "digital", false).await;

        books::save_reading(
            &state.db,
            bob_id,
            &b_pub,
            ReadingInput { status: "reading".into(), ..Default::default() },
        )
        .await
        .unwrap();
        books::save_reading(
            &state.db,
            bob_id,
            &b_priv,
            ReadingInput { status: "reading".into(), is_private: Some(true), ..Default::default() },
        )
        .await
        .unwrap();
        books::save_reading(
            &state.db,
            carol_id,
            &c_read,
            ReadingInput { status: "reading".into(), ..Default::default() },
        )
        .await
        .unwrap();

        let members = list_members(&state.db, alice_id).await.unwrap();
        assert_eq!(members.len(), 2);

        let bob = members.iter().find(|m| m.user_id == bob_id).unwrap();
        assert_eq!(bob.book_count, 1);
        assert_eq!(bob.currently_reading.as_ref().map(|c| c.book_id.as_str()), Some(b_pub.as_str()));

        let carol = members.iter().find(|m| m.user_id == carol_id).unwrap();
        assert_eq!(carol.book_count, 0);
        assert_eq!(carol.currently_reading.as_ref().map(|c| c.book_id.as_str()), Some(c_read.as_str()));
    }

    #[tokio::test]
    async fn list_book_peers_matches_isbn_and_umlaut_titles() {
        let (state, alice_id) = test_state("circle_peers_umlaut").await;
        let bob_id = create_user(&state.db, "bob", "Bob").await;
        let carol_id = create_user(&state.db, "carol", "Carol").await;

        for uid in [bob_id, carol_id] {
            save_settings(
                &state.db,
                uid,
                SharingSettingsInput {
                    catalog_mode: "metadata".into(),
                    share_reading_status: true,
                    share_ratings: false,
                    share_quotes: false,
                    share_wishlist: false,
                },
            )
            .await
            .unwrap();
        }

        let alice_book = add_book_with_file(&state, alice_id, "Der Wüstenplanet", Some("9780441172719"), "digital", false).await;
        // Bob has umlaut-folded variant without ISBN.
        let _bob_match = add_book_with_file(&state, bob_id, "Der Wuestenplanet (Band 1)", None, "digital", false).await;
        let _bob_other = add_book_with_file(&state, bob_id, "Ganz Anderes Buch", None, "digital", false).await;
        // Carol has matching ISBN with an alternate edition title.
        let _carol_isbn = add_book_with_file(&state, carol_id, "Dune Edition", Some("9780441172719"), "digital", false).await;

        let peers = list_book_peers(&state.db, alice_id, &alice_book).await.unwrap();
        let peer_ids: std::collections::HashSet<i64> = peers.into_iter().map(|p| p.user_id).collect();
        assert!(peer_ids.contains(&bob_id), "umlaut variant without ISBN must match");
        assert!(peer_ids.contains(&carol_id), "ISBN match with different title must match");
    }

    #[tokio::test]
    async fn physical_loan_blocks_parallel_requests_when_already_lent() {
        let (state, alice_id) = test_state("circle_lent_conflict").await;
        let bob_id = create_user(&state.db, "bob", "Bob").await;
        let carol_id = create_user(&state.db, "carol", "Carol").await;

        save_settings(
            &state.db,
            alice_id,
            SharingSettingsInput {
                catalog_mode: "metadata".into(),
                share_reading_status: true,
                share_ratings: false,
                share_quotes: false,
                share_wishlist: false,
            },
        )
        .await
        .unwrap();
        follow_user(&state.db, bob_id, alice_id).await.unwrap();

        let phys_id = add_book_with_file(&state, alice_id, "Leihbuch", None, "physical", false).await;
        books::save_reading(
            &state.db,
            alice_id,
            &phys_id,
            ReadingInput {
                status: "read".into(),
                ownership: Some("physical".into()),
                ..Default::default()
            },
        )
        .await
        .unwrap();
        record_event(
            &state,
            alice_id,
            "added",
            Some(&phys_id),
            None,
            json!({ "title": "Leihbuch", "authors": ["Autor"] }),
        )
        .await
        .unwrap();

        // Bob and Carol both send pending requests while the book is still free.
        let req_bob = create_request(&state, bob_id, &phys_id, "physical_loan", None)
            .await
            .unwrap();
        let req_carol = create_request(&state, carol_id, &phys_id, "physical_loan", None)
            .await
            .unwrap();
        assert!(!req_bob.book_is_lent);

        // Alice approves Bob -> book becomes lent.
        respond_request(&state, alice_id, req_bob.id, "approve").await.unwrap();

        // Approving Carol's parallel request while still lent must fail with Conflict.
        assert!(matches!(
            respond_request(&state, alice_id, req_carol.id, "approve").await,
            Err(AppError::Conflict { .. })
        ));

        // Incoming request view reflects book_is_lent = true without leaking lent_to.
        let bundle = list_requests(&state.db, alice_id).await.unwrap();
        let carol_view = bundle.incoming.iter().find(|r| r.id == req_carol.id).unwrap();
        assert!(carol_view.book_is_lent);

        // Feed item also exposes is_lent = true without leaking borrower name.
        let feed = list_feed(&state.db, bob_id, None, 20).await.unwrap();
        let feed_item = feed.items.iter().find(|f| f.book_id.as_deref() == Some(&phys_id)).unwrap();
        assert!(feed_item.is_lent);

        // A new physical_loan request while already lent must fail with Conflict.
        let dave_id = create_user(&state.db, "dave", "Dave").await;
        assert!(matches!(
            create_request(&state, dave_id, &phys_id, "physical_loan", None).await,
            Err(AppError::Conflict { .. })
        ));

        // After Bob returns it, Dave can request again.
        respond_request(&state, alice_id, req_bob.id, "return").await.unwrap();
        let req_dave = create_request(&state, dave_id, &phys_id, "physical_loan", None)
            .await
            .unwrap();
        assert!(!req_dave.book_is_lent);
    }

    #[tokio::test]
    async fn own_feed_events_are_listed_and_only_author_can_delete() {
        let (state, alice_id) = test_state("circle_own_feed").await;
        let bob_id = create_user(&state.db, "bob_own", "Bob").await;

        let event_id = record_event(
            &state,
            alice_id,
            "finished",
            None,
            None,
            json!({ "title": "Eigenes Buch" }),
        )
        .await
        .unwrap();

        // Eigene Beiträge erscheinen ohne Follow-Beziehung, markiert als eigene.
        let own_feed = list_feed(&state.db, alice_id, None, 20).await.unwrap();
        assert_eq!(own_feed.items.len(), 1);
        assert!(own_feed.items[0].is_own);

        // Fremder Nutzer (auch ohne Follow) sieht den Beitrag nicht.
        let bob_feed = list_feed(&state.db, bob_id, None, 20).await.unwrap();
        assert!(bob_feed.items.is_empty());

        // Fremder kann nicht löschen: NotFound, ohne Existenz preiszugeben.
        let foreign = delete_feed_event(&state, bob_id, event_id).await;
        assert!(matches!(foreign, Err(AppError::NotFound)));
        let still_there = list_feed(&state.db, alice_id, None, 20).await.unwrap();
        assert_eq!(still_there.items.len(), 1);

        // Urheber darf löschen.
        delete_feed_event(&state, alice_id, event_id).await.unwrap();
        let after = list_feed(&state.db, alice_id, None, 20).await.unwrap();
        assert!(after.items.is_empty());

        // Zweiter Löschversuch auf eine nicht mehr vorhandene ID -> NotFound.
        let again = delete_feed_event(&state, alice_id, event_id).await;
        assert!(matches!(again, Err(AppError::NotFound)));
    }
}
