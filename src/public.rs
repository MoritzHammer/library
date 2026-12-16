//! Public unauthenticated storefront (currently reading, physical/digital library,
//! wishlist, book suggestions) and authenticated per-user suggestion inbox & profile settings.

use std::{
    net::SocketAddr,
    time::Duration,
};

use axum::{
    body::Body,
    extract::{ConnectInfo, Extension, Path, Query, State},
    http::{header, HeaderMap, StatusCode},
    response::Response,
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::{FromRow, SqlitePool};

use crate::{
    auth::CurrentUser,
    books::{self, BookInput, BookSummary},
    covers,
    error::{AppError, AppResult},
    providers::{self, MetadataQuery},
    shelves,
    state::AppState,
    util::{clean, new_id, normalize_isbn, now_iso},
};

const RATE_WINDOW: Duration = Duration::from_secs(600);
const RATE_MAX_REQUESTS: usize = 10;

// ─── PUBLIC DTOs (NO PRIVATE NOTES, NO FILE PATHS, NO EMAILS) ───

#[derive(Debug, Serialize, Clone)]
pub struct PublicUserSummary {
    pub username: String,
    pub display_name: String,
    pub public_profile: bool,
    pub public_reading: bool,
    pub public_wishlist: bool,
    pub accept_suggestions: bool,
    pub reading_count: usize,
    pub library_count: usize,
    pub wishlist_count: usize,
}

#[derive(Debug, Serialize, Clone)]
pub struct PublicBook {
    pub id: String,
    pub title: String,
    pub subtitle: Option<String>,
    pub authors: Vec<String>,
    pub isbn13: Option<String>,
    pub page_count: Option<i64>,
    pub current_page: Option<i64>,
    pub progress_pct: Option<i64>,
    pub published_date: Option<String>,
    pub added_at: String,
    pub series: Option<String>,
    pub series_index: Option<f64>,
    pub genres: Vec<String>,
    pub ownership: String, // "physical" | "digital" | "both" | "library" | "none"
    pub status: String,
    pub rating: Option<i64>,
    pub wishlist_rank: Option<i64>,
    pub wishlist_reserved: bool,
    pub has_cover: bool,
    pub cover_version: i64,
}

#[derive(Debug, Serialize)]
pub struct PublicLibraryResponse {
    pub user: PublicUserSummary,
    pub currently_reading: Vec<PublicBook>,
    pub library: Vec<PublicBook>,
    pub wishlist: Vec<PublicBook>,
}

#[derive(FromRow)]
struct UserRow {
    id: i64,
    username: String,
    display_name: Option<String>,
    public_profile: bool,
    public_reading: bool,
    public_wishlist: bool,
    accept_suggestions: bool,
}

const LIST_SEP: &str = "\u{1f}";

#[derive(FromRow)]
struct PublicUserAggregateRow {
    id: i64,
    username: String,
    display_name: Option<String>,
    public_profile: bool,
    public_reading: bool,
    public_wishlist: bool,
    accept_suggestions: bool,
    reading_count: i64,
    library_count: i64,
    wishlist_count: i64,
}

impl PublicUserAggregateRow {
    fn into_summary(self) -> PublicUserSummary {
        let display_name = self
            .display_name
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| self.username.clone());
        PublicUserSummary {
            username: self.username,
            display_name,
            public_profile: self.public_profile,
            public_reading: self.public_reading,
            public_wishlist: self.public_wishlist,
            accept_suggestions: self.accept_suggestions,
            reading_count: self.reading_count.max(0) as usize,
            library_count: self.library_count.max(0) as usize,
            wishlist_count: self.wishlist_count.max(0) as usize,
        }
    }
}

const PUBLIC_USER_SUMMARY_SELECT: &str = "
    SELECT u.id,
           u.username,
           u.display_name,
           u.public_profile,
           u.public_reading,
           u.public_wishlist,
           u.accept_suggestions,
           COALESCE(SUM(CASE
               WHEN u.public_reading = 1
                AND b.id IS NOT NULL
                AND COALESCE(rs.is_private, 0) = 0
                AND COALESCE(rs.status, 'unread') = 'reading'
               THEN 1 ELSE 0
           END), 0) AS reading_count,
           COALESCE(SUM(CASE
               WHEN u.public_profile = 1
                AND b.id IS NOT NULL
                AND COALESCE(rs.is_private, 0) = 0
                AND NOT (
                    EXISTS (
                        SELECT 1 FROM shelf_books sb
                        JOIN shelves s ON s.id = sb.shelf_id
                        WHERE sb.book_id = b.id AND s.user_id = u.id
                          AND (s.is_default = 1 OR LOWER(TRIM(s.name)) = 'wunschliste')
                    )
                    AND NOT (
                        COALESCE(rs.ownership, 'none') IN ('physical', 'digital', 'both')
                        OR EXISTS (SELECT 1 FROM book_files bf WHERE bf.book_id = b.id)
                        OR EXISTS (
                            SELECT 1 FROM shelf_books sb
                            JOIN shelves s ON s.id = sb.shelf_id
                            WHERE sb.book_id = b.id AND s.user_id = u.id
                              AND LOWER(TRIM(s.name)) = 'kindle'
                        )
                    )
                )
               THEN 1 ELSE 0
           END), 0) AS library_count,
           COALESCE(SUM(CASE
               WHEN u.public_wishlist = 1
                AND b.id IS NOT NULL
                AND COALESCE(rs.is_private, 0) = 0
                AND EXISTS (
                    SELECT 1 FROM shelf_books sb
                    JOIN shelves s ON s.id = sb.shelf_id
                    WHERE sb.book_id = b.id AND s.user_id = u.id
                      AND (s.is_default = 1 OR LOWER(TRIM(s.name)) = 'wunschliste')
                )
                AND NOT (
                    COALESCE(rs.ownership, 'none') IN ('physical', 'digital', 'both')
                    OR EXISTS (SELECT 1 FROM book_files bf WHERE bf.book_id = b.id)
                    OR EXISTS (
                        SELECT 1 FROM shelf_books sb
                        JOIN shelves s ON s.id = sb.shelf_id
                        WHERE sb.book_id = b.id AND s.user_id = u.id
                          AND LOWER(TRIM(s.name)) = 'kindle'
                    )
                )
               THEN 1 ELSE 0
           END), 0) AS wishlist_count
    FROM users u
    LEFT JOIN books b ON b.added_by = u.id
    LEFT JOIN reading_states rs ON rs.book_id = b.id AND rs.user_id = u.id";

#[derive(FromRow)]
struct PublicBookQueryRow {
    id: String,
    title: String,
    subtitle: Option<String>,
    authors: String,
    description: Option<String>,
    publisher: Option<String>,
    language: Option<String>,
    isbn13: Option<String>,
    page_count: Option<i64>,
    current_page: Option<i64>,
    published_date: Option<String>,
    added_at: String,
    series: Option<String>,
    series_index: Option<f64>,
    genres: Option<String>,
    formats: Option<String>,
    in_kindle: bool,
    on_wishlist: bool,
    ownership: Option<String>,
    status: Option<String>,
    rating: Option<i64>,
    wishlist_rank: Option<i64>,
    wishlist_reserved: bool,
    has_cover: bool,
    cover_version: i64,
}

const PUBLIC_BOOK_SELECT: &str = "
    SELECT b.id,
           b.title,
           b.subtitle,
           b.authors,
           b.description,
           b.publisher,
           b.language,
           b.isbn13,
           b.page_count,
           rs.current_page,
           b.published_date,
           COALESCE(b.added_at, substr(b.created_at, 1, 10)) AS added_at,
           b.series,
           b.series_index,
           (SELECT group_concat(g.name, char(31))
            FROM book_genres bg JOIN genres g ON g.id = bg.genre_id
            WHERE bg.book_id = b.id) AS genres,
           (SELECT group_concat(f.format) FROM book_files f WHERE f.book_id = b.id) AS formats,
           EXISTS (SELECT 1 FROM shelf_books sb JOIN shelves s ON s.id = sb.shelf_id
                   WHERE sb.book_id = b.id AND s.user_id = ?
                     AND LOWER(TRIM(s.name)) = 'kindle') AS in_kindle,
           EXISTS (SELECT 1 FROM shelf_books sb JOIN shelves s ON s.id = sb.shelf_id
                   WHERE sb.book_id = b.id AND s.user_id = ?
                     AND (s.is_default = 1 OR LOWER(TRIM(s.name)) = 'wunschliste')) AS on_wishlist,
           rs.ownership,
           rs.status,
           rs.rating,
           rs.wishlist_rank,
           EXISTS (SELECT 1 FROM wishlist_reservations wr
                   WHERE wr.owner_user_id = ? AND wr.book_id = b.id) AS wishlist_reserved,
           b.has_cover,
           b.cover_version
    FROM books b
    LEFT JOIN reading_states rs ON rs.book_id = b.id AND rs.user_id = ?";

impl PublicBookQueryRow {
    fn effective_ownership(&self) -> String {
        let has_file = self
            .formats
            .as_deref()
            .is_some_and(|f| f.split(',').any(|s| !s.is_empty()));
        let is_digital = has_file || self.in_kindle;
        match self.ownership.as_deref().unwrap_or("none") {
            "both" => "both".to_string(),
            "physical" if is_digital => "both".to_string(),
            "physical" => "physical".to_string(),
            "digital" => "digital".to_string(),
            "library" => "library".to_string(),
            _ if is_digital => "digital".to_string(),
            _ => "none".to_string(),
        }
    }

    fn into_public_book(self, ownership: String, wishlist_reserved: bool) -> PublicBook {
        let progress_pct = match (self.current_page, self.page_count) {
            (Some(cur), Some(total)) if total > 0 => {
                Some(((cur as f64 / total as f64) * 100.0).round().clamp(0.0, 100.0) as i64)
            }
            _ => None,
        };
        PublicBook {
            id: self.id,
            title: self.title,
            subtitle: self.subtitle,
            authors: books::parse_authors(&self.authors),
            isbn13: self.isbn13,
            page_count: self.page_count,
            current_page: self.current_page,
            progress_pct,
            published_date: self.published_date,
            added_at: self.added_at,
            series: self.series,
            series_index: self.series_index,
            genres: self
                .genres
                .map(|g| g.split(LIST_SEP).map(str::to_string).collect())
                .unwrap_or_default(),
            ownership,
            status: self.status.unwrap_or_else(|| "unread".into()),
            rating: self.rating,
            wishlist_rank: self.wishlist_rank,
            wishlist_reserved,
            has_cover: self.has_cover,
            cover_version: self.cover_version,
        }
    }
}

fn to_public_book(b: BookSummary, wishlist_reserved: bool) -> PublicBook {
    let progress_pct = match (b.current_page, b.page_count) {
        (Some(cur), Some(total)) if total > 0 => Some(((cur as f64 / total as f64) * 100.0).round().clamp(0.0, 100.0) as i64),
        _ => None,
    };
    PublicBook {
        id: b.id,
        title: b.title,
        subtitle: b.subtitle,
        authors: b.authors,
        isbn13: b.isbn13,
        page_count: b.page_count,
        current_page: b.current_page,
        progress_pct,
        published_date: b.published_date,
        added_at: b.added_at,
        series: b.series,
        series_index: b.series_index,
        genres: b.genres,
        ownership: b.ownership,
        status: b.status,
        rating: b.rating,
        wishlist_rank: b.wishlist_rank,
        wishlist_reserved,
        has_cover: b.has_cover,
        cover_version: b.cover_version,
    }
}

