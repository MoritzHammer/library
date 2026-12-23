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

pub(crate) async fn sha256_file(path: &Path) -> AppResult<(String, i64)> {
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

/// Testweise Fehlerinjektion für Dateisystemschritte (T05). Im Betrieb immer `default()`.
#[derive(Debug, Clone, Copy, Default)]
struct IngestFaults {
    fail_place_file: bool,
}

/// Ingests an e-book stored at `tmp_path`. Always removes `tmp_path` on error.
///
/// Konsistenz bei Teilfehlern: Ein neues Buch und sein Dateieintrag werden in
/// einer Transaktion geschrieben. Die Datei wird innerhalb dieser Transaktion
/// abgelegt; scheitert ein Schritt, wird zurückgerollt und eine bereits
/// abgelegte Datei sowie ein neu angelegter Ordner werden entfernt. Bestehende
/// Bücher und Dateien bleiben unverändert.
pub async fn ingest_temp_file(
    state: &AppState,
    user_id: i64,
    tmp_path: PathBuf,
    original_name: &str,
    target_book_id: Option<&str>,
) -> AppResult<IngestOutcome> {
    ingest_temp_file_with(
        state,
        user_id,
        tmp_path,
        original_name,
        target_book_id,
        IngestFaults::default(),
    )
    .await
}

async fn ingest_temp_file_with(
    state: &AppState,
    user_id: i64,
    tmp_path: PathBuf,
    original_name: &str,
    target_book_id: Option<&str>,
    faults: IngestFaults,
) -> AppResult<IngestOutcome> {
    let res = ingest_inner(state, user_id, &tmp_path, original_name, target_book_id, faults).await;
    if res.is_err() {
        let _ = tokio::fs::remove_file(&tmp_path).await;
    }
    res
}

fn original_backup_path(books_dir: &Path, book_id: &str, file_id: &str) -> PathBuf {
    books_dir.join(book_id).join("original").join(format!("{file_id}.original.epub"))
}

/// Repariert eine EPUB beim Import, wenn der Nutzer das eingestellt hat. Liefert den Pfad der
/// Originalbytes, wenn etwas geändert wurde. Fehler lassen den Import mit der Originaldatei weiterlaufen.
async fn repair_on_import(state: &AppState, user_id: i64, tmp_path: &Path, original_name: &str) -> Option<PathBuf> {
    let enabled: bool = sqlx::query_scalar("SELECT repair_epub_on_import FROM users WHERE id = ?")
        .bind(user_id)
        .fetch_optional(&state.db)
        .await
        .ok()
        .flatten()
        .unwrap_or(false);
    if !enabled {
        return None;
    }
    let (src, name) = (tmp_path.to_path_buf(), original_name.to_string());
    let outcome = tokio::task::spawn_blocking(move || -> anyhow::Result<Option<PathBuf>> {
        if ebook::detect(&src, &name) != Some(ebook::Format::Epub) {
            return Ok(None);
        }
        let out = src.with_file_name(format!("{}.repair", src.file_name().unwrap_or_default().to_string_lossy()));
        let bak = src.with_file_name(format!("{}.orig", src.file_name().unwrap_or_default().to_string_lossy()));
        let dbg = crate::file_writeback::repair_import_file(&src, &out, None);
        match dbg {
            Ok(None) => {
                let _ = std::fs::remove_file(&out);
                Ok(None)
            }
            Ok(Some(_)) => {
                std::fs::copy(&src, &bak)?;
                if let Err(err) = std::fs::rename(&out, &src) {
                    let _ = std::fs::remove_file(&bak);
                    let _ = std::fs::remove_file(&out);
                    return Err(err.into());
                }
                Ok(Some(bak))
            }
            Err(err) => {
                tracing::warn!(error = %err, "EPUB repair on import skipped");
                let _ = std::fs::remove_file(&out);
                Ok(None)
            }
        }
    })
    .await;
    match outcome {
        Ok(Ok(bak)) => bak,
        _ => None,
    }
}

/// Legt die Datei unter `dest_path` ab. Gibt zurück, ob `dest_dir` dabei neu angelegt wurde.
async fn place_file(
    tmp_path: &Path,
    dest_dir: &Path,
    dest_path: &Path,
    faults: IngestFaults,
    created_dir: &mut bool,
) -> AppResult<()> {
    *created_dir = !tokio::fs::try_exists(dest_dir).await.unwrap_or(false);
    tokio::fs::create_dir_all(dest_dir).await?;
    if faults.fail_place_file {
        return Err(AppError::Internal(anyhow::anyhow!("Testfehler beim Ablegen der Datei")));
    }
    if tokio::fs::rename(tmp_path, dest_path).await.is_err() {
        // Cross-device fallback.
        if let Err(err) = tokio::fs::copy(tmp_path, dest_path).await {
            let _ = tokio::fs::remove_file(dest_path).await;
            return Err(err.into());
        }
        let _ = tokio::fs::remove_file(tmp_path).await;
    }
    Ok(())
}

/// Entfernt Artefakte eines gescheiterten Imports. Löscht nur die neue Datei
/// und einen in diesem Import angelegten, danach leeren Ordner.
async fn cleanup_failed_placement(dest_dir: &Path, dest_path: &Path, created_dir: bool) {
    let _ = tokio::fs::remove_file(dest_path).await;
    if created_dir {
        // remove_dir scheitert bei nicht leerem Ordner; dann bleibt er bestehen.
        let _ = tokio::fs::remove_dir(dest_dir).await;
    }
}

async fn ingest_inner(
    state: &AppState,
    user_id: i64,
    tmp_path: &Path,
    original_name: &str,
    target_book_id: Option<&str>,
    faults: IngestFaults,
) -> AppResult<IngestOutcome> {
    let safe_name = sanitize_filename(original_name);
    // Auf Wunsch EPUBs beim Import reparieren (T84). Die Originalbytes werden vorher gesichert.
    let import_backup = repair_on_import(state, user_id, tmp_path, original_name).await;
    let original_sha = match &import_backup {
        Some(bak) => Some(sha256_file(bak).await?),
        None => None,
    };
    let (sha256, file_size) = sha256_file(tmp_path).await?;
    if file_size == 0 {
        return Err(AppError::bad("Die Datei ist leer."));
    }

    // Reject exact file duplicates cleanly with a link to the existing book.
    if let Some(existing_book_id) = sqlx::query_scalar::<_, String>(
        "SELECT f.book_id FROM book_files f JOIN books b ON b.id = f.book_id
         WHERE ?1 IN (f.sha256, f.original_sha256) AND b.added_by = ?2 LIMIT 1",
    )
    .bind(&sha256)
    .bind(user_id)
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
    let parsed_input = meta_to_input(&meta, original_name).ok();
    // Existierendes Ziel bestimmen; ein neues Buch wird erst in der Transaktion unten angelegt.
    let existing_book_id: Option<String> = if let Some(tid) = target_book_id {
        let exists: Option<i64> = sqlx::query_scalar("SELECT 1 FROM books WHERE id = ? AND added_by = ?")
            .bind(tid)
            .bind(user_id)
            .fetch_optional(&state.db)
            .await?;
        if exists.is_none() {
            return Err(AppError::NotFound);
        }
        Some(tid.to_string())
    } else {
        let input = meta_to_input(&meta, original_name)?;
        books::find_duplicate(&state.db, user_id, &input.title, &input.authors, effective_isbn).await?
    };
    let attached_to_existing = existing_book_id.is_some();

    // KOReader-Hash vor dem Verschieben berechnen, damit in der Transaktion nur
    // Dateisystem- und Insert-Schritte liegen.
    let hash_path = tmp_path.to_path_buf();
    let koreader_hash = tokio::task::spawn_blocking(move || crate::koreader::partial_md5(&hash_path).ok())
        .await
        .ok()
        .flatten();

    let mut tx = crate::util::begin_write(&state.db).await?;
    let book_id = match existing_book_id {
        Some(id) => id,
        None => {
            let input = meta_to_input(&meta, original_name)?;
            books::insert(&mut tx, &input, user_id).await?
        }
    };

    let file_id = new_id();
    let rel_path = format!("{book_id}/{file_id}.{}", format.as_str());
    let dest_dir = state.config.books_dir().join(&book_id);
    let dest_path = state.config.books_dir().join(&rel_path);
    let mut created_dir = false;

    let staged: AppResult<()> = async {
        place_file(tmp_path, &dest_dir, &dest_path, faults, &mut created_dir).await?;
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
        .execute(&mut *tx)
        .await?;
        if let (Some(bak), Some((orig_sha, orig_size))) = (&import_backup, &original_sha) {
            let orig_dest = original_backup_path(&state.config.books_dir(), &book_id, &file_id);
            tokio::fs::create_dir_all(orig_dest.parent().unwrap_or(&dest_dir)).await?;
            tokio::fs::rename(bak, &orig_dest).await?;
            sqlx::query("UPDATE book_files SET original_path = ?, original_sha256 = ?, original_size = ?, repaired_at = ? WHERE id = ?")
                .bind(format!("{book_id}/original/{file_id}.original.epub"))
                .bind(orig_sha)
                .bind(*orig_size)
                .bind(now_iso())
                .bind(&file_id)
                .execute(&mut *tx)
                .await?;
        }
        Ok::<(), AppError>(())
    }
    .await;

    let committed = match staged {
        Ok(()) => tx.commit().await.map_err(AppError::from),
        Err(err) => Err(err),
    };
    if let Err(err) = committed {
        // Transaktion wird beim Drop zurückgerollt (falls nicht schon geschehen).
        cleanup_failed_placement(&dest_dir, &dest_path, created_dir).await;
        if let Some(bak) = &import_backup {
            let _ = tokio::fs::remove_file(bak).await;
            let _ = tokio::fs::remove_file(original_backup_path(&state.config.books_dir(), &book_id, &file_id)).await;
        }
        tracing::warn!(error = %err, %book_id, attached_to_existing, "ingest failed, rolled back");
        return Err(err);
    }

    // Non-destructively fill any missing metadata fields on existing books.
    if attached_to_existing {
        if let Some(ref input) = parsed_input {
            let _ = books::backfill_missing_metadata(&state.db, &book_id, input).await;
        }
    }

    // Backfill estimated pages if missing.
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

// ─── INTEGRITÄTSCHECK FÜR IMPORTARTEFAKTE (T05) ───

#[derive(Debug, Default, Serialize, PartialEq, Eq)]
pub struct ImportIntegrityReport {
    /// Dateien unter books/, die kein Dateieintrag referenziert; in die Quarantäne verschoben.
    pub orphan_files_quarantined: usize,
    /// Leere Buchordner, die entfernt wurden.
    pub empty_dirs_removed: usize,
    /// Verwaiste Dateien, die jünger als die Mindestzeit sind (evtl. laufender Import).
    pub skipped_recent: usize,
    /// Dateieinträge, deren Datei fehlt (nur gemeldet, nichts gelöscht).
    pub missing_file_ids: Vec<String>,
}

/// Prüft books/ gegen book_files. Wiederholbar und unterbrechbar: Jeder Lauf
/// setzt dort fort, wo der letzte aufgehört hat. Es wird nichts gelöscht, was
/// referenziert ist; unreferenzierte Dateien wandern nach
/// DATA_DIR/quarantine/import-YYYY-MM-DD/ statt gelöscht zu werden.
pub async fn check_import_integrity(
    state: &AppState,
    min_age: std::time::Duration,
) -> AppResult<ImportIntegrityReport> {
    let rows: Vec<(String, String)> = sqlx::query_as("SELECT id, file_path FROM book_files")
        .fetch_all(&state.db)
        .await?;
    let books_dir = state.config.books_dir();
    let quarantine_dir = state
        .config
        .data_dir
        .join("quarantine")
        .join(format!("import-{}", crate::util::today()));

    tokio::task::spawn_blocking(move || -> AppResult<ImportIntegrityReport> {
        let mut report = ImportIntegrityReport::default();
        let referenced: std::collections::HashSet<String> =
            rows.iter().map(|(_, p)| p.replace('\\', "/")).collect();

        for (id, rel) in &rows {
            if !books_dir.join(rel).is_file() {
                report.missing_file_ids.push(id.clone());
            }
        }

        let Ok(entries) = std::fs::read_dir(&books_dir) else {
            return Ok(report);
        };
        let now = std::time::SystemTime::now();
        for entry in entries.flatten() {
            let dir_path = entry.path();
            if !dir_path.is_dir() {
                continue;
            }
            let dir_name = entry.file_name().to_string_lossy().to_string();
            let Ok(files) = std::fs::read_dir(&dir_path) else { continue };
            for f in files.flatten() {
                let path = f.path();
                if !path.is_file() {
                    continue;
                }
                let name = f.file_name().to_string_lossy().to_string();
                let rel = format!("{dir_name}/{name}");
                if referenced.contains(&rel) {
                    continue;
                }
                let age = f
                    .metadata()
                    .and_then(|m| m.modified())
                    .ok()
                    .and_then(|m| now.duration_since(m).ok())
                    .unwrap_or_default();
                if age < min_age {
                    report.skipped_recent += 1;
                    continue;
                }
                let target_dir = quarantine_dir.join(&dir_name);
                std::fs::create_dir_all(&target_dir)?;
                let target = target_dir.join(&name);
                if std::fs::rename(&path, &target).is_err() {
                    std::fs::copy(&path, &target)?;
                    std::fs::remove_file(&path)?;
                }
                report.orphan_files_quarantined += 1;
            }
            let is_empty = std::fs::read_dir(&dir_path)
                .map(|mut it| it.next().is_none())
                .unwrap_or(false);
            // Frisch angelegte leere Ordner gehören evtl. zu einem laufenden Import.
            let dir_age = std::fs::metadata(&dir_path)
                .and_then(|m| m.modified())
                .ok()
                .and_then(|m| now.duration_since(m).ok())
                .unwrap_or_default();
            if is_empty && dir_age >= min_age && std::fs::remove_dir(&dir_path).is_ok() {
                report.empty_dirs_removed += 1;
            }
        }
        Ok(report)
    })
    .await
    .map_err(|e| AppError::Internal(anyhow::anyhow!("Integritätscheck abgebrochen: {e}")))?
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
            let Ok(raw_name) = entry.name().map(|n| n.replace('\\', "/")) else {
                copy_errors += 1;
                continue;
            };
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

pub(crate) fn meta_to_input(meta: &ebook::ExtractedMeta, original_name: &str) -> AppResult<BookInput> {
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
    /// Dateien, die gerade noch kopiert werden; der nächste Lauf nimmt sie auf.
    pub waiting: usize,
    pub failed: Vec<String>,
}

/// So lange muss eine Datei in der Inbox unverändert liegen, bevor sie importiert wird.
const INBOX_SETTLE_SECS: u64 = 10;
/// Unvollständige Dateien bekommen so lange Zeit, etwa bei stockender Netzwerkkopie.
const INBOX_BROKEN_SECS: u64 = 600;

/// Größe, Änderungszeit und Sekunden seit der letzten Änderung (0 bei Zeitstempel in der Zukunft unter der Ruhezeit).
async fn file_stamp(path: &Path) -> Option<(u64, std::time::SystemTime, u64)> {
    let meta = tokio::fs::metadata(path).await.ok()?;
    let modified = meta.modified().ok()?;
    let age = match std::time::SystemTime::now().duration_since(modified) {
        Ok(d) => d.as_secs(),
        // Zeitstempel aus der Zukunft (falsche Uhr am Quellgerät) sollen den Import nicht ewig aufhalten.
        Err(e) if e.duration().as_secs() > INBOX_SETTLE_SECS => INBOX_BROKEN_SECS,
        Err(_) => 0,
    };
    Some((meta.len(), modified, age))
}

/// Verschiebt eine nicht importierbare Datei nach inbox/fehlerhaft. Gelöscht wird nie.
async fn set_aside(inbox: &Path, path: &Path, name: &str) {
    let dir = inbox.join("fehlerhaft");
    let _ = tokio::fs::create_dir_all(&dir).await;
    let mut dest = dir.join(name);
    if tokio::fs::try_exists(&dest).await.unwrap_or(true) {
        dest = dir.join(format!("{}-{name}", new_id()));
    }
    if let Err(err) = tokio::fs::rename(path, &dest).await {
        tracing::warn!(error = %err, file = %name, "could not set aside inbox file");
    }
}

/// Scans `DATA_DIR/inbox` for `.epub`, `.mobi`, `.azw3` files and ingests them.
/// Successfully imported files are moved out into `DATA_DIR/books`. Duplicates
/// are moved into `DATA_DIR/inbox/duplicates/` so they aren't re-processed every tick.
pub async fn scan_inbox(state: &AppState, user_id: i64) -> AppResult<InboxScanReport> {
    let inbox = state.config.inbox_dir();
    let mut report = InboxScanReport { scanned: 0, imported: 0, duplicates: 0, waiting: 0, failed: Vec::new() };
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

        // Noch im Kopieren? Dann nicht anfassen: Sonst landet ein halbes Buch in der Bibliothek
        // und das Original wäre gelöscht.
        let Some(before) = file_stamp(&path).await else { continue };
        if before.2 < INBOX_SETTLE_SECS {
            report.scanned -= 1;
            report.waiting += 1;
            continue;
        }

        // Copy to tmp_dir first so ingest_temp_file can safely remove/move it.
        let tmp = state.config.tmp_dir().join(format!("in_{}", new_id()));
        if let Err(err) = tokio::fs::copy(&path, &tmp).await {
            report.failed.push(format!("{orig_name}: {err}"));
            continue;
        }

        let unchanged = file_stamp(&path).await.is_some_and(|a| (a.0, a.1) == (before.0, before.1));
        let (check, check_name) = (tmp.clone(), orig_name.clone());
        let complete = tokio::task::spawn_blocking(move || {
            // Unbekannte Formate meldet der Import selbst.
            ebook::detect(&check, &check_name).is_none_or(|f| ebook::is_complete(&check, f))
        })
        .await
        .unwrap_or(false);
        if !unchanged || !complete {
            let _ = tokio::fs::remove_file(&tmp).await;
            if unchanged && before.2 >= INBOX_BROKEN_SECS {
                report.failed.push(format!("{orig_name}: Datei ist unvollständig oder beschädigt."));
                set_aside(&inbox, &path, &orig_name).await;
            } else {
                report.scanned -= 1;
                report.waiting += 1;
            }
            continue;
        }

        match ingest_temp_file(state, user_id, tmp, &orig_name, None).await {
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
                // Dauerhaft unbrauchbar: beiseitelegen, statt es bei jedem Lauf erneut zu versuchen.
                if matches!(err, AppError::BadRequest(_)) {
                    set_aside(&inbox, &path, &orig_name).await;
                }
            }
        }
    }
    if report.imported > 0 {
        let msg = if report.imported == 1 {
            "1 neues Buch wurde aus der Inbox importiert.".to_string()
        } else {
            format!("{} neue Bücher wurden aus der Inbox importiert.", report.imported)
        };
        crate::notify::notify_user(state, user_id, crate::notify::NotifyEvent::InboxImport, "Inbox-Import", msg);
    }
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    use crate::test_support::test_state;

    /// Schreibt eine als EPUB erkannte Testdatei (ZIP-Signatur, eindeutiger Inhalt) nach tmp/.
    fn tmp_ebook(state: &AppState, content: &str) -> PathBuf {
        let path = state.config.tmp_dir().join(format!("{}.upload", new_id()));
        let mut bytes = b"PK\x03\x04".to_vec();
        bytes.extend_from_slice(content.as_bytes());
        std::fs::write(&path, bytes).unwrap();
        path
    }

    async fn count(state: &AppState, table: &str) -> i64 {
        sqlx::query_scalar(sqlx::AssertSqlSafe(format!("SELECT COUNT(*) FROM {table}")))
            .fetch_one(&state.db)
            .await
            .unwrap()
    }

    /// Alle Dateien unterhalb von books/ (relativ), sortiert.
    fn files_under_books(state: &AppState) -> Vec<String> {
        let mut out = Vec::new();
        let root = state.config.books_dir();
        if let Ok(dirs) = std::fs::read_dir(&root) {
            for d in dirs.flatten() {
                if let Ok(files) = std::fs::read_dir(d.path()) {
                    for f in files.flatten() {
                        out.push(format!(
                            "{}/{}",
                            d.file_name().to_string_lossy(),
                            f.file_name().to_string_lossy()
                        ));
                    }
                } else {
                    out.push(d.file_name().to_string_lossy().to_string());
                }
            }
        }
        out.sort();
        out
    }

    fn dirs_under_books(state: &AppState) -> usize {
        std::fs::read_dir(state.config.books_dir())
            .map(|it| it.flatten().filter(|e| e.path().is_dir()).count())
            .unwrap_or(0)
    }

    async fn fail_file_inserts(state: &AppState, on: bool) {
        let sql = if on {
            "CREATE TRIGGER test_fail_book_files BEFORE INSERT ON book_files BEGIN SELECT RAISE(ABORT, 'Testfehler Insert'); END;"
        } else {
            "DROP TRIGGER IF EXISTS test_fail_book_files;"
        };
        sqlx::query(sql).execute(&state.db).await.unwrap();
    }

    #[tokio::test]
    async fn ingest_success_creates_book_file_and_row() {
        let (state, uid) = test_state("ingest_ok").await;
        let tmp = tmp_ebook(&state, "ok-1");
        let out = ingest_temp_file(&state, uid, tmp.clone(), "Erfolg.epub", None).await.unwrap();
        assert!(!out.attached_to_existing);
        assert_eq!(count(&state, "books").await, 1);
        assert_eq!(count(&state, "book_files").await, 1);
        assert_eq!(files_under_books(&state).len(), 1);
        assert!(!tmp.exists());
    }

    #[tokio::test]
    async fn ingest_dir_creation_failure_leaves_nothing() {
        let (state, uid) = test_state("ingest_dir").await;
        // books/ ist eine Datei: Ordneranlage scheitert.
        let books = state.config.books_dir();
        std::fs::remove_dir_all(&books).unwrap();
        std::fs::write(&books, b"kein ordner").unwrap();
        let tmp = tmp_ebook(&state, "dir-1");
        let err = ingest_temp_file(&state, uid, tmp.clone(), "Ordner.epub", None).await;
        assert!(err.is_err());
        assert_eq!(count(&state, "books").await, 0);
        assert_eq!(count(&state, "book_files").await, 0);
        assert!(!tmp.exists());
    }

    #[tokio::test]
    async fn ingest_place_failure_rolls_back_new_book() {
        let (state, uid) = test_state("ingest_place").await;
        let tmp = tmp_ebook(&state, "place-1");
        let faults = IngestFaults { fail_place_file: true };
        let err = ingest_temp_file_with(&state, uid, tmp.clone(), "Ablage.epub", None, faults).await;
        assert!(err.is_err());
        assert_eq!(count(&state, "books").await, 0);
        assert_eq!(count(&state, "book_files").await, 0);
        assert!(files_under_books(&state).is_empty());
        assert_eq!(dirs_under_books(&state), 0, "neu angelegter Ordner wird entfernt");
        assert!(!tmp.exists());
    }

    #[tokio::test]
    async fn ingest_insert_failure_rolls_back_and_retry_works() {
        let (state, uid) = test_state("ingest_insert").await;
        fail_file_inserts(&state, true).await;
        let tmp = tmp_ebook(&state, "insert-1");
        let err = ingest_temp_file(&state, uid, tmp.clone(), "Insert.epub", None).await;
        assert!(err.is_err());
        assert_eq!(count(&state, "books").await, 0);
        assert!(files_under_books(&state).is_empty());
        assert_eq!(dirs_under_books(&state), 0);

        // Wiederholung nach Behebung: kein Dublettenfehler durch Reste des ersten Versuchs.
        fail_file_inserts(&state, false).await;
        let tmp = tmp_ebook(&state, "insert-1");
        ingest_temp_file(&state, uid, tmp, "Insert.epub", None).await.unwrap();
        assert_eq!(count(&state, "books").await, 1);
        assert_eq!(count(&state, "book_files").await, 1);
        assert_eq!(files_under_books(&state).len(), 1);
    }

    #[tokio::test]
    async fn ingest_failure_on_existing_book_keeps_existing_data() {
        let (state, uid) = test_state("ingest_existing").await;
        let first = ingest_temp_file(&state, uid, tmp_ebook(&state, "ex-1"), "Bestand.epub", None)
            .await
            .unwrap();
        let book_id = first.book.id.clone();
        let before = files_under_books(&state);

        fail_file_inserts(&state, true).await;
        let err = ingest_temp_file(&state, uid, tmp_ebook(&state, "ex-2"), "Zweite.epub", Some(&book_id)).await;
        assert!(err.is_err());
        assert_eq!(count(&state, "books").await, 1);
        assert_eq!(count(&state, "book_files").await, 1);
        assert_eq!(files_under_books(&state), before, "bestehende Datei bleibt, neue ist entfernt");

        // Gleicher Fall mit Fehler beim Ablegen.
        fail_file_inserts(&state, false).await;
        let faults = IngestFaults { fail_place_file: true };
        let err = ingest_temp_file_with(&state, uid, tmp_ebook(&state, "ex-3"), "Dritte.epub", Some(&book_id), faults).await;
        assert!(err.is_err());
        assert_eq!(files_under_books(&state), before);
        assert_eq!(dirs_under_books(&state), 1, "Ordner des bestehenden Buchs bleibt");
    }

    #[tokio::test]
    async fn ingest_duplicate_file_is_rejected_without_artifacts() {
        let (state, uid) = test_state("ingest_dup").await;
        ingest_temp_file(&state, uid, tmp_ebook(&state, "dup-1"), "Dublette.epub", None).await.unwrap();
        let tmp = tmp_ebook(&state, "dup-1");
        let err = ingest_temp_file(&state, uid, tmp.clone(), "Dublette-Kopie.epub", None).await;
        assert!(matches!(err, Err(AppError::Conflict { .. })));
        assert_eq!(count(&state, "books").await, 1);
        assert_eq!(count(&state, "book_files").await, 1);
        assert_eq!(files_under_books(&state).len(), 1);
        assert!(!tmp.exists());
    }

    #[tokio::test]
    async fn integrity_check_quarantines_orphans_and_is_repeatable() {
        let (state, uid) = test_state("integrity").await;
        let ok = ingest_temp_file(&state, uid, tmp_ebook(&state, "int-1"), "Gut.epub", None).await.unwrap();
        let books = state.config.books_dir();
        // Verwaiste Datei in eigenem Ordner und eine im Ordner des echten Buchs.
        std::fs::create_dir_all(books.join("verwaist")).unwrap();
        std::fs::write(books.join("verwaist").join("rest.epub"), b"x").unwrap();
        std::fs::write(books.join(&ok.book.id).join("rest2.epub"), b"y").unwrap();
        // Dateieintrag ohne Datei.
        sqlx::query("INSERT INTO book_files (id, book_id, format, file_path, original_name, file_size, sha256, uploaded_by, uploaded_at) VALUES ('fehlt', ?, 'epub', 'gibtsnicht/fehlt.epub', 'f.epub', 1, 'abc', ?, '2026-01-01T00:00:00Z')")
            .bind(&ok.book.id)
            .bind(uid)
            .execute(&state.db)
            .await
            .unwrap();

        // Junge Dateien bleiben unberührt.
        let r = check_import_integrity(&state, std::time::Duration::from_secs(3600)).await.unwrap();
        assert_eq!(r.orphan_files_quarantined, 0);
        assert_eq!(r.skipped_recent, 2);
        assert_eq!(r.missing_file_ids, vec!["fehlt".to_string()]);

        let r = check_import_integrity(&state, std::time::Duration::ZERO).await.unwrap();
        assert_eq!(r.orphan_files_quarantined, 2);
        assert_eq!(r.empty_dirs_removed, 1);
        assert_eq!(files_under_books(&state).len(), 1, "referenzierte Datei bleibt");
        let q = state.config.data_dir.join("quarantine");
        assert!(q.exists());

        // Erneuter Lauf findet nichts mehr.
        let r = check_import_integrity(&state, std::time::Duration::ZERO).await.unwrap();
        assert_eq!(r.orphan_files_quarantined, 0);
        assert_eq!(r.empty_dirs_removed, 0);
    }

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

    #[tokio::test]
    async fn inbox_waits_for_copies_and_never_deletes_broken_files() {
        let (state, uid) = test_state("inbox_settle").await;
        let inbox = state.config.inbox_dir();
        std::fs::create_dir_all(&inbox).unwrap();
        let whole = inbox.join("ganz.epub");
        let mut zip = zip::ZipWriter::new(std::fs::File::create(&whole).unwrap());
        zip.start_file("mimetype", zip::write::SimpleFileOptions::default()).unwrap();
        zip.write_all(b"application/epub+zip").unwrap();
        zip.finish().unwrap();
        let bytes = std::fs::read(&whole).unwrap();
        let half = inbox.join("halb.epub");
        std::fs::write(&half, &bytes[..bytes.len() / 2]).unwrap();
        let age = |p: &Path, secs: u64| {
            let t = std::time::SystemTime::now() - std::time::Duration::from_secs(secs);
            std::fs::File::options().write(true).open(p).unwrap().set_modified(t).unwrap();
        };

        let rep = scan_inbox(&state, uid).await.unwrap();
        assert_eq!((rep.imported, rep.waiting), (0, 2), "frisch geschrieben: beide warten");

        age(&whole, 60);
        age(&half, 60);
        let rep = scan_inbox(&state, uid).await.unwrap();
        assert_eq!((rep.imported, rep.waiting), (1, 1));
        assert!(!whole.exists() && half.exists());

        age(&half, INBOX_BROKEN_SECS + 5);
        let rep = scan_inbox(&state, uid).await.unwrap();
        assert_eq!(rep.failed.len(), 1);
        assert!(!half.exists() && inbox.join("fehlerhaft/halb.epub").exists());
        let _ = std::fs::remove_dir_all(&state.config.data_dir);
    }
}
