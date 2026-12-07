//! REST API routes.

mod books;
mod extra;
mod search;
mod stats;

use axum::{
    extract::{DefaultBodyLimit, Extension, State},
    middleware,
    routing::{delete, get, patch, post, put},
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
        .route("/me/settings", put(crate::public::update_my_settings))
        .route("/me/sync-token/rotate", post(extra::rotate_sync_token))
        .route("/activity", get(extra::get_activity).post(extra::log_activity))
        .route("/activity/{id}", delete(extra::delete_activity))
        .route("/devices", get(crate::delivery::list_devices).post(crate::delivery::create_device))
        .route("/devices/{id}", delete(crate::delivery::delete_device))
        .route("/devices/{id}/send-book", post(crate::delivery::send_library_book))
        .route(
            "/devices/{id}/upload",
            post(crate::delivery::upload_standalone_book).layer(DefaultBodyLimit::max(max_body)),
        )
        .route("/devices/{id}/items/{item_id}", delete(crate::delivery::delete_queue_item))
        .route("/devices/{id}/koplugin.zip", get(crate::delivery::download_koplugin_zip))
        .route(
            "/devices/requests/{id}",
            patch(crate::delivery::update_request).delete(crate::delivery::delete_request),
        )
        .route("/wishlist/reservations", delete(crate::public::clear_my_wishlist_reservations))
        .route("/suggestions", get(crate::public::list_my_suggestions))
        .route("/suggestions/{id}/accept", post(crate::public::accept_suggestion))
        .route("/suggestions/{id}/dismiss", post(crate::public::dismiss_suggestion))
        .route("/suggestions/{id}", delete(crate::public::delete_suggestion))
        .route("/books", get(books::list).post(books::create))
        .route("/books/bulk", post(books::bulk_action))
        .route("/books/upload", post(books::upload_many).layer(DefaultBodyLimit::max(max_body)))
        .route("/books/{id}", get(books::get_one).put(books::update).delete(books::delete_one))
        .route("/books/{id}/enrichment", get(search::book_enrichment))
        .route("/books/{id}/sync-history", get(extra::book_sync_history))
        .route("/books/{id}/reading", put(books::update_reading))
        .route("/score", get(search::book_score))
        .route("/books/{id}/due.ics", get(extra::download_due_ics))
        .route("/books/{id}/sessions", post(extra::create_session))
        .route("/books/{id}/sessions/{session_id}", delete(extra::delete_session))
        .route("/books/{id}/reread", post(extra::start_reread))
        .route("/books/{id}/quotes", post(extra::create_quote))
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
        .route("/quotes", get(extra::list_quotes))
        .route("/quotes/{id}", patch(extra::update_quote).delete(extra::delete_quote))
        .route(
            "/quotes/import-clippings",
            post(extra::import_clippings).layer(DefaultBodyLimit::max(15 * 1024 * 1024)),
        )
        .route("/feeds", get(extra::list_feeds).post(extra::add_feed))
        .route("/feeds/refresh", post(extra::refresh_feeds))
        .route("/feeds/{id}", delete(extra::delete_feed))
        .route("/feeds/{id}/refresh", post(extra::refresh_one_feed))
        .route("/shelves", get(extra::list_shelves).post(extra::create_shelf))
        .route("/shelves/{id}", delete(extra::delete_shelf))
        .route("/shelves/{id}/pin", put(extra::pin_shelf))
        .route("/goals/{year}", put(extra::put_goal))
        .route("/stats", get(stats::get_stats))
        .route("/stats/enrich-continents", post(stats::enrich_continents))
        .route("/discover/recommendations", get(extra::discover_recommendations))
        .route("/discover/external", get(extra::discover_external))
        .route("/discover/universe", get(extra::discover_universe))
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
        .route("/covers/backfill", post(books::backfill_covers))
        .route("/search/annas", get(search::annas))
        .route("/search/annas/import", post(search::annas_import))
        .route("/search/gutenberg", get(search::gutenberg))
        .route("/search/gutenberg/import", post(search::gutenberg_import))
        .route("/series/discover", get(search::series_discover))
        .route("/series/assign", put(books::assign_series))
        .route("/authors/{name}", get(search::author_info))
        .route_layer(middleware::from_fn_with_state(state.clone(), require_user));

    let public_routes = Router::new()
        .route("/public/users", get(crate::public::list_public_users))
        .route("/public/users/{username}/library", get(crate::public::get_public_library))
        .route("/public/users/{username}/books/{book_id}", get(crate::public::get_public_book))
        .route(
            "/public/users/{username}/wishlist/{book_id}/reserve",
            post(crate::public::reserve_wishlist_book).delete(crate::public::cancel_wishlist_reservation),
        )
        .route("/public/covers/{book_id}", get(crate::public::get_public_cover))
        .route("/public/search", get(crate::public::public_search))
        .route("/public/suggestions", post(crate::public::submit_suggestion));

    Router::new()
        .route("/health", get(health))
        .merge(public_routes)
        .merge(protected)
}