/// Status, unter dem ein lesendes Buch erscheint, wenn "Aktuell am Lesen" nicht öffentlich ist.
/// Bewusst kein eigener Wert: Eine Sondermarkierung würde genau die lesenden Bücher verraten.
const MASKED_READING_STATUS: &str = "unread";

/// Entfernt Lesestatus und Fortschritt eines lesenden Buches aus der öffentlichen Antwort.
fn mask_reading(mut book: PublicBook) -> PublicBook {
    if book.status == "reading" {
        book.status = MASKED_READING_STATUS.into();
        book.current_page = None;
        book.progress_pct = None;
    }
    book
}

/// Wendet `mask_reading` auf alle Bücher an, wenn "Aktuell am Lesen" nicht öffentlich ist.
fn mask_reading_all(books: Vec<PublicBook>, reading_public: bool) -> Vec<PublicBook> {
    if reading_public {
        books
    } else {
        books.into_iter().map(mask_reading).collect()
    }
}

/// Sichtbarkeit eines Buches für die öffentliche Ansicht. Bestand, Wunschliste und
/// "Aktuell am Lesen" sind getrennt einstellbar; ein Buch ist sichtbar, wenn einer der
/// Bereiche es zeigt. Private Bücher werden vorher ausgeschlossen.
fn book_visible(
    profile: bool,
    wishlist: bool,
    reading: bool,
    in_wishlist_bucket: bool,
    is_reading: bool,
) -> bool {
    (wishlist && in_wishlist_bucket)
        || (profile && !in_wishlist_bucket)
        || (reading && is_reading)
}

/// Splits a user's non-private catalog into (currently_reading, owned_or_tracked_library, wishlist).
async fn partition_user_catalog(
    db: &SqlitePool,
    user_id: i64,
) -> AppResult<(Vec<PublicBook>, Vec<PublicBook>, Vec<PublicBook>)> {
    let wl_id = shelves::ensure_default_wishlist(db, user_id).await?;
    let all = books::list_own(db, user_id).await?;

    let reserved_ids: std::collections::HashSet<String> = sqlx::query_scalar::<_, String>(
        "SELECT book_id FROM wishlist_reservations WHERE owner_user_id = ?",
    )
    .bind(user_id)
    .fetch_all(db)
    .await?
    .into_iter()
    .collect();

    let mut currently_reading = Vec::new();
    let mut library = Vec::new();
    let mut wishlist = Vec::new();

    for b in all {
        if b.is_private {
            continue;
        }
        let on_wishlist = b.shelf_ids.iter().any(|s| s == &wl_id);
        let is_owned = books::is_owned_in_library(&b.ownership);
        let has_ownership = b.ownership != "none";
        let has_activity = b.status != "unread"
            || b.rating.is_some()
            || !b.shelf_ids.is_empty()
            || b.owner_id == Some(user_id);
        let is_reserved = reserved_ids.contains(&b.id);

        if b.status == "reading" {
            currently_reading.push(to_public_book(b.clone(), false));
        }
        if on_wishlist && !is_owned {
            wishlist.push(to_public_book(b, is_reserved));
        } else if has_ownership || (has_activity && !on_wishlist) {
            let mut pb = to_public_book(b, false);
            if pb.ownership == "none" {
                // Default books without files in the user's catalog to physical for public display clarity.
                pb.ownership = "physical".into();
            }
            library.push(pb);
        }
    }

    // Sort wishlist by priority rank (10 -> 1, unranked last), then newest added.
    wishlist.sort_by(|a, b| {
        b.wishlist_rank
            .unwrap_or(0)
            .cmp(&a.wishlist_rank.unwrap_or(0))
            .then_with(|| b.added_at.cmp(&a.added_at))
            .then_with(|| a.title.to_lowercase().cmp(&b.title.to_lowercase()))
    });

    Ok((currently_reading, library, wishlist))
}

#[cfg(test)]
pub async fn benchmark_partition_catalog(
    db: &SqlitePool,
    user_id: i64,
) -> AppResult<(usize, usize, usize)> {
    let (r, l, w) = partition_user_catalog(db, user_id).await?;
    Ok((r.len(), l.len(), w.len()))
}

// ─── PUBLIC HANDLERS ───

pub async fn list_public_users(State(state): State<AppState>) -> AppResult<Json<Vec<PublicUserSummary>>> {
    let sql = format!(
        "{PUBLIC_USER_SUMMARY_SELECT}
         WHERE u.public_profile = 1 OR u.public_reading = 1 OR u.public_wishlist = 1 OR u.accept_suggestions = 1
         GROUP BY u.id
         ORDER BY u.id ASC"
    );
    let rows: Vec<PublicUserAggregateRow> = sqlx::query_as(&sql).fetch_all(&state.db).await?;
    Ok(Json(rows.into_iter().map(PublicUserAggregateRow::into_summary).collect()))
}

pub async fn get_public_library(
    State(state): State<AppState>,
    Path(username): Path<String>,
) -> AppResult<Json<PublicLibraryResponse>> {
    let user: UserRow = sqlx::query_as(
        "SELECT id, username, display_name, public_profile, public_reading, public_wishlist, accept_suggestions
         FROM users WHERE username = ? COLLATE NOCASE",
    )
    .bind(username.trim())
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;

    if !user.public_profile && !user.public_reading && !user.public_wishlist && !user.accept_suggestions {
        return Err(AppError::NotFound);
    }

    let (raw_reading, raw_library, raw_wishlist) = partition_user_catalog(&state.db, user.id).await?;
    let currently_reading = if user.public_reading { raw_reading } else { Vec::new() };
    let library = if user.public_profile { mask_reading_all(raw_library, user.public_reading) } else { Vec::new() };
    let wishlist = if user.public_wishlist { mask_reading_all(raw_wishlist, user.public_reading) } else { Vec::new() };

    let summary = PublicUserSummary {
        display_name: user
            .display_name
            .clone()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| user.username.clone()),
        username: user.username,
        public_profile: user.public_profile,
        public_reading: user.public_reading,
        public_wishlist: user.public_wishlist,
        accept_suggestions: user.accept_suggestions,
        reading_count: currently_reading.len(),
        library_count: library.len(),
        wishlist_count: wishlist.len(),
    };

    Ok(Json(PublicLibraryResponse {
        user: summary,
        currently_reading,
        library,
        wishlist,
    }))
}

#[derive(Debug, Serialize)]
pub struct PublicBookDetail {
    pub user: PublicUserSummary,
    pub id: String,
    pub title: String,
    pub subtitle: Option<String>,
    pub authors: Vec<String>,
    pub description: Option<String>,
    pub publisher: Option<String>,
    pub published_date: Option<String>,
    pub language: Option<String>,
    pub isbn13: Option<String>,
    pub page_count: Option<i64>,
    pub current_page: Option<i64>,
    pub progress_pct: Option<i64>,
    pub series: Option<String>,
    pub series_index: Option<f64>,
    pub genres: Vec<String>,
    pub ownership: String,
    pub status: String,
    pub rating: Option<i64>,
    pub on_wishlist: bool,
    pub wishlist_rank: Option<i64>,
    pub wishlist_reserved: bool,
    pub has_cover: bool,
    pub cover_version: i64,
    pub series_books: Vec<PublicBook>,
}

pub async fn load_public_book_detail(
    db: &SqlitePool,
    username: &str,
    book_id: &str,
) -> AppResult<PublicBookDetail> {
    let user_sql = format!(
        "{PUBLIC_USER_SUMMARY_SELECT}
         WHERE u.username = ? COLLATE NOCASE
         GROUP BY u.id"
    );
    let agg: PublicUserAggregateRow = sqlx::query_as(&user_sql)
        .bind(username.trim())
        .fetch_optional(db)
        .await?
        .ok_or(AppError::NotFound)?;

    if !agg.public_profile && !agg.public_reading && !agg.public_wishlist {
        return Err(AppError::NotFound);
    }
    let user_id = agg.id;
    let public_profile = agg.public_profile;
    let public_reading = agg.public_reading;
    let public_wishlist = agg.public_wishlist;
    let summary = agg.into_summary();

    let book_sql = format!(
        "{PUBLIC_BOOK_SELECT}
         WHERE b.id = ? AND b.added_by = ? AND COALESCE(rs.is_private, 0) = 0"
    );
    let row: PublicBookQueryRow = sqlx::query_as(&book_sql)
        .bind(user_id)
        .bind(user_id)
        .bind(user_id)
        .bind(user_id)
        .bind(book_id)
        .bind(user_id)
        .fetch_optional(db)
        .await?
        .ok_or(AppError::NotFound)?;

    let mut ownership = row.effective_ownership();
    let is_owned = books::is_owned_in_library(&ownership);
    let in_wishlist_bucket = row.on_wishlist && !is_owned;
    let in_library_bucket = !in_wishlist_bucket;
    let in_reading_bucket = row.status.as_deref() == Some("reading");

    let in_wishlist = public_wishlist && in_wishlist_bucket;
    if !book_visible(public_profile, public_wishlist, public_reading, in_wishlist_bucket, in_reading_bucket) {
        return Err(AppError::NotFound);
    }

    if public_profile && in_library_bucket && ownership == "none" {
        ownership = "physical".into();
    }

    let description = row.description.clone();
    let publisher = row.publisher.clone();
    let language = row.language.clone();
    let reserved = in_wishlist && row.wishlist_reserved;
    let pub_book = row.into_public_book(ownership, reserved);
    let pub_book = if public_reading { pub_book } else { mask_reading(pub_book) };

    let series_books: Vec<PublicBook> = if let Some(ref sname) = pub_book.series {
        let series_sql = format!(
            "{PUBLIC_BOOK_SELECT}
             WHERE b.added_by = ?
               AND b.id != ?
               AND b.series = ? COLLATE NOCASE
               AND COALESCE(rs.is_private, 0) = 0"
        );
        let rel_rows: Vec<PublicBookQueryRow> = sqlx::query_as(&series_sql)
            .bind(user_id)
            .bind(user_id)
            .bind(user_id)
            .bind(user_id)
            .bind(user_id)
            .bind(book_id)
            .bind(sname)
            .fetch_all(db)
            .await?;

        let mut related = Vec::new();
        for r in rel_rows {
            let mut rel_own = r.effective_ownership();
            let rel_is_owned = books::is_owned_in_library(&rel_own);
            let rel_in_wish = r.on_wishlist && !rel_is_owned;
            let rel_is_reading = r.status.as_deref() == Some("reading");
            if !book_visible(public_profile, public_wishlist, public_reading, rel_in_wish, rel_is_reading) {
                continue;
            }
            if rel_in_wish {
                let res = public_wishlist && r.wishlist_reserved;
                related.push(r.into_public_book(rel_own, res));
            } else {
                if public_profile && rel_own == "none" {
                    rel_own = "physical".into();
                }
                related.push(r.into_public_book(rel_own, false));
            }
        }
        if !public_reading {
            related = mask_reading_all(related, false);
        }
        related.sort_by(|a, b| {
            a.series_index
                .unwrap_or(9999.0)
                .partial_cmp(&b.series_index.unwrap_or(9999.0))
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| a.title.to_lowercase().cmp(&b.title.to_lowercase()))
        });
        related
    } else {
        Vec::new()
    };

    Ok(PublicBookDetail {
        user: summary,
        id: pub_book.id,
        title: pub_book.title,
        subtitle: pub_book.subtitle,
        authors: pub_book.authors,
        description,
        publisher,
        published_date: pub_book.published_date,
        language,
        isbn13: pub_book.isbn13,
        page_count: pub_book.page_count,
        current_page: pub_book.current_page,
        progress_pct: pub_book.progress_pct,
        series: pub_book.series,
        series_index: pub_book.series_index,
        genres: pub_book.genres,
        ownership: pub_book.ownership,
        status: pub_book.status,
        rating: pub_book.rating,
        on_wishlist: in_wishlist,
        wishlist_rank: pub_book.wishlist_rank,
        wishlist_reserved: pub_book.wishlist_reserved,
        has_cover: pub_book.has_cover,
        cover_version: pub_book.cover_version,
        series_books,
    })
}

