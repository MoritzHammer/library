//! Buch aufteilen: Dateien, die am falschen Buch hängen, in ein neues oder ein anderes Buch verschieben.
//! Zitate und Gerätestände, die zu diesen Dateien gehören, gehen mit.

use axum::{
    extract::{Extension, Path, State},
    Json,
};
use serde::{Deserialize, Serialize};

use crate::{
    audit,
    auth::CurrentUser,
    books::{self, BookDetail, BookInput},
    ebook,
    error::{AppError, AppResult},
    ingest,
    state::AppState,
};

#[derive(Deserialize)]
pub struct SplitBody {
    pub file_ids: Vec<String>,
    /// Ziel ist ein vorhandenes eigenes Buch. Ohne Angabe entsteht ein neues.
    #[serde(default)]
    pub target_book_id: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub authors: Vec<String>,
}

#[derive(Serialize)]
pub struct FileMeta {
    pub title: String,
    pub authors: Vec<String>,
}

#[derive(sqlx::FromRow, Clone)]
struct FileRow {
    id: String,
    file_path: String,
    original_name: String,
    format: String,
    sha256: String,
}

async fn load_files(state: &AppState, user_id: i64, book_id: &str) -> AppResult<Vec<FileRow>> {
    let own: Option<i64> = sqlx::query_scalar("SELECT 1 FROM books WHERE id = ? AND added_by = ?")
        .bind(book_id)
        .bind(user_id)
        .fetch_optional(&state.db)
        .await?;
    own.ok_or(AppError::NotFound)?;
    Ok(sqlx::query_as("SELECT id, file_path, original_name, format, sha256 FROM book_files WHERE book_id = ?")
        .bind(book_id)
        .fetch_all(&state.db)
        .await?)
}

/// Metadaten und Cover aus der Datei; ist sie unlesbar, zählt der Dateiname.
async fn read_meta(state: &AppState, file: &FileRow) -> AppResult<(BookInput, Option<Vec<u8>>)> {
    let path = state.config.books_dir().join(&file.file_path);
    let name = file.original_name.clone();
    let page_chars = state.config.page_chars;
    let meta = tokio::task::spawn_blocking(move || {
        std::panic::catch_unwind(|| {
            let format = ebook::detect(&path, &name)?;
            ebook::extract(&path, format, page_chars).ok()
        })
        .ok()
        .flatten()
        .unwrap_or_default()
    })
    .await?;
    Ok((ingest::meta_to_input(&meta, &file.original_name)?, meta.cover))
}

/// Vorschlag für Titel und Autor des neuen Buchs.
pub async fn file_meta_handler(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path((book_id, file_id)): Path<(String, String)>,
) -> AppResult<Json<FileMeta>> {
    let files = load_files(&state, user.id, &book_id).await?;
    let file = files.into_iter().find(|f| f.id == file_id).ok_or(AppError::NotFound)?;
    let (input, _) = read_meta(&state, &file).await?;
    Ok(Json(FileMeta { title: input.title, authors: input.authors }))
}

pub async fn split_book(state: &AppState, user_id: i64, book_id: &str, body: SplitBody) -> AppResult<BookDetail> {
    let files = load_files(state, user_id, book_id).await?;
    let chosen: Vec<FileRow> = files.iter().filter(|f| body.file_ids.contains(&f.id)).cloned().collect();
    if chosen.is_empty() || chosen.len() != body.file_ids.len() {
        return Err(AppError::bad("Bitte mindestens eine Datei dieses Buchs auswählen."));
    }
    // EPUB zuerst: Dort stehen die besten Angaben und meist ein Cover.
    let lead = chosen.iter().find(|f| f.format == "epub").unwrap_or(&chosen[0]);
    let (meta, cover) = read_meta(state, lead).await?;

    let target = body.target_book_id.as_deref().filter(|t| !t.trim().is_empty());
    if let Some(t) = target {
        if t == book_id {
            return Err(AppError::bad("Bitte ein anderes Buch als Ziel wählen."));
        }
        for have in load_files(state, user_id, t).await? {
            if let Some(dup) = chosen.iter().find(|f| f.sha256 == have.sha256) {
                return Err(AppError::bad(format!("„{}“ ist im Zielbuch schon vorhanden.", dup.original_name)));
            }
        }
    }

    let mut tx = crate::util::begin_write(&state.db).await?;
    let target_id = match target {
        Some(t) => t.to_string(),
        None => {
            let mut input = meta;
            if let Some(title) = body.title.filter(|t| !t.trim().is_empty()) {
                input.title = title;
            }
            if body.authors.iter().any(|a| !a.trim().is_empty()) {
                input.authors = body.authors;
            }
            // Das neue Buch erbt keine ungültige ISBN aus der Datei.
            input.isbn13 = input.isbn13.filter(|i| crate::util::is_valid_isbn13(i));
            books::insert(&mut tx, &input.normalized()?, user_id).await?
        }
    };
    for f in &chosen {
        sqlx::query("UPDATE book_files SET book_id = ? WHERE id = ?").bind(&target_id).bind(&f.id).execute(&mut *tx).await?;
        sqlx::query("UPDATE book_quotes SET book_id = ? WHERE book_id = ? AND file_id = ?")
            .bind(&target_id)
            .bind(book_id)
            .bind(&f.id)
            .execute(&mut *tx)
            .await?;
        sqlx::query(
            "UPDATE koreader_sync_history SET book_id = ? WHERE book_id = ?
             AND document IN (SELECT koreader_hash FROM book_file_hashes WHERE book_file_id = ?)",
        )
        .bind(&target_id)
        .bind(book_id)
        .bind(&f.id)
        .execute(&mut *tx)
        .await?;
    }
    // Ohne Dateien ist das alte Buch nicht mehr digital vorhanden.
    if chosen.len() == files.len() {
        sqlx::query(
            "UPDATE reading_states SET ownership = CASE ownership WHEN 'both' THEN 'physical' ELSE 'none' END, updated_at = ?
             WHERE user_id = ? AND book_id = ? AND ownership IN ('digital', 'both')",
        )
        .bind(crate::util::now_iso())
        .bind(user_id)
        .bind(book_id)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;

    books::mark_digital_owned(&state.db, user_id, &target_id).await?;
    let has_cover: bool =
        sqlx::query_scalar("SELECT has_cover FROM books WHERE id = ?").bind(&target_id).fetch_one(&state.db).await?;
    if let (false, Some(bytes)) = (has_cover, cover) {
        if let Err(err) = crate::covers::store_cover(state, &target_id, bytes).await {
            tracing::warn!(error = %err, "could not store cover after split");
        }
    }
    books::detail(&state.db, user_id, &target_id).await
}

pub async fn split_handler(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(book_id): Path<String>,
    Json(body): Json<SplitBody>,
) -> AppResult<Json<BookDetail>> {
    let title = audit::book_title(&state.db, &book_id).await;
    let count = body.file_ids.len();
    let detail = split_book(&state, user.id, &book_id, body).await?;
    let note = format!("{count} Datei(en) nach {} ({})", detail.summary.id, detail.summary.title);
    audit::record(&state.db, &user, audit::BOOK_SPLIT, &book_id, title.as_deref(), Some(&note)).await;
    Ok(Json(detail))
}
