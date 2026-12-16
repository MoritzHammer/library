use std::path::Path;

use serde::Serialize;
use serde_json::json;
use sqlx::FromRow;

use crate::{
    error::{AppError, AppResult},
    state::AppState,
    util::{new_id, now_iso, today},
};

use super::*;

// ─── 1-CLICK CLONING (HARDLINK + COPY FALLBACK) ───

async fn hard_link_or_copy(src: &Path, dst: &Path) -> std::io::Result<()> {
    if let Some(parent) = dst.parent() {
        tokio::fs::create_dir_all(parent).await?;
    }
    if tokio::fs::try_exists(dst).await.unwrap_or(false) {
        let _ = tokio::fs::remove_file(dst).await;
    }
    match tokio::fs::hard_link(src, dst).await {
        Ok(()) => Ok(()),
        Err(_) => {
            tokio::fs::copy(src, dst).await?;
            Ok(())
        }
    }
}

#[derive(FromRow)]
struct SourceBookRow {
    id: String,
    title: String,
    subtitle: Option<String>,
    authors: String,
    isbn13: Option<String>,
    isbn10: Option<String>,
    publisher: Option<String>,
    published_date: Option<String>,
    language: Option<String>,
    description: Option<String>,
    page_count: Option<i64>,
    page_count_source: Option<String>,
    series: Option<String>,
    series_index: Option<f64>,
    has_cover: bool,
    annas_md5: Option<String>,
    added_by: Option<i64>,
    internal_visibility: String,
    owner_is_private: bool,
}

#[derive(FromRow)]
struct SourceFileRow {
    format: String,
    file_path: String,
    original_name: String,
    file_size: i64,
    sha256: String,
}

#[derive(Debug, Serialize)]
pub struct CloneBookResult {
    pub book_id: String,
    pub title: String,
    pub files_cloned: usize,
}

