use axum::{
    body::Body,
    extract::{Extension, Multipart, Path, Query, State},
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio::io::AsyncWriteExt;
use tokio_util::io::ReaderStream;

use crate::{
    auth::CurrentUser,
    books::{self, BookDetail, BookInput, BookSummary, ReadingInput, ReadingState},
    covers::{self, MAX_COVER_BYTES},
    ebook::Format,
    error::{AppError, AppResult},
    ingest::{self, IngestOutcome},
    net,
    state::AppState,
    util::{encode_rfc5987, new_id, now_iso},
    visibility::{self, Scope},
};

#[derive(Deserialize, Default)]
pub struct ListQuery {
    /// `mine` (Standard), `shared` (freigegebene Bücher anderer) oder `all` (eigene und freigegebene).
    pub scope: Option<String>,
    /// Nur Bücher dieses Besitzers (Nutzer-ID); wirkt zusätzlich zu `scope`.
    pub owner: Option<i64>,
}

pub async fn list(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Query(q): Query<ListQuery>,
) -> AppResult<Json<Vec<BookSummary>>> {
    let scope = Scope::parse(q.scope.as_deref())?;
    let mut items = books::list(&state.db, user.id, scope, q.owner).await?;
    crate::stats::attach_reading_time(&state.db, user.id, &mut items).await?;
    Ok(Json(items))
}

#[derive(Deserialize)]
pub struct SharingBody {
    pub shared: bool,
}

/// Gibt ein eigenes Buch für andere Nutzer frei oder macht es wieder privat.
pub async fn set_sharing(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(id): Path<String>,
    Json(body): Json<SharingBody>,
) -> AppResult<Json<BookDetail>> {
    visibility::set_shared(&state.db, &state.config, &user, &id, body.shared).await?;
    Ok(Json(detail_with_time(&state, user.id, &id).await?))
}

/// Buchdetail mit Lesezeit (T86) für den eigenen Nutzer.
async fn detail_with_time(state: &AppState, user_id: i64, id: &str) -> AppResult<BookDetail> {
    let mut detail = books::detail(&state.db, user_id, id).await?;
    let mut one = [detail.summary.clone()];
    crate::stats::attach_reading_time(&state.db, user_id, &mut one).await?;
    let [summary] = one;
    detail.summary = summary;
    Ok(detail)
}

pub async fn get_one(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(id): Path<String>,
) -> AppResult<Json<BookDetail>> {
    Ok(Json(detail_with_time(&state, user.id, &id).await?))
}

#[derive(Deserialize)]
pub struct CreateBookBody {
    #[serde(flatten)]
    pub input: BookInput,
    #[serde(default)]
    pub ownership: Option<String>,
    #[serde(default)]
    pub add_to_wishlist: bool,
}

pub async fn create(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Json(body): Json<CreateBookBody>,
) -> AppResult<(StatusCode, Json<BookDetail>)> {
    let input = body.input.normalized()?;
    let cover_url = input.cover_url.clone();

    let mut tx = crate::util::begin_write(&state.db).await?;
    let id = books::insert(&mut tx, &input, user.id).await?;
    tx.commit().await?;

    let mut owned_in_lib = false;
    if let Some(ref own) = body.ownership {
        if !own.trim().is_empty() && own != "none" {
            if books::set_ownership(&state.db, user.id, &id, own).await.is_ok() {
                if let Some(norm_own) = books::normalize_ownership(own) {
                    owned_in_lib = books::is_owned_in_library(norm_own);
                }
            }
        }
    }
    if body.add_to_wishlist && !owned_in_lib {
        if let Ok(wl_id) = crate::shelves::ensure_default_wishlist(&state.db, user.id).await {
            let _ = sqlx::query(
                "INSERT OR IGNORE INTO shelf_books (shelf_id, book_id, added_at) VALUES (?, ?, ?)",
            )
            .bind(&wl_id)
            .bind(&id)
            .bind(now_iso())
            .execute(&state.db)
            .await;
        }
    }

    let preferred: Vec<String> = cover_url.into_iter().collect();
    let first_author = input.authors.first().cloned();
    let cover_state = state.clone();
    let cover_id = id.clone();
    let cover_title = input.title.clone();
    let cover_isbn = input.isbn13.clone().or_else(|| input.isbn10.clone());
    tokio::spawn(async move {
        let _ = covers::resolve_and_store_cover(
            &cover_state,
            &cover_id,
            &preferred,
            &cover_title,
            first_author.as_deref(),
            cover_isbn.as_deref(),
        )
        .await;
    });

    let detail = detail_with_time(&state, user.id, &id).await?;
    let _ = crate::circle::record_event(
        &state,
        user.id,
        "added",
        Some(&id),
        None,
        json!({
            "title": detail.summary.title,
            "authors": detail.summary.authors,
        }),
    )
    .await;
    Ok((StatusCode::CREATED, Json(detail)))
}

pub async fn update(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(id): Path<String>,
    Json(raw): Json<BookInput>,
) -> AppResult<Json<BookDetail>> {
    visibility::ensure_owner(&state.db, &state.config, &user, &id).await?;
    let input = raw.normalized()?;
    let mut tx = crate::util::begin_write(&state.db).await?;
    let prev: Option<(String, String, Option<i64>, Option<f64>)> = sqlx::query_as(
        "SELECT title, authors, page_count, series_index FROM books WHERE id = ?",
    )
    .bind(&id)
    .fetch_optional(&mut *tx)
    .await?;
    books::update(&mut tx, &id, &input).await?;
    if let Some((old_title, old_authors, old_pages, old_series_idx)) = prev {
        let mut changed: Vec<&'static str> = Vec::new();
        if input.title != old_title {
            changed.push("title");
        }
        let new_authors = serde_json::to_string(&input.authors).unwrap_or_else(|_| "[]".into());
        if new_authors != old_authors && !input.authors.is_empty() {
            changed.push("authors");
        }
        if input.page_count != old_pages && input.page_count.is_some() {
            changed.push("page_count");
        }
        if input.series_index != old_series_idx && input.series_index.is_some() {
            changed.push("series_index");
        }
        if !changed.is_empty() {
            crate::quality::mark_manual_fields(&mut tx, &id, user.id, &changed).await?;
        }
    }
    tx.commit().await?;
    // Metadaten in die EPUB-Datei schreiben, wenn der Nutzer das eingestellt hat (T83). Läuft im Hintergrund.
    crate::manage::spawn_auto_write(&state, user.id, vec![id.clone()]).await;
    Ok(Json(detail_with_time(&state, user.id, &id).await?))
}

pub async fn delete_one(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(id): Path<String>,
) -> AppResult<StatusCode> {
    visibility::ensure_owner(&state.db, &state.config, &user, &id).await?;
    let title = crate::audit::book_title(&state.db, &id).await;
    if !crate::trash::delete_book(&state, user.id, &id).await? {
        return Err(AppError::NotFound);
    }
    crate::audit::record(&state.db, &user, crate::audit::BOOK_DELETE, &id, title.as_deref(), None).await;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
pub struct PageBody {
    pub page: i64,
    #[serde(default)]
    pub date: Option<String>,
}

/// „Ich bin auf Seite …“: setzt nur die Seite und zählt die Differenz als Leseaktivität.
pub async fn set_page(
    state: State<AppState>,
    user: Extension<CurrentUser>,
    Path(id): Path<String>,
    Json(body): Json<PageBody>,
) -> AppResult<Json<ReadingState>> {
    visibility::ensure_accessible(&state.db, user.id, &id).await?;
    let input = books::page_input(&state.db, user.id, &id, body.page, body.date).await?;
    store_reading(&state, &user, &id, input).await
}

pub async fn update_reading(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(id): Path<String>,
    Json(raw): Json<serde_json::Value>,
) -> AppResult<Json<ReadingState>> {
    visibility::ensure_accessible(&state.db, user.id, &id).await?;
    let input = books::merge_reading_input(&state.db, user.id, &id, raw).await?;
    store_reading(&state, &user, &id, input).await
}

/// Speichert den Lesestand und meldet Beginn, Ende und Bewertung im Lesekreis.
async fn store_reading(state: &AppState, user: &CurrentUser, id: &str, input: ReadingInput) -> AppResult<Json<ReadingState>> {
    let prev: Option<(String, Option<i64>)> = sqlx::query_as(
        "SELECT status, rating FROM reading_states WHERE user_id = ? AND book_id = ?",
    )
    .bind(user.id)
    .bind(id)
    .fetch_optional(&state.db)
    .await?;
    let (prev_status, prev_rating) = prev.unwrap_or_else(|| ("unread".to_string(), None));

    let group_id = new_id();
    let saved = books::save_reading_with_activity(&state.db, user.id, id, input, &group_id).await?;

    if !saved.is_private {
        let book_meta: Option<(String, String)> =
            sqlx::query_as("SELECT title, authors FROM books WHERE id = ?")
                .bind(id)
                .fetch_optional(&state.db)
                .await
                .ok()
                .flatten();
        if let Some((title, authors_json)) = book_meta {
            let authors: Vec<String> = serde_json::from_str(&authors_json).unwrap_or_default();
            if saved.status == "reading" && prev_status != "reading" {
                let _ = crate::circle::record_event(
                    state,
                    user.id,
                    "started",
                    Some(id),
                    None,
                    json!({ "title": title, "authors": authors }),
                )
                .await;
            } else if saved.status == "read" && prev_status != "read" {
                let mut payload = json!({ "title": title, "authors": authors });
                if let Some(r) = saved.rating {
                    payload["rating"] = json!(r);
                }
                let _ = crate::circle::record_event(
                    state,
                    user.id,
                    "finished",
                    Some(id),
                    None,
                    payload,
                )
                .await;
            } else if saved.rating.is_some() && saved.rating != prev_rating {
                let _ = crate::circle::record_event(
                    state,
                    user.id,
                    "rated",
                    Some(id),
                    None,
                    json!({
                        "title": title,
                        "authors": authors,
                        "rating": saved.rating,
                    }),
                )
                .await;
            }
        }
    }

    Ok(Json(saved))
}

pub async fn update_plan(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(id): Path<String>,
    Json(input): Json<books::ReadingPlanInput>,
) -> AppResult<Json<ReadingState>> {
    visibility::ensure_accessible(&state.db, user.id, &id).await?;
    let saved = books::set_reading_plan(&state.db, user.id, &id, input).await?;
    Ok(Json(saved))
}

#[derive(Deserialize)]
pub struct BulkActionBody {
    pub book_ids: Vec<String>,
    pub action: String, // "status" | "ownership" | "shelf" | "tag_add" | "tag_remove" | "private" | "fields" | "delete"
    pub status: Option<String>,
    pub ownership: Option<String>,
    pub shelf_id: Option<String>,
    pub tag_id: Option<String>,
    pub is_private: Option<bool>,
    #[serde(default)]
    pub fields: Option<crate::manage::BulkFields>,
}

pub async fn bulk_action(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Json(body): Json<BulkActionBody>,
) -> AppResult<Json<serde_json::Value>> {
    if body.book_ids.is_empty() {
        return Err(AppError::bad("Keine Bücher ausgewählt."));
    }
    let mut affected: usize = 0;
    let mut undo_group_id: Option<String> = None;
    // Nutzerbezogene Aktionen wirken nur auf Bücher, die der Nutzer sehen darf; fremde IDs werden still übergangen.
    let book_ids: Vec<String> = if body.action == "delete" {
        body.book_ids.clone()
    } else {
        visibility::filter_accessible(&state.db, user.id, &body.book_ids).await?
    };

    match body.action.as_str() {
        "status" => {
            let status = body.status.as_deref().unwrap_or("").trim().to_ascii_lowercase();
            if !matches!(status.as_str(), "unread" | "reading" | "read" | "abandoned") {
                return Err(AppError::bad("Ungültiger Status."));
            }
            let gid = new_id();
            for bid in &book_ids {
                // Preserve existing rating, dates & notes when batch-changing status.
                let existing: Option<(Option<i64>, Option<i64>, Option<i64>, Option<String>, Option<String>, Option<String>)> =
                    sqlx::query_as(
                        "SELECT rating, current_page, current_chapter, started_at, finished_at, notes
                         FROM reading_states WHERE user_id = ? AND book_id = ?",
                    )
                    .bind(user.id)
                    .bind(bid)
                    .fetch_optional(&state.db)
                    .await?;
                let (rating, current_page, current_chapter, started_at, finished_at, notes) =
                    existing.unwrap_or((None, None, None, None, None, None));
                if books::save_reading_with_undo(
                    &state.db,
                    user.id,
                    bid,
                    ReadingInput {
                        status: status.clone(),
                        ownership: None,
                        rating,
                        current_page,
                        current_chapter,
                        started_at,
                        finished_at,
                        notes,
                        ..Default::default()
                    },
                    &gid,
                )
                .await
                .is_ok()
                {
                    affected += 1;
                }
            }
            if affected > 0 {
                undo_group_id = Some(gid);
            }
        }
        "ownership" => {
            let own = body.ownership.as_deref().unwrap_or("none");
            let gid = new_id();
            for bid in &book_ids {
                if books::set_ownership_with_undo(&state.db, user.id, bid, own, &gid).await.is_ok() {
                    affected += 1;
                }
            }
            if affected > 0 {
                undo_group_id = Some(gid);
            }
        }
        "private" => {
            let priv_flag = body.is_private.unwrap_or(true);
            for bid in &book_ids {
                if books::set_private(&state.db, user.id, bid, priv_flag).await.is_ok() {
                    affected += 1;
                }
            }
        }
        "shelf" => {
            let sid = body
                .shelf_id
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .ok_or_else(|| AppError::bad("Bitte ein Regal auswählen."))?;
            let shelf_row: Option<(String, Option<String>)> = sqlx::query_as(
                "SELECT name, filter_rule FROM shelves WHERE id = ? AND user_id = ?",
            )
            .bind(sid)
            .bind(user.id)
            .fetch_optional(&state.db)
            .await?;
            let (shelf_name, filter_rule) = shelf_row.ok_or(AppError::NotFound)?;
            if filter_rule.as_deref().is_some_and(|s| !s.trim().is_empty()) {
                return Err(AppError::bad(
                    "Intelligente Regale werden automatisch über ihre Filterregel befüllt.",
                ));
            }
            let is_kindle = crate::shelves::is_kindle_shelf_name(&shelf_name);
            let now = now_iso();
            let gid = new_id();
            for bid in &book_ids {
                let old_shelves = books::get_user_book_shelf_ids(&state.db, user.id, bid)
                    .await
                    .unwrap_or_default();
                let old_own = if is_kindle {
                    Some(
                        books::get_user_book_ownership(&state.db, user.id, bid)
                            .await
                            .unwrap_or_else(|_| "none".to_string()),
                    )
                } else {
                    None
                };
                let res = sqlx::query("INSERT OR IGNORE INTO shelf_books (shelf_id, book_id, added_at) VALUES (?, ?, ?)")
                    .bind(sid)
                    .bind(bid)
                    .bind(&now)
                    .execute(&state.db)
                    .await;
                if let Ok(r) = res {
                    if r.rows_affected() > 0 {
                        if let Ok(new_shelves) = books::get_user_book_shelf_ids(&state.db, user.id, bid).await {
                            let _ = books::record_shelves_undo(
                                &state.db,
                                user.id,
                                &gid,
                                bid,
                                &old_shelves,
                                &new_shelves,
                                &now,
                            )
                            .await;
                        }
                    }
                    if is_kindle {
                        let _ = books::mark_digital_owned(&state.db, user.id, bid).await;
                        if let Some(prev_own) = old_own {
                            if let Ok(new_own) = books::get_user_book_ownership(&state.db, user.id, bid).await {
                                if new_own != prev_own {
                                    let _ = books::record_undo_entry(
                                        &state.db,
                                        user.id,
                                        &gid,
                                        bid,
                                        "ownership",
                                        Some(&prev_own),
                                        Some(&new_own),
                                        &now,
                                    )
                                    .await;
                                }
                            }
                        }
                    }
                    affected += 1;
                }
            }
            if affected > 0 {
                undo_group_id = Some(gid);
            }
        }
        "tag_add" | "tag_remove" => {
            let tid = body
                .tag_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| AppError::bad("Tag-ID fehlt."))?;
            let owns_tag: Option<i64> = sqlx::query_scalar("SELECT 1 FROM tags WHERE id = ? AND user_id = ?")
                .bind(tid)
                .bind(user.id)
                .fetch_optional(&state.db)
                .await?;
            if owns_tag.is_none() {
                return Err(AppError::NotFound);
            }
            for bid in &book_ids {
                let res = if body.action == "tag_add" {
                    sqlx::query("INSERT OR IGNORE INTO book_tags (book_id, tag_id) VALUES (?, ?)")
                        .bind(bid)
                        .bind(tid)
                        .execute(&state.db)
                        .await?
                } else {
                    sqlx::query("DELETE FROM book_tags WHERE book_id = ? AND tag_id = ?")
                        .bind(bid)
                        .bind(tid)
                        .execute(&state.db)
                        .await?
                };
                if res.rows_affected() > 0 {
                    affected += 1;
                }
            }
        }
        "fields" => {
            let fields = body.fields.unwrap_or_default();
            let mut tx = crate::util::begin_write(&state.db).await?;
            let changed = crate::manage::set_fields(&mut tx, user.id, &book_ids, &fields).await?;
            tx.commit().await?;
            affected = changed.len();
            crate::manage::spawn_auto_write(&state, user.id, changed).await;
        }
        "delete" => {
            for bid in &book_ids {
                // Löschen darf nur der Besitzer oder der Admin bei geteilten Büchern ohne Besitzer.
                if visibility::ensure_owner(&state.db, &state.config, &user, bid)
                    .await
                    .is_err()
                {
                    continue;
                }
                let title = crate::audit::book_title(&state.db, bid).await;
                if crate::trash::delete_book(&state, user.id, bid).await? {
                    affected += 1;
                    crate::audit::record(
                        &state.db,
                        &user,
                        crate::audit::BOOK_DELETE,
                        bid,
                        title.as_deref(),
                        Some("Stapel-Aktion"),
                    )
                    .await;
                }
            }
        }
        _ => return Err(AppError::bad("Unbekannte Stapel-Aktion.")),
    }

    Ok(Json(json!({ "affected": affected, "undo_group_id": undo_group_id })))
}

// ─── MULTI-FILE UPLOAD ───

#[derive(Serialize)]
pub struct UploadItemResult {
    pub filename: String,
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub outcome: Option<IngestOutcome>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub existing_id: Option<String>,
}

#[derive(Deserialize, Default)]
pub struct UploadQuery {
    pub shelf: Option<String>,
}

pub async fn upload_many(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Query(q): Query<UploadQuery>,
    multipart: Multipart,
) -> AppResult<Json<Vec<UploadItemResult>>> {
    let auto_shelf = q
        .shelf
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.chars().count() <= 60)
        .map(str::to_string);
    handle_upload(&state, user.id, multipart, None, auto_shelf).await
}

