//! E-Reader Delivery ("An E-Reader senden"), standalone Drop-Box for external readers
//! (e.g. family members without adding files to the owner's library), device-scoped OPDS,
//! and pre-configured KOReader plugin (`bibliothek.koplugin.zip`) with book requests.

use std::{
    io::{Cursor, Write},
    path::PathBuf,
};

use axum::{
    body::Body,
    extract::{Extension, Multipart, Path, State},
    http::{header, HeaderMap, StatusCode},
    response::Response,
    Json,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::FromRow;
use tokio_util::io::ReaderStream;
use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

use crate::{
    auth::CurrentUser,
    books::parse_authors,
    ebook::Format,
    error::{AppError, AppResult},
    state::AppState,
    util::{clean, encode_rfc5987, new_id, now_iso, parse_filename_fallback, sanitize_filename},
};

fn generate_device_token() -> String {
    let mut h = Sha256::new();
    h.update(b"dev:");
    h.update(new_id().as_bytes());
    h.update(new_id().as_bytes());
    hex::encode(&h.finalize()[..16])
}

fn deliveries_dir(state: &AppState) -> PathBuf {
    state.config.data_dir.join("deliveries")
}

#[derive(Debug, Serialize, FromRow, Clone)]
pub struct EreaderDeviceRow {
    pub id: String,
    pub user_id: i64,
    pub name: String,
    pub kind: String,
    pub token: String,
    pub allow_library: bool,
    pub last_opds_at: Option<String>,
    pub last_plugin_at: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Serialize, FromRow, Clone)]
pub struct EreaderQueueItem {
    pub id: String,
    pub device_id: String,
    pub book_id: Option<String>,
    pub file_id: Option<String>,
    pub title: String,
    pub author: Option<String>,
    pub format: String,
    pub original_name: String,
    pub file_size: i64,
    pub downloaded_at: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Serialize, FromRow, Clone)]
pub struct EreaderRequestItem {
    pub id: String,
    pub device_id: String,
    pub title: String,
    pub author: Option<String>,
    pub note: Option<String>,
    pub status: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Serialize)]
pub struct EreaderDeviceBundle {
    pub device: EreaderDeviceRow,
    pub opds_path: String,
    pub items: Vec<EreaderQueueItem>,
    pub requests: Vec<EreaderRequestItem>,
}

// ─── AUTHENTICATED MANAGEMENT HANDLERS ───

pub async fn list_devices(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
) -> AppResult<Json<Vec<EreaderDeviceBundle>>> {
    let devices: Vec<EreaderDeviceRow> = sqlx::query_as(
        "SELECT id, user_id, name, kind, token, allow_library, last_opds_at, last_plugin_at, created_at
         FROM ereader_devices WHERE user_id = ? ORDER BY created_at ASC",
    )
    .bind(user.id)
    .fetch_all(&state.db)
    .await?;

    let mut out = Vec::with_capacity(devices.len());
    for dev in devices {
        let items: Vec<EreaderQueueItem> = sqlx::query_as(
            "SELECT id, device_id, book_id, file_id, title, author, format, original_name, file_size, downloaded_at, created_at
             FROM ereader_queue_items WHERE device_id = ? ORDER BY created_at DESC LIMIT 100",
        )
        .bind(&dev.id)
        .fetch_all(&state.db)
        .await?;

        let requests: Vec<EreaderRequestItem> = sqlx::query_as(
            "SELECT id, device_id, title, author, note, status, created_at, updated_at
             FROM ereader_requests WHERE device_id = ? ORDER BY CASE WHEN status = 'open' THEN 0 ELSE 1 END, created_at DESC LIMIT 50",
        )
        .bind(&dev.id)
        .fetch_all(&state.db)
        .await?;

        let opds_path = format!("/opds/d/{}", dev.token);
        out.push(EreaderDeviceBundle {
            device: dev,
            opds_path,
            items,
            requests,
        });
    }
    Ok(Json(out))
}

#[derive(Deserialize)]
pub struct CreateDeviceInput {
    pub name: String,
    #[serde(default)]
    pub kind: Option<String>,
    #[serde(default)]
    pub allow_library: bool,
}

