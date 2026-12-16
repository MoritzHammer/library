//! Book quotes, favorite quotes ("Lieblingszitate") and Kindle "My Clippings.txt" importer.

use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Deserializer, Serialize};
use sqlx::{FromRow, SqlitePool};

use crate::{
    error::{AppError, AppResult},
    util::{clean, new_id, now_iso},
};

fn deserialize_opt_opt<'de, D, T>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    Ok(Some(Option::deserialize(deserializer)?))
}

fn deserialize_opt_string_or_num<'de, D>(deserializer: D) -> Result<Option<String>, D::Error>
where
    D: Deserializer<'de>,
{
    let val: Option<serde_json::Value> = Option::deserialize(deserializer)?;
    Ok(match val {
        None | Some(serde_json::Value::Null) => None,
        Some(serde_json::Value::String(s)) => {
            let t = s.trim();
            if t.is_empty() { None } else { Some(t.to_string()) }
        }
        Some(serde_json::Value::Number(n)) => Some(n.to_string()),
        Some(other) => Some(other.to_string()),
    })
}

pub fn normalize_category(raw: Option<String>) -> Option<String> {
    let s = raw?;
    let collapsed = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.is_empty() {
        None
    } else {
        Some(collapsed.chars().take(48).collect())
    }
}

pub const HIGHLIGHT_COLORS: &[&str] = &["yellow", "green", "blue", "pink"];

pub fn validate_color(raw: Option<String>) -> AppResult<Option<String>> {
    match raw.map(|c| c.trim().to_string()).filter(|c| !c.is_empty()) {
        None => Ok(None),
        Some(c) if HIGHLIGHT_COLORS.contains(&c.as_str()) => Ok(Some(c)),
        Some(_) => Err(AppError::bad("Diese Farbe gibt es nicht.")),
    }
}

pub fn validate_rating(raw: Option<i64>) -> AppResult<Option<i64>> {
    match raw {
        None => Ok(None),
        Some(r) if (1..=10).contains(&r) => Ok(Some(r)),
        Some(_) => Err(AppError::bad("Die Bewertung muss zwischen 1 und 10 liegen.")),
    }
}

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
    pub is_shared: bool,
    pub category: Option<String>,
    pub rating: Option<i64>,
    pub source: Option<String>,
    pub created_at: String,
    /// Reader-Markierungen: Datei, Kapitel und Farbe (sonst `None`).
    pub file_id: Option<String>,
    pub chapter_idx: Option<i64>,
    pub color: Option<String>,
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
    is_shared: bool,
    category: Option<String>,
    rating: Option<i64>,
    source: Option<String>,
    created_at: String,
    file_id: Option<String>,
    chapter_idx: Option<i64>,
    color: Option<String>,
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
            is_shared: r.is_shared,
            category: r.category,
            rating: r.rating,
            source: r.source,
            created_at: r.created_at,
            file_id: r.file_id,
            chapter_idx: r.chapter_idx,
            color: r.color,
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
    #[serde(default)]
    pub is_shared: bool,
    #[serde(default)]
    pub category: Option<String>,
    #[serde(default)]
    pub rating: Option<i64>,
}

#[derive(Debug, Default, Deserialize)]
pub struct QuotePatch {
    #[serde(default)]
    pub quote_text: Option<String>,
    #[serde(default)]
    pub page_ref: Option<String>,
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub is_favorite: Option<bool>,
    #[serde(default)]
    pub is_shared: Option<bool>,
    #[serde(default)]
    pub category: Option<String>,
    #[serde(default, deserialize_with = "deserialize_opt_opt")]
    pub rating: Option<Option<i64>>,
    #[serde(default, deserialize_with = "deserialize_opt_opt")]
    pub color: Option<Option<String>>,
}

#[derive(Debug, Serialize)]
pub struct ClippingsImportReport {
    pub parsed: usize,
    pub imported: usize,
    pub skipped_duplicates: usize,
    /// Neu angelegte Bücher (nur mit `create_missing`).
    pub created_books: usize,
    pub unmatched_books: Vec<String>,
}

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
    let rows = sqlx::query_as::<_, QuoteRow>(&sql)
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
    let rows: Vec<String> = sqlx::query_scalar(&sql).bind(user_id).fetch_all(db).await?;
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
    let row = sqlx::query_as::<_, QuoteRow>(&sql)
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

/// Eingabe für eine Markierung im Web-Reader. Position: Datei, Kapitel, Auswahltext und Kontext.
#[derive(Debug, Deserialize)]
pub struct ReaderHighlightInput {
    pub file_id: String,
    pub chapter_idx: i64,
    #[serde(default)]
    pub text: String,
    /// Ungefähre Startposition aus dem Client (Zeichen im normalisierten Kapiteltext).
    #[serde(default)]
    pub offset: Option<i64>,
    #[serde(default)]
    pub before: Option<String>,
    #[serde(default)]
    pub after: Option<String>,
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub category: Option<String>,
    /// Auswahl als Bereich im normalisierten Kapiteltext (Zeichen). Hat Vorrang vor `text`.
    #[serde(default)]
    pub range_start: Option<i64>,
    #[serde(default)]
    pub range_end: Option<i64>,
}

const ANCHOR_CONTEXT_CHARS: usize = 40;

fn tail_chars(s: &[char], n: usize) -> String {
    s[s.len().saturating_sub(n)..].iter().collect()
}

fn head_chars(s: &[char], n: usize) -> String {
    s[..s.len().min(n)].iter().collect()
}

