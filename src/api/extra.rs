//! API handlers for custom shelves, yearly reading goals, built-in EPUB reader,
//! CSV/JSON export, Goodreads CSV import and BookDrop inbox scanning.

use axum::{
    body::Body,
    extract::{Extension, Multipart, Path, State},
    http::{header, StatusCode},
    response::Response,
    Json,
};
use serde::Deserialize;

use crate::{
    auth::CurrentUser,
    books,
    error::{AppError, AppResult},
    ingest::{self, InboxScanReport},
    reader::{self, ChapterContent, ReaderToc},
    shelves::{self, GoalInput, ReadingGoal, Shelf, ShelfInput},
    state::AppState,
    transfer::{self, CsvImportReport, ExportRow},
};

// ─── CUSTOM SHELVES ───

pub async fn list_shelves(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
) -> AppResult<Json<Vec<Shelf>>> {
    Ok(Json(shelves::list_shelves(&state.db, user.id).await?))
}

pub async fn create_shelf(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Json(input): Json<ShelfInput>,
) -> AppResult<(StatusCode, Json<Shelf>)> {
    let created = shelves::create_shelf(&state.db, user.id, input).await?;
    Ok((StatusCode::CREATED, Json(created)))
}

pub async fn delete_shelf(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(id): Path<String>,
) -> AppResult<StatusCode> {
    shelves::delete_shelf(&state.db, user.id, &id).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
pub struct PinShelfBody {
    pub is_pinned: bool,
}

pub async fn pin_shelf(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(id): Path<String>,
    Json(body): Json<PinShelfBody>,
) -> AppResult<Json<Shelf>> {
    let updated = shelves::set_shelf_pinned(&state.db, user.id, &id, body.is_pinned).await?;
    Ok(Json(updated))
}

#[derive(Deserialize)]
pub struct BookShelvesBody {
    pub shelf_ids: Vec<String>,
}

pub async fn set_book_shelves(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(book_id): Path<String>,
    Json(body): Json<BookShelvesBody>,
) -> AppResult<Json<Vec<String>>> {
    let applied = shelves::set_book_shelves(&state.db, user.id, &book_id, &body.shelf_ids).await?;
    Ok(Json(applied))
}

// ─── YEARLY READING GOALS ───

pub async fn put_goal(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(year): Path<i32>,
    Json(input): Json<GoalInput>,
) -> AppResult<Json<ReadingGoal>> {
    Ok(Json(shelves::save_goal(&state.db, user.id, year, input).await?))
}

// ─── BUILT-IN EPUB READER ───

async fn resolve_epub_path(state: &AppState, book_id: &str, file_id: &str) -> AppResult<std::path::PathBuf> {
    let row: Option<(String, String)> = sqlx::query_as(
        "SELECT format, file_path FROM book_files WHERE id = ? AND book_id = ?",
    )
    .bind(file_id)
    .bind(book_id)
    .fetch_optional(&state.db)
    .await?;
    let (format, rel) = row.ok_or(AppError::NotFound)?;
    if format != "epub" {
        return Err(AppError::bad("Der Browser-Reader unterstützt aktuell nur EPUB-Dateien."));
    }
    let full = state.config.books_dir().join(rel);
    if !full.exists() {
        return Err(AppError::NotFound);
    }
    Ok(full)
}

pub async fn reader_toc(
    State(state): State<AppState>,
    Path((book_id, file_id)): Path<(String, String)>,
) -> AppResult<Json<ReaderToc>> {
    let path = resolve_epub_path(&state, &book_id, &file_id).await?;
    let toc = tokio::task::spawn_blocking(move || reader::load_toc(&path))
        .await?
        .map_err(|e| AppError::bad(format!("EPUB konnte nicht gelesen werden: {e}")))?;
    Ok(Json(toc))
}

pub async fn reader_chapter(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path((book_id, file_id, chapter_idx)): Path<(String, String, usize)>,
) -> AppResult<Json<ChapterContent>> {
    let path = resolve_epub_path(&state, &book_id, &file_id).await?;
    let prefix = format!("/api/books/{book_id}/files/{file_id}/asset/");
    let content = tokio::task::spawn_blocking(move || reader::load_chapter(&path, chapter_idx, &prefix))
        .await?
        .map_err(|_| AppError::NotFound)?;
    let _ = books::save_reader_progress(
        &state.db,
        user.id,
        &book_id,
        content.index as i64,
        content.total_chapters as i64,
    )
    .await;
    Ok(Json(content))
}

pub async fn reader_asset(
    State(state): State<AppState>,
    Path((book_id, file_id, asset_path)): Path<(String, String, String)>,
) -> AppResult<Response> {
    let path = resolve_epub_path(&state, &book_id, &file_id).await?;
    let (bytes, mime) = tokio::task::spawn_blocking(move || reader::load_asset(&path, &asset_path))
        .await?
        .map_err(|_| AppError::NotFound)?;
    Ok(Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, mime)
        .header(header::CACHE_CONTROL, "public, max-age=3600")
        .body(Body::from(bytes))
        .unwrap())
}

// ─── EXPORT & BOOKBUDDY+ / GOODREADS IMPORT ───

pub async fn export_csv(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
) -> AppResult<Response> {
    let csv = transfer::export_csv(&state.db, user.id).await?;
    Ok(Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "text/csv; charset=utf-8")
        .header(header::CONTENT_DISPOSITION, "attachment; filename=\"bibliothek-export.csv\"")
        .body(Body::from(csv))
        .unwrap())
}

pub async fn export_bookbuddy_csv(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
) -> AppResult<Response> {
    let csv = transfer::export_bookbuddy_csv(&state.db, user.id).await?;
    Ok(Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "text/csv; charset=utf-8")
        .header(header::CONTENT_DISPOSITION, "attachment; filename=\"bookbuddy-export.csv\"")
        .body(Body::from(csv))
        .unwrap())
}

pub async fn export_json(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
) -> AppResult<Json<Vec<ExportRow>>> {
    Ok(Json(transfer::export_json(&state.db, user.id).await?))
}

pub async fn import_csv(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    mut multipart: Multipart,
) -> AppResult<Json<CsvImportReport>> {
    let mut csv_bytes: Option<Vec<u8>> = None;
    while let Some(field) = multipart.next_field().await.map_err(|_| AppError::bad("CSV-Upload fehlgeschlagen."))? {
        let data = field.bytes().await.map_err(|_| AppError::bad("CSV konnte nicht gelesen werden."))?;
        if !data.is_empty() {
            csv_bytes = Some(data.to_vec());
            break;
        }
    }
    let bytes = csv_bytes.ok_or_else(|| AppError::bad("Keine CSV-Datei ausgewählt."))?;
    let text = String::from_utf8_lossy(&bytes).into_owned();
    let report = transfer::import_csv(&state, user.id, &text).await?;
    Ok(Json(report))
}

// ─── BOOKDROP INBOX SCAN ───

pub async fn scan_inbox(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
) -> AppResult<Json<InboxScanReport>> {
    Ok(Json(ingest::scan_inbox(&state, user.id).await?))
}
