//! KOReader Progress Sync Server (KOSync protocol, inspired by BookLore, Tome & Stump).
//!
//! Configure KOReader -> Progress Sync -> Custom sync server:
//!   URL:      https://<your-domain>/koreader
//!   Username: your username (e.g. `moritz`, matches Authelia username)
//!   Password: your KOREADER_SYNC_KEY (or OPDS_TOKEN if unset)
//!
//! When KOReader pushes progress, we both store the exact XPath/progress string
//! for other KOReader devices AND update `reading_states.current_page` & `status`
//! for matching e-books in SQLite.

use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::Path,
};

use axum::{
    extract::{Path as AxumPath, State},
    http::{HeaderMap, StatusCode},
    routing::{get, post, put},
    Json, Router,
};
use md5::{Digest, Md5};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::{
    error::{AppError, AppResult},
    state::AppState,
    util::{now_iso, today},
};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/users/create", post(users_create))
        .route("/users/auth", get(users_auth))
        .route("/syncs/progress", put(put_progress))
        .route("/syncs/progress/{document}", get(get_progress))
}

/// Computes KOReader's exact partial MD5 hash of an e-book file:
/// reads 1024-byte chunks at offsets `1024 * 4^i` for `i = -1..=10` (i.e. 0, 1024, 4096, 16384, ...).
pub fn partial_md5(path: &Path) -> std::io::Result<String> {
    let mut file = File::open(path)?;
    let mut hasher = Md5::new();
    let mut buf = [0u8; 1024];
    for step in -1i32..=10 {
        let offset = if step < 0 { 0u64 } else { 1024u64 << (2 * step as u32) };
        if file.seek(SeekFrom::Start(offset)).is_err() {
            break;
        }
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex::encode(hasher.finalize()))
}

fn expected_sync_secret(state: &AppState) -> Option<&str> {
    state
        .config
        .koreader_sync_key
        .as_deref()
        .or(state.config.opds_token.as_deref())
}

/// KOReader sends `x-auth-user` and `x-auth-key` (MD5 hex of the user's password).
/// We accept either the raw key or its lowercase MD5 hex so both KOReader clients
/// and direct API calls work cleanly.
async fn authenticate(state: &AppState, headers: &HeaderMap) -> AppResult<i64> {
    let secret = expected_sync_secret(state).ok_or_else(|| {
        AppError::NotConfigured("KOReader Sync benötigt KOREADER_SYNC_KEY oder OPDS_TOKEN.".into())
    })?;
    let user = headers
        .get("x-auth-user")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::Unauthorized("Header x-auth-user fehlt.".into()))?;
    let key = headers
        .get("x-auth-key")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .unwrap_or("");

    let secret_md5 = hex::encode(Md5::digest(secret.as_bytes()));
    if key != secret && !key.eq_ignore_ascii_case(&secret_md5) {
        return Err(AppError::Unauthorized("Ungültiger KOReader Sync-Key.".into()));
    }

    let id: i64 = sqlx::query_scalar(
        "INSERT INTO users (username) VALUES (?)
         ON CONFLICT(username) DO UPDATE SET username = excluded.username
         RETURNING id",
    )
    .bind(user)
    .fetch_one(&state.db)
    .await?;
    Ok(id)
}

#[derive(Deserialize)]
struct CreateUserBody {
    username: String,
    password: String,
}

async fn users_create(
    State(state): State<AppState>,
    Json(body): Json<CreateUserBody>,
) -> AppResult<(StatusCode, Json<Value>)> {
    let secret = expected_sync_secret(&state).ok_or_else(|| {
        AppError::NotConfigured("KOReader Sync benötigt KOREADER_SYNC_KEY oder OPDS_TOKEN.".into())
    })?;
    let secret_md5 = hex::encode(Md5::digest(secret.as_bytes()));
    if body.password != secret && !body.password.eq_ignore_ascii_case(&secret_md5) {
        return Err(AppError::Unauthorized("Ungültiger KOReader Sync-Key.".into()));
    }
    let username = body.username.trim();
    if username.is_empty() {
        return Err(AppError::bad("Benutzername erforderlich."));
    }
    sqlx::query("INSERT INTO users (username) VALUES (?) ON CONFLICT(username) DO NOTHING")
        .bind(username)
        .execute(&state.db)
        .await?;
    Ok((StatusCode::CREATED, Json(json!({ "username": username }))))
}