/// Legt eine Markierung an oder ordnet sie einem vorhandenen gleichen Text zu (Dubletten mit
/// KOReader-/Kindle-Importen). Vorhandene Notiz, Farbe und Bewertung bleiben erhalten.
/// `chapter` ist der normalisierte Kapiteltext (`reader::analyze_chapter`).
pub async fn create_reader_highlight(
    db: &SqlitePool,
    user_id: i64,
    book_id: &str,
    input: ReaderHighlightInput,
    chapter: &[char],
) -> AppResult<(BookQuote, bool)> {
    crate::visibility::ensure_accessible(db, user_id, book_id).await?;
    let file_ok: Option<i64> = sqlx::query_scalar(
        "SELECT 1 FROM book_files WHERE id = ? AND book_id = ? AND format = 'epub'",
    )
    .bind(&input.file_id)
    .bind(book_id)
    .fetch_optional(db)
    .await?;
    if file_ok.is_none() {
        return Err(AppError::NotFound);
    }
    if input.chapter_idx < 0 {
        return Err(AppError::bad("Ungültiges Kapitel."));
    }

    let (quote, before, after, pos) = match (input.range_start, input.range_end) {
        (Some(s), Some(e)) => {
            // Auswahl als Bereich: Der Text kommt aus dem Kapitel, nicht vom Client.
            let (s, e) = (usize::try_from(s).unwrap_or(usize::MAX), usize::try_from(e).unwrap_or(0));
            if s >= e || e > chapter.len() {
                return Err(AppError::bad("Die Auswahl ist ungültig. Bitte wähle den Text erneut."));
            }
            let quote = crate::reader::normalize_match_text(&chapter[s..e].iter().collect::<String>());
            let before: String = chapter[s.saturating_sub(ANCHOR_CONTEXT_CHARS)..s].iter().collect();
            let after: String = chapter[e..(e + ANCHOR_CONTEXT_CHARS).min(chapter.len())].iter().collect();
            (quote, before, after, s)
        }
        _ => {
            let quote = crate::reader::normalize_match_text(&input.text);
            let before = crate::reader::normalize_match_text(input.before.as_deref().unwrap_or(""));
            let after = crate::reader::normalize_match_text(input.after.as_deref().unwrap_or(""));
            let before = tail_chars(&before, ANCHOR_CONTEXT_CHARS);
            let after = head_chars(&after, ANCHOR_CONTEXT_CHARS);
            let before_chars: Vec<char> = before.chars().collect();
            let after_chars: Vec<char> = after.chars().collect();
            let offset = input.offset.unwrap_or(0).max(0) as usize;
            let pos = crate::reader::resolve_quote_position(chapter, &quote, offset, &before_chars, &after_chars)
                .ok_or_else(|| AppError::bad("Die Auswahl ließ sich im Kapitel nicht eindeutig finden. Bitte wähle den Text erneut."))?;
            (quote, before, after, pos)
        }
    };
    if quote.is_empty() {
        return Err(AppError::bad("Bitte wähle einen Text aus."));
    }
    if quote.len() > 4000 {
        return Err(AppError::bad("Die Markierung darf höchstens 4000 Zeichen lang sein."));
    }

    let text: String = quote.iter().collect();
    let key = norm_match_key(&text);
    let existing: Vec<(String, String, Option<String>, Option<String>)> = sqlx::query_as(
        "SELECT id, quote_text, note, file_id FROM book_quotes WHERE user_id = ? AND book_id = ?",
    )
    .bind(user_id)
    .bind(book_id)
    .fetch_all(db)
    .await?;
    if let Some((eid, _, cur_note, cur_file)) = existing.into_iter().find(|(_, t, _, _)| norm_match_key(t) == key) {
        if cur_file.is_none() {
            sqlx::query(
                "UPDATE book_quotes SET file_id = ?, chapter_idx = ?, char_offset = ?, anchor_before = ?, anchor_after = ?
                 WHERE id = ? AND user_id = ?",
            )
            .bind(&input.file_id)
            .bind(input.chapter_idx)
            .bind(pos as i64)
            .bind(&before)
            .bind(&after)
            .bind(&eid)
            .bind(user_id)
            .execute(db)
            .await?;
        }
        if cur_note.is_none() {
            if let Some(note) = clean(input.note.clone()).map(|s| s.chars().take(1500).collect::<String>()) {
                sqlx::query("UPDATE book_quotes SET note = ? WHERE id = ? AND user_id = ?")
                    .bind(&note)
                    .bind(&eid)
                    .bind(user_id)
                    .execute(db)
                    .await?;
            }
        }
        return Ok((get_quote(db, user_id, &eid).await?, false));
    }

    let color = validate_color(input.color.clone())?.unwrap_or_else(|| "yellow".to_string());
    let note = clean(input.note).map(|s| s.chars().take(1500).collect::<String>());
    let category = normalize_category(input.category);
    let id = new_id();
    let now = now_iso();
    let text_stored: String = text.chars().take(4000).collect();
    sqlx::query(
        "INSERT INTO book_quotes (id, user_id, book_id, quote_text, page_ref, note, is_favorite, is_shared, category, rating, source, created_at,
                                  file_id, chapter_idx, char_offset, anchor_before, anchor_after, color)
         VALUES (?, ?, ?, ?, NULL, ?, 0, 0, ?, NULL, 'reader', ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(user_id)
    .bind(book_id)
    .bind(&text_stored)
    .bind(&note)
    .bind(&category)
    .bind(&now)
    .bind(&input.file_id)
    .bind(input.chapter_idx)
    .bind(pos as i64)
    .bind(&before)
    .bind(&after)
    .bind(&color)
    .execute(db)
    .await?;
    Ok((get_quote(db, user_id, &id).await?, true))
}

/// Markierungen eines Kapitels mit aufgelöster Position. Nicht gefundene Stellen fehlen hier.
pub async fn reader_mark_ranges(
    db: &SqlitePool,
    user_id: i64,
    book_id: &str,
    file_id: &str,
    chapter_idx: i64,
    chapter: &[char],
) -> AppResult<Vec<crate::reader::MarkRange>> {
    let items = reader_anchor_rows(db, user_id, book_id, file_id, Some(chapter_idx)).await?;
    let mut out = Vec::new();
    for it in items {
        let quote = crate::reader::normalize_match_text(&it.quote_text);
        let (b, a): (Vec<char>, Vec<char>) = (
            it.before.unwrap_or_default().chars().collect(),
            it.after.unwrap_or_default().chars().collect(),
        );
        let off = it.offset.unwrap_or(0).max(0) as usize;
        if let Some(start) = crate::reader::resolve_quote_position(chapter, &quote, off, &b, &a) {
            out.push(crate::reader::MarkRange {
                id: it.id,
                color: it.color.unwrap_or_else(|| "yellow".to_string()),
                start,
                end: start + quote.len(),
            });
        }
    }
    Ok(out)
}

pub struct ReaderAnchorRow {
    pub id: String,
    pub chapter_idx: i64,
    pub quote_text: String,
    pub note: Option<String>,
    pub color: Option<String>,
    pub offset: Option<i64>,
    pub before: Option<String>,
    pub after: Option<String>,
}

async fn reader_anchor_rows(
    db: &SqlitePool,
    user_id: i64,
    book_id: &str,
    file_id: &str,
    chapter_idx: Option<i64>,
) -> AppResult<Vec<ReaderAnchorRow>> {
    let rows: Vec<(String, i64, String, Option<String>, Option<String>, Option<i64>, Option<String>, Option<String>)> =
        sqlx::query_as(
            "SELECT id, chapter_idx, quote_text, note, color, char_offset, anchor_before, anchor_after
             FROM book_quotes
             WHERE user_id = ? AND book_id = ? AND file_id = ? AND chapter_idx IS NOT NULL
               AND (? IS NULL OR chapter_idx = ?)
             ORDER BY chapter_idx, char_offset",
        )
        .bind(user_id)
        .bind(book_id)
        .bind(file_id)
        .bind(chapter_idx)
        .bind(chapter_idx)
        .fetch_all(db)
        .await?;
    Ok(rows
        .into_iter()
        .map(|(id, chapter_idx, quote_text, note, color, offset, before, after)| ReaderAnchorRow {
            id,
            chapter_idx,
            quote_text,
            note,
            color,
            offset,
            before,
            after,
        })
        .collect())
}

/// Alle Reader-Markierungen eines Buchs (eine Datei) mit Zuordnung. Für die Liste im Reader.
pub async fn reader_anchor_list(
    db: &SqlitePool,
    user_id: i64,
    book_id: &str,
    file_id: &str,
) -> AppResult<Vec<ReaderAnchorRow>> {
    crate::visibility::ensure_accessible(db, user_id, book_id).await?;
    reader_anchor_rows(db, user_id, book_id, file_id, None).await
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
    /// Autor aus der Titelzeile `Titel (Autor)`.
    pub author: Option<String>,
    pub page_ref: Option<String>,
    pub quote_text: String,
    /// Eigene Notiz zur Markierung (Kindle speichert sie als separaten Eintrag).
    pub note: Option<String>,
    /// Zeitpunkt der Markierung (UTC, ISO) aus „Hinzugefügt am …“ / „Added on …“.
    pub added_at: Option<String>,
    is_note: bool,
    loc: Option<(u32, u32)>,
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

/// Zerlegt die Kindle-Titelzeile `Titel (Autor)` in Titel und Autor.
fn split_title_author(header: &str) -> (&str, Option<String>) {
    match header.rfind(" (") {
        Some(pos) if header.ends_with(')') && pos > 2 => {
            let author = header[pos + 2..header.len() - 1].trim();
            (header[..pos].trim(), if author.is_empty() { None } else { Some(author.to_string()) })
        }
        _ => (header, None),
    }
}

fn month_from_name(token: &str) -> Option<u32> {
    let lower = token.to_lowercase();
    let prefix: String = lower.trim_end_matches('.').chars().take(3).collect();
    Some(match prefix.as_str() {
        "jan" => 1,
        "feb" => 2,
        "mär" | "mar" | "mrz" => 3,
        "apr" => 4,
        "mai" | "may" => 5,
        "jun" => 6,
        "jul" => 7,
        "aug" => 8,
        "sep" => 9,
        "okt" | "oct" => 10,
        "nov" => 11,
        "dez" | "dec" => 12,
        _ => return None,
    })
}

/// Liest „Hinzugefügt am Montag, 3. März 2025 14:02:11“ bzw. „Added on Monday, March 3, 2025 2:02:11 PM“.
fn parse_clipping_date(meta: &str) -> Option<String> {
    let lower = meta.to_lowercase();
    let start = ["hinzugefügt am", "added on"]
        .iter()
        .filter_map(|m| lower.find(m).map(|p| p + m.len()))
        .min()?;
    // Auf das Original-Slice zugreifen, damit Umlaute die Byte-Position nicht verschieben.
    let tail: String = meta.chars().skip(lower[..start].chars().count()).collect();
    let cleaned = tail.replace([',', '.'], " ");
    let tokens: Vec<&str> = cleaned.split_whitespace().collect();

    let month = tokens.iter().find_map(|t| month_from_name(t))?;
    let year = tokens.iter().find_map(|t| (t.len() == 4).then(|| t.parse::<i32>().ok()).flatten())?;
    let day = tokens
        .iter()
        .find_map(|t| (t.len() <= 2).then(|| t.parse::<u32>().ok()).flatten().filter(|d| (1..=31).contains(d)))?;
    let (mut h, mi, sec) = tokens.iter().find(|t| t.contains(':')).and_then(|t| {
        let mut it = t.split(':').map(|p| p.parse::<u32>().ok());
        Some((it.next()??, it.next()??, it.next().flatten().unwrap_or(0)))
    })?;
    let upper = tokens.iter().map(|t| t.to_uppercase()).collect::<Vec<_>>();
    if upper.iter().any(|t| t == "PM") && h < 12 {
        h += 12;
    } else if upper.iter().any(|t| t == "AM") && h == 12 {
        h = 0;
    }
    if h > 23 || mi > 59 || sec > 59 {
        return None;
    }
    Some(format!("{year:04}-{month:02}-{day:02}T{h:02}:{mi:02}:{sec:02}Z"))
}

/// Position bzw. Positionsbereich („Position 610-615“ / „Location 210-212“).
fn extract_location_range(meta: &str) -> Option<(u32, u32)> {
    for seg in meta.split('|') {
        let lower = seg.trim().to_lowercase();
        for key in ["position ", "location "] {
            if let Some(pos) = lower.find(key) {
                let val = lower[pos + key.len()..].split_whitespace().next().unwrap_or("");
                let mut nums = val.trim_end_matches(',').split(['-', '–']).map(|p| p.trim().parse::<u32>().ok());
                if let Some(Some(a)) = nums.next() {
                    let b = nums.next().flatten().unwrap_or(a);
                    return Some((a.min(b), a.max(b)));
                }
            }
        }
    }
    None
}

fn overlaps(a: (u32, u32), b: (u32, u32)) -> bool {
    a.0 <= b.1.saturating_add(1) && b.0 <= a.1.saturating_add(1)
}

/// Parses Kindle `My Clippings.txt` (German and English formats).
///
/// - Notizen werden der Markierung an derselben Position zugeordnet.
/// - Erweitert man am Kindle eine Markierung, steht die alte Fassung weiterhin in der Datei;
///   nur die längere bleibt erhalten.
pub fn parse_kindle_clippings(raw: &str) -> Vec<ParsedClipping> {
    let cleaned = raw.trim_start_matches('\u{feff}').replace("\r\n", "\n");
    let mut out: Vec<ParsedClipping> = Vec::new();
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
        let meta_lower = meta.to_lowercase();
        if meta_lower.contains("lesezeichen") || meta_lower.contains("bookmark") {
            continue;
        }
        let (title_only, author) = split_title_author(header);
        if title_only.is_empty() {
            continue;
        }

        let clip = ParsedClipping {
            book_title: title_only.to_string(),
            author,
            page_ref: extract_clipping_location(meta),
            quote_text: body,
            note: None,
            added_at: parse_clipping_date(meta),
            is_note: meta_lower.contains("notiz") || meta_lower.contains("your note"),
            loc: extract_location_range(meta),
        };
        let key = norm_match_key(&clip.book_title);

        if clip.is_note {
            // Notiz an die Markierung am selben Ort hängen (Kindle schreibt sie direkt dahinter).
            let target = clip.loc.and_then(|l| {
                out.iter().rposition(|c| {
                    !c.is_note && norm_match_key(&c.book_title) == key && c.loc.is_some_and(|cl| overlaps(cl, l))
                })
            });
            if let Some(idx) = target {
                let merged = match out[idx].note.take() {
                    Some(prev) => format!("{prev}\n{}", clip.quote_text),
                    None => clip.quote_text.clone(),
                };
                out[idx].note = Some(merged);
                continue;
            }
        } else if let Some(l) = clip.loc {
            // Überarbeitete Markierung: dieselbe Stelle, einer der Texte enthält den anderen.
            let prev = out.iter().rposition(|c| {
                !c.is_note
                    && norm_match_key(&c.book_title) == key
                    && c.loc.is_some_and(|cl| overlaps(cl, l))
                    && {
                        let (a, b) = (norm_match_key(&c.quote_text), norm_match_key(&clip.quote_text));
                        a.contains(&b) || b.contains(&a)
                    }
            });
            if let Some(idx) = prev {
                if clip.quote_text.chars().count() > out[idx].quote_text.chars().count() {
                    let note = out[idx].note.take();
                    out[idx] = ParsedClipping { note, ..clip };
                }
                continue;
            }
        }
        out.push(clip);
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

/// Importiert Markierungen aus `My Clippings.txt` als Zitate.
///
/// `create_missing`: Bücher, die noch nicht in der Bibliothek stehen, werden mit Titel und Autor
/// aus der Datei angelegt (gehören dem importierenden Nutzer). Sonst werden sie nur gemeldet.
pub async fn import_kindle_clippings(
    db: &SqlitePool,
    user_id: i64,
    raw: &str,
    create_missing: bool,
) -> AppResult<ClippingsImportReport> {
    let clips = parse_kindle_clippings(raw);
    let parsed = clips.len();

    let all_books: Vec<(String, String)> = sqlx::query_as("SELECT id, title FROM books WHERE added_by = ?")
        .bind(user_id)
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

    let existing_quotes: Vec<(String, String)> =
        sqlx::query_as("SELECT book_id, quote_text FROM book_quotes WHERE user_id = ?")
            .bind(user_id)
            .fetch_all(db)
            .await?;
    let mut seen: HashSet<(String, String)> = existing_quotes
        .into_iter()
        .map(|(bid, txt)| (bid, norm_match_key(&txt)))
        .collect();

    let mut imported = 0usize;
    let mut skipped_duplicates = 0usize;
    let mut created_books = 0usize;
    let mut unmatched_set: HashSet<String> = HashSet::new();

    let mut tx = db.begin().await?;
    for clip in clips {
        let ckey = norm_match_key(&clip.book_title);
        let mut matched_book_id = exact_map.get(&ckey).cloned().or_else(|| {
            if ckey.len() < 4 {
                return None;
            }
            normalized_books
                .iter()
                .find(|(bkey, _)| bkey.len() >= 4 && (bkey.contains(&ckey) || ckey.contains(bkey.as_str())))
                .map(|(_, id)| id.clone())
        });

        if matched_book_id.is_none() && create_missing && !ckey.is_empty() {
            let input = crate::books::BookInput {
                title: clip.book_title.clone(),
                authors: clip.author.iter().cloned().collect(),
                ..Default::default()
            }
            .normalized()?;
            let new_id = crate::books::insert(&mut tx, &input, user_id).await?;
            exact_map.insert(ckey.clone(), new_id.clone());
            normalized_books.push((ckey.clone(), new_id.clone()));
            created_books += 1;
            matched_book_id = Some(new_id);
        }

        let Some(book_id) = matched_book_id else {
            unmatched_set.insert(clip.book_title);
            continue;
        };

        let text: String = clip.quote_text.chars().take(4000).collect();
        let qkey = (book_id.clone(), norm_match_key(&text));
        if seen.contains(&qkey) {
            skipped_duplicates += 1;
            continue;
        }
        seen.insert(qkey);

        let note: Option<String> = clip.note.as_ref().map(|n| n.chars().take(1500).collect());
        sqlx::query(
            "INSERT INTO book_quotes (id, user_id, book_id, quote_text, page_ref, note, is_favorite, source, created_at)
             VALUES (?, ?, ?, ?, ?, ?, 0, 'kindle', ?)",
        )
        .bind(new_id())
        .bind(user_id)
        .bind(&book_id)
        .bind(&text)
        .bind(&clip.page_ref)
        .bind(&note)
        .bind(clip.added_at.clone().unwrap_or_else(now_iso))
        .execute(&mut *tx)
        .await?;
        imported += 1;
    }
    tx.commit().await?;

    let mut unmatched_books: Vec<String> = unmatched_set.into_iter().collect();
    unmatched_books.sort();

    Ok(ClippingsImportReport { parsed, imported, skipped_duplicates, created_books, unmatched_books })
}

// ─── KOREADER HIGHLIGHT SYNC & FILE IMPORT (.json / .lua) ───

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
pub struct KoreaderHighlightInput {
    pub text: String,
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub chapter: Option<String>,
    #[serde(default, deserialize_with = "deserialize_opt_string_or_num")]
    pub page: Option<String>,
    #[serde(default)]
    pub pos0: Option<String>,
    #[serde(default, deserialize_with = "deserialize_opt_string_or_num")]
    pub datetime: Option<String>,
    #[serde(default)]
    pub external_id: Option<String>,
    #[serde(default)]
    pub category: Option<String>,
    #[serde(default)]
    pub rating: Option<i64>,
}

#[derive(Debug, Serialize)]
pub struct KoreaderHighlightsReport {
    pub ok: bool,
    pub book_id: Option<String>,
    pub imported: usize,
    pub updated: usize,
    pub skipped: usize,
    pub unmatched: bool,
}

fn format_koreader_page_ref(chapter: Option<&str>, page: Option<&str>) -> Option<String> {
    let ch = chapter.map(str::trim).filter(|s| !s.is_empty());
    let pg = page.map(str::trim).filter(|s| !s.is_empty()).map(|p| {
        let low = p.to_lowercase();
        if low.starts_with("s.") || low.starts_with("p.") || low.starts_with("pos.") {
            p.to_string()
        } else {
            format!("S. {p}")
        }
    });
    let combined = match (ch, pg) {
        (Some(c), Some(p)) => format!("{c} · {p}"),
        (Some(c), None) => c.to_string(),
        (None, Some(p)) => p,
        (None, None) => return None,
    };
    Some(combined.chars().take(64).collect())
}

fn normalize_koreader_datetime(raw: Option<&str>) -> String {
    let Some(s) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return now_iso();
    };
    if let Ok(ts) = s.parse::<i64>() {
        if let Some(dt) = chrono::DateTime::from_timestamp(ts, 0) {
            return dt.to_rfc3339();
        }
    }
    if s.len() == 19 && s.as_bytes().get(10) == Some(&b' ') {
        return format!("{}T{}Z", &s[..10], &s[11..]);
    }
    if s.contains('T') {
        return s.to_string();
    }
    now_iso()
}

fn split_authors_str(raw: Option<&str>) -> Vec<String> {
    let Some(s) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Vec::new();
    };
    s.split(['\n', ';'])
        .flat_map(|part| {
            if part.contains(" & ") {
                part.split(" & ").collect::<Vec<_>>()
            } else {
                vec![part]
            }
        })
        .map(str::trim)
        .filter(|a| !a.is_empty())
        .map(ToString::to_string)
        .collect()
}

async fn find_book_for_koreader(
    db: &SqlitePool,
    user_id: i64,
    document: &str,
    title: Option<&str>,
    authors: Option<&str>,
) -> AppResult<Option<String>> {
    let doc = document.trim().to_ascii_lowercase();
    if !doc.is_empty() {
        let by_hash: Option<String> = sqlx::query_scalar(
            "SELECT b.id FROM book_file_hashes h
             JOIN book_files f ON f.id = h.book_file_id
             JOIN books b ON b.id = f.book_id
             WHERE LOWER(h.koreader_hash) = ? AND b.added_by = ?
             LIMIT 1",
        )
        .bind(&doc)
        .bind(user_id)
        .fetch_optional(db)
        .await?;
        if by_hash.is_some() {
            return Ok(by_hash);
        }
    }

    let Some(t) = title.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    let tkey = norm_match_key(t);
    if tkey.is_empty() {
        return Ok(None);
    }
    let akey = authors.map(norm_match_key).filter(|s| !s.is_empty());

    let own_books: Vec<(String, String, String)> =
        sqlx::query_as("SELECT id, title, authors FROM books WHERE added_by = ?")
            .bind(user_id)
            .fetch_all(db)
            .await?;

    let mut exact: Vec<(String, String)> = Vec::new();
    let mut fuzzy: Option<String> = None;
    for (id, btitle, bauthors) in own_books {
        let bkey = norm_match_key(&btitle);
        if bkey == tkey {
            exact.push((id, bauthors));
        } else if fuzzy.is_none()
            && tkey.len() >= 4
            && bkey.len() >= 4
            && (bkey.contains(&tkey) || tkey.contains(&bkey))
        {
            fuzzy = Some(id);
        }
    }

    if !exact.is_empty() {
        if let Some(ref ak) = akey {
            if let Some((id, _)) = exact.iter().find(|(_, ba)| {
                let bak = norm_match_key(ba);
                !bak.is_empty() && (bak.contains(ak) || ak.contains(&bak))
            }) {
                return Ok(Some(id.clone()));
            }
        }
        return Ok(Some(exact[0].0.clone()));
    }

    Ok(fuzzy)
}

pub async fn sync_koreader_highlights(
    db: &SqlitePool,
    user_id: i64,
    document: &str,
    title: Option<&str>,
    authors: Option<&str>,
    highlights: &[KoreaderHighlightInput],
) -> AppResult<KoreaderHighlightsReport> {
    let mut book_id = find_book_for_koreader(db, user_id, document, title, authors).await?;
    if book_id.is_none() {
        if let Some(t) = title.map(str::trim).filter(|s| !s.is_empty()) {
            let input = crate::books::BookInput {
                title: t.to_string(),
                authors: split_authors_str(authors),
                ..Default::default()
            }
            .normalized()?;
            let mut tx = db.begin().await?;
            let created_id = crate::books::insert(&mut tx, &input, user_id).await?;
            tx.commit().await?;
            book_id = Some(created_id);
        } else {
            return Ok(KoreaderHighlightsReport {
                ok: true,
                book_id: None,
                imported: 0,
                updated: 0,
                skipped: highlights.len(),
                unmatched: true,
            });
        }
    }
    let book_id = book_id.unwrap();

    #[derive(FromRow)]
    struct ExistingQuote {
        id: String,
        quote_text: String,
        page_ref: Option<String>,
        note: Option<String>,
        external_id: Option<String>,
    }

    let existing: Vec<ExistingQuote> = sqlx::query_as(
        "SELECT id, quote_text, page_ref, note, external_id
         FROM book_quotes
         WHERE user_id = ? AND book_id = ?",
    )
    .bind(user_id)
    .bind(&book_id)
    .fetch_all(db)
    .await?;

    let mut by_ext: HashMap<String, usize> = HashMap::new();
    let mut by_text: HashMap<String, usize> = HashMap::new();
    let mut records: Vec<(String, String, Option<String>, Option<String>, Option<String>)> =
        Vec::with_capacity(existing.len());
    for row in existing {
        let idx = records.len();
        if let Some(ref ext) = row.external_id {
            if !ext.trim().is_empty() {
                by_ext.insert(ext.trim().to_string(), idx);
            }
        }
        let tk = norm_match_key(&row.quote_text);
        if !tk.is_empty() {
            by_text.entry(tk).or_insert(idx);
        }
        records.push((row.id, row.quote_text, row.page_ref, row.note, row.external_id));
    }

    let mut imported = 0usize;
    let mut updated = 0usize;
    let mut skipped = 0usize;

    let mut tx = db.begin().await?;
    for h in highlights {
        let trimmed = h.text.trim();
        if trimmed.is_empty() {
            skipped += 1;
            continue;
        }
        let text: String = trimmed.chars().take(4000).collect();
        let tkey = norm_match_key(&text);
        let page_ref = format_koreader_page_ref(h.chapter.as_deref(), h.page.as_deref());
        let note = clean(h.note.clone()).map(|s| s.chars().take(1500).collect::<String>());
        let ext_id = clean(h.external_id.clone()).map(|s| s.chars().take(128).collect::<String>());
        let category = normalize_category(h.category.clone());
        let rating = validate_rating(h.rating)?;

        let matched_idx = ext_id
            .as_ref()
            .and_then(|e| by_ext.get(e).copied())
            .or_else(|| by_text.get(&tkey).copied());

        if let Some(idx) = matched_idx {
            let (ref qid, ref cur_text, ref cur_page, ref cur_note, ref cur_ext) = records[idx];
            let next_page = page_ref.clone().or_else(|| cur_page.clone());
            // Eine Notiz aus dem Import ersetzt nur, wenn er eine hat; sonst bleibt die vorhandene
            // (z. B. aus dem Reader) erhalten.
            let next_note = note.clone().or_else(|| cur_note.clone());
            let changed = cur_note != &next_note
                || cur_page != &next_page
                || (cur_ext.is_some() && cur_text != &text);
            if changed {
                sqlx::query(
                    "UPDATE book_quotes
                     SET quote_text = ?, page_ref = ?, note = ?,
                         external_id = COALESCE(external_id, ?),
                         source = COALESCE(source, 'koreader')
                     WHERE id = ? AND user_id = ?",
                )
                .bind(&text)
                .bind(&next_page)
                .bind(&next_note)
                .bind(&ext_id)
                .bind(qid)
                .bind(user_id)
                .execute(&mut *tx)
                .await?;
                records[idx].1 = text;
                records[idx].2 = next_page;
                records[idx].3 = next_note;
                if records[idx].4.is_none() {
                    records[idx].4 = ext_id;
                }
                updated += 1;
            } else {
                skipped += 1;
            }
            continue;
        }

        let qid = new_id();
        let created_at = normalize_koreader_datetime(h.datetime.as_deref());
        sqlx::query(
            "INSERT INTO book_quotes
             (id, user_id, book_id, quote_text, page_ref, note, is_favorite, is_shared, category, rating, source, external_id, created_at)
             VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?, ?, 'koreader', ?, ?)",
        )
        .bind(&qid)
        .bind(user_id)
        .bind(&book_id)
        .bind(&text)
        .bind(&page_ref)
        .bind(&note)
        .bind(&category)
        .bind(rating)
        .bind(&ext_id)
        .bind(&created_at)
        .execute(&mut *tx)
        .await?;

        let idx = records.len();
        if let Some(ref e) = ext_id {
            by_ext.insert(e.clone(), idx);
        }
        if !tkey.is_empty() {
            by_text.entry(tkey).or_insert(idx);
        }
        records.push((qid, text, page_ref, note, ext_id));
        imported += 1;
    }
    tx.commit().await?;

    Ok(KoreaderHighlightsReport {
        ok: true,
        book_id: Some(book_id),
        imported,
        updated,
        skipped,
        unmatched: false,
    })
}