pub async fn upload_for_book(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(id): Path<String>,
    multipart: Multipart,
) -> AppResult<Json<Vec<UploadItemResult>>> {
    visibility::ensure_owner(&state.db, &state.config, &user, &id).await?;
    handle_upload(&state, user.id, multipart, Some(id), None).await
}

async fn handle_upload(
    state: &AppState,
    user_id: i64,
    mut multipart: Multipart,
    target_book_id: Option<String>,
    auto_shelf: Option<String>,
) -> AppResult<Json<Vec<UploadItemResult>>> {
    let _ = tokio::fs::create_dir_all(state.config.tmp_dir()).await;
    let mut results = Vec::new();
    loop {
        let mut field = match multipart.next_field().await {
            Ok(Some(f)) => f,
            Ok(None) => break,
            Err(e) => {
                if results.is_empty() {
                    return Err(AppError::bad(format!("Upload konnte nicht gelesen werden: {e}")));
                }
                results.push(UploadItemResult {
                    filename: "Upload-Stream".into(),
                    ok: false,
                    outcome: None,
                    error: Some(format!("Weitere Datei im Upload konnte nicht gelesen werden: {e}")),
                    existing_id: None,
                });
                break;
            }
        };
        let filename = field.file_name().unwrap_or("buch.epub").to_string();
        let tmp_path = state.config.tmp_dir().join(format!("up_{}", new_id()));
        let mut out = match tokio::fs::File::create(&tmp_path).await {
            Ok(f) => f,
            Err(e) => {
                results.push(UploadItemResult {
                    filename,
                    ok: false,
                    outcome: None,
                    error: Some(format!("Temporäre Datei konnte nicht erstellt werden: {e}")),
                    existing_id: None,
                });
                continue;
            }
        };
        let mut written: usize = 0;
        let mut read_err: Option<String> = None;

        while let Some(chunk) = match field.chunk().await {
            Ok(c) => c,
            Err(e) => {
                read_err = Some(format!("Fehler beim Lesen der Datei: {e}"));
                None
            }
        } {
            written += chunk.len();
            if written > state.config.max_upload_bytes {
                read_err = Some("Die Datei überschreitet das Upload-Limit.".into());
                break;
            }
            if let Err(e) = out.write_all(&chunk).await {
                read_err = Some(format!("Fehler beim Speichern der Upload-Datei: {e}"));
                break;
            }
        }
        let _ = out.flush().await;
        drop(out);

        if let Some(err) = read_err {
            let _ = tokio::fs::remove_file(&tmp_path).await;
            results.push(UploadItemResult { filename, ok: false, outcome: None, error: Some(err), existing_id: None });
            continue;
        }

        let is_zip = filename.to_ascii_lowercase().ends_with(".zip");
        if is_zip && target_book_id.is_none() {
            tracing::info!(user_id, filename = %filename, bytes = written, "starting server-side ZIP upload extraction");
            let extracted = ingest::extract_ebooks_from_zip(state.config.tmp_dir(), tmp_path.clone()).await;
            let _ = tokio::fs::remove_file(&tmp_path).await;
            let target_shelf = auto_shelf.as_deref().unwrap_or("Kindle");
            match extracted {
                Ok(items) if items.is_empty() => {
                    results.push(UploadItemResult {
                        filename,
                        ok: false,
                        outcome: None,
                        error: Some("Im ZIP-Archiv wurden keine .mobi-, .azw3-, .azw-, .prc- oder .epub-Dateien gefunden.".into()),
                        existing_id: None,
                    });
                }
                Ok(items) => {
                    for (item_path, item_name) in items {
                        match ingest::ingest_temp_file(state, user_id, item_path, &item_name, None).await {
                            Ok(mut outcome) => {
                                let _ = crate::shelves::ensure_and_attach(
                                    &state.db,
                                    user_id,
                                    &outcome.book.id,
                                    target_shelf,
                                    "blue",
                                )
                                .await;
                                if let Ok(refreshed) = books::summary(&state.db, user_id, &outcome.book.id).await {
                                    outcome.book = refreshed;
                                }
                                results.push(UploadItemResult {
                                    filename: item_name,
                                    ok: true,
                                    outcome: Some(outcome),
                                    error: None,
                                    existing_id: None,
                                });
                            }
                            Err(AppError::Conflict { message, existing_id }) => {
                                if let Some(ref bid) = existing_id {
                                    let _ = crate::shelves::ensure_and_attach(
                                        &state.db,
                                        user_id,
                                        bid,
                                        target_shelf,
                                        "blue",
                                    )
                                    .await;
                                }
                                results.push(UploadItemResult {
                                    filename: item_name,
                                    ok: false,
                                    outcome: None,
                                    error: Some(message),
                                    existing_id,
                                });
                            }
                            Err(err) => results.push(UploadItemResult {
                                filename: item_name,
                                ok: false,
                                outcome: None,
                                error: Some(err.user_message()),
                                existing_id: None,
                            }),
                        }
                    }
                }
                Err(err) => {
                    results.push(UploadItemResult {
                        filename,
                        ok: false,
                        outcome: None,
                        error: Some(err.user_message()),
                        existing_id: None,
                    });
                }
            }
            continue;
        }

        match ingest::ingest_temp_file(state, user_id, tmp_path, &filename, target_book_id.as_deref()).await {
            Ok(mut outcome) => {
                if let Some(ref shelf_name) = auto_shelf {
                    let _ = crate::shelves::ensure_and_attach(
                        &state.db,
                        user_id,
                        &outcome.book.id,
                        shelf_name,
                        "blue",
                    )
                    .await;
                    if let Ok(refreshed) = books::summary(&state.db, user_id, &outcome.book.id).await {
                        outcome.book = refreshed;
                    }
                }
                tracing::info!(
                    user_id,
                    filename = %filename,
                    book_id = %outcome.book.id,
                    title = %outcome.book.title,
                    format = %outcome.format,
                    attached = outcome.attached_to_existing,
                    "ebook upload imported"
                );
                results.push(UploadItemResult {
                    filename,
                    ok: true,
                    outcome: Some(outcome),
                    error: None,
                    existing_id: None,
                });
            }
            Err(AppError::Conflict { message, existing_id }) => {
                if let (Some(ref shelf_name), Some(ref bid)) = (&auto_shelf, &existing_id) {
                    let _ = crate::shelves::ensure_and_attach(
                        &state.db,
                        user_id,
                        bid,
                        shelf_name,
                        "blue",
                    )
                    .await;
                }
                tracing::warn!(user_id, filename = %filename, existing_id = existing_id.as_deref().unwrap_or("-"), "ebook upload skipped (duplicate)");
                results.push(UploadItemResult {
                    filename,
                    ok: false,
                    outcome: None,
                    error: Some(message),
                    existing_id,
                });
            }
            Err(err) => {
                let msg = err.user_message();
                tracing::warn!(user_id, filename = %filename, error = %msg, "ebook upload failed");
                results.push(UploadItemResult {
                    filename,
                    ok: false,
                    outcome: None,
                    error: Some(msg),
                    existing_id: None,
                });
            }
        }
    }

    if results.is_empty() {
        return Err(AppError::bad("Keine Datei im Upload enthalten."));
    }
    let ok_count = results.iter().filter(|r| r.ok).count();
    let err_count = results.len() - ok_count;
    tracing::info!(user_id, total = results.len(), ok_count, err_count, "upload batch completed");
    Ok(Json(results))
}

