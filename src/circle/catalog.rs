use serde::Serialize;
use sqlx::{FromRow, SqlitePool};

use crate::{
    books,
    error::{AppError, AppResult},
    visibility,
};

use super::*;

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
        sqlx::query_as(sqlx::AssertSqlSafe(source_sql.as_str()))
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

    let mut query = sqlx::query_as::<_, PeerCandidateRow>(sqlx::AssertSqlSafe(sql.as_str())).bind(viewer_id);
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