pub async fn get_public_book(
    State(state): State<AppState>,
    Path((username, book_id)): Path<(String, String)>,
) -> AppResult<Json<PublicBookDetail>> {
    Ok(Json(load_public_book_detail(&state.db, &username, &book_id).await?))
}

const META_HEAD_START: &str = "<!-- META_HEAD_START -->";
const META_HEAD_END: &str = "<!-- META_HEAD_END -->";

fn valid_host(raw: &str) -> Option<&str> {
    let host = raw.trim();
    if host.is_empty() || host.len() > 253 {
        return None;
    }
    if !host
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | ':'))
    {
        return None;
    }
    if host.starts_with(['.', ':', '-']) || host.ends_with(['.', ':']) || host.contains("..") {
        return None;
    }
    if let Some((name, port)) = host.split_once(':') {
        if name.is_empty() || port.is_empty() || !port.chars().all(|c| c.is_ascii_digit()) {
            return None;
        }
    }
    Some(host)
}

pub(crate) fn derive_origin(headers: &HeaderMap) -> Option<String> {
    let raw_host = if let Some(host_hdr) = headers.get(header::HOST) {
        host_hdr.to_str().ok()?
    } else if let Some(xfh) = headers.get("x-forwarded-host") {
        xfh.to_str().ok()?
    } else {
        return None;
    };
    let host = valid_host(raw_host)?;
    let proto = headers
        .get("x-forwarded-proto")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split(',').next())
        .map(str::trim)
        .map(str::to_ascii_lowercase);
    let scheme = match proto.as_deref() {
        Some("https") => "https",
        _ => "http",
    };
    Some(format!("{scheme}://{host}"))
}

fn escape_html(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for c in raw.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(c),
        }
    }
    out
}

fn encode_path_segment(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for b in raw.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn truncate_meta_text(raw: &str, max_chars: usize) -> String {
    if raw.chars().count() <= max_chars {
        return raw.to_string();
    }
    let target = max_chars.saturating_sub(3);
    let mut end_byte = raw.len();
    for (idx, (byte_idx, _)) in raw.char_indices().enumerate() {
        if idx == target {
            end_byte = byte_idx;
            break;
        }
    }
    let slice = &raw[..end_byte];
    let cut = match slice.rfind(char::is_whitespace) {
        Some(ws) if ws >= end_byte / 2 => slice[..ws].trim_end(),
        _ => slice.trim_end(),
    };
    format!("{cut}...")
}

fn build_book_meta_head(book: &PublicBookDetail, origin: Option<&str>) -> String {
    let authors = book
        .authors
        .iter()
        .map(|a| a.trim())
        .filter(|a| !a.is_empty())
        .collect::<Vec<_>>()
        .join(", ");

    let title_tag = if authors.is_empty() {
        format!("{} · {} · Bibliothek", book.title, book.user.display_name)
    } else {
        format!(
            "{} · {} · {} · Bibliothek",
            book.title, authors, book.user.display_name
        )
    };

    let og_title = if authors.is_empty() {
        book.title.clone()
    } else {
        format!("{} · {}", book.title, authors)
    };

    let fallback_desc = if authors.is_empty() {
        format!(
            "{} in der öffentlichen Bibliothek von {}.",
            book.title, book.user.display_name
        )
    } else {
        format!(
            "{} von {} in der öffentlichen Bibliothek von {}.",
            book.title, authors, book.user.display_name
        )
    };

    let clean_desc = book
        .description
        .as_deref()
        .map(crate::util::strip_html)
        .filter(|s| !s.is_empty())
        .map(|s| truncate_meta_text(&s, 200))
        .unwrap_or_else(|| truncate_meta_text(&fallback_desc, 200));

    let encoded_user = encode_path_segment(&book.user.username);
    let encoded_book = encode_path_segment(&book.id);
    let prefix = origin.unwrap_or("");
    let canonical_url = format!("{prefix}/u/{encoded_user}/book/{encoded_book}");
    let og_image_url = if book.has_cover {
        format!(
            "{prefix}/api/public/covers/{encoded_book}?v={}&size=full",
            book.cover_version
        )
    } else {
        format!("{prefix}/icons/icon-512.png")
    };
    let twitter_card = if book.has_cover {
        "summary_large_image"
    } else {
        "summary"
    };
    let image_alt = format!("Cover von {}", book.title);

    [
        format!("  <title>{}</title>", escape_html(&title_tag)),
        format!(
            "  <meta name=\"description\" content=\"{}\" />",
            escape_html(&clean_desc)
        ),
        format!(
            "  <link rel=\"canonical\" href=\"{}\" />",
            escape_html(&canonical_url)
        ),
        "  <meta property=\"og:type\" content=\"book\" />".to_string(),
        "  <meta property=\"og:site_name\" content=\"Bibliothek\" />".to_string(),
        format!(
            "  <meta property=\"og:title\" content=\"{}\" />",
            escape_html(&og_title)
        ),
        format!(
            "  <meta property=\"og:description\" content=\"{}\" />",
            escape_html(&clean_desc)
        ),
        format!(
            "  <meta property=\"og:url\" content=\"{}\" />",
            escape_html(&canonical_url)
        ),
        format!(
            "  <meta property=\"og:image\" content=\"{}\" />",
            escape_html(&og_image_url)
        ),
        format!(
            "  <meta property=\"og:image:alt\" content=\"{}\" />",
            escape_html(&image_alt)
        ),
        format!(
            "  <meta name=\"twitter:card\" content=\"{}\" />",
            twitter_card
        ),
    ]
    .join("\n")
}

fn render_html_with_meta(template: &str, replacement: Option<&str>) -> String {
    if let (Some(start), Some(end)) = (template.find(META_HEAD_START), template.find(META_HEAD_END)) {
        if start < end {
            let after_end = end + META_HEAD_END.len();
            match replacement {
                Some(meta_html) => {
                    let line_start = template[..start]
                        .rfind('\n')
                        .map(|idx| idx + 1)
                        .unwrap_or(start);
                    return format!(
                        "{}{}{}",
                        &template[..line_start],
                        meta_html,
                        &template[after_end..]
                    );
                }
                None => {
                    return template
                        .replace("  <!-- META_HEAD_START -->\r\n", "")
                        .replace("  <!-- META_HEAD_END -->\r\n", "")
                        .replace("  <!-- META_HEAD_START -->\n", "")
                        .replace("  <!-- META_HEAD_END -->\n", "")
                        .replace(META_HEAD_START, "")
                        .replace(META_HEAD_END, "");
                }
            }
        }
    }
    template.to_string()
}

pub async fn serve_public_book_page(
    State(state): State<AppState>,
    Path((username, book_id)): Path<(String, String)>,
    headers: HeaderMap,
) -> Response {
    let Some(template) = crate::assets::index_html_template() else {
        return Response::builder()
            .status(StatusCode::NOT_FOUND)
            .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
            .body(Body::from("Not Found"))
            .unwrap();
    };

    let html = match load_public_book_detail(&state.db, &username, &book_id).await {
        Ok(book) => {
            let origin = derive_origin(&headers);
            let meta_head = build_book_meta_head(&book, origin.as_deref());
            render_html_with_meta(&template, Some(&meta_head))
        }
        Err(_) => render_html_with_meta(&template, None),
    };

    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "text/html; charset=utf-8")
        .header(header::CACHE_CONTROL, "no-cache")
        .body(Body::from(html))
        .unwrap()
}

#[derive(Deserialize, Default)]
pub struct PublicCoverQuery {
    pub size: Option<String>,
}

pub async fn get_public_cover(
    State(state): State<AppState>,
    Path(book_id): Path<String>,
    Query(q): Query<PublicCoverQuery>,
) -> AppResult<Response> {
    // Only serve cover publicly if the book belongs to a user (`b.added_by = u.id`),
    // has `is_private = 0`, and actually appears on that user's public profile, public reading or public wishlist.
    let visible: Option<i64> = sqlx::query_scalar(
        "SELECT 1 FROM books b
         WHERE b.id = ? AND b.has_cover = 1
           AND NOT EXISTS (
               SELECT 1 FROM reading_states rs_priv
               WHERE rs_priv.book_id = b.id AND rs_priv.is_private = 1
           )
           AND (
               EXISTS (
                   SELECT 1 FROM users u
                   LEFT JOIN reading_states rs ON rs.user_id = u.id AND rs.book_id = b.id
                   WHERE b.added_by = u.id
                     AND COALESCE(rs.is_private, 0) = 0
                     AND (
                         (u.public_reading = 1 AND COALESCE(rs.status, 'unread') = 'reading')
                         OR (u.public_profile = 1 AND (
                         u.public_wishlist = 1
                         OR COALESCE(rs.ownership, 'none') IN ('physical', 'digital', 'both', 'library')
                         OR EXISTS (SELECT 1 FROM book_files bf WHERE bf.book_id = b.id)
                         OR EXISTS (
                             SELECT 1 FROM shelf_books sb
                             JOIN shelves s ON s.id = sb.shelf_id
                             WHERE sb.book_id = b.id AND s.user_id = u.id
                               AND LOWER(TRIM(s.name)) = 'kindle'
                         )
                         OR NOT EXISTS (
                             SELECT 1 FROM shelf_books sb
                             JOIN shelves s ON s.id = sb.shelf_id
                             WHERE sb.book_id = b.id AND s.user_id = u.id
                               AND (s.is_default = 1 OR LOWER(TRIM(s.name)) = 'wunschliste')
                         )
                         ))
                     )
               )
               OR EXISTS (
                   SELECT 1 FROM users u
                   JOIN shelves s ON s.user_id = u.id
                       AND (s.is_default = 1 OR LOWER(TRIM(s.name)) = 'wunschliste')
                   JOIN shelf_books sb ON sb.shelf_id = s.id AND sb.book_id = b.id
                   LEFT JOIN reading_states rs ON rs.user_id = u.id AND rs.book_id = b.id
                   WHERE u.public_wishlist = 1
                     AND b.added_by = u.id
                     AND COALESCE(rs.is_private, 0) = 0
               )
           )
         LIMIT 1",
    )
    .bind(&book_id)
    .fetch_optional(&state.db)
    .await?;
    if visible.is_none() {
        return Err(AppError::NotFound);
    }

    let thumb = q.size.as_deref() != Some("full");
    let data = covers::read_cover_bytes(&state, &book_id, thumb).await?;
    Ok(Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "image/jpeg")
        .header(header::CACHE_CONTROL, "public, max-age=86400")
        .body(Body::from(data))
        .unwrap())
}

