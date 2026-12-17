use axum::{
    extract::{Path, State},
    Json,
};
use serde::Serialize;
use sqlx::{FromRow, SqlitePool};

use crate::{
    books::{self, BookSummary},
    error::{AppError, AppResult},
    shelves,
    state::AppState,
};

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
pub(super) struct UserRow {
    pub(super) id: i64,
    pub(super) username: String,
    pub(super) display_name: Option<String>,
    pub(super) public_profile: bool,
    pub(super) public_reading: bool,
    pub(super) public_wishlist: bool,
    pub(super) accept_suggestions: bool,
}

const LIST_SEP: &str = "\u{1f}";

#[derive(FromRow)]
pub(super) struct PublicUserAggregateRow {
    pub(super) id: i64,
    username: String,
    display_name: Option<String>,
    pub(super) public_profile: bool,
    pub(super) public_reading: bool,
    pub(super) public_wishlist: bool,
    accept_suggestions: bool,
    reading_count: i64,
    library_count: i64,
    wishlist_count: i64,
}

impl PublicUserAggregateRow {
    pub(super) fn into_summary(self) -> PublicUserSummary {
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

pub(super) const PUBLIC_USER_SUMMARY_SELECT: &str = "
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
pub(super) struct PublicBookQueryRow {
    id: String,
    title: String,
    subtitle: Option<String>,
    authors: String,
    pub(super) description: Option<String>,
    pub(super) publisher: Option<String>,
    pub(super) language: Option<String>,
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
    pub(super) on_wishlist: bool,
    ownership: Option<String>,
    pub(super) status: Option<String>,
    rating: Option<i64>,
    wishlist_rank: Option<i64>,
    pub(super) wishlist_reserved: bool,
    has_cover: bool,
    cover_version: i64,
}

pub(super) const PUBLIC_BOOK_SELECT: &str = "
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
    pub(super) fn effective_ownership(&self) -> String {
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

    pub(super) fn into_public_book(self, ownership: String, wishlist_reserved: bool) -> PublicBook {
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
pub(super) const MASKED_READING_STATUS: &str = "unread";

/// Entfernt Lesestatus und Fortschritt eines lesenden Buches aus der öffentlichen Antwort.
pub(super) fn mask_reading(mut book: PublicBook) -> PublicBook {
    if book.status == "reading" {
        book.status = MASKED_READING_STATUS.into();
        book.current_page = None;
        book.progress_pct = None;
    }
    book
}

/// Wendet `mask_reading` auf alle Bücher an, wenn "Aktuell am Lesen" nicht öffentlich ist.
pub(super) fn mask_reading_all(books: Vec<PublicBook>, reading_public: bool) -> Vec<PublicBook> {
    if reading_public {
        books
    } else {
        books.into_iter().map(mask_reading).collect()
    }
}

/// Sichtbarkeit eines Buches für die öffentliche Ansicht. Bestand, Wunschliste und
/// "Aktuell am Lesen" sind getrennt einstellbar; ein Buch ist sichtbar, wenn einer der
/// Bereiche es zeigt. Private Bücher werden vorher ausgeschlossen.
pub(super) fn book_visible(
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
pub(super) async fn partition_user_catalog(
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
    let rows: Vec<PublicUserAggregateRow> = sqlx::query_as(sqlx::AssertSqlSafe(sql.as_str())).fetch_all(&state.db).await?;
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