async fn users_auth(State(state): State<AppState>, headers: HeaderMap) -> AppResult<Json<Value>> {
    let _ = authenticate(&state, &headers).await?;
    Ok(Json(json!({ "authorized": "OK" })))
}

#[derive(Deserialize)]
struct ProgressPut {
    document: String,
    progress: String,
    percentage: f64,
    #[serde(default)]
    device: String,
    #[serde(default)]
    device_id: String,
}

#[derive(Serialize)]
struct ProgressGet {
    document: String,
    progress: String,
    percentage: f64,
    device: String,
    device_id: String,
    timestamp: i64,
}

async fn put_progress(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<ProgressPut>,
) -> AppResult<Json<Value>> {
    let user_id = authenticate(&state, &headers).await?;
    let doc = body.document.trim().to_ascii_lowercase();
    if doc.is_empty() {
        return Err(AppError::bad("Document-Hash fehlt."));
    }
    let pct = body.percentage.clamp(0.0, 1.0);
    let ts = chrono::Utc::now().timestamp();

    sqlx::query(
        "INSERT INTO koreader_sync (user_id, document, progress, percentage, device, device_id, timestamp)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, document) DO UPDATE SET
            progress = excluded.progress, percentage = excluded.percentage,
            device = excluded.device, device_id = excluded.device_id, timestamp = excluded.timestamp",
    )
    .bind(user_id)
    .bind(&doc)
    .bind(&body.progress)
    .bind(pct)
    .bind(&body.device)
    .bind(&body.device_id)
    .bind(ts)
    .execute(&state.db)
    .await?;

    // Sync percentage straight into reading_states if this file exists in our library!
    if let Some((book_id, page_count)) = sqlx::query_as::<_, (String, Option<i64>)>(
        "SELECT b.id, b.page_count FROM book_files f JOIN books b ON b.id = f.book_id
         WHERE f.koreader_hash = ? LIMIT 1",
    )
    .bind(&doc)
    .fetch_optional(&state.db)
    .await?
    {
        let current_page = page_count.map(|p| (pct * p as f64).round().clamp(0.0, p as f64) as i64);
        let new_status = if pct >= 0.98 { "read" } else { "reading" };
        let today_str = today();
        let finished_val = if new_status == "read" { Some(today_str.clone()) } else { None };
        let _ = sqlx::query(
            "INSERT INTO reading_states (user_id, book_id, status, current_page, started_at, finished_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(user_id, book_id) DO UPDATE SET
                status = CASE WHEN excluded.status = 'read' THEN 'read'
                              WHEN reading_states.status = 'unread' THEN 'reading'
                              ELSE reading_states.status END,
                current_page = COALESCE(excluded.current_page, reading_states.current_page),
                started_at = COALESCE(reading_states.started_at, excluded.started_at),
                finished_at = COALESCE(reading_states.finished_at, excluded.finished_at),
                updated_at = excluded.updated_at",
        )
        .bind(user_id)
        .bind(&book_id)
        .bind(new_status)
        .bind(current_page)
        .bind(&today_str)
        .bind(&finished_val)
        .bind(now_iso())
        .execute(&state.db)
        .await;
    }

    Ok(Json(json!({ "document": doc, "timestamp": ts })))
}

async fn get_progress(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxumPath(document): AxumPath<String>,
) -> AppResult<Json<ProgressGet>> {
    let user_id = authenticate(&state, &headers).await?;
    let doc = document.trim().to_ascii_lowercase();
    let row: Option<(String, f64, String, String, i64)> = sqlx::query_as(
        "SELECT progress, percentage, device, device_id, timestamp
         FROM koreader_sync WHERE user_id = ? AND document = ?",
    )
    .bind(user_id)
    .bind(&doc)
    .fetch_optional(&state.db)
    .await?;

    let (progress, percentage, device, device_id, timestamp) = row.ok_or(AppError::NotFound)?;
    Ok(Json(ProgressGet {
        document: doc,
        progress,
        percentage,
        device,
        device_id,
        timestamp,
    }))
}
