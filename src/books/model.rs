use serde::{Deserialize, Serialize};
use sqlx::FromRow;

use crate::{
    error::{AppError, AppResult},
    util::{clean, normalize_isbn},
};

#[derive(Debug, Serialize, Clone)]
pub struct BookSummary {
    pub id: String,
    pub title: String,
    pub subtitle: Option<String>,
    pub authors: Vec<String>,
    pub isbn13: Option<String>,
    pub page_count: Option<i64>,
    pub page_count_source: Option<String>,
    pub published_date: Option<String>,
    pub language: Option<String>,
    pub series: Option<String>,
    pub series_index: Option<f64>,
    pub has_cover: bool,
    pub cover_version: i64,
    pub genres: Vec<String>,
    pub formats: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub epub_file_id: Option<String>,
    pub shelf_ids: Vec<String>,
    /// Tags des anfragenden Nutzers (fremde Tags sind nie enthalten).
    pub tags: Vec<crate::tags::BookTag>,
    pub status: String,
    pub ownership: String,
    pub rating: Option<i64>,
    pub current_page: Option<i64>,
    pub current_chapter: Option<i64>,
    pub started_at: Option<String>,
    pub finished_at: Option<String>,
    pub is_private: bool,
    pub wishlist_rank: Option<i64>,
    pub library_due_at: Option<String>,
    pub lent_to: Option<String>,
    pub lent_at: Option<String>,
    pub plan_target_date: Option<String>,
    pub plan_paused: bool,
    pub read_count: i64,
    pub added_at: String,
    pub created_at: String,
    /// Besitzer des Buchs (`books.added_by`); `None` bei Altbestand ohne Besitzer.
    pub owner_id: Option<i64>,
    pub owner_name: Option<String>,
    /// Besitzer hat das Buch für andere Nutzer freigegeben.
    pub is_shared: bool,
    /// Das Buch gehört dem anfragenden Nutzer.
    pub is_mine: bool,
    /// Lesezeit aus dem persönlichen Tempo (nur in Antworten an den eigenen Nutzer, T86).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reading_time: Option<crate::stats::ReadingTime>,
    /// Werk-Gruppe des Nutzers (T16); nur für eigene Bücher gesetzt.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub work_id: Option<String>,
    /// Anzahl der Ausgaben in dieser Werk-Gruppe (T16).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub work_size: Option<i64>,
}

#[derive(Debug, Serialize, FromRow)]
pub struct BookFile {
    pub id: String,
    pub format: String,
    pub original_name: String,
    pub file_size: i64,
    pub uploaded_at: String,
    /// Originalsicherung vorhanden (EPUB-Rückschreiben, T83).
    pub has_original: bool,
    pub metadata_written_at: Option<String>,
    pub repaired_at: Option<String>,
}

#[derive(Debug, Serialize, FromRow, Clone)]
pub struct RatingHistoryEntry {
    pub id: String,
    pub rating: Option<i64>,
    pub changed_at: String,
}

#[derive(Debug, Serialize, FromRow, Clone)]
pub struct ReadingSession {
    pub id: String,
    pub started_at: Option<String>,
    pub finished_at: Option<String>,
    pub rating: Option<i64>,
    pub notes: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Deserialize)]
pub struct SessionInput {
    #[serde(default)]
    pub started_at: Option<String>,
    #[serde(default)]
    pub finished_at: Option<String>,
    #[serde(default)]
    pub rating: Option<i64>,
    #[serde(default)]
    pub notes: Option<String>,
}

#[derive(Debug, Serialize, FromRow)]
pub struct BookSuggestionOrigin {
    pub suggester_name: String,
    pub message: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Serialize)]
pub struct BookDetail {
    #[serde(flatten)]
    pub summary: BookSummary,
    pub description: Option<String>,
    pub publisher: Option<String>,
    pub isbn10: Option<String>,
    pub notes: Option<String>,
    pub updated_at: String,
    pub files: Vec<BookFile>,
    pub series_books: Vec<BookSummary>,
    pub rating_history: Vec<RatingHistoryEntry>,
    pub sessions: Vec<ReadingSession>,
    pub quotes: Vec<crate::quotes::BookQuote>,
    pub suggested_by: Vec<BookSuggestionOrigin>,
    pub internal_visibility: String,
}

