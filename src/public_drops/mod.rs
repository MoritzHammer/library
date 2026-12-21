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
    path::{Path, PathBuf},
    pin::Pin,
    sync::OnceLock,
    task::{Context, Poll},
    time::Duration,
};

use serde::{Deserialize, Serialize};
use sqlx::{FromRow, SqlitePool};
use tokio::io::{AsyncRead, AsyncWriteExt, ReadBuf};
use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

use crate::{
    auth::CurrentUser,
    error::{AppError, AppResult},
    state::AppState,
    util::{clean, new_id, now_iso},
};

pub(super) const RATE_WINDOW: Duration = Duration::from_secs(600);
pub(super) const RATE_MAX_REQUESTS: usize = 20;
pub(super) const RATE_MAX_ZIP: usize = 15;
pub(super) const RATE_MAX_LIST: usize = 60;
pub(super) const RATE_MAX_DOWNLOAD: usize = 60;
pub(super) const RATE_MAX_UNLOCK: usize = 15;
pub(super) const RATE_MAX_PIN_FAILS: usize = 8;

pub(super) const DROPS_COOKIE_NAME: &str = "lib_drops_token";
pub(super) static DROPS_COOKIE_SECRET: OnceLock<String> = OnceLock::new();

use crate::util::TempPathGuard;

pub(super) struct TempFileReader {
    file: tokio::fs::File,
    path: PathBuf,
}

impl AsyncRead for TempFileReader {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.file).poll_read(cx, buf)
    }
}

impl Drop for TempFileReader {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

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

pub(super) fn require_admin(state: &AppState, user: &CurrentUser) -> AppResult<()> {
    crate::auth::require_admin(state, user, "Nur für den Admin erlaubt.")
}

pub(super) async fn check_rate_limit_bucket(state: &AppState, key: &str, max_reqs: usize) -> AppResult<()> {
    state.check_rate_limit_bucket(key, max_reqs, RATE_WINDOW).await
}

pub(super) async fn check_rate_limit(state: &AppState, ip: &str) -> AppResult<()> {
    check_rate_limit_bucket(state, &format!("drop:{ip}"), RATE_MAX_REQUESTS).await
}

pub(super) async fn ensure_pin_not_throttled(state: &AppState, ip: &str) -> AppResult<()> {
    if state.config.public_drops_pin.is_some()
        && state
            .is_rate_limited(&format!("droppin:{ip}"), RATE_MAX_PIN_FAILS, RATE_WINDOW)
            .await
    {
        return Err(AppError::bad(
            "Zu viele fehlgeschlagene PIN-Versuche. Bitte versuche es in ein paar Minuten erneut.",
        ));
    }
    Ok(())
}

pub(super) fn clean_filename_stem(raw_name: &str) -> String {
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

pub(super) fn file_extension_lower(raw_name: &str) -> String {
    Path::new(raw_name)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.trim().to_ascii_lowercase())
        .filter(|e| !e.is_empty() && e.len() <= 16 && e.chars().all(|c| c.is_ascii_alphanumeric()))
        .unwrap_or_default()
}

pub(super) fn is_ignored_sidecar(raw_name: &str) -> bool {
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

pub(super) fn mime_for_ext(ext: &str) -> &'static str {
    match ext {
        "mobi" | "prc" => "application/x-mobipocket-ebook",
        "epub" => "application/epub+zip",
        "azw3" | "azw" => "application/vnd.amazon.ebook",
        "pdf" => "application/pdf",
        _ => "application/octet-stream",
    }
}

pub(super) fn sanitize_zip_entry_name(name: &str, used: &mut HashSet<String>) -> String {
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

pub(super) async fn finalize_drop_file(
    state: &AppState,
    uploaded_by: Option<i64>,
    base_name: String,
    ext: String,
    id: String,
    stored_rel: String,
    abs_path: PathBuf,
    file_size: i64,
) -> AppResult<AdminUploadItemResult> {
    let mut abs_guard = TempPathGuard::new(abs_path.clone());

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

    abs_guard.disarm();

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

    finalize_drop_file(
        state,
        uploaded_by,
        base_name,
        ext,
        id,
        stored_rel,
        abs_path,
        bytes.len() as i64,
    )
    .await
}

pub(super) async fn store_drop_temp_file(
    state: &AppState,
    uploaded_by: Option<i64>,
    original_name: &str,
    tmp_path: PathBuf,
    file_size: i64,
) -> AppResult<AdminUploadItemResult> {
    let mut tmp_guard = TempPathGuard::new(tmp_path.clone());
    let base_name = Path::new(original_name)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("ebook")
        .trim()
        .to_string();

    if file_size <= 0 {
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

    if tokio::fs::rename(&tmp_path, &abs_path).await.is_err() {
        tokio::fs::copy(&tmp_path, &abs_path).await?;
        let _ = tokio::fs::remove_file(&tmp_path).await;
    }
    tmp_guard.disarm();

    finalize_drop_file(state, uploaded_by, base_name, ext, id, stored_rel, abs_path, file_size).await
}

pub async fn build_all_drops_zip(state: &AppState) -> AppResult<PathBuf> {
    let files = list_drop_files_db(&state.db).await?;
    if files.is_empty() {
        return Err(AppError::NotFound);
    }
    let drops_dir = state.config.public_drops_dir();
    let tmp_dir = state.config.tmp_dir();
    tokio::fs::create_dir_all(&tmp_dir).await?;
    let zip_path = tmp_dir.join(format!("drops_{}.zip", new_id()));
    let zip_path_blocking = zip_path.clone();

    let built = tokio::task::spawn_blocking(move || -> anyhow::Result<PathBuf> {
        let mut guard = TempPathGuard::new(zip_path_blocking.clone());
        let out_file = std::fs::File::create(&zip_path_blocking)?;
        let mut zip = ZipWriter::new(out_file);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        let mut used = HashSet::new();
        let mut written = 0usize;

        for item in &files {
            let path = drops_dir.join(&item.storage_path);
            let Ok(mut src_file) = std::fs::File::open(&path) else {
                continue;
            };
            let entry_name = sanitize_zip_entry_name(&item.original_name, &mut used);
            zip.start_file(entry_name, opts)?;
            std::io::copy(&mut src_file, &mut zip)?;
            written += 1;
        }
        if written == 0 {
            anyhow::bail!("no readable files on disk");
        }
        zip.finish()?;
        guard.disarm();
        Ok(zip_path_blocking)
    })
    .await
    .map_err(|_| {
        let _ = std::fs::remove_file(&zip_path);
        AppError::Internal(anyhow::anyhow!("ZIP-Task abgebrochen"))
    })?
    .map_err(|_| AppError::NotFound)?;

    Ok(built)
}


mod access;
mod handlers;
#[cfg(test)]
mod tests;

pub use handlers::*;
