//! Book quotes, favorite quotes ("Lieblingszitate") and Kindle "My Clippings.txt" importer.

use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};
use sqlx::{FromRow, SqlitePool};

use crate::{
    error::{AppError, AppResult},
    util::{clean, new_id, now_iso},
};

#[derive(Debug, Serialize, Clone)]
pub struct BookQuote {
    pub id: String,
    pub book_id: String,
    pub book_title: String,
    pub book_authors: Vec<String>,
    pub has_cover: bool,
    pub cover_version: i64,
    pub quote_text: String,
    pub page_ref: Option<String>,
    pub note: Option<String>,
    pub is_favorite: bool,
    pub created_at: String,
}

#[derive(FromRow)]
struct QuoteRow {
    id: String,
    book_id: String,
    book_title: String,
    book_authors: String,
    has_cover: bool,
    cover_version: i64,
    quote_text: String,
    page_ref: Option<String>,
    note: Option<String>,
    is_favorite: bool,
    created_at: String,
}

impl From<QuoteRow> for BookQuote {
    fn from(r: QuoteRow) -> Self {
        let authors: Vec<String> = serde_json::from_str(&r.book_authors).unwrap_or_default();
        Self {
            id: r.id,
            book_id: r.book_id,
            book_title: r.book_title,
            book_authors: authors,
            has_cover: r.has_cover,
            cover_version: r.cover_version,
            quote_text: r.quote_text,
            page_ref: r.page_ref,
            note: r.note,
            is_favorite: r.is_favorite,
            created_at: r.created_at,
        }
    }
}

#[derive(Debug, Deserialize)]
pub struct QuoteInput {
    pub quote_text: String,
    #[serde(default)]
    pub page_ref: Option<String>,
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub is_favorite: bool,
}

#[derive(Debug, Deserialize)]
pub struct QuotePatch {
    #[serde(default)]
    pub quote_text: Option<String>,
    #[serde(default)]
    pub page_ref: Option<String>,
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub is_favorite: Option<bool>,
}

#[derive(Debug, Serialize)]
pub struct ClippingsImportReport {
    pub parsed: usize,
    pub imported: usize,
    pub skipped_duplicates: usize,
    pub unmatched_books: Vec<String>,
}

pub async fn list_quotes(
    db: &SqlitePool,
    user_id: i64,
    book_id: Option<&str>,
    favorites_only: bool,
    query: Option<&str>,
) -> AppResult<Vec<BookQuote>> {
    let rows = sqlx::query_as::<_, QuoteRow>(
        r#"
        SELECT q.id, q.book_id, b.title AS book_title, b.authors AS book_authors,
               b.has_cover, b.cover_version,
               q.quote_text, q.page_ref, q.note, q.is_favorite, q.created_at
        FROM book_quotes q
        JOIN books b ON b.id = q.book_id
        WHERE q.user_id = ?
          AND (? IS NULL OR q.book_id = ?)
          AND (? = 0 OR q.is_favorite = 1)
        ORDER BY q.is_favorite DESC, q.created_at DESC
        "#,
    )
    .bind(user_id)
    .bind(book_id)
    .bind(book_id)
    .bind(if favorites_only { 1 } else { 0 })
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
        });
    }
    Ok(out)
}

pub async fn list_for_book(db: &SqlitePool, user_id: i64, book_id: &str) -> AppResult<Vec<BookQuote>> {
    list_quotes(db, user_id, Some(book_id), false, None).await
}

