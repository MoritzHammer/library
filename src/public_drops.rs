//! Public E-Book Drop-Box & Multi-Book Request workflow.
//!
//! Strictly isolated from the main library (`books` / `book_files`):
//! - Unauthenticated visitors on `/` (when no user is selected) can submit multi-book
//!   requests (title + author) and download admin-dropped files individually or as a ZIP.
//! - The configured admin (`ADMIN_USER`, default `moritz`) receives notifications
//!   like book suggestions and can upload files via drag & drop or folder picker under Tools.
//!   Non-`.mobi` files trigger an explicit warning (recommended format for external Kindles).

use std::{
    collections::HashSet,
    io::{Cursor, Write},
    net::SocketAddr,
    path::Path,
    time::{Duration, Instant},
};

use axum::{
    body::Body,
    extract::{ConnectInfo, Extension, Multipart, Path as AxumPath, Query, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::{FromRow, SqlitePool};
use tokio::io::AsyncWriteExt;
use tokio_util::io::ReaderStream;
use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

use crate::{
    auth::CurrentUser,
    error::{AppError, AppResult},
    state::AppState,
    util::{clean, constant_time_eq, content_disposition_attachment, new_id, now_iso},
};

const RATE_WINDOW: Duration = Duration::from_secs(600);
const RATE_MAX_REQUESTS: usize = 20;

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct PublicBookRequest {
    pub id: String,
    pub requester_name: Option<String>,
    pub title: String,
    pub author: Option<String>,
    pub note: Option<String>,
    pub status: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct PublicDropFile {
    pub id: String,
    pub title: String,
    pub author: Option<String>,
    pub format: String,
    pub is_mobi: bool,
    pub original_name: String,
    #[serde(skip_serializing)]
    pub storage_path: String,
    pub file_size: i64,
    pub created_at: String,
}

#[derive(Debug, Deserialize)]
pub struct RequestedBookItem {
    pub title: String,
    pub author: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct SubmitPublicRequestsBody {
    pub requester_name: Option<String>,
    pub note: Option<String>,
    pub website: Option<String>,
    pub books: Vec<RequestedBookItem>,
}

#[derive(Debug, Serialize)]
pub struct AdminUploadItemResult {
    pub filename: String,
    pub ok: bool,
    pub is_mobi: bool,
    pub warning: Option<String>,
    pub error: Option<String>,
    pub file: Option<PublicDropFile>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateRequestBody {
    pub status: String,
}

fn require_admin(state: &AppState, user: &CurrentUser) -> AppResult<()> {
    if !state.config.is_admin(&user.username) {
        return Err(AppError::Forbidden("Nur für den Admin erlaubt.".into()));
    }
    Ok(())
}

fn client_ip(state: &AppState, headers: &HeaderMap, peer: SocketAddr) -> String {
    let peer_ip = peer.ip().to_canonical();
    let trust_forwarded = state.config.trusted_proxies.is_empty()
        || state.config.trusted_proxies.iter().any(|net| net.contains(&peer_ip));
    if trust_forwarded {
        if let Some(raw) = headers.get("x-forwarded-for").and_then(|v| v.to_str().ok()) {
            if let Some(first) = raw.split(',').next().map(str::trim).filter(|s| !s.is_empty()) {
                return first.to_string();
            }
        }
        if let Some(raw) = headers.get("x-real-ip").and_then(|v| v.to_str().ok()) {
            let t = raw.trim();
            if !t.is_empty() {
                return t.to_string();
            }
        }
    }
    peer_ip.to_string()
}

async fn check_rate_limit_bucket(state: &AppState, key: &str, max_reqs: usize) -> AppResult<()> {
    let now = Instant::now();
    let mut map = state.suggestion_limiter.write().await;
    let list = map.entry(key.to_string()).or_default();
    list.retain(|&ts| now.duration_since(ts) < RATE_WINDOW);
    if list.len() >= max_reqs {
        return Err(AppError::bad(
            "Zu viele Anfragen in kurzer Zeit. Bitte versuche es in ein paar Minuten erneut.",
        ));
    }
    list.push(now);
    Ok(())
}

async fn check_rate_limit(state: &AppState, ip: &str) -> AppResult<()> {
    check_rate_limit_bucket(state, &format!("drop:{ip}"), RATE_MAX_REQUESTS).await
}

fn clean_filename_stem(raw_name: &str) -> String {
    let base = Path::new(raw_name)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("E-Book");
    let stem = Path::new(base)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(base);
    let cleaned = stem.replace('_', " ").trim().to_string();
    if cleaned.is_empty() {
        "E-Book".into()
    } else {
        cleaned.chars().take(180).collect()
    }
}

fn file_extension_lower(raw_name: &str) -> String {
    Path::new(raw_name)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.trim().to_ascii_lowercase())
        .filter(|e| !e.is_empty() && e.len() <= 16 && e.chars().all(|c| c.is_ascii_alphanumeric()))
        .unwrap_or_default()
}

fn is_ignored_sidecar(raw_name: &str) -> bool {
    let base = Path::new(raw_name)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if base.is_empty() || base.starts_with('.') || base == "thumbs.db" || base == "desktop.ini" {
        return true;
    }
    let ext = file_extension_lower(&base);
    matches!(
        ext.as_str(),
        "sdr" | "mbp" | "mbp1" | "mbs" | "apnx" | "phl" | "tan" | "ea" | "han" | "yjr" | "yjf" | "jpg" | "jpeg" | "png" | "gif" | "webp" | "opf" | "ncx" | "nfo"
    )
}

fn mime_for_ext(ext: &str) -> &'static str {
    match ext {
        "mobi" | "prc" => "application/x-mobipocket-ebook",
        "epub" => "application/epub+zip",
        "azw3" | "azw" => "application/vnd.amazon.ebook",
        "pdf" => "application/pdf",
        _ => "application/octet-stream",
    }
}

fn sanitize_zip_entry_name(name: &str, used: &mut HashSet<String>) -> String {
    let base = Path::new(name)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("ebook.mobi");
    let safe: String = base
        .chars()
        .map(|c| if matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') || c.is_control() { '_' } else { c })
        .collect();
    let trimmed = safe.trim().trim_matches('.');
    let candidate = if trimmed.is_empty() { "ebook.mobi".to_string() } else { trimmed.to_string() };
    let low = candidate.to_ascii_lowercase();
    if used.insert(low) {
        return candidate;
    }
    let stem = Path::new(&candidate).file_stem().and_then(|s| s.to_str()).unwrap_or("ebook");
    let ext = Path::new(&candidate).extension().and_then(|s| s.to_str());
    for i in 2..=999 {
        let next = match ext {
            Some(e) if !e.is_empty() => format!("{stem} ({i}).{e}"),
            _ => format!("{stem} ({i})"),
        };
        if used.insert(next.to_ascii_lowercase()) {
            return next;
        }
    }
    format!("{}_{}", new_id(), candidate)
}

pub async fn count_open_requests(db: &SqlitePool) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM public_book_requests WHERE status = 'open'")
        .fetch_one(db)
        .await
        .unwrap_or(0)
}

pub async fn list_drop_files_db(db: &SqlitePool) -> AppResult<Vec<PublicDropFile>> {
    let rows: Vec<PublicDropFile> = sqlx::query_as(
        "SELECT id, title, author, format, is_mobi, original_name, storage_path, file_size, created_at
         FROM public_drop_files
         ORDER BY created_at DESC",
    )
    .fetch_all(db)
    .await?;
    Ok(rows)
}

pub async fn list_requests_db(db: &SqlitePool) -> AppResult<Vec<PublicBookRequest>> {
    let rows: Vec<PublicBookRequest> = sqlx::query_as(
        "SELECT id, requester_name, title, author, note, status, created_at, updated_at
         FROM public_book_requests
         ORDER BY CASE WHEN status = 'open' THEN 0 ELSE 1 END, created_at DESC
         LIMIT 200",
    )
    .fetch_all(db)
    .await?;
    Ok(rows)
}

pub async fn create_requests_db(
    db: &SqlitePool,
    body: SubmitPublicRequestsBody,
) -> AppResult<Vec<PublicBookRequest>> {
    if body.website.as_deref().is_some_and(|w| !w.trim().is_empty()) {
        return Err(AppError::bad("Ungültige Anfrage."));
    }
    let requester_name = clean(body.requester_name).map(|s| s.chars().take(80).collect::<String>());
    let note = clean(body.note).map(|s| s.chars().take(500).collect::<String>());

    let mut cleaned_books: Vec<(String, Option<String>)> = Vec::new();
    for item in body.books.into_iter().take(20) {
        let title = item.title.trim().to_string();
        if title.is_empty() {
            continue;
        }
        let title: String = title.chars().take(200).collect();
        let author = clean(item.author).map(|s| s.chars().take(160).collect::<String>());
        cleaned_books.push((title, author));
    }

    if cleaned_books.is_empty() {
        return Err(AppError::bad("Bitte gib mindestens einen Buchtitel an."));
    }

    let now = now_iso();
    let mut created = Vec::with_capacity(cleaned_books.len());
    for (title, author) in cleaned_books {
        let id = new_id();
        sqlx::query(
            "INSERT INTO public_book_requests
                (id, requester_name, title, author, note, status, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, 'open', ?, ?)",
        )
        .bind(&id)
        .bind(&requester_name)
        .bind(&title)
        .bind(&author)
        .bind(&note)
        .bind(&now)
        .bind(&now)
        .execute(db)
        .await?;

        created.push(PublicBookRequest {
            id,
            requester_name: requester_name.clone(),
            title,
            author,
            note: note.clone(),
            status: "open".into(),
            created_at: now.clone(),
            updated_at: now.clone(),
        });
    }
    Ok(created)
}

pub async fn store_drop_file(
    state: &AppState,
    uploaded_by: Option<i64>,
    original_name: &str,
    bytes: &[u8],
) -> AppResult<AdminUploadItemResult> {
    let base_name = Path::new(original_name)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("ebook")
        .trim()
        .to_string();

    if bytes.is_empty() {
        return Ok(AdminUploadItemResult {
            filename: base_name,
            ok: false,
            is_mobi: false,
            warning: None,
            error: Some("Datei ist leer.".into()),
            file: None,
        });
    }

    let ext = file_extension_lower(&base_name);
    let id = new_id();
    let stored_rel = if ext.is_empty() {
        id.clone()
    } else {
        format!("{id}.{ext}")
    };
    let dir = state.config.public_drops_dir();
    tokio::fs::create_dir_all(&dir).await?;
    let abs_path = dir.join(&stored_rel);

    let mut f = tokio::fs::File::create(&abs_path).await?;
    f.write_all(bytes).await?;
    f.flush().await?;
    drop(f);

    // Best-effort metadata extraction for e-books without touching the main library.
    let path_for_parse = abs_path.clone();
    let name_for_parse = base_name.clone();
    let page_chars = state.config.page_chars;
    let parsed = tokio::task::spawn_blocking(move || {
        let detected = crate::ebook::detect(&path_for_parse, &name_for_parse);
        let meta = detected.and_then(|fmt| crate::ebook::extract(&path_for_parse, fmt, page_chars).ok());
        (detected, meta)
    })
    .await
    .ok();

    let (detected_fmt, meta) = parsed.unwrap_or((None, None));
    let format_str = if !ext.is_empty() {
        ext.clone()
    } else if let Some(fmt) = detected_fmt {
        fmt.as_str().to_string()
    } else {
        "bin".to_string()
    };

    let is_mobi = ext == "mobi" || (ext.is_empty() && detected_fmt == Some(crate::ebook::Format::Mobi));
    let warning = if is_mobi {
        None
    } else {
        let shown = if ext.is_empty() {
            "ohne .mobi-Endung".to_string()
        } else {
            format!(".{ext}")
        };
        Some(format!(
            "Warnung: „{base_name}“ ist keine .mobi-Datei ({shown}). Für fremde Kindles werden .mobi-Dateien empfohlen."
        ))
    };

    let title = meta
        .as_ref()
        .and_then(|m| m.title.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(200).collect::<String>())
        .unwrap_or_else(|| clean_filename_stem(&base_name));
    let author = meta
        .as_ref()
        .map(|m| m.authors.join(", "))
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(160).collect::<String>());

    let file_size = bytes.len() as i64;
    let now = now_iso();

    sqlx::query(
        "INSERT INTO public_drop_files
            (id, title, author, format, is_mobi, original_name, storage_path, file_size, uploaded_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(&title)
    .bind(&author)
    .bind(&format_str)
    .bind(is_mobi)
    .bind(&base_name)
    .bind(&stored_rel)
    .bind(file_size)
    .bind(uploaded_by)
    .bind(&now)
    .execute(&state.db)
    .await?;

    let rec = PublicDropFile {
        id,
        title,
        author,
        format: format_str,
        is_mobi,
        original_name: base_name.clone(),
        storage_path: stored_rel,
        file_size,
        created_at: now,
    };

    Ok(AdminUploadItemResult {
        filename: base_name,
        ok: true,
        is_mobi,
        warning,
        error: None,
        file: Some(rec),
    })
}

pub async fn build_all_drops_zip(state: &AppState) -> AppResult<Vec<u8>> {
    let files = list_drop_files_db(&state.db).await?;
    if files.is_empty() {
        return Err(AppError::NotFound);
    }
    let drops_dir = state.config.public_drops_dir();

    let zip_bytes = tokio::task::spawn_blocking(move || -> anyhow::Result<Vec<u8>> {
        let mut cursor = Cursor::new(Vec::new());
        {
            let mut zip = ZipWriter::new(&mut cursor);
            let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
            let mut used = HashSet::new();
            let mut written = 0usize;

            for item in &files {
                let path = drops_dir.join(&item.storage_path);
                let Ok(data) = std::fs::read(&path) else {
                    continue;
                };
                let entry_name = sanitize_zip_entry_name(&item.original_name, &mut used);
                zip.start_file(entry_name, opts)?;
                zip.write_all(&data)?;
                written += 1;
            }
            if written == 0 {
                anyhow::bail!("no readable files on disk");
            }
            zip.finish()?;
        }
        Ok(cursor.into_inner())
    })
    .await
    .map_err(|_| AppError::Internal(anyhow::anyhow!("ZIP-Task abgebrochen")))?
    .map_err(|_| AppError::NotFound)?;

    Ok(zip_bytes)
}

// ─── PUBLIC DROPS ACCESS & PIN ───

#[derive(Debug, Deserialize, Default)]
pub struct DropsPinQuery {
    pub pin: Option<String>,
}

fn is_drops_pin_valid(state: &AppState, headers: &HeaderMap, query_pin: Option<&str>) -> bool {
    if let Some(expected) = state.config.public_drops_pin.as_deref() {
        let candidate = headers
            .get("x-drops-pin")
            .and_then(|v| v.to_str().ok())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .or_else(|| query_pin.map(str::trim).filter(|s| !s.is_empty()));
        let Some(given) = candidate else {
            return false;
        };
        return constant_time_eq(given.as_bytes(), expected.as_bytes());
    }
    state.config.public_drops_allow_anonymous
}

fn require_public_drops_access(
    state: &AppState,
    headers: &HeaderMap,
    query_pin: Option<&str>,
) -> AppResult<()> {
    if !state.config.public_drops_public_enabled() {
        return Err(AppError::Forbidden(
            "Die öffentliche E-Book-Ablage ist ohne PIN oder Anmeldung deaktiviert.".into(),
        ));
    }
    if !is_drops_pin_valid(state, headers, query_pin) {
        return Err(AppError::Forbidden(
            "Bitte gültige PIN für die öffentliche E-Book-Ablage eingeben.".into(),
        ));
    }
    Ok(())
}

async fn serve_drop_file(state: &AppState, id: &str) -> AppResult<Response> {
    let item: PublicDropFile = sqlx::query_as(
        "SELECT id, title, author, format, is_mobi, original_name, storage_path, file_size, created_at
         FROM public_drop_files WHERE id = ?",
    )
    .bind(id)
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;

    let abs = state.config.public_drops_dir().join(&item.storage_path);
    let file = tokio::fs::File::open(&abs).await.map_err(|_| AppError::NotFound)?;
    let mime = mime_for_ext(&item.format);
    let disp = content_disposition_attachment(&item.original_name, &item.format);

    let stream = ReaderStream::new(file);
    let body = Body::from_stream(stream);
    let mut resp = Response::new(body);
    let hdrs = resp.headers_mut();
    hdrs.insert(header::CONTENT_TYPE, HeaderValue::from_static(mime));
    if let Ok(v) = HeaderValue::from_str(&disp) {
        hdrs.insert(header::CONTENT_DISPOSITION, v);
    }
    hdrs.insert(header::CACHE_CONTROL, HeaderValue::from_static("private, no-store"));
    Ok(resp)
}

async fn serve_drops_zip(state: &AppState) -> AppResult<Response> {
    let zip_bytes = build_all_drops_zip(state).await?;
    let disp = content_disposition_attachment("bibliothek-ebooks.zip", "zip");
    let mut resp = (StatusCode::OK, zip_bytes).into_response();
    let hdrs = resp.headers_mut();
    hdrs.insert(header::CONTENT_TYPE, HeaderValue::from_static("application/zip"));
    if let Ok(v) = HeaderValue::from_str(&disp) {
        hdrs.insert(header::CONTENT_DISPOSITION, v);
    }
    hdrs.insert(header::CACHE_CONTROL, HeaderValue::from_static("private, no-store"));
    Ok(resp)
}

// ─── PUBLIC HTTP HANDLERS ───

pub async fn list_public_drops(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<DropsPinQuery>,
) -> AppResult<Json<Value>> {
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
    require_public_drops_access(&state, &headers, q.pin.as_deref())?;
    let ip = client_ip(&state, &headers, peer);
    check_rate_limit(&state, &ip).await?;
    let items = create_requests_db(&state.db, body).await?;
    tracing::info!(count = items.len(), "public book requests submitted");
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
    headers: HeaderMap,
    Query(q): Query<DropsPinQuery>,
    AxumPath(id): AxumPath<String>,
) -> AppResult<Response> {
    require_public_drops_access(&state, &headers, q.pin.as_deref())?;
    serve_drop_file(&state, &id).await
}

pub async fn download_public_drops_zip(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Query(q): Query<DropsPinQuery>,
) -> AppResult<Response> {
    require_public_drops_access(&state, &headers, q.pin.as_deref())?;
    let ip = client_ip(&state, &headers, peer);
    check_rate_limit_bucket(&state, &format!("dropzip:{ip}"), 15).await?;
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
            state.config.annas_enabled,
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
    let mut results: Vec<AdminUploadItemResult> = Vec::new();

    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|_| AppError::bad("Upload konnte nicht gelesen werden."))?
    {
        let raw_name = field.file_name().unwrap_or("").to_string();
        if raw_name.trim().is_empty() || is_ignored_sidecar(&raw_name) {
            continue;
        }
        let data = field
            .bytes()
            .await
            .map_err(|_| AppError::bad("Datei konnte nicht gelesen werden."))?;
        let res = store_drop_file(&state, Some(user.id), &raw_name, &data).await?;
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

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;
    use std::sync::Arc;
    use tokio::sync::Semaphore;

    async fn test_state(tag: &str) -> AppState {
        let db = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::migrate!("./migrations").run(&db).await.unwrap();

        let dir = std::env::temp_dir().join(format!("lib_public_drops_{tag}_{}", new_id()));
        let cfg = crate::config::Config {
            bind_addr: "127.0.0.1:0".into(),
            data_dir: dir,
            database_url: "sqlite::memory:".into(),
            auth_mode: crate::config::AuthMode::None,
            header_user: axum::http::HeaderName::from_static("remote-user"),
            header_name: axum::http::HeaderName::from_static("remote-name"),
            header_email: axum::http::HeaderName::from_static("remote-email"),
            default_user: "moritz".into(),
            admin_user: "moritz".into(),
            trusted_proxies: Vec::new(),
            google_api_key: None,
            annas_enabled: false,
            annas_base_url: None,
            annas_secret_key: None,
            max_upload_bytes: 1024 * 1024,
            page_chars: 1800,
            allow_private_urls: false,
            ingest_interval_secs: 0,
            opds_token: None,
            hardcover_api_key: None,
            koreader_sync_key: None,
            public_drops_pin: None,
            public_drops_allow_anonymous: false,
            ebook_convert_bin: None,
        };
        AppState {
            db,
            config: Arc::new(cfg),
            http: reqwest::Client::new(),
            user_cache: Arc::default(),
            suggestion_limiter: Arc::default(),
            cover_semaphore: Arc::new(Semaphore::new(2)),
            circle_tx: tokio::sync::broadcast::channel(16).0,
        }
    }

    fn admin_user() -> CurrentUser {
        CurrentUser {
            id: 1,
            username: "moritz".into(),
            display_name: Some("Moritz".into()),
        }
    }

    fn loopback_peer() -> ConnectInfo<SocketAddr> {
        ConnectInfo("127.0.0.1:12345".parse().unwrap())
    }

    fn sample_request_body() -> SubmitPublicRequestsBody {
        SubmitPublicRequestsBody {
            requester_name: Some("Lisa".into()),
            note: None,
            website: None,
            books: vec![RequestedBookItem {
                title: "Der Prozess".into(),
                author: Some("Franz Kafka".into()),
            }],
        }
    }

    #[tokio::test]
    async fn multi_book_requests_mobi_warnings_and_zip_download() {
        let state = test_state("e2e").await;

        assert!(state.config.is_admin("moritz"));
        assert!(state.config.is_admin("Moritz"));
        assert!(!state.config.is_admin("anna"));

        // 1. Visitor submits 2 requested books in one go.
        let reqs = create_requests_db(
            &state.db,
            SubmitPublicRequestsBody {
                requester_name: Some("Lisa".into()),
                note: Some("Für den Urlaub".into()),
                website: None,
                books: vec![
                    RequestedBookItem {
                        title: "Der Schwarm".into(),
                        author: Some("Frank Schätzing".into()),
                    },
                    RequestedBookItem {
                        title: "QualityLand".into(),
                        author: Some("Marc-Uwe Kling".into()),
                    },
                ],
            },
        )
        .await
        .unwrap();
        assert_eq!(reqs.len(), 2);
        assert_eq!(count_open_requests(&state.db).await, 2);

        // 2. Admin uploads a .mobi file (no warning) and an .epub file (must emit warning).
        let mobi_res = store_drop_file(&state, None, "Der_Schwarm.mobi", b"fake-mobi-data")
            .await
            .unwrap();
        assert!(mobi_res.ok);
        assert!(mobi_res.is_mobi);
        assert!(mobi_res.warning.is_none());

        let epub_res = store_drop_file(&state, None, "QualityLand.epub", b"fake-epub-data")
            .await
            .unwrap();
        assert!(epub_res.ok);
        assert!(!epub_res.is_mobi);
        assert!(epub_res.warning.as_deref().unwrap_or("").contains(".mobi"));

        // 3. Main library remains completely untouched!
        let book_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM books")
            .fetch_one(&state.db)
            .await
            .unwrap();
        assert_eq!(book_count, 0);

        // 4. ZIP download packages both files cleanly.
        let zip_bytes = build_all_drops_zip(&state).await.unwrap();
        let mut archive = zip::ZipArchive::new(Cursor::new(zip_bytes)).unwrap();
        assert_eq!(archive.len(), 2);
        let mut names: Vec<String> = (0..archive.len())
            .map(|i| archive.by_index(i).unwrap().name().to_string())
            .collect();
        names.sort();
        assert_eq!(names, vec!["Der_Schwarm.mobi", "QualityLand.epub"]);

        let _ = std::fs::remove_dir_all(&state.config.data_dir);
    }

    #[tokio::test]
    async fn public_drops_disabled_by_default_but_admin_can_download() {
        let state = test_state("default_closed").await;
        assert!(!state.config.public_drops_allow_anonymous);
        assert!(!state.config.public_drops_public_enabled());
        assert_eq!(state.config.public_drops_access_mode(), "disabled");

        let stored = store_drop_file(&state, None, "Buch.mobi", b"mobi-content")
            .await
            .unwrap()
            .file
            .unwrap();

        // Public list returns disabled and never leaks files.
        let Json(list_val) = list_public_drops(
            State(state.clone()),
            HeaderMap::new(),
            Query(DropsPinQuery::default()),
        )
        .await
        .unwrap();
        assert_eq!(list_val["enabled"], json!(false));
        assert_eq!(list_val["pin_required"], json!(false));
        assert_eq!(list_val["unlocked"], json!(false));
        assert_eq!(list_val["requires_auth"], json!(true));
        assert_eq!(list_val["files"].as_array().unwrap().len(), 0);

        // Public download, ZIP, and requests are forbidden.
        assert!(matches!(
            download_public_drop(
                State(state.clone()),
                HeaderMap::new(),
                Query(DropsPinQuery::default()),
                AxumPath(stored.id.clone()),
            )
            .await,
            Err(AppError::Forbidden(_))
        ));
        assert!(matches!(
            download_public_drops_zip(
                State(state.clone()),
                loopback_peer(),
                HeaderMap::new(),
                Query(DropsPinQuery::default()),
            )
            .await,
            Err(AppError::Forbidden(_))
        ));
        assert!(matches!(
            submit_public_requests(
                State(state.clone()),
                loopback_peer(),
                HeaderMap::new(),
                Query(DropsPinQuery::default()),
                Json(sample_request_body()),
            )
            .await,
            Err(AppError::Forbidden(_))
        ));

        // Authenticated admin can still list status and download file & ZIP.
        let Json(admin_val) = admin_list_drops(State(state.clone()), Extension(admin_user()))
            .await
            .unwrap();
        assert_eq!(admin_val["public_access_mode"], json!("disabled"));
        assert_eq!(admin_val["allow_anonymous"], json!(false));

        let dl_resp = admin_download_drop_file(
            State(state.clone()),
            Extension(admin_user()),
            AxumPath(stored.id.clone()),
        )
        .await
        .unwrap();
        assert_eq!(dl_resp.status(), StatusCode::OK);

        let zip_resp = admin_download_drops_zip(State(state.clone()), Extension(admin_user()))
            .await
            .unwrap();
        assert_eq!(zip_resp.status(), StatusCode::OK);

        let _ = std::fs::remove_dir_all(&state.config.data_dir);
    }

    #[tokio::test]
    async fn drops_pin_missing_wrong_and_correct_across_all_endpoints() {
        let mut state = test_state("pin_full").await;
        let mut cfg = (*state.config).clone();
        cfg.public_drops_pin = Some("4829".into());
        state.config = Arc::new(cfg);

        assert_eq!(state.config.public_drops_access_mode(), "pin");
        let stored = store_drop_file(&state, None, "PinBuch.mobi", b"mobi-pin-data")
            .await
            .unwrap()
            .file
            .unwrap();

        let empty_hdrs = HeaderMap::new();
        let mut wrong_hdrs = HeaderMap::new();
        wrong_hdrs.insert("x-drops-pin", HeaderValue::from_static("0000"));
        let mut ok_hdrs = HeaderMap::new();
        ok_hdrs.insert("x-drops-pin", HeaderValue::from_static("4829"));

        // 1. Missing PIN
        let Json(v_missing) = list_public_drops(
            State(state.clone()),
            empty_hdrs.clone(),
            Query(DropsPinQuery::default()),
        )
        .await
        .unwrap();
        assert_eq!(v_missing["enabled"], json!(true));
        assert_eq!(v_missing["pin_required"], json!(true));
        assert_eq!(v_missing["unlocked"], json!(false));
        assert_eq!(v_missing["files"].as_array().unwrap().len(), 0);
        assert!(matches!(
            download_public_drop(
                State(state.clone()),
                empty_hdrs.clone(),
                Query(DropsPinQuery::default()),
                AxumPath(stored.id.clone()),
            )
            .await,
            Err(AppError::Forbidden(_))
        ));
        assert!(matches!(
            download_public_drops_zip(
                State(state.clone()),
                loopback_peer(),
                empty_hdrs.clone(),
                Query(DropsPinQuery::default()),
            )
            .await,
            Err(AppError::Forbidden(_))
        ));
        assert!(matches!(
            submit_public_requests(
                State(state.clone()),
                loopback_peer(),
                empty_hdrs.clone(),
                Query(DropsPinQuery::default()),
                Json(sample_request_body()),
            )
            .await,
            Err(AppError::Forbidden(_))
        ));

        // 2. Wrong PIN (header & query)
        let Json(v_wrong_hdr) = list_public_drops(
            State(state.clone()),
            wrong_hdrs.clone(),
            Query(DropsPinQuery::default()),
        )
        .await
        .unwrap();
        assert_eq!(v_wrong_hdr["unlocked"], json!(false));
        assert_eq!(v_wrong_hdr["files"].as_array().unwrap().len(), 0);

        let Json(v_wrong_q) = list_public_drops(
            State(state.clone()),
            empty_hdrs.clone(),
            Query(DropsPinQuery { pin: Some("9999".into()) }),
        )
        .await
        .unwrap();
        assert_eq!(v_wrong_q["unlocked"], json!(false));
        assert!(matches!(
            download_public_drop(
                State(state.clone()),
                wrong_hdrs.clone(),
                Query(DropsPinQuery::default()),
                AxumPath(stored.id.clone()),
            )
            .await,
            Err(AppError::Forbidden(_))
        ));
        assert!(matches!(
            download_public_drops_zip(
                State(state.clone()),
                loopback_peer(),
                empty_hdrs.clone(),
                Query(DropsPinQuery { pin: Some("9999".into()) }),
            )
            .await,
            Err(AppError::Forbidden(_))
        ));
        assert!(matches!(
            submit_public_requests(
                State(state.clone()),
                loopback_peer(),
                wrong_hdrs.clone(),
                Query(DropsPinQuery::default()),
                Json(sample_request_body()),
            )
            .await,
            Err(AppError::Forbidden(_))
        ));

        // 3. Correct PIN (header & query)
        let Json(v_ok_hdr) = list_public_drops(
            State(state.clone()),
            ok_hdrs.clone(),
            Query(DropsPinQuery::default()),
        )
        .await
        .unwrap();
        assert_eq!(v_ok_hdr["unlocked"], json!(true));
        assert_eq!(v_ok_hdr["files"].as_array().unwrap().len(), 1);

        let dl_ok = download_public_drop(
            State(state.clone()),
            empty_hdrs.clone(),
            Query(DropsPinQuery { pin: Some("4829".into()) }),
            AxumPath(stored.id.clone()),
        )
        .await
        .unwrap();
        assert_eq!(dl_ok.status(), StatusCode::OK);

        let zip_ok = download_public_drops_zip(
            State(state.clone()),
            loopback_peer(),
            empty_hdrs.clone(),
            Query(DropsPinQuery { pin: Some("4829".into()) }),
        )
        .await
        .unwrap();
        assert_eq!(zip_ok.status(), StatusCode::OK);

        let (req_status, _) = submit_public_requests(
            State(state.clone()),
            loopback_peer(),
            ok_hdrs,
            Query(DropsPinQuery::default()),
            Json(sample_request_body()),
        )
        .await
        .unwrap();
        assert_eq!(req_status, StatusCode::CREATED);

        let _ = std::fs::remove_dir_all(&state.config.data_dir);
    }

    #[tokio::test]
    async fn public_drops_explicit_anonymous_opt_in_works() {
        let mut state = test_state("open_opt_in").await;
        let mut cfg = (*state.config).clone();
        cfg.public_drops_allow_anonymous = true;
        state.config = Arc::new(cfg);

        assert_eq!(state.config.public_drops_access_mode(), "open");
        let stored = store_drop_file(&state, None, "Offen.mobi", b"open-mobi")
            .await
            .unwrap()
            .file
            .unwrap();

        let Json(list_val) = list_public_drops(
            State(state.clone()),
            HeaderMap::new(),
            Query(DropsPinQuery::default()),
        )
        .await
        .unwrap();
        assert_eq!(list_val["enabled"], json!(true));
        assert_eq!(list_val["pin_required"], json!(false));
        assert_eq!(list_val["unlocked"], json!(true));
        assert_eq!(list_val["files"].as_array().unwrap().len(), 1);

        let dl = download_public_drop(
            State(state.clone()),
            HeaderMap::new(),
            Query(DropsPinQuery::default()),
            AxumPath(stored.id),
        )
        .await
        .unwrap();
        assert_eq!(dl.status(), StatusCode::OK);

        let (req_status, _) = submit_public_requests(
            State(state.clone()),
            loopback_peer(),
            HeaderMap::new(),
            Query(DropsPinQuery::default()),
            Json(sample_request_body()),
        )
        .await
        .unwrap();
        assert_eq!(req_status, StatusCode::CREATED);

        let _ = std::fs::remove_dir_all(&state.config.data_dir);
    }
}
