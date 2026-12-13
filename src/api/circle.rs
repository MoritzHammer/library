//! HTTP-Handler für Interne Bibliotheks-Kreise & Sharing (#/circle).

use std::time::Duration;

use axum::{
    body::Body,
    extract::{Extension, Path, Query, State},
    http::{header, StatusCode},
    response::Response,
    Json,
};
use serde::Deserialize;
use serde_json::json;
use tokio::io::AsyncWriteExt;
use tokio_util::io::ReaderStream;

use crate::{
    auth::CurrentUser,
    circle::{
        self, BookPeer, CircleBroadcastEvent, CircleMember, CloneBookResult, FeedResponse,
        InternalRequestView, MemberCatalogResponse, RequestsBundle, RespondRequestResult,
        SharingSettings, SharingSettingsInput,
    },
    config::AuthMode,
    error::{AppError, AppResult},
    state::AppState,
};

fn ensure_multi_user(state: &AppState) -> AppResult<()> {
    if state.config.auth_mode == AuthMode::None {
        return Err(AppError::Forbidden(
            "Bibliotheks-Kreise sind im Single-User-Modus deaktiviert.".into(),
        ));
    }
    Ok(())
}

pub async fn get_settings(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
) -> AppResult<Json<SharingSettings>> {
    ensure_multi_user(&state)?;
    Ok(Json(circle::get_settings(&state.db, user.id).await?))
}

pub async fn put_settings(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Json(input): Json<SharingSettingsInput>,
) -> AppResult<Json<SharingSettings>> {
    ensure_multi_user(&state)?;
    Ok(Json(circle::save_settings(&state.db, user.id, input).await?))
}

#[derive(Deserialize)]
pub struct InternalVisibilityBody {
    pub internal_visibility: String,
}

pub async fn set_book_internal_visibility(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(id): Path<String>,
    Json(body): Json<InternalVisibilityBody>,
) -> AppResult<Json<serde_json::Value>> {
    ensure_multi_user(&state)?;
    let vis = circle::set_book_internal_visibility(
        &state.db,
        &state.config,
        &user,
        &id,
        &body.internal_visibility,
    )
    .await?;
    Ok(Json(json!({ "book_id": id, "internal_visibility": vis })))
}

pub async fn list_members(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
) -> AppResult<Json<Vec<CircleMember>>> {
    ensure_multi_user(&state)?;
    Ok(Json(circle::list_members(&state.db, user.id).await?))
}

pub async fn follow(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(target_id): Path<i64>,
) -> AppResult<StatusCode> {
    ensure_multi_user(&state)?;
    circle::follow_user(&state.db, user.id, target_id).await?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn unfollow(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(target_id): Path<i64>,
) -> AppResult<StatusCode> {
    ensure_multi_user(&state)?;
    circle::unfollow_user(&state.db, user.id, target_id).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize, Default)]
pub struct MemberBooksQuery {
    #[serde(default)]
    pub q: Option<String>,
}

pub async fn member_books(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(target_id): Path<i64>,
    Query(q): Query<MemberBooksQuery>,
) -> AppResult<Json<MemberCatalogResponse>> {
    ensure_multi_user(&state)?;
    Ok(Json(
        circle::list_member_books(&state.db, user.id, target_id, q.q.as_deref()).await?,
    ))
}

pub async fn book_peers(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(book_id): Path<String>,
) -> AppResult<Json<Vec<BookPeer>>> {
    if state.config.auth_mode == AuthMode::None {
        return Ok(Json(Vec::new()));
    }
    Ok(Json(circle::list_book_peers(&state.db, user.id, &book_id).await?))
}

#[derive(Deserialize, Default)]
pub struct CoverQuery {
    #[serde(default)]
    pub thumb: Option<String>,
}

pub async fn get_circle_cover(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(book_id): Path<String>,
    Query(q): Query<CoverQuery>,
) -> AppResult<Response> {
    ensure_multi_user(&state)?;
    if !circle::can_view_circle_cover(&state.db, user.id, &book_id).await? {
        return Err(AppError::NotFound);
    }
    let want_thumb = matches!(q.thumb.as_deref(), Some("1" | "true" | "yes"));
    let thumb_path = state.config.covers_dir().join(format!("{book_id}_thumb.jpg"));
    let full_path = state.config.covers_dir().join(format!("{book_id}.jpg"));
    let chosen = if want_thumb && tokio::fs::try_exists(&thumb_path).await.unwrap_or(false) {
        thumb_path
    } else if tokio::fs::try_exists(&full_path).await.unwrap_or(false) {
        full_path
    } else {
        return Err(AppError::NotFound);
    };
    let bytes = tokio::fs::read(&chosen).await.map_err(|_| AppError::NotFound)?;
    Ok(Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "image/jpeg")
        .header(header::CACHE_CONTROL, "private, max-age=3600")
        .body(Body::from(bytes))
        .unwrap())
}