fn json_val_to_opt_str(v: Option<&serde_json::Value>) -> Option<String> {
    match v {
        Some(serde_json::Value::String(s)) => {
            let t = s.trim();
            if t.is_empty() { None } else { Some(t.to_string()) }
        }
        Some(serde_json::Value::Number(n)) => Some(n.to_string()),
        _ => None,
    }
}

fn parse_koreader_json_entry(v: &serde_json::Value) -> Option<KoreaderHighlightInput> {
    let obj = v.as_object()?;
    let text = obj.get("text").and_then(|x| x.as_str())?.trim().to_string();
    if text.is_empty() {
        return None;
    }
    let note = json_val_to_opt_str(obj.get("note"));
    let chapter = json_val_to_opt_str(obj.get("chapter"));
    let page = json_val_to_opt_str(obj.get("page").or_else(|| obj.get("pageno")));
    let pos0 = obj.get("pos0").map(|p| match p {
        serde_json::Value::String(s) => s.clone(),
        other => other.to_string(),
    });
    let datetime = json_val_to_opt_str(obj.get("datetime").or_else(|| obj.get("time")));
    let external_id = json_val_to_opt_str(obj.get("external_id"));
    let category = json_val_to_opt_str(obj.get("category"));
    let rating = obj.get("rating").and_then(|x| x.as_i64());
    Some(KoreaderHighlightInput {
        text,
        note,
        chapter,
        page,
        pos0,
        datetime,
        external_id,
        category,
        rating,
    })
}

