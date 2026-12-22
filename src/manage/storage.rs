//! Speicher-Übersicht über die eigenen Buchdateien: Summe, Formate, größte Dateien,
//! Bücher mit mehreren Dateien und Einträge, deren Datei fehlt.

use std::collections::BTreeMap;

use axum::{
    extract::{Extension, State},
    Json,
};
use serde::Serialize;

use crate::{auth::CurrentUser, error::AppResult, state::AppState};

const MAX_LARGEST: usize = 20;

#[derive(Serialize, Clone, sqlx::FromRow)]
pub struct StoredFile {
    pub file_id: String,
    pub book_id: String,
    pub title: String,
    pub format: String,
    pub original_name: String,
    pub size: i64,
    #[serde(skip)]
    file_path: String,
    #[serde(skip)]
    original_path: Option<String>,
}

#[derive(Serialize)]
pub struct FormatSum {
    pub format: String,
    pub count: usize,
    pub size: i64,
}

#[derive(Serialize)]
pub struct MultiFileBook {
    pub book_id: String,
    pub title: String,
    pub formats: Vec<String>,
    pub size: i64,
}

#[derive(Serialize)]
pub struct StorageReport {
    pub file_count: usize,
    pub files_size: i64,
    pub covers_size: u64,
    /// Original-Sicherungen vor dem Zurückschreiben oder Reparieren.
    pub originals_size: u64,
    pub trash_size: i64,
    pub free: Option<u64>,
    pub formats: Vec<FormatSum>,
    pub largest: Vec<StoredFile>,
    pub multi: Vec<MultiFileBook>,
    pub missing: Vec<StoredFile>,
}

pub async fn storage_report(state: &AppState, user_id: i64) -> AppResult<StorageReport> {
    let mut files: Vec<StoredFile> = sqlx::query_as(
        "SELECT f.id AS file_id, f.book_id, b.title, f.format, f.original_name, f.file_size AS size,
                f.file_path, f.original_path
         FROM book_files f JOIN books b ON b.id = f.book_id WHERE b.added_by = ?
         ORDER BY f.file_size DESC, b.title",
    )
    .bind(user_id)
    .fetch_all(&state.db)
    .await?;
    let covers: Vec<String> = sqlx::query_scalar("SELECT id FROM books WHERE added_by = ? AND has_cover = 1")
        .bind(user_id)
        .fetch_all(&state.db)
        .await?;
    let trash_size: i64 = sqlx::query_scalar("SELECT COALESCE(SUM(file_size), 0) FROM book_trash WHERE user_id = ?")
        .bind(user_id)
        .fetch_one(&state.db)
        .await?;

    let st = state.clone();
    let probe: Vec<(String, Option<String>)> = files.iter().map(|f| (f.file_path.clone(), f.original_path.clone())).collect();
    let (exists, originals_size, covers_size, free) = tokio::task::spawn_blocking(move || {
        let books = st.config.books_dir();
        let size = |p: std::path::PathBuf| std::fs::metadata(p).map(|m| m.len()).unwrap_or(0);
        let exists: Vec<bool> = probe.iter().map(|(p, _)| books.join(p).is_file()).collect();
        let originals: u64 = probe.iter().filter_map(|(_, o)| o.as_ref()).map(|o| size(books.join(o))).sum();
        let covers: u64 = covers
            .iter()
            .flat_map(|id| [false, true].map(|t| crate::covers::cover_path(&st, id, t)))
            .map(size)
            .sum();
        (exists, originals, covers, crate::file_writeback::free_bytes(&books))
    })
    .await?;

    let mut missing = Vec::new();
    let mut present = Vec::new();
    for (f, ok) in files.drain(..).zip(exists) {
        if ok { present.push(f) } else { missing.push(f) }
    }
    let mut formats: BTreeMap<String, (usize, i64)> = BTreeMap::new();
    let mut per_book: BTreeMap<String, MultiFileBook> = BTreeMap::new();
    for f in &present {
        let e = formats.entry(f.format.clone()).or_default();
        e.0 += 1;
        e.1 += f.size;
        let b = per_book.entry(f.book_id.clone()).or_insert_with(|| MultiFileBook {
            book_id: f.book_id.clone(),
            title: f.title.clone(),
            formats: Vec::new(),
            size: 0,
        });
        b.formats.push(f.format.clone());
        b.size += f.size;
    }
    let mut multi: Vec<MultiFileBook> = per_book.into_values().filter(|b| b.formats.len() > 1).collect();
    multi.sort_by(|a, b| b.size.cmp(&a.size));
    multi.iter_mut().for_each(|b| b.formats.sort());

    Ok(StorageReport {
        file_count: present.len(),
        files_size: present.iter().map(|f| f.size).sum(),
        covers_size,
        originals_size,
        trash_size,
        free,
        formats: formats.into_iter().map(|(format, (count, size))| FormatSum { format, count, size }).collect(),
        largest: present.into_iter().take(MAX_LARGEST).collect(),
        multi,
        missing,
    })
}

pub async fn storage_handler(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
) -> AppResult<Json<StorageReport>> {
    Ok(Json(storage_report(&state, user.id).await?))
}
