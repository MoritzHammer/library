//! API handlers for custom shelves, yearly reading goals, built-in EPUB reader,
//! CSV/JSON export, Goodreads CSV import and BookDrop inbox scanning.

use axum::{
    body::Body,
    extract::{Extension, Multipart, Path, State},
    http::{header, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use serde::Deserialize;
use serde_json::json;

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
    let old_shelves = books::get_user_book_shelf_ids(&state.db, user.id, &book_id)
        .await
        .unwrap_or_default();
    let old_own = books::get_user_book_ownership(&state.db, user.id, &book_id)
        .await
        .unwrap_or_else(|_| "none".to_string());
    let applied = shelves::set_book_shelves(&state.db, user.id, &book_id, &body.shelf_ids).await?;
    let now = crate::util::now_iso();
    let gid = crate::util::new_id();
    let _ = books::record_shelves_undo(
        &state.db,
        user.id,
        &gid,
        &book_id,
        &old_shelves,
        &applied,
        &now,
    )
    .await;
    if let Ok(new_own) = books::get_user_book_ownership(&state.db, user.id, &book_id).await {
        if new_own != old_own {
            let _ = books::record_undo_entry(
                &state.db,
                user.id,
                &gid,
                &book_id,
                "ownership",
                Some(&old_own),
                Some(&new_own),
                &now,
            )
            .await;
        }
    }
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
    Extension(user): Extension<CurrentUser>,
    Path((book_id, file_id)): Path<(String, String)>,
) -> AppResult<Json<ReaderToc>> {
    crate::visibility::ensure_accessible(&state.db, user.id, &book_id).await?;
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
    crate::visibility::ensure_accessible(&state.db, user.id, &book_id).await?;
    let path = resolve_epub_path(&state, &book_id, &file_id).await?;
    let prefix = format!("/api/books/{book_id}/files/{file_id}/asset/");
    let mut content = tokio::task::spawn_blocking(move || reader::load_chapter(&path, chapter_idx, &prefix))
        .await?
        .map_err(|_| AppError::NotFound)?;
    // Eigene Markierungen als <mark> einfügen (ohne Skript, nur Anzeige).
    let text = reader::analyze_chapter(&content.html).chars;
    let marks = crate::quotes::reader_mark_ranges(
        &state.db,
        user.id,
        &book_id,
        &file_id,
        chapter_idx as i64,
        &text,
    )
    .await?;
    content.html = reader::mark_chapter_html(&content.html, &marks);
    // Reiner Lesezugriff (T07): Fortschritt wird nur über PUT reader-progress gespeichert,
    // damit ein Cache-Treffer oder ein Schreibfehler keinen falschen Stand erzeugt.
    Ok(Json(content))
}

/// Textansicht eines Kapitels: nur Absätze mit Start-Offset und eigene Markierungen, kein HTML.
pub async fn reader_chapter_text(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path((book_id, file_id, chapter_idx)): Path<(String, String, usize)>,
) -> AppResult<Json<serde_json::Value>> {
    crate::visibility::ensure_accessible(&state.db, user.id, &book_id).await?;
    let path = resolve_epub_path(&state, &book_id, &file_id).await?;
    let prefix = format!("/api/books/{book_id}/files/{file_id}/asset/");
    let content = tokio::task::spawn_blocking(move || reader::load_chapter(&path, chapter_idx, &prefix))
        .await?
        .map_err(|_| AppError::NotFound)?;
    let text = reader::analyze_chapter(&content.html);
    let paragraphs = reader::chapter_paragraphs(&text);
    let ranges = crate::quotes::reader_mark_ranges(&state.db, user.id, &book_id, &file_id, chapter_idx as i64, &text.chars)
        .await?;
    let notes: std::collections::HashMap<String, Option<String>> =
        crate::quotes::reader_anchor_list(&state.db, user.id, &book_id, &file_id)
            .await?
            .into_iter()
            .map(|r| (r.id, r.note))
            .collect();
    let marks: Vec<serde_json::Value> = ranges
        .iter()
        .map(|m| {
            json!({
                "id": m.id,
                "color": m.color,
                "start": m.start,
                "end": m.end,
                "note": notes.get(&m.id).cloned().flatten(),
            })
        })
        .collect();
    Ok(Json(json!({
        "index": content.index,
        "total_chapters": content.total_chapters,
        "title": content.title,
        "length": text.chars.len(),
        "paragraphs": paragraphs,
        "marks": marks,
    })))
}

#[derive(Debug, Deserialize)]
pub struct ReaderHighlightsQuery {
    pub file_id: String,
}

pub async fn create_reader_highlight(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(book_id): Path<String>,
    Json(input): Json<crate::quotes::ReaderHighlightInput>,
) -> AppResult<(StatusCode, Json<crate::quotes::BookQuote>)> {
    crate::visibility::ensure_accessible(&state.db, user.id, &book_id).await?;
    let path = resolve_epub_path(&state, &book_id, &input.file_id).await?;
    let idx = usize::try_from(input.chapter_idx).map_err(|_| AppError::bad("Ungültiges Kapitel."))?;
    let text = tokio::task::spawn_blocking(move || reader::chapter_text(&path, idx))
        .await?
        .map_err(|_| AppError::NotFound)?;
    let (quote, created) =
        crate::quotes::create_reader_highlight(&state.db, user.id, &book_id, input, &text).await?;
    let status = if created { StatusCode::CREATED } else { StatusCode::OK };
    Ok((status, Json(quote)))
}

/// Liste der Reader-Markierungen einer Datei. `found = false`: Stelle im aktuellen EPUB nicht mehr eindeutig.
pub async fn list_reader_highlights(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(book_id): Path<String>,
    axum::extract::Query(q): axum::extract::Query<ReaderHighlightsQuery>,
) -> AppResult<Json<Vec<serde_json::Value>>> {
    crate::visibility::ensure_accessible(&state.db, user.id, &book_id).await?;
    let path = resolve_epub_path(&state, &book_id, &q.file_id).await?;
    let rows = crate::quotes::reader_anchor_list(&state.db, user.id, &book_id, &q.file_id).await?;
    let mut unique_chapters: Vec<i64> = rows.iter().map(|r| r.chapter_idx).collect();
    unique_chapters.sort_unstable();
    unique_chapters.dedup();
    let p = path.clone();
    let texts: std::collections::HashMap<i64, Vec<char>> = if unique_chapters.is_empty() {
        std::collections::HashMap::new()
    } else {
        tokio::task::spawn_blocking(move || {
            let mut map = std::collections::HashMap::with_capacity(unique_chapters.len());
            for ch in unique_chapters {
                let idx = usize::try_from(ch).unwrap_or(0);
                let t = reader::chapter_text(&p, idx).unwrap_or_default();
                map.insert(ch, t);
            }
            map
        })
        .await?
    };
    let mut out = Vec::with_capacity(rows.len());
    for r in rows {
        let text = &texts[&r.chapter_idx];
        let quote = reader::normalize_match_text(&r.quote_text);
        let before: Vec<char> = r.before.clone().unwrap_or_default().chars().collect();
        let after: Vec<char> = r.after.clone().unwrap_or_default().chars().collect();
        let start = reader::resolve_quote_position(
            text,
            &quote,
            r.offset.unwrap_or(0).max(0) as usize,
            &before,
            &after,
        );
        out.push(json!({
            "id": r.id,
            "chapter_idx": r.chapter_idx,
            "quote_text": r.quote_text,
            "note": r.note,
            "color": r.color,
            "found": start.is_some(),
            "start": start,
        }));
    }
    Ok(Json(out))
}

#[derive(Debug, Deserialize)]
pub struct ReaderProgressBody {
    pub chapter: i64,
    pub total_chapters: i64,
    /// Zeitpunkt (RFC 3339), zu dem der Client den Stand erzeugt hat.
    pub client_updated_at: Option<String>,
    #[serde(default)]
    pub force: bool,
}

pub async fn put_reader_progress(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(book_id): Path<String>,
    Json(body): Json<ReaderProgressBody>,
) -> AppResult<Response> {
    crate::visibility::ensure_accessible(&state.db, user.id, &book_id).await?;
    if body.total_chapters < 1 || body.chapter < 0 || body.chapter >= body.total_chapters {
        return Err(AppError::bad("Ungültige Kapitelangabe."));
    }
    let outcome = books::save_reader_progress_checked(
        &state.db,
        user.id,
        &book_id,
        body.chapter,
        body.total_chapters,
        body.client_updated_at.as_deref(),
        body.force,
    )
    .await?;
    Ok(match outcome {
        books::ReaderProgressOutcome::Saved(progress) => {
            (StatusCode::OK, Json(json!({ "saved": true, "progress": progress }))).into_response()
        }
        books::ReaderProgressOutcome::Conflict(server) => (
            StatusCode::CONFLICT,
            Json(json!({
                "saved": false,
                "conflict": true,
                "message": "Auf einem anderen Gerät gibt es einen neueren Lesestand.",
                "server": server,
            })),
        )
            .into_response(),
    })
}

pub async fn reader_asset(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path((book_id, file_id, asset_path)): Path<(String, String, String)>,
) -> AppResult<Response> {
    crate::visibility::ensure_accessible(&state.db, user.id, &book_id).await?;
    let path = resolve_epub_path(&state, &book_id, &file_id).await?;
    let (bytes, mime) = tokio::task::spawn_blocking(move || reader::load_asset(&path, &asset_path))
        .await??;
    Ok(Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, mime)
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(header::CONTENT_SECURITY_POLICY, "default-src 'none'; sandbox")
        .header(header::CACHE_CONTROL, "private, max-age=3600")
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

#[derive(Deserialize, Default)]
pub struct CsvImportQuery {
    pub physical_unless_tag: Option<String>,
    pub only_existing: Option<String>,
}

fn parse_bool_flag(raw: Option<&str>) -> bool {
    matches!(
        raw.map(str::trim).map(str::to_ascii_lowercase).as_deref(),
        Some("1" | "true" | "yes" | "on")
    )
}

pub async fn import_csv(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    axum::extract::Query(q): axum::extract::Query<CsvImportQuery>,
    mut multipart: Multipart,
) -> AppResult<Json<CsvImportReport>> {
    let mut csv_bytes: Option<Vec<u8>> = None;
    let mut form_tag: Option<String> = None;
    let mut form_only_existing: Option<String> = None;
    while let Some(field) = multipart.next_field().await.map_err(|_| AppError::bad("CSV-Upload fehlgeschlagen."))? {
        let name = field.name().unwrap_or("").to_string();
        if name == "physical_unless_tag" {
            if let Ok(txt) = field.text().await {
                let t = txt.trim().to_string();
                if !t.is_empty() {
                    form_tag = Some(t);
                }
            }
            continue;
        }
        if name == "only_existing" {
            if let Ok(txt) = field.text().await {
                form_only_existing = Some(txt);
            }
            continue;
        }
        let data = field.bytes().await.map_err(|_| AppError::bad("CSV konnte nicht gelesen werden."))?;
        if !data.is_empty() && csv_bytes.is_none() {
            csv_bytes = Some(data.to_vec());
        }
    }
    let bytes = csv_bytes.ok_or_else(|| AppError::bad("Keine CSV-Datei ausgewählt."))?;
    let text = String::from_utf8_lossy(&bytes).into_owned();
    let physical_unless_tag = form_tag
        .or(q.physical_unless_tag)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let only_existing = parse_bool_flag(form_only_existing.as_deref().or(q.only_existing.as_deref()));
    let report = transfer::import_csv_with_options(
        &state,
        user.id,
        &text,
        transfer::CsvImportOptions {
            physical_unless_tag,
            only_existing,
        },
    )
    .await?;
    Ok(Json(report))
}

// ─── INTERACTIVE DUPLICATE FINDER & MERGE ───

pub async fn list_duplicates(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
) -> AppResult<Json<Vec<crate::books::DuplicateCandidate>>> {
    Ok(Json(crate::books::find_duplicate_candidates(&state.db, user.id).await?))
}

#[derive(Deserialize)]
pub struct DuplicatePairBody {
    pub book_a: String,
    pub book_b: String,
}

pub async fn dismiss_duplicate(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Json(body): Json<DuplicatePairBody>,
) -> AppResult<StatusCode> {
    crate::books::dismiss_duplicate(&state.db, user.id, &body.book_a, &body.book_b).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
pub struct MergeDuplicateBody {
    pub keep_id: String,
    pub drop_id: String,
}

pub async fn merge_duplicates(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Json(body): Json<MergeDuplicateBody>,
) -> AppResult<Json<crate::books::BookDetail>> {
    let keep_title = crate::audit::book_title(&state.db, &body.keep_id).await;
    let drop_title = crate::audit::book_title(&state.db, &body.drop_id).await;
    let merged = crate::books::merge_books(&state, user.id, &body.keep_id, &body.drop_id).await?;
    let detail = format!("in {} ({}) zusammengeführt", body.keep_id, keep_title.as_deref().unwrap_or("?"));
    crate::audit::record(
        &state.db,
        &user,
        crate::audit::BOOK_MERGE,
        &body.drop_id,
        drop_title.as_deref(),
        Some(&detail),
    )
    .await;
    Ok(Json(merged))
}

// ─── BOOKDROP INBOX SCAN ───

pub async fn scan_inbox(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
) -> AppResult<Json<InboxScanReport>> {
    crate::auth::require_admin(&state, &user, "Nur der Administrator darf die gemeinsame Inbox scannen.")?;
    Ok(Json(ingest::scan_inbox(&state, user.id).await?))
}

// ─── LIBRARY DUE DATE .ICS CALENDAR EXPORT ───

pub async fn download_due_ics(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(book_id): Path<String>,
) -> AppResult<Response> {
    let detail = crate::books::detail(&state.db, user.id, &book_id).await?;
    let ics = crate::books::build_due_ics(&detail)?;
    let safe_id: String = book_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    let filename = if safe_id.is_empty() { "buch".to_string() } else { safe_id };
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "text/calendar; charset=utf-8")
        .header(
            header::CONTENT_DISPOSITION,
            format!("attachment; filename=\"leihfrist-{filename}.ics\""),
        )
        .body(Body::from(ics))
        .map_err(|e| AppError::Internal(anyhow::anyhow!(e)))
}

// ─── RE-READ SESSIONS (LESEDURCHGÄNGE) ───

pub async fn create_session(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(book_id): Path<String>,
    Json(input): Json<crate::books::SessionInput>,
) -> AppResult<(StatusCode, Json<crate::books::ReadingSession>)> {
    crate::visibility::ensure_accessible(&state.db, user.id, &book_id).await?;
    let session = crate::books::create_session(&state.db, user.id, &book_id, input).await?;
    Ok((StatusCode::CREATED, Json(session)))
}

pub async fn delete_session(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path((book_id, session_id)): Path<(String, String)>,
) -> AppResult<StatusCode> {
    crate::books::delete_session(&state.db, user.id, &book_id, &session_id).await?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn start_reread(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(book_id): Path<String>,
) -> AppResult<Json<crate::books::BookDetail>> {
    crate::visibility::ensure_accessible(&state.db, user.id, &book_id).await?;
    let detail = crate::books::start_reread(&state.db, user.id, &book_id).await?;
    Ok(Json(detail))
}

// ─── QUOTES & FAVORITE QUOTES (LIEBLINGSZITATE) ───

#[derive(Deserialize, Default)]
pub struct QuotesQuery {
    #[serde(default)]
    pub book_id: Option<String>,
    #[serde(default, alias = "favorites")]
    pub favorite: Option<bool>,
    #[serde(default)]
    pub q: Option<String>,
    #[serde(default)]
    pub category: Option<String>,
    #[serde(default)]
    pub min_rating: Option<i64>,
    #[serde(default)]
    pub sort: Option<String>,
}

pub async fn list_quotes(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    axum::extract::Query(q): axum::extract::Query<QuotesQuery>,
) -> AppResult<Json<Vec<crate::quotes::BookQuote>>> {
    let items = crate::quotes::list_quotes(
        &state.db,
        user.id,
        q.book_id.as_deref(),
        q.favorite.unwrap_or(false),
        q.q.as_deref(),
        q.category.as_deref(),
        q.min_rating,
        q.sort.as_deref(),
    )
    .await?;
    Ok(Json(items))
}

/// `GET /api/quotes/review`: fällige eigene Zitate für heute (Tageslimit, siehe `quotes::review`).
pub async fn quote_review_queue(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
) -> AppResult<Json<crate::quotes::ReviewQueue>> {
    let queue = crate::quotes::review_queue(&state.db, user.id, &crate::util::today()).await?;
    Ok(Json(queue))
}

#[derive(Deserialize)]
pub struct QuoteReviewBody {
    pub result: String,
}

/// `POST /api/quotes/{id}/review` mit `{"result":"again"|"known"}`.
pub async fn record_quote_review(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(quote_id): Path<String>,
    Json(body): Json<QuoteReviewBody>,
) -> AppResult<Json<crate::quotes::ReviewRecorded>> {
    let result = crate::quotes::ReviewResult::parse(&body.result)?;
    let recorded = crate::quotes::record_review(
        &state.db,
        user.id,
        &quote_id,
        result,
        &crate::util::today(),
    )
    .await?;
    Ok(Json(recorded))
}

pub async fn list_quote_categories(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
) -> AppResult<Json<Vec<crate::quotes::QuoteCategory>>> {
    Ok(Json(crate::quotes::list_quote_categories(&state.db, user.id).await?))
}

#[derive(Deserialize)]
pub struct NewQuoteCategories {
    pub names: Vec<String>,
}

pub async fn add_quote_categories(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Json(input): Json<NewQuoteCategories>,
) -> AppResult<Json<Vec<crate::quotes::QuoteCategory>>> {
    crate::quotes::add_quote_categories(&state.db, user.id, input.names).await?;
    Ok(Json(crate::quotes::list_quote_categories(&state.db, user.id).await?))
}

#[derive(Deserialize)]
pub struct RenameQuoteCategory {
    pub name: String,
}

pub async fn rename_quote_category(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(id): Path<i64>,
    Json(input): Json<RenameQuoteCategory>,
) -> AppResult<Json<Vec<crate::quotes::QuoteCategory>>> {
    crate::quotes::rename_quote_category(&state.db, user.id, id, input.name).await?;
    Ok(Json(crate::quotes::list_quote_categories(&state.db, user.id).await?))
}

pub async fn delete_quote_category(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(id): Path<i64>,
) -> AppResult<Json<Vec<crate::quotes::QuoteCategory>>> {
    crate::quotes::delete_quote_category(&state.db, user.id, id).await?;
    Ok(Json(crate::quotes::list_quote_categories(&state.db, user.id).await?))
}

pub async fn create_quote(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(book_id): Path<String>,
    Json(input): Json<crate::quotes::QuoteInput>,
) -> AppResult<(StatusCode, Json<crate::quotes::BookQuote>)> {
    let created = crate::quotes::create_quote(&state.db, user.id, &book_id, input).await?;
    if created.is_shared {
        let excerpt: String = created.quote_text.chars().take(280).collect();
        let _ = crate::circle::record_event(
            &state,
            user.id,
            "quoted",
            Some(&created.book_id),
            Some(&created.id),
            json!({
                "title": created.book_title,
                "authors": created.book_authors,
                "quote_text": excerpt,
                "page_ref": created.page_ref,
            }),
        )
        .await;
    }
    Ok((StatusCode::CREATED, Json(created)))
}

pub async fn update_quote(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(quote_id): Path<String>,
    Json(patch): Json<crate::quotes::QuotePatch>,
) -> AppResult<Json<crate::quotes::BookQuote>> {
    let was_shared = crate::quotes::get_quote(&state.db, user.id, &quote_id)
        .await
        .map(|q| q.is_shared)
        .unwrap_or(false);
    let updated = crate::quotes::update_quote(&state.db, user.id, &quote_id, patch).await?;
    if updated.is_shared && !was_shared {
        let excerpt: String = updated.quote_text.chars().take(280).collect();
        let _ = crate::circle::record_event(
            &state,
            user.id,
            "quoted",
            Some(&updated.book_id),
            Some(&updated.id),
            json!({
                "title": updated.book_title,
                "authors": updated.book_authors,
                "quote_text": excerpt,
                "page_ref": updated.page_ref,
            }),
        )
        .await;
    }
    Ok(Json(updated))
}

pub async fn delete_quote(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(quote_id): Path<String>,
) -> AppResult<StatusCode> {
    crate::quotes::delete_quote(&state.db, user.id, &quote_id).await?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn import_clippings(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    mut multipart: Multipart,
) -> AppResult<Json<crate::quotes::ClippingsImportReport>> {
    let mut txt_bytes: Option<Vec<u8>> = None;
    let mut create_missing = false;
    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|_| AppError::bad("Clippings-Upload fehlgeschlagen."))?
    {
        let name = field.name().unwrap_or("").to_string();
        let data = field
            .bytes()
            .await
            .map_err(|_| AppError::bad("Datei konnte nicht gelesen werden."))?;
        if name == "create_missing" {
            create_missing = matches!(String::from_utf8_lossy(&data).trim(), "1" | "true" | "on");
        } else if !data.is_empty() && txt_bytes.is_none() {
            txt_bytes = Some(data.to_vec());
        }
    }
    let bytes = txt_bytes.ok_or_else(|| AppError::bad("Keine My Clippings.txt ausgewählt."))?;
    let text = String::from_utf8_lossy(&bytes).into_owned();
    let report = crate::quotes::import_kindle_clippings(&state.db, user.id, &text, create_missing).await?;
    Ok(Json(report))
}

pub async fn import_koreader_quotes(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    mut multipart: Multipart,
) -> AppResult<Json<crate::quotes::ClippingsImportReport>> {
    let mut file_bytes: Option<Vec<u8>> = None;
    let mut filename = String::from("koreader-highlights.json");
    let mut create_missing = false;
    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|_| AppError::bad("KOReader-Upload fehlgeschlagen."))?
    {
        let name = field.name().unwrap_or("").to_string();
        let fname = field.file_name().map(ToString::to_string);
        let data = field
            .bytes()
            .await
            .map_err(|_| AppError::bad("Datei konnte nicht gelesen werden."))?;
        if name == "create_missing" {
            create_missing = matches!(String::from_utf8_lossy(&data).trim(), "1" | "true" | "on");
        } else if !data.is_empty() && file_bytes.is_none() {
            if let Some(f) = fname {
                if !f.trim().is_empty() {
                    filename = f;
                }
            }
            file_bytes = Some(data.to_vec());
        }
    }
    let bytes = file_bytes.ok_or_else(|| AppError::bad("Keine KOReader-Datei (.json oder .lua) ausgewählt."))?;
    let text = String::from_utf8_lossy(&bytes).into_owned();
    let report = crate::quotes::import_koreader_file(&state.db, user.id, &filename, &text, create_missing).await?;
    Ok(Json(report))
}

pub async fn download_koreader_plugin_zip() -> AppResult<Response> {
    use std::io::{Cursor, Write};
    use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

    let mut cursor = Cursor::new(Vec::new());
    {
        let mut zip = ZipWriter::new(&mut cursor);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        for (path, content) in crate::koreader_plugin::ZIP_FILES {
            zip.start_file(path, opts)
                .map_err(|e| AppError::Internal(anyhow::anyhow!("ZIP-Erstellung fehlgeschlagen: {e}")))?;
            zip.write_all(content.as_bytes())
                .map_err(|e| AppError::Internal(anyhow::anyhow!("ZIP-Schreiben fehlgeschlagen: {e}")))?;
        }
        zip.finish()
            .map_err(|e| AppError::Internal(anyhow::anyhow!("ZIP-Abschluss fehlgeschlagen: {e}")))?;
    }

    Ok(Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "application/zip")
        .header(
            header::CONTENT_DISPOSITION,
            "attachment; filename=\"library-highlights.koplugin.zip\"",
        )
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .body(Body::from(cursor.into_inner()))
        .unwrap())
}

// ─── PERSONAL OPDS/KOSYNC TOKEN & READING ACTIVITY ───

pub async fn rotate_sync_token(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
) -> AppResult<Json<serde_json::Value>> {
    let tok = crate::activity::rotate_user_sync_token(&state.db, user.id).await?;
    Ok(Json(serde_json::json!({ "sync_token": tok })))
}

#[derive(Deserialize, Default)]
pub struct ActivityQuery {
    #[serde(default)]
    pub days: Option<i64>,
    #[serde(default)]
    pub year: Option<i32>,
}

pub async fn get_activity(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    axum::extract::Query(q): axum::extract::Query<ActivityQuery>,
) -> AppResult<Json<crate::activity::ActivitySummary>> {
    let summary = crate::activity::get_summary(&state.db, user.id, q.days.unwrap_or(365), q.year).await?;
    Ok(Json(summary))
}

pub async fn log_activity(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Json(input): Json<crate::activity::ReadingLogInput>,
) -> AppResult<(StatusCode, Json<crate::activity::ReadingLogItem>)> {
    let item = crate::activity::log_reading(&state.db, user.id, input, "manual").await?;
    Ok((StatusCode::CREATED, Json(item)))
}

pub async fn get_activity_day(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(date): Path<String>,
) -> AppResult<Json<Vec<crate::activity::ReadingLogItem>>> {
    Ok(Json(crate::activity::logs_of_day(&state.db, user.id, &date).await?))
}

pub async fn update_activity(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(log_id): Path<String>,
    Json(input): Json<crate::activity::LogEdit>,
) -> AppResult<Json<crate::activity::ReadingLogItem>> {
    Ok(Json(crate::activity::update_log(&state.db, user.id, &log_id, input).await?))
}

pub async fn delete_activity(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(log_id): Path<String>,
) -> AppResult<StatusCode> {
    crate::activity::delete_log(&state.db, user.id, &log_id).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize, Default)]