// ─── FILE DOWNLOAD & DELETE ───

pub async fn download_file(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path((book_id, file_id)): Path<(String, String)>,
) -> AppResult<Response> {
    visibility::ensure_accessible(&state.db, user.id, &book_id).await?;
    let row: Option<(String, String, String)> = sqlx::query_as(
        "SELECT format, file_path, original_name FROM book_files WHERE id = ? AND book_id = ?",
    )
    .bind(&file_id)
    .bind(&book_id)
    .fetch_optional(&state.db)
    .await?;

    let (format_str, rel_path, original_name) = row.ok_or(AppError::NotFound)?;
    let full_path = state.config.books_dir().join(&rel_path);
    let file = tokio::fs::File::open(&full_path).await.map_err(|_| AppError::NotFound)?;
    let size = file.metadata().await?.len();

    let mime = match format_str.as_str() {
        "epub" => Format::Epub.mime(),
        "mobi" => Format::Mobi.mime(),
        "azw3" => Format::Azw3.mime(),
        _ => "application/octet-stream",
    };

    let ascii_name: String = original_name
        .chars()
        .map(|c| if c.is_ascii() && c != '"' && c != '\\' { c } else { '_' })
        .collect();
    let disp = format!(
        "attachment; filename=\"{}\"; filename*=UTF-8''{}",
        ascii_name,
        encode_rfc5987(&original_name)
    );

    let stream = ReaderStream::new(file);
    let resp = Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, mime)
        .header(header::CONTENT_LENGTH, size)
        .header(header::CONTENT_DISPOSITION, disp)
        .body(Body::from_stream(stream))
        .map_err(|e| AppError::Internal(e.into()))?;
    Ok(resp)
}