pub async fn clone_book(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(book_id): Path<String>,
) -> AppResult<(StatusCode, Json<CloneBookResult>)> {
    ensure_multi_user(&state)?;
    let res = circle::clone_book(&state, user.id, &book_id, true).await?;
    Ok((StatusCode::CREATED, Json(res)))
}

pub async fn list_requests(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
) -> AppResult<Json<RequestsBundle>> {
    ensure_multi_user(&state)?;
    Ok(Json(circle::list_requests(&state.db, user.id).await?))
}

#[derive(Deserialize)]
pub struct CreateRequestBody {
    pub book_id: String,
    pub request_type: String,
    #[serde(default)]
    pub note: Option<String>,
}

pub async fn create_request(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Json(body): Json<CreateRequestBody>,
) -> AppResult<(StatusCode, Json<InternalRequestView>)> {
    ensure_multi_user(&state)?;
    let created = circle::create_request(&state, user.id, &body.book_id, &body.request_type, body.note).await?;
    Ok((StatusCode::CREATED, Json(created)))
}

#[derive(Deserialize)]
pub struct RespondRequestBody {
    pub action: String,
}

pub async fn respond_request(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(id): Path<i64>,
    Json(body): Json<RespondRequestBody>,
) -> AppResult<Json<RespondRequestResult>> {
    ensure_multi_user(&state)?;
    let res = circle::respond_request(&state, user.id, id, &body.action).await?;
    Ok(Json(res))
}

pub async fn mark_notifications_read(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
) -> AppResult<Json<serde_json::Value>> {
    ensure_multi_user(&state)?;
    let marked = circle::mark_notifications_read(&state.db, user.id).await?;
    Ok(Json(json!({ "marked": marked })))
}

#[derive(Deserialize, Default)]
pub struct FeedQuery {
    #[serde(default)]
    pub cursor: Option<i64>,
    #[serde(default)]
    pub limit: Option<i64>,
}

pub async fn list_feed(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Query(q): Query<FeedQuery>,
) -> AppResult<Json<FeedResponse>> {
    ensure_multi_user(&state)?;
    let resp = circle::list_feed(&state.db, user.id, q.cursor, q.limit.unwrap_or(25)).await?;
    Ok(Json(resp))
}

/// Server-Sent Events (SSE) Stream fuer Live-Aktivitaeten und Benachrichtigungen.
/// Nutzt `tokio::io::duplex` + `tokio_util::io::ReaderStream` ohne zusaetzliche Crates.
pub async fn stream(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
) -> AppResult<Response> {
    ensure_multi_user(&state)?;

    let (mut writer, reader) = tokio::io::duplex(8192);
    let mut rx = state.circle_tx.subscribe();
    let db = state.db.clone();
    let viewer_id = user.id;

    tokio::spawn(async move {
        if writer.write_all(b": connected\n\n").await.is_err() {
            return;
        }
        let mut heartbeat = tokio::time::interval(Duration::from_secs(25));
        heartbeat.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        // Consume immediate first tick.
        heartbeat.tick().await;

        loop {
            tokio::select! {
                _ = heartbeat.tick() => {
                    if writer.write_all(b": keep-alive\n\n").await.is_err() {
                        break;
                    }
                }
                recv = rx.recv() => {
                    match recv {
                        Ok(CircleBroadcastEvent::Notification { user_id, kind, reference_id }) => {
                            if user_id != viewer_id {
                                continue;
                            }
                            let unread = circle::unread_notification_count(&db, viewer_id).await;
                            let payload = json!({
                                "kind": kind,
                                "reference_id": reference_id,
                                "unread_count": unread,
                            });
                            let frame = format!("event: notification\ndata: {payload}\n\n");
                            if writer.write_all(frame.as_bytes()).await.is_err() {
                                break;
                            }
                        }
                        Ok(CircleBroadcastEvent::Activity { event_id, actor_id }) => {
                            if actor_id == viewer_id {
                                continue;
                            }
                            if let Ok(Some(item)) = circle::get_feed_item_for_viewer(&db, viewer_id, event_id).await {
                                if let Ok(data) = serde_json::to_string(&item) {
                                    let frame = format!("event: activity\ndata: {data}\n\n");
                                    if writer.write_all(frame.as_bytes()).await.is_err() {
                                        break;
                                    }
                                }
                            }
                        }
                        Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                            // Client can catch up on next refresh; keep stream alive.
                            continue;
                        }
                        Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                    }
                }
            }
        }
    });

    let body = Body::from_stream(ReaderStream::new(reader));
    Ok(Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "text/event-stream; charset=utf-8")
        .header(header::CACHE_CONTROL, "no-cache, no-transform")
        .header("x-accel-buffering", "no")
        .body(body)
        .unwrap())
}