#[derive(Deserialize)]
pub struct PublicSearchParams {
    pub q: String,
}

pub async fn public_search(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Query(params): Query<PublicSearchParams>,
) -> AppResult<Json<Value>> {
    let ip = client_ip_key(&state, &headers, peer);
    check_rate_limit_bucket(&state, &format!("pubsearch:{ip}"), 30).await?;

    let q = params.q.trim().to_string();
    if q.chars().count() < 2 {
        return Err(AppError::bad("Bitte mindestens 2 Zeichen für die Suche eingeben."));
    }
    let resp = providers::search_metadata(
        &state,
        None,
        &MetadataQuery {
            q: Some(q),
            title: None,
            author: None,
            isbn: None,
            subject: None,
            lang: None,
        },
    )
    .await?;
    // Strip internal library check IDs so visitors only get clean public search results.
    let items: Vec<Value> = resp
        .into_iter()
        .take(8)
        .map(|it| {
            json!({
                "title": it.title,
                "authors": it.authors,
                "isbn13": it.isbn13,
                "publisher": it.publisher,
                "published_date": it.published_date,
                "page_count": it.page_count,
                "cover_url": it.cover_url,
                "source": it.source,
            })
        })
        .collect();
    Ok(Json(json!({ "items": items })))
}

#[derive(Debug, Deserialize)]
pub struct SubmitSuggestionInput {
    pub target_username: String,
    pub suggester_name: String,
    pub title: String,
    #[serde(default)]
    pub author: Option<String>,
    #[serde(default)]
    pub isbn: Option<String>,
    #[serde(default)]
    pub cover_url: Option<String>,
    #[serde(default)]
    pub page_count: Option<i64>,
    #[serde(default)]
    pub publisher: Option<String>,
    #[serde(default)]
    pub published_date: Option<String>,
    #[serde(default)]
    pub message: Option<String>,
    /// Anti-spam honeypot field (must remain empty).
    #[serde(default)]
    pub website: Option<String>,
}

fn client_ip_key(state: &AppState, headers: &HeaderMap, peer: SocketAddr) -> String {
    crate::net::client_ip(state, headers, peer)
}

async fn check_rate_limit_bucket(state: &AppState, bucket: &str, max_reqs: usize) -> AppResult<()> {
    state.check_rate_limit_bucket(bucket, max_reqs, RATE_WINDOW).await
}

async fn check_rate_limit(state: &AppState, ip: &str) -> AppResult<()> {
    check_rate_limit_bucket(state, ip, RATE_MAX_REQUESTS).await
}

pub async fn create_suggestion_in_db(
    db: &SqlitePool,
    input: SubmitSuggestionInput,
) -> AppResult<SuggestionRecord> {
    if input.website.as_deref().is_some_and(|w| !w.trim().is_empty()) {
        return Err(AppError::bad("Ungültige Anfrage."));
    }

    let suggester_name = input.suggester_name.trim().to_string();
    if suggester_name.chars().count() < 2 || suggester_name.chars().count() > 80 {
        return Err(AppError::bad(
            "Bitte gib deinen Namen an (2 bis 80 Zeichen), um einen Vorschlag einzureichen.",
        ));
    }

    let title = input.title.trim().to_string();
    if title.is_empty() || title.chars().count() > 200 {
        return Err(AppError::bad("Bitte gib einen gültigen Buchtitel an."));
    }

    let target: UserRow = sqlx::query_as(
        "SELECT id, username, display_name, public_profile, public_reading, public_wishlist, accept_suggestions
         FROM users WHERE username = ? COLLATE NOCASE",
    )
    .bind(input.target_username.trim())
    .fetch_optional(db)
    .await?
    .ok_or_else(|| AppError::bad("Der gewählte Benutzer existiert nicht."))?;

    if !target.accept_suggestions {
        return Err(AppError::bad("Dieser Benutzer nimmt aktuell keine Buchvorschläge an."));
    }

    let author = clean(input.author).map(|s| s.chars().take(160).collect::<String>());
    let isbn13 = clean(input.isbn)
        .as_deref()
        .and_then(normalize_isbn)
        .map(|(i13, _)| i13);
    let cover_url = clean(input.cover_url).filter(|u| u.starts_with("http://") || u.starts_with("https://"));
    let page_count = input.page_count.filter(|&p| (1..=50_000).contains(&p));
    let publisher = clean(input.publisher).map(|s| s.chars().take(120).collect::<String>());
    let published_date = clean(input.published_date).map(|s| s.chars().take(32).collect::<String>());
    let message = clean(input.message).map(|s| s.chars().take(600).collect::<String>());

    let id = new_id();
    let now = now_iso();
    sqlx::query(
        "INSERT INTO book_suggestions
            (id, target_user_id, suggester_name, title, author, isbn13, cover_url, page_count,
             publisher, published_date, message, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)",
    )
    .bind(&id)
    .bind(target.id)
    .bind(&suggester_name)
    .bind(&title)
    .bind(&author)
    .bind(&isbn13)
    .bind(&cover_url)
    .bind(page_count)
    .bind(&publisher)
    .bind(&published_date)
    .bind(&message)
    .bind(&now)
    .execute(db)
    .await?;

    Ok(SuggestionRecord {
        id,
        suggester_name,
        title,
        author,
        isbn13,
        cover_url,
        page_count,
        publisher,
        published_date,
        message,
        status: "pending".into(),
        accepted_book_id: None,
        created_at: now,
        resolved_at: None,
    })
}

pub async fn submit_suggestion(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(input): Json<SubmitSuggestionInput>,
) -> AppResult<(StatusCode, Json<SuggestionRecord>)> {
    let ip = client_ip_key(&state, &headers, peer);
    check_rate_limit(&state, &ip).await?;
    let created = create_suggestion_in_db(&state.db, input).await?;
    Ok((StatusCode::CREATED, Json(created)))
}

// ─── AUTHENTICATED SUGGESTION INBOX & USER PROFILE SETTINGS ───

#[derive(Debug, Serialize, FromRow)]
pub struct SuggestionRecord {
    pub id: String,
    pub suggester_name: String,
    pub title: String,
    pub author: Option<String>,
    pub isbn13: Option<String>,
    pub cover_url: Option<String>,
    pub page_count: Option<i64>,
    pub publisher: Option<String>,
    pub published_date: Option<String>,
    pub message: Option<String>,
    pub status: String,
    pub accepted_book_id: Option<String>,
    pub created_at: String,
    pub resolved_at: Option<String>,
}

pub async fn list_my_suggestions(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
) -> AppResult<Json<Vec<SuggestionRecord>>> {
    let rows: Vec<SuggestionRecord> = sqlx::query_as(
        "SELECT id, suggester_name, title, author, isbn13, cover_url, page_count,
                publisher, published_date, message, status, accepted_book_id, created_at, resolved_at
         FROM book_suggestions
         WHERE target_user_id = ?
         ORDER BY CASE status WHEN 'pending' THEN 0 WHEN 'accepted' THEN 1 ELSE 2 END, created_at DESC",
    )
    .bind(user.id)
    .fetch_all(&state.db)
    .await?;
    Ok(Json(rows))
}

#[derive(Debug, Deserialize)]
pub struct AcceptSuggestionBody {
    #[serde(default = "default_true")]
    pub add_to_wishlist: bool,
    #[serde(default)]
    pub ownership: Option<String>,
}

fn default_true() -> bool {
    true
}

pub async fn accept_suggestion_in_db(
    state: &AppState,
    user_id: i64,
    suggestion_id: &str,
    body: AcceptSuggestionBody,
) -> AppResult<Value> {
    let row: SuggestionRecord = sqlx::query_as(
        "SELECT id, suggester_name, title, author, isbn13, cover_url, page_count,
                publisher, published_date, message, status, accepted_book_id, created_at, resolved_at
         FROM book_suggestions WHERE id = ? AND target_user_id = ?",
    )
    .bind(suggestion_id)
    .bind(user_id)
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;

    let authors: Vec<String> = row
        .author
        .as_deref()
        .unwrap_or("")
        .split([',', ';'])
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect();

    let existing_id = books::find_duplicate(&state.db, user_id, &row.title, &authors, row.isbn13.as_deref()).await?;

    let book_id = if let Some(id) = existing_id {
        id
    } else {
        let input = BookInput {
            title: row.title.clone(),
            authors,
            isbn13: row.isbn13.clone(),
            publisher: row.publisher.clone(),
            published_date: row.published_date.clone(),
            page_count: row.page_count,
            page_count_source: row.page_count.map(|_| "metadata".into()),
            cover_url: row.cover_url.clone(),
            ..Default::default()
        }
        .normalized()?;
        let mut tx = state.db.begin().await?;
        let id = books::insert(&mut tx, &input, user_id).await?;
        tx.commit().await?;

        let st = state.clone();
        let bid = id.clone();
        let preferred: Vec<String> = row.cover_url.clone().into_iter().collect();
        let title_clone = row.title.clone();
        let first_author = input.authors.first().cloned();
        let isbn_clone = row.isbn13.clone();
        tokio::spawn(async move {
            let _ = covers::resolve_and_store_cover(
                &st,
                &bid,
                &preferred,
                &title_clone,
                first_author.as_deref(),
                isbn_clone.as_deref(),
            )
            .await;
        });
        id
    };

    if let Some(ref own) = body.ownership {
        if !own.trim().is_empty() && own != "none" {
            let _ = books::set_ownership(&state.db, user_id, &book_id, own).await;
        }
    }
    if body.add_to_wishlist {
        let wl_id = shelves::ensure_default_wishlist(&state.db, user_id).await?;
        let _ = sqlx::query(
            "INSERT OR IGNORE INTO shelf_books (shelf_id, book_id, added_at) VALUES (?, ?, ?)",
        )
        .bind(&wl_id)
        .bind(&book_id)
        .bind(now_iso())
        .execute(&state.db)
        .await;
    }

    // Store who recommended the book in notes if the user has no notes yet.
    let rec_note = match row.message.as_deref() {
        Some(m) => format!("Empfohlen von {}: {}", row.suggester_name, m),
        None => format!("Empfohlen von {}", row.suggester_name),
    };
    let _ = sqlx::query(
        "INSERT INTO reading_states (user_id, book_id, status, notes, updated_at)
         VALUES (?, ?, 'unread', ?, ?)
         ON CONFLICT(user_id, book_id) DO UPDATE SET
            notes = COALESCE(reading_states.notes, excluded.notes),
            updated_at = excluded.updated_at",
    )
    .bind(user_id)
    .bind(&book_id)
    .bind(&rec_note)
    .bind(now_iso())
    .execute(&state.db)
    .await;

    sqlx::query(
        "UPDATE book_suggestions SET status = 'accepted', accepted_book_id = ?, resolved_at = ?
         WHERE id = ? AND target_user_id = ?",
    )
    .bind(&book_id)
    .bind(now_iso())
    .bind(suggestion_id)
    .bind(user_id)
    .execute(&state.db)
    .await?;

    Ok(json!({ "status": "accepted", "book_id": book_id }))
}

