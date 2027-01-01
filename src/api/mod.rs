//! REST API routes.

#[cfg(test)]
mod admin_tests;
#[cfg(test)]
mod audit_tests;
#[cfg(test)]
mod visibility_tests;
pub(crate) mod books;
mod circle;
mod circle_reads;
mod extra;
mod search;
mod stats;

use axum::{
    extract::{DefaultBodyLimit, Extension, Request, State},
    http::{header, Method},
    middleware::{self, Next},
    response::Response,
    routing::{delete, get, patch, post, put},
    Json, Router,
};
use serde_json::{json, Value};

use crate::{
    auth::{require_user, CurrentUser},
    config::AuthMode,
    error::AppError,
    state::AppState,
};

pub fn router(state: AppState) -> Router<AppState> {
    let max_body = state.config.max_upload_bytes;

    let protected = Router::new()
        .route("/me", get(me))
        .route("/me/settings", put(crate::public::update_my_settings))
        .route("/me/onboarding", put(crate::onboarding::put_onboarding))
        .route("/me/sync-token/rotate", post(extra::rotate_sync_token))
        .route("/me/widgets", get(crate::widgets::get_my_widgets).put(crate::widgets::put_my_widgets))
        .route(
            "/me/quick-key",
            get(crate::quick::get_quick_key)
                .post(crate::quick::create_quick_key)
                .delete(crate::quick::revoke_quick_key),
        )
        .route(
            "/me/widget-key",
            get(crate::widgets::get_widget_key)
                .post(crate::widgets::create_widget_key)
                .delete(crate::widgets::revoke_widget_key),
        )
        .route(
            "/me/timer",
            get(crate::reading_timer::get_timer)
                .post(crate::reading_timer::start_timer)
                .delete(crate::reading_timer::discard_timer),
        )
        .route("/me/timer/pause", post(crate::reading_timer::pause_timer))
        .route("/me/timer/resume", post(crate::reading_timer::resume_timer))
        .route("/me/timer/stop", post(crate::reading_timer::stop_timer))
        .route("/me/notifications", get(crate::notify::get_settings).put(crate::notify::put_settings))
        .route("/me/notifications/test", post(crate::notify::send_test))
        .route("/activity", get(extra::get_activity).post(extra::log_activity))
        .route("/activity/day/{date}", get(extra::get_activity_day))
        .route("/activity/{id}", put(extra::update_activity).delete(extra::delete_activity))
        .route("/tierlist", get(crate::tierlist::get_tierlist).put(crate::tierlist::put_tierlist))
        .route("/diary", get(crate::diary::list_handler))
        .route("/top-ten", get(crate::top_ten::list_handler))
        .route("/top-ten/{year}", put(crate::top_ten::replace_handler))
        .route("/shelf-shares", get(crate::shelf_shares::list_handler).post(crate::shelf_shares::create_handler))
        .route("/shelf-shares/auswahl", get(crate::shelf_shares::choices_handler))
        .route("/shelf-shares/vorschau", get(crate::shelf_shares::preview_handler))
        .route("/shelf-shares/{token}", axum::routing::delete(crate::shelf_shares::remove_handler).put(crate::shelf_shares::change_handler))
        .route("/booklists", get(crate::booklists::list_booklists))
        .route("/booklists/{id}", get(crate::booklists::get_booklist))
        .route("/booklists/{id}/entries/{index}", get(crate::booklists::get_booklist_entry))
        .route("/books/{id}/booklists", get(crate::booklists::book_booklists))
        .route("/books/{id}/share", post(crate::shares::create_share).delete(crate::shares::revoke_share))
        .route("/admin/drops", get(crate::public_drops::admin_list_drops))
        .route("/admin/drops/zip", get(crate::public_drops::admin_download_drops_zip))
        .route("/admin/drops/{id}/download", get(crate::public_drops::admin_download_drop_file))
        .route(
            "/admin/drops/upload",
            post(crate::public_drops::admin_upload_drops).layer(DefaultBodyLimit::max(max_body)),
        )
        .route(
            "/admin/drops/from-library",
            post(crate::public_drops::admin_drop_from_library),
        )
        .route("/admin/drops/files", delete(crate::public_drops::admin_clear_drop_files))
        .route("/admin/drops/files/{id}", delete(crate::public_drops::admin_delete_drop_file))
        .route(
            "/admin/drops/requests/{id}",
            patch(crate::public_drops::admin_update_request)
                .delete(crate::public_drops::admin_delete_request),
        )
        .route("/jobs", get(crate::jobs::api_list_jobs).post(crate::jobs::api_enqueue_job))
        .route("/jobs/settings", put(crate::jobs::api_update_settings))
        .route("/jobs/run", post(crate::jobs::api_run_jobs_now))
        .route("/jobs/finished", delete(crate::jobs::api_clear_finished_jobs))
        .route("/jobs/{id}", delete(crate::jobs::api_delete_job))
        .route("/admin/backups/run", post(crate::jobs::api_run_backup_now))
        .route("/admin/backups/{filename}", get(crate::jobs::api_download_backup))
        .route("/wishlist/reservations", delete(crate::public::clear_my_wishlist_reservations))
        .route("/suggestions", get(crate::public::list_my_suggestions))
        .route("/suggestions/{id}/accept", post(crate::public::accept_suggestion))
        .route("/suggestions/{id}/dismiss", post(crate::public::dismiss_suggestion))
        .route("/suggestions/{id}", delete(crate::public::delete_suggestion))
        .route("/books", get(books::list).post(books::create))
        .route("/books/bulk", post(books::bulk_action))
        .route("/books/undo", post(books::undo_books))
        .route("/books/upload", post(books::upload_many).layer(DefaultBodyLimit::max(max_body)))
        .route("/books/{id}", get(books::get_one).put(books::update).delete(books::delete_one))
        .route("/books/{id}/sharing", put(books::set_sharing))
        .route("/books/{id}/editions", get(crate::works::get_view).post(crate::works::post_link).delete(crate::works::delete_detach))
        .route("/works/rejections", post(crate::works::post_reject))
        .route("/books/{id}/internal-visibility", put(circle::set_book_internal_visibility))
        .route("/circle/settings", get(circle::get_settings).put(circle::put_settings))
        .route("/circle/members", get(circle::list_members))
        .route("/circle/follow/{user_id}", post(circle::follow).delete(circle::unfollow))
        .route("/circle/members/{user_id}/books", get(circle::member_books))
        .route("/circle/books/{book_id}/clone", post(circle::clone_book))
        .route("/circle/books/{book_id}/peers", get(circle::book_peers))
        .route("/circle/covers/{book_id}", get(circle::get_circle_cover))
        .route("/circle/requests", get(circle::list_requests).post(circle::create_request))
        .route("/circle/requests/{id}/respond", post(circle::respond_request))
        .route("/circle/notifications/read", post(circle::mark_notifications_read))
        .route("/circle/feed", get(circle::list_feed))
        .route("/circle/feed/{id}", axum::routing::delete(circle::delete_feed_event))
        .route("/circle/stream", get(circle::stream))
        .route("/circle/reads", get(circle_reads::list_reads).post(circle_reads::create_read))
        .route("/circle/reads/{id}", get(circle_reads::get_read).put(circle_reads::update_read).delete(circle_reads::delete_read))
        .route("/circle/reads/{id}/end", post(circle_reads::end_read))
        .route("/circle/reads/{id}/invite", post(circle_reads::invite))
        .route("/circle/reads/{id}/accept", post(circle_reads::accept))
        .route("/circle/reads/{id}/membership", axum::routing::delete(circle_reads::leave))
        .route("/circle/reads/{id}/progress", axum::routing::put(circle_reads::set_progress))
        .route("/circle/reads/{id}/suggestions", get(circle_reads::suggest_books))
        .route("/circle/reads/{id}/comments", post(circle_reads::add_comment))
        .route("/circle/reads/{id}/comments/{cid}", axum::routing::delete(circle_reads::delete_comment))
        .route("/circle/reads/{id}/comments/{cid}/reveal", post(circle_reads::reveal_comment))
        .route("/books/{id}/enrichment", get(search::book_enrichment))
        .route("/books/{id}/sync-history", get(extra::book_sync_history))
        .route("/books/{id}/sync-diagnosis", get(books::sync_diagnosis))
        .route("/books/{id}/sync-resolve", post(books::sync_resolve))
        .route("/books/{id}/reading", put(books::update_reading))
        .route("/books/{id}/plan", put(books::update_plan))
        .route("/books/{id}/page", post(books::set_page))
        .route("/books/{id}/reader-progress", put(extra::put_reader_progress))
        .route(
            "/books/{id}/reader-highlights",
            get(extra::list_reader_highlights).post(extra::create_reader_highlight),
        )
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
        .route("/books/{id}/files/{file_id}/chapter/{idx}/text", get(extra::reader_chapter_text))
        .route("/books/{id}/files/{file_id}/asset/{*asset_path}", get(extra::reader_asset))
        .route("/books/{id}/files/{file_id}", delete(books::delete_file))
        .route("/books/{id}/files/{file_id}/write-metadata", post(crate::file_writeback::api_write_metadata))
        .route("/books/{id}/files/{file_id}/restore-original", post(crate::file_writeback::api_restore_original))
        .route("/books/{id}/files/{file_id}/repair-check", get(crate::file_writeback::api_repair_check))
        .route("/books/{id}/files/{file_id}/repair", post(crate::file_writeback::api_repair_apply))
        .route(
            "/books/{id}/cover",
            get(books::get_cover)
                .post(books::set_cover)
                .delete(books::delete_cover)
                .layer(DefaultBodyLimit::max(crate::covers::MAX_COVER_BYTES + 1024 * 1024)),
        )
        .route("/quotes", get(extra::list_quotes))
        .route("/quotes/categories", get(extra::list_quote_categories).post(extra::add_quote_categories))
        .route("/quotes/categories/{id}", patch(extra::rename_quote_category).delete(extra::delete_quote_category))
        .route("/quotes/{id}/share", post(crate::shares::create_quote_share).delete(crate::shares::revoke_quote_share))
        .route("/quotes/review", get(extra::quote_review_queue))
        .route("/quotes/{id}/review", post(extra::record_quote_review))
        .route("/quotes/{id}", patch(extra::update_quote).delete(extra::delete_quote))
        .route(
            "/quotes/import-clippings",
            post(extra::import_clippings).layer(DefaultBodyLimit::max(15 * 1024 * 1024)),
        )
        .route(
            "/quotes/import-koreader",
            post(extra::import_koreader_quotes).layer(DefaultBodyLimit::max(15 * 1024 * 1024)),
        )
        .route("/koreader/plugin.zip", get(extra::download_koreader_plugin_zip))
        .route("/tags", get(crate::tags::list_tags_handler).post(crate::tags::create_tag_handler))
        .route("/tags/{id}", put(crate::tags::update_tag_handler).delete(crate::tags::delete_tag_handler))
        .route("/books/{id}/tags", put(crate::tags::set_book_tags_handler))
        .route("/shelves", get(extra::list_shelves).post(extra::create_shelf))
        .route("/shelves/{id}", delete(extra::delete_shelf))
        .route("/shelves/{id}/pin", put(extra::pin_shelf))
        .route("/goals/{year}", put(extra::put_goal))
        .route(
            "/goals/{year}/books",
            get(crate::goal_books::list_handler).post(crate::goal_books::add_handler),
        )
        .route("/goals/{year}/books/{book_id}", delete(crate::goal_books::remove_handler))
        .route("/books/{id}/goal-years", get(crate::goal_books::book_years_handler))
        .route("/stats", get(stats::get_stats))
        .route("/stats/enrich-continents", post(stats::enrich_continents))
        .route("/discover/recommendations", get(extra::discover_recommendations))
        .route("/discover/external", get(extra::discover_external))
        .route("/discover/universe", get(extra::discover_universe))
        .route("/discover/surprise", get(extra::discover_surprise))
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
        .route("/manage/names", get(crate::manage::names_handler))
        .route("/manage/names/rename", post(crate::manage::rename_handler))
        .route("/manage/storage", get(crate::manage::storage_handler))
        .route("/books/{id}/split", post(crate::manage::split_handler))
        .route("/books/{id}/files/{file_id}/meta", get(crate::manage::file_meta_handler))
        .route("/trash", get(crate::trash::list_handler).delete(crate::trash::empty_handler))
        .route("/trash/{id}", delete(crate::trash::purge_handler))
        .route("/trash/{id}/restore", post(crate::trash::restore_handler))
        .route("/trash/books/{book_id}/restore", post(crate::trash::restore_book_handler))
        .route("/duplicates", get(extra::list_duplicates))
        .route("/duplicates/dismiss", post(extra::dismiss_duplicate))
        .route("/duplicates/merge", post(extra::merge_duplicates))
        .route("/quality/issues", get(crate::quality::api_list_issues))
        .route("/quality/dismiss", post(crate::quality::api_dismiss_issue))
        .route("/quality/apply", post(crate::quality::api_apply_issue))
        .route("/search/metadata", get(search::metadata))
        .route("/search/isbn/{isbn}", get(search::isbn))
        .route("/search/covers", get(search::covers))
        .route("/search/fulltext", get(crate::fulltext::api::search))
        .route("/search/fulltext/status", get(crate::fulltext::api::get_status))
        .route("/search/fulltext/enabled", put(crate::fulltext::api::put_enabled))
        .route("/search/fulltext/rebuild", post(crate::fulltext::api::post_rebuild))
        .route("/speech/{lang}/prepare", post(crate::speech::prepare))
        .route("/speech/{name}", get(crate::speech::serve_file))
        .route("/covers/proxy", get(search::cover_proxy))
        .route("/covers/backfill", post(books::backfill_covers))
        .route("/search/gutenberg", get(search::gutenberg))
        .route("/search/gutenberg/import", post(search::gutenberg_import))
        .route("/series/discover", get(search::series_discover))
        .route("/series/assign", put(books::assign_series))
        .route("/authors/{name}", get(search::author_info))
        .route_layer(middleware::from_fn(require_same_origin_csrf))
        .route_layer(middleware::from_fn_with_state(state.clone(), require_user));

    let public_routes = Router::new()
        .route("/widget", get(crate::widgets::api_widget))
        .route("/quick", get(crate::quick::status))
        .route("/quick/seiten", post(crate::quick::log_pages))
        .route("/quick/buch", post(crate::quick::add_book))
        .route("/public/users", get(crate::public::list_public_users))
        .route("/public/users/{username}/library", get(crate::public::get_public_library))
        .route("/public/users/{username}/books/{book_id}", get(crate::public::get_public_book))
        .route(
            "/public/users/{username}/wishlist/{book_id}/reserve",
            post(crate::public::reserve_wishlist_book).delete(crate::public::cancel_wishlist_reservation),
        )
        .route("/public/covers/{book_id}", get(crate::public::get_public_cover))
        .route("/public/search", get(crate::public::public_search))
        .route("/public/suggestions", post(crate::public::submit_suggestion))
        .route("/public/drops", get(crate::public_drops::list_public_drops))
        .route("/public/drops/unlock", post(crate::public_drops::unlock_public_drops))
        .route("/public/drops/zip", get(crate::public_drops::download_public_drops_zip))
        .route("/public/drops/{id}/download", get(crate::public_drops::download_public_drop))
        .route("/public/requests", post(crate::public_drops::submit_public_requests))
        .route("/public/booklist-covers/{list_id}/{rank}", get(crate::booklists::get_booklist_cover));

    Router::new()
        .route("/health", get(health))
        .merge(public_routes)
        .merge(protected)
}

