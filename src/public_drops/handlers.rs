use std::net::SocketAddr;
use axum::{extract::{ConnectInfo, Extension, Multipart, Path as AxumPath, Query, State}, http::{header, HeaderMap, HeaderValue, StatusCode}, response::{IntoResponse, Response}, Json};
use serde_json::{json, Value};
use tokio::io::AsyncWriteExt;
use crate::{auth::CurrentUser, error::{AppError, AppResult}, state::AppState, util::{constant_time_eq, new_id, now_iso, TempPathGuard}};
use super::*;
use super::access::*;

// ─── PUBLIC HTTP HANDLERS ───

pub async fn unlock_public_drops(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    body: Option<Json<UnlockDropsBody>>,
) -> AppResult<Response> {
    let ip = crate::net::client_ip(&state, &headers, peer);
    check_rate_limit_bucket(&state, &format!("dropunlock:{ip}"), RATE_MAX_UNLOCK).await?;
    ensure_pin_not_throttled(&state, &ip).await?;

    if !state.config.public_drops_public_enabled() {
        return Err(AppError::Forbidden(
            "Die öffentliche E-Book-Ablage ist ohne PIN oder Anmeldung deaktiviert.".into(),
        ));
    }

    let Some(expected) = state.config.public_drops_pin.as_deref() else {
        return Ok((StatusCode::OK, Json(json!({ "unlocked": true }))).into_response());
    };

    let body_pin = body.and_then(|Json(b)| b.pin);
    let candidate = body_pin
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| {
            headers
                .get("x-drops-pin")
                .and_then(|v| v.to_str().ok())
                .map(str::trim)
                .filter(|s| !s.is_empty())
        });

    let valid = candidate.is_some_and(|given| constant_time_eq(given.as_bytes(), expected.as_bytes()));
    if !valid {
        state.record_rate_limit_hit(&format!("droppin:{ip}"), RATE_WINDOW).await;
        return Err(AppError::Forbidden(
            "Bitte gültige PIN für die öffentliche E-Book-Ablage eingeben.".into(),
        ));
    }

    let token = drops_cookie_token(&state.config.data_dir, expected);
    let is_https = crate::net::trusts_forwarded_headers(&state, peer)
        && headers
            .get("x-forwarded-proto")
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.split(',').next())
            .map(str::trim)
            .is_some_and(|p| p.eq_ignore_ascii_case("https"));
    let cookie = if is_https {
        format!(
            "{DROPS_COOKIE_NAME}={token}; HttpOnly; SameSite=Lax; Path=/api/public/drops; Max-Age=3600; Secure"
        )
    } else {
        format!(
            "{DROPS_COOKIE_NAME}={token}; HttpOnly; SameSite=Lax; Path=/api/public/drops; Max-Age=3600"
        )
    };

    let mut resp = (StatusCode::OK, Json(json!({ "unlocked": true }))).into_response();
    if let Ok(v) = HeaderValue::from_str(&cookie) {
        resp.headers_mut().insert(header::SET_COOKIE, v);
    }
    resp.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("private, no-store"));
    Ok(resp)
}

pub async fn list_public_drops(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Query(q): Query<DropsPinQuery>,
) -> AppResult<Json<Value>> {
    let ip = crate::net::client_ip(&state, &headers, peer);
    check_rate_limit_bucket(&state, &format!("droplist:{ip}"), RATE_MAX_LIST).await?;
    ensure_pin_not_throttled(&state, &ip).await?;

    let settings = crate::jobs::load_settings(&state.db).await;
    if !state.config.public_drops_public_enabled() {
        return Ok(Json(json!({
            "enabled": false,
            "pin_required": false,
            "unlocked": false,
            "requires_auth": true,
            "ttl_days": settings.public_drops_ttl_days,
            "files": [],
        })));
    }
    let pin_required = state.config.public_drops_pin.is_some();
    let unlocked = is_drops_pin_valid(&state, &headers, q.pin.as_deref());
    if pin_required && !unlocked && has_pin_attempt(&headers, q.pin.as_deref()) {
        state.record_rate_limit_hit(&format!("droppin:{ip}"), RATE_WINDOW).await;
    }
    let files = if unlocked {
        list_drop_files_db(&state.db).await?
    } else {
        Vec::new()
    };
    Ok(Json(json!({
        "enabled": true,
        "pin_required": pin_required,
        "unlocked": unlocked,
        "requires_auth": false,
        "ttl_days": settings.public_drops_ttl_days,
        "files": files,
    })))
}

