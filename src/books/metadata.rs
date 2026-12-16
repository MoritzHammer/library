use sqlx::{SqliteConnection, SqlitePool};

use crate::{
    error::AppResult,
    util::now_iso,
};

use super::*;

/// Non-destructive metadata enrichment on duplicate imports: only fills empty fields, never overwrites existing values.
pub async fn backfill_missing_metadata(db: &SqlitePool, book_id: &str, input: &BookInput) -> AppResult<()> {
    let authors_json = if input.authors.is_empty() {
        None
    } else {
        Some(serde_json::to_string(&input.authors).unwrap_or_else(|_| "[]".into()))
    };
    sqlx::query(
        "UPDATE books SET
            subtitle = COALESCE(NULLIF(TRIM(subtitle), ''), ?),
            authors = CASE WHEN authors IS NULL OR TRIM(authors) IN ('', '[]') THEN COALESCE(?, authors) ELSE authors END,
            isbn13 = COALESCE(NULLIF(TRIM(isbn13), ''), ?),
            isbn10 = COALESCE(NULLIF(TRIM(isbn10), ''), ?),
            publisher = COALESCE(NULLIF(TRIM(publisher), ''), ?),
            published_date = COALESCE(NULLIF(TRIM(published_date), ''), ?),
            language = COALESCE(NULLIF(TRIM(language), ''), ?),
            description = COALESCE(NULLIF(TRIM(description), ''), ?),
            page_count = COALESCE(page_count, ?),
            page_count_source = CASE WHEN page_count IS NULL AND ? IS NOT NULL THEN ? ELSE page_count_source END,
            series = COALESCE(NULLIF(TRIM(series), ''), ?),
            series_index = COALESCE(series_index, ?),
            updated_at = ?
         WHERE id = ?",
    )
    .bind(&input.subtitle)
    .bind(&authors_json)
    .bind(&input.isbn13)
    .bind(&input.isbn10)
    .bind(&input.publisher)
    .bind(&input.published_date)
    .bind(&input.language)
    .bind(&input.description)
    .bind(input.page_count)
    .bind(input.page_count)
    .bind(&input.page_count_source)
    .bind(&input.series)
    .bind(input.series_index)
    .bind(now_iso())
    .bind(book_id)
    .execute(db)
    .await?;

    if !input.genres.is_empty() {
        let mut conn = db.acquire().await?;
        for g in input.genres.iter().map(|g| g.trim()).filter(|g| !g.is_empty()) {
            let g: String = g.chars().take(60).collect();
            let _ = sqlx::query("INSERT INTO genres (name) VALUES (?) ON CONFLICT(name) DO NOTHING")
                .bind(&g)
                .execute(&mut *conn)
                .await;
            let _ = sqlx::query(
                "INSERT OR IGNORE INTO book_genres (book_id, genre_id) SELECT ?, id FROM genres WHERE name = ?",
            )
            .bind(book_id)
            .bind(&g)
            .execute(&mut *conn)
            .await;
        }
    }
    Ok(())
}

pub async fn set_genres(conn: &mut SqliteConnection, book_id: &str, genres: &[String]) -> AppResult<()> {
    sqlx::query("DELETE FROM book_genres WHERE book_id = ?").bind(book_id).execute(&mut *conn).await?;
    let mut seen: Vec<String> = Vec::new();
    for g in genres.iter().map(|g| g.trim()).filter(|g| !g.is_empty()) {
        let g: String = g.chars().take(60).collect();
        if seen.iter().any(|s| s.eq_ignore_ascii_case(&g)) {
            continue;
        }
        seen.push(g.clone());
        sqlx::query("INSERT INTO genres (name) VALUES (?) ON CONFLICT(name) DO NOTHING")
            .bind(&g)
            .execute(&mut *conn)
            .await?;
        sqlx::query("INSERT OR IGNORE INTO book_genres (book_id, genre_id) SELECT ?, id FROM genres WHERE name = ?")
            .bind(book_id)
            .bind(&g)
            .execute(&mut *conn)
            .await?;
    }
    Ok(())
}

pub async fn cleanup_genres(conn: &mut SqliteConnection) -> AppResult<()> {
    sqlx::query("DELETE FROM genres WHERE id NOT IN (SELECT genre_id FROM book_genres)").execute(&mut *conn).await?;
    Ok(())
}