/// Metadata as sent by the UI (create and full update).
#[derive(Debug, Deserialize, Default, Clone)]
#[serde(default)]
pub struct BookInput {
    pub title: String,
    pub subtitle: Option<String>,
    pub authors: Vec<String>,
    pub isbn13: Option<String>,
    pub isbn10: Option<String>,
    pub publisher: Option<String>,
    pub published_date: Option<String>,
    pub language: Option<String>,
    pub description: Option<String>,
    pub page_count: Option<i64>,
    pub page_count_source: Option<String>,
    pub series: Option<String>,
    pub series_index: Option<f64>,
    pub genres: Vec<String>,
    /// Optional explicit date the book was added (YYYY-MM-DD). Defaults to today on insert.
    pub added_at: Option<String>,
    /// Only used on create: the server downloads the cover from this URL.
    pub cover_url: Option<String>,
}

impl BookInput {
    /// Trims, validates and fills derived fields (ISBN-10 <-> 13).
    pub fn normalized(mut self) -> AppResult<Self> {
        self.title = self.title.trim().to_string();
        if self.title.is_empty() {
            return Err(AppError::bad("Ein Titel ist erforderlich."));
        }
        let mut authors: Vec<String> = Vec::new();
        for a in self.authors.iter().map(|a| a.trim()).filter(|a| !a.is_empty()) {
            if !authors.iter().any(|x| x.eq_ignore_ascii_case(a)) {
                authors.push(a.to_string());
            }
        }
        self.authors = authors;
        self.subtitle = clean(self.subtitle);
        self.publisher = clean(self.publisher);
        self.published_date = clean(self.published_date);
        self.language = clean(self.language).map(|l| l.to_ascii_lowercase());
        self.description = clean(self.description);
        self.series = clean(self.series);
        self.cover_url = clean(self.cover_url);
        self.added_at = clean(self.added_at);
        if let Some(ref d) = self.added_at {
            if crate::util::parse_date(d).is_none() {
                return Err(AppError::bad("Das Hinzufügedatum ist ungültig (erwartet JJJJ-MM-TT)."));
            }
        }

        let raw_isbn = clean(self.isbn13.take()).or_else(|| clean(self.isbn10.clone()));
        self.isbn10 = clean(self.isbn10);
        if let Some(raw) = raw_isbn {
            let (i13, i10) = normalize_isbn(&raw)
                .ok_or_else(|| AppError::bad(format!("„{raw}“ ist keine gültige ISBN.")))?;
            self.isbn13 = Some(i13);
            if i10.is_some() {
                self.isbn10 = i10;
            }
        }
        if let Some(p) = self.page_count {
            if !(0..=100_000).contains(&p) {
                return Err(AppError::bad("Die Seitenzahl ist ungültig."));
            }
        }
        self.page_count_source = match (self.page_count, self.page_count_source.as_deref()) {
            (None, _) => None,
            (Some(_), Some(s @ ("manual" | "metadata" | "estimate"))) => Some(s.to_string()),
            (Some(_), _) => Some("manual".into()),
        };
        Ok(self)
    }
}

pub fn parse_authors(raw: &str) -> Vec<String> {
    serde_json::from_str(raw).unwrap_or_default()
}

// ─── READING STATE & OWNERSHIP ───

pub fn normalize_ownership(raw: &str) -> Option<&'static str> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "none" | "" => Some("none"),
        "physical" | "physisch" => Some("physical"),
        "digital" => Some("digital"),
        "both" | "beides" => Some("both"),
        "library" | "bücherei" | "buecherei" | "geliehen" => Some("library"),
        _ => None,
    }
}

pub fn is_owned_in_library(ownership: &str) -> bool {
    matches!(ownership, "physical" | "digital" | "both")
}
