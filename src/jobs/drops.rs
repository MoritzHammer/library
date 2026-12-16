use chrono::Utc;
use serde::Serialize;

use crate::{
    error::{AppError, AppResult},
    public_drops::{self, AdminUploadItemResult},
    state::AppState,
    util::now_iso,
};

#[derive(Debug, Serialize)]
pub struct DropFromLibraryResult {
    pub converted_from_epub: bool,
    pub upload: AdminUploadItemResult,
}

// ─── PUBLIC DROPS TTL PRUNING ───

pub async fn prune_expired_public_drops(state: &AppState, ttl_days: i64) -> AppResult<usize> {
    if ttl_days <= 0 {
        return Ok(0);
    }
    let cutoff = (Utc::now() - chrono::Duration::days(ttl_days))
        .format("%Y-%m-%dT%H:%M:%SZ")
        .to_string();
    let expired: Vec<(String, String)> = sqlx::query_as(
        "SELECT id, storage_path FROM public_drop_files WHERE created_at < ?",
    )
    .bind(&cutoff)
    .fetch_all(&state.db)
    .await?;

    if expired.is_empty() {
        return Ok(0);
    }

    let dir = state.config.public_drops_dir();
    for (id, rel) in &expired {
        sqlx::query("DELETE FROM public_drop_files WHERE id = ?")
            .bind(id)
            .execute(&state.db)
            .await?;
        let _ = tokio::fs::remove_file(dir.join(rel)).await;
    }
    Ok(expired.len())
}

// ─── LIBRARY -> PUBLIC DROP-BOX (COPY .MOBI OR CONVERT .EPUB -> .MOBI) ───

fn safe_mobi_filename(title: &str, authors: &[String]) -> String {
    let base = if let Some(first_author) = authors.first().filter(|a| !a.trim().is_empty()) {
        format!("{} - {}", title.trim(), first_author.trim())
    } else {
        title.trim().to_string()
    };
    let stem: String = base
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || matches!(c, ' ' | '-' | '_' | '(' | ')') {
                c
            } else {
                '_'
            }
        })
        .take(100)
        .collect();
    let stem = stem.trim().trim_matches('.');
    format!("{}.mobi", if stem.is_empty() { "ebook" } else { stem })
}

pub(super) fn parse_authors_json(raw: &str) -> Vec<String> {
    serde_json::from_str::<Vec<String>>(raw)
        .unwrap_or_default()
        .into_iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect()
}

pub async fn copy_or_convert_book_to_drop(
    state: &AppState,
    uploader_user_id: i64,
    book_id: &str,
    request_id: Option<&str>,
) -> AppResult<DropFromLibraryResult> {
    let (title, authors_raw): (String, String) =
        sqlx::query_as("SELECT title, authors FROM books WHERE id = ?")
            .bind(book_id)
            .fetch_optional(&state.db)
            .await?
            .ok_or(AppError::NotFound)?;

    let authors = parse_authors_json(&authors_raw);

    let files: Vec<(String, String, String)> = sqlx::query_as(
        "SELECT format, file_path, original_name FROM book_files WHERE book_id = ?",
    )
    .bind(book_id)
    .fetch_all(&state.db)
    .await?;

    if files.is_empty() {
        return Err(AppError::bad("Für dieses Buch ist keine E-Book-Datei hinterlegt."));
    }

    let mobi_file = files.iter().find(|(fmt, _, _)| fmt.eq_ignore_ascii_case("mobi"));
    let epub_file = files.iter().find(|(fmt, _, _)| fmt.eq_ignore_ascii_case("epub"));

    let (mobi_bytes, out_name, converted_from_epub) = if let Some((_, rel, orig)) = mobi_file {
        let abs = state.config.books_dir().join(rel);
        let bytes = tokio::fs::read(&abs)
            .await
            .map_err(|_| AppError::bad("Die hinterlegte .mobi-Datei wurde nicht gefunden."))?;
        let name = if orig.to_ascii_lowercase().ends_with(".mobi") {
            orig.clone()
        } else {
            safe_mobi_filename(&title, &authors)
        };
        (bytes, name, false)
    } else if let Some((_, rel, _)) = epub_file {
        let abs = state.config.books_dir().join(rel);
        if !abs.exists() {
            return Err(AppError::bad("Die hinterlegte .epub-Datei wurde nicht gefunden."));
        }
        let cover_bytes = tokio::fs::read(crate::covers::cover_path(state, book_id, false))
            .await
            .ok();
        let t_clone = title.clone();
        let a_clone = authors.clone();
        let ext_bin = state.config.ebook_convert_bin.clone();
        let bytes = tokio::task::spawn_blocking(move || {
            crate::ebook::convert::convert_epub_to_mobi(
                &abs,
                Some(&t_clone),
                &a_clone,
                cover_bytes.as_deref(),
                ext_bin.as_deref(),
            )
        })
        .await
        .map_err(|_| AppError::Internal(anyhow::anyhow!("Konvertierungs-Task abgebrochen")))?
        .map_err(|e| AppError::Internal(anyhow::anyhow!("EPUB->MOBI Konvertierung fehlgeschlagen: {e}")))?;

        (bytes, safe_mobi_filename(&title, &authors), true)
    } else {
        return Err(AppError::bad(
            "Dieses Buch hat weder eine .mobi- noch eine .epub-Datei zum Konvertieren.",
        ));
    };

    let upload = public_drops::store_drop_file(state, Some(uploader_user_id), &out_name, &mobi_bytes).await?;

    if let Some(req_id) = request_id.map(str::trim).filter(|s| !s.is_empty()) {
        let _ = sqlx::query(
            "UPDATE public_book_requests SET status = 'fulfilled', updated_at = ? WHERE id = ?",
        )
        .bind(now_iso())
        .bind(req_id)
        .execute(&state.db)
        .await;
    }

    Ok(DropFromLibraryResult {
        converted_from_epub,
        upload,
    })
}