pub async fn submit_public_requests(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Query(q): Query<DropsPinQuery>,
    Json(body): Json<SubmitPublicRequestsBody>,
) -> AppResult<(StatusCode, Json<Value>)> {
    let ip = crate::net::client_ip(&state, &headers, peer);
    check_rate_limit(&state, &ip).await?;
    require_public_drops_access(&state, &headers, q.pin.as_deref(), &ip).await?;
    let items = create_requests_db(&state.db, body).await?;
    tracing::info!(count = items.len(), "public book requests submitted");
    let summary = if items.len() == 1 {
        format!("Neue Buchanfrage: „{}“", items[0].title)
    } else {
        format!("{} neue Buchanfragen (u. a. „{}“)", items.len(), items[0].title)
    };
    crate::notify::notify_admin(&state, crate::notify::NotifyEvent::PublicRequest, "Öffentliche Buchanfrage", summary);
    Ok((
        StatusCode::CREATED,
        Json(json!({
            "created": items.len(),
            "items": items,
        })),
    ))
}

pub async fn download_public_drop(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Query(q): Query<DropsPinQuery>,
    AxumPath(id): AxumPath<String>,
) -> AppResult<Response> {
    let ip = crate::net::client_ip(&state, &headers, peer);
    check_rate_limit_bucket(&state, &format!("dropdl:{ip}"), RATE_MAX_DOWNLOAD).await?;
    require_public_drops_access(&state, &headers, q.pin.as_deref(), &ip).await?;
    serve_drop_file(&state, &id).await
}

pub async fn download_public_drops_zip(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Query(q): Query<DropsPinQuery>,
) -> AppResult<Response> {
    let ip = crate::net::client_ip(&state, &headers, peer);
    check_rate_limit_bucket(&state, &format!("dropzip:{ip}"), RATE_MAX_ZIP).await?;
    require_public_drops_access(&state, &headers, q.pin.as_deref(), &ip).await?;
    serve_drops_zip(&state).await
}

// ─── ADMIN HTTP HANDLERS ───

pub async fn admin_download_drop_file(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    AxumPath(id): AxumPath<String>,
) -> AppResult<Response> {
    require_admin(&state, &user)?;
    serve_drop_file(&state, &id).await
}

pub async fn admin_download_drops_zip(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
) -> AppResult<Response> {
    require_admin(&state, &user)?;
    serve_drops_zip(&state).await
}

#[derive(Debug, Deserialize)]
pub struct AdminDropFromLibraryBody {
    pub book_id: String,
    pub request_id: Option<String>,
    pub mode: Option<String>,
}

pub async fn admin_drop_from_library(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Json(body): Json<AdminDropFromLibraryBody>,
) -> AppResult<Json<Value>> {
    require_admin(&state, &user)?;
    let mode = body.mode.as_deref().unwrap_or("now").trim();
    if mode == "queue" {
        let job = crate::jobs::enqueue_job_db(
            &state.db,
            user.id,
            true,
            crate::jobs::EnqueueJobBody {
                kind: "epub_to_mobi_drop".into(),
                book_id: Some(body.book_id),
                request_id: body.request_id,
                query_title: None,
                query_author: None,
                query_isbn: None,
                preferred_format: Some("mobi".into()),
            },
        )
        .await?;
        return Ok(Json(json!({ "queued": true, "job": job })));
    }
    let res = crate::jobs::copy_or_convert_book_to_drop(
        &state,
        user.id,
        body.book_id.trim(),
        body.request_id.as_deref(),
    )
    .await?;
    Ok(Json(json!({
        "queued": false,
        "converted_from_epub": res.converted_from_epub,
        "upload": res.upload,
    })))
}

pub async fn admin_list_drops(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
) -> AppResult<Json<Value>> {
    require_admin(&state, &user)?;
    let requests = list_requests_db(&state.db).await?;
    let files = list_drop_files_db(&state.db).await?;
    let settings = crate::jobs::load_settings(&state.db).await;
    Ok(Json(json!({
        "requests": requests,
        "files": files,
        "pin_enabled": state.config.public_drops_pin.is_some(),
        "allow_anonymous": state.config.public_drops_allow_anonymous,
        "public_access_mode": state.config.public_drops_access_mode(),
        "ttl_days": settings.public_drops_ttl_days,
    })))
}

