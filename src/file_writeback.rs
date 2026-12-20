//! Rückschreiben von Metadaten in die EPUB-Datei (T83) und EPUB-Reparatur (T84).
//!
//! Sicherheitsregeln:
//! - Das Original wird vor der ersten Änderung genau einmal gesichert und nie überschrieben.
//! - Die neue Datei entsteht als temporäre Datei im selben Ordner, wird geprüft, mit fsync
//!   abgeschlossen und erst dann per `rename` ersetzt. Leser sehen immer die alte oder die neue Datei.
//! - Vor dem Umbenennen steht in der DB ein „ausstehend“-Vermerk mit der erwarteten Prüfsumme.
//!   Bricht der Prozess dazwischen ab, gleicht `reconcile_pending` das beim nächsten Start ab.
//! - DRM-, Signatur- und Lizenzdateien werden nie angefasst.

use std::{
    collections::HashSet,
    fs::File,
    io::Read,
    path::{Path, PathBuf},
    sync::{LazyLock, Mutex},
};

use axum::{
    extract::{Path as AxPath, State},
    Extension, Json,
};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use sqlx::SqlitePool;
use zip::ZipArchive;

use crate::{
    auth::CurrentUser,
    covers,
    ebook::{
        epub,
        epub_repair::{self, RepairReport},
        epub_write::{self, Expect, OpfPatch},
    },
    error::{AppError, AppResult},
    koreader::partial_md5,
    state::AppState,
    util::{new_id, now_iso},
    visibility,
};

/// Mindestens so viel freier Platz muss da sein: Sicherung plus neue Datei plus Reserve.
const SPACE_RESERVE: u64 = 64 * 1024 * 1024;

/// Dateien, die gerade geschrieben werden. Verhindert parallele Schreibvorgänge auf dieselbe Datei.
static BUSY: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(|| Mutex::new(HashSet::new()));

struct BusyGuard(String);

fn lock_file(file_id: &str) -> AppResult<BusyGuard> {
    let mut set = BUSY.lock().unwrap_or_else(|e| e.into_inner());
    if !set.insert(file_id.to_string()) {
        return Err(AppError::Conflict {
            message: "Diese Datei wird gerade bearbeitet. Bitte kurz warten.".into(),
            existing_id: None,
        });
    }
    Ok(BusyGuard(file_id.to_string()))
}