async fn health(State(state): State<AppState>) -> Json<Value> {
    let db_ok = sqlx::query_scalar::<_, i64>("SELECT 1").fetch_one(&state.db).await.is_ok();
    Json(json!({
        "status": if db_ok { "ok" } else { "degraded" },
        "version": env!("CARGO_PKG_VERSION"),
    }))
}

async fn me(State(state): State<AppState>, Extension(user): Extension<CurrentUser>) -> Json<Value> {
    let settings: Option<(Option<String>, bool, bool, bool)> = sqlx::query_as(
        "SELECT display_name, public_profile, public_wishlist, accept_suggestions FROM users WHERE id = ?",
    )
    .bind(user.id)
    .fetch_optional(&state.db)
    .await
    .ok()
    .flatten();
    let (db_display_name, public_profile, public_wishlist, accept_suggestions) =
        settings.unwrap_or((user.display_name.clone(), true, true, true));

    let pending_suggestions: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM book_suggestions WHERE target_user_id = ? AND status = 'pending'",
    )
    .bind(user.id)
    .fetch_one(&state.db)
    .await
    .unwrap_or(0);

    let open_device_requests: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)
         FROM ereader_requests r
         JOIN ereader_devices d ON d.id = r.device_id
         WHERE d.user_id = ? AND r.status = 'open'",
    )
    .bind(user.id)
    .fetch_one(&state.db)
    .await
    .unwrap_or(0);

    let wishlist_shelf_id = crate::shelves::ensure_default_wishlist(&state.db, user.id)
        .await
        .ok();

    let active_users: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM users")
        .fetch_one(&state.db)
        .await
        .unwrap_or(1);

    let sync_token = crate::activity::ensure_user_sync_token(&state.db, user.id)
        .await
        .ok();

    let ping_row: Option<(Option<String>, Option<String>, Option<String>, Option<String>)> =
        sqlx::query_as(
            "SELECT last_opds_at, last_opds_client, last_kosync_at, last_kosync_device
             FROM users WHERE id = ?",
        )
        .bind(user.id)
        .fetch_optional(&state.db)
        .await
        .ok()
        .flatten();
    let (mut last_opds_at, mut last_opds_client, last_kosync_at, last_kosync_device) =
        ping_row.unwrap_or((None, None, None, None));

    // Also reflect OPDS pings recorded on any of the user's own E-Reader devices.
    let dev_opds: Option<(String, String)> = sqlx::query_as(
        "SELECT last_opds_at, name FROM ereader_devices
         WHERE user_id = ? AND kind = 'own' AND last_opds_at IS NOT NULL
         ORDER BY last_opds_at DESC LIMIT 1",
    )
    .bind(user.id)
    .fetch_optional(&state.db)
    .await
    .ok()
    .flatten();
    if let Some((dev_at, dev_name)) = dev_opds {
        let newer = last_opds_at.as_deref().is_none_or(|cur| dev_at.as_str() > cur);
        if newer {
            last_opds_at = Some(dev_at);
            last_opds_client = Some(dev_name);
        }
    }

    let ko_devices: Vec<(String, i64)> = sqlx::query_as(
        "SELECT COALESCE(NULLIF(TRIM(device), ''), 'KOReader') AS dev, MAX(timestamp) AS last_ts
         FROM koreader_sync
         WHERE user_id = ?
         GROUP BY dev
         ORDER BY last_ts DESC
         LIMIT 6",
    )
    .bind(user.id)
    .fetch_all(&state.db)
    .await
    .unwrap_or_default();

    let kosync_connected = last_kosync_at.is_some() || !ko_devices.is_empty();
    let opds_connected = last_opds_at.is_some();

    Json(json!({
        "username": user.username,
        "display_name": db_display_name.or(user.display_name),
        "public_profile": public_profile,
        "public_wishlist": public_wishlist,
        "accept_suggestions": accept_suggestions,
        "pending_suggestions": pending_suggestions,
        "open_device_requests": open_device_requests,
        "wishlist_shelf_id": wishlist_shelf_id,
        "sync_token": sync_token,
        "sync_status": {
            "opds_connected": opds_connected,
            "last_opds_at": last_opds_at,
            "last_opds_client": last_opds_client,
            "kosync_connected": kosync_connected,
            "last_kosync_at": last_kosync_at,
            "last_kosync_device": last_kosync_device.or_else(|| ko_devices.first().map(|(d, _)| d.clone())),
            "kosync_devices": ko_devices.into_iter().map(|(device, last_ts)| json!({
                "device": device,
                "last_ts": last_ts,
            })).collect::<Vec<_>>(),
        },
        "active_users": active_users,
        "auth_mode": match state.config.auth_mode {
            AuthMode::Authelia => "authelia",
            AuthMode::None => "none",
        },
        "features": {
            "annas_search": true,
            "annas_download": state.config.annas_secret_key.is_some(),
            "google_api_key": state.config.google_api_key.is_some(),
            "hardcover": state.config.hardcover_api_key.is_some(),
            "opds_token": sync_token.is_some() || state.config.opds_token.is_some(),
            "koreader_sync": sync_token.is_some() || state.config.koreader_sync_key.is_some() || state.config.opds_token.is_some(),
            "inbox_watch": state.config.ingest_interval_secs > 0,
        }
    }))
}