fn origin_matches_host(origin: &str, host: &str) -> bool {
    let Ok(url) = url::Url::parse(origin) else {
        return false;
    };
    let Some(oh) = url.host_str() else {
        return false;
    };
    let origin_with_port = match url.port() {
        Some(p) => format!("{oh}:{p}"),
        None => oh.to_string(),
    };
    if host.eq_ignore_ascii_case(&origin_with_port) {
        return true;
    }
    if let Some(default_port) = url.port_or_known_default() {
        let explicit = format!("{oh}:{default_port}");
        if host.eq_ignore_ascii_case(&explicit) {
            return true;
        }
    }
    false
}

async fn require_same_origin_csrf(req: Request, next: Next) -> Result<Response, AppError> {
    if matches!(
        *req.method(),
        Method::POST | Method::PUT | Method::PATCH | Method::DELETE
    ) {
        if let Some(sfs) = req.headers().get("sec-fetch-site").and_then(|v| v.to_str().ok()) {
            if sfs.trim().eq_ignore_ascii_case("cross-site") {
                return Err(AppError::Forbidden(
                    "Anfrage aus Sicherheitsgründen abgelehnt (Cross-Site).".into(),
                ));
            }
        }
        if let Some(origin_raw) = req.headers().get(header::ORIGIN).and_then(|v| v.to_str().ok()) {
            let origin = origin_raw.trim();
            if !origin.is_empty() && !origin.eq_ignore_ascii_case("null") {
                let req_host = req
                    .headers()
                    .get(header::HOST)
                    .and_then(|v| v.to_str().ok())
                    .map(str::trim)
                    .filter(|s| !s.is_empty());
                match req_host {
                    Some(host) if origin_matches_host(origin, host) => {}
                    _ => {
                        return Err(AppError::Forbidden(
                            "Anfrage aus Sicherheitsgründen abgelehnt (abweichender Origin).".into(),
                        ));
                    }
                }
            }
        }
    }
    Ok(next.run(req).await)
}

