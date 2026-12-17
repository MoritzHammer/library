use axum::{
    body::Body,
    extract::{Path, Query, State},
    http::{header, StatusCode},
    response::Response,
};
use serde::Deserialize;

use crate::{
    covers,
    error::{AppError, AppResult},
    state::AppState,
};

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
