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

pub fn router(_max_upload_bytes: usize) -> Router<AppState> {
    Router::new()
        .route("/users/create", post(users_create))
        .route("/users/auth", get(users_auth))
        .route("/syncs/progress", put(put_progress))
        .route("/syncs/progress/{document}", get(get_progress))
        .route("/syncs/highlights", post(post_highlights))
        .route("/plugin", get(crate::koreader_plugin::update))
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

fn matches_key(provided: &str, expected: &str) -> bool {
    let md5_hex = hex::encode(Md5::digest(expected.as_bytes()));
    let prov_low = provided.to_ascii_lowercase();
    crate::util::constant_time_eq(provided.as_bytes(), expected.as_bytes())
        || crate::util::constant_time_eq(prov_low.as_bytes(), md5_hex.as_bytes())
}

async fn allow_global_legacy_token(state: &AppState) -> AppResult<bool> {
    if state.config.auth_mode == crate::config::AuthMode::Authelia {
        return Ok(false);
    }
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM users")
        .fetch_one(&state.db)
        .await?;
    Ok(count <= 1)
}

/// KOReader sends `x-auth-user` and `x-auth-key` (MD5 hex of the user's password).
/// Authenticates against the user's personal `users.sync_token` first, with fallback
/// to the legacy global `KOREADER_SYNC_KEY` / `OPDS_TOKEN` only in single-user mode (`AUTH_MODE=none`).
async fn authenticate(state: &AppState, headers: &HeaderMap) -> AppResult<i64> {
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
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::Unauthorized("Header x-auth-key fehlt.".into()))?;

    // 1. Check user's personal sync_token
    let existing: Option<(i64, Option<String>)> = sqlx::query_as(
        "SELECT id, sync_token FROM users WHERE username = ? COLLATE NOCASE",
    )
    .bind(user)
    .fetch_optional(&state.db)
    .await?;

    if let Some((uid, Some(tok))) = &existing {
        if !tok.trim().is_empty() && matches_key(key, tok) {
            return Ok(*uid);
        }
    }

    // 2. Fallback to legacy global KOREADER_SYNC_KEY / OPDS_TOKEN (single-user AUTH_MODE=none only)
    if let Some(secret) = expected_sync_secret(state) {
        if matches_key(key, secret) {
            if !allow_global_legacy_token(state).await? {
                return Err(AppError::Forbidden(
                    "Globaler KOReader Sync-Key ist im Multi-User-/Authelia-Betrieb deaktiviert. Bitte persönlichen Sync-Token verwenden.".into(),
                ));
            }
            let id: i64 = sqlx::query_scalar(
                "INSERT INTO users (username, public_profile, public_wishlist, accept_suggestions) VALUES (?, 0, 0, 0)
                 ON CONFLICT(username) DO UPDATE SET username = excluded.username
                 RETURNING id",
            )
            .bind(user)
            .fetch_one(&state.db)
            .await?;
            let _ = crate::activity::ensure_user_sync_token(&state.db, id).await;
            return Ok(id);
        }
    }

    Err(AppError::Unauthorized("Ungültiger KOReader Sync-Key.".into()))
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
    let username = body.username.trim();
    if username.is_empty() {
        return Err(AppError::bad("Benutzername erforderlich."));
    }
    let existing: Option<(i64, Option<String>)> = sqlx::query_as(
        "SELECT id, sync_token FROM users WHERE username = ? COLLATE NOCASE",
    )
    .bind(username)
    .fetch_optional(&state.db)
    .await?;

    let valid_personal = existing
        .as_ref()
        .and_then(|(_, tok)| tok.as_deref())
        .is_some_and(|t| !t.trim().is_empty() && matches_key(&body.password, t));
    let matches_global = expected_sync_secret(&state).is_some_and(|s| matches_key(&body.password, s));
    if !valid_personal {
        if matches_global {
            if !allow_global_legacy_token(&state).await? {
                return Err(AppError::Forbidden(
                    "Globaler KOReader Sync-Key ist im Multi-User-/Authelia-Betrieb deaktiviert. Bitte persönlichen Sync-Token verwenden.".into(),
                ));
            }
        } else {
            return Err(AppError::Unauthorized("Ungültiger KOReader Sync-Key.".into()));
        }
    }
    sqlx::query("INSERT INTO users (username, public_profile, public_wishlist, accept_suggestions) VALUES (?, 0, 0, 0) ON CONFLICT(username) DO NOTHING")
        .bind(username)
        .execute(&state.db)
        .await?;
    Ok((StatusCode::CREATED, Json(json!({ "username": username }))))
}

async fn record_kosync_ping(state: &AppState, user_id: i64, device: Option<&str>) {
    let clean_dev = device.map(str::trim).filter(|s| !s.is_empty());
    let _ = sqlx::query(
        "UPDATE users
         SET last_kosync_at = ?,
             last_kosync_device = COALESCE(?, last_kosync_device, 'KOReader')
         WHERE id = ?",
    )
    .bind(now_iso())
    .bind(clean_dev)
    .bind(user_id)
    .execute(&state.db)
    .await;
}