fn parse_koreader_json_doc(obj: &serde_json::Map<String, serde_json::Value>) -> (Option<String>, Option<String>, Vec<KoreaderHighlightInput>) {
    let title = json_val_to_opt_str(obj.get("title"));
    let author = json_val_to_opt_str(obj.get("author").or_else(|| obj.get("authors")));
    let list = obj
        .get("entries")
        .or_else(|| obj.get("annotations"))
        .or_else(|| obj.get("highlights"))
        .and_then(|v| v.as_array());
    let items = list
        .map(|arr| arr.iter().filter_map(parse_koreader_json_entry).collect())
        .unwrap_or_default();
    (title, author, items)
}

fn parse_koreader_json_docs(raw: &str) -> AppResult<Vec<(Option<String>, Option<String>, Vec<KoreaderHighlightInput>)>> {
    let cleaned = raw.trim_start_matches('\u{feff}').trim();
    let val: serde_json::Value = serde_json::from_str(cleaned)
        .map_err(|e| AppError::bad(format!("Ungültiges KOReader-JSON: {e}")))?;

    if let Some(arr) = val.as_array() {
        let is_doc_list = arr.iter().any(|item| {
            item.as_object()
                .is_some_and(|o| o.contains_key("entries") || o.contains_key("annotations") || o.contains_key("highlights"))
        });
        if is_doc_list {
            let docs = arr
                .iter()
                .filter_map(|item| item.as_object().map(parse_koreader_json_doc))
                .collect();
            return Ok(docs);
        }
        let items: Vec<KoreaderHighlightInput> = arr.iter().filter_map(parse_koreader_json_entry).collect();
        return Ok(vec![(None, None, items)]);
    }

    if let Some(obj) = val.as_object() {
        if let Some(docs_arr) = obj.get("documents").and_then(|d| d.as_array()) {
            let docs = docs_arr
                .iter()
                .filter_map(|item| item.as_object().map(parse_koreader_json_doc))
                .collect();
            return Ok(docs);
        }
        return Ok(vec![parse_koreader_json_doc(obj)]);
    }

    Err(AppError::bad("Unbekanntes KOReader-JSON-Format."))
}