pub async fn create_device(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Json(input): Json<CreateDeviceInput>,
) -> AppResult<(StatusCode, Json<EreaderDeviceBundle>)> {
    let name = input.name.trim().to_string();
    if name.is_empty() || name.chars().count() > 60 {
        return Err(AppError::bad("Bitte einen Gerätenamen (1–60 Zeichen) angeben."));
    }
    let kind = match input.kind.as_deref().unwrap_or("external") {
        "own" => "own",
        _ => "external",
    };
    let id = new_id();
    let token = generate_device_token();
    let now = now_iso();
    sqlx::query(
        "INSERT INTO ereader_devices (id, user_id, name, kind, token, allow_library, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(user.id)
    .bind(&name)
    .bind(kind)
    .bind(&token)
    .bind(input.allow_library)
    .bind(&now)
    .execute(&state.db)
    .await?;

    tracing::info!(user = %user.username, device = %name, kind, "created e-reader delivery profile");
    let dev = EreaderDeviceRow {
        id,
        user_id: user.id,
        name,
        kind: kind.into(),
        token: token.clone(),
        allow_library: input.allow_library,
        last_opds_at: None,
        last_plugin_at: None,
        created_at: now,
    };
    Ok((
        StatusCode::CREATED,
        Json(EreaderDeviceBundle {
            opds_path: format!("/opds/d/{token}"),
            device: dev,
            items: Vec::new(),
            requests: Vec::new(),
        }),
    ))
}

pub async fn delete_device(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(device_id): Path<String>,
) -> AppResult<StatusCode> {
    let res = sqlx::query("DELETE FROM ereader_devices WHERE id = ? AND user_id = ?")
        .bind(&device_id)
        .bind(user.id)
        .execute(&state.db)
        .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    let dir = deliveries_dir(&state).join(&device_id);
    let _ = tokio::fs::remove_dir_all(&dir).await;
    tracing::info!(user = %user.username, %device_id, "deleted e-reader delivery profile");
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
pub struct SendBookInput {
    pub book_id: String,
    pub file_id: Option<String>,
    pub request_id: Option<String>,
}

/// Queues an existing library book onto a device's OPDS/KOReader queue.
pub async fn send_library_book(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(device_id): Path<String>,
    Json(input): Json<SendBookInput>,
) -> AppResult<(StatusCode, Json<EreaderQueueItem>)> {
    let owns_dev: Option<i64> = sqlx::query_scalar(
        "SELECT 1 FROM ereader_devices WHERE id = ? AND user_id = ?",
    )
    .bind(&device_id)
    .bind(user.id)
    .fetch_optional(&state.db)
    .await?;
    if owns_dev.is_none() {
        return Err(AppError::NotFound);
    }

    let book_row: Option<(String, String)> =
        sqlx::query_as("SELECT title, authors FROM books WHERE id = ?")
            .bind(&input.book_id)
            .fetch_optional(&state.db)
            .await?;
    let (title, authors_json) = book_row.ok_or(AppError::NotFound)?;
    let author = parse_authors(&authors_json).into_iter().next();

    let file_row: Option<(String, String, String, i64)> = if let Some(fid) = &input.file_id {
        sqlx::query_as(
            "SELECT id, format, original_name, file_size FROM book_files WHERE id = ? AND book_id = ?",
        )
        .bind(fid)
        .bind(&input.book_id)
        .fetch_optional(&state.db)
        .await?
    } else {
        // Prefer EPUB for KOReader/Kobo, fallback to MOBI/AZW3.
        sqlx::query_as(
            "SELECT id, format, original_name, file_size FROM book_files
             WHERE book_id = ?
             ORDER BY CASE format WHEN 'epub' THEN 0 WHEN 'azw3' THEN 1 ELSE 2 END, created_at ASC
             LIMIT 1",
        )
        .bind(&input.book_id)
        .fetch_optional(&state.db)
        .await?
    };

    let (file_id, format, original_name, file_size) = file_row.ok_or_else(|| {
        AppError::bad("Dieses Buch hat keine E-Book-Datei (.epub/.mobi/.azw3) zum Senden.")
    })?;

    // Avoid duplicate queue entries for the same file on the same device.
    let existing: Option<EreaderQueueItem> = sqlx::query_as(
        "SELECT id, device_id, book_id, file_id, title, author, format, original_name, file_size, downloaded_at, created_at
         FROM ereader_queue_items WHERE device_id = ? AND file_id = ? LIMIT 1",
    )
    .bind(&device_id)
    .bind(&file_id)
    .fetch_optional(&state.db)
    .await?;
    if let Some(ex) = existing {
        return Ok((StatusCode::OK, Json(ex)));
    }

    let id = new_id();
    let now = now_iso();
    sqlx::query(
        "INSERT INTO ereader_queue_items
            (id, device_id, book_id, file_id, title, author, format, original_name, standalone_path, file_size, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)",
    )
    .bind(&id)
    .bind(&device_id)
    .bind(&input.book_id)
    .bind(&file_id)
    .bind(&title)
    .bind(&author)
    .bind(&format)
    .bind(&original_name)
    .bind(file_size)
    .bind(&now)
    .execute(&state.db)
    .await?;

    if let Some(rid) = clean(input.request_id) {
        let _ = sqlx::query("UPDATE ereader_requests SET status = 'fulfilled', updated_at = ? WHERE id = ? AND device_id = ?")
            .bind(&now)
            .bind(&rid)
            .bind(&device_id)
            .execute(&state.db)
            .await;
    }

    tracing::info!(user = %user.username, %device_id, book_id = %input.book_id, %title, "queued library book for e-reader");

    Ok((
        StatusCode::CREATED,
        Json(EreaderQueueItem {
            id,
            device_id,
            book_id: Some(input.book_id),
            file_id: Some(file_id),
            title,
            author,
            format,
            original_name,
            file_size,
            downloaded_at: None,
            created_at: now,
        }),
    ))
}

/// Uploads an e-book directly into a device's standalone Drop-Box WITHOUT adding it to the owner's library.
pub async fn upload_standalone_book(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(device_id): Path<String>,
    mut multipart: Multipart,
) -> AppResult<(StatusCode, Json<EreaderQueueItem>)> {
    let owns_dev: Option<i64> = sqlx::query_scalar(
        "SELECT 1 FROM ereader_devices WHERE id = ? AND user_id = ?",
    )
    .bind(&device_id)
    .bind(user.id)
    .fetch_optional(&state.db)
    .await?;
    if owns_dev.is_none() {
        return Err(AppError::NotFound);
    }

    let mut file_bytes: Option<(String, Vec<u8>)> = None;
    let mut custom_title: Option<String> = None;
    let mut custom_author: Option<String> = None;
    let mut request_id: Option<String> = None;

    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|_| AppError::bad("Upload-Stream konnte nicht gelesen werden."))?
    {
        let field_name = field.name().unwrap_or("").to_string();
        if field_name == "title" {
            custom_title = clean(field.text().await.ok());
            continue;
        }
        if field_name == "author" {
            custom_author = clean(field.text().await.ok());
            continue;
        }
        if field_name == "request_id" {
            request_id = clean(field.text().await.ok());
            continue;
        }
        let orig = field.file_name().unwrap_or("ebook.epub").to_string();
        let data = field
            .bytes()
            .await
            .map_err(|_| AppError::bad("Datei konnte nicht gelesen werden."))?;
        if !data.is_empty() {
            file_bytes = Some((orig, data.to_vec()));
        }
    }

    let (orig_name, bytes) = file_bytes.ok_or_else(|| AppError::bad("Keine E-Book-Datei ausgewählt."))?;
    let ext = std::path::Path::new(&orig_name)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();
    let format = if bytes.len() >= 4 && &bytes[..4] == b"PK\x03\x04" {
        Format::Epub
    } else if bytes.len() >= 68 && &bytes[60..68] == b"BOOKMOBI" {
        if ext == "azw3" || ext == "azw" {
            Format::Azw3
        } else {
            Format::Mobi
        }
    } else {
        return Err(AppError::bad(
            "Nicht unterstütztes Dateiformat. Erlaubt sind .epub, .mobi und .azw3.",
        ));
    };

    let item_id = new_id();
    let dir = deliveries_dir(&state).join(&device_id);
    tokio::fs::create_dir_all(&dir).await?;
    let safe_name = sanitize_filename(&orig_name);
    let stored_filename = format!("{item_id}.{}", format.as_str());
    let full_path = dir.join(&stored_filename);
    tokio::fs::write(&full_path, &bytes).await?;

    // Extract title/author without failing if the EPUB metadata is quirky.
    let extract_path = full_path.clone();
    let extracted = tokio::task::spawn_blocking(move || {
        std::panic::catch_unwind(|| crate::ebook::extract(&extract_path, format, 1800))
            .ok()
            .and_then(Result::ok)
    })
    .await
    .ok()
    .flatten();

    let fallback = parse_filename_fallback(&orig_name);
    let title = custom_title
        .or_else(|| extracted.as_ref().and_then(|m| clean(m.title.clone())))
        .unwrap_or(fallback.title);
    let author = custom_author
        .or_else(|| extracted.as_ref().and_then(|m| m.authors.first().cloned()))
        .or_else(|| fallback.authors.first().cloned());

    let rel_path = format!("{device_id}/{stored_filename}");
    let file_size = bytes.len() as i64;
    let now = now_iso();
    let final_orig = if safe_name.contains('.') {
        safe_name
    } else {
        format!("{safe_name}.{}", format.as_str())
    };

    sqlx::query(
        "INSERT INTO ereader_queue_items
            (id, device_id, book_id, file_id, title, author, format, original_name, standalone_path, file_size, created_at)
         VALUES (?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&item_id)
    .bind(&device_id)
    .bind(&title)
    .bind(&author)
    .bind(format.as_str())
    .bind(&final_orig)
    .bind(&rel_path)
    .bind(file_size)
    .bind(&now)
    .execute(&state.db)
    .await?;

    if let Some(rid) = request_id {
        let _ = sqlx::query(
            "UPDATE ereader_requests SET status = 'fulfilled', updated_at = ? WHERE id = ? AND device_id = ?",
        )
        .bind(&now)
        .bind(&rid)
        .bind(&device_id)
        .execute(&state.db)
        .await;
    }

    tracing::info!(
        user = %user.username,
        %device_id,
        %title,
        format = format.as_str(),
        "uploaded standalone e-book to device drop-box (not added to library)"
    );

    Ok((
        StatusCode::CREATED,
        Json(EreaderQueueItem {
            id: item_id,
            device_id,
            book_id: None,
            file_id: None,
            title,
            author,
            format: format.as_str().into(),
            original_name: final_orig,
            file_size,
            downloaded_at: None,
            created_at: now,
        }),
    ))
}

pub async fn delete_queue_item(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path((device_id, item_id)): Path<(String, String)>,
) -> AppResult<StatusCode> {
    let row: Option<(Option<String>,)> = sqlx::query_as(
        "SELECT q.standalone_path
         FROM ereader_queue_items q
         JOIN ereader_devices d ON d.id = q.device_id
         WHERE q.id = ? AND q.device_id = ? AND d.user_id = ?",
    )
    .bind(&item_id)
    .bind(&device_id)
    .bind(user.id)
    .fetch_optional(&state.db)
    .await?;
    let (standalone_path,) = row.ok_or(AppError::NotFound)?;

    sqlx::query("DELETE FROM ereader_queue_items WHERE id = ?")
        .bind(&item_id)
        .execute(&state.db)
        .await?;

    if let Some(rel) = standalone_path {
        let _ = tokio::fs::remove_file(deliveries_dir(&state).join(rel)).await;
    }
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
pub struct UpdateRequestStatus {
    pub status: String,
}

pub async fn update_request(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(req_id): Path<String>,
    Json(body): Json<UpdateRequestStatus>,
) -> AppResult<Json<EreaderRequestItem>> {
    let status = body.status.trim().to_ascii_lowercase();
    if !matches!(status.as_str(), "open" | "fulfilled" | "dismissed") {
        return Err(AppError::bad("Ungültiger Anfrage-Status."));
    }
    let owns: Option<i64> = sqlx::query_scalar(
        "SELECT 1 FROM ereader_requests r JOIN ereader_devices d ON d.id = r.device_id
         WHERE r.id = ? AND d.user_id = ?",
    )
    .bind(&req_id)
    .bind(user.id)
    .fetch_optional(&state.db)
    .await?;
    if owns.is_none() {
        return Err(AppError::NotFound);
    }
    let now = now_iso();
    let item: EreaderRequestItem = sqlx::query_as(
        "UPDATE ereader_requests SET status = ?, updated_at = ?
         WHERE id = ?
         RETURNING id, device_id, title, author, note, status, created_at, updated_at",
    )
    .bind(&status)
    .bind(&now)
    .bind(&req_id)
    .fetch_one(&state.db)
    .await?;
    Ok(Json(item))
}

pub async fn delete_request(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(req_id): Path<String>,
) -> AppResult<StatusCode> {
    let res = sqlx::query(
        "DELETE FROM ereader_requests
         WHERE id = ? AND device_id IN (SELECT id FROM ereader_devices WHERE user_id = ?)",
    )
    .bind(&req_id)
    .bind(user.id)
    .execute(&state.db)
    .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    Ok(StatusCode::NO_CONTENT)
}

// ─── DEVICE OPDS FEED (`/opds/d/{token}`) ───

fn xml_esc(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

async fn find_device_by_token(state: &AppState, token: &str) -> AppResult<EreaderDeviceRow> {
    let dev: Option<EreaderDeviceRow> = sqlx::query_as(
        "SELECT id, user_id, name, kind, token, allow_library, last_opds_at, last_plugin_at, created_at
         FROM ereader_devices WHERE token = ? LIMIT 1",
    )
    .bind(token.trim())
    .fetch_optional(&state.db)
    .await?;
    dev.ok_or_else(|| AppError::Unauthorized("Ungültiger Geräte-Token.".into()))
}

pub async fn device_opds_feed(
    State(state): State<AppState>,
    Path(token): Path<String>,
) -> AppResult<Response> {
    let dev = find_device_by_token(&state, &token).await?;
    let now = now_iso();
    let _ = sqlx::query("UPDATE ereader_devices SET last_opds_at = ? WHERE id = ?")
        .bind(&now)
        .bind(&dev.id)
        .execute(&state.db)
        .await;
    if dev.kind == "own" {
        let _ = sqlx::query("UPDATE users SET last_opds_at = ?, last_opds_client = ? WHERE id = ?")
            .bind(&now)
            .bind(&dev.name)
            .bind(dev.user_id)
            .execute(&state.db)
            .await;
    }
    let items: Vec<EreaderQueueItem> = sqlx::query_as(
        "SELECT id, device_id, book_id, file_id, title, author, format, original_name, file_size, downloaded_at, created_at
         FROM ereader_queue_items WHERE device_id = ? ORDER BY created_at DESC LIMIT 200",
    )
    .bind(&dev.id)
    .fetch_all(&state.db)
    .await?;

    let updated = now_iso();
    let self_href = format!("/opds/d/{}", encode_rfc5987(&dev.token));
    let mut xml = format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:opds="http://opds-spec.org/2010/catalog">
  <id>urn:mh-bibliothek:device:{id}</id>
  <title>E-Reader · {title}</title>
  <updated>{updated}</updated>
  <link rel="self" href="{self_href}" type="application/atom+xml;profile=opds-catalog;kind=acquisition"/>
  <link rel="start" href="{self_href}" type="application/atom+xml;profile=opds-catalog;kind=acquisition"/>
"#,
        id = xml_esc(&dev.id),
        title = xml_esc(&dev.name),
        self_href = xml_esc(&self_href),
    );

    for it in items {
        let mime = match it.format.as_str() {
            "epub" => Format::Epub.mime(),
            "mobi" => Format::Mobi.mime(),
            "azw3" => Format::Azw3.mime(),
            _ => "application/octet-stream",
        };
        let dl = format!("/opds/d/{}/download/{}", encode_rfc5987(&dev.token), encode_rfc5987(&it.id));
        xml.push_str("  <entry>\n");
        xml.push_str(&format!("    <id>urn:mh-bibliothek:delivery:{}</id>\n", xml_esc(&it.id)));
        xml.push_str(&format!("    <title>{}</title>\n", xml_esc(&it.title)));
        xml.push_str(&format!("    <updated>{}</updated>\n", xml_esc(&it.created_at)));
        if let Some(a) = &it.author {
            xml.push_str(&format!("    <author><name>{}</name></author>\n", xml_esc(a)));
        }
        xml.push_str(&format!(
            "    <link rel=\"http://opds-spec.org/acquisition\" href=\"{}\" type=\"{}\"/>\n",
            xml_esc(&dl),
            mime
        ));
        xml.push_str("  </entry>\n");
    }
    xml.push_str("</feed>");

    Ok(Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "application/atom+xml;profile=opds-catalog;kind=acquisition;charset=utf-8")
        .body(Body::from(xml))
        .unwrap())
}

pub async fn device_download_item(
    State(state): State<AppState>,
    Path((token, item_id)): Path<(String, String)>,
) -> AppResult<Response> {
    let dev = find_device_by_token(&state, &token).await?;
    #[derive(FromRow)]
    struct DlRow {
        file_id: Option<String>,
        standalone_path: Option<String>,
        format: String,
        original_name: String,
    }
    let row: Option<DlRow> = sqlx::query_as(
        "SELECT file_id, standalone_path, format, original_name
         FROM ereader_queue_items WHERE id = ? AND device_id = ?",
    )
    .bind(&item_id)
    .bind(&dev.id)
    .fetch_optional(&state.db)
    .await?;
    let row = row.ok_or(AppError::NotFound)?;

    let full_path = if let Some(rel) = row.standalone_path {
        deliveries_dir(&state).join(rel)
    } else if let Some(fid) = row.file_id {
        let rel: Option<String> = sqlx::query_scalar("SELECT file_path FROM book_files WHERE id = ?")
            .bind(&fid)
            .fetch_optional(&state.db)
            .await?;
        let rel = rel.ok_or(AppError::NotFound)?;
        state.config.books_dir().join(rel)
    } else {
        return Err(AppError::NotFound);
    };

    let file = tokio::fs::File::open(&full_path).await.map_err(|_| AppError::NotFound)?;
    let size = file.metadata().await?.len();

    let _ = sqlx::query("UPDATE ereader_queue_items SET downloaded_at = ? WHERE id = ?")
        .bind(now_iso())
        .bind(&item_id)
        .execute(&state.db)
        .await;

    let mime = match row.format.as_str() {
        "epub" => Format::Epub.mime(),
        "mobi" => Format::Mobi.mime(),
        "azw3" => Format::Azw3.mime(),
        _ => "application/octet-stream",
    };
    let disp = format!("attachment; filename*=UTF-8''{}", encode_rfc5987(&row.original_name));
    tracing::info!(device = %dev.name, item_id = %item_id, "e-reader downloaded queued book");

    Ok(Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, mime)
        .header(header::CONTENT_LENGTH, size)
        .header(header::CONTENT_DISPOSITION, disp)
        .body(Body::from_stream(ReaderStream::new(file)))
        .unwrap())
}

// ─── KOREADER PLUGIN JSON API (`/koreader/plugin/{token}/...`) ───

pub async fn plugin_queue(
    State(state): State<AppState>,
    Path(token): Path<String>,
) -> AppResult<Json<serde_json::Value>> {
    let dev = find_device_by_token(&state, &token).await?;
    let _ = sqlx::query("UPDATE ereader_devices SET last_plugin_at = ? WHERE id = ?")
        .bind(now_iso())
        .bind(&dev.id)
        .execute(&state.db)
        .await;
    let items: Vec<EreaderQueueItem> = sqlx::query_as(
        "SELECT id, device_id, book_id, file_id, title, author, format, original_name, file_size, downloaded_at, created_at
         FROM ereader_queue_items WHERE device_id = ? ORDER BY created_at DESC LIMIT 100",
    )
    .bind(&dev.id)
    .fetch_all(&state.db)
    .await?;

    let requests: Vec<EreaderRequestItem> = sqlx::query_as(
        "SELECT id, device_id, title, author, note, status, created_at, updated_at
         FROM ereader_requests WHERE device_id = ? ORDER BY created_at DESC LIMIT 30",
    )
    .bind(&dev.id)
    .fetch_all(&state.db)
    .await?;

    Ok(Json(serde_json::json!({
        "device_name": dev.name,
        "kind": dev.kind,
        "items": items.into_iter().map(|it| serde_json::json!({
            "id": it.id,
            "title": it.title,
            "author": it.author,
            "format": it.format,
            "filename": it.original_name,
            "file_size": it.file_size,
            "downloaded_at": it.downloaded_at,
            "download_path": format!("/koreader/plugin/{}/download/{}", dev.token, it.id),
        })).collect::<Vec<_>>(),
        "requests": requests,
    })))
}

#[derive(Deserialize)]
pub struct PluginRequestBody {
    pub title: String,
    #[serde(default)]
    pub author: Option<String>,
    #[serde(default)]
    pub note: Option<String>,
}

pub async fn plugin_submit_request(
    State(state): State<AppState>,
    Path(token): Path<String>,
    Json(body): Json<PluginRequestBody>,
) -> AppResult<(StatusCode, Json<EreaderRequestItem>)> {
    let dev = find_device_by_token(&state, &token).await?;
    let _ = sqlx::query("UPDATE ereader_devices SET last_plugin_at = ? WHERE id = ?")
        .bind(now_iso())
        .bind(&dev.id)
        .execute(&state.db)
        .await;
    let title = body.title.trim().to_string();
    if title.is_empty() || title.chars().count() > 200 {
        return Err(AppError::bad("Bitte einen Buchtitel angeben."));
    }
    let author = clean(body.author).map(|s| s.chars().take(160).collect::<String>());
    let note = clean(body.note).map(|s| s.chars().take(400).collect::<String>());
    let id = new_id();
    let now = now_iso();
    sqlx::query(
        "INSERT INTO ereader_requests (id, device_id, title, author, note, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'open', ?, ?)",
    )
    .bind(&id)
    .bind(&dev.id)
    .bind(&title)
    .bind(&author)
    .bind(&note)
    .bind(&now)
    .bind(&now)
    .execute(&state.db)
    .await?;

    tracing::info!(device = %dev.name, %title, "received book request from KOReader plugin");
    Ok((
        StatusCode::CREATED,
        Json(EreaderRequestItem {
            id,
            device_id: dev.id,
            title,
            author,
            note,
            status: "open".into(),
            created_at: now.clone(),
            updated_at: now,
        }),
    ))
}

// ─── PRE-CONFIGURED KOREADER PLUGIN ZIP GENERATOR ───

fn infer_origin(headers: &HeaderMap) -> String {
    let proto = headers
        .get("x-forwarded-proto")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("https");
    let host = headers
        .get("x-forwarded-host")
        .or_else(|| headers.get(header::HOST))
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("localhost:8080");
    format!("{proto}://{host}")
}

fn lua_escape(s: &str) -> String {
    s.replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace('\n', "\\n")
        .replace('\r', "")
}

pub fn build_koplugin_zip(origin: &str, device: &EreaderDeviceRow) -> anyhow::Result<Vec<u8>> {
    let mut buf = Cursor::new(Vec::new());
    {
        let mut zip = ZipWriter::new(&mut buf);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);

        let meta_lua = r#"return {
    name = "bibliothek",
    fullname = "Bibliothek Sync & Auslieferung",
    description = "Lädt bereitgestellte E-Books direkt vom eigenen Bibliothek-Server und ermöglicht Buchanfragen vom E-Reader.",
    version = "1.0.0",
}
"#;
        zip.start_file("bibliothek.koplugin/_meta.lua", opts)?;
        zip.write_all(meta_lua.as_bytes())?;

        let config_lua = format!(
            r#"-- Automatisch vorkonfiguriert für: {name}
return {{
    server_url = "{origin}",
    device_token = "{token}",
    device_name = "{name}",
    download_dir = nil, -- Standard: KOReader Home/Download-Ordner
}}
"#,
            origin = lua_escape(origin),
            token = lua_escape(&device.token),
            name = lua_escape(&device.name),
        );
        zip.start_file("bibliothek.koplugin/config.lua", opts)?;
        zip.write_all(config_lua.as_bytes())?;

        let main_lua = r#"local Dispatcher = require("dispatcher")
local InfoMessage = require("ui/widget/infomessage")
local Menu = require("ui/widget/menu")
local MultiInputDialog = require("ui/widget/multiinputdialog")
local UIManager = require("ui/uimanager")
local WidgetContainer = require("ui/widget/container/widgetcontainer")
local http = require("socket.http")
local https = require("ssl.https")
local ltn12 = require("ltn12")
local json = require("json")
local lfs = require("libs/libkoreader-lfs")
local DataStorage = require("datastorage")
local _ = require("gettext")

local Config = require("config")

local function pickTransport(url)
    if url:match("^https://") then
        return https
    end
    return http
end

local Bibliothek = WidgetContainer:extend{
    name = "bibliothek",
    is_doc_only = false,
}

function Bibliothek:init()
    self.ui.menu:registerToMainMenu(self)
end

function Bibliothek:addToMainMenu(menu_items)
    menu_items.bibliothek = {
        text = "Bibliothek (" .. (Config.device_name or "Sync") .. ")",
        sorting_hint = "tools",
        sub_item_table = {
            {
                text = "Bereitgestellte Bücher laden",
                callback = function() self:openQueue() end,
            },
            {
                text = "Buch anfragen",
                callback = function() self:openRequestDialog() end,
            },
            {
                text = "Meine Buchanfragen",
                callback = function() self:openRequests() end,
            },
        },
    }
end

function Bibliothek:httpRequest(method, path, payload)
    local url = (Config.server_url or "") .. path
    local chunks = {}
    local headers = {
        ["Accept"] = "application/json",
    }
    local source = nil
    if payload then
        local encoded = json.encode(payload)
        headers["Content-Type"] = "application/json"
        headers["Content-Length"] = tostring(#encoded)
        source = ltn12.source.string(encoded)
    end
    local transport = pickTransport(url)
    local _, code = transport.request{
        url = url,
        method = method,
        headers = headers,
        source = source,
        sink = ltn12.sink.table(chunks),
    }
    return tonumber(code) or 0, table.concat(chunks)
end

function Bibliothek:fetchQueueData()
    local path = "/koreader/plugin/" .. Config.device_token .. "/queue"
    local code, body = self:httpRequest("GET", path, nil)
    if code ~= 200 then
        UIManager:show(InfoMessage:new{
            text = "Verbindung fehlgeschlagen (HTTP " .. tostring(code) .. "). WLAN aktiv?",
        })
        return nil
    end
    local ok, data = pcall(json.decode, body)
    if not ok or type(data) ~= "table" then
        UIManager:show(InfoMessage:new{ text = "Antwort konnte nicht gelesen werden." })
        return nil
    end
    return data
end

function Bibliothek:downloadItem(item)
    local dir = Config.download_dir or (DataStorage:getFullDataDir() .. "/bibliothek_downloads")
    lfs.mkdir(dir)
    local safe = (item.filename or (item.title .. "." .. (item.format or "epub"))):gsub("[/\\:*?\"<>|]", "_")
    local dest = dir .. "/" .. safe
    local fh = io.open(dest, "wb")
    if not fh then
        UIManager:show(InfoMessage:new{ text = "Konnte Ziel-Datei nicht anlegen: " .. dest })
        return
    end
    local url = (Config.server_url or "") .. item.download_path
    local transport = pickTransport(url)
    local _, code = transport.request{
        url = url,
        method = "GET",
        sink = ltn12.sink.file(fh),
    }
    if tonumber(code) == 200 then
        UIManager:show(InfoMessage:new{
            text = "Gespeichert unter:\n" .. dest,
        })
    else
        os.remove(dest)
        UIManager:show(InfoMessage:new{
            text = "Download fehlgeschlagen (HTTP " .. tostring(code) .. ").",
        })
    end
end

function Bibliothek:openQueue()
    local data = self:fetchQueueData()
    if not data then return end
    local entries = {}
    for _, item in ipairs(data.items or {}) do
        local suffix = item.downloaded_at and " [geladen]" or ""
        table.insert(entries, {
            text = (item.title or "Buch") .. suffix,
            mandatory = string.upper(item.format or "EPUB"),
            callback = function() self:downloadItem(item) end,
        })
    end
    if #entries == 0 then
        UIManager:show(InfoMessage:new{ text = "Aktuell liegen keine neuen Bücher bereit." })
        return
    end
    UIManager:show(Menu:new{
        title = "Bereitgestellt für " .. (data.device_name or "E-Reader"),
        item_table = entries,
        is_borderless = true,
        is_popout = false,
    })
end

function Bibliothek:openRequests()
    local data = self:fetchQueueData()
    if not data then return end
    local entries = {}
    for _, req in ipairs(data.requests or {}) do
        local st = req.status == "fulfilled" and "Bereit" or (req.status == "dismissed" and "Erledigt" or "Offen")
        table.insert(entries, {
            text = (req.title or "Buch") .. (req.author and (" - " .. req.author) or ""),
            mandatory = st,
        })
    end
    if #entries == 0 then
        UIManager:show(InfoMessage:new{ text = "Noch keine Buchanfragen gesendet." })
        return
    end
    UIManager:show(Menu:new{
        title = "Meine Buchanfragen",
        item_table = entries,
    })
end

function Bibliothek:openRequestDialog()
    local dialog
    dialog = MultiInputDialog:new{
        title = "Buch anfragen",
        fields = {
            { hint = "Buchtitel *", text = "" },
            { hint = "Autor (optional)", text = "" },
            { hint = "Kurze Notiz (optional)", text = "" },
        },
        buttons = {
            {
                {
                    text = "Abbrechen",
                    callback = function() UIManager:close(dialog) end,
                },
                {
                    text = "Anfrage senden",
                    is_enter_default = true,
                    callback = function()
                        local fields = dialog:getFields()
                        local title = (fields[1] or ""):gsub("^%s+", ""):gsub("%s+$", "")
                        if title == "" then
                            UIManager:show(InfoMessage:new{ text = "Bitte einen Buchtitel eingeben." })
                            return
                        end
                        local path = "/koreader/plugin/" .. Config.device_token .. "/request"
                        local code = self:httpRequest("POST", path, {
                            title = title,
                            author = fields[2] ~= "" and fields[2] or nil,
                            note = fields[3] ~= "" and fields[3] or nil,
                        })
                        UIManager:close(dialog)
                        if code == 201 or code == 200 then
                            UIManager:show(InfoMessage:new{ text = "Anfrage gesendet: " .. title })
                        else
                            UIManager:show(InfoMessage:new{ text = "Fehler beim Senden (HTTP " .. tostring(code) .. ")." })
                        end
                    end,
                },
            },
        },
    }
    UIManager:show(dialog)
    dialog:onShowKeyboard()
end

return Bibliothek
"#;
        zip.start_file("bibliothek.koplugin/main.lua", opts)?;
        zip.write_all(main_lua.as_bytes())?;

        let readme = format!(
            "Bibliothek KOReader-Plugin ({name})\n\
             ========================================\n\n\
             Installation:\n\
             1. ZIP entpacken -> Ordner 'bibliothek.koplugin'\n\
             2. Ordner auf den E-Reader nach 'koreader/plugins/bibliothek.koplugin' kopieren\n\
             3. KOReader neu starten\n\
             4. Im Werkzeug-Menü 'Bibliothek ({name})' öffnen:\n\
                - Bereitgestellte Bücher direkt herunterladen\n\
                - Neue Bücher vom E-Reader aus anfragen\n\n\
             OPDS-Alternative (ohne Plugin):\n\
             {origin}/opds/d/{token}\n",
            name = device.name,
            origin = origin,
            token = device.token,
        );
        zip.start_file("bibliothek.koplugin/README.txt", opts)?;
        zip.write_all(readme.as_bytes())?;

        zip.finish()?;
    }
    Ok(buf.into_inner())
}