pub async fn delete_file(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path((book_id, file_id)): Path<(String, String)>,
) -> AppResult<StatusCode> {
    visibility::ensure_owner(&state.db, &state.config, &user, &book_id).await?;
    let title = crate::audit::book_title(&state.db, &book_id).await;
    let row: Option<(String, String)> = sqlx::query_as(
        "DELETE FROM book_files WHERE id = ? AND book_id = ? RETURNING file_path, original_name",
    )
    .bind(&file_id)
    .bind(&book_id)
    .fetch_optional(&state.db)
    .await?;
    let (rel, original_name) = row.ok_or(AppError::NotFound)?;
    crate::audit::record(
        &state.db,
        &user,
        crate::audit::BOOK_FILE_DELETE,
        &book_id,
        title.as_deref(),
        Some(&original_name),
    )
    .await;
    let _ = tokio::fs::remove_file(state.config.books_dir().join(rel)).await;
    Ok(StatusCode::NO_CONTENT)
}

// ─── COVERS ───

#[derive(Deserialize)]
pub struct CoverQuery {
    size: Option<String>,
}

pub async fn get_cover(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(id): Path<String>,
    Query(q): Query<CoverQuery>,
) -> AppResult<Response> {
    visibility::ensure_accessible(&state.db, user.id, &id).await?;
    let thumb = q.size.as_deref() == Some("thumb");
    let bytes = covers::read_cover_bytes(&state, &id, thumb).await?;
    let resp = Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "image/jpeg")
        .header(header::CACHE_CONTROL, "public, max-age=31536000, immutable")
        .body(Body::from(bytes))
        .map_err(|e| AppError::Internal(e.into()))?;
    Ok(resp)
}