pub fn parse_koreader_json(raw: &str) -> AppResult<(Option<String>, Option<String>, Vec<KoreaderHighlightInput>)> {
    let docs = parse_koreader_json_docs(raw)?;
    if docs.is_empty() {
        return Ok((None, None, Vec::new()));
    }
    if docs.len() == 1 {
        return Ok(docs.into_iter().next().unwrap());
    }
    let first_title = docs[0].0.clone();
    let first_author = docs[0].1.clone();
    let all: Vec<KoreaderHighlightInput> = docs.into_iter().flat_map(|(_, _, items)| items).collect();
    Ok((first_title, first_author, all))
}

// ─── LIGHTWEIGHT LUA TABLE PARSER FOR KOREADER .sdr/metadata.*.lua ───

#[derive(Debug, Clone)]
enum LuaKey {
    Str(String),
    Num(i64),
}

#[derive(Debug, Clone)]
enum LuaVal {
    Str(String),
    Num(f64),
    Bool(bool),
    Nil,
    Table(Vec<(LuaKey, LuaVal)>),
}

impl LuaVal {
    fn as_str(&self) -> Option<&str> {
        match self {
            LuaVal::Str(s) => Some(s.as_str()),
            _ => None,
        }
    }

    fn as_string_or_num(&self) -> Option<String> {
        match self {
            LuaVal::Str(s) => {
                let t = s.trim();
                if t.is_empty() { None } else { Some(t.to_string()) }
            }
            LuaVal::Num(n) => {
                if (n.fract()).abs() < f64::EPSILON {
                    Some(format!("{}", *n as i64))
                } else {
                    Some(n.to_string())
                }
            }
            _ => None,
        }
    }

    fn as_table(&self) -> Option<&[(LuaKey, LuaVal)]> {
        match self {
            LuaVal::Table(t) => Some(t.as_slice()),
            _ => None,
        }
    }

    fn get(&self, key: &str) -> Option<&LuaVal> {
        self.as_table()?.iter().find_map(|(k, v)| match k {
            LuaKey::Str(s) if s == key => Some(v),
            _ => None,
        })
    }
}

struct LuaParser<'a> {
    bytes: &'a [u8],
    pos: usize,
}

impl<'a> LuaParser<'a> {
    fn new(src: &'a str) -> Self {
        Self { bytes: src.as_bytes(), pos: 0 }
    }

    fn peek(&self) -> Option<u8> {
        self.bytes.get(self.pos).copied()
    }

    fn skip_ws_and_comments(&mut self) {
        loop {
            while let Some(b) = self.peek() {
                if b.is_ascii_whitespace() {
                    self.pos += 1;
                } else {
                    break;
                }
            }
            if self.bytes[self.pos..].starts_with(b"--") {
                self.pos += 2;
                while let Some(b) = self.peek() {
                    self.pos += 1;
                    if b == b'\n' {
                        break;
                    }
                }
            } else {
                break;
            }
        }
    }

    fn parse_string(&mut self) -> Option<String> {
        let quote = self.peek()?;
        if quote == b'"' || quote == b'\'' {
            self.pos += 1;
            let mut buf = Vec::new();
            while let Some(b) = self.peek() {
                self.pos += 1;
                if b == quote {
                    return Some(String::from_utf8_lossy(&buf).into_owned());
                }
                if b == b'\\' {
                    let esc = self.peek()?;
                    self.pos += 1;
                    match esc {
                        b'n' => buf.push(b'\n'),
                        b'r' => buf.push(b'\r'),
                        b't' => buf.push(b'\t'),
                        b'\\' => buf.push(b'\\'),
                        b'"' => buf.push(b'"'),
                        b'\'' => buf.push(b'\''),
                        b'\n' => buf.push(b'\n'),
                        other => buf.push(other),
                    }
                } else {
                    buf.push(b);
                }
            }
            return Some(String::from_utf8_lossy(&buf).into_owned());
        }
        if self.bytes[self.pos..].starts_with(b"[[") {
            self.pos += 2;
            let start = self.pos;
            while self.pos + 1 < self.bytes.len() {
                if &self.bytes[self.pos..self.pos + 2] == b"]]" {
                    let s = String::from_utf8_lossy(&self.bytes[start..self.pos]).into_owned();
                    self.pos += 2;
                    return Some(s);
                }
                self.pos += 1;
            }
        }
        None
    }

    fn parse_ident(&mut self) -> String {
        let start = self.pos;
        while let Some(b) = self.peek() {
            if b.is_ascii_alphanumeric() || b == b'_' {
                self.pos += 1;
            } else {
                break;
            }
        }
        String::from_utf8_lossy(&self.bytes[start..self.pos]).into_owned()
    }

    fn parse_number(&mut self) -> Option<f64> {
        let start = self.pos;
        if self.peek() == Some(b'-') {
            self.pos += 1;
        }
        while let Some(b) = self.peek() {
            if b.is_ascii_digit() || matches!(b, b'.' | b'e' | b'E' | b'+' | b'-') {
                if matches!(b, b'+' | b'-') && self.pos > start {
                    let prev = self.bytes[self.pos - 1];
                    if prev != b'e' && prev != b'E' {
                        break;
                    }
                }
                self.pos += 1;
            } else {
                break;
            }
        }
        let s = std::str::from_utf8(&self.bytes[start..self.pos]).ok()?;
        s.parse::<f64>().ok()
    }

    fn parse_value(&mut self, depth: usize) -> Option<LuaVal> {
        if depth > 24 {
            return None;
        }
        self.skip_ws_and_comments();
        let b = self.peek()?;
        match b {
            b'{' => self.parse_table(depth + 1),
            b'"' | b'\'' => self.parse_string().map(LuaVal::Str),
            b'[' if self.bytes[self.pos..].starts_with(b"[[") => self.parse_string().map(LuaVal::Str),
            b'-' | b'0'..=b'9' => self.parse_number().map(LuaVal::Num),
            _ => {
                let ident = self.parse_ident();
                match ident.as_str() {
                    "true" => Some(LuaVal::Bool(true)),
                    "false" => Some(LuaVal::Bool(false)),
                    "nil" => Some(LuaVal::Nil),
                    _ => None,
                }
            }
        }
    }

