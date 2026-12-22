//! HTTP-Handler: Liste, Wiederherstellen, endgültig löschen. Jeder sieht nur den eigenen Papierkorb.

use axum::{
    extract::{Extension, Path, State},
    http::StatusCode,
    Json,
};
use serde::Serialize;
use serde_json::json;

use super::{files, restore, KEEP_DAYS};
use crate::{
    audit,
    auth::CurrentUser,
    error::{AppError, AppResult},
    state::AppState,
};

#[derive(sqlx::FromRow)]
struct ItemRow {
    id: String,
    kind: String,
    book_id: String,
    title: String,
    authors: String,
    keep_title: Option<String>,
    file_count: i64,
    file_size: i64,
    deleted_at: String,
}

#[derive(Serialize)]
pub struct TrashItem {
    pub id: String,
    pub kind: String,
    pub book_id: String,
    pub title: String,
    pub authors: Vec<String>,
    pub keep_title: Option<String>,
    pub file_count: i64,
    pub file_size: i64,
    pub deleted_at: String,
    pub days_left: i64,
}

fn days_left(deleted_at: &str) -> i64 {
    let age = chrono::DateTime::parse_from_rfc3339(deleted_at)
        .map(|d| (chrono::Utc::now() - d.with_timezone(&chrono::Utc)).num_days())
        .unwrap_or(0);
    (KEEP_DAYS - age).max(0)
}

pub async fn list_handler(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
) -> AppResult<Json<Vec<TrashItem>>> {
    let rows: Vec<ItemRow> = sqlx::query_as(
        "SELECT id, kind, book_id, title, authors, keep_title, file_count, file_size, deleted_at
         FROM book_trash WHERE user_id = ? ORDER BY deleted_at DESC, rowid DESC",
    )
    .bind(user.id)
    .fetch_all(&state.db)
    .await?;
    Ok(Json(
        rows.into_iter()
            .map(|r| TrashItem {
                days_left: days_left(&r.deleted_at),
                authors: crate::books::parse_authors(&r.authors),
                id: r.id,
                kind: r.kind,
                book_id: r.book_id,
                title: r.title,
                keep_title: r.keep_title,
                file_count: r.file_count,
                file_size: r.file_size,
                deleted_at: r.deleted_at,
            })
            .collect(),
    ))
}

async fn restore_entry(state: &AppState, user: &CurrentUser, id: &str) -> AppResult<Json<serde_json::Value>> {
    let (book_id, title) = restore::run(state, user.id, id).await?;
    audit::record(&state.db, user, audit::BOOK_RESTORE, &book_id, Some(&title), None).await;
    Ok(Json(json!({ "book_id": book_id, "title": title })))
}

pub async fn restore_handler(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(id): Path<String>,
) -> AppResult<Json<serde_json::Value>> {
    restore_entry(&state, &user, &id).await
}

/// Für „Rückgängig“ direkt nach dem Löschen: jüngster Eintrag zu einer Buch-ID.
pub async fn restore_book_handler(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(book_id): Path<String>,
) -> AppResult<Json<serde_json::Value>> {
    let id: Option<String> = sqlx::query_scalar(
        "SELECT id FROM book_trash WHERE book_id = ? AND user_id = ? ORDER BY deleted_at DESC, rowid DESC LIMIT 1",
    )
    .bind(&book_id)
    .bind(user.id)
    .fetch_optional(&state.db)
    .await?;
    restore_entry(&state, &user, &id.ok_or(AppError::NotFound)?).await
}

async fn purge(state: &AppState, user: &CurrentUser, id: Option<&str>) -> AppResult<usize> {
    let rows: Vec<(String, String, String)> = sqlx::query_as(
        "DELETE FROM book_trash WHERE user_id = ?1 AND (?2 IS NULL OR id = ?2) RETURNING id, book_id, title",
    )
    .bind(user.id)
    .bind(id)
    .fetch_all(&state.db)
    .await?;
    for (id, book_id, title) in &rows {
        files::remove(state, id).await;
        audit::record(&state.db, user, audit::BOOK_PURGE, book_id, Some(title), None).await;
    }
    Ok(rows.len())
}

pub async fn purge_handler(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(id): Path<String>,
) -> AppResult<StatusCode> {
    if purge(&state, &user, Some(&id)).await? == 0 {
        return Err(AppError::NotFound);
    }
    Ok(StatusCode::NO_CONTENT)
}

pub async fn empty_handler(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
) -> AppResult<Json<serde_json::Value>> {
    let removed = purge(&state, &user, None).await?;
    Ok(Json(json!({ "removed": removed })))
}