#[derive(Deserialize)]
struct CoverUrlBody {
    url: String,
}

/// Accepts either `multipart/form-data` (image upload) or `application/json` (`{ "url": "..." }`).
pub async fn set_cover(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(id): Path<String>,
    headers: HeaderMap,
    body: axum::extract::Request,
) -> AppResult<Response> {
    visibility::ensure_owner(&state.db, &state.config, &user, &id).await?;
    let ct = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();

    let bytes = if ct.starts_with("application/json") {
        let raw = axum::body::to_bytes(body.into_body(), 64 * 1024)
            .await
            .map_err(|_| AppError::bad("Anfrage konnte nicht gelesen werden."))?;
        let parsed: CoverUrlBody =
            serde_json::from_slice(&raw).map_err(|_| AppError::bad("Ungültige Cover-URL."))?;
        let (img, _) = net::fetch_image(&state, &parsed.url, MAX_COVER_BYTES).await?;
        img
    } else if ct.starts_with("multipart/form-data") {
        let mut mp = Multipart::from_request(body, &state)
            .await
            .map_err(|_| AppError::bad("Ungültiger Bild-Upload."))?;
        let mut img_bytes = None;
        while let Some(field) = mp.next_field().await.map_err(|_| AppError::bad("Upload-Fehler."))? {
            let data = field.bytes().await.map_err(|_| AppError::bad("Datei konnte nicht gelesen werden."))?;
            if !data.is_empty() {
                img_bytes = Some(data.to_vec());
                break;
            }
        }
        img_bytes.ok_or_else(|| AppError::bad("Keine Bilddatei ausgewählt."))?
    } else {
        return Err(AppError::bad("Bitte ein Bild hochladen oder eine Bild-URL angeben."));
    };

    let version = covers::store_cover(&state, &id, bytes).await?;
    Ok(Json(json!({ "has_cover": true, "cover_version": version })).into_response())
}

