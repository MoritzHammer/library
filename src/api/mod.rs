//! REST API routes.

mod books;
mod extra;
mod search;
mod stats;

use axum::{
    extract::{DefaultBodyLimit, Extension, State},
    middleware,
    routing::{delete, get, post, put},
    Json, Router,
};
use serde_json::{json, Value};

use crate::{
    auth::{require_user, CurrentUser},
    config::AuthMode,
    state::AppState,
};

pub fn router(state: AppState) -> Router<AppState> {
    let max_body = state.config.max_upload_bytes;

    let protected = Router::new()
        .route("/me", get(me))
        .route("/books", get(books::list).post(books::create))
        .route("/books/bulk", post(books::bulk_action))
        .route("/books/upload", post(books::upload_many).layer(DefaultBodyLimit::max(max_body)))
        .route("/books/{id}", get(books::get_one).put(books::update).delete(books::delete_one))
        .route("/books/{id}/reading", put(books::update_reading))
        .route("/books/{id}/shelves", put(extra::set_book_shelves))
        .route("/books/{id}/files", post(books::upload_for_book).layer(DefaultBodyLimit::max(max_body)))
        .route("/books/{id}/files/{file_id}/download", get(books::download_file))
        .route("/books/{id}/files/{file_id}/toc", get(extra::reader_toc))
        .route("/books/{id}/files/{file_id}/chapter/{idx}", get(extra::reader_chapter))
        .route("/books/{id}/files/{file_id}/asset/{*asset_path}", get(extra::reader_asset))
        .route("/books/{id}/files/{file_id}", delete(books::delete_file))
        .route(
            "/books/{id}/cover",
            get(books::get_cover)
                .post(books::set_cover)
                .delete(books::delete_cover)
                .layer(DefaultBodyLimit::max(crate::covers::MAX_COVER_BYTES + 1024 * 1024)),
        )
        .route("/shelves", get(extra::list_shelves).post(extra::create_shelf))
        .route("/shelves/{id}", delete(extra::delete_shelf))
        .route("/goals/{year}", put(extra::put_goal))
        .route("/stats", get(stats::get_stats))
        .route("/export/csv", get(extra::export_csv))
        .route("/export/bookbuddy.csv", get(extra::export_bookbuddy_csv))
        .route("/export/json", get(extra::export_json))
        .route(
            "/import/csv",
            post(extra::import_csv).layer(DefaultBodyLimit::max(25 * 1024 * 1024)),
        )
        .route(
            "/import/goodreads",
            post(extra::import_csv).layer(DefaultBodyLimit::max(25 * 1024 * 1024)),
        )
        .route("/inbox/scan", post(extra::scan_inbox))
        .route("/search/metadata", get(search::metadata))
        .route("/search/isbn/{isbn}", get(search::isbn))
        .route("/search/covers", get(search::covers))
        .route("/covers/proxy", get(search::cover_proxy))
        .route("/search/annas", get(search::annas))
        .route("/search/annas/import", post(search::annas_import))
        .route("/search/gutenberg", get(search::gutenberg))
        .route("/search/gutenberg/import", post(search::gutenberg_import))
        .route("/authors/{name}", get(search::author_info))
        .route_layer(middleware::from_fn_with_state(state.clone(), require_user));

    Router::new().route("/health", get(health)).merge(protected)
}

async fn health(State(state): State<AppState>) -> Json<Value> {
    let db_ok = sqlx::query_scalar::<_, i64>("SELECT 1").fetch_one(&state.db).await.is_ok();
    Json(json!({
        "status": if db_ok { "ok" } else { "degraded" },
        "version": env!("CARGO_PKG_VERSION"),
    }))
}

async fn me(State(state): State<AppState>, Extension(user): Extension<CurrentUser>) -> Json<Value> {
    Json(json!({
        "username": user.username,
        "display_name": user.display_name,
        "auth_mode": match state.config.auth_mode {
            AuthMode::Authelia => "authelia",
            AuthMode::None => "none",
        },
        "features": {
            "annas_search": state.config.annas_base_url.is_some(),
            "annas_download": state.config.annas_base_url.is_some() && state.config.annas_secret_key.is_some(),
            "google_api_key": state.config.google_api_key.is_some(),
            "hardcover": state.config.hardcover_api_key.is_some(),
            "opds_token": state.config.opds_token.is_some(),
            "koreader_sync": state.config.koreader_sync_key.is_some() || state.config.opds_token.is_some(),
            "inbox_watch": state.config.ingest_interval_secs > 0,
        }
    }))
}