async fn health(State(state): State<AppState>) -> Json<Value> {
    let db_ok = sqlx::query_scalar::<_, i64>("SELECT 1").fetch_one(&state.db).await.is_ok();
    Json(json!({
        "status": if db_ok { "ok" } else { "degraded" },
        "version": env!("CARGO_PKG_VERSION"),
    }))
}

async fn me(State(state): State<AppState>, Extension(user): Extension<CurrentUser>) -> Json<Value> {
    let settings: Option<(Option<String>, bool, bool, bool, bool)> = sqlx::query_as(
        "SELECT display_name, public_profile, public_reading, public_wishlist, accept_suggestions FROM users WHERE id = ?",
    )
    .bind(user.id)
    .fetch_optional(&state.db)
    .await
    .ok()
    .flatten();
    let (db_display_name, public_profile, public_reading, public_wishlist, accept_suggestions) =
        settings.unwrap_or((user.display_name.clone(), true, false, true, true));

    let pending_suggestions: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM book_suggestions WHERE target_user_id = ? AND status = 'pending'",
    )
    .bind(user.id)
    .fetch_one(&state.db)
    .await
    .unwrap_or(0);

    let is_admin = state.config.is_admin(&user.username);
    let open_public_requests: i64 = if is_admin {
        crate::public_drops::count_open_requests(&state.db).await
    } else {
        0
    };

    let wishlist_shelf_id = crate::shelves::ensure_default_wishlist(&state.db, user.id)
        .await
        .ok();

    let active_users: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM users")
        .fetch_one(&state.db)
        .await
        .unwrap_or(1);

    let onboarding = crate::onboarding::progress(&state.db, user.id).await;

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
    let (last_opds_at, last_opds_client, last_kosync_at, last_kosync_device) =
        ping_row.unwrap_or((None, None, None, None));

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

    let (write_metadata_to_file, repair_epub_on_import): (bool, bool) = sqlx::query_as(
        "SELECT write_metadata_to_file, repair_epub_on_import FROM users WHERE id = ?",
    )
    .bind(user.id)
    .fetch_one(&state.db)
    .await
    .unwrap_or((false, false));

    let kosync_connected = last_kosync_at.is_some() || !ko_devices.is_empty();
    let opds_connected = last_opds_at.is_some();
    let circle_enabled = state.config.auth_mode == AuthMode::Authelia;
    let circle_unread: i64 = if circle_enabled {
        crate::circle::unread_notification_count(&state.db, user.id).await
    } else {
        0
    };

    Json(json!({
        "version": env!("CARGO_PKG_VERSION"),
        "username": user.username,
        "display_name": db_display_name.or(user.display_name),
        "is_admin": is_admin,
        "public_profile": public_profile,
        "public_reading": public_reading,
        "public_wishlist": public_wishlist,
        "accept_suggestions": accept_suggestions,
        "write_metadata_to_file": write_metadata_to_file,
        "repair_epub_on_import": repair_epub_on_import,
        "ui_prefs": sqlx::query_scalar::<_, String>("SELECT ui_prefs FROM users WHERE id = ?")
            .bind(user.id)
            .fetch_optional(&state.db)
            .await
            .ok()
            .flatten()
            .as_deref()
            .and_then(|s| serde_json::from_str::<Value>(s).ok())
            .filter(|v| v.is_object())
            .unwrap_or_else(|| json!({})),
        "onboarding_done": onboarding.onboarding_done(),
        "onboarding_state": onboarding.state,
        "onboarding_at": onboarding.done_at,
        "tour_done": onboarding.tour_done,
        "pending_suggestions": pending_suggestions,
        "open_public_requests": open_public_requests,
        "circle_unread": circle_unread,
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
            // Die Oberfläche behandelt die Demo wie den lokalen Einzelmodus: kein Abmelden, kein Lesekreis, kein Konto.
            // Dass es die Demo ist, steht in `demo`.
            AuthMode::Demo => "none",
        },
        "demo": state.config.auth_mode == AuthMode::Demo,
        "demo_home_url": crate::demo::settings().home_url,
        "demo_ttl_hours": crate::demo::settings().ttl_hours,
        "logout_url": state.config.logout_url,
        "features": {
            "circle": circle_enabled,
            "google_api_key": state.config.google_api_key.is_some(),
            "hardcover": state.config.hardcover_api_key.is_some(),
            "opds_token": sync_token.is_some() || state.config.opds_token.is_some(),
            "koreader_sync": sync_token.is_some() || state.config.koreader_sync_key.is_some() || state.config.opds_token.is_some(),
            "inbox_watch": state.config.ingest_interval_secs > 0,
        }
    }))
}