use axum::extract::FromRequest;

pub async fn delete_cover(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(id): Path<String>,
) -> AppResult<Json<serde_json::Value>> {
    visibility::ensure_owner(&state.db, &state.config, &user, &id).await?;
    let version: Option<i64> = sqlx::query_scalar(
        "UPDATE books SET has_cover = 0, cover_version = cover_version + 1, updated_at = ?
         WHERE id = ? RETURNING cover_version",
    )
    .bind(now_iso())
    .bind(&id)
    .fetch_optional(&state.db)
    .await?;
    let version = version.ok_or(AppError::NotFound)?;
    covers::remove_cover_files(&state, &id).await;
    Ok(Json(json!({ "has_cover": false, "cover_version": version })))
}

pub async fn backfill_covers(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
) -> AppResult<Json<serde_json::Value>> {
    let owner_id = if state.config.is_admin(&user.username) {
        None
    } else {
        Some(user.id)
    };
    let report = covers::backfill_missing_covers(&state, owner_id).await?;
    let status = if report.queued > 0 || report.checking_existing > 0 {
        "started"
    } else {
        "idle"
    };
    tracing::info!(
        user = %user.username,
        status,
        queued = report.queued,
        checking_existing = report.checking_existing,
        "cover backfill triggered"
    );
    Ok(Json(json!({
        "status": status,
        "queued": report.queued,
        "checking_existing": report.checking_existing,
        "cleaned_placeholders": 0
    })))
}