    fn parse_table(&mut self, depth: usize) -> Option<LuaVal> {
        if self.peek() != Some(b'{') {
            return None;
        }
        self.pos += 1;
        let mut entries: Vec<(LuaKey, LuaVal)> = Vec::new();
        let mut array_idx = 1i64;
        loop {
            self.skip_ws_and_comments();
            let Some(b) = self.peek() else {
                break;
            };
            if b == b'}' {
                self.pos += 1;
                break;
            }
            if b == b',' || b == b';' {
                self.pos += 1;
                continue;
            }
            if b == b'[' && !self.bytes[self.pos..].starts_with(b"[[") {
                self.pos += 1;
                self.skip_ws_and_comments();
                let key = match self.peek() {
                    Some(b'"' | b'\'') => LuaKey::Str(self.parse_string()?),
                    _ => LuaKey::Num(self.parse_number()? as i64),
                };
                self.skip_ws_and_comments();
                if self.peek() == Some(b']') {
                    self.pos += 1;
                }
                self.skip_ws_and_comments();
                if self.peek() == Some(b'=') {
                    self.pos += 1;
                }
                let val = self.parse_value(depth)?;
                entries.push((key, val));
            } else {
                let saved = self.pos;
                let maybe_ident = self.parse_ident();
                self.skip_ws_and_comments();
                if !maybe_ident.is_empty() && self.peek() == Some(b'=') {
                    self.pos += 1;
                    let val = self.parse_value(depth)?;
                    entries.push((LuaKey::Str(maybe_ident), val));
                } else {
                    self.pos = saved;
                    let val = self.parse_value(depth)?;
                    entries.push((LuaKey::Num(array_idx), val));
                    array_idx += 1;
                }
            }
            self.skip_ws_and_comments();
            if matches!(self.peek(), Some(b',' | b';')) {
                self.pos += 1;
            }
        }
        Some(LuaVal::Table(entries))
    }
}

fn lua_entry_to_highlight(entry: &LuaVal, fallback_page: Option<String>) -> Option<KoreaderHighlightInput> {
    let text = entry.get("text")?.as_str()?.trim().to_string();
    if text.is_empty() {
        return None;
    }
    let note = entry.get("note").and_then(|v| v.as_string_or_num());
    let chapter = entry.get("chapter").and_then(|v| v.as_string_or_num());
    let page = entry
        .get("pageno")
        .or_else(|| entry.get("page"))
        .and_then(|v| v.as_string_or_num())
        .or(fallback_page);
    let pos0 = entry.get("pos0").and_then(|v| v.as_string_or_num());
    let datetime = entry.get("datetime").and_then(|v| v.as_string_or_num());
    Some(KoreaderHighlightInput {
        text,
        note,
        chapter,
        page,
        pos0,
        datetime,
        external_id: None,
        category: None,
        rating: None,
    })
}

pub fn parse_koreader_lua_sdr(raw: &str) -> (Option<String>, Option<String>, Vec<KoreaderHighlightInput>) {
    let cleaned = raw.trim_start_matches('\u{feff}');
    let Some(brace_pos) = cleaned.find('{') else {
        return (None, None, Vec::new());
    };
    let mut parser = LuaParser::new(&cleaned[brace_pos..]);
    let Some(root) = parser.parse_value(0) else {
        return (None, None, Vec::new());
    };

    let doc_props = root.get("doc_props");
    let title = doc_props
        .and_then(|p| p.get("title").or_else(|| p.get("display_title")))
        .and_then(|v| v.as_string_or_num());
    let authors = doc_props
        .and_then(|p| p.get("authors").or_else(|| p.get("author")))
        .and_then(|v| v.as_string_or_num());

    let mut out = Vec::new();
    if let Some(anns) = root.get("annotations").and_then(|v| v.as_table()) {
        for (_, item) in anns {
            if let Some(h) = lua_entry_to_highlight(item, None) {
                out.push(h);
            }
        }
    }
    if out.is_empty() {
        if let Some(hl_pages) = root.get("highlight").and_then(|v| v.as_table()) {
            for (page_key, page_entries) in hl_pages {
                let page_str = match page_key {
                    LuaKey::Num(n) => Some(n.to_string()),
                    LuaKey::Str(s) => Some(s.clone()),
                };
                if let Some(entries) = page_entries.as_table() {
                    for (_, item) in entries {
                        if let Some(h) = lua_entry_to_highlight(item, page_str.clone()) {
                            out.push(h);
                        }
                    }
                }
            }
        }
    }

    (title, authors, out)
}