#[cfg(test)]
mod csrf_tests {
    use super::*;
    use axum::http::StatusCode;

    async fn spawn_csrf_test_server() -> (String, tokio::task::JoinHandle<()>) {
        let app = Router::new()
            .route(
                "/test",
                get(|| async { StatusCode::OK })
                    .post(|| async { StatusCode::OK })
                    .delete(|| async { StatusCode::OK }),
            )
            .route_layer(middleware::from_fn(require_same_origin_csrf));

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        (format!("http://{addr}"), handle)
    }

    #[tokio::test]
    async fn csrf_middleware_blocks_cross_site_and_mismatched_origin_on_mutations() {
        let (base, srv) = spawn_csrf_test_server().await;
        let client = reqwest::Client::new();
        let url = format!("{base}/test");

        // 1. Sec-Fetch-Site: cross-site on POST and DELETE -> 403 Forbidden.
        let r_post_sfs = client
            .post(&url)
            .header("Sec-Fetch-Site", "cross-site")
            .send()
            .await
            .unwrap();
        assert_eq!(r_post_sfs.status(), reqwest::StatusCode::FORBIDDEN);

        let r_del_sfs = client
            .delete(&url)
            .header("Sec-Fetch-Site", "cross-site")
            .send()
            .await
            .unwrap();
        assert_eq!(r_del_sfs.status(), reqwest::StatusCode::FORBIDDEN);

        // 2. Mismatched Origin on POST and DELETE -> 403 Forbidden.
        let r_post_orig = client
            .post(&url)
            .header("Origin", "https://evil.example")
            .send()
            .await
            .unwrap();
        assert_eq!(r_post_orig.status(), reqwest::StatusCode::FORBIDDEN);

        let r_del_orig = client
            .delete(&url)
            .header("Origin", "https://evil.example")
            .send()
            .await
            .unwrap();
        assert_eq!(r_del_orig.status(), reqwest::StatusCode::FORBIDDEN);

        // 3. Same-origin POST -> 200 OK.
        let r_same = client
            .post(&url)
            .header("Origin", &base)
            .header("Sec-Fetch-Site", "same-origin")
            .send()
            .await
            .unwrap();
        assert_eq!(r_same.status(), reqwest::StatusCode::OK);

        // 4. Non-browser API POST (no Origin, no Sec-Fetch-Site) -> 200 OK.
        let r_api = client.post(&url).send().await.unwrap();
        assert_eq!(r_api.status(), reqwest::StatusCode::OK);

        // 5. GET is allowed even with Sec-Fetch-Site: cross-site and foreign Origin.
        let r_get = client
            .get(&url)
            .header("Sec-Fetch-Site", "cross-site")
            .header("Origin", "https://evil.example")
            .send()
            .await
            .unwrap();
        assert_eq!(r_get.status(), reqwest::StatusCode::OK);

        srv.abort();
    }
}