pub async fn accept_suggestion(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(id): Path<String>,
    Json(body): Json<AcceptSuggestionBody>,
) -> AppResult<Json<Value>> {
    Ok(Json(accept_suggestion_in_db(&state, user.id, &id, body).await?))
}

pub async fn dismiss_suggestion(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(id): Path<String>,
) -> AppResult<StatusCode> {
    let res = sqlx::query(
        "UPDATE book_suggestions SET status = 'dismissed', resolved_at = ?
         WHERE id = ? AND target_user_id = ?",
    )
    .bind(now_iso())
    .bind(&id)
    .bind(user.id)
    .execute(&state.db)
    .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    Ok(StatusCode::NO_CONTENT)
}

pub async fn delete_suggestion(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(id): Path<String>,
) -> AppResult<StatusCode> {
    let res = sqlx::query("DELETE FROM book_suggestions WHERE id = ? AND target_user_id = ?")
        .bind(&id)
        .bind(user.id)
        .execute(&state.db)
        .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Debug, Deserialize)]
pub struct UserSettingsInput {
    #[serde(default)]
    pub display_name: Option<String>,
    #[serde(default)]
    pub public_profile: Option<bool>,
    #[serde(default)]
    pub public_reading: Option<bool>,
    #[serde(default)]
    pub public_wishlist: Option<bool>,
    #[serde(default)]
    pub accept_suggestions: Option<bool>,
    /// Metadaten beim Speichern in die EPUB-Datei schreiben (T83).
    #[serde(default)]
    pub write_metadata_to_file: Option<bool>,
    /// EPUBs beim Import automatisch reparieren (T84).
    #[serde(default)]
    pub repair_epub_on_import: Option<bool>,
}

pub async fn update_my_settings(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Json(input): Json<UserSettingsInput>,
) -> AppResult<Json<Value>> {
    if let Some(dn) = input.display_name {
        let trimmed = dn.trim().chars().take(60).collect::<String>();
        let val = if trimmed.is_empty() { None } else { Some(trimmed) };
        sqlx::query("UPDATE users SET display_name = ? WHERE id = ?")
            .bind(val)
            .bind(user.id)
            .execute(&state.db)
            .await?;
    }
    if let Some(pp) = input.public_profile {
        sqlx::query("UPDATE users SET public_profile = ? WHERE id = ?")
            .bind(pp)
            .bind(user.id)
            .execute(&state.db)
            .await?;
    }
    if let Some(pr) = input.public_reading {
        sqlx::query("UPDATE users SET public_reading = ? WHERE id = ?")
            .bind(pr)
            .bind(user.id)
            .execute(&state.db)
            .await?;
    }
    if let Some(pw) = input.public_wishlist {
        sqlx::query("UPDATE users SET public_wishlist = ? WHERE id = ?")
            .bind(pw)
            .bind(user.id)
            .execute(&state.db)
            .await?;
    }
    if let Some(w) = input.write_metadata_to_file {
        sqlx::query("UPDATE users SET write_metadata_to_file = ? WHERE id = ?")
            .bind(w)
            .bind(user.id)
            .execute(&state.db)
            .await?;
    }
    if let Some(r) = input.repair_epub_on_import {
        sqlx::query("UPDATE users SET repair_epub_on_import = ? WHERE id = ?")
            .bind(r)
            .bind(user.id)
            .execute(&state.db)
            .await?;
    }
    if let Some(acc) = input.accept_suggestions {
        sqlx::query("UPDATE users SET accept_suggestions = ? WHERE id = ?")
            .bind(acc)
            .bind(user.id)
            .execute(&state.db)
            .await?;
    }
    let row: UserRow = sqlx::query_as(
        "SELECT id, username, display_name, public_profile, public_reading, public_wishlist, accept_suggestions FROM users WHERE id = ?",
    )
    .bind(user.id)
    .fetch_one(&state.db)
    .await?;
    Ok(Json(json!({
        "username": row.username,
        "display_name": row.display_name,
        "public_profile": row.public_profile,
        "public_reading": row.public_reading,
        "public_wishlist": row.public_wishlist,
        "accept_suggestions": row.accept_suggestions,
    })))
}

#[derive(Debug, Deserialize, Default)]
pub struct ReserveWishlistInput {
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub note: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct CancelReserveQuery {
    pub token: String,
}

/// Public visitor reserves a wishlist book as "Already bought / gift" without spoiling the owner.
pub async fn reserve_wishlist_book(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Path((username, book_id)): Path<(String, String)>,
    Json(input): Json<ReserveWishlistInput>,
) -> AppResult<(StatusCode, Json<Value>)> {
    let ip = client_ip_key(&state, &headers, peer);
    check_rate_limit_bucket(&state, &format!("wlreserve:{ip}"), 15).await?;

    let user: UserRow = sqlx::query_as(
        "SELECT id, username, display_name, public_profile, public_reading, public_wishlist, accept_suggestions
         FROM users WHERE username = ? COLLATE NOCASE",
    )
    .bind(username.trim())
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;

    if !user.public_wishlist {
        return Err(AppError::NotFound);
    }

    // Verify book is actually on the user's non-private public wishlist.
    let (_, _, wishlist) = partition_user_catalog(&state.db, user.id).await?;
    let Some(target) = wishlist.into_iter().find(|b| b.id == book_id) else {
        return Err(AppError::NotFound);
    };
    if target.wishlist_reserved {
        return Err(AppError::bad("Dieses Buch wurde bereits als Geschenk reserviert."));
    }

    let id = new_id();
    let cancel_token = new_id();
    let name = clean(input.name).map(|s| s.chars().take(80).collect::<String>());
    let note = clean(input.note).map(|s| s.chars().take(300).collect::<String>());
    let now = now_iso();

    sqlx::query(
        "INSERT INTO wishlist_reservations (id, owner_user_id, book_id, reserved_by_name, note, cancel_token, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(user.id)
    .bind(&book_id)
    .bind(&name)
    .bind(&note)
    .bind(&cancel_token)
    .bind(&now)
    .execute(&state.db)
    .await
    .map_err(|_| AppError::bad("Dieses Buch wurde bereits als Geschenk reserviert."))?;

    Ok((
        StatusCode::CREATED,
        Json(json!({
            "reserved": true,
            "book_id": book_id,
            "cancel_token": cancel_token,
        })),
    ))
}

/// Visitor can undo their own reservation using the cancel_token saved in their browser.
pub async fn cancel_wishlist_reservation(
    State(state): State<AppState>,
    Path((username, book_id)): Path<(String, String)>,
    Query(q): Query<CancelReserveQuery>,
) -> AppResult<StatusCode> {
    let owner_id: Option<i64> = sqlx::query_scalar(
        "SELECT id FROM users WHERE username = ? COLLATE NOCASE",
    )
    .bind(username.trim())
    .fetch_optional(&state.db)
    .await?;
    let Some(uid) = owner_id else {
        return Err(AppError::NotFound);
    };
    let res = sqlx::query(
        "DELETE FROM wishlist_reservations WHERE owner_user_id = ? AND book_id = ? AND cancel_token = ?",
    )
    .bind(uid)
    .bind(&book_id)
    .bind(q.token.trim())
    .execute(&state.db)
    .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::bad("Reservierung konnte nicht aufgehoben werden (ungültiger Code)."));
    }
    Ok(StatusCode::NO_CONTENT)
}