pub async fn import_koreader_file(
    db: &SqlitePool,
    user_id: i64,
    filename: &str,
    raw: &str,
    create_missing: bool,
) -> AppResult<ClippingsImportReport> {
    let lower_name = filename.trim().to_ascii_lowercase();
    let trimmed = raw.trim_start_matches('\u{feff}').trim();
    let is_lua = lower_name.ends_with(".lua")
        || (!lower_name.ends_with(".json")
            && !trimmed.starts_with('{')
            && !trimmed.starts_with('['));

    let docs = if is_lua {
        vec![parse_koreader_lua_sdr(raw)]
    } else {
        parse_koreader_json_docs(raw)?
    };

    let fallback_title = std::path::Path::new(filename)
        .file_stem()
        .and_then(|s| s.to_str())
        .map(|s| s.trim_start_matches("metadata.").trim())
        .filter(|s| !s.is_empty() && *s != "metadata" && *s != "highlights")
        .map(ToString::to_string);

    let mut parsed = 0usize;
    let mut imported = 0usize;
    let mut skipped_duplicates = 0usize;
    let mut created_books = 0usize;
    let mut unmatched_set: HashSet<String> = HashSet::new();

    for (doc_title, doc_author, highlights) in docs {
        parsed += highlights.len();
        if highlights.is_empty() {
            continue;
        }
        let eff_title = doc_title.or_else(|| fallback_title.clone());
        let existing_book =
            find_book_for_koreader(db, user_id, "", eff_title.as_deref(), doc_author.as_deref()).await?;

        if existing_book.is_none() && !create_missing {
            unmatched_set.insert(eff_title.unwrap_or_else(|| filename.to_string()));
            continue;
        }
        let will_create = existing_book.is_none() && eff_title.is_some();
        let rep = sync_koreader_highlights(
            db,
            user_id,
            "",
            eff_title.as_deref(),
            doc_author.as_deref(),
            &highlights,
        )
        .await?;
        if rep.unmatched {
            unmatched_set.insert(eff_title.unwrap_or_else(|| filename.to_string()));
        } else {
            if will_create {
                created_books += 1;
            }
            imported += rep.imported;
            skipped_duplicates += rep.skipped;
        }
    }

    let mut unmatched_books: Vec<String> = unmatched_set.into_iter().collect();
    unmatched_books.sort();

    Ok(ClippingsImportReport {
        parsed,
        imported,
        skipped_duplicates,
        created_books,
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

    #[test]
    fn extracts_author_date_note_and_range() {
        let sample = "Der Zauberberg (Thomas Mann)\n- Ihre Markierung auf Seite 42 | Position 610-615 | Hinzugefügt am Montag, 3. März 2025 14:02:11\n\nDie Zeit hat keine Einschnitte.\n==========\nDer Zauberberg (Thomas Mann)\n- Ihre Notiz bei Position 615 | Hinzugefügt am Montag, 3. März 2025 14:03:00\n\nSchöner Gedanke\n==========\nDune (Frank Herbert)\n- Your Highlight on page 19 | Location 210-212 | Added on Tuesday, March 4, 2025 2:05:09 PM\n\nFear is the mind-killer.\n==========\n";
        let clips = parse_kindle_clippings(sample);
        assert_eq!(clips.len(), 2, "die Notiz wird an die Markierung gehängt");
        assert_eq!(clips[0].author.as_deref(), Some("Thomas Mann"));
        assert_eq!(clips[0].note.as_deref(), Some("Schöner Gedanke"));
        assert_eq!(clips[0].added_at.as_deref(), Some("2025-03-03T14:02:11Z"));
        assert_eq!(clips[1].author.as_deref(), Some("Frank Herbert"));
        assert_eq!(clips[1].added_at.as_deref(), Some("2025-03-04T14:05:09Z"));
    }

    #[test]
    fn keeps_only_the_longest_version_of_an_extended_highlight() {
        let sample = "Dune (Frank Herbert)\n- Your Highlight on page 19 | Location 210-212 | Added on Tuesday, March 4, 2025 2:05:09 PM\n\nFear is the mind-killer.\n==========\nDune (Frank Herbert)\n- Your Highlight on page 19 | Location 210-214 | Added on Tuesday, March 4, 2025 2:06:00 PM\n\nFear is the mind-killer. Fear is the little-death.\n==========\n";
        let clips = parse_kindle_clippings(sample);
        assert_eq!(clips.len(), 1);
        assert!(clips[0].quote_text.contains("little-death"));
    }

    #[tokio::test]
    async fn import_creates_missing_books_only_when_asked() {
        let (state, uid) = crate::test_support::test_state("clip_create").await;
        let sample = "Dune (Frank Herbert)\n- Your Highlight on page 19 | Location 210-212 | Added on Tuesday, March 4, 2025 2:05:09 PM\n\nFear is the mind-killer.\n==========\n";

        let rep = import_kindle_clippings(&state.db, uid, sample, false).await.unwrap();
        assert_eq!((rep.imported, rep.created_books), (0, 0));
        assert_eq!(rep.unmatched_books, vec!["Dune".to_string()]);

        let rep = import_kindle_clippings(&state.db, uid, sample, true).await.unwrap();
        assert_eq!((rep.imported, rep.created_books), (1, 1));
        let quotes = list_quotes(&state.db, uid, None, false, None, None, None, None).await.unwrap();
        assert_eq!(quotes.len(), 1);
        assert_eq!(quotes[0].book_title, "Dune");
        assert_eq!(quotes[0].book_authors, vec!["Frank Herbert".to_string()]);
        assert_eq!(quotes[0].created_at, "2025-03-04T14:05:09Z");
        assert_eq!(quotes[0].source.as_deref(), Some("kindle"));

        // Zweiter Import: Duplikate werden übersprungen, kein zweites Buch.
        let rep = import_kindle_clippings(&state.db, uid, sample, true).await.unwrap();
        assert_eq!((rep.imported, rep.skipped_duplicates, rep.created_books), (0, 1, 0));
    }

    #[tokio::test]
    async fn quote_category_rating_validation_filter_and_sort() {
        let (state, uid) = crate::test_support::test_state("quote_cat_rate").await;
        let mut tx = state.db.begin().await.unwrap();
        let b1 = crate::books::insert(
            &mut tx,
            &crate::books::BookInput { title: "Alpha Buch".into(), ..Default::default() }
                .normalized()
                .unwrap(),
            uid,
        )
        .await
        .unwrap();
        let b2 = crate::books::insert(
            &mut tx,
            &crate::books::BookInput { title: "Beta Buch".into(), ..Default::default() }
                .normalized()
                .unwrap(),
            uid,
        )
        .await
        .unwrap();
        tx.commit().await.unwrap();

        // Reject invalid ratings (0, 11, -1)
        for bad in [0, 11, -1] {
            let err = create_quote(
                &state.db,
                uid,
                &b1,
                QuoteInput {
                    quote_text: "Ungültige Bewertung".into(),
                    page_ref: None,
                    note: None,
                    is_favorite: false,
                    is_shared: false,
                    category: Some("Stil".into()),
                    rating: Some(bad),
                },
            )
            .await;
            assert!(err.is_err(), "rating {bad} must be rejected");
        }

        let q1 = create_quote(
            &state.db,
            uid,
            &b1,
            QuoteInput {
                quote_text: "Erster Satz".into(),
                page_ref: Some("S. 12".into()),
                note: None,
                is_favorite: false,
                is_shared: false,
                category: Some("  Weisheit   pur  ".into()),
                rating: Some(9),
            },
        )
        .await
        .unwrap();
        assert_eq!(q1.category.as_deref(), Some("Weisheit pur"));
        assert_eq!(q1.rating, Some(9));
        assert_eq!(q1.source.as_deref(), Some("manual"));

        let q2 = create_quote(
            &state.db,
            uid,
            &b2,
            QuoteInput {
                quote_text: "Zweiter Satz".into(),
                page_ref: None,
                note: None,
                is_favorite: false,
                is_shared: false,
                category: Some("Humor".into()),
                rating: Some(6),
            },
        )
        .await
        .unwrap();

        let _q3 = create_quote(
            &state.db,
            uid,
            &b1,
            QuoteInput {
                quote_text: "Ohne Kategorie".into(),
                page_ref: None,
                note: None,
                is_favorite: false,
                is_shared: false,
                category: Some("   ".into()),
                rating: None,
            },
        )
        .await
        .unwrap();

        // Distinct categories sorted alphabetically
        let cats = list_quote_categories(&state.db, uid).await.unwrap();
        assert_eq!(cats, vec!["Humor".to_string(), "Weisheit pur".to_string()]);

        // Filter by category
        let by_cat = list_quotes(&state.db, uid, None, false, None, Some("Weisheit pur"), None, None)
            .await
            .unwrap();
        assert_eq!(by_cat.len(), 1);
        assert_eq!(by_cat[0].id, q1.id);

        // Filter by uncategorized (__none__)
        let uncat = list_quotes(&state.db, uid, None, false, None, Some("__none__"), None, None)
            .await
            .unwrap();
        assert_eq!(uncat.len(), 1);
        assert_eq!(uncat[0].quote_text, "Ohne Kategorie");

        // Filter by min_rating >= 8
        let top = list_quotes(&state.db, uid, None, false, None, None, Some(8), Some("rating"))
            .await
            .unwrap();
        assert_eq!(top.len(), 1);
        assert_eq!(top[0].rating, Some(9));

        // Sort by rating descending (unrated last)
        let by_rating = list_quotes(&state.db, uid, None, false, None, None, None, Some("rating"))
            .await
            .unwrap();
        assert_eq!(by_rating[0].rating, Some(9));
        assert_eq!(by_rating[1].rating, Some(6));
        assert_eq!(by_rating[2].rating, None);

        // Update quote: reject invalid rating, then clear rating and category cleanly
        let bad_patch: QuotePatch = serde_json::from_str(r#"{"rating": 11}"#).unwrap();
        assert!(update_quote(&state.db, uid, &q2.id, bad_patch).await.is_err());

        let clear_patch: QuotePatch = serde_json::from_str(r#"{"category": "", "rating": null}"#).unwrap();
        let cleared = update_quote(&state.db, uid, &q2.id, clear_patch).await.unwrap();
        assert_eq!(cleared.category, None);
        assert_eq!(cleared.rating, None);
    }

    #[test]
    fn parses_koreader_json_and_lua_sdr_formats() {
        let ko_json = r#"{
            "title": "Dune",
            "author": "Frank Herbert",
            "entries": [
                {
                    "text": "Fear is the mind-killer.",
                    "note": "Litanei gegen die Angst",
                    "chapter": "Kapitel 1",
                    "page": 19,
                    "time": 1741097109
                }
            ]
        }"#;
        let (title, author, items) = parse_koreader_json(ko_json).unwrap();
        assert_eq!(title.as_deref(), Some("Dune"));
        assert_eq!(author.as_deref(), Some("Frank Herbert"));
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].text, "Fear is the mind-killer.");
        assert_eq!(items[0].note.as_deref(), Some("Litanei gegen die Angst"));
        assert_eq!(items[0].chapter.as_deref(), Some("Kapitel 1"));
        assert_eq!(items[0].page.as_deref(), Some("19"));

        let ko_lua = r#"
-- we can read Lua syntax here!
return {
    ["doc_props"] = {
        ["authors"] = "Thomas Mann",
        ["title"] = "Der Zauberberg",
    },
    ["annotations"] = {
        [1] = {
            ["chapter"] = "Ankunft",
            ["datetime"] = "2025-03-03 14:02:11",
            ["drawer"] = "lighten",
            ["note"] = "Zeitbegriff",
            ["pageno"] = 42,
            ["pos0"] = "/body/DocFragment[3]/body/p[2]/text().0",
            ["text"] = "Die Zeit hat in Wirklichkeit keine Einschnitte.",
        },
    },
}
"#;
        let (ltitle, lauthor, litems) = parse_koreader_lua_sdr(ko_lua);
        assert_eq!(ltitle.as_deref(), Some("Der Zauberberg"));
        assert_eq!(lauthor.as_deref(), Some("Thomas Mann"));
        assert_eq!(litems.len(), 1);
        assert_eq!(litems[0].text, "Die Zeit hat in Wirklichkeit keine Einschnitte.");
        assert_eq!(litems[0].note.as_deref(), Some("Zeitbegriff"));
        assert_eq!(litems[0].chapter.as_deref(), Some("Ankunft"));
        assert_eq!(litems[0].page.as_deref(), Some("42"));
    }

    #[tokio::test]
    async fn sync_koreader_highlights_matches_hash_deduplicates_updates_and_isolates_users() {
        let (state, uid1) = crate::test_support::test_state("ko_hl_sync").await;
        let uid2: i64 = sqlx::query_scalar(
            "INSERT INTO users (username, display_name) VALUES ('ben', 'Ben') RETURNING id",
        )
        .fetch_one(&state.db)
        .await
        .unwrap();

        let mut tx = state.db.begin().await.unwrap();
        let b1 = crate::books::insert(
            &mut tx,
            &crate::books::BookInput { title: "Dune".into(), ..Default::default() }
                .normalized()
                .unwrap(),
            uid1,
        )
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO book_files (id, book_id, format, file_path, original_name, file_size, sha256, koreader_hash, uploaded_at)
             VALUES (?, ?, 'epub', 'dune.epub', 'dune.epub', 1024, 'sha1', 'abc123hash', ?)",
        )
        .bind(new_id())
        .bind(&b1)
        .bind(now_iso())
        .execute(&mut *tx)
        .await
        .unwrap();
        tx.commit().await.unwrap();

        let hl = vec![KoreaderHighlightInput {
            text: "Fear is the mind-killer.".into(),
            note: Some("Erste Notiz".into()),
            chapter: Some("Kapitel 1".into()),
            page: Some("19".into()),
            pos0: Some("/body/p[1]".into()),
            datetime: Some("2025-03-04 14:05:09".into()),
            external_id: Some("ext-1".into()),
            category: None,
            rating: None,
        }];

        // 1. First sync imports 1 highlight matched by koreader_hash
        let rep1 = sync_koreader_highlights(&state.db, uid1, "abc123hash", None, None, &hl)
            .await
            .unwrap();
        assert_eq!((rep1.imported, rep1.updated, rep1.skipped), (1, 0, 0));
        assert_eq!(rep1.book_id.as_deref(), Some(b1.as_str()));

        // 2. Identical second sync deduplicates completely
        let rep2 = sync_koreader_highlights(&state.db, uid1, "abc123hash", None, None, &hl)
            .await
            .unwrap();
        assert_eq!((rep2.imported, rep2.updated, rep2.skipped), (0, 0, 1));

        // 3. Updated note triggers update, not duplicate
        let mut hl_upd = hl.clone();
        hl_upd[0].note = Some("Aktualisierte Notiz".into());
        let rep3 = sync_koreader_highlights(&state.db, uid1, "abc123hash", None, None, &hl_upd)
            .await
            .unwrap();
        assert_eq!((rep3.imported, rep3.updated, rep3.skipped), (0, 1, 0));

        let qs1 = list_quotes(&state.db, uid1, None, false, None, None, None, None).await.unwrap();
        assert_eq!(qs1.len(), 1);
        assert_eq!(qs1[0].note.as_deref(), Some("Aktualisierte Notiz"));
        assert_eq!(qs1[0].page_ref.as_deref(), Some("Kapitel 1 · S. 19"));
        assert_eq!(qs1[0].source.as_deref(), Some("koreader"));

        // 4. User 2 does NOT match User 1's book via koreader_hash (strict multi-user isolation)
        let rep_u2 = sync_koreader_highlights(&state.db, uid2, "abc123hash", None, None, &hl)
            .await
            .unwrap();
        assert!(rep_u2.unmatched);
        assert_eq!(rep_u2.book_id, None);
        assert_eq!(rep_u2.imported, 0);
    }
}

