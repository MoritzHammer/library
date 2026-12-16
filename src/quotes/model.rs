use serde::{Deserialize, Deserializer, Serialize};
use sqlx::FromRow;

use crate::error::{AppError, AppResult};

fn deserialize_opt_opt<'de, D, T>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    Ok(Some(Option::deserialize(deserializer)?))
}

pub(super) fn deserialize_opt_string_or_num<'de, D>(deserializer: D) -> Result<Option<String>, D::Error>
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
pub(super) struct QuoteRow {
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