pub async fn create_quote(
    db: &SqlitePool,
    user_id: i64,
    book_id: &str,
    input: QuoteInput,
) -> AppResult<BookQuote> {
    let exists: Option<String> = sqlx::query_scalar("SELECT id FROM books WHERE id = ?")
        .bind(book_id)
        .fetch_optional(db)
        .await?;
    if exists.is_none() {
        return Err(AppError::NotFound);
    }

    let text = input.quote_text.trim().to_string();
    if text.is_empty() {
        return Err(AppError::bad("Bitte gib einen Zitattext ein."));
    }
    if text.chars().count() > 4000 {
        return Err(AppError::bad("Das Zitat darf höchstens 4000 Zeichen lang sein."));
    }
    let page_ref = clean(input.page_ref).map(|s| s.chars().take(64).collect::<String>());
    let note = clean(input.note).map(|s| s.chars().take(1500).collect::<String>());
    let id = new_id();
    let now = now_iso();

    sqlx::query(
        "INSERT INTO book_quotes (id, user_id, book_id, quote_text, page_ref, note, is_favorite, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(user_id)
    .bind(book_id)
    .bind(&text)
    .bind(&page_ref)
    .bind(&note)
    .bind(input.is_favorite)
    .bind(&now)
    .execute(db)
    .await?;

    get_quote(db, user_id, &id).await
}

pub async fn get_quote(db: &SqlitePool, user_id: i64, quote_id: &str) -> AppResult<BookQuote> {
    let row = sqlx::query_as::<_, QuoteRow>(
        r#"
        SELECT q.id, q.book_id, b.title AS book_title, b.authors AS book_authors,
               b.has_cover, b.cover_version,
               q.quote_text, q.page_ref, q.note, q.is_favorite, q.created_at
        FROM book_quotes q
        JOIN books b ON b.id = q.book_id
        WHERE q.user_id = ? AND q.id = ?
        "#,
    )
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

    sqlx::query(
        "UPDATE book_quotes SET quote_text = ?, page_ref = ?, note = ?, is_favorite = ?
         WHERE id = ? AND user_id = ?",
    )
    .bind(&next_text)
    .bind(&next_page)
    .bind(&next_note)
    .bind(next_fav)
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

#[derive(Debug, Clone)]
pub struct ParsedClipping {
    pub book_title: String,
    pub page_ref: Option<String>,
    pub quote_text: String,
}

fn norm_match_key(s: &str) -> String {
    s.to_lowercase()
        .chars()
        .map(|c| if c.is_alphanumeric() { c } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// Parses Kindle `My Clippings.txt` (German and English formats).
pub fn parse_kindle_clippings(raw: &str) -> Vec<ParsedClipping> {
    let cleaned = raw.trim_start_matches('\u{feff}').replace("\r\n", "\n");
    let mut out = Vec::new();
    for block in cleaned.split("==========") {
        let lines: Vec<&str> = block.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
        if lines.len() < 3 {
            continue;
        }
        let header = lines[0].trim_start_matches('\u{feff}').trim();
        let meta = lines[1];
        let body = lines[2..].join("\n").trim().to_string();
        if body.is_empty() {
            continue;
        }
        // Skip empty bookmark lines (bookmarks usually have no body anyway).
        let meta_lower = meta.to_lowercase();
        if meta_lower.contains("lesezeichen") || meta_lower.contains("bookmark") {
            continue;
        }

        // Strip trailing " (Author Name)" from Kindle title line.
        let title_only = match header.rfind(" (") {
            Some(pos) if header.ends_with(')') && pos > 2 => header[..pos].trim(),
            _ => header,
        };
        if title_only.is_empty() {
            continue;
        }

        let page_ref = extract_clipping_location(meta);
        out.push(ParsedClipping {
            book_title: title_only.to_string(),
            page_ref,
            quote_text: body,
        });
    }
    out
}

fn extract_clipping_location(meta: &str) -> Option<String> {
    let mut parts = Vec::new();
    for seg in meta.split('|') {
        let s = seg.trim();
        let lower = s.to_lowercase();
        if let Some(pos) = lower.find("seite ") {
            let val = s[pos + 6..].split_whitespace().next().unwrap_or("").trim_end_matches(',');
            if !val.is_empty() {
                parts.push(format!("S. {val}"));
            }
        } else if let Some(pos) = lower.find("page ") {
            let val = s[pos + 5..].split_whitespace().next().unwrap_or("").trim_end_matches(',');
            if !val.is_empty() {
                parts.push(format!("S. {val}"));
            }
        } else if let Some(pos) = lower.find("position ") {
            let val = s[pos + 9..].split_whitespace().next().unwrap_or("").trim_end_matches(',');
            if !val.is_empty() && parts.is_empty() {
                parts.push(format!("Pos. {val}"));
            }
        } else if let Some(pos) = lower.find("location ") {
            let val = s[pos + 9..].split_whitespace().next().unwrap_or("").trim_end_matches(',');
            if !val.is_empty() && parts.is_empty() {
                parts.push(format!("Pos. {val}"));
            }
        }
    }
    if parts.is_empty() { None } else { Some(parts.join(", ")) }
}

pub async fn import_kindle_clippings(
    db: &SqlitePool,
    user_id: i64,
    raw: &str,
) -> AppResult<ClippingsImportReport> {
    let clips = parse_kindle_clippings(raw);
    let parsed = clips.len();

    let all_books: Vec<(String, String)> = sqlx::query_as("SELECT id, title FROM books")
        .fetch_all(db)
        .await?;
    let mut exact_map: HashMap<String, String> = HashMap::new();
    let mut normalized_books: Vec<(String, String)> = Vec::new();
    for (id, title) in all_books {
        let key = norm_match_key(&title);
        if !key.is_empty() {
            exact_map.entry(key.clone()).or_insert_with(|| id.clone());
            normalized_books.push((key, id));
        }
    }

    let existing_quotes: Vec<(String, String)> = sqlx::query_as(
        "SELECT book_id, quote_text FROM book_quotes WHERE user_id = ?",
    )
    .bind(user_id)
    .fetch_all(db)
    .await?;
    let mut seen: HashSet<(String, String)> = existing_quotes
        .into_iter()
        .map(|(bid, txt)| (bid, norm_match_key(&txt)))
        .collect();

    let mut imported = 0usize;
    let mut skipped_duplicates = 0usize;
    let mut unmatched_set: HashSet<String> = HashSet::new();

    for clip in clips {
        let ckey = norm_match_key(&clip.book_title);
        let matched_book_id = exact_map.get(&ckey).cloned().or_else(|| {
            if ckey.len() < 4 {
                return None;
            }
            normalized_books
                .iter()
                .find(|(bkey, _)| bkey.len() >= 4 && (bkey.contains(&ckey) || ckey.contains(bkey.as_str())))
                .map(|(_, id)| id.clone())
        });

        let Some(book_id) = matched_book_id else {
            unmatched_set.insert(clip.book_title);
            continue;
        };

        let qkey = (book_id.clone(), norm_match_key(&clip.quote_text));
        if seen.contains(&qkey) {
            skipped_duplicates += 1;
            continue;
        }
        seen.insert(qkey);

        let id = new_id();
        let now = now_iso();
        sqlx::query(
            "INSERT INTO book_quotes (id, user_id, book_id, quote_text, page_ref, note, is_favorite, created_at)
             VALUES (?, ?, ?, ?, ?, NULL, 0, ?)",
        )
        .bind(&id)
        .bind(user_id)
        .bind(&book_id)
        .bind(&clip.quote_text)
        .bind(&clip.page_ref)
        .bind(&now)
        .execute(db)
        .await?;
        imported += 1;
    }

    let mut unmatched_books: Vec<String> = unmatched_set.into_iter().collect();
    unmatched_books.sort();

    Ok(ClippingsImportReport {
        parsed,
        imported,
        skipped_duplicates,
        unmatched_books,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_german_and_english_kindle_clippings() {
        let sample = "\u{feff}Der Zauberberg (Thomas Mann)\r\n- Ihre Markierung auf Seite 42 | Position 610-615 | Hinzugefügt am Montag\r\n\r\nDie Zeit hat in Wirklichkeit keine Einschnitte.\r\n==========\r\nDune (Frank Herbert)\r\n- Your Highlight on page 19 | Location 210-212 | Added on Tuesday\r\n\r\nFear is the mind-killer.\r\n==========\r\n";
        let clips = parse_kindle_clippings(sample);
        assert_eq!(clips.len(), 2);
        assert_eq!(clips[0].book_title, "Der Zauberberg");
        assert_eq!(clips[0].page_ref.as_deref(), Some("S. 42"));
        assert!(clips[0].quote_text.contains("Einschnitte"));
        assert_eq!(clips[1].book_title, "Dune");
        assert_eq!(clips[1].page_ref.as_deref(), Some("S. 19"));
        assert_eq!(clips[1].quote_text, "Fear is the mind-killer.");
    }
}
