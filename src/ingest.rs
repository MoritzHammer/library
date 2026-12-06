//! E-book file ingestion: hashing, deduplication, metadata/cover extraction
//! and moving files into DATA_DIR/books/{book_id}/{file_id}.{ext}.

use std::path::{Path, PathBuf};

use serde::Serialize;
use sha2::{Digest, Sha256};
use tokio::io::AsyncReadExt;

use crate::{
    books::{self, BookInput, BookSummary},
    covers,
    ebook,
    error::{AppError, AppResult},
    state::AppState,
    util::{new_id, normalize_isbn, now_iso, sanitize_filename, split_subjects, title_from_filename},
};

#[derive(Debug, Serialize)]
pub struct IngestOutcome {
    pub book: BookSummary,
    pub file_id: String,
    pub format: String,
    pub attached_to_existing: bool,
}

async fn sha256_file(path: &Path) -> AppResult<(String, i64)> {
    let mut file = tokio::fs::File::open(path).await?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 64 * 1024];
    let mut total: i64 = 0;
    loop {
        let n = file.read(&mut buf).await?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        total += n as i64;
    }
    Ok((hex::encode(hasher.finalize()), total))
}

/// Ingests an e-book stored at `tmp_path`. Always removes `tmp_path` on error.
pub async fn ingest_temp_file(
    state: &AppState,
    user_id: i64,
    tmp_path: PathBuf,
    original_name: &str,
    target_book_id: Option<&str>,
    annas_md5: Option<&str>,
) -> AppResult<IngestOutcome> {
    let res = ingest_inner(state, user_id, &tmp_path, original_name, target_book_id, annas_md5).await;
    if res.is_err() {
        let _ = tokio::fs::remove_file(&tmp_path).await;
    }
    res
}