/// Owner can reset all old gift reservations (e.g. after birthday/Christmas) without ever revealing who reserved what.
pub async fn clear_my_wishlist_reservations(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
) -> AppResult<Json<Value>> {
    let res = sqlx::query("DELETE FROM wishlist_reservations WHERE owner_user_id = ?")
        .bind(user.id)
        .execute(&state.db)
        .await?;
    Ok(Json(json!({ "cleared": res.rows_affected() })))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    use sqlx::sqlite::SqlitePoolOptions;

    async fn test_state() -> (AppState, i64, i64) {
        let db = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::migrate!("./migrations").run(&db).await.unwrap();

        let u1: i64 = sqlx::query_scalar(
            "INSERT INTO users (username, display_name) VALUES ('moritz', 'Moritz') RETURNING id",
        )
        .fetch_one(&db)
        .await
        .unwrap();
        let u2: i64 = sqlx::query_scalar(
            "INSERT INTO users (username, display_name) VALUES ('anna', 'Anna') RETURNING id",
        )
        .fetch_one(&db)
        .await
        .unwrap();

        shelves::ensure_default_wishlist(&db, u1).await.unwrap();
        shelves::ensure_default_wishlist(&db, u2).await.unwrap();

        let cfg = crate::config::Config {
            bind_addr: "127.0.0.1:0".into(),
            data_dir: std::env::temp_dir().join(format!("lib_pub_unit_test_{}", new_id())),
            database_url: "sqlite::memory:".into(),
            auth_mode: crate::config::AuthMode::None,
            header_user: axum::http::HeaderName::from_static("remote-user"),
            header_name: axum::http::HeaderName::from_static("remote-name"),
            header_email: axum::http::HeaderName::from_static("remote-email"),
            default_user: "moritz".into(),
            admin_user: "moritz".into(),
            trusted_proxies: Vec::new(),
            google_api_key: None,
            annas_enabled: false,
            annas_base_url: None,
            annas_secret_key: None,
            max_upload_bytes: 1024 * 1024,
            page_chars: 1800,
            allow_private_urls: false,
            ingest_interval_secs: 0,
            opds_token: None,
            hardcover_api_key: None,
            koreader_sync_key: None,
            public_drops_pin: None,
            public_drops_allow_anonymous: false,
            ebook_convert_bin: None,
            logout_url: None,
        };
        let state = AppState {
            db,
            config: Arc::new(cfg),
            http: reqwest::Client::new(),
            user_cache: Arc::default(),
            suggestion_limiter: Arc::default(),
            cover_semaphore: Arc::new(tokio::sync::Semaphore::new(2)),
            circle_tx: tokio::sync::broadcast::channel(16).0,
            circle_sse_counts: Arc::default(),
        };
        (state, u1, u2)
    }

    #[tokio::test]
    async fn suggestions_require_name_and_isolate_multi_users() {
        let (state, u1, u2) = test_state().await;

        // 1. Missing suggester_name must fail!
        let err = create_suggestion_in_db(
            &state.db,
            SubmitSuggestionInput {
                target_username: "moritz".into(),
                suggester_name: " ".into(),
                title: "Hyperion".into(),
                author: Some("Dan Simmons".into()),
                isbn: None,
                cover_url: None,
                page_count: Some(482),
                publisher: None,
                published_date: None,
                message: None,
                website: None,
            },
        )
        .await;
        assert!(err.is_err());

        // 2. Valid suggestion targeted at 'moritz'
        let created = create_suggestion_in_db(
            &state.db,
            SubmitSuggestionInput {
                target_username: "moritz".into(),
                suggester_name: "Lukas".into(),
                title: "Hyperion".into(),
                author: Some("Dan Simmons".into()),
                isbn: None,
                cover_url: None,
                page_count: Some(482),
                publisher: None,
                published_date: None,
                message: Some("Grandioser Sci-Fi-Klassiker!".into()),
                website: None,
            },
        )
        .await
        .unwrap();

        // Anna must NOT see Moritz's suggestion
        let anna_count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM book_suggestions WHERE target_user_id = ?",
        )
        .bind(u2)
        .fetch_one(&state.db)
        .await
        .unwrap();
        assert_eq!(anna_count, 0);

        // Moritz accepts suggestion directly onto his default Wunschliste
        let res = accept_suggestion_in_db(
            &state,
            u1,
            &created.id,
            AcceptSuggestionBody { add_to_wishlist: true, ownership: None },
        )
        .await
        .unwrap();
        assert_eq!(res["status"], "accepted");

        // Verify it now shows up in Moritz's public wishlist and NOT Anna's
        let (_, m_lib, m_wish) = partition_user_catalog(&state.db, u1).await.unwrap();
        let (_, a_lib, a_wish) = partition_user_catalog(&state.db, u2).await.unwrap();
        assert_eq!(m_wish.len(), 1);
        assert_eq!(m_wish[0].title, "Hyperion");
        assert_eq!(m_lib.len(), 0);
        assert_eq!(a_wish.len(), 0);
        assert_eq!(a_lib.len(), 0);

        // Mark Hyperion as physical for Moritz -> moves from wishlist to public physical library!
        books::set_ownership(&state.db, u1, res["book_id"].as_str().unwrap(), "physical")
            .await
            .unwrap();
        let (_, m_lib2, m_wish2) = partition_user_catalog(&state.db, u1).await.unwrap();
        assert_eq!(m_lib2.len(), 1);
        assert_eq!(m_lib2[0].ownership, "physical");
        assert_eq!(m_wish2.len(), 0);
    }

    #[tokio::test]
    async fn public_cover_respects_privacy_and_serves_public_books() {
        let (state, u1, u2) = test_state().await;
        std::fs::create_dir_all(state.config.covers_dir()).unwrap();

        let now = now_iso();
        let b_pub = new_id();
        let b_wish = new_id();
        let b_priv = new_id();

        for (id, title) in [(&b_pub, "Öffentlich"), (&b_wish, "Wunsch"), (&b_priv, "Privat")] {
            sqlx::query(
                "INSERT INTO books (id, title, has_cover, cover_version, added_by, created_at, updated_at)
                 VALUES (?, ?, 1, 1, ?, ?, ?)",
            )
            .bind(id)
            .bind(title)
            .bind(u1)
            .bind(&now)
            .bind(&now)
            .execute(&state.db)
            .await
            .unwrap();
            std::fs::write(covers::cover_path(&state, id, true), b"\xff\xd8\xff\xd9").unwrap();
        }

        // Put b_wish on u1's wishlist (with u1's profile disabled, wishlist enabled).
        let wl_id = shelves::ensure_default_wishlist(&state.db, u1).await.unwrap();
        sqlx::query("INSERT INTO shelf_books (shelf_id, book_id, added_at) VALUES (?, ?, ?)")
            .bind(&wl_id)
            .bind(&b_wish)
            .bind(&now)
            .execute(&state.db)
            .await
            .unwrap();

        // Mark b_priv private.
        sqlx::query(
            "INSERT INTO reading_states (user_id, book_id, status, is_private, updated_at)
             VALUES (?, ?, 'read', 1, ?)",
        )
        .bind(u1)
        .bind(&b_priv)
        .bind(&now)
        .execute(&state.db)
        .await
        .unwrap();

        // Public library book -> 200 OK.
        let r_pub = get_public_cover(
            State(state.clone()),
            Path(b_pub.clone()),
            Query(PublicCoverQuery::default()),
        )
        .await
        .unwrap();
        assert_eq!(r_pub.status(), StatusCode::OK);

        // Private book -> 404 NotFound.
        let r_priv = get_public_cover(
            State(state.clone()),
            Path(b_priv.clone()),
            Query(PublicCoverQuery::default()),
        )
        .await;
        assert!(matches!(r_priv, Err(AppError::NotFound)));

        // Disable public_profile for both users, keep public_wishlist=1 for u1 -> wishlist cover still 200 OK, non-wishlist 404.
        sqlx::query("UPDATE users SET public_profile = 0 WHERE id IN (?, ?)")
            .bind(u1)
            .bind(u2)
            .execute(&state.db)
            .await
            .unwrap();

        let r_wish = get_public_cover(
            State(state.clone()),
            Path(b_wish.clone()),
            Query(PublicCoverQuery::default()),
        )
        .await
        .unwrap();
        assert_eq!(r_wish.status(), StatusCode::OK);

        let r_hidden = get_public_cover(
            State(state.clone()),
            Path(b_pub.clone()),
            Query(PublicCoverQuery::default()),
        )
        .await;
        assert!(matches!(r_hidden, Err(AppError::NotFound)));

        let _ = std::fs::remove_dir_all(&state.config.data_dir);
    }

    async fn response_html(resp: Response) -> String {
        let bytes = axum::body::to_bytes(resp.into_body(), 1024 * 1024).await.unwrap();
        String::from_utf8(bytes.to_vec()).unwrap()
    }

    async fn insert_test_book(
        db: &SqlitePool,
        owner_id: i64,
        title: &str,
        authors: &[&str],
        description: Option<&str>,
        has_cover: bool,
    ) -> String {
        let id = new_id();
        let now = now_iso();
        let authors_json = serde_json::to_string(authors).unwrap();
        sqlx::query(
            "INSERT INTO books (id, title, authors, description, has_cover, cover_version, added_by, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)",
        )
        .bind(&id)
        .bind(title)
        .bind(authors_json)
        .bind(description)
        .bind(has_cover as i64)
        .bind(owner_id)
        .bind(&now)
        .bind(&now)
        .execute(db)
        .await
        .unwrap();
        id
    }

    #[tokio::test]
    async fn public_cover_does_not_leak_other_users_book_files() {
        let (state, u1, _u2) = test_state().await;
        std::fs::create_dir_all(state.config.covers_dir()).unwrap();
        let now = now_iso();

        // u1 has NO public profile and NO public wishlist; u2 (anna) still has public_profile=1.
        sqlx::query("UPDATE users SET public_profile = 0, public_wishlist = 0 WHERE id = ?")
            .bind(u1)
            .execute(&state.db)
            .await
            .unwrap();

        let b_u1_file = insert_test_book(&state.db, u1, "Geheimes E-Book", &["Autor"], None, true).await;
        std::fs::write(covers::cover_path(&state, &b_u1_file, true), b"\xff\xd8\xff\xd9").unwrap();
        sqlx::query(
            "INSERT INTO book_files (id, book_id, format, file_path, original_name, file_size, sha256, uploaded_at)
             VALUES (?, ?, 'epub', 'x.epub', 'x.epub', 100, 'abc', ?)",
        )
        .bind(new_id())
        .bind(&b_u1_file)
        .bind(&now)
        .execute(&state.db)
        .await
        .unwrap();

        let res = get_public_cover(
            State(state.clone()),
            Path(b_u1_file),
            Query(PublicCoverQuery::default()),
        )
        .await;
        assert!(matches!(res, Err(AppError::NotFound)));

        let _ = std::fs::remove_dir_all(&state.config.data_dir);
    }

    #[tokio::test]
    async fn public_book_page_renders_meta_with_cover_and_forwarded_origin() {
        let (state, u1, _u2) = test_state().await;
        let bid = insert_test_book(
            &state.db,
            u1,
            "Der Wüstenplanet",
            &["Frank Herbert"],
            Some("<p>Ein Klassiker über <b>Arrakis</b> &amp; Gewürz.</p><script>bad()</script>"),
            true,
        )
        .await;

        let mut headers = HeaderMap::new();
        headers.insert("x-forwarded-proto", "https".parse().unwrap());
        headers.insert(header::HOST, "bib.example.org".parse().unwrap());

        let resp = serve_public_book_page(
            State(state.clone()),
            Path(("moritz".into(), bid.clone())),
            headers,
        )
        .await;
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(
            resp.headers().get(header::CONTENT_TYPE).unwrap().to_str().unwrap(),
            "text/html; charset=utf-8"
        );
        assert_eq!(
            resp.headers().get(header::CACHE_CONTROL).unwrap().to_str().unwrap(),
            "no-cache"
        );

        let html = response_html(resp).await;
        assert!(html.contains("<title>Der Wüstenplanet · Frank Herbert · Moritz · Bibliothek</title>"));
        assert!(html.contains("<meta name=\"description\" content=\"Ein Klassiker über Arrakis &amp; Gewürz.\" />"));
        assert!(html.contains(&format!(
            "<link rel=\"canonical\" href=\"https://bib.example.org/u/moritz/book/{bid}\" />"
        )));
        assert!(html.contains("<meta property=\"og:type\" content=\"book\" />"));
        assert!(html.contains("<meta property=\"og:site_name\" content=\"Bibliothek\" />"));
        assert!(html.contains("<meta property=\"og:title\" content=\"Der Wüstenplanet · Frank Herbert\" />"));
        assert!(html.contains("<meta property=\"og:description\" content=\"Ein Klassiker über Arrakis &amp; Gewürz.\" />"));
        assert!(html.contains(&format!(
            "<meta property=\"og:url\" content=\"https://bib.example.org/u/moritz/book/{bid}\" />"
        )));
        assert!(html.contains(&format!(
            "<meta property=\"og:image\" content=\"https://bib.example.org/api/public/covers/{bid}?v=1&amp;size=full\" />"
        )));
        assert!(html.contains("<meta property=\"og:image:alt\" content=\"Cover von Der Wüstenplanet\" />"));
        assert!(html.contains("<meta name=\"twitter:card\" content=\"summary_large_image\" />"));
        assert!(html.contains("<meta name=\"robots\" content=\"noindex, nofollow\" />"));
        assert!(!html.contains("META_HEAD_START"));
        assert!(!html.contains("META_HEAD_END"));

        let _ = std::fs::remove_dir_all(&state.config.data_dir);
    }

    #[tokio::test]
    async fn public_book_page_cover_fallback_and_description_truncation() {
        let (state, u1, _u2) = test_state().await;
        let long_desc = "Wort ".repeat(60);
        let bid = insert_test_book(
            &state.db,
            u1,
            "Ohne Cover",
            &[],
            Some(&long_desc),
            false,
        )
        .await;

        let resp = serve_public_book_page(
            State(state.clone()),
            Path(("moritz".into(), bid.clone())),
            HeaderMap::new(),
        )
        .await;
        let html = response_html(resp).await;

        assert!(html.contains("<title>Ohne Cover · Moritz · Bibliothek</title>"));
        assert!(html.contains("<meta property=\"og:title\" content=\"Ohne Cover\" />"));
        assert!(html.contains("<meta property=\"og:image\" content=\"/icons/icon-512.png\" />"));
        assert!(html.contains(&format!("<link rel=\"canonical\" href=\"/u/moritz/book/{bid}\" />")));
        assert!(html.contains("<meta name=\"twitter:card\" content=\"summary\" />"));
        assert!(html.contains("...\" />"));

        // Book without description uses fallback sentence.
        let bid_nodesc = insert_test_book(&state.db, u1, "Kurz", &["A. Autor"], None, false).await;
        let resp2 = serve_public_book_page(
            State(state.clone()),
            Path(("moritz".into(), bid_nodesc)),
            HeaderMap::new(),
        )
        .await;
        let html2 = response_html(resp2).await;
        assert!(html2.contains(
            "<meta name=\"description\" content=\"Kurz von A. Autor in der öffentlichen Bibliothek von Moritz.\" />"
        ));

        let _ = std::fs::remove_dir_all(&state.config.data_dir);
    }

    #[tokio::test]
    async fn public_book_page_hides_private_unshared_and_cross_user_books() {
        let (state, u1, u2) = test_state().await;
        let now = now_iso();

        let b_priv = insert_test_book(
            &state.db,
            u1,
            "Geheimes Tagebuch",
            &["Privat Autor"],
            Some("Geheime Beschreibung"),
            true,
        )
        .await;
        sqlx::query(
            "INSERT INTO reading_states (user_id, book_id, status, is_private, updated_at)
             VALUES (?, ?, 'read', 1, ?)",
        )
        .bind(u1)
        .bind(&b_priv)
        .bind(&now)
        .execute(&state.db)
        .await
        .unwrap();

        let b_nonwish = insert_test_book(
            &state.db,
            u2,
            "Annas Bestandsbuch",
            &["Anna Autor"],
            Some("Nur im Bestand"),
            true,
        )
        .await;
        let b_wish = insert_test_book(
            &state.db,
            u2,
            "Annas Wunschbuch",
            &["Wunsch Autor"],
            Some("Auf Wunschliste"),
            false,
        )
        .await;
        let wl_u2 = shelves::ensure_default_wishlist(&state.db, u2).await.unwrap();
        sqlx::query("INSERT INTO shelf_books (shelf_id, book_id, added_at) VALUES (?, ?, ?)")
            .bind(&wl_u2)
            .bind(&b_wish)
            .bind(&now)
            .execute(&state.db)
            .await
            .unwrap();

        // Private book of u1 -> generic HTML, zero leak.
        let html_priv = response_html(
            serve_public_book_page(
                State(state.clone()),
                Path(("moritz".into(), b_priv.clone())),
                HeaderMap::new(),
            )
            .await,
        )
        .await;
        assert!(!html_priv.contains("Geheimes Tagebuch"));
        assert!(!html_priv.contains("Privat Autor"));
        assert!(!html_priv.contains("Geheime Beschreibung"));
        assert!(!html_priv.contains(&b_priv));
        assert!(!html_priv.contains("og:image"));
        assert!(html_priv.contains("<title>Bibliothek · E-Book-Archiv & Lesestatistik</title>"));

        // Cross-user access: u2's book under u1's URL -> generic HTML, zero leak.
        let html_cross = response_html(
            serve_public_book_page(
                State(state.clone()),
                Path(("moritz".into(), b_nonwish.clone())),
                HeaderMap::new(),
            )
            .await,
        )
        .await;
        assert!(!html_cross.contains("Annas Bestandsbuch"));
        assert!(!html_cross.contains(&b_nonwish));

        // u2 with only public_wishlist=1, public_profile=0: non-wishlist book is hidden, wishlist book is visible.
        sqlx::query("UPDATE users SET public_profile = 0, public_wishlist = 1 WHERE id = ?")
            .bind(u2)
            .execute(&state.db)
            .await
            .unwrap();
        let html_nonwish = response_html(
            serve_public_book_page(
                State(state.clone()),
                Path(("anna".into(), b_nonwish.clone())),
                HeaderMap::new(),
            )
            .await,
        )
        .await;
        assert!(!html_nonwish.contains("Annas Bestandsbuch"));
        assert!(!html_nonwish.contains(&b_nonwish));

        let html_wish = response_html(
            serve_public_book_page(
                State(state.clone()),
                Path(("anna".into(), b_wish.clone())),
                HeaderMap::new(),
            )
            .await,
        )
        .await;
        assert!(html_wish.contains("Annas Wunschbuch"));

        // Completely unshared user (public_profile=0, public_wishlist=0) -> wishlist book hidden too.
        sqlx::query("UPDATE users SET public_profile = 0, public_wishlist = 0 WHERE id = ?")
            .bind(u2)
            .execute(&state.db)
            .await
            .unwrap();
        let html_unshared = response_html(
            serve_public_book_page(
                State(state.clone()),
                Path(("anna".into(), b_wish.clone())),
                HeaderMap::new(),
            )
            .await,
        )
        .await;
        assert!(!html_unshared.contains("Annas Wunschbuch"));
        assert!(!html_unshared.contains(&b_wish));
        assert!(!html_unshared.contains("og:title"));

        let _ = std::fs::remove_dir_all(&state.config.data_dir);
    }

    #[tokio::test]
    async fn public_book_page_escapes_xss_and_rejects_malicious_host() {
        let (state, u1, _u2) = test_state().await;
        let bid = insert_test_book(
            &state.db,
            u1,
            "Test \"<script>alert(1)</script>\" & 'Mehr'",
            &["A\"<B>&'C'"],
            Some("Text mit \"Anführungszeichen\" & <img src=x onerror=alert(1)> 'Test'"),
            true,
        )
        .await;

        let mut headers = HeaderMap::new();
        headers.insert(header::HOST, "evil.com\" onmouseover=\"alert(1)".parse().unwrap());
        headers.insert("x-forwarded-proto", "https".parse().unwrap());

        let html = response_html(
            serve_public_book_page(
                State(state.clone()),
                Path(("moritz".into(), bid.clone())),
                headers,
            )
            .await,
        )
        .await;

        assert!(!html.contains("evil.com"));
        assert!(!html.contains("onmouseover"));
        assert!(!html.contains("<script>alert(1)</script>"));
        assert!(!html.contains("<img src=x"));
        assert!(html.contains("&lt;script&gt;alert(1)&lt;/script&gt;"));
        assert!(html.contains("&quot;"));
        assert!(html.contains("&#39;"));
        assert!(html.contains(&format!("<link rel=\"canonical\" href=\"/u/moritz/book/{bid}\" />")));
        assert!(html.contains(&format!(
            "<meta property=\"og:image\" content=\"/api/public/covers/{bid}?v=1&amp;size=full\" />"
        )));

        let _ = std::fs::remove_dir_all(&state.config.data_dir);
    }

    #[test]
    fn derive_origin_ignores_spoofed_x_forwarded_host_when_host_present() {
        let mut headers = HeaderMap::new();
        headers.insert(header::HOST, "bib.example.org".parse().unwrap());
        headers.insert("x-forwarded-host", "evil.attacker.invalid".parse().unwrap());
        headers.insert("x-forwarded-proto", "https".parse().unwrap());

        assert_eq!(derive_origin(&headers).as_deref(), Some("https://bib.example.org"));

        // Falls back to X-Forwarded-Host only when Host is absent.
        let mut no_host = HeaderMap::new();
        no_host.insert("x-forwarded-host", "fallback.example.org".parse().unwrap());
        no_host.insert("x-forwarded-proto", "https".parse().unwrap());
        assert_eq!(derive_origin(&no_host).as_deref(), Some("https://fallback.example.org"));
    }

    #[tokio::test]
    async fn reserve_wishlist_book_is_rate_limited() {
        let (state, u1, _u2) = test_state().await;
        let peer = ConnectInfo("127.0.0.50:9000".parse().unwrap());
        let wl_id = shelves::ensure_default_wishlist(&state.db, u1).await.unwrap();
        let now = now_iso();

        for i in 0..15 {
            let bid = insert_test_book(&state.db, u1, &format!("Wunsch {i}"), &["Autor"], None, false).await;
            sqlx::query("INSERT INTO shelf_books (shelf_id, book_id, added_at) VALUES (?, ?, ?)")
                .bind(&wl_id)
                .bind(&bid)
                .bind(&now)
                .execute(&state.db)
                .await
                .unwrap();

            let (status, _) = reserve_wishlist_book(
                State(state.clone()),
                peer,
                HeaderMap::new(),
                Path(("moritz".into(), bid)),
                Json(ReserveWishlistInput::default()),
            )
            .await
            .unwrap();
            assert_eq!(status, StatusCode::CREATED);
        }

        // 16th reservation from same IP must be rate-limited.
        let extra_bid = insert_test_book(&state.db, u1, "Wunsch 16", &["Autor"], None, false).await;
        sqlx::query("INSERT INTO shelf_books (shelf_id, book_id, added_at) VALUES (?, ?, ?)")
            .bind(&wl_id)
            .bind(&extra_bid)
            .bind(&now)
            .execute(&state.db)
            .await
            .unwrap();

        let err = reserve_wishlist_book(
            State(state.clone()),
            peer,
            HeaderMap::new(),
            Path(("moritz".into(), extra_bid)),
            Json(ReserveWishlistInput::default()),
        )
        .await;
        assert!(matches!(err, Err(AppError::BadRequest(_))));

        let _ = std::fs::remove_dir_all(&state.config.data_dir);
    }

    #[tokio::test]
    async fn list_public_users_and_book_detail_match_catalog_counts_and_series() {
        let (state, u1, u2) = test_state().await;
        let now = now_iso();
        let wl_u1 = shelves::ensure_default_wishlist(&state.db, u1).await.unwrap();
        sqlx::query("UPDATE users SET public_reading = 1 WHERE id = ?")
            .bind(u1)
            .execute(&state.db)
            .await
            .unwrap();

        // u1: 1 reading + physical, 1 library series volume, 1 wishlist series volume (reserved), 1 private book.
        let b1 = insert_test_book(&state.db, u1, "Band 1", &["Autor"], Some("Desc 1"), true).await;
        let b2 = insert_test_book(&state.db, u1, "Band 2", &["Autor"], Some("Desc 2"), false).await;
        let b3 = insert_test_book(&state.db, u1, "Band 3 Wunsch", &["Autor"], None, false).await;
        let b_priv = insert_test_book(&state.db, u1, "Geheim", &["Autor"], None, false).await;

        for (id, idx) in [(&b1, 1.0), (&b2, 2.0), (&b3, 3.0)] {
            sqlx::query("UPDATE books SET series = 'TestSaga', series_index = ? WHERE id = ?")
                .bind(idx)
                .bind(id)
                .execute(&state.db)
                .await
                .unwrap();
        }
        sqlx::query(
            "INSERT INTO reading_states (user_id, book_id, status, ownership, updated_at)
             VALUES (?, ?, 'reading', 'physical', ?),
                    (?, ?, 'read', 'digital', ?),
                    (?, ?, 'read', 'physical', ?)",
        )
        .bind(u1).bind(&b1).bind(&now)
        .bind(u1).bind(&b2).bind(&now)
        .bind(u1).bind(&b_priv).bind(&now)
        .execute(&state.db)
        .await
        .unwrap();
        sqlx::query("UPDATE reading_states SET is_private = 1 WHERE user_id = ? AND book_id = ?")
            .bind(u1)
            .bind(&b_priv)
            .execute(&state.db)
            .await
            .unwrap();
        sqlx::query("INSERT INTO shelf_books (shelf_id, book_id, added_at) VALUES (?, ?, ?)")
            .bind(&wl_u1)
            .bind(&b3)
            .bind(&now)
            .execute(&state.db)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO wishlist_reservations (id, owner_user_id, book_id, reserved_by_name, cancel_token, created_at)
             VALUES ('res1', ?, ?, 'Gast', 'tok1', ?)",
        )
        .bind(u1)
        .bind(&b3)
        .bind(&now)
        .execute(&state.db)
        .await
        .unwrap();

        // u2 has only accept_suggestions = 1, profile & wishlist off.
        sqlx::query("UPDATE users SET public_profile = 0, public_wishlist = 0, accept_suggestions = 1 WHERE id = ?")
            .bind(u2)
            .execute(&state.db)
            .await
            .unwrap();
        let _u2_book = insert_test_book(&state.db, u2, "Annas Buch", &["Anna"], None, false).await;

        let Json(users) = list_public_users(State(state.clone())).await.unwrap();
        let m = users.iter().find(|u| u.username == "moritz").unwrap();
        assert_eq!(m.reading_count, 1);
        assert_eq!(m.library_count, 2);
        assert_eq!(m.wishlist_count, 1);

        let a = users.iter().find(|u| u.username == "anna").unwrap();
        assert_eq!(a.reading_count, 0);
        assert_eq!(a.library_count, 0);
        assert_eq!(a.wishlist_count, 0);

        let detail = load_public_book_detail(&state.db, "moritz", &b1).await.unwrap();
        assert_eq!(detail.user.reading_count, 1);
        assert_eq!(detail.user.library_count, 2);
        assert_eq!(detail.user.wishlist_count, 1);
        assert_eq!(detail.series_books.len(), 2);
        assert_eq!(detail.series_books[0].id, b2);
        assert_eq!(detail.series_books[1].id, b3);
        assert!(detail.series_books[1].wishlist_reserved);

        let _ = std::fs::remove_dir_all(&state.config.data_dir);
    }

    async fn cover_visible(state: &AppState, book_id: &str) -> bool {
        get_public_cover(
            State(state.clone()),
            Path(book_id.to_string()),
            Query(PublicCoverQuery::default()),
        )
        .await
        .is_ok()
    }

    #[tokio::test]
    async fn public_reading_defaults_to_off_for_new_users() {
        let (state, u1, _u2) = test_state().await;
        let v: i64 = sqlx::query_scalar("SELECT public_reading FROM users WHERE id = ?")
            .bind(u1)
            .fetch_one(&state.db)
            .await
            .unwrap();
        assert_eq!(v, 0);
        let _ = std::fs::remove_dir_all(&state.config.data_dir);
    }

    /// Datenschutz-Matrix: Bestand (public_profile) und "Aktuell am Lesen" (public_reading)
    /// sind getrennt. Wunschliste und Vorschläge sind aus, damit nur die beiden Schalter wirken.
    /// Bücher: ein lesendes (Bestand), ein gelesenes Regalbuch (Bestand), ein privates lesendes.
    #[tokio::test]
    async fn public_reading_matrix_controls_list_detail_cover_and_reading_status() {
        for (profile, reading) in [(true, true), (true, false), (false, true), (false, false)] {
            let (state, u1, _u2) = test_state().await;
            std::fs::create_dir_all(state.config.covers_dir()).unwrap();
            sqlx::query(
                "UPDATE users SET public_profile = ?, public_reading = ?, public_wishlist = 0, accept_suggestions = 0 WHERE id = ?",
            )
            .bind(profile)
            .bind(reading)
            .bind(u1)
            .execute(&state.db)
            .await
            .unwrap();

            let lesebuch = insert_test_book(&state.db, u1, "Lesebuch", &["Autor"], Some("Lesetext"), true).await;
            let regal = insert_test_book(&state.db, u1, "Regalbuch", &["Autor"], None, true).await;
            let geheim = insert_test_book(&state.db, u1, "Geheimlesen", &["Autor"], None, true).await;
            for id in [&lesebuch, &regal, &geheim] {
                std::fs::write(covers::cover_path(&state, id, true), b"\xff\xd8\xff\xd9").unwrap();
            }
            for (id, idx) in [(&lesebuch, 1.0), (&regal, 2.0), (&geheim, 3.0)] {
                sqlx::query("UPDATE books SET series = 'Saga', series_index = ?, page_count = 100 WHERE id = ?")
                    .bind(idx)
                    .bind(id)
                    .execute(&state.db)
                    .await
                    .unwrap();
            }
            let now = now_iso();
            sqlx::query(
                "INSERT INTO reading_states (user_id, book_id, status, ownership, current_page, is_private, updated_at)
                 VALUES (?, ?, 'reading', 'physical', 50, 0, ?),
                        (?, ?, 'read', 'physical', NULL, 0, ?),
                        (?, ?, 'reading', 'physical', 20, 1, ?)",
            )
            .bind(u1)
            .bind(&lesebuch)
            .bind(&now)
            .bind(u1)
            .bind(&regal)
            .bind(&now)
            .bind(u1)
            .bind(&geheim)
            .bind(&now)
            .execute(&state.db)
            .await
            .unwrap();

            let any_scope = profile || reading;
            let ctx = format!("profile={profile} reading={reading}");

            // Liste der Nutzer: nur sichtbar, wenn ein Bereich offen ist.
            let Json(users) = list_public_users(State(state.clone())).await.unwrap();
            let listed = users.iter().find(|u| u.username == "moritz");
            assert_eq!(listed.is_some(), any_scope, "{ctx}: listing");
            if let Some(m) = listed {
                assert_eq!(m.public_profile, profile, "{ctx}");
                assert_eq!(m.public_reading, reading, "{ctx}");
                assert_eq!(m.reading_count, usize::from(reading), "{ctx}: reading_count");
                assert_eq!(m.library_count, if profile { 2 } else { 0 }, "{ctx}: library_count");
            }

            // Bibliotheksseite.
            let lib = get_public_library(State(state.clone()), Path("moritz".to_string())).await;
            if !any_scope {
                assert!(matches!(lib, Err(AppError::NotFound)), "{ctx}: library must be 404");
            } else {
                let Json(resp) = lib.unwrap();
                let json = serde_json::to_string(&resp).unwrap();
                assert!(!json.contains("Geheimlesen"), "{ctx}: private book leaked");
                let cur: Vec<&str> = resp.currently_reading.iter().map(|b| b.id.as_str()).collect();
                assert_eq!(cur, if reading { vec![lesebuch.as_str()] } else { vec![] }, "{ctx}: reading section");
                let lib_ids: Vec<&str> = resp.library.iter().map(|b| b.id.as_str()).collect();
                if profile {
                    assert_eq!(lib_ids.len(), 2, "{ctx}: library section");
                    assert!(lib_ids.contains(&lesebuch.as_str()) && lib_ids.contains(&regal.as_str()), "{ctx}");
                } else {
                    assert!(lib_ids.is_empty(), "{ctx}: library must be empty without public_profile");
                }
                if reading {
                    let r = resp.currently_reading.first().unwrap();
                    assert_eq!(r.status, "reading", "{ctx}");
                    assert_eq!(r.progress_pct, Some(50), "{ctx}");
                } else {
                    // Status-Leck: kein "reading" und kein Fortschritt, auch nicht im Bestand.
                    assert!(!json.contains("\"reading\""), "{ctx}: reading status leaked: {json}");
                    assert!(!json.contains("\"progress_pct\":50"), "{ctx}: progress leaked");
                    if let Some(b) = resp.library.iter().find(|b| b.id == lesebuch) {
                        assert_eq!(b.status, MASKED_READING_STATUS, "{ctx}");
                        assert_eq!(b.current_page, None, "{ctx}");
                        assert_eq!(b.progress_pct, None, "{ctx}");
                    }
                }
            }

            // Detailseiten.
            let lesebuch_detail = load_public_book_detail(&state.db, "moritz", &lesebuch).await;
            assert_eq!(lesebuch_detail.is_ok(), any_scope, "{ctx}: detail of reading book");
            if let Ok(d) = lesebuch_detail {
                if reading {
                    assert_eq!(d.status, "reading", "{ctx}");
                    assert_eq!(d.progress_pct, Some(50), "{ctx}");
                } else {
                    assert_eq!(d.status, MASKED_READING_STATUS, "{ctx}: detail status");
                    assert_eq!(d.progress_pct, None, "{ctx}: detail progress");
                    assert_eq!(d.current_page, None, "{ctx}: detail page");
                }
                let rel: Vec<&str> = d.series_books.iter().map(|b| b.id.as_str()).collect();
                assert_eq!(rel, if profile { vec![regal.as_str()] } else { vec![] }, "{ctx}: series");
                assert!(!rel.contains(&geheim.as_str()), "{ctx}: private series member leaked");
            }
            let regal_detail = load_public_book_detail(&state.db, "moritz", &regal).await;
            assert_eq!(regal_detail.is_ok(), profile, "{ctx}: detail of shelf book");
            assert!(load_public_book_detail(&state.db, "moritz", &geheim).await.is_err(), "{ctx}: private detail");

            // Cover.
            assert_eq!(cover_visible(&state, &lesebuch).await, any_scope, "{ctx}: cover of reading book");
            assert_eq!(cover_visible(&state, &regal).await, profile, "{ctx}: cover of shelf book");
            assert!(!cover_visible(&state, &geheim).await, "{ctx}: private cover");

            let _ = std::fs::remove_dir_all(&state.config.data_dir);
        }
    }

    /// Ein gelesenes Wunschlistenbuch darf bei öffentlichem Bestand nicht auftauchen,
    /// sonst verriete allein seine Sichtbarkeit den verborgenen Lesestatus.
    #[tokio::test]
    async fn wishlist_book_in_reading_is_not_revealed_by_public_profile() {
        let (state, u1, _u2) = test_state().await;
        std::fs::create_dir_all(state.config.covers_dir()).unwrap();
        let wl = shelves::ensure_default_wishlist(&state.db, u1).await.unwrap();
        let book = insert_test_book(&state.db, u1, "Geliehen", &["Autor"], None, true).await;
        std::fs::write(covers::cover_path(&state, &book, true), b"\xff\xd8\xff\xd9").unwrap();
        sqlx::query("INSERT INTO shelf_books (shelf_id, book_id) VALUES (?, ?)")
            .bind(&wl).bind(&book).execute(&state.db).await.unwrap();
        sqlx::query(
            "INSERT INTO reading_states (user_id, book_id, status, ownership, is_private, updated_at)
             VALUES (?, ?, 'reading', 'none', 0, ?)",
        )
        .bind(u1).bind(&book).bind(now_iso()).execute(&state.db).await.unwrap();

        for reading in [false, true] {
            sqlx::query("UPDATE users SET public_profile = 1, public_reading = ?, public_wishlist = 0 WHERE id = ?")
                .bind(reading).bind(u1).execute(&state.db).await.unwrap();
            assert_eq!(load_public_book_detail(&state.db, "moritz", &book).await.is_ok(), reading);
            assert_eq!(cover_visible(&state, &book).await, reading);
        }
        let _ = std::fs::remove_dir_all(&state.config.data_dir);
    }
}