async fn users_auth(State(state): State<AppState>, headers: HeaderMap) -> AppResult<Json<Value>> {
    let uid = authenticate(&state, &headers).await?;
    record_kosync_ping(&state, uid, None).await;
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
    record_kosync_ping(&state, user_id, Some(&body.device)).await;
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
    let matched_book = sqlx::query_as::<_, (String, Option<i64>)>(
        "SELECT b.id, b.page_count FROM book_file_hashes h JOIN book_files f ON f.id = h.book_file_id JOIN books b ON b.id = f.book_id
         WHERE h.koreader_hash = ? AND b.added_by = ? LIMIT 1",
    )
    .bind(&doc)
    .bind(user_id)
    .fetch_optional(&state.db)
    .await?;

    let mut matched_book_id: Option<String> = None;
    let mut est_page: Option<i64> = None;

    if let Some((book_id, page_count)) = matched_book {
        let prev_page: Option<i64> = sqlx::query_scalar(
            "SELECT current_page FROM reading_states WHERE user_id = ? AND book_id = ?",
        )
        .bind(user_id)
        .bind(&book_id)
        .fetch_optional(&state.db)
        .await?
        .flatten();

        let current_page = page_count.map(|p| (pct * p as f64).round().clamp(0.0, p as f64) as i64);
        est_page = current_page;
        matched_book_id = Some(book_id.clone());

        let _ = crate::shelves::ensure_and_attach(&state.db, user_id, &book_id, "Kindle", "blue").await;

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

        // Reading started or finished via KOSync: automatically remove from "Als Nächstes".
        let _ = crate::shelves::remove_from_up_next(&state.db, user_id, &book_id).await;

        // Auto-record reading activity for Heatmap & Streaks when pages advance.
        let delta_pages = match (current_page, prev_page) {
            (Some(cur), Some(prev)) if cur > prev => cur - prev,
            (Some(cur), None) if cur > 0 => cur.min(200),
            _ => 0,
        };
        if delta_pages > 0 {
            let _ = crate::activity::log_reading(
                &state.db,
                user_id,
                crate::activity::ReadingLogInput {
                    book_id: Some(book_id.clone()),
                    log_date: Some(today_str),
                    pages_read: delta_pages,
                    minutes_read: 0,
                    note: if body.device.trim().is_empty() { None } else { Some(format!("KOReader ({})", body.device.trim())) },
                    update_book_progress: false,
                },
                "koreader",
            )
            .await;
        }
    }

    // Append-only history for multi-device timeline & automatic reading session detection.
    let device_label = body.device.trim();
    let _ = sqlx::query(
        "INSERT INTO koreader_sync_history (id, user_id, document, book_id, percentage, page_estimate, device, timestamp, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(crate::util::new_id())
    .bind(user_id)
    .bind(&doc)
    .bind(&matched_book_id)
    .bind(pct)
    .bind(est_page)
    .bind(device_label)
    .bind(ts)
    .bind(now_iso())
    .execute(&state.db)
    .await;

    Ok(Json(json!({ "document": doc, "timestamp": ts })))
}

async fn get_progress(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxumPath(document): AxumPath<String>,
) -> AppResult<Json<ProgressGet>> {
    let user_id = authenticate(&state, &headers).await?;
    record_kosync_ping(&state, user_id, None).await;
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

#[derive(Deserialize)]
struct HighlightsPost {
    #[serde(default)]
    document: String,
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    authors: Option<String>,
    #[serde(default)]
    device: Option<String>,
    #[serde(default)]
    highlights: Vec<crate::quotes::KoreaderHighlightInput>,
}

async fn post_highlights(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<HighlightsPost>,
) -> AppResult<Json<crate::quotes::KoreaderHighlightsReport>> {
    let user_id = authenticate(&state, &headers).await?;
    record_kosync_ping(&state, user_id, body.device.as_deref()).await;
    if body.document.trim().is_empty() && body.title.as_deref().map(str::trim).unwrap_or("").is_empty() {
        return Err(AppError::bad("Document-Hash oder Buchtitel erforderlich."));
    }
    let report = crate::quotes::sync_koreader_highlights(
        &state.db,
        user_id,
        &body.document,
        body.title.as_deref(),
        body.authors.as_deref(),
        &body.highlights,
    )
    .await?;
    Ok(Json(report))
}

// ─── PAKET 6: MULTI-DEVICE HISTORY, AUTO READING SESSIONS & LAST ACTIVE DEVICE ───

#[derive(Debug, Clone, Serialize)]
pub struct DeviceMilestone {
    pub device: String,
    pub percentage: f64,
    pub timestamp: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct AutoReadingSession {
    pub date: String,
    pub start_time: String,
    pub end_time: String,
    pub duration_minutes: i64,
    pub start_pct: f64,
    pub end_pct: f64,
    pub pages_delta: i64,
    pub device: String,
}

#[derive(Debug, Serialize)]
pub struct BookSyncHistory {
    pub last_device: Option<String>,
    pub last_synced_at: Option<i64>,
    pub last_percentage: Option<f64>,
    pub total_sessions: usize,
    pub device_milestones: Vec<DeviceMilestone>,
    pub sessions: Vec<AutoReadingSession>,
}

#[derive(sqlx::FromRow, Clone)]
struct SyncHistEvent {
    percentage: f64,
    page_estimate: Option<i64>,
    device: String,
    timestamp: i64,
}

pub async fn get_book_sync_history(
    db: &sqlx::SqlitePool,
    user_id: i64,
    book_id: &str,
) -> AppResult<BookSyncHistory> {
    let page_count: Option<i64> = sqlx::query_scalar("SELECT page_count FROM books WHERE id = ?")
        .bind(book_id)
        .fetch_optional(db)
        .await?
        .flatten();

    let events: Vec<SyncHistEvent> = sqlx::query_as(
        "SELECT percentage, page_estimate, device, timestamp
         FROM koreader_sync_history
         WHERE user_id = ?
           AND (book_id = ? OR document IN (SELECT h.koreader_hash FROM book_file_hashes h JOIN book_files f ON f.id = h.book_file_id WHERE f.book_id = ?))
         ORDER BY timestamp ASC
         LIMIT 500",
    )
    .bind(user_id)
    .bind(book_id)
    .bind(book_id)
    .fetch_all(db)
    .await?;

    // Fallback to latest koreader_sync row if history table is empty (older syncs before migration 0011)
    let fallback: Option<(f64, String, i64)> = if events.is_empty() {
        sqlx::query_as(
            "SELECT ks.percentage, ks.device, ks.timestamp
             FROM koreader_sync ks
             JOIN book_file_hashes bfh ON bfh.koreader_hash = ks.document JOIN book_files bf ON bf.id = bfh.book_file_id
             WHERE ks.user_id = ? AND bf.book_id = ?
             ORDER BY ks.timestamp DESC LIMIT 1",
        )
        .bind(user_id)
        .bind(book_id)
        .fetch_optional(db)
        .await?
    } else {
        None
    };

    Ok(summarize_sync_events(&events, fallback, page_count))
}

fn summarize_sync_events(
    events: &[SyncHistEvent],
    fallback: Option<(f64, String, i64)>,
    page_count: Option<i64>,
) -> BookSyncHistory {
    if events.is_empty() {
        if let Some((pct, dev, ts)) = fallback {
            let label = if dev.trim().is_empty() { "KOReader".to_string() } else { dev };
            return BookSyncHistory {
                last_device: Some(label.clone()),
                last_synced_at: Some(ts),
                last_percentage: Some((pct * 1000.0).round() / 10.0),
                total_sessions: 0,
                device_milestones: vec![DeviceMilestone {
                    device: label,
                    percentage: (pct * 1000.0).round() / 10.0,
                    timestamp: ts,
                }],
                sessions: Vec::new(),
            };
        }
        return BookSyncHistory {
            last_device: None,
            last_synced_at: None,
            last_percentage: None,
            total_sessions: 0,
            device_milestones: Vec::new(),
            sessions: Vec::new(),
        };
    }

    let last = events.last().unwrap();
    let norm_dev = |d: &str| {
        let t = d.trim();
        if t.is_empty() { "KOReader".to_string() } else { t.to_string() }
    };

    // Device milestones: record each device switch or final state
    let mut milestones: Vec<DeviceMilestone> = Vec::new();
    for ev in events {
        let d = norm_dev(&ev.device);
        let pct100 = (ev.percentage * 1000.0).round() / 10.0;
        if let Some(prev) = milestones.last_mut() {
            if prev.device.eq_ignore_ascii_case(&d) {
                prev.percentage = pct100;
                prev.timestamp = ev.timestamp;
                continue;
            }
        }
        milestones.push(DeviceMilestone {
            device: d,
            percentage: pct100,
            timestamp: ev.timestamp,
        });
    }
    if milestones.len() > 10 {
        let start = milestones.len() - 10;
        milestones = milestones.split_off(start);
    }

    // Group events into Reading Sessions (gap <= 45 minutes on same device)
    const MAX_GAP_SECS: i64 = 45 * 60;
    let mut groups: Vec<Vec<&SyncHistEvent>> = Vec::new();
    for ev in events {
        let can_join = groups.last().and_then(|g| g.last()).is_some_and(|prev| {
            ev.timestamp >= prev.timestamp
                && (ev.timestamp - prev.timestamp) <= MAX_GAP_SECS
                && norm_dev(&ev.device).eq_ignore_ascii_case(&norm_dev(&prev.device))
        });
        if can_join {
            groups.last_mut().unwrap().push(ev);
        } else {
            groups.push(vec![ev]);
        }
    }

    let mut sessions: Vec<AutoReadingSession> = Vec::new();
    for g in groups {
        let first = g.first().unwrap();
        let last_ev = g.last().unwrap();
        let dur_mins = ((last_ev.timestamp - first.timestamp).max(60) as f64 / 60.0).round() as i64;
        let start_pct = (first.percentage * 1000.0).round() / 10.0;
        let end_pct = (last_ev.percentage * 1000.0).round() / 10.0;
        let pages_delta = match (first.page_estimate, last_ev.page_estimate) {
            (Some(a), Some(b)) if b > a => b - a,
            _ => page_count
                .map(|p| (((last_ev.percentage - first.percentage).max(0.0)) * p as f64).round() as i64)
                .unwrap_or(0),
        };
        // Only count as a real session if there were >=2 events or meaningful progress
        if g.len() < 2 && pages_delta == 0 {
            continue;
        }
        let dt_start = chrono::DateTime::from_timestamp(first.timestamp, 0)
            .map(|d| d.with_timezone(&chrono::Local));
        let dt_end = chrono::DateTime::from_timestamp(last_ev.timestamp, 0)
            .map(|d| d.with_timezone(&chrono::Local));
        let (date, start_time, end_time) = match (dt_start, dt_end) {
            (Some(s), Some(e)) => (
                s.format("%Y-%m-%d").to_string(),
                s.format("%H:%M").to_string(),
                e.format("%H:%M").to_string(),
            ),
            _ => (today(), "00:00".into(), "00:00".into()),
        };
        sessions.push(AutoReadingSession {
            date,
            start_time,
            end_time,
            duration_minutes: dur_mins,
            start_pct,
            end_pct,
            pages_delta,
            device: norm_dev(&first.device),
        });
    }
    sessions.reverse(); // newest first
    let total_sessions = sessions.len();
    sessions.truncate(20);

    BookSyncHistory {
        last_device: Some(norm_dev(&last.device)),
        last_synced_at: Some(last.timestamp),
        last_percentage: Some((last.percentage * 1000.0).round() / 10.0),
        total_sessions,
        device_milestones: milestones,
        sessions,
    }
}

// ─── T25 & T28: SYNC-DIAGNOSE & EXPLIZITE KONFLIKTAUFLOESUNG ───

#[derive(Debug, Clone, Serialize)]
pub struct SyncReadingState {
    pub status: String,
    pub current_page: Option<i64>,
    pub current_chapter: Option<i64>,
    pub updated_at: Option<String>,
    pub last_device: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SyncDiagnosisEntry {
    pub device: String,
    pub percentage: f64,
    pub progress: Option<String>,
    pub timestamp: i64,
    pub source: String,
    pub confirmed: bool,
    pub page_estimate: Option<i64>,
    pub chapter_estimate: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SyncDiagnosis {
    pub book_id: String,
    pub page_count: Option<i64>,
    pub total_chapters: Option<usize>,
    pub has_conflict: bool,
    pub reading_state: SyncReadingState,
    pub entries: Vec<SyncDiagnosisEntry>,
}

fn norm_sync_device(raw: &str) -> String {
    let t = raw.trim();
    if t.is_empty() {
        "KOReader".to_string()
    } else {
        t.to_string()
    }
}

fn pct_to_page(pct: f64, page_count: Option<i64>) -> Option<i64> {
    page_count
        .filter(|&p| p > 0)
        .map(|p| (pct.clamp(0.0, 1.0) * p as f64).round().clamp(0.0, p as f64) as i64)
}

fn pct_to_chapter(pct: f64, total_chapters: Option<usize>) -> Option<i64> {
    total_chapters
        .filter(|&n| n > 0)
        .map(|n| ((pct.clamp(0.0, 1.0) * n as f64).floor() as i64).clamp(0, n as i64 - 1))
}

async fn load_epub_chapter_count(state: &AppState, book_id: &str) -> AppResult<Option<usize>> {
    let rel: Option<String> = sqlx::query_scalar(
        "SELECT file_path FROM book_files
         WHERE book_id = ? AND format = 'epub'
         ORDER BY uploaded_at ASC LIMIT 1",
    )
    .bind(book_id)
    .fetch_optional(&state.db)
    .await?;
    let Some(rel_path) = rel else {
        return Ok(None);
    };
    let full = state.config.books_dir().join(rel_path);
    if !full.exists() {
        return Ok(None);
    }
    let count = tokio::task::spawn_blocking(move || crate::reader::epub_chapter_count(&full))
        .await
        .ok()
        .and_then(|r| r.ok())
        .filter(|&n| n > 0);
    Ok(count)
}

pub async fn get_sync_diagnosis(
    state: &AppState,
    user_id: i64,
    book_id: &str,
) -> AppResult<SyncDiagnosis> {
    let book_page_row: Option<(Option<i64>,)> =
        sqlx::query_as("SELECT page_count FROM books WHERE id = ?")
            .bind(book_id)
            .fetch_optional(&state.db)
            .await?;
    let Some((page_count,)) = book_page_row else {
        return Err(AppError::NotFound);
    };

    let total_chapters = load_epub_chapter_count(state, book_id).await?;

    let rs_row: Option<(String, Option<i64>, Option<i64>, String)> = sqlx::query_as(
        "SELECT status, current_page, current_chapter, updated_at
         FROM reading_states WHERE user_id = ? AND book_id = ?",
    )
    .bind(user_id)
    .bind(book_id)
    .fetch_optional(&state.db)
    .await?;

    let (status, current_page, current_chapter, updated_at) = match rs_row {
        Some((s, p, c, u)) => (s, p, c, Some(u)),
        None => ("unread".to_string(), None, None, None),
    };

    let progress_rows: Vec<(String, f64, String, i64)> = sqlx::query_as(
        "SELECT ks.progress, ks.percentage, ks.device, ks.timestamp
         FROM koreader_sync ks
         JOIN book_file_hashes bfh ON bfh.koreader_hash = ks.document JOIN book_files bf ON bf.id = bfh.book_file_id
         WHERE ks.user_id = ? AND bf.book_id = ?
         ORDER BY ks.timestamp DESC",
    )
    .bind(user_id)
    .bind(book_id)
    .fetch_all(&state.db)
    .await?;

    let history_rows: Vec<(f64, Option<i64>, String, i64)> = sqlx::query_as(
        "SELECT percentage, page_estimate, device, timestamp
         FROM koreader_sync_history
         WHERE user_id = ?
           AND (book_id = ? OR document IN (
               SELECT h.koreader_hash FROM book_file_hashes h JOIN book_files f ON f.id = h.book_file_id WHERE f.book_id = ?
           ))
         ORDER BY timestamp DESC, created_at DESC
         LIMIT 100",
    )
    .bind(user_id)
    .bind(book_id)
    .bind(book_id)
    .fetch_all(&state.db)
    .await?;

    let latest_hist_dev = history_rows.first().map(|(_, _, d, ts)| (*ts, norm_sync_device(d)));
    let latest_prog_dev = progress_rows.first().map(|(_, _, d, ts)| (*ts, norm_sync_device(d)));
    let last_device = match (latest_hist_dev, latest_prog_dev) {
        (Some((th, dh)), Some((tp, dp))) => Some(if tp > th { dp } else { dh }),
        (Some((_, dh)), None) => Some(dh),
        (None, Some((_, dp))) => Some(dp),
        (None, None) => None,
    };

    let reading_state = SyncReadingState {
        status,
        current_page,
        current_chapter,
        updated_at,
        last_device,
    };

    let rs_updated_ts = reading_state
        .updated_at
        .as_deref()
        .and_then(|u| chrono::DateTime::parse_from_rfc3339(u.trim()).ok())
        .map(|dt| dt.timestamp());

    let check_confirmed = |page_est: Option<i64>, ch_est: Option<i64>, ts: i64, source: &str| -> bool {
        if reading_state.updated_at.is_none() {
            return false;
        }
        if let (Some(rs_p), Some(ep)) = (reading_state.current_page, page_est) {
            return (rs_p - ep).abs() <= 1;
        }
        if let (Some(rs_c), Some(ec)) = (reading_state.current_chapter, ch_est) {
            return rs_c == ec;
        }
        if source == "kosync_progress" && reading_state.status != "unread" {
            return rs_updated_ts.is_some_and(|u| u <= ts + 5);
        }
        false
    };

    let mut entries: Vec<SyncDiagnosisEntry> = Vec::new();
    for (progress, percentage, device, timestamp) in progress_rows {
        let pct = percentage.clamp(0.0, 1.0);
        let page_est = pct_to_page(pct, page_count);
        let ch_est = pct_to_chapter(pct, total_chapters);
        let confirmed = check_confirmed(page_est, ch_est, timestamp, "kosync_progress");
        entries.push(SyncDiagnosisEntry {
            device: norm_sync_device(&device),
            percentage: pct,
            progress: Some(progress),
            timestamp,
            source: "kosync_progress".to_string(),
            confirmed,
            page_estimate: page_est,
            chapter_estimate: ch_est,
        });
    }

    for (percentage, raw_page_est, device, timestamp) in history_rows {
        let pct = percentage.clamp(0.0, 1.0);
        let page_est = raw_page_est.or_else(|| pct_to_page(pct, page_count));
        let ch_est = pct_to_chapter(pct, total_chapters);
        let confirmed = check_confirmed(page_est, ch_est, timestamp, "kosync_history");
        entries.push(SyncDiagnosisEntry {
            device: norm_sync_device(&device),
            percentage: pct,
            progress: None,
            timestamp,
            source: "kosync_history".to_string(),
            confirmed,
            page_estimate: page_est,
            chapter_estimate: ch_est,
        });
    }

    entries.sort_by(|a, b| {
        b.timestamp
            .cmp(&a.timestamp)
            .then_with(|| (b.source == "kosync_progress").cmp(&(a.source == "kosync_progress")))
    });

    let prog_unconfirmed = entries
        .iter()
        .any(|e| e.source == "kosync_progress" && !e.confirmed);
    let latest_prog_ts = entries
        .iter()
        .filter(|e| e.source == "kosync_progress")
        .map(|e| e.timestamp)
        .max();
    let latest_hist_unconfirmed = entries
        .iter()
        .find(|e| e.source == "kosync_history")
        .is_some_and(|e| !e.confirmed && latest_prog_ts.is_none_or(|pt| e.timestamp > pt));
    let has_conflict = prog_unconfirmed || latest_hist_unconfirmed;

    Ok(SyncDiagnosis {
        book_id: book_id.to_string(),
        page_count,
        total_chapters,
        has_conflict,
        reading_state,
        entries,
    })
}

pub async fn resolve_sync_conflict(
    state: &AppState,
    user_id: i64,
    book_id: &str,
    target_source: &str,
    percentage: Option<f64>,
    current_page: Option<i64>,
    current_chapter: Option<i64>,
) -> AppResult<SyncDiagnosis> {
    let book_row: Option<(Option<i64>,)> =
        sqlx::query_as("SELECT page_count FROM books WHERE id = ?")
            .bind(book_id)
            .fetch_optional(&state.db)
            .await?;
    let Some((page_count,)) = book_row else {
        return Err(AppError::NotFound);
    };

    let source = target_source.trim().to_ascii_lowercase();
    if source.is_empty() {
        return Err(AppError::bad("Zielquelle für die Konfliktauflösung fehlt."));
    }
    if let Some(p) = current_page {
        if !(0..=100_000).contains(&p) {
            return Err(AppError::bad("Die aktuelle Seitenzahl ist ungültig."));
        }
    }
    if let Some(c) = current_chapter {
        if c < 0 {
            return Err(AppError::bad("Die Kapitelangabe ist ungültig."));
        }
    }

    let mut pct_opt = match percentage {
        Some(p) => {
            if !p.is_finite() || p < 0.0 {
                return Err(AppError::bad("Der Fortschrittswert ist ungültig."));
            }
            Some(if p > 1.0 {
                (p / 100.0).clamp(0.0, 1.0)
            } else {
                p.clamp(0.0, 1.0)
            })
        }
        None => None,
    };

    let total_chapters = load_epub_chapter_count(state, book_id).await?;

    let mut page_opt = current_page;
    let mut chapter_opt = current_chapter;

    if pct_opt.is_none() && page_opt.is_none() && chapter_opt.is_none() {
        match source.as_str() {
            "kosync_progress" => {
                let p: Option<f64> = sqlx::query_scalar(
                    "SELECT ks.percentage
                     FROM koreader_sync ks
                     JOIN book_file_hashes bfh ON bfh.koreader_hash = ks.document JOIN book_files bf ON bf.id = bfh.book_file_id
                     WHERE ks.user_id = ? AND bf.book_id = ?
                     ORDER BY ks.timestamp DESC LIMIT 1",
                )
                .bind(user_id)
                .bind(book_id)
                .fetch_optional(&state.db)
                .await?;
                pct_opt = p.map(|v| v.clamp(0.0, 1.0));
            }
            "kosync_history" => {
                let row: Option<(f64, Option<i64>)> = sqlx::query_as(
                    "SELECT percentage, page_estimate
                     FROM koreader_sync_history
                     WHERE user_id = ?
                       AND (book_id = ? OR document IN (
                           SELECT h.koreader_hash FROM book_file_hashes h JOIN book_files f ON f.id = h.book_file_id WHERE f.book_id = ?
                       ))
                     ORDER BY timestamp DESC, created_at DESC LIMIT 1",
                )
                .bind(user_id)
                .bind(book_id)
                .bind(book_id)
                .fetch_optional(&state.db)
                .await?;
                if let Some((p, est)) = row {
                    pct_opt = Some(p.clamp(0.0, 1.0));
                    page_opt = est;
                }
            }
            "reading_state" | "reader" | "manual" => {
                let row: Option<(Option<i64>, Option<i64>)> = sqlx::query_as(
                    "SELECT current_page, current_chapter
                     FROM reading_states WHERE user_id = ? AND book_id = ?",
                )
                .bind(user_id)
                .bind(book_id)
                .fetch_optional(&state.db)
                .await?;
                if let Some((pg, ch)) = row {
                    page_opt = pg;
                    chapter_opt = ch;
                }
            }
            _ => {}
        }
    }

    let resolved_pct = pct_opt
        .or_else(|| {
            chapter_opt.and_then(|ch| {
                total_chapters
                    .filter(|&n| n > 0)
                    .map(|n| ((ch + 1) as f64 / n as f64).clamp(0.0, 1.0))
            })
        })
        .or_else(|| {
            page_opt.and_then(|pg| {
                page_count
                    .filter(|&pc| pc > 0)
                    .map(|pc| (pg as f64 / pc as f64).clamp(0.0, 1.0))
            })
        });

    let resolved_page = page_opt
        .or_else(|| resolved_pct.and_then(|p| pct_to_page(p, page_count)));

    let resolved_chapter = chapter_opt
        .map(|ch| match total_chapters {
            Some(n) if n > 0 => ch.clamp(0, n as i64 - 1),
            _ => ch,
        })
        .or_else(|| resolved_pct.and_then(|p| pct_to_chapter(p, total_chapters)));

    if resolved_pct.is_none() && resolved_page.is_none() && resolved_chapter.is_none() {
        return Err(AppError::bad("Keine gültige Leseposition angegeben."));
    }

    let existing_rs: Option<(String, Option<String>, Option<String>)> = sqlx::query_as(
        "SELECT status, started_at, finished_at FROM reading_states WHERE user_id = ? AND book_id = ?",
    )
    .bind(user_id)
    .bind(book_id)
    .fetch_optional(&state.db)
    .await?;

    let (existing_status, existing_started, existing_finished) = existing_rs
        .map(|(s, st, fi)| (Some(s), st, fi))
        .unwrap_or((None, None, None));

    let is_finished = resolved_pct.is_some_and(|p| p >= 0.98)
        || matches!((resolved_page, page_count), (Some(pg), Some(pc)) if pc > 0 && pg >= pc);
    let next_status = if is_finished {
        "read".to_string()
    } else if existing_status.as_deref() == Some("read")
        || existing_status.as_deref() == Some("unread")
        || existing_status.is_none()
    {
        "reading".to_string()
    } else {
        existing_status.unwrap_or_else(|| "reading".to_string())
    };

    let today_str = today();
    let started_at = existing_started.or_else(|| Some(today_str.clone()));
    let finished_at = if next_status == "read" {
        existing_finished.or_else(|| Some(today_str))
    } else {
        None
    };
    let now = now_iso();

    sqlx::query(
        "INSERT INTO reading_states (user_id, book_id, status, current_page, current_chapter, started_at, finished_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, book_id) DO UPDATE SET
            status = excluded.status,
            current_page = COALESCE(excluded.current_page, reading_states.current_page),
            current_chapter = COALESCE(excluded.current_chapter, reading_states.current_chapter),
            started_at = COALESCE(reading_states.started_at, excluded.started_at),
            finished_at = excluded.finished_at,
            updated_at = excluded.updated_at",
    )
    .bind(user_id)
    .bind(book_id)
    .bind(&next_status)
    .bind(resolved_page)
    .bind(resolved_chapter)
    .bind(&started_at)
    .bind(&finished_at)
    .bind(&now)
    .execute(&state.db)
    .await?;

    if matches!(next_status.as_str(), "reading" | "read") {
        let _ = crate::shelves::remove_from_up_next(&state.db, user_id, book_id).await;
    }

    // When explicitly resolving to a non-kosync_progress source (e.g. reader/manual/kosync_history),
    // also align existing koreader_sync rows so subsequent diagnostics stay consistent.
    // Existing koreader_sync_history is never modified or deleted.
    if source != "kosync_progress" {
        if let Some(pct) = resolved_pct {
            let ts = chrono::Utc::now().timestamp();
            let _ = sqlx::query(
                "UPDATE koreader_sync
                 SET percentage = ?,
                     timestamp = ?,
                     progress = CASE WHEN ABS(percentage - ?) > 0.001 THEN '' ELSE progress END
                 WHERE user_id = ?
                   AND document IN (
                       SELECT h.koreader_hash FROM book_file_hashes h JOIN book_files f ON f.id = h.book_file_id
                       WHERE f.book_id = ?
                   )",
            )
            .bind(pct)
            .bind(ts)
            .bind(pct)
            .bind(user_id)
            .bind(book_id)
            .execute(&state.db)
            .await;
        }
    }

    get_sync_diagnosis(state, user_id, book_id).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn groups_kosync_history_into_sessions_and_milestones() {
        let base = 1_765_138_260i64; // arbitrary epoch
        let events = vec![
            SyncHistEvent { percentage: 0.42, page_estimate: Some(210), device: "Kobo Clara".into(), timestamp: base },
            SyncHistEvent { percentage: 0.50, page_estimate: Some(250), device: "Kobo Clara".into(), timestamp: base + 37 * 60 },
            SyncHistEvent { percentage: 0.61, page_estimate: Some(305), device: "Android Tablet".into(), timestamp: base + 5 * 3600 },
            SyncHistEvent { percentage: 0.75, page_estimate: Some(375), device: "Android Tablet".into(), timestamp: base + 5 * 3600 + 25 * 60 },
        ];
        let res = summarize_sync_events(&events, None, Some(500));
        assert_eq!(res.last_device.as_deref(), Some("Android Tablet"));
        assert_eq!(res.last_percentage, Some(75.0));
        assert_eq!(res.device_milestones.len(), 2);
        assert_eq!(res.device_milestones[0].device, "Kobo Clara");
        assert_eq!(res.device_milestones[0].percentage, 50.0);
        assert_eq!(res.device_milestones[1].device, "Android Tablet");
        assert_eq!(res.device_milestones[1].percentage, 75.0);
        assert_eq!(res.total_sessions, 2);
        assert_eq!(res.sessions[0].duration_minutes, 25);
        assert_eq!(res.sessions[0].pages_delta, 70);
        assert_eq!(res.sessions[1].duration_minutes, 37);
        assert_eq!(res.sessions[1].pages_delta, 40);
    }

    #[tokio::test]
    async fn koreader_rejects_global_key_in_authelia_and_multiuser_mode() {
        let (mut state, uid) = crate::test_support::test_state("kosync_sec").await;
        let personal_tok = crate::activity::ensure_user_sync_token(&state.db, uid).await.unwrap();

        let mut cfg = (*state.config).clone();
        cfg.auth_mode = crate::config::AuthMode::Authelia;
        cfg.koreader_sync_key = Some("global-secret".into());
        state.config = std::sync::Arc::new(cfg);

        // 1. Authelia-Modus: globaler Sync-Key wird abgelehnt (403), persönlicher Token klappt.
        let mut hdr_global = HeaderMap::new();
        hdr_global.insert("x-auth-user", "moritz".parse().unwrap());
        hdr_global.insert("x-auth-key", "global-secret".parse().unwrap());
        let res = authenticate(&state, &hdr_global).await;
        assert!(matches!(res, Err(AppError::Forbidden(_))));

        let res_create = users_create(
            State(state.clone()),
            Json(CreateUserBody { username: "attacker".into(), password: "global-secret".into() }),
        )
        .await;
        assert!(matches!(res_create, Err(AppError::Forbidden(_))));

        let mut hdr_personal = HeaderMap::new();
        hdr_personal.insert("x-auth-user", "moritz".parse().unwrap());
        hdr_personal.insert("x-auth-key", personal_tok.parse().unwrap());
        assert_eq!(authenticate(&state, &hdr_personal).await.unwrap(), uid);

        // 2. AuthMode::None + Single-User (1 Nutzer): globaler Key weiterhin erlaubt.
        let mut cfg_none = (*state.config).clone();
        cfg_none.auth_mode = crate::config::AuthMode::None;
        state.config = std::sync::Arc::new(cfg_none);
        assert_eq!(authenticate(&state, &hdr_global).await.unwrap(), uid);

        // 3. AuthMode::None + Multi-User (> 1 Nutzer): globaler Key wird abgelehnt.
        sqlx::query("INSERT INTO users (username, display_name) VALUES ('ben', 'Ben')")
            .execute(&state.db)
            .await
            .unwrap();
        let res_multi = authenticate(&state, &hdr_global).await;
        assert!(matches!(res_multi, Err(AppError::Forbidden(_))));
    }

    #[tokio::test]
    async fn koreader_highlights_endpoint_authenticates_with_personal_sync_token() {
        let (state, uid) = crate::test_support::test_state("kosync_hl_api").await;
        let personal_tok = crate::activity::ensure_user_sync_token(&state.db, uid).await.unwrap();
        let md5_tok = hex::encode(Md5::digest(personal_tok.as_bytes()));

        let mut tx = state.db.begin().await.unwrap();
        let book_id = crate::books::insert(
            &mut tx,
            &crate::books::BookInput { title: "Der Steppenwolf".into(), ..Default::default() }
                .normalized()
                .unwrap(),
            uid,
        )
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO book_files (id, book_id, format, file_path, original_name, file_size, sha256, koreader_hash, uploaded_at)
             VALUES (?, ?, 'epub', 'steppenwolf.epub', 'steppenwolf.epub', 512, 'sha2', 'deadbeef1234', ?)",
        )
        .bind(crate::util::new_id())
        .bind(&book_id)
        .bind(now_iso())
        .execute(&mut *tx)
        .await
        .unwrap();
        tx.commit().await.unwrap();

        let app = Router::new()
            .nest("/koreader", router(state.config.max_upload_bytes))
            .with_state(state.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let srv = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let client = reqwest::Client::new();
        let url = format!("http://{addr}/koreader/syncs/highlights");
        let payload = json!({
            "document": "deadbeef1234",
            "device": "Kobo Libra",
            "highlights": [
                {
                    "text": "Nur für Verrückte.",
                    "note": "Eintritt kostet den Verstand",
                    "chapter": "Tractat",
                    "page": 88,
                    "external_id": "hl-88"
                }
            ]
        });

        // 1. Missing auth -> 401
        let r_unauth = client.post(&url).json(&payload).send().await.unwrap();
        assert_eq!(r_unauth.status(), reqwest::StatusCode::UNAUTHORIZED);

        // 2. Valid personal sync_token (MD5 hex, just like KOReader sends) -> 200 OK
        let r_ok = client
            .post(&url)
            .header("x-auth-user", "moritz")
            .header("x-auth-key", &md5_tok)
            .json(&payload)
            .send()
            .await
            .unwrap();
        assert_eq!(r_ok.status(), reqwest::StatusCode::OK);
        let body: Value = r_ok.json().await.unwrap();
        assert_eq!(body["ok"], true);
        assert_eq!(body["book_id"], book_id);
        assert_eq!(body["imported"], 1);
        assert_eq!(body["updated"], 0);
        assert_eq!(body["skipped"], 0);

        // 3. Second identical POST -> idempotent skip
        let r_dup = client
            .post(&url)
            .header("x-auth-user", "moritz")
            .header("x-auth-key", &md5_tok)
            .json(&payload)
            .send()
            .await
            .unwrap();
        assert_eq!(r_dup.status(), reqwest::StatusCode::OK);
        let body2: Value = r_dup.json().await.unwrap();
        assert_eq!(body2["imported"], 0);
        assert_eq!(body2["skipped"], 1);

        // 4. last_kosync_device was updated
        let last_dev: Option<String> =
            sqlx::query_scalar("SELECT last_kosync_device FROM users WHERE id = ?")
                .bind(uid)
                .fetch_one(&state.db)
                .await
                .unwrap();
        assert_eq!(last_dev.as_deref(), Some("Kobo Libra"));

        srv.abort();
    }

    fn write_test_epub(path: &Path, chapter_count: usize) {
        use std::io::Write;
        use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).unwrap();
        }
        let file = File::create(path).unwrap();
        let mut zip = ZipWriter::new(file);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);

        zip.start_file("META-INF/container.xml", opts).unwrap();
        zip.write_all(
            br#"<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>"#,
        )
        .unwrap();

        let mut manifest_items = String::new();
        let mut spine_items = String::new();
        for i in 0..chapter_count {
            let fname = format!("ch{i}.xhtml");
            manifest_items.push_str(&format!(
                "<item id=\"c{i}\" href=\"{fname}\" media-type=\"application/xhtml+xml\"/>\n"
            ));
            spine_items.push_str(&format!("<itemref idref=\"c{i}\"/>\n"));
        }
        let opf = format!(
            "<?xml version=\"1.0\" encoding=\"utf-8\"?>
<package xmlns=\"http://www.idpf.org/2007/opf\" version=\"2.0\">
  <metadata xmlns:dc=\"http://purl.org/dc/elements/1.1/\"><dc:title>Test EPUB</dc:title></metadata>
  <manifest>{manifest_items}</manifest>
  <spine>{spine_items}</spine>
</package>"
        );
        zip.start_file("OEBPS/content.opf", opts).unwrap();
        zip.write_all(opf.as_bytes()).unwrap();

        for i in 0..chapter_count {
            let fname = format!("OEBPS/ch{i}.xhtml");
            let html = format!(
                "<html><body><h1>Kapitel {}</h1><p>Inhalt</p></body></html>",
                i + 1
            );
            zip.start_file(fname, opts).unwrap();
            zip.write_all(html.as_bytes()).unwrap();
        }
        zip.finish().unwrap();
    }

    #[tokio::test]
    async fn sync_diagnosis_reports_reading_state_and_kosync_entries() {
        let (state, uid) = crate::test_support::test_state("sync_diag").await;
        let mut tx = state.db.begin().await.unwrap();
        let book_id = crate::books::insert(
            &mut tx,
            &crate::books::BookInput {
                title: "Sync Diagnose".into(),
                page_count: Some(400),
                ..Default::default()
            }
            .normalized()
            .unwrap(),
            uid,
        )
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO book_files (id, book_id, format, file_path, original_name, file_size, sha256, koreader_hash, uploaded_at)
             VALUES ('bf_diag', ?, 'epub', 'diag.epub', 'diag.epub', 100, 'sha_diag', 'hash_diag', ?)",
        )
        .bind(&book_id)
        .bind(now_iso())
        .execute(&mut *tx)
        .await
        .unwrap();
        tx.commit().await.unwrap();

        let t1 = 1_765_100_000i64;
        let t2 = t1 + 600;
        sqlx::query(
            "INSERT INTO koreader_sync (user_id, document, progress, percentage, device, device_id, timestamp)
             VALUES (?, 'hash_diag', '/body/DocFragment[4]/p[1]', 0.40, 'Kobo Clara', 'dev1', ?)",
        )
        .bind(uid)
        .bind(t2)
        .execute(&state.db)
        .await
        .unwrap();

        sqlx::query(
            "INSERT INTO koreader_sync_history (id, user_id, document, book_id, percentage, page_estimate, device, timestamp, created_at)
             VALUES ('h1', ?, 'hash_diag', ?, 0.20, 80, 'Kobo Clara', ?, '2026-12-01T10:00:00Z'),
                    ('h2', ?, 'hash_diag', ?, 0.40, 160, 'Kobo Clara', ?, '2026-12-01T10:10:00Z')",
        )
        .bind(uid)
        .bind(&book_id)
        .bind(t1)
        .bind(uid)
        .bind(&book_id)
        .bind(t2)
        .execute(&state.db)
        .await
        .unwrap();

        sqlx::query(
            "INSERT INTO reading_states (user_id, book_id, status, current_page, current_chapter, updated_at)
             VALUES (?, ?, 'reading', 160, 2, ?)",
        )
        .bind(uid)
        .bind(&book_id)
        .bind(now_iso())
        .execute(&state.db)
        .await
        .unwrap();

        let diag = get_sync_diagnosis(&state, uid, &book_id).await.unwrap();
        assert_eq!(diag.reading_state.current_page, Some(160));
        assert_eq!(diag.reading_state.current_chapter, Some(2));
        assert_eq!(diag.reading_state.last_device.as_deref(), Some("Kobo Clara"));
        assert!(!diag.has_conflict);
        assert_eq!(diag.entries.len(), 3);
        let prog = diag
            .entries
            .iter()
            .find(|e| e.source == "kosync_progress")
            .unwrap();
        assert_eq!(prog.progress.as_deref(), Some("/body/DocFragment[4]/p[1]"));
        assert!(prog.confirmed);
        assert_eq!(prog.timestamp, t2);
        let old_hist = diag
            .entries
            .iter()
            .find(|e| e.source == "kosync_history" && e.timestamp == t1)
            .unwrap();
        assert!(!old_hist.confirmed);

        // Diverging local page creates a sync conflict
        sqlx::query("UPDATE reading_states SET current_page = 280 WHERE user_id = ? AND book_id = ?")
            .bind(uid)
            .bind(&book_id)
            .execute(&state.db)
            .await
            .unwrap();
        let diag_conflict = get_sync_diagnosis(&state, uid, &book_id).await.unwrap();
        assert!(diag_conflict.has_conflict);
        assert!(!diag_conflict
            .entries
            .iter()
            .find(|e| e.source == "kosync_progress")
            .unwrap()
            .confirmed);

        let _ = std::fs::remove_dir_all(&state.config.data_dir);
    }

    #[tokio::test]
    async fn resolve_sync_conflict_updates_position_with_epub_chapters_and_preserves_history() {
        let (state, uid) = crate::test_support::test_state("sync_resolve").await;
        let rel_epub = "resolve_book/book.epub";
        write_test_epub(&state.config.books_dir().join(rel_epub), 4);

        let mut tx = state.db.begin().await.unwrap();
        let book_id = crate::books::insert(
            &mut tx,
            &crate::books::BookInput {
                title: "Konfliktaufloesung EPUB".into(),
                page_count: Some(400),
                ..Default::default()
            }
            .normalized()
            .unwrap(),
            uid,
        )
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO book_files (id, book_id, format, file_path, original_name, file_size, sha256, koreader_hash, uploaded_at)
             VALUES ('bf_res', ?, 'epub', ?, 'book.epub', 100, 'sha_res', 'hash_res', ?)",
        )
        .bind(&book_id)
        .bind(rel_epub)
        .bind(now_iso())
        .execute(&mut *tx)
        .await
        .unwrap();
        tx.commit().await.unwrap();

        let t1 = 1_765_200_000i64;
        let t2 = t1 + 300;
        sqlx::query(
            "INSERT INTO koreader_sync (user_id, document, progress, percentage, device, device_id, timestamp)
             VALUES (?, 'hash_res', '/body/DocFragment[3]/p[1]', 0.50, 'Kobo Libra', 'dev2', ?)",
        )
        .bind(uid)
        .bind(t2)
        .execute(&state.db)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO koreader_sync_history (id, user_id, document, book_id, percentage, page_estimate, device, timestamp, created_at)
             VALUES ('hr1', ?, 'hash_res', ?, 0.25, 100, 'Kobo Libra', ?, '2026-12-02T10:00:00Z'),
                    ('hr2', ?, 'hash_res', ?, 0.50, 200, 'Kobo Libra', ?, '2026-12-02T10:05:00Z')",
        )
        .bind(uid)
        .bind(&book_id)
        .bind(t1)
        .bind(uid)
        .bind(&book_id)
        .bind(t2)
        .execute(&state.db)
        .await
        .unwrap();

        // Explicit conflict resolution from kosync_progress (50% -> page 200, chapter 2 of 4)
        let res1 = resolve_sync_conflict(
            &state,
            uid,
            &book_id,
            "kosync_progress",
            Some(0.50),
            None,
            None,
        )
        .await
        .unwrap();
        assert_eq!(res1.total_chapters, Some(4));
        assert_eq!(res1.reading_state.current_page, Some(200));
        assert_eq!(res1.reading_state.current_chapter, Some(2));
        assert_eq!(res1.reading_state.status, "reading");
        assert!(!res1.has_conflict);

        let hist_count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM koreader_sync_history WHERE user_id = ? AND book_id = ?",
        )
        .bind(uid)
        .bind(&book_id)
        .fetch_one(&state.db)
        .await
        .unwrap();
        assert_eq!(hist_count, 2);

        // Explicit conflict resolution from Browser Reader (chapter 3 of 4 -> 100% / page 400 / read)
        let res2 = resolve_sync_conflict(
            &state,
            uid,
            &book_id,
            "reader",
            None,
            None,
            Some(3),
        )
        .await
        .unwrap();
        assert_eq!(res2.reading_state.current_chapter, Some(3));
        assert_eq!(res2.reading_state.current_page, Some(400));
        assert_eq!(res2.reading_state.status, "read");
        assert!(!res2.has_conflict);

        // Existing koreader_sync_history is preserved intact
        let hist_count_after: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM koreader_sync_history WHERE user_id = ? AND book_id = ?",
        )
        .bind(uid)
        .bind(&book_id)
        .fetch_one(&state.db)
        .await
        .unwrap();
        assert_eq!(hist_count_after, 2);

        let _ = std::fs::remove_dir_all(&state.config.data_dir);
    }
}