async fn ingest_inner(
    state: &AppState,
    user_id: i64,
    tmp_path: &Path,
    original_name: &str,
    target_book_id: Option<&str>,
    annas_md5: Option<&str>,
) -> AppResult<IngestOutcome> {
    let safe_name = sanitize_filename(original_name);
    let (sha256, file_size) = sha256_file(tmp_path).await?;
    if file_size == 0 {
        return Err(AppError::bad("Die Datei ist leer."));
    }

    // Reject exact file duplicates cleanly with a link to the existing book.
    if let Some(existing_book_id) = sqlx::query_scalar::<_, String>(
        "SELECT book_id FROM book_files WHERE sha256 = ? LIMIT 1",
    )
    .bind(&sha256)
    .fetch_optional(&state.db)
    .await?
    {
        return Err(AppError::Conflict {
            message: "Diese Datei ist bereits in der Bibliothek vorhanden.".into(),
            existing_id: Some(existing_book_id),
        });
    }

    let path_for_parse = tmp_path.to_path_buf();
    let name_for_parse = safe_name.clone();
    let page_chars = state.config.page_chars;

    let (format, meta) = tokio::task::spawn_blocking(move || -> AppResult<(ebook::Format, ebook::ExtractedMeta)> {
        let format = ebook::detect(&path_for_parse, &name_for_parse).ok_or_else(|| {
            AppError::bad("Nicht unterstütztes Dateiformat. Erlaubt sind .epub, .mobi und .azw3.")
        })?;
        let meta = ebook::extract(&path_for_parse, format, page_chars).unwrap_or_else(|err| {
            tracing::warn!(error = %err, "ebook metadata extraction failed, falling back to filename");
            ebook::ExtractedMeta::default()
        });
        Ok((format, meta))
    })
    .await??;

    // Determine whether we attach to an existing book (explicit target or ISBN match).
    let (book_id, attached_to_existing) = if let Some(tid) = target_book_id {
        let exists: Option<i64> = sqlx::query_scalar("SELECT 1 FROM books WHERE id = ?")
            .bind(tid)
            .fetch_optional(&state.db)
            .await?;
        if exists.is_none() {
            return Err(AppError::NotFound);
        }
        (tid.to_string(), true)
    } else if let Some(isbn13) = meta.isbn.as_deref() {
        if let Some(existing) = books::find_by_isbn(&state.db, isbn13).await? {
            (existing, true)
        } else {
            let input = meta_to_input(&meta, &safe_name)?;
            let mut tx = state.db.begin().await?;
            let id = books::insert(&mut tx, &input, user_id).await?;
            tx.commit().await?;
            (id, false)
        }
    } else {
        let input = meta_to_input(&meta, &safe_name)?;
        let mut tx = state.db.begin().await?;
        let id = books::insert(&mut tx, &input, user_id).await?;
        tx.commit().await?;
        (id, false)
    };

    // Move file into its final directory.
    let file_id = new_id();
    let rel_path = format!("{book_id}/{file_id}.{}", format.as_str());
    let dest_dir = state.config.books_dir().join(&book_id);
    tokio::fs::create_dir_all(&dest_dir).await?;
    let dest_path = state.config.books_dir().join(&rel_path);
    if tokio::fs::rename(tmp_path, &dest_path).await.is_err() {
        // Cross-device fallback.
        tokio::fs::copy(tmp_path, &dest_path).await?;
        let _ = tokio::fs::remove_file(tmp_path).await;
    }

    let hash_path = dest_path.clone();
    let koreader_hash = tokio::task::spawn_blocking(move || crate::koreader::partial_md5(&hash_path).ok())
        .await
        .ok()
        .flatten();

    sqlx::query(
        "INSERT INTO book_files (id, book_id, format, file_path, original_name, file_size, sha256, koreader_hash, uploaded_by, uploaded_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&file_id)
    .bind(&book_id)
    .bind(format.as_str())
    .bind(&rel_path)
    .bind(&safe_name)
    .bind(file_size)
    .bind(&sha256)
    .bind(&koreader_hash)
    .bind(user_id)
    .bind(now_iso())
    .execute(&state.db)
    .await?;

    // Backfill annas_md5 and estimated pages if missing.
    if let Some(md5) = annas_md5 {
        let _ = sqlx::query("UPDATE books SET annas_md5 = COALESCE(annas_md5, ?), updated_at = ? WHERE id = ?")
            .bind(md5)
            .bind(now_iso())
            .bind(&book_id)
            .execute(&state.db)
            .await;
    }
    if let Some(est_pages) = meta.estimated_pages {
        let _ = sqlx::query(
            "UPDATE books SET page_count = ?, page_count_source = 'estimate', updated_at = ?
             WHERE id = ? AND page_count IS NULL",
        )
        .bind(est_pages)
        .bind(now_iso())
        .bind(&book_id)
        .execute(&state.db)
        .await;
    }

    // Store embedded cover if the book does not have one yet.
    if let Some(cover_bytes) = meta.cover {
        let has_cover: bool = sqlx::query_scalar("SELECT has_cover FROM books WHERE id = ?")
            .bind(&book_id)
            .fetch_one(&state.db)
            .await?;
        if !has_cover {
            if let Err(err) = covers::store_cover(state, &book_id, cover_bytes).await {
                tracing::warn!(error = %err, "could not store extracted cover");
            }
        }
    }

    let _ = books::mark_digital_owned(&state.db, user_id, &book_id).await;
    let book = books::summary(&state.db, user_id, &book_id).await?;
    Ok(IngestOutcome {
        book,
        file_id,
        format: format.as_str().to_string(),
        attached_to_existing,
    })
}

fn meta_to_input(meta: &ebook::ExtractedMeta, filename: &str) -> AppResult<BookInput> {
    let (isbn13, isbn10) = meta
        .isbn
        .as_deref()
        .and_then(normalize_isbn)
        .map(|(i13, i10)| (Some(i13), i10))
        .unwrap_or((None, None));
    let input = BookInput {
        title: meta.title.clone().unwrap_or_else(|| title_from_filename(filename)),
        subtitle: None,
        authors: meta.authors.clone(),
        isbn13,
        isbn10,
        publisher: meta.publisher.clone(),
        published_date: meta.published_date.clone(),
        language: meta.language.clone(),
        description: meta.description.clone(),
        page_count: meta.estimated_pages,
        page_count_source: meta.estimated_pages.map(|_| "estimate".into()),
        series: meta.series.clone(),
        series_index: meta.series_index,
        genres: split_subjects(&meta.subjects),
        cover_url: None,
    };
    input.normalized()
}

// ─── BOOKDROP / WATCH-FOLDER AUTO-INGEST ───

#[derive(Debug, Serialize)]
pub struct InboxScanReport {
    pub scanned: usize,
    pub imported: usize,
    pub duplicates: usize,
    pub failed: Vec<String>,
}

/// Scans `DATA_DIR/inbox` for `.epub`, `.mobi`, `.azw3` files and ingests them.
/// Successfully imported files are moved out into `DATA_DIR/books`. Duplicates
/// are moved into `DATA_DIR/inbox/duplicates/` so they aren't re-processed every tick.
pub async fn scan_inbox(state: &AppState, user_id: i64) -> AppResult<InboxScanReport> {
    let inbox = state.config.inbox_dir();
    let mut report = InboxScanReport { scanned: 0, imported: 0, duplicates: 0, failed: Vec::new() };
    let mut entries = match tokio::fs::read_dir(&inbox).await {
        Ok(e) => e,
        Err(_) => return Ok(report),
    };

    let mut files = Vec::new();
    while let Ok(Some(entry)) = entries.next_entry().await {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_ascii_lowercase())
            .unwrap_or_default();
        if matches!(ext.as_str(), "epub" | "mobi" | "azw3") {
            files.push(path);
        }
    }

    for path in files {
        report.scanned += 1;
        let orig_name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("buch.epub")
            .to_string();

        // Copy to tmp_dir first so ingest_temp_file can safely remove/move it.
        let tmp = state.config.tmp_dir().join(format!("in_{}", new_id()));
        if let Err(err) = tokio::fs::copy(&path, &tmp).await {
            report.failed.push(format!("{orig_name}: {err}"));
            continue;
        }

        match ingest_temp_file(state, user_id, tmp, &orig_name, None, None).await {
            Ok(_) => {
                report.imported += 1;
                let _ = tokio::fs::remove_file(&path).await;
            }
            Err(AppError::Conflict { .. }) => {
                report.duplicates += 1;
                let dup_dir = inbox.join("duplicates");
                let _ = tokio::fs::create_dir_all(&dup_dir).await;
                let dest = dup_dir.join(&orig_name);
                if tokio::fs::rename(&path, &dest).await.is_err() {
                    let _ = tokio::fs::remove_file(&path).await;
                }
            }
            Err(err) => {
                report.failed.push(format!("{orig_name}: {}", err.user_message()));
            }
        }
    }
    Ok(report)
}

