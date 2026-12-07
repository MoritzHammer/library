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
    util::{new_id, normalize_isbn, now_iso, sanitize_filename, split_subjects},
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
        let extracted = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            ebook::extract(&path_for_parse, format, page_chars)
        }));
        let meta = match extracted {
            Ok(Ok(m)) => m,
            Ok(Err(err)) => {
                tracing::warn!(error = %err, "ebook metadata extraction failed, falling back to filename");
                ebook::ExtractedMeta::default()
            }
            Err(_) => {
                tracing::warn!("ebook metadata extraction panicked, falling back to filename");
                ebook::ExtractedMeta::default()
            }
        };
        Ok((format, meta))
    })
    .await??;

    // Determine whether we attach to an existing book (explicit target, ISBN match, or exact title match).
    let fn_fallback = crate::util::parse_filename_fallback(original_name);
    let effective_isbn = meta.isbn.as_deref().or(fn_fallback.isbn.as_deref());
    let effective_md5 = annas_md5.or(fn_fallback.md5.as_deref());
    let parsed_input = meta_to_input(&meta, original_name).ok();
    let (book_id, attached_to_existing) = if let Some(tid) = target_book_id {
        let exists: Option<i64> = sqlx::query_scalar("SELECT 1 FROM books WHERE id = ?")
            .bind(tid)
            .fetch_optional(&state.db)
            .await?;
        if exists.is_none() {
            return Err(AppError::NotFound);
        }
        (tid.to_string(), true)
    } else if let Some(isbn13) = effective_isbn {
        if let Some(existing) = books::find_by_isbn(&state.db, isbn13).await? {
            (existing, true)
        } else {
            let input = meta_to_input(&meta, original_name)?;
            if let Some(existing) = books::find_by_title(&state.db, &input.title).await? {
                (existing, true)
            } else {
                let mut tx = state.db.begin().await?;
                let id = books::insert(&mut tx, &input, user_id).await?;
                tx.commit().await?;
                (id, false)
            }
        }
    } else {
        let input = meta_to_input(&meta, original_name)?;
        if let Some(existing) = books::find_by_title(&state.db, &input.title).await? {
            (existing, true)
        } else {
            let mut tx = state.db.begin().await?;
            let id = books::insert(&mut tx, &input, user_id).await?;
            tx.commit().await?;
            (id, false)
        }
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

    // Non-destructively fill any missing metadata fields on existing books.
    if attached_to_existing {
        if let Some(ref input) = parsed_input {
            let _ = books::backfill_missing_metadata(&state.db, &book_id, input).await;
        }
    }

    // Backfill annas_md5 and estimated pages if missing.
    if let Some(md5) = effective_md5 {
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

    // Store embedded cover if the book does not have one yet, otherwise fetch online in background
    // using the shared cover_semaphore to avoid OOM/CPU spikes during large ZIP imports.
    let mut has_cover: bool = sqlx::query_scalar("SELECT has_cover FROM books WHERE id = ?")
        .bind(&book_id)
        .fetch_one(&state.db)
        .await?;
    if !has_cover {
        if let Some(cover_bytes) = meta.cover {
            match covers::store_cover(state, &book_id, cover_bytes).await {
                Ok(_) => has_cover = true,
                Err(err) => tracing::warn!(error = %err, "could not store extracted cover"),
            }
        }
    }
    if !has_cover {
        let st = state.clone();
        let bid = book_id.clone();
        let title = meta
            .title
            .clone()
            .filter(|t| !t.trim().is_empty())
            .unwrap_or_else(|| fn_fallback.title.clone());
        let author = meta
            .authors
            .first()
            .cloned()
            .or_else(|| fn_fallback.authors.first().cloned());
        let isbn = meta.isbn.clone().or(fn_fallback.isbn.clone());
        tokio::spawn(async move {
            let Ok(_permit) = st.cover_semaphore.clone().acquire_owned().await else { return };
            let _ = covers::resolve_and_store_cover(
                &st,
                &bid,
                &[],
                &title,
                author.as_deref(),
                isbn.as_deref(),
            )
            .await;
        });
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

/// Recursively extracts `.mobi`, `.azw3`, `.azw`, `.prc`, and `.epub` files (plus extensionless EPUB/MOBI
/// files detected by magic bytes) from a ZIP archive into short-named temporary files, ignoring sidecar
/// `.sdr/` folders and macOS resource forks (`__MACOSX/`, `._*`).
pub async fn extract_ebooks_from_zip(
    tmp_dir: PathBuf,
    zip_path: PathBuf,
) -> AppResult<Vec<(PathBuf, String)>> {
    tokio::task::spawn_blocking(move || -> AppResult<Vec<(PathBuf, String)>> {
        use std::io::Read;

        const MAX_FILES: usize = 1000;
        const MAX_SINGLE_BYTES: u64 = 150 * 1024 * 1024;
        const MAX_TOTAL_BYTES: u64 = 1500 * 1024 * 1024;

        let _ = std::fs::create_dir_all(&tmp_dir);
        let file = std::fs::File::open(&zip_path)
            .map_err(|_| AppError::bad("Die ZIP-Datei konnte nicht geöffnet werden."))?;
        let mut archive = zip::ZipArchive::new(file)
            .map_err(|e| AppError::bad(format!("Die hochgeladene Datei ist kein gültiges ZIP-Archiv ({e}).")))?;

        let total_entries = archive.len();
        let mut extracted: Vec<(PathBuf, String)> = Vec::new();
        let mut total_written: u64 = 0;
        let mut skipped_kfx: usize = 0;
        let mut copy_errors: usize = 0;

        for idx in 0..total_entries {
            if extracted.len() >= MAX_FILES {
                break;
            }
            let Ok(mut entry) = archive.by_index(idx) else {
                copy_errors += 1;
                continue;
            };
            if entry.is_dir() {
                continue;
            }
            let raw_name = entry.name().replace('\\', "/");
            if raw_name.contains("..")
                || raw_name.starts_with('/')
                || raw_name.split('/').any(|seg| {
                    seg.eq_ignore_ascii_case("__MACOSX")
                        || seg.to_ascii_lowercase().ends_with(".sdr")
                        || seg.starts_with("._")
                        || seg.eq_ignore_ascii_case(".DS_Store")
                })
            {
                continue;
            }
            let file_name = Path::new(&raw_name)
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("")
                .trim()
                .to_string();
            if file_name.is_empty() || file_name.starts_with('.') {
                continue;
            }
            if entry.size() > MAX_SINGLE_BYTES {
                continue;
            }
            let ext = Path::new(&file_name)
                .extension()
                .and_then(|e| e.to_str())
                .filter(|e| e.len() <= 8 && e.chars().all(|c| c.is_ascii_alphanumeric()))
                .map(|e| e.to_ascii_lowercase())
                .unwrap_or_default();
            if matches!(ext.as_str(), "kfx" | "azw8") {
                skipped_kfx += 1;
                continue;
            }
            let known_ext = matches!(ext.as_str(), "mobi" | "azw3" | "azw" | "prc" | "epub");
            // Only skip clearly non-ebook extensions; allow dotted titles / extensionless files to be checked by magic bytes.
            let known_non_ebook = matches!(
                ext.as_str(),
                "jpg" | "jpeg" | "png" | "gif" | "webp" | "bmp" | "svg" | "ico"
                | "txt" | "md" | "pdf" | "doc" | "docx" | "rtf"
                | "mbp" | "mbp1" | "mbs" | "mbpv" | "apnx" | "han" | "pdr" | "ea" | "eal" | "phl" | "sdr" | "yjr" | "yj"
                | "json" | "xml" | "html" | "htm" | "css" | "js" | "lua" | "log" | "ini" | "cfg" | "db" | "sqlite"
                | "zip" | "rar" | "7z" | "tar" | "gz" | "mp3" | "m4b" | "mp4"
            );
            if !known_ext && known_non_ebook {
                continue;
            }

            // Always use a short ASCII temporary filename so 160+ char UTF-8 names never hit ENAMETOOLONG.
            let tmp_ext = if known_ext { ext.as_str() } else { "bin" };
            let out_path = tmp_dir.join(format!("zip_{}.{tmp_ext}", new_id()));
            let mut out_file = match std::fs::File::create(&out_path) {
                Ok(f) => f,
                Err(_) => continue,
            };
            let mut limited = (&mut entry).take(MAX_SINGLE_BYTES + 1);
            match std::io::copy(&mut limited, &mut out_file) {
                Ok(n) if n > 0 && n <= MAX_SINGLE_BYTES && total_written + n <= MAX_TOTAL_BYTES => {
                    drop(out_file);
                    if !known_ext && ebook::detect(&out_path, &file_name).is_none() {
                        let _ = std::fs::remove_file(&out_path);
                        continue;
                    }
                    total_written += n;
                    extracted.push((out_path, file_name));
                }
                Ok(_) => {
                    drop(out_file);
                    let _ = std::fs::remove_file(&out_path);
                }
                Err(_) => {
                    copy_errors += 1;
                    drop(out_file);
                    let _ = std::fs::remove_file(&out_path);
                }
            }
        }
        tracing::info!(
            total_entries,
            extracted = extracted.len(),
            skipped_kfx,
            copy_errors,
            "zip extraction completed"
        );
        if extracted.is_empty() && skipped_kfx > 0 {
            return Err(AppError::bad(format!(
                "Im ZIP-Archiv wurden {skipped_kfx} Amazon-.kfx-Dateien gefunden, aber keine .epub-, .mobi- oder .azw3-Dateien. KFX wird nicht unterstützt."
            )));
        }
        if extracted.is_empty() && copy_errors > 0 {
            return Err(AppError::bad(
                "Das ZIP-Archiv nutzt eine nicht unterstützte Komprimierung oder ist passwortgeschützt (nur Standard-ZIP / Deflate wird unterstützt).",
            ));
        }
        Ok(extracted)
    })
    .await?
}

fn meta_to_input(meta: &ebook::ExtractedMeta, original_name: &str) -> AppResult<BookInput> {
    let fb = crate::util::parse_filename_fallback(original_name);
    let (isbn13, isbn10) = meta
        .isbn
        .as_deref()
        .or(fb.isbn.as_deref())
        .and_then(normalize_isbn)
        .map(|(i13, i10)| (Some(i13), i10))
        .unwrap_or((None, None));
    let title = meta
        .title
        .clone()
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty())
        .unwrap_or_else(|| fb.title.clone());
    let authors = if meta.authors.is_empty() {
        fb.authors.clone()
    } else {
        meta.authors.clone()
    };
    let input = BookInput {
        title,
        subtitle: None,
        authors,
        isbn13,
        isbn10,
        publisher: meta.publisher.clone().or(fb.publisher),
        published_date: meta.published_date.clone().or(fb.published_date),
        language: meta.language.clone(),
        description: meta.description.clone(),
        page_count: meta.estimated_pages.filter(|&p| (0..=100_000).contains(&p)),
        page_count_source: meta.estimated_pages.filter(|&p| (0..=100_000).contains(&p)).map(|_| "estimate".into()),
        series: meta.series.clone(),
        series_index: meta.series_index,
        genres: split_subjects(&meta.subjects),
        added_at: None,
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[tokio::test]
    async fn extracts_mobi_recursively_from_kindle_zip() {
        let dir = std::env::temp_dir().join(format!("lib_zip_test_{}", new_id()));
        std::fs::create_dir_all(&dir).unwrap();
        let zip_path = dir.join("documents.zip");
        {
            let file = std::fs::File::create(&zip_path).unwrap();
            let mut zw = zip::ZipWriter::new(file);
            let opts = zip::write::SimpleFileOptions::default();

            zw.start_file("documents/SciFi/Dune.mobi", opts).unwrap();
            zw.write_all(b"dummy-mobi-bytes").unwrap();

            zw.start_file("documents/SciFi/Dune.sdr/Dune.apnx", opts).unwrap();
            zw.write_all(b"sidecar").unwrap();

            zw.start_file("documents/Roman/Book.azw3", opts).unwrap();
            zw.write_all(b"dummy-azw3-bytes").unwrap();

            zw.start_file("__MACOSX/documents/._Dune.mobi", opts).unwrap();
            zw.write_all(b"resource-fork").unwrap();

            zw.start_file("documents/notes.txt", opts).unwrap();
            zw.write_all(b"ignore-me").unwrap();

            zw.finish().unwrap();
        }

        let found = extract_ebooks_from_zip(dir.clone(), zip_path).await.unwrap();
        let mut names: Vec<String> = found.iter().map(|(_, n)| n.clone()).collect();
        names.sort();
        assert_eq!(names, vec!["Book.azw3".to_string(), "Dune.mobi".to_string()]);
        let _ = std::fs::remove_dir_all(&dir);
    }
}

