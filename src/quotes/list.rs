use sqlx::SqlitePool;

use crate::{
    error::{AppError, AppResult},
    util::{clean, new_id, now_iso},
};

use super::*;

#[allow(clippy::too_many_arguments)]
pub async fn list_quotes(
    db: &SqlitePool,
    user_id: i64,
    book_id: Option<&str>,
    favorites_only: bool,
    query: Option<&str>,
    category: Option<&str>,
    min_rating: Option<i64>,
    sort: Option<&str>,
) -> AppResult<Vec<BookQuote>> {
    let vis = crate::visibility::accessible("b", user_id);
    let order_by = match sort.map(str::trim).unwrap_or("") {
        "rating" => "(q.rating IS NULL) ASC, q.rating DESC, q.is_favorite DESC, q.created_at DESC",
        "category" => "(q.category IS NULL OR TRIM(q.category) = '') ASC, LOWER(q.category) ASC, q.created_at DESC",
        "book" => "LOWER(b.title) ASC, q.created_at DESC",
        "newest" => "q.created_at DESC, q.is_favorite DESC",
        _ => "q.is_favorite DESC, q.created_at DESC",
    };

    let cat_trim = category.map(str::trim).filter(|s| !s.is_empty());
    let (cat_none, cat_exact) = match cat_trim {
        Some("__none__") => (1i64, None),
        Some(c) => (0i64, Some(c.to_lowercase())),
        None => (0i64, None),
    };
    let min_r = min_rating.filter(|&r| r >= 1);

    let sql = format!(
        r#"
        SELECT q.id, q.book_id, b.title AS book_title, b.authors AS book_authors,
               b.has_cover, b.cover_version,
               q.quote_text, q.page_ref, q.note, q.is_favorite, q.is_shared,
               q.category, q.rating, q.source, q.created_at,
               q.file_id, q.chapter_idx, q.color
        FROM book_quotes q
        JOIN books b ON b.id = q.book_id
        WHERE q.user_id = ?
          AND {vis}
          AND (? IS NULL OR q.book_id = ?)
          AND (? = 0 OR q.is_favorite = 1)
          AND (? = 0 OR q.category IS NULL OR TRIM(q.category) = '')
          AND (? IS NULL OR LOWER(TRIM(q.category)) = ?)
          AND (? IS NULL OR (q.rating IS NOT NULL AND q.rating >= ?))
        ORDER BY {order_by}
        "#
    );
    let rows = sqlx::query_as::<_, QuoteRow>(sqlx::AssertSqlSafe(sql.as_str()))
        .bind(user_id)
        .bind(book_id)
        .bind(book_id)
        .bind(if favorites_only { 1 } else { 0 })
        .bind(cat_none)
        .bind(&cat_exact)
        .bind(&cat_exact)
        .bind(min_r)
        .bind(min_r)
        .fetch_all(db)
        .await?;

    let mut out: Vec<BookQuote> = rows.into_iter().map(BookQuote::from).collect();
    if let Some(q) = query.and_then(|s| {
        let t = s.trim().to_lowercase();
        if t.is_empty() { None } else { Some(t) }
    }) {
        out.retain(|item| {
            item.quote_text.to_lowercase().contains(&q)
                || item.book_title.to_lowercase().contains(&q)
                || item.book_authors.iter().any(|a| a.to_lowercase().contains(&q))
                || item.note.as_deref().unwrap_or("").to_lowercase().contains(&q)
                || item.category.as_deref().unwrap_or("").to_lowercase().contains(&q)
        });
    }
    Ok(out)
}

pub async fn list_quote_categories(db: &SqlitePool, user_id: i64) -> AppResult<Vec<String>> {
    let vis = crate::visibility::accessible("b", user_id);
    let sql = format!(
        r#"
        SELECT DISTINCT TRIM(q.category) AS cat
        FROM book_quotes q
        JOIN books b ON b.id = q.book_id
        WHERE q.user_id = ?
          AND {vis}
          AND q.category IS NOT NULL
          AND TRIM(q.category) != ''
        ORDER BY LOWER(TRIM(q.category)) ASC
        "#
    );
    let rows: Vec<String> = sqlx::query_scalar(sqlx::AssertSqlSafe(sql.as_str())).bind(user_id).fetch_all(db).await?;
    Ok(rows)
}

pub async fn list_for_book(db: &SqlitePool, user_id: i64, book_id: &str) -> AppResult<Vec<BookQuote>> {
    list_quotes(db, user_id, Some(book_id), false, None, None, None, None).await
}

