//! HTTP-Handler der Volltextsuche (`/api/search/fulltext*`).

use axum::{
    extract::{Query, State},
    http::StatusCode,
    Extension, Json,
};
use serde::Deserialize;
use serde_json::{json, Value};

use super::{query, search::search_books, SETTING_KEY};
use crate::{
    auth::CurrentUser,
    error::{AppError, AppResult},
    jobs::set_setting,
    state::AppState,
};

#[derive(Debug, Deserialize)]
pub struct SearchParams {
    pub q: Option<String>,
    pub limit: Option<usize>,
    pub offset: Option<usize>,
}

/// `GET /api/search/fulltext?q=&limit=&offset=`
pub async fn search(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Query(params): Query<SearchParams>,
) -> AppResult<Json<Value>> {
    if !super::is_enabled(&state.db).await {
        return Ok(Json(json!({ "state": "disabled", "books": [], "total_books": 0, "has_more": false })));
    }
    let Some(pool) = state.fulltext.pool().await else {
        return Ok(Json(json!({ "state": "unavailable", "books": [], "total_books": 0, "has_more": false })));
    };
    let raw = params.q.unwrap_or_default();
    let parsed = query::parse(&raw).ok_or_else(|| AppError::bad("Bitte mindestens 3 Zeichen eingeben."))?;
    let page = search_books(
        &state,
        &pool,
        user.id,
        &parsed,
        params.limit.unwrap_or(10),
        params.offset.unwrap_or(0),
    )
    .await?;
    Ok(Json(json!({
        "state": "ready",
        "indexing": state.fulltext.is_running(),
        "query": raw.trim(),
        "total_books": page.total_books,
        "offset": page.offset,
        "limit": page.limit,
        "has_more": page.has_more,
        "books": page.books,
    })))
}

fn require_admin(state: &AppState, user: &CurrentUser) -> AppResult<()> {
    if !state.config.is_admin(&user.username) {
        return Err(AppError::Forbidden("Nur für den Admin erlaubt.".into()));
    }
    Ok(())
}

/// Status für den Admin (Einstellungen).
pub async fn status_json(state: &AppState) -> AppResult<Value> {
    let enabled = super::is_enabled(&state.db).await;
    let total_books: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM books").fetch_one(&state.db).await?;
    let (indexed, failed, too_large) = match state.fulltext.pool().await {
        Some(pool) => {
            let indexed = super::captured_books(&state.fulltext).await;
            let failed: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sources WHERE status = 'error'")
                .fetch_one(&pool)
                .await
                .unwrap_or(0);
            let too_large: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sources WHERE status = 'too_large'")
                .fetch_one(&pool)
                .await
                .unwrap_or(0);
            (indexed, failed, too_large)
        }
        None => (0, 0, 0),
    };
    Ok(json!({
        "enabled": enabled,
        "indexed_books": indexed,
        "total_books": total_books,
        "index_bytes": state.fulltext.index_bytes(),
        "running": state.fulltext.is_running(),
        "failed_files": failed,
        "too_large_files": too_large,
    }))
}

/// `GET /api/search/fulltext/status` (nur Admin)
pub async fn get_status(State(state): State<AppState>, Extension(user): Extension<CurrentUser>) -> AppResult<Json<Value>> {
    require_admin(&state, &user)?;
    Ok(Json(status_json(&state).await?))
}

#[derive(Debug, Deserialize)]
pub struct EnabledBody {
    pub enabled: bool,
}

/// `PUT /api/search/fulltext/enabled` (nur Admin). Ausschalten löscht den Index.
pub async fn put_enabled(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Json(body): Json<EnabledBody>,
) -> AppResult<Json<Value>> {
    require_admin(&state, &user)?;
    set_setting(&state.db, SETTING_KEY, if body.enabled { "1" } else { "0" }).await?;
    if body.enabled {
        state.fulltext.enable().await.map_err(AppError::Internal)?;
        let bg = state.clone();
        tokio::spawn(async move {
            let _ = bg.fulltext.sync(&bg.db, &bg.config.books_dir()).await;
        });
    } else {
        state.fulltext.disable().await;
    }
    Ok(Json(status_json(&state).await?))
}

/// `POST /api/search/fulltext/rebuild` (nur Admin). Baut den Index im Hintergrund neu auf.
pub async fn post_rebuild(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
) -> AppResult<(StatusCode, Json<Value>)> {
    require_admin(&state, &user)?;
    if !super::is_enabled(&state.db).await {
        return Err(AppError::bad("Die Suche ist ausgeschaltet."));
    }
    let bg = state.clone();
    tokio::spawn(async move {
        if let Err(e) = bg.fulltext.rebuild().await {
            tracing::warn!(error = %e, "Volltextindex: Neuaufbau fehlgeschlagen");
            return;
        }
        let _ = bg.fulltext.sync(&bg.db, &bg.config.books_dir()).await;
    });
    Ok((StatusCode::ACCEPTED, Json(status_json(&state).await?)))
}
