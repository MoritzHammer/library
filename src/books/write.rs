use sqlx::SqliteConnection;

use crate::{
    error::{AppError, AppResult},
    util::{new_id, now_iso},
};

use super::*;

pub async fn insert(conn: &mut SqliteConnection, input: &BookInput, user_id: i64) -> AppResult<String> {
    let id = new_id();
    let now = now_iso();
    let added = input.added_at.clone().unwrap_or_else(crate::util::today);
    sqlx::query(
        "INSERT INTO books (id, title, subtitle, authors, isbn13, isbn10, publisher, published_date, language,
                            description, page_count, page_count_source, series, series_index, added_by,
                            added_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(&input.title)
    .bind(&input.subtitle)
    .bind(serde_json::to_string(&input.authors).unwrap_or_else(|_| "[]".into()))
    .bind(&input.isbn13)
    .bind(&input.isbn10)
    .bind(&input.publisher)
    .bind(&input.published_date)
    .bind(&input.language)
    .bind(&input.description)
    .bind(input.page_count)
    .bind(&input.page_count_source)
    .bind(&input.series)
    .bind(input.series_index)
    .bind(user_id)
    .bind(&added)
    .bind(&now)
    .bind(&now)
    .execute(&mut *conn)
    .await?;
    set_genres(conn, &id, &input.genres).await?;
    Ok(id)
}

pub async fn update(conn: &mut SqliteConnection, id: &str, input: &BookInput) -> AppResult<()> {
    let res = sqlx::query(
        "UPDATE books SET title = ?, subtitle = ?, authors = ?, isbn13 = ?, isbn10 = ?, publisher = ?,
                published_date = ?, language = ?, description = ?, page_count = ?, page_count_source = ?,
                series = ?, series_index = ?,
                added_at = COALESCE(?, added_at, substr(created_at, 1, 10)),
                updated_at = ?
         WHERE id = ?",
    )
    .bind(&input.title)
    .bind(&input.subtitle)
    .bind(serde_json::to_string(&input.authors).unwrap_or_else(|_| "[]".into()))
    .bind(&input.isbn13)
    .bind(&input.isbn10)
    .bind(&input.publisher)
    .bind(&input.published_date)
    .bind(&input.language)
    .bind(&input.description)
    .bind(input.page_count)
    .bind(&input.page_count_source)
    .bind(&input.series)
    .bind(input.series_index)
    .bind(&input.added_at)
    .bind(now_iso())
    .bind(id)
    .execute(&mut *conn)
    .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    set_genres(conn, id, &input.genres).await?;
    cleanup_genres(conn).await
}
