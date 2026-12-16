use serde::Deserialize;
use sqlx::SqlitePool;

use crate::{
    error::{AppError, AppResult},
    util::{clean, new_id, now_iso},
};

use super::*;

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