pub struct DiscoverQuery {
    #[serde(default)]
    pub mood: Option<String>,
}

pub async fn discover_recommendations(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    axum::extract::Query(q): axum::extract::Query<DiscoverQuery>,
) -> AppResult<Json<crate::discover::RecommendationsResponse>> {
    let res = crate::discover::compute_recommendations(&state.db, user.id, q.mood.as_deref()).await?;
    Ok(Json(res))
}

pub async fn discover_external(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    axum::extract::Query(q): axum::extract::Query<DiscoverQuery>,
) -> AppResult<Json<Vec<crate::discover::ExternalDiscovery>>> {
    let res = crate::discover::discover_external(&state, user.id, q.mood.as_deref()).await?;
    Ok(Json(res))
}

#[derive(Deserialize, Default)]
pub struct SurpriseQuery {
    #[serde(default)]
    pub quelle: Option<String>,
}

/// Zieht ein zufälliges Buch aus NPR, Five Books oder Buchpreisen. Nie zwischenspeichern.
pub async fn discover_surprise(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    axum::extract::Query(q): axum::extract::Query<SurpriseQuery>,
) -> AppResult<([(axum::http::HeaderName, &'static str); 1], Json<crate::surprise::SurpriseBook>)> {
    let res = crate::surprise::draw(&state, user.id, q.quelle.as_deref()).await?;
    Ok(([(axum::http::header::CACHE_CONTROL, "no-store")], Json(res)))
}

pub async fn discover_universe(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
) -> AppResult<Json<crate::discover::UniverseResponse>> {
    let res = crate::discover::build_universe(&state.db, user.id).await?;
    Ok(Json(res))
}

pub async fn book_sync_history(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(book_id): Path<String>,
) -> AppResult<Json<crate::koreader::BookSyncHistory>> {
    crate::visibility::ensure_accessible(&state.db, user.id, &book_id).await?;
    let res = crate::koreader::get_book_sync_history(&state.db, user.id, &book_id).await?;
    Ok(Json(res))
}
