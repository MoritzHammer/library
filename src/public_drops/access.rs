use std::path::Path;
use axum::{body::Body, http::{header, HeaderMap, HeaderValue}, response::Response};
use sha2::{Digest, Sha256};
use tokio_util::io::ReaderStream;
use crate::{error::{AppError, AppResult}, state::AppState, util::{constant_time_eq, content_disposition_attachment, new_id}};
use super::*;

// ─── PUBLIC DROPS ACCESS & PIN ───

#[derive(Debug, Deserialize, Default)]
pub struct DropsPinQuery {
    pub pin: Option<String>,
}

#[derive(Debug, Deserialize, Default)]
pub struct UnlockDropsBody {
    pub pin: Option<String>,
}

pub(super) fn drops_cookie_secret(data_dir: &Path) -> &'static str {
    DROPS_COOKIE_SECRET.get_or_init(|| {
        let secret_path = data_dir.join(".drops_cookie_secret");
        if let Ok(existing) = std::fs::read_to_string(&secret_path) {
            let trimmed = existing.trim();
            if trimmed.len() >= 32 {
                return trimmed.to_string();
            }
        }
        let generated = format!("{}{}", new_id(), new_id());
        let _ = std::fs::create_dir_all(data_dir);
        if std::fs::write(&secret_path, &generated).is_ok() {
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = std::fs::set_permissions(&secret_path, std::fs::Permissions::from_mode(0o600));
            }
        }
        generated
    })
}

pub(super) fn drops_cookie_token(data_dir: &Path, expected_pin: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(b"bibliothek-drops-v1:");
    hasher.update(drops_cookie_secret(data_dir).as_bytes());
    hasher.update(b":");
    hasher.update(expected_pin.as_bytes());
    hex::encode(hasher.finalize())
}

pub(super) fn extract_cookie<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    for val in headers.get_all(header::COOKIE) {
        let Ok(raw) = val.to_str() else {
            continue;
        };
        for pair in raw.split(';') {
            let Some((k, v)) = pair.split_once('=') else {
                continue;
            };
            if k.trim() == name {
                let trimmed = v.trim();
                if !trimmed.is_empty() {
                    return Some(trimmed);
                }
            }
        }
    }
    None
}

pub(super) fn has_pin_attempt(headers: &HeaderMap, query_pin: Option<&str>) -> bool {
    headers
        .get("x-drops-pin")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .is_some_and(|s| !s.is_empty())
        || query_pin.map(str::trim).is_some_and(|s| !s.is_empty())
        || extract_cookie(headers, DROPS_COOKIE_NAME).is_some()
}

pub(super) fn is_drops_pin_valid(state: &AppState, headers: &HeaderMap, query_pin: Option<&str>) -> bool {
    if let Some(expected) = state.config.public_drops_pin.as_deref() {
        if let Some(cookie_tok) = extract_cookie(headers, DROPS_COOKIE_NAME) {
            let expected_tok = drops_cookie_token(&state.config.data_dir, expected);
            if constant_time_eq(cookie_tok.as_bytes(), expected_tok.as_bytes()) {
                return true;
            }
        }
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

pub(super) async fn require_public_drops_access(
    state: &AppState,
    headers: &HeaderMap,
    query_pin: Option<&str>,
    ip: &str,
) -> AppResult<()> {
    ensure_pin_not_throttled(state, ip).await?;
    if !state.config.public_drops_public_enabled() {
        return Err(AppError::Forbidden(
            "Die öffentliche E-Book-Ablage ist ohne PIN oder Anmeldung deaktiviert.".into(),
        ));
    }
    if !is_drops_pin_valid(state, headers, query_pin) {
        if state.config.public_drops_pin.is_some() {
            state.record_rate_limit_hit(&format!("droppin:{ip}"), RATE_WINDOW).await;
        }
        return Err(AppError::Forbidden(
            "Bitte gültige PIN für die öffentliche E-Book-Ablage eingeben.".into(),
        ));
    }
    Ok(())
}

pub(super) async fn serve_drop_file(state: &AppState, id: &str) -> AppResult<Response> {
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

pub(super) async fn serve_drops_zip(state: &AppState) -> AppResult<Response> {
    let zip_path = build_all_drops_zip(state).await?;
    let file = match tokio::fs::File::open(&zip_path).await {
        Ok(f) => f,
        Err(_) => {
            let _ = tokio::fs::remove_file(&zip_path).await;
            return Err(AppError::NotFound);
        }
    };
    let content_len = file.metadata().await.ok().map(|m| m.len());
    let reader = TempFileReader { file, path: zip_path };
    let stream = ReaderStream::new(reader);
    let body = Body::from_stream(stream);
    let disp = content_disposition_attachment("bibliothek-ebooks.zip", "zip");
    let mut resp = Response::new(body);
    let hdrs = resp.headers_mut();
    hdrs.insert(header::CONTENT_TYPE, HeaderValue::from_static("application/zip"));
    if let Some(len) = content_len {
        if let Ok(v) = HeaderValue::from_str(&len.to_string()) {
            hdrs.insert(header::CONTENT_LENGTH, v);
        }
    }
    if let Ok(v) = HeaderValue::from_str(&disp) {
        hdrs.insert(header::CONTENT_DISPOSITION, v);
    }
    hdrs.insert(header::CACHE_CONTROL, HeaderValue::from_static("private, no-store"));
    Ok(resp)
}

