use axum::{
    extract::{Path, State},
    Json,
};
use serde::Serialize;
use sqlx::SqlitePool;

use crate::{
    books::{self},
    error::{AppError, AppResult},
    state::AppState,
};

use super::*;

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
    let agg: PublicUserAggregateRow = sqlx::query_as(sqlx::AssertSqlSafe(user_sql.as_str()))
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
    let row: PublicBookQueryRow = sqlx::query_as(sqlx::AssertSqlSafe(book_sql.as_str()))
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
        let rel_rows: Vec<PublicBookQueryRow> = sqlx::query_as(sqlx::AssertSqlSafe(series_sql.as_str()))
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