pub async fn create_quote(
    db: &SqlitePool,
    user_id: i64,
    book_id: &str,
    input: QuoteInput,
) -> AppResult<BookQuote> {
    crate::visibility::ensure_accessible(db, user_id, book_id).await?;

    let text = input.quote_text.trim().to_string();
    if text.is_empty() {
        return Err(AppError::bad("Bitte gib einen Zitattext ein."));
    }
    if text.chars().count() > 4000 {
        return Err(AppError::bad("Das Zitat darf höchstens 4000 Zeichen lang sein."));
    }
    let page_ref = clean(input.page_ref).map(|s| s.chars().take(64).collect::<String>());
    let note = clean(input.note).map(|s| s.chars().take(1500).collect::<String>());
    let category = normalize_category(input.category);
    let rating = validate_rating(input.rating)?;
    let id = new_id();
    let now = now_iso();

    sqlx::query(
        "INSERT INTO book_quotes (id, user_id, book_id, quote_text, page_ref, note, is_favorite, is_shared, category, rating, source, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'manual', ?)",
    )
    .bind(&id)
    .bind(user_id)
    .bind(book_id)
    .bind(&text)
    .bind(&page_ref)
    .bind(&note)
    .bind(input.is_favorite)
    .bind(input.is_shared)
    .bind(&category)
    .bind(rating)
    .bind(&now)
    .execute(db)
    .await?;

    get_quote(db, user_id, &id).await
}

pub async fn get_quote(db: &SqlitePool, user_id: i64, quote_id: &str) -> AppResult<BookQuote> {
    let vis = crate::visibility::accessible("b", user_id);
    let sql = format!(
        r#"
        SELECT q.id, q.book_id, b.title AS book_title, b.authors AS book_authors,
               b.has_cover, b.cover_version,
               q.quote_text, q.page_ref, q.note, q.is_favorite, q.is_shared,
               q.category, q.rating, q.source, q.created_at,
               q.file_id, q.chapter_idx, q.color
        FROM book_quotes q
        JOIN books b ON b.id = q.book_id
        WHERE q.user_id = ? AND q.id = ? AND {vis}
        "#
    );
    let row = sqlx::query_as::<_, QuoteRow>(sqlx::AssertSqlSafe(sql.as_str()))
        .bind(user_id)
        .bind(quote_id)
        .fetch_optional(db)
        .await?
        .ok_or(AppError::NotFound)?;
    Ok(BookQuote::from(row))
}

pub async fn update_quote(
    db: &SqlitePool,
    user_id: i64,
    quote_id: &str,
    patch: QuotePatch,
) -> AppResult<BookQuote> {
    let cur = get_quote(db, user_id, quote_id).await?;
    let next_text = match patch.quote_text {
        Some(t) => {
            let trimmed = t.trim().to_string();
            if trimmed.is_empty() {
                return Err(AppError::bad("Der Zitattext darf nicht leer sein."));
            }
            if trimmed.chars().count() > 4000 {
                return Err(AppError::bad("Das Zitat darf höchstens 4000 Zeichen lang sein."));
            }
            trimmed
        }
        None => cur.quote_text,
    };
    let next_page = match patch.page_ref {
        Some(p) => clean(Some(p)).map(|s| s.chars().take(64).collect::<String>()),
        None => cur.page_ref,
    };
    let next_note = match patch.note {
        Some(n) => clean(Some(n)).map(|s| s.chars().take(1500).collect::<String>()),
        None => cur.note,
    };
    let next_fav = patch.is_favorite.unwrap_or(cur.is_favorite);
    let next_shared = patch.is_shared.unwrap_or(cur.is_shared);
    let next_category = match patch.category {
        Some(c) => normalize_category(Some(c)),
        None => cur.category,
    };
    let next_rating = match patch.rating {
        Some(r) => validate_rating(r)?,
        None => cur.rating,
    };
    let next_color = match patch.color {
        Some(c) => validate_color(c)?,
        None => cur.color,
    };

    sqlx::query(
        "UPDATE book_quotes
         SET quote_text = ?, page_ref = ?, note = ?, is_favorite = ?, is_shared = ?, category = ?, rating = ?, color = ?
         WHERE id = ? AND user_id = ?",
    )
    .bind(&next_text)
    .bind(&next_page)
    .bind(&next_note)
    .bind(next_fav)
    .bind(next_shared)
    .bind(&next_category)
    .bind(next_rating)
    .bind(&next_color)
    .bind(quote_id)
    .bind(user_id)
    .execute(db)
    .await?;

    get_quote(db, user_id, quote_id).await
}

pub async fn delete_quote(db: &SqlitePool, user_id: i64, quote_id: &str) -> AppResult<()> {
    let res = sqlx::query("DELETE FROM book_quotes WHERE id = ? AND user_id = ?")
        .bind(quote_id)
        .bind(user_id)
        .execute(db)
        .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    Ok(())
}