pub async fn download_koplugin_zip(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(device_id): Path<String>,
    headers: HeaderMap,
) -> AppResult<Response> {
    let dev: Option<EreaderDeviceRow> = sqlx::query_as(
        "SELECT id, user_id, name, kind, token, allow_library, last_opds_at, last_plugin_at, created_at
         FROM ereader_devices WHERE id = ? AND user_id = ?",
    )
    .bind(&device_id)
    .bind(user.id)
    .fetch_optional(&state.db)
    .await?;
    let dev = dev.ok_or(AppError::NotFound)?;

    let origin = infer_origin(&headers);
    let zip_bytes = build_koplugin_zip(&origin, &dev).map_err(AppError::Internal)?;
    tracing::info!(user = %user.username, device = %dev.name, bytes = zip_bytes.len(), "generated KOReader plugin zip");

    Ok(Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "application/zip")
        .header(header::CONTENT_DISPOSITION, "attachment; filename=\"bibliothek.koplugin.zip\"")
        .body(Body::from(zip_bytes))
        .unwrap())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;

    #[test]
    fn builds_valid_preconfigured_koplugin_zip() {
        let dev = EreaderDeviceRow {
            id: "dev1".into(),
            user_id: 1,
            name: "Kobo Mama".into(),
            kind: "external".into(),
            token: "abcdef1234567890".into(),
            allow_library: false,
            last_opds_at: None,
            last_plugin_at: None,
            created_at: "2026-12-07T00:00:00Z".into(),
        };
        let bytes = build_koplugin_zip("https://books.example.com", &dev).unwrap();
        let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
        let mut cfg = String::new();
        archive.by_name("bibliothek.koplugin/config.lua").unwrap().read_to_string(&mut cfg).unwrap();
        assert!(cfg.contains("https://books.example.com"));
        assert!(cfg.contains("abcdef1234567890"));
        assert!(cfg.contains("Kobo Mama"));
        assert!(archive.by_name("bibliothek.koplugin/main.lua").is_ok());
        assert!(archive.by_name("bibliothek.koplugin/_meta.lua").is_ok());
    }
}