#[derive(Deserialize)]
pub struct SeriesAssignItem {
    pub book_id: String,
    pub series_index: Option<f64>,
}

#[derive(Deserialize)]
pub struct SeriesAssignBody {
    pub series_name: String,
    #[serde(default)]
    pub items: Vec<SeriesAssignItem>,
    #[serde(default)]
    pub remove_book_ids: Vec<String>,
}

/// Assigns selected library books (with optional volume numbers) to a series and
/// removes unchecked books from that series in a single atomic transaction.
pub async fn assign_series(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Json(body): Json<SeriesAssignBody>,
) -> AppResult<Json<serde_json::Value>> {
    let name = body.series_name.trim().to_string();
    if name.is_empty() {
        return Err(AppError::bad("Bitte einen Namen für die Buchserie angeben."));
    }
    for item in &body.items {
        visibility::ensure_owner(&state.db, &state.config, &user, &item.book_id).await?;
    }
    for bid in &body.remove_book_ids {
        visibility::ensure_owner(&state.db, &state.config, &user, bid).await?;
    }

    let now = now_iso();
    let mut tx = crate::util::begin_write(&state.db).await?;
    let mut assigned = 0usize;
    let mut removed = 0usize;

    for item in &body.items {
        let idx = item.series_index.filter(|n| n.is_finite() && *n > 0.0 && *n < 10_000.0);
        let res = sqlx::query("UPDATE books SET series = ?, series_index = ?, updated_at = ? WHERE id = ?")
            .bind(&name)
            .bind(idx)
            .bind(&now)
            .bind(&item.book_id)
            .execute(&mut *tx)
            .await?;
        if res.rows_affected() > 0 {
            assigned += 1;
        }
    }

    for bid in &body.remove_book_ids {
        let res = sqlx::query("UPDATE books SET series = NULL, series_index = NULL, updated_at = ? WHERE id = ?")
            .bind(&now)
            .bind(bid)
            .execute(&mut *tx)
            .await?;
        if res.rows_affected() > 0 {
            removed += 1;
        }
    }

    tx.commit().await?;
    tracing::info!(user = %user.username, series = %name, assigned, removed, "series books updated");
    Ok(Json(json!({ "series_name": name, "assigned": assigned, "removed": removed })))
}