impl Drop for BusyGuard {
    fn drop(&mut self) {
        BUSY.lock().unwrap_or_else(|e| e.into_inner()).remove(&self.0);
    }
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct EpubRow {
    pub id: String,
    pub book_id: String,
    pub file_path: String,
    pub sha256: String,
    pub file_size: i64,
    pub original_path: Option<String>,
    pub original_sha256: Option<String>,
    pub original_size: Option<i64>,
}

#[derive(Debug, Clone)]
struct NewState {
    sha256: String,
    size: i64,
    koreader_hash: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Mark {
    Metadata,
    Repair,
    Restore,
    /// Nur Abgleich nach Absturz, keine Zeitstempel setzen.
    Keep,
}

pub async fn load_epub_row(db: &SqlitePool, book_id: &str, file_id: &str) -> AppResult<EpubRow> {
    let row: Option<(String, String, String, String, i64, Option<String>, Option<String>, Option<i64>, String)> =
        sqlx::query_as(
            "SELECT id, book_id, file_path, sha256, file_size, original_path, original_sha256, original_size, format
             FROM book_files WHERE id = ? AND book_id = ?",
        )
        .bind(file_id)
        .bind(book_id)
        .fetch_optional(db)
        .await?;
    let (id, book_id, file_path, sha256, file_size, original_path, original_sha256, original_size, format) =
        row.ok_or(AppError::NotFound)?;
    if format != "epub" {
        return Err(AppError::bad("Nur EPUB-Dateien lassen sich bearbeiten."));
    }
    Ok(EpubRow { id, book_id, file_path, sha256, file_size, original_path, original_sha256, original_size })
}

fn books_dir(state: &AppState) -> PathBuf {
    state.config.books_dir()
}

fn dir_of(path: &Path) -> PathBuf {
    path.parent().map(Path::to_path_buf).unwrap_or_else(|| PathBuf::from("."))
}

/// Freier Speicher in Bytes des Dateisystems. `None`, wenn nicht ermittelbar.
pub fn free_bytes(dir: &Path) -> Option<u64> {
    let out = std::process::Command::new("df").arg("-Pk").arg(dir).output().ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8(out.stdout).ok()?;
    let avail: u64 = text.lines().nth(1)?.split_whitespace().nth(3)?.parse().ok()?;
    Some(avail * 1024)
}

fn ensure_space(dir: &Path, file_size: i64) -> AppResult<()> {
    let needed = (file_size.max(0) as u64) * 2 + SPACE_RESERVE;
    match free_bytes(dir) {
        Some(free) if free >= needed => Ok(()),
        Some(_) => Err(AppError::bad("Zu wenig freier Speicherplatz, um die Datei sicher zu schreiben.")),
        None => Err(AppError::bad("Freier Speicherplatz lässt sich nicht prüfen. Es wird nichts geschrieben.")),
    }
}

async fn ensure_space_async(dir: PathBuf, file_size: i64) -> AppResult<()> {
    tokio::task::spawn_blocking(move || ensure_space(&dir, file_size))
        .await
        .map_err(|e| AppError::Internal(e.into()))?
}

fn sha256_bytes_file(path: &Path) -> anyhow::Result<(String, i64)> {
    let mut f = File::open(path)?;
    let mut h = Sha256::new();
    let mut buf = vec![0u8; 64 * 1024];
    let mut total = 0i64;
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
        total += n as i64;
    }
    Ok((hex::encode(h.finalize()), total))
}

/// Schreibt ein Verzeichnis mit fsync, damit Umbenennungen den Absturz überstehen.
fn fsync_dir(dir: &Path) {
    if let Ok(f) = File::open(dir) {
        let _ = f.sync_all();
    }
}

async fn fsync_dir_async(dir: PathBuf) {
    let _ = tokio::task::spawn_blocking(move || fsync_dir(&dir)).await;
}

/// Sichert das Original einmalig. Gibt (Pfad relativ zu books, sha256, Größe) zurück.
async fn ensure_original(state: &AppState, row: &EpubRow) -> AppResult<(String, String, i64)> {
    let src = books_dir(state).join(&row.file_path);
    if let (Some(rel), Some(sha), Some(size)) = (&row.original_path, &row.original_sha256, row.original_size) {
        if books_dir(state).join(rel).exists() {
            return Ok((rel.clone(), sha.clone(), size));
        }
    }
    let rel = format!("{}/original/{}.original.epub", row.book_id, row.id);
    let dest = books_dir(state).join(&rel);
    if !dest.exists() {
        let parent = dir_of(&dest);
        tokio::fs::create_dir_all(&parent).await?;
        let tmp = parent.join(format!(".wr-{}.tmp", new_id()));
        tokio::fs::copy(&src, &tmp).await?;
        let copy_ok = {
            let (a, b) = (src.clone(), tmp.clone());
            tokio::task::spawn_blocking(move || -> anyhow::Result<bool> {
                std::fs::OpenOptions::new().write(true).open(&b)?.sync_all()?;
                Ok(sha256_bytes_file(&a)?.0 == sha256_bytes_file(&b)?.0)
            })
            .await
            .map_err(|e| AppError::Internal(e.into()))??
        };
        if !copy_ok {
            let _ = tokio::fs::remove_file(&tmp).await;
            return Err(AppError::Internal(anyhow::anyhow!("Sicherung stimmt nicht mit dem Original überein.")));
        }
        tokio::fs::rename(&tmp, &dest).await?;
        fsync_dir_async(parent.to_path_buf()).await;
    }
    let (sha, size) = {
        let d = dest.clone();
        tokio::task::spawn_blocking(move || sha256_bytes_file(&d))
            .await
            .map_err(|e| AppError::Internal(e.into()))?
            .map_err(AppError::Internal)?
    };
    sqlx::query("UPDATE book_files SET original_path = ?, original_sha256 = ?, original_size = ? WHERE id = ?")
        .bind(&rel)
        .bind(&sha)
        .bind(size)
        .bind(&row.id)
        .execute(&state.db)
        .await?;
    Ok((rel, sha, size))
}

/// Macht eine neue Datei zur aktuellen. Prüft zuerst Kollisionen, merkt den Zustand als „ausstehend“,
/// benennt um und übernimmt den Zustand in die DB.
async fn commit_replacement(state: &AppState, row: &EpubRow, tmp: &Path, new: &NewState, mark: Mark) -> AppResult<()> {
    let clash: Option<String> = sqlx::query_scalar("SELECT id FROM book_files WHERE sha256 = ? AND id <> ? LIMIT 1")
        .bind(&new.sha256)
        .bind(&row.id)
        .fetch_optional(&state.db)
        .await?;
    if clash.is_some() {
        let _ = tokio::fs::remove_file(tmp).await;
        return Err(AppError::Conflict {
            message: "Diese Datei gibt es bereits in der Bibliothek.".into(),
            existing_id: clash,
        });
    }
    sqlx::query(
        "UPDATE book_files SET pending_sha256 = ?, pending_size = ?, pending_koreader_hash = ? WHERE id = ?",
    )
    .bind(&new.sha256)
    .bind(new.size)
    .bind(&new.koreader_hash)
    .bind(&row.id)
    .execute(&state.db)
    .await?;

    let dest = books_dir(state).join(&row.file_path);
    if let Err(err) = tokio::fs::rename(tmp, &dest).await {
        let _ = tokio::fs::remove_file(tmp).await;
        let _ = sqlx::query("UPDATE book_files SET pending_sha256 = NULL, pending_size = NULL, pending_koreader_hash = NULL WHERE id = ?")
            .bind(&row.id)
            .execute(&state.db)
            .await;
        return Err(AppError::Internal(err.into()));
    }
    fsync_dir_async(dir_of(&dest)).await;
    finalize(&state.db, &row.id, new, mark).await
}

/// Übernimmt den ausstehenden Zustand in die Spalten der Datei.
async fn finalize(db: &SqlitePool, file_id: &str, new: &NewState, mark: Mark) -> AppResult<()> {
    let ts = now_iso();
    const SET: &str = "UPDATE book_files SET sha256 = ?, file_size = ?, koreader_hash = COALESCE(?, koreader_hash),
            pending_sha256 = NULL, pending_size = NULL, pending_koreader_hash = NULL";
    match mark {
        Mark::Metadata => {
            let sql = format!("{SET}, metadata_written_at = ? WHERE id = ?");
            sqlx::query(sqlx::AssertSqlSafe(sql.as_str())).bind(&new.sha256).bind(new.size).bind(&new.koreader_hash).bind(&ts).bind(file_id).execute(db).await?;
        }
        Mark::Repair => {
            let sql = format!("{SET}, repaired_at = ? WHERE id = ?");
            sqlx::query(sqlx::AssertSqlSafe(sql.as_str())).bind(&new.sha256).bind(new.size).bind(&new.koreader_hash).bind(&ts).bind(file_id).execute(db).await?;
        }
        Mark::Keep => {
            let sql = format!("{SET} WHERE id = ?");
            sqlx::query(sqlx::AssertSqlSafe(sql.as_str())).bind(&new.sha256).bind(new.size).bind(&new.koreader_hash).bind(file_id).execute(db).await?;
        }
        Mark::Restore => {
            let sql = format!("{SET}, metadata_written_at = NULL, repaired_at = NULL WHERE id = ?");
            sqlx::query(sqlx::AssertSqlSafe(sql.as_str())).bind(&new.sha256).bind(new.size).bind(&new.koreader_hash).bind(file_id).execute(db).await?;
        }
    }
    sqlx::query("UPDATE books SET updated_at = ? WHERE id = (SELECT book_id FROM book_files WHERE id = ?)")
        .bind(&ts)
        .bind(file_id)
        .execute(db)
        .await?;
    Ok(())
}

fn book_path(state: &AppState, row: &EpubRow) -> PathBuf {
    books_dir(state).join(&row.file_path)
}

// ─── Metadaten schreiben (T83) ───

#[derive(Debug, Clone, serde::Serialize)]
pub struct WriteResult {
    pub changed: bool,
    pub message: String,
    pub cover_replaced: bool,
}

/// Schreibt die Bibliotheksdaten in die EPUB-Datei. Ohne Änderung bleibt die Datei unberührt.
pub async fn write_metadata(state: &AppState, row: &EpubRow) -> AppResult<WriteResult> {
    let _busy = lock_file(&row.id)?;
    let src = book_path(state, row);
    if !src.exists() {
        return Err(AppError::bad("Die Datei wurde auf dem Server nicht gefunden."));
    }
    let src_check = src.clone();
    if let Some(reason) = tokio::task::spawn_blocking(move || epub_write::protection_reason(&src_check))
        .await
        .map_err(|e| AppError::Internal(e.into()))??
    {
        return Err(AppError::Forbidden(reason));
    }

    let patch = build_patch(state, &row.book_id).await?;
    let cover = covers::cover_path(state, &row.book_id, false);
    let cover_bytes = tokio::fs::read(&cover).await.ok();
    ensure_space_async(books_dir(state), row.file_size).await?;
    let (_rel, _sha, _size) = ensure_original(state, row).await?;

    let tmp = dir_of(&src).join(format!(".wr-{}.epub", new_id()));
    let (src_c, tmp_c, patch_c) = (src.clone(), tmp.clone(), patch.clone());
    let built = tokio::task::spawn_blocking(move || -> anyhow::Result<(NewState, bool)> {
        let plan = epub_write::plan_metadata(&src_c, &patch_c, cover_bytes.as_deref())?;
        epub_write::rewrite(&src_c, &tmp_c, &plan.changes)?;
        verify_against(&src_c, &tmp_c, &plan.changes, Some(&patch_c))?;
        let (sha256, size) = sha256_bytes_file(&tmp_c)?;
        let koreader_hash = partial_md5(&tmp_c).ok();
        Ok((NewState { sha256, size, koreader_hash }, plan.cover_replaced))
    })
    .await
    .map_err(|e| AppError::Internal(e.into()))?;

    let (new, cover_replaced) = match built {
        Ok(v) => v,
        Err(err) => {
            let _ = tokio::fs::remove_file(&tmp).await;
            return Err(AppError::bad(format!("Schreiben abgebrochen, die Datei bleibt unverändert: {err}")));
        }
    };
    if new.sha256 == row.sha256 {
        let _ = tokio::fs::remove_file(&tmp).await;
        return Ok(WriteResult { changed: false, message: "Die Datei enthält bereits diese Angaben.".into(), cover_replaced: false });
    }
    commit_replacement(state, row, &tmp, &new, Mark::Metadata).await?;
    Ok(WriteResult {
        changed: true,
        message: "Metadaten in die Datei geschrieben.".into(),
        cover_replaced,
    })
}

/// Prüft das fertige Archiv gegen das Original: gleiche Kapitelzahl, Titel und Autoren.
fn verify_against(src: &Path, tmp: &Path, changes: &epub_write::Changes, patch: Option<&OpfPatch>) -> anyhow::Result<()> {
    let mut zip = ZipArchive::new(File::open(src)?)?;
    let opf_path = epub::find_opf_path(&mut zip)?;
    let opf = epub::read_entry(&mut zip, &opf_path)?;
    let spine_len = epub_write::spine_count(&opf)?;
    let orig = epub::extract(src, 1800)?;
    let title = patch.and_then(|p| p.title.clone()).or(orig.title.clone());
    let authors = patch.and_then(|p| p.authors.clone()).unwrap_or_default();
    let expect = Expect {
        entries: zip.len() + changes.add.len(),
        spine_len,
        title,
        authors,
    };
    epub_write::verify(tmp, &expect)?;
    Ok(())
}

/// Liest die Bibliotheksdaten als Metadaten-Patch. Leere Felder bleiben in der Datei unverändert.
async fn build_patch(state: &AppState, book_id: &str) -> AppResult<OpfPatch> {
    let row: Option<(String, String, Option<String>, Option<String>, Option<String>, Option<String>, Option<String>, Option<f64>)> =
        sqlx::query_as(
            "SELECT title, authors, language, isbn13, isbn10, description, series, series_index FROM books WHERE id = ?",
        )
        .bind(book_id)
        .fetch_optional(&state.db)
        .await?;
    let (title, authors_json, language, isbn13, isbn10, description, series, series_index) =
        row.ok_or(AppError::NotFound)?;
    let authors: Vec<String> = serde_json::from_str(&authors_json).unwrap_or_default();
    let language = language.map(|l| l.trim().to_string()).filter(|l| epub_repair::valid_language(l));
    Ok(OpfPatch {
        title: Some(title).filter(|t| !t.trim().is_empty()),
        authors: Some(authors).filter(|a| !a.is_empty()),
        language,
        description: description.filter(|d| !d.trim().is_empty()),
        isbn: isbn13.or(isbn10).filter(|i| !i.trim().is_empty()),
        series: series.filter(|s| !s.trim().is_empty()).map(|s| (s, series_index)),
        cover_item: None,
    })
}

// ─── Wiederherstellen ───

pub async fn restore_original(state: &AppState, row: &EpubRow) -> AppResult<()> {
    let _busy = lock_file(&row.id)?;
    let (Some(rel), Some(orig_sha)) = (row.original_path.clone(), row.original_sha256.clone()) else {
        return Err(AppError::bad("Für diese Datei ist keine Originalsicherung vorhanden."));
    };
    let backup = books_dir(state).join(&rel);
    if !backup.exists() {
        return Err(AppError::bad("Die Originalsicherung fehlt auf dem Server."));
    }
    let dest = book_path(state, row);
    let tmp = dir_of(&dest).join(format!(".wr-{}.epub", new_id()));
    tokio::fs::copy(&backup, &tmp).await?;
    let t = tmp.clone();
    let (sha, size, kh) = tokio::task::spawn_blocking(move || -> anyhow::Result<(String, i64, Option<String>)> {
        std::fs::OpenOptions::new().write(true).open(&t)?.sync_all()?;
        let (sha, size) = sha256_bytes_file(&t)?;
        let kh = partial_md5(&t).ok();
        Ok((sha, size, kh))
    })
    .await
    .map_err(|e| AppError::Internal(e.into()))?
    .map_err(AppError::Internal)?;
    if sha != orig_sha {
        let _ = tokio::fs::remove_file(&tmp).await;
        return Err(AppError::Internal(anyhow::anyhow!("Originalsicherung ist beschädigt und wird nicht verwendet.")));
    }
    commit_replacement(state, row, &tmp, &NewState { sha256: sha, size, koreader_hash: kh }, Mark::Restore).await
}

// ─── Reparatur (T84) ───

/// Prüft ohne zu schreiben. Liefert Befunde für die Anzeige.
pub async fn repair_check(state: &AppState, row: &EpubRow) -> AppResult<RepairReport> {
    let src = book_path(state, row);
    let lang = library_language(&state.db, &row.book_id).await?;
    tokio::task::spawn_blocking(move || epub_repair::analyze(&src, lang.as_deref()))
        .await
        .map_err(|e| AppError::Internal(e.into()))?
        .map_err(|e| AppError::bad(format!("Die Datei lässt sich nicht prüfen: {e}")))
}

pub async fn library_language(db: &SqlitePool, book_id: &str) -> AppResult<Option<String>> {
    let lang: Option<Option<String>> = sqlx::query_scalar("SELECT language FROM books WHERE id = ?")
        .bind(book_id)
        .fetch_optional(db)
        .await?;
    Ok(lang.flatten().map(|l| l.trim().to_string()).filter(|l| epub_repair::valid_language(l)))
}

/// Behebt die Befunde und schreibt nur, wenn etwas behoben wurde. Gibt die Anzahl behobener Probleme zurück.
pub async fn repair_apply(state: &AppState, row: &EpubRow) -> AppResult<(usize, RepairReport)> {
    let _busy = lock_file(&row.id)?;
    let src = book_path(state, row);
    let src_check = src.clone();
    if let Some(reason) = tokio::task::spawn_blocking(move || epub_write::protection_reason(&src_check))
        .await
        .map_err(|e| AppError::Internal(e.into()))??
    {
        return Err(AppError::Forbidden(reason));
    }
    let lang = library_language(&state.db, &row.book_id).await?;
    let src_a = src.clone();
    let report = tokio::task::spawn_blocking(move || epub_repair::analyze(&src_a, lang.as_deref()))
        .await
        .map_err(|e| AppError::Internal(e.into()))?
        .map_err(|e| AppError::bad(format!("Die Datei lässt sich nicht prüfen: {e}")))?;
    if !report.needs_write() {
        return Ok((0, report));
    }
    ensure_space_async(books_dir(state), row.file_size).await?;
    ensure_original(state, row).await?;
    let tmp = dir_of(&src).join(format!(".wr-{}.epub", new_id()));
    let (src_b, tmp_b) = (src.clone(), tmp.clone());
    let changes = report.changes.clone();
    let built = tokio::task::spawn_blocking(move || -> anyhow::Result<NewState> {
        epub_write::rewrite(&src_b, &tmp_b, &changes)?;
        verify_against(&src_b, &tmp_b, &changes, None)?;
        let (sha256, size) = sha256_bytes_file(&tmp_b)?;
        let koreader_hash = partial_md5(&tmp_b).ok();
        Ok(NewState { sha256, size, koreader_hash })
    })
    .await
    .map_err(|e| AppError::Internal(e.into()))?;
    let new = match built {
        Ok(n) => n,
        Err(err) => {
            let _ = tokio::fs::remove_file(&tmp).await;
            return Err(AppError::bad(format!("Reparatur abgebrochen, die Datei bleibt unverändert: {err}")));
        }
    };
    commit_replacement(state, row, &tmp, &new, Mark::Repair).await?;
    Ok((report.fixed_count(), report))
}

/// Repariert eine frisch importierte Datei in `tmp`. Liefert die Befunde, wenn sie geändert wurde.
/// Die Sicherung der Originalbytes legt der Aufrufer an.
pub fn repair_import_file(tmp: &Path, out: &Path, library_lang: Option<&str>) -> anyhow::Result<Option<RepairReport>> {
    let report = epub_repair::analyze(tmp, library_lang)?;
    if !report.needs_write() {
        return Ok(None);
    }
    epub_write::rewrite(tmp, out, &report.changes)?;
    verify_against(tmp, out, &report.changes, None)?;
    Ok(Some(report))
}

// ─── Start: ausstehende Schreibvorgänge abgleichen, Reste entfernen ───

/// Gleicht nach einem Absturz ausstehende Schreibvorgänge ab und entfernt verwaiste Temp-Dateien.
pub async fn reconcile_pending(state: &AppState) {
    let rows: Vec<(String, String, String, Option<String>, Option<i64>, Option<String>)> = match sqlx::query_as(
        "SELECT id, file_path, sha256, pending_sha256, pending_size, pending_koreader_hash
         FROM book_files WHERE pending_sha256 IS NOT NULL",
    )
    .fetch_all(&state.db)
    .await
    {
        Ok(r) => r,
        Err(err) => {
            tracing::warn!(error = %err, "pending EPUB writes could not be loaded");
            return;
        }
    };
    for (id, file_path, db_sha, pending_sha, pending_size, pending_kh) in rows {
        let path = books_dir(state).join(&file_path);
        let Some(pending_sha) = pending_sha else { continue };
        let actual = if path.exists() {
            let p = path.clone();
            tokio::task::spawn_blocking(move || sha256_bytes_file(&p)).await.ok().and_then(|r| r.ok())
        } else {
            None
        };
        match actual {
            Some((sha, _)) if sha == pending_sha => {
                tracing::info!(file_id = %id, "finished interrupted EPUB write");
                let new = NewState { sha256: sha, size: pending_size.unwrap_or(0), koreader_hash: pending_kh };
                let _ = finalize(&state.db, &id, &new, Mark::Keep).await;
            }
            Some((sha, _)) if sha == db_sha => {
                tracing::info!(file_id = %id, "discarded interrupted EPUB write, file unchanged");
                let _ = sqlx::query("UPDATE book_files SET pending_sha256 = NULL, pending_size = NULL, pending_koreader_hash = NULL WHERE id = ?")
                    .bind(&id)
                    .execute(&state.db)
                    .await;
            }
            Some((sha, size)) => {
                tracing::warn!(file_id = %id, "file differs from database after interrupted write, taking disk state");
                let new = NewState { sha256: sha, size, koreader_hash: None };
                let _ = finalize(&state.db, &id, &new, Mark::Keep).await;
            }
            None => {
                tracing::error!(file_id = %id, "pending EPUB write but file missing");
                let _ = sqlx::query("UPDATE book_files SET pending_sha256 = NULL, pending_size = NULL, pending_koreader_hash = NULL WHERE id = ?")
                    .bind(&id)
                    .execute(&state.db)
                    .await;
            }
        }
    }
    sweep_temp_files(&books_dir(state)).await;
}

async fn sweep_temp_files(root: &Path) {
    let Ok(mut dirs) = tokio::fs::read_dir(root).await else { return };
    while let Ok(Some(entry)) = dirs.next_entry().await {
        let Ok(mut files) = tokio::fs::read_dir(entry.path()).await else { continue };
        while let Ok(Some(f)) = files.next_entry().await {
            if f.file_name().to_string_lossy().starts_with(".wr-") {
                let _ = tokio::fs::remove_file(f.path()).await;
            }
        }
    }
}

// ─── Schreiben nach dem Speichern der Metadaten (nur wenn die Einstellung an ist) ───

pub async fn write_all_for_book(state: &AppState, book_id: &str) {
    let ids: Vec<(String,)> = match sqlx::query_as("SELECT id FROM book_files WHERE book_id = ? AND format = 'epub'")
        .bind(book_id)
        .fetch_all(&state.db)
        .await
    {
        Ok(r) => r,
        Err(_) => return,
    };
    for (fid,) in ids {
        let Ok(row) = load_epub_row(&state.db, book_id, &fid).await else { continue };
        if let Err(err) = write_metadata(state, &row).await {
            tracing::warn!(error = %err, file_id = %fid, "automatic metadata write skipped");
        }
    }
}

// ─── HTTP ───

async fn owned_row(state: &AppState, user: &CurrentUser, book_id: &str, file_id: &str) -> AppResult<EpubRow> {
    visibility::ensure_owner(&state.db, &state.config, user, book_id).await?;
    load_epub_row(&state.db, book_id, file_id).await
}

pub async fn api_write_metadata(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    AxPath((book_id, file_id)): AxPath<(String, String)>,
) -> AppResult<Json<Value>> {
    let row = owned_row(&state, &user, &book_id, &file_id).await?;
    let res = write_metadata(&state, &row).await?;
    Ok(Json(json!(res)))
}

pub async fn api_restore_original(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    AxPath((book_id, file_id)): AxPath<(String, String)>,
) -> AppResult<Json<Value>> {
    let row = owned_row(&state, &user, &book_id, &file_id).await?;
    restore_original(&state, &row).await?;
    Ok(Json(json!({ "restored": true, "message": "Original wiederhergestellt." })))
}

pub async fn api_repair_check(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    AxPath((book_id, file_id)): AxPath<(String, String)>,
) -> AppResult<Json<Value>> {
    let row = owned_row(&state, &user, &book_id, &file_id).await?;
    let report = repair_check(&state, &row).await?;
    Ok(Json(report_json(&report)))
}

pub async fn api_repair_apply(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    AxPath((book_id, file_id)): AxPath<(String, String)>,
) -> AppResult<Json<Value>> {
    let row = owned_row(&state, &user, &book_id, &file_id).await?;
    let (fixed, report) = repair_apply(&state, &row).await?;
    let mut v = report_json(&report);
    v["fixed"] = json!(fixed);
    v["message"] = json!(if fixed == 0 {
        "Keine Probleme behoben.".to_string()
    } else {
        format!("{fixed} {} behoben", if fixed == 1 { "Problem" } else { "Probleme" })
    });
    Ok(Json(v))
}

fn report_json(report: &RepairReport) -> Value {
    json!({
        "issues": report.issues.iter().map(|i| json!({
            "kind": i.kind, "file": i.file, "detail": i.detail, "fixed": i.fixed,
        })).collect::<Vec<_>>(),
        "fixable": report.fixed_count(),
        "unfixable": report.unfixable().len(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{ebook::epub_write::build_zip, test_support::test_state};

    const MT: &str = "application/epub+zip";
    const CONTAINER: &str = r#"<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>"#;
    const OPF_OK: &str = r#"<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="bid"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Alt</dc:title><dc:creator>Alt Autor</dc:creator><dc:language>de</dc:language><dc:identifier id="bid">urn:x</dc:identifier></metadata><manifest><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>"#;
    const OPF_NOLANG: &str = r#"<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="bid"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Alt</dc:title><dc:creator>Alt Autor</dc:creator><dc:identifier id="bid">urn:x</dc:identifier></metadata><manifest><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>"#;

    async fn insert_book(state: &AppState, uid: i64, book_id: &str, language: Option<&str>) {
        sqlx::query("INSERT INTO books (id, title, authors, language, added_by) VALUES (?, 'Alt', '[\"Max Mustermann\"]', ?, ?)")
            .bind(book_id)
            .bind(language)
            .bind(uid)
            .execute(&state.db)
            .await
            .unwrap();
    }

    /// Legt eine EPUB-Datei an und trägt sie wie der Import ein. Gibt (file_id, Pfad) zurück.
    async fn insert_book_file(state: &AppState, book_id: &str, opf: &str, extra: &[(&str, &[u8], bool)]) -> (String, PathBuf) {
        let fid = new_id();
        let dir = state.config.books_dir().join(book_id);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(format!("{fid}.epub"));
        let mut entries: Vec<(&str, &[u8], bool)> = vec![
            ("mimetype", MT.as_bytes(), true),
            ("META-INF/container.xml", CONTAINER.as_bytes(), false),
            ("OEBPS/content.opf", opf.as_bytes(), false),
            ("OEBPS/c1.xhtml", b"<html xmlns=\"http://www.w3.org/1999/xhtml\"><body>Hallo</body></html>", false),
        ];
        entries.extend_from_slice(extra);
        std::fs::write(&path, build_zip(&entries)).unwrap();
        let (sha, size) = sha256_bytes_file(&path).unwrap();
        let kh = partial_md5(&path).ok();
        sqlx::query(
            "INSERT INTO book_files (id, book_id, format, file_path, original_name, file_size, sha256, koreader_hash)
             VALUES (?, ?, 'epub', ?, 'buch.epub', ?, ?, ?)",
        )
        .bind(&fid)
        .bind(book_id)
        .bind(format!("{book_id}/{fid}.epub"))
        .bind(size)
        .bind(&sha)
        .bind(&kh)
        .execute(&state.db)
        .await
        .unwrap();
        (fid, path)
    }

    async fn row(state: &AppState, book_id: &str, fid: &str) -> EpubRow {
        load_epub_row(&state.db, book_id, fid).await.unwrap()
    }

    #[tokio::test]
    async fn write_updates_file_database_and_keeps_original() {
        let (state, uid) = test_state("wb_write").await;
        insert_book(&state, uid, "b1", Some("de")).await;
        let (fid, path) = insert_book_file(&state, "b1", OPF_OK, &[]).await;
        let before = row(&state, "b1", &fid).await;
        let original_bytes = std::fs::read(&path).unwrap();
        sqlx::query("UPDATE books SET title = 'Neu & Schön', isbn13 = '9783161484100', series = 'Reihe', series_index = 2 WHERE id = 'b1'")
            .execute(&state.db)
            .await
            .unwrap();

        let res = write_metadata(&state, &before).await.unwrap();
        assert!(res.changed);
        let after = row(&state, "b1", &fid).await;
        let (disk_sha, disk_size) = sha256_bytes_file(&path).unwrap();
        assert_eq!(after.sha256, disk_sha, "Datenbank passt zur Datei");
        assert_eq!(after.file_size, disk_size);
        assert_ne!(after.sha256, before.sha256);
        assert_eq!(after.original_sha256.as_deref(), Some(before.sha256.as_str()));
        let meta = crate::ebook::epub::extract(&path, 1800).unwrap();
        assert_eq!(meta.title.as_deref(), Some("Neu & Schön"));
        assert_eq!(meta.series.as_deref(), Some("Reihe"));
        assert_eq!(meta.isbn.as_deref(), Some("9783161484100"));
        let ts: Option<String> = sqlx::query_scalar("SELECT metadata_written_at FROM book_files WHERE id = ?")
            .bind(&fid)
            .fetch_one(&state.db)
            .await
            .unwrap();
        assert!(ts.is_some());

        // Original liegt unverändert in der Sicherung.
        let orig_path = state.config.books_dir().join(after.original_path.clone().unwrap());
        assert_eq!(std::fs::read(&orig_path).unwrap(), original_bytes);

        // KOSync: alter und neuer Hash gehören zur selben Datei.
        let old_kh = before.file_size; // Platzhalter, ersetzt unten
        let _ = old_kh;
        let mapped: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM book_file_hashes h JOIN book_files f ON f.id = h.book_file_id
             WHERE f.book_id = 'b1' AND h.koreader_hash IN (SELECT koreader_hash FROM book_files WHERE id = ?)",
        )
        .bind(&fid)
        .fetch_one(&state.db)
        .await
        .unwrap();
        assert!(mapped >= 1);
        let old_hash_ok: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM book_file_hashes WHERE book_file_id = ? AND koreader_hash = ?",
        )
        .bind(&fid)
        .bind(partial_md5(&state.config.books_dir().join(after.original_path.unwrap())).unwrap())
        .fetch_one(&state.db)
        .await
        .unwrap();
        assert_eq!(old_hash_ok, 1, "alter KOReader-Hash bleibt dem Buch zugeordnet");
    }

    #[tokio::test]
    async fn second_write_without_changes_is_noop_and_original_stays_once() {
        let (state, uid) = test_state("wb_noop").await;
        insert_book(&state, uid, "b2", Some("de")).await;
        let (fid, _path) = insert_book_file(&state, "b2", OPF_OK, &[]).await;
        let r1 = row(&state, "b2", &fid).await;
        write_metadata(&state, &r1).await.unwrap();
        let r2 = row(&state, "b2", &fid).await;
        let orig_sha = r2.original_sha256.clone();
        let res = write_metadata(&state, &r2).await.unwrap();
        assert!(!res.changed, "gleiche Angaben: keine Änderung");
        let r3 = row(&state, "b2", &fid).await;
        assert_eq!(r3.sha256, r2.sha256);
        assert_eq!(r3.original_sha256, orig_sha, "Sicherung wird nicht überschrieben");
    }

    #[tokio::test]
    async fn restore_brings_back_original_bytes() {
        let (state, uid) = test_state("wb_restore").await;
        insert_book(&state, uid, "b3", Some("de")).await;
        let (fid, path) = insert_book_file(&state, "b3", OPF_OK, &[]).await;
        let orig = row(&state, "b3", &fid).await;
        sqlx::query("UPDATE books SET title = 'Anders' WHERE id = 'b3'").execute(&state.db).await.unwrap();
        write_metadata(&state, &orig).await.unwrap();
        let changed = row(&state, "b3", &fid).await;
        assert_ne!(changed.sha256, orig.sha256);
        restore_original(&state, &changed).await.unwrap();
        let back = row(&state, "b3", &fid).await;
        assert_eq!(back.sha256, orig.sha256);
        assert_eq!(sha256_bytes_file(&path).unwrap().0, orig.sha256);
        let ts: Option<String> = sqlx::query_scalar("SELECT metadata_written_at FROM book_files WHERE id = ?")
            .bind(&fid)
            .fetch_one(&state.db)
            .await
            .unwrap();
        assert!(ts.is_none());
    }

    #[tokio::test]
    async fn drm_file_is_refused_and_untouched() {
        let (state, uid) = test_state("wb_drm").await;
        insert_book(&state, uid, "b4", Some("de")).await;
        let (fid, path) = insert_book_file(&state, "b4", OPF_OK, &[("META-INF/rights.xml", b"<rights/>", false)]).await;
        let bytes = std::fs::read(&path).unwrap();
        let r = row(&state, "b4", &fid).await;
        assert!(matches!(write_metadata(&state, &r).await, Err(AppError::Forbidden(_))));
        assert!(matches!(repair_apply(&state, &r).await, Err(AppError::Forbidden(_))));
        assert_eq!(std::fs::read(&path).unwrap(), bytes);
    }

    #[tokio::test]
    async fn failed_write_leaves_original_intact() {
        let (state, uid) = test_state("wb_fail").await;
        insert_book(&state, uid, "b5", Some("de")).await;
        let opf_cover = OPF_OK.replace(
            "<item id=\"c1\"",
            "<item id=\"cov\" href=\"cover.jpg\" media-type=\"image/jpeg\" properties=\"cover-image\"/><item id=\"c1\"",
        );
        let (fid, path) = insert_book_file(&state, "b5", &opf_cover, &[("OEBPS/cover.jpg", b"jpgdummy", false)]).await;
        // Kaputtes Cover erzwingt einen Abbruch mitten in der Planung.
        std::fs::create_dir_all(state.config.covers_dir()).unwrap();
        std::fs::write(covers::cover_path(&state, "b5", false), b"kein bild").unwrap();
        let r = row(&state, "b5", &fid).await;
        let before = std::fs::read(&path).unwrap();
        assert!(write_metadata(&state, &r).await.is_err());
        assert_eq!(std::fs::read(&path).unwrap(), before, "Original unverändert");
        let leftovers: Vec<_> = std::fs::read_dir(state.config.books_dir().join("b5"))
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().to_string())
            .filter(|n| n.starts_with(".wr-"))
            .collect();
        assert!(leftovers.is_empty(), "keine Reste: {leftovers:?}");
        let pending: Option<String> = sqlx::query_scalar("SELECT pending_sha256 FROM book_files WHERE id = ?")
            .bind(&fid)
            .fetch_one(&state.db)
            .await
            .unwrap();
        assert!(pending.is_none());
    }

    #[tokio::test]
    async fn crash_before_rename_is_discarded_on_startup() {
        let (state, uid) = test_state("wb_crash1").await;
        insert_book(&state, uid, "b6", Some("de")).await;
        let (fid, path) = insert_book_file(&state, "b6", OPF_OK, &[]).await;
        let before = row(&state, "b6", &fid).await;
        sqlx::query("UPDATE book_files SET pending_sha256 = 'abc', pending_size = 5 WHERE id = ?")
            .bind(&fid)
            .execute(&state.db)
            .await
            .unwrap();
        let tmp = state.config.books_dir().join("b6").join(".wr-leftover.epub");
        std::fs::write(&tmp, b"halb").unwrap();
        reconcile_pending(&state).await;
        let after = row(&state, "b6", &fid).await;
        assert_eq!(after.sha256, before.sha256);
        assert_eq!(sha256_bytes_file(&path).unwrap().0, before.sha256);
        assert!(!tmp.exists());
        let pending: Option<String> = sqlx::query_scalar("SELECT pending_sha256 FROM book_files WHERE id = ?")
            .bind(&fid)
            .fetch_one(&state.db)
            .await
            .unwrap();
        assert!(pending.is_none());
    }

    #[tokio::test]
    async fn crash_after_rename_is_finished_on_startup() {
        let (state, uid) = test_state("wb_crash2").await;
        insert_book(&state, uid, "b7", Some("de")).await;
        let (fid, path) = insert_book_file(&state, "b7", OPF_OK, &[]).await;
        let before = row(&state, "b7", &fid).await;
        // Neue Datei liegt schon am Zielort, DB-Update fehlt noch.
        let new_bytes = build_zip(&[("mimetype", MT.as_bytes(), true), ("OEBPS/x.xhtml", b"<html/>", false)]);
        std::fs::write(&path, &new_bytes).unwrap();
        let new_sha = sha256_bytes_file(&path).unwrap().0;
        sqlx::query("UPDATE book_files SET pending_sha256 = ?, pending_size = ?, pending_koreader_hash = NULL WHERE id = ?")
            .bind(&new_sha)
            .bind(new_bytes.len() as i64)
            .bind(&fid)
            .execute(&state.db)
            .await
            .unwrap();
        reconcile_pending(&state).await;
        let after = row(&state, "b7", &fid).await;
        assert_eq!(after.sha256, new_sha);
        assert_ne!(after.sha256, before.sha256);
        let pending: Option<String> = sqlx::query_scalar("SELECT pending_sha256 FROM book_files WHERE id = ?")
            .bind(&fid)
            .fetch_one(&state.db)
            .await
            .unwrap();
        assert!(pending.is_none());
    }

    #[tokio::test]
    async fn repair_fixes_missing_language_and_clean_file_stays_byte_identical() {
        let (state, uid) = test_state("wb_repair").await;
        insert_book(&state, uid, "b8", Some("de")).await;
        let (broken, bpath) = insert_book_file(&state, "b8", OPF_NOLANG, &[]).await;
        let r = row(&state, "b8", &broken).await;
        let (fixed, report) = repair_apply(&state, &r).await.unwrap();
        assert!(fixed >= 1, "{:?}", report.issues);
        let after = row(&state, "b8", &broken).await;
        assert_ne!(after.sha256, r.sha256);
        let meta = crate::ebook::epub::extract(&bpath, 1800).unwrap();
        assert_eq!(meta.language.as_deref(), Some("de"));
        let repaired_at: Option<String> = sqlx::query_scalar("SELECT repaired_at FROM book_files WHERE id = ?")
            .bind(&broken)
            .fetch_one(&state.db)
            .await
            .unwrap();
        assert!(repaired_at.is_some());

        let (clean, cpath) = insert_book_file(&state, "b8", OPF_OK, &[]).await;
        let cr = row(&state, "b8", &clean).await;
        let cbytes = std::fs::read(&cpath).unwrap();
        let (n, _) = repair_apply(&state, &cr).await.unwrap();
        assert_eq!(n, 0);
        assert_eq!(std::fs::read(&cpath).unwrap(), cbytes, "unveränderte EPUB bleibt bytegleich");
    }

    #[tokio::test]
    async fn other_user_is_not_owner() {
        let (state, uid) = test_state("wb_owner").await;
        insert_book(&state, uid, "b9", Some("de")).await;
        sqlx::query("INSERT INTO users (username) VALUES ('anna')").execute(&state.db).await.unwrap();
        let anna = crate::auth::CurrentUser { id: uid + 1, username: "anna".into(), display_name: None };
        assert!(crate::visibility::ensure_owner(&state.db, &state.config, &anna, "b9").await.is_err());
    }

    #[tokio::test]
    async fn import_repairs_when_enabled_and_keeps_the_original_bytes() {
        let (state, uid) = test_state("wb_import").await;
        sqlx::query("UPDATE users SET repair_epub_on_import = 1 WHERE id = ?").bind(uid).execute(&state.db).await.unwrap();
        let tmp = state.config.tmp_dir().join("import.epub");
        std::fs::create_dir_all(state.config.tmp_dir()).unwrap();
        // mimetype komprimiert ist ein eindeutig reparierbarer Fehler (Bibliothek kennt keine Sprache).
        let broken = build_zip(&[
            ("mimetype", MT.as_bytes(), false),
            ("META-INF/container.xml", CONTAINER.as_bytes(), false),
            ("OEBPS/content.opf", OPF_OK.as_bytes(), false),
            ("OEBPS/c1.xhtml", b"<html/>", false),
        ]);
        std::fs::write(&tmp, &broken).unwrap();
        let original_sha = sha256_bytes_file(&tmp).unwrap().0;
        let out = crate::ingest::ingest_temp_file(&state, uid, tmp.clone(), "import.epub", None).await.unwrap();
        let stored: (String, Option<String>, Option<String>) = sqlx::query_as(
            "SELECT sha256, original_path, original_sha256 FROM book_files WHERE id = ?",
        )
        .bind(&out.file_id)
        .fetch_one(&state.db)
        .await
        .unwrap();
        assert_eq!(stored.2.as_deref(), Some(original_sha.as_str()), "Originalbytes gesichert");
        assert_ne!(stored.0, original_sha, "gespeicherte Datei ist repariert");
        let backup = state.config.books_dir().join(stored.1.unwrap());
        assert_eq!(sha256_bytes_file(&backup).unwrap().0, original_sha);
    }

    #[test]
    fn busy_lock_rejects_parallel_writes_and_space_check_refuses_huge_files() {
        let g = lock_file("busy-test").unwrap();
        assert!(lock_file("busy-test").is_err());
        drop(g);
        assert!(lock_file("busy-test").is_ok());
        let dir = std::env::temp_dir();
        assert!(ensure_space(&dir, i64::MAX / 8).is_err());
    }
}