/// Klont ein Buch (Metadaten, Genres, Cover, E-Book-Dateien per Hardlink/Copy)
/// in die eigene Bibliothek von `recipient_id`.
pub async fn clone_book(
    state: &AppState,
    recipient_id: i64,
    source_book_id: &str,
    require_direct_clone: bool,
) -> AppResult<CloneBookResult> {
    let src: SourceBookRow = sqlx::query_as(
        r#"
        SELECT b.id, b.title, b.subtitle, b.authors, b.isbn13, b.isbn10,
               b.publisher, b.published_date, b.language, b.description,
               b.page_count, b.page_count_source, b.series, b.series_index,
               b.has_cover, b.annas_md5, b.added_by, b.internal_visibility,
               COALESCE(rs.is_private, 0) AS owner_is_private
        FROM books b
        LEFT JOIN reading_states rs ON rs.book_id = b.id AND rs.user_id = b.added_by
        WHERE b.id = ?
        "#,
    )
    .bind(source_book_id)
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;

    let owner_id = src.added_by.ok_or_else(|| {
        AppError::Forbidden("Dieses Buch hat keinen Besitzer und kann nicht geklont werden.".into())
    })?;
    if owner_id == recipient_id {
        return Err(AppError::bad("Dieses Buch gehört bereits zu deiner Bibliothek."));
    }

    if require_direct_clone {
        if src.internal_visibility == "private" || src.owner_is_private {
            return Err(AppError::Forbidden(
                "Dieses Buch ist privat und nicht zur Übernahme freigegeben.".into(),
            ));
        }
        let owner_settings = get_settings(&state.db, owner_id).await?;
        if owner_settings.catalog_mode != "direct_clone" {
            return Err(AppError::Forbidden(
                "Der Besitzer erlaubt keine Direktübernahme. Bitte stelle stattdessen eine Anfrage.".into(),
            ));
        }
    }

    let source_files: Vec<SourceFileRow> = sqlx::query_as(
        "SELECT format, file_path, original_name, file_size, sha256
         FROM book_files WHERE book_id = ? ORDER BY uploaded_at ASC",
    )
    .bind(source_book_id)
    .fetch_all(&state.db)
    .await?;

    // Duplicate check for recipient: cloned_from_book_id, sha256, or isbn13.
    let existing_clone: Option<String> = sqlx::query_scalar(
        "SELECT id FROM books WHERE added_by = ? AND cloned_from_book_id = ? LIMIT 1",
    )
    .bind(recipient_id)
    .bind(source_book_id)
    .fetch_optional(&state.db)
    .await?;
    if let Some(eid) = existing_clone {
        return Err(AppError::Conflict {
            message: "Du hast dieses Buch bereits übernommen.".into(),
            existing_id: Some(eid),
        });
    }

    for f in &source_files {
        let existing_sha: Option<String> = sqlx::query_scalar(
            "SELECT bf.book_id
             FROM book_files bf
             JOIN books b ON b.id = bf.book_id
             WHERE b.added_by = ?1 AND ?2 IN (bf.sha256, bf.original_sha256)
             LIMIT 1",
        )
        .bind(recipient_id)
        .bind(&f.sha256)
        .fetch_optional(&state.db)
        .await?;
        if let Some(eid) = existing_sha {
            return Err(AppError::Conflict {
                message: "Eine identische E-Book-Datei liegt bereits in deiner Bibliothek.".into(),
                existing_id: Some(eid),
            });
        }
    }

    if let Some(ref isbn) = src.isbn13 {
        if !isbn.trim().is_empty() {
            let existing_isbn: Option<String> = sqlx::query_scalar(
                "SELECT id FROM books WHERE added_by = ? AND isbn13 = ? LIMIT 1",
            )
            .bind(recipient_id)
            .bind(isbn.trim())
            .fetch_optional(&state.db)
            .await?;
            if let Some(eid) = existing_isbn {
                return Err(AppError::Conflict {
                    message: "Ein Buch mit dieser ISBN ist bereits in deiner Bibliothek.".into(),
                    existing_id: Some(eid),
                });
            }
        }
    }

    let new_book_id = new_id();
    let now = now_iso();
    let added_today = today();

    // Link/copy e-book files first into books/{new_book_id}/ so DB stays consistent.
    let mut created_files: Vec<(String, String, String, String, i64, String)> = Vec::new();
    let mut created_paths: Vec<std::path::PathBuf> = Vec::new();
    for f in &source_files {
        let src_path = state.config.books_dir().join(&f.file_path);
        if !tokio::fs::try_exists(&src_path).await.unwrap_or(false) {
            continue;
        }
        let new_file_id = new_id();
        let rel_path = format!("{new_book_id}/{new_file_id}.{}", f.format);
        let dst_path = state.config.books_dir().join(&rel_path);
        if let Err(err) = hard_link_or_copy(&src_path, &dst_path).await {
            for p in &created_paths {
                let _ = tokio::fs::remove_file(p).await;
            }
            let _ = tokio::fs::remove_dir_all(state.config.books_dir().join(&new_book_id)).await;
            return Err(AppError::Internal(err.into()));
        }
        created_paths.push(dst_path);
        created_files.push((
            new_file_id,
            f.format.clone(),
            rel_path,
            f.original_name.clone(),
            f.file_size,
            f.sha256.clone(),
        ));
    }

    // Link/copy cover files if present.
    let new_book_dir = state.config.books_dir().join(&new_book_id);
    let mut created_covers: Vec<std::path::PathBuf> = Vec::new();
    let mut has_cover = false;
    if src.has_cover {
        let src_cover = state.config.covers_dir().join(format!("{source_book_id}.jpg"));
        let dst_cover = state.config.covers_dir().join(format!("{new_book_id}.jpg"));
        if tokio::fs::try_exists(&src_cover).await.unwrap_or(false)
            && hard_link_or_copy(&src_cover, &dst_cover).await.is_ok()
        {
            has_cover = true;
            created_covers.push(dst_cover);
            let src_thumb = state.config.covers_dir().join(format!("{source_book_id}_thumb.jpg"));
            let dst_thumb = state.config.covers_dir().join(format!("{new_book_id}_thumb.jpg"));
            if tokio::fs::try_exists(&src_thumb).await.unwrap_or(false)
                && hard_link_or_copy(&src_thumb, &dst_thumb).await.is_ok()
            {
                created_covers.push(dst_thumb);
            }
        }
    }

    let db_res: AppResult<()> = async {
        let mut tx = state.db.begin().await?;
        sqlx::query(
            r#"
            INSERT INTO books (
                id, title, subtitle, authors, isbn13, isbn10, publisher, published_date,
                language, description, page_count, page_count_source, series, series_index,
                has_cover, cover_version, annas_md5, added_by, added_at, created_at, updated_at,
                shared, internal_visibility, cloned_from_user_id, cloned_from_book_id
            ) VALUES (
                ?, ?, ?, ?, ?, ?, ?, ?,
                ?, ?, ?, ?, ?, ?,
                ?, ?, ?, ?, ?, ?, ?,
                0, 'inherit', ?, ?
            )
            "#,
        )
        .bind(&new_book_id)
        .bind(&src.title)
        .bind(&src.subtitle)
        .bind(&src.authors)
        .bind(&src.isbn13)
        .bind(&src.isbn10)
        .bind(&src.publisher)
        .bind(&src.published_date)
        .bind(&src.language)
        .bind(&src.description)
        .bind(src.page_count)
        .bind(&src.page_count_source)
        .bind(&src.series)
        .bind(src.series_index)
        .bind(has_cover as i64)
        .bind(if has_cover { 1i64 } else { 0i64 })
        .bind(&src.annas_md5)
        .bind(recipient_id)
        .bind(&added_today)
        .bind(&now)
        .bind(&now)
        .bind(owner_id)
        .bind(&src.id)
        .execute(&mut *tx)
        .await?;

        // Copy genres.
        sqlx::query(
            "INSERT OR IGNORE INTO book_genres (book_id, genre_id)
             SELECT ?, genre_id FROM book_genres WHERE book_id = ?",
        )
        .bind(&new_book_id)
        .bind(source_book_id)
        .execute(&mut *tx)
        .await?;

        // Insert book_files rows.
        for (fid, fmt, rel_path, orig_name, fsize, sha) in &created_files {
            sqlx::query(
                "INSERT INTO book_files (id, book_id, format, file_path, original_name, file_size, sha256, uploaded_by, uploaded_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            )
            .bind(fid)
            .bind(&new_book_id)
            .bind(fmt)
            .bind(rel_path)
            .bind(orig_name)
            .bind(fsize)
            .bind(sha)
            .bind(recipient_id)
            .bind(&now)
            .execute(&mut *tx)
            .await?;
        }

        if !created_files.is_empty() {
            sqlx::query(
                "INSERT INTO reading_states (user_id, book_id, status, ownership, updated_at)
                 VALUES (?, ?, 'unread', 'digital', ?)
                 ON CONFLICT(user_id, book_id) DO UPDATE SET ownership = 'digital', updated_at = excluded.updated_at",
            )
            .bind(recipient_id)
            .bind(&new_book_id)
            .bind(&now)
            .execute(&mut *tx)
            .await?;
        }

        tx.commit().await?;
        Ok(())
    }
    .await;

    if let Err(err) = db_res {
        for p in &created_paths {
            let _ = tokio::fs::remove_file(p).await;
        }
        let _ = tokio::fs::remove_dir_all(&new_book_dir).await;
        for p in &created_covers {
            let _ = tokio::fs::remove_file(p).await;
        }
        return Err(err);
    }

    let authors_vec: Vec<String> = serde_json::from_str(&src.authors).unwrap_or_default();
    let _ = record_event(
        state,
        recipient_id,
        "added",
        Some(&new_book_id),
        None,
        json!({
            "title": src.title,
            "authors": authors_vec,
        }),
    )
    .await;

    Ok(CloneBookResult {
        book_id: new_book_id,
        title: src.title,
        files_cloned: created_files.len(),
    })
}