#[derive(Deserialize, Default)]
pub struct UndoBooksBody {
    #[serde(default)]
    pub group_id: Option<String>,
}

pub async fn undo_books(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    body: axum::body::Bytes,
) -> AppResult<Json<books::UndoReport>> {
    let parsed: UndoBooksBody = if body.iter().all(|b| b.is_ascii_whitespace()) {
        UndoBooksBody::default()
    } else {
        serde_json::from_slice(&body)
            .map_err(|_| AppError::bad("Ungültige JSON-Anfrage für Rückgängig."))?
    };
    let group_id = parsed
        .group_id
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let report = books::undo_last_change(&state.db, user.id, group_id).await?;
    Ok(Json(report))
}

pub async fn sync_diagnosis(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(id): Path<String>,
) -> AppResult<Json<crate::koreader::SyncDiagnosis>> {
    visibility::ensure_accessible(&state.db, user.id, &id).await?;
    let diag = crate::koreader::get_sync_diagnosis(&state, user.id, &id).await?;
    Ok(Json(diag))
}

#[derive(Deserialize)]
pub struct SyncResolveBody {
    pub target_source: String,
    #[serde(default)]
    pub percentage: Option<f64>,
    #[serde(default)]
    pub current_page: Option<i64>,
    #[serde(default)]
    pub current_chapter: Option<i64>,
}

pub async fn sync_resolve(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(id): Path<String>,
    Json(body): Json<SyncResolveBody>,
) -> AppResult<Json<crate::koreader::SyncDiagnosis>> {
    visibility::ensure_accessible(&state.db, user.id, &id).await?;
    let resolved = crate::koreader::resolve_sync_conflict(
        &state,
        user.id,
        &id,
        &body.target_source,
        body.percentage,
        body.current_page,
        body.current_chapter,
    )
    .await?;
    Ok(Json(resolved))
}