pub async fn admin_upload_drops(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    mut multipart: Multipart,
) -> AppResult<Json<Vec<AdminUploadItemResult>>> {
    require_admin(&state, &user)?;
    let tmp_dir = state.config.tmp_dir();
    tokio::fs::create_dir_all(&tmp_dir).await?;
    let mut results: Vec<AdminUploadItemResult> = Vec::new();

    while let Some(mut field) = multipart
        .next_field()
        .await
        .map_err(|_| AppError::bad("Upload konnte nicht gelesen werden."))?
    {
        let raw_name = field.file_name().unwrap_or("").to_string();
        if raw_name.trim().is_empty() || is_ignored_sidecar(&raw_name) {
            continue;
        }
        let tmp_path = tmp_dir.join(format!("drop_up_{}", new_id()));
        let mut tmp_guard = TempPathGuard::new(tmp_path.clone());
        let mut out = tokio::fs::File::create(&tmp_path).await?;
        let mut written: usize = 0;
        let mut read_err: Option<String> = None;

        while let Some(chunk) = match field.chunk().await {
            Ok(c) => c,
            Err(_) => {
                read_err = Some("Datei konnte nicht gelesen werden.".into());
                None
            }
        } {
            written = written.saturating_add(chunk.len());
            if written > state.config.max_upload_bytes {
                read_err = Some("Die Datei überschreitet das Upload-Limit.".into());
                break;
            }
            if out.write_all(&chunk).await.is_err() {
                read_err = Some("Datei konnte nicht gespeichert werden.".into());
                break;
            }
        }
        let _ = out.flush().await;
        drop(out);

        if let Some(err) = read_err {
            drop(tmp_guard);
            results.push(AdminUploadItemResult {
                filename: raw_name,
                ok: false,
                is_mobi: false,
                warning: None,
                error: Some(err),
                file: None,
            });
            continue;
        }

        tmp_guard.disarm();
        let res = store_drop_temp_file(&state, Some(user.id), &raw_name, tmp_path, written as i64).await?;
        results.push(res);
    }

    if results.is_empty() {
        return Err(AppError::bad("Keine verwertbaren Dateien im Upload gefunden."));
    }
    Ok(Json(results))
}

pub async fn admin_delete_drop_file(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    AxumPath(id): AxumPath<String>,
) -> AppResult<StatusCode> {
    require_admin(&state, &user)?;
    let storage: Option<String> =
        sqlx::query_scalar("SELECT storage_path FROM public_drop_files WHERE id = ?")
            .bind(&id)
            .fetch_optional(&state.db)
            .await?;
    let Some(rel) = storage else {
        return Err(AppError::NotFound);
    };
    sqlx::query("DELETE FROM public_drop_files WHERE id = ?")
        .bind(&id)
        .execute(&state.db)
        .await?;
    let _ = tokio::fs::remove_file(state.config.public_drops_dir().join(rel)).await;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn admin_clear_drop_files(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
) -> AppResult<StatusCode> {
    require_admin(&state, &user)?;
    let paths: Vec<String> = sqlx::query_scalar("SELECT storage_path FROM public_drop_files")
        .fetch_all(&state.db)
        .await?;
    sqlx::query("DELETE FROM public_drop_files").execute(&state.db).await?;
    let dir = state.config.public_drops_dir();
    for rel in paths {
        let _ = tokio::fs::remove_file(dir.join(rel)).await;
    }
    Ok(StatusCode::NO_CONTENT)
}

pub async fn admin_update_request(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    AxumPath(id): AxumPath<String>,
    Json(body): Json<UpdateRequestBody>,
) -> AppResult<StatusCode> {
    require_admin(&state, &user)?;
    let status = match body.status.trim() {
        "open" => "open",
        "fulfilled" => "fulfilled",
        "dismissed" => "dismissed",
        _ => return Err(AppError::bad("Ungültiger Status (open, fulfilled, dismissed).")),
    };
    let res = sqlx::query(
        "UPDATE public_book_requests SET status = ?, updated_at = ? WHERE id = ?",
    )
    .bind(status)
    .bind(now_iso())
    .bind(&id)
    .execute(&state.db)
    .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    Ok(StatusCode::NO_CONTENT)
}

pub async fn admin_delete_request(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    AxumPath(id): AxumPath<String>,
) -> AppResult<StatusCode> {
    require_admin(&state, &user)?;
    let res = sqlx::query("DELETE FROM public_book_requests WHERE id = ?")
        .bind(&id)
        .execute(&state.db)
        .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    Ok(StatusCode::NO_CONTENT)
}