#[cfg(test)]
mod reader_highlight_tests {
    use super::*;
    use crate::reader::analyze_chapter;
    use crate::state::AppState;

    async fn book_with_epub(state: &AppState, uid: i64, title: &str) -> (String, String) {
        let mut tx = state.db.begin().await.unwrap();
        let book_id = crate::books::insert(
            &mut tx,
            &crate::books::BookInput { title: title.into(), ..Default::default() }.normalized().unwrap(),
            uid,
        )
        .await
        .unwrap();
        let file_id = new_id();
        sqlx::query(
            "INSERT INTO book_files (id, book_id, format, file_path, original_name, file_size, sha256)
             VALUES (?, ?, 'epub', 'x.epub', 'x.epub', 1, ?)",
        )
        .bind(&file_id)
        .bind(&book_id)
        .bind(new_id())
        .execute(&mut *tx)
        .await
        .unwrap();
        tx.commit().await.unwrap();
        (book_id, file_id)
    }

    fn input(file_id: &str, chapter_idx: i64, text: &str, offset: i64, color: Option<&str>) -> ReaderHighlightInput {
        ReaderHighlightInput {
            file_id: file_id.into(),
            chapter_idx,
            text: text.into(),
            offset: Some(offset),
            before: Some("Am Anfang ".into()),
            after: Some(" am Ende".into()),
            color: color.map(str::to_string),
            note: None,
            category: None,
            range_start: None,
            range_end: None,
        }
    }

    const CHAPTER: &str = "<p>Am Anfang steht Grüße 😀 und dann mehr Text am Ende.</p>";

    #[tokio::test]
    async fn create_marks_text_dedupes_and_keeps_existing_note() {
        let (state, uid) = crate::test_support::test_state("reader_hl_create").await;
        let (book, file) = book_with_epub(&state, uid, "Hl Buch").await;
        let text = analyze_chapter(CHAPTER).chars;

        let mut inp = input(&file, 0, "Grüße 😀", 12, Some("green"));
        inp.note = Some("Meine Notiz".into());
        let (q, created) = create_reader_highlight(&state.db, uid, &book, inp, &text).await.unwrap();
        assert!(created);
        assert_eq!(q.source.as_deref(), Some("reader"));
        assert_eq!(q.color.as_deref(), Some("green"));
        assert_eq!(q.chapter_idx, Some(0));
        assert_eq!(q.file_id.as_deref(), Some(file.as_str()));

        // Gleicher Text im selben Buch: kein zweiter Eintrag, Notiz bleibt.
        let mut again = input(&file, 0, "Grüße 😀", 12, Some("pink"));
        again.note = Some("Neu".into());
        let (q2, created2) = create_reader_highlight(&state.db, uid, &book, again, &text).await.unwrap();
        assert!(!created2);
        assert_eq!(q2.id, q.id);
        assert_eq!(q2.note.as_deref(), Some("Meine Notiz"));
        assert_eq!(q2.color.as_deref(), Some("green"));
        let all = list_for_book(&state.db, uid, &book).await.unwrap();
        assert_eq!(all.len(), 1);

        // Markierung liegt im Kapiteltext an der richtigen Stelle.
        let ranges = reader_mark_ranges(&state.db, uid, &book, &file, 0, &text).await.unwrap();
        assert_eq!(ranges.len(), 1);
        let s: String = text[ranges[0].start..ranges[0].end].iter().collect();
        assert_eq!(s, "Grüße 😀");
    }

    #[tokio::test]
    async fn create_rejects_unknown_text_bad_color_and_empty_selection() {
        let (state, uid) = crate::test_support::test_state("reader_hl_reject").await;
        let (book, file) = book_with_epub(&state, uid, "Reject Buch").await;
        let text = analyze_chapter(CHAPTER).chars;

        let missing = create_reader_highlight(&state.db, uid, &book, input(&file, 0, "Nicht da", 0, None), &text).await;
        assert!(missing.is_err());
        let bad_color = create_reader_highlight(&state.db, uid, &book, input(&file, 0, "Grüße", 12, Some("rot")), &text).await;
        assert!(bad_color.is_err());
        let empty = create_reader_highlight(&state.db, uid, &book, input(&file, 0, "   ", 0, None), &text).await;
        assert!(empty.is_err());
        assert!(list_for_book(&state.db, uid, &book).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn highlights_are_private_and_deletable_from_both_places() {
        let (state, uid) = crate::test_support::test_state("reader_hl_iso").await;
        let other: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES ('anna') RETURNING id")
            .fetch_one(&state.db)
            .await
            .unwrap();
        let (book, file) = book_with_epub(&state, uid, "Iso Buch").await;
        let text = analyze_chapter(CHAPTER).chars;
        let (q, _) = create_reader_highlight(&state.db, uid, &book, input(&file, 0, "Grüße", 12, None), &text)
            .await
            .unwrap();
        assert_eq!(q.color.as_deref(), Some("yellow"));

        // Fremder Nutzer sieht und löscht nichts.
        assert!(list_quotes(&state.db, other, None, false, None, None, None, None).await.unwrap().is_empty());
        assert!(reader_anchor_list(&state.db, other, &book, &file).await.is_err());
        assert!(delete_quote(&state.db, other, &q.id).await.is_err());
        assert_eq!(list_for_book(&state.db, uid, &book).await.unwrap().len(), 1);

        // Farbe ändern, dann löschen (wirkt auf denselben Eintrag).
        let patched = update_quote(
            &state.db,
            uid,
            &q.id,
            QuotePatch { color: Some(Some("blue".into())), ..Default::default() },
        )
        .await
        .unwrap();
        assert_eq!(patched.color.as_deref(), Some("blue"));
        assert!(update_quote(
            &state.db,
            uid,
            &q.id,
            QuotePatch { color: Some(Some("rot".into())), ..Default::default() },
        )
        .await
        .is_err());
        delete_quote(&state.db, uid, &q.id).await.unwrap();
        assert!(list_for_book(&state.db, uid, &book).await.unwrap().is_empty());
        assert!(reader_mark_ranges(&state.db, uid, &book, &file, 0, &text).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn koreader_import_matches_reader_highlight_without_losing_note() {
        let (state, uid) = crate::test_support::test_state("reader_hl_koreader").await;
        let (book, file) = book_with_epub(&state, uid, "Import Buch").await;
        let text = analyze_chapter(CHAPTER).chars;
        let mut inp = input(&file, 0, "Grüße", 12, Some("green"));
        inp.note = Some("Reader-Notiz".into());
        let (q, _) = create_reader_highlight(&state.db, uid, &book, inp, &text).await.unwrap();

        // KOReader-Import ohne Notiz: gleicher Text wird zugeordnet, Notiz bleibt.
        let hl: KoreaderHighlightInput = serde_json::from_value(serde_json::json!({ "text": "Grüße" })).unwrap();
        let report = sync_koreader_highlights(&state.db, uid, "import.epub", Some("Import Buch"), None, &[hl])
            .await
            .unwrap();
        assert_eq!(report.imported, 0);
        let after = get_quote(&state.db, uid, &q.id).await.unwrap();
        assert_eq!(after.note.as_deref(), Some("Reader-Notiz"));
        assert_eq!(after.color.as_deref(), Some("green"));
        assert_eq!(list_for_book(&state.db, uid, &book).await.unwrap().len(), 1);
    }
}
