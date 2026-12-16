//! Book repository: SQL for books, genres, custom shelves, series and per-user reading state.

use serde::{Deserialize, Serialize};
use sqlx::{FromRow, SqliteConnection, SqlitePool};

use crate::{
    error::{AppError, AppResult},
    util::{clean, new_id, normalize_isbn, now_iso},
};

const LIST_SEP: &str = "\u{1f}";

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

#[derive(FromRow)]
struct SummaryRow {
    id: String,
    title: String,
    subtitle: Option<String>,
    authors: String,
    isbn13: Option<String>,
    page_count: Option<i64>,
    page_count_source: Option<String>,
    published_date: Option<String>,
    language: Option<String>,
    series: Option<String>,
    series_index: Option<f64>,
    has_cover: bool,
    cover_version: i64,
    added_at: String,
    created_at: String,
    owner_id: Option<i64>,
    owner_name: Option<String>,
    shared: bool,
    status: Option<String>,
    ownership: Option<String>,
    rating: Option<i64>,
    current_page: Option<i64>,
    current_chapter: Option<i64>,
    started_at: Option<String>,
    finished_at: Option<String>,
    is_private: Option<bool>,
    wishlist_rank: Option<i64>,
    library_due_at: Option<String>,
    lent_to: Option<String>,
    lent_at: Option<String>,
    plan_target_date: Option<String>,
    plan_paused: Option<bool>,
    read_count: i64,
    genres: Option<String>,
    formats: Option<String>,
    shelf_ids: Option<String>,
    tags: Option<String>,
}

impl SummaryRow {
    fn into_summary(self, user_id: i64, kindle_shelf_ids: &[String]) -> BookSummary {
        let mut formats: Vec<String> = self
            .formats
            .map(|f| f.split(',').map(str::to_string).collect())
            .unwrap_or_default();
        formats.sort();
        formats.dedup();
        let shelf_ids: Vec<String> = self
            .shelf_ids
            .map(|s| s.split(LIST_SEP).map(str::to_string).collect())
            .unwrap_or_default();
        let in_kindle = shelf_ids.iter().any(|sid| kindle_shelf_ids.iter().any(|k| k == sid));
        let is_digital = !formats.is_empty() || in_kindle;
        let ownership = match self.ownership.as_deref().unwrap_or("none") {
            "both" => "both".to_string(),
            "physical" if is_digital => "both".to_string(),
            "physical" => "physical".to_string(),
            "digital" => "digital".to_string(),
            "library" => "library".to_string(),
            _ if is_digital => "digital".to_string(),
            _ => "none".to_string(),
        };
        BookSummary {
            id: self.id,
            title: self.title,
            subtitle: self.subtitle,
            authors: parse_authors(&self.authors),
            isbn13: self.isbn13,
            page_count: self.page_count,
            page_count_source: self.page_count_source,
            published_date: self.published_date,
            language: self.language,
            series: self.series,
            series_index: self.series_index,
            has_cover: self.has_cover,
            cover_version: self.cover_version,
            genres: self.genres.map(|g| g.split(LIST_SEP).map(str::to_string).collect()).unwrap_or_default(),
            formats,
            shelf_ids,
            tags: self
                .tags
                .as_deref()
                .and_then(|t| serde_json::from_str::<Vec<crate::tags::BookTag>>(t).ok())
                .unwrap_or_default(),
            status: self.status.unwrap_or_else(|| "unread".into()),
            ownership,
            rating: self.rating,
            current_page: self.current_page,
            current_chapter: self.current_chapter,
            started_at: self.started_at,
            finished_at: self.finished_at,
            is_private: self.is_private.unwrap_or(false),
            wishlist_rank: self.wishlist_rank,
            library_due_at: self.library_due_at,
            lent_to: self.lent_to,
            lent_at: self.lent_at,
            plan_target_date: self.plan_target_date,
            plan_paused: self.plan_paused.unwrap_or(false),
            read_count: self.read_count,
            added_at: self.added_at,
            created_at: self.created_at,
            owner_id: self.owner_id,
            owner_name: self.owner_name,
            is_shared: self.shared,
            is_mine: self.owner_id == Some(user_id),
            reading_time: None,
            work_id: None,
            work_size: None,
        }
    }
}

async fn kindle_shelf_ids(db: &SqlitePool, user_id: i64) -> AppResult<Vec<String>> {
    Ok(sqlx::query_scalar(
        "SELECT id FROM shelves WHERE user_id = ? AND LOWER(TRIM(name)) = 'kindle'",
    )
    .bind(user_id)
    .fetch_all(db)
    .await?)
}

/// Wandelt Zeilen um und markiert die Bücher des anfragenden Nutzers.
fn into_summaries(rows: Vec<SummaryRow>, user_id: i64, kindle_ids: &[String]) -> Vec<BookSummary> {
    rows.into_iter()
        .map(|r| r.into_summary(user_id, kindle_ids))
        .collect()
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
    pub annas_md5: Option<String>,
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

#[derive(FromRow)]
struct DetailExtra {
    description: Option<String>,
    publisher: Option<String>,
    isbn10: Option<String>,
    annas_md5: Option<String>,
    notes: Option<String>,
    updated_at: String,
    internal_visibility: String,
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

const SUMMARY_SELECT: &str = "
    SELECT b.id, b.title, b.subtitle, b.authors, b.isbn13, b.page_count, b.page_count_source, b.published_date,
           b.language, b.series, b.series_index, b.has_cover, b.cover_version,
           COALESCE(b.added_at, substr(b.created_at, 1, 10)) AS added_at,
           b.created_at,
           b.added_by AS owner_id,
           COALESCE(NULLIF(TRIM(u.display_name), ''), u.username) AS owner_name,
           b.shared AS shared,
           rs.status, rs.ownership, rs.rating, rs.current_page, rs.current_chapter,
           rs.started_at, rs.finished_at, rs.is_private, rs.wishlist_rank,
           rs.library_due_at, rs.lent_to, rs.lent_at,
           rs.plan_target_date, rs.plan_paused,
           (SELECT COUNT(*) FROM reading_sessions rses WHERE rses.book_id = b.id AND rses.user_id = ?) AS read_count,
           (SELECT group_concat(g.name, char(31)) FROM book_genres bg JOIN genres g ON g.id = bg.genre_id
             WHERE bg.book_id = b.id) AS genres,
           (SELECT group_concat(f.format) FROM book_files f WHERE f.book_id = b.id) AS formats,
           (SELECT group_concat(sb.shelf_id, char(31)) FROM shelf_books sb
              JOIN shelves s ON s.id = sb.shelf_id
             WHERE sb.book_id = b.id AND s.user_id = ?) AS shelf_ids,
           (SELECT json_group_array(json_object('id', t.id, 'name', t.name, 'color', t.color))
              FROM book_tags bt JOIN tags t ON t.id = bt.tag_id
             WHERE bt.book_id = b.id AND t.user_id = ?) AS tags
    FROM books b
    LEFT JOIN users u ON u.id = b.added_by
    LEFT JOIN reading_states rs ON rs.book_id = b.id AND rs.user_id = ?";

/// Bibliotheksliste nach Filterwahl. Standard (`Scope::Mine`): nur eigene Bücher.
/// `owner_id` schränkt zusätzlich auf einen Besitzer ein, bleibt aber auf sichtbare Bücher begrenzt.
pub async fn list(db: &SqlitePool, user_id: i64, scope: crate::visibility::Scope, owner_id: Option<i64>) -> AppResult<Vec<BookSummary>> {
    let mut cond = crate::visibility::scope_clause(scope, "b", user_id);
    if let Some(o) = owner_id {
        cond.push_str(&format!(" AND b.added_by = {o}"));
    }
    let sql = format!(
        "{SUMMARY_SELECT} WHERE {cond} ORDER BY COALESCE(b.added_at, substr(b.created_at, 1, 10)) DESC, b.created_at DESC"
    );
    let rows: Vec<SummaryRow> = sqlx::query_as(&sql)
        .bind(user_id)
        .bind(user_id)
        .bind(user_id)
        .bind(user_id)
        .fetch_all(db)
        .await?;
    let kindle_ids = if rows.is_empty() {
        Vec::new()
    } else {
        kindle_shelf_ids(db, user_id).await?
    };
    let mut out = into_summaries(rows, user_id, &kindle_ids);
    crate::works::attach(db, user_id, &mut out).await?;
    Ok(out)
}

/// Eigene Bücher des Nutzers (für Statistik, Empfehlungen, Serienabgleich, Exporte).
pub async fn list_own(db: &SqlitePool, user_id: i64) -> AppResult<Vec<BookSummary>> {
    list(db, user_id, crate::visibility::Scope::Mine, None).await
}

/// Einzelnes Buch; 404, wenn es für den Nutzer weder eigen noch freigegeben ist.
pub async fn summary(db: &SqlitePool, user_id: i64, id: &str) -> AppResult<BookSummary> {
    let sql = format!("{SUMMARY_SELECT} WHERE b.id = ? AND {}", crate::visibility::accessible("b", user_id));
    let row: Option<SummaryRow> = sqlx::query_as(&sql)
        .bind(user_id)
        .bind(user_id)
        .bind(user_id)
        .bind(user_id)
        .bind(id)
        .fetch_optional(db)
        .await?;
    let Some(r) = row else {
        return Err(AppError::NotFound);
    };
    let kindle_ids = if r.shelf_ids.is_some() {
        kindle_shelf_ids(db, user_id).await?
    } else {
        Vec::new()
    };
    let mut out = vec![r.into_summary(user_id, &kindle_ids)];
    crate::works::attach(db, user_id, &mut out).await?;
    Ok(out.remove(0))
}

pub async fn detail(db: &SqlitePool, user_id: i64, id: &str) -> AppResult<BookDetail> {
    let summary = summary(db, user_id, id).await?;
    let extra: DetailExtra = sqlx::query_as(
        "SELECT b.description, b.publisher, b.isbn10, b.annas_md5, rs.notes, b.updated_at, b.internal_visibility
         FROM books b LEFT JOIN reading_states rs ON rs.book_id = b.id AND rs.user_id = ?
         WHERE b.id = ?",
    )
    .bind(user_id)
    .bind(id)
    .fetch_one(db)
    .await?;
    let files: Vec<BookFile> = sqlx::query_as(
        "SELECT id, format, original_name, file_size, uploaded_at,
                original_path IS NOT NULL AS has_original, metadata_written_at, repaired_at
         FROM book_files WHERE book_id = ? ORDER BY uploaded_at",
    )
    .bind(id)
    .fetch_all(db)
    .await?;

    let rating_history: Vec<RatingHistoryEntry> = sqlx::query_as(
        "SELECT id, rating, changed_at FROM rating_history
         WHERE user_id = ? AND book_id = ?
         ORDER BY changed_at DESC, id DESC
         LIMIT 50",
    )
    .bind(user_id)
    .bind(id)
    .fetch_all(db)
    .await?;

    let sessions: Vec<ReadingSession> = sqlx::query_as(
        "SELECT id, started_at, finished_at, rating, notes, created_at FROM reading_sessions
         WHERE user_id = ? AND book_id = ?
         ORDER BY COALESCE(finished_at, started_at, substr(created_at, 1, 10)) DESC, created_at DESC",
    )
    .bind(user_id)
    .bind(id)
    .fetch_all(db)
    .await?;

    let quotes = crate::quotes::list_for_book(db, user_id, id).await?;

    let series_books = if let Some(series) = &summary.series {
        // Nur Bücher desselben Besitzers, die der Nutzer auch sehen darf.
        let sql = format!(
            "{SUMMARY_SELECT} WHERE b.series = ? COLLATE NOCASE AND b.id != ?
               AND b.added_by IS ? AND {}
             ORDER BY COALESCE(b.series_index, 9999), b.title COLLATE NOCASE",
            crate::visibility::accessible("b", user_id)
        );
        let rows: Vec<SummaryRow> = sqlx::query_as(&sql)
            .bind(user_id)
            .bind(user_id)
            .bind(user_id)
            .bind(user_id)
            .bind(series)
            .bind(id)
            .bind(summary.owner_id)
            .fetch_all(db)
            .await?;
        let kindle_ids = if rows.is_empty() {
            Vec::new()
        } else {
            kindle_shelf_ids(db, user_id).await?
        };
        into_summaries(rows, user_id, &kindle_ids)
    } else {
        Vec::new()
    };

    let suggested_by: Vec<BookSuggestionOrigin> = sqlx::query_as(
        "SELECT suggester_name, message, created_at
         FROM book_suggestions
         WHERE accepted_book_id = ? AND target_user_id = ? AND status = 'accepted'
         ORDER BY created_at ASC",
    )
    .bind(id)
    .bind(user_id)
    .fetch_all(db)
    .await
    .unwrap_or_default();

    Ok(BookDetail {
        summary,
        description: extra.description,
        publisher: extra.publisher,
        isbn10: extra.isbn10,
        annas_md5: extra.annas_md5,
        notes: extra.notes,
        updated_at: extra.updated_at,
        files,
        series_books,
        rating_history,
        sessions,
        quotes,
        suggested_by,
        internal_visibility: extra.internal_visibility,
    })
}

/// ISBN-Suche nur in den eigenen Büchern: Ein Buch eines anderen Nutzers ist kein Duplikat.
pub async fn find_by_isbn(db: &SqlitePool, user_id: i64, isbn13: &str) -> AppResult<Option<String>> {
    let sql = format!("SELECT id FROM books b WHERE b.isbn13 = ? AND {} LIMIT 1", crate::visibility::own("b", user_id));
    Ok(sqlx::query_scalar(&sql).bind(isbn13).fetch_optional(db).await?)
}

/// Strips parenthetical and bracketed edition notes like `(Band 1)`, `(Roman)`, `[eBook]`.
pub fn strip_brackets(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut round = 0usize;
    let mut square = 0usize;
    for c in raw.chars() {
        match c {
            '(' => round += 1,
            ')' => round = round.saturating_sub(1),
            '[' => square += 1,
            ']' => square = square.saturating_sub(1),
            _ if round == 0 && square == 0 => out.push(c),
            _ => {}
        }
    }
    out
}

/// Strips a subtitle after `: `, ` - `, ` – `, or ` | ` when the main title has >= 3 chars.
pub fn strip_subtitle(title: &str) -> String {
    let clean = strip_brackets(title);
    for sep in [": ", " - ", " – ", " | "] {
        if let Some((head, _)) = clean.split_once(sep) {
            if head.trim().chars().count() >= 3 {
                return head.trim().to_string();
            }
        }
    }
    clean.trim().to_string()
}

fn fold_latin(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len() + 8);
    for c in raw.to_lowercase().chars() {
        match c {
            'ä' => out.push_str("ae"),
            'ö' => out.push_str("oe"),
            'ü' => out.push_str("ue"),
            'ß' => out.push_str("ss"),
            'á' | 'à' | 'â' | 'ã' | 'å' => out.push('a'),
            'é' | 'è' | 'ê' | 'ë' => out.push('e'),
            'í' | 'ì' | 'î' | 'ï' => out.push('i'),
            'ó' | 'ò' | 'ô' | 'õ' => out.push('o'),
            'ú' | 'ù' | 'û' => out.push('u'),
            'ñ' => out.push('n'),
            'ç' => out.push('c'),
            'ý' | 'ÿ' => out.push('y'),
            _ => out.push(c),
        }
    }
    out
}

/// Extracts an explicit series/volume number (1..=50) from a title so Band 1 and Band 2
/// are never falsely merged as duplicates.
pub fn extract_explicit_volume(raw: &str) -> Option<u32> {
    let lower = fold_latin(raw);
    for marker in ["band ", "teil ", "buch ", "book ", "volume ", "vol. ", "vol ", "#"] {
        if let Some(pos) = lower.find(marker) {
            let rest = lower[pos + marker.len()..].trim_start();
            let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
            if let Ok(n) = digits.parse::<u32>() {
                if (1..=50).contains(&n) {
                    return Some(n);
                }
            }
            let word: String = rest.chars().take_while(|c| c.is_ascii_alphabetic()).collect();
            let roman = match word.as_str() {
                "i" => Some(1),
                "ii" => Some(2),
                "iii" => Some(3),
                "iv" => Some(4),
                "v" => Some(5),
                "vi" => Some(6),
                "vii" => Some(7),
                "viii" => Some(8),
                "ix" => Some(9),
                "x" => Some(10),
                _ => None,
            };
            if roman.is_some() {
                return roman;
            }
        }
    }
    // Check standalone small trailing integer like "Dune 2" or "Klingen-Chronik 1: Erster Teil"
    // (never years like 1984 / 2024).
    for candidate in [strip_subtitle(raw), strip_brackets(raw)] {
        let last_word = candidate
            .split(|c: char| !c.is_alphanumeric())
            .rfind(|w| !w.is_empty());
        if let Some(w) = last_word {
            if w.len() <= 2 {
                if let Ok(n) = w.parse::<u32>() {
                    if (1..=50).contains(&n) {
                        return Some(n);
                    }
                }
            }
        }
    }
    None
}

/// Normalizes a book title into clean comparable tokens (stripped of brackets, edition noise,
/// umlauts, and leading articles).
pub fn normalize_match_tokens(raw: &str) -> Vec<String> {
    let folded = fold_latin(&strip_brackets(raw));
    let mut words: Vec<String> = folded
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .filter(|w| {
            !matches!(
                *w,
                "roman"
                    | "thriller"
                    | "krimi"
                    | "novel"
                    | "ebook"
                    | "ausgabe"
                    | "sonderausgabe"
                    | "taschenbuch"
                    | "hardcover"
                    | "edition"
                    | "german"
                    | "deutsch"
                    | "neuausgabe"
                    | "unabridged"
                    | "complete"
            )
        })
        .map(str::to_string)
        .collect();
    if words.len() > 1
        && matches!(
            words[0].as_str(),
            "der" | "die" | "das" | "the" | "a" | "an" | "ein" | "eine" | "le" | "la" | "les"
        )
    {
        words.remove(0);
    }
    words
}

pub fn normalize_match_title(raw: &str) -> String {
    normalize_match_tokens(raw).join(" ")
}

fn significant_words(tokens: &[String]) -> std::collections::HashSet<&str> {
    tokens
        .iter()
        .map(String::as_str)
        .filter(|w| {
            w.len() >= 2
                && !matches!(
                    *w,
                    "der" | "die" | "das" | "des" | "dem" | "den" | "ein" | "eine" | "einer"
                        | "und" | "oder" | "von" | "vom" | "im" | "in" | "am" | "an" | "zu"
                        | "zum" | "zur" | "fuer" | "mit" | "auf" | "aus" | "bei"
                        | "the" | "and" | "of" | "to" | "for" | "with" | "on" | "at" | "by"
                        | "band" | "teil" | "vol" | "volume" | "book" | "buch"
                )
        })
        .collect()
}

pub fn author_surnames(authors: &[String]) -> std::collections::HashSet<String> {
    let mut set = std::collections::HashSet::new();
    for raw in authors {
        for part in raw.split([';', '&']) {
            let trimmed = part.trim();
            if trimmed.is_empty() {
                continue;
            }
            let last = if let Some((before_comma, after_comma)) = trimmed.split_once(',') {
                // "Herbert, Frank" -> "Herbert"; if multiple comma-separated full names, take last word of both.
                if after_comma.trim().split_whitespace().count() >= 2 && before_comma.trim().split_whitespace().count() >= 2 {
                    for sub in trimmed.split(',') {
                        let lw = sub.trim().split_whitespace().last().unwrap_or("");
                        let norm: String = fold_latin(lw).chars().filter(|c| c.is_alphanumeric()).collect();
                        if norm.len() >= 2 {
                            set.insert(norm);
                        }
                    }
                    continue;
                }
                before_comma.trim()
            } else {
                trimmed.split_whitespace().last().unwrap_or(trimmed)
            };
            let norm: String = fold_latin(last).chars().filter(|c| c.is_alphanumeric()).collect();
            if norm.len() >= 2 {
                set.insert(norm);
            }
        }
    }
    set
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum AuthorMatch {
    BothMatch,
    OneMissing,
    Conflict,
}

fn compare_authors(a: &[String], b: &[String]) -> AuthorMatch {
    let sa = author_surnames(a);
    let sb = author_surnames(b);
    if sa.is_empty() || sb.is_empty() {
        return AuthorMatch::OneMissing;
    }
    if sa.iter().any(|x| sb.contains(x)) {
        AuthorMatch::BothMatch
    } else {
        AuthorMatch::Conflict
    }
}

/// Flexible, deterministic duplicate check based primarily on normalized title + author surname,
/// tolerating subtitles, brackets, edition labels, umlauts, and author name formatting, while
/// preventing false merges across different authors or different volume numbers.
pub fn books_likely_same(title_a: &str, authors_a: &[String], title_b: &str, authors_b: &[String]) -> bool {
    let auth = compare_authors(authors_a, authors_b);
    if auth == AuthorMatch::Conflict {
        return false;
    }
    if let (Some(va), Some(vb)) = (extract_explicit_volume(title_a), extract_explicit_volume(title_b)) {
        if va != vb {
            return false;
        }
    }

    let tok_a = normalize_match_tokens(title_a);
    let tok_b = normalize_match_tokens(title_b);
    let norm_a = tok_a.join(" ");
    let norm_b = tok_b.join(" ");
    if norm_a.len() < 3 || norm_b.len() < 3 {
        return auth == AuthorMatch::BothMatch && norm_a == norm_b && !norm_a.is_empty();
    }

    // 1. Exact normalized title match
    if norm_a == norm_b {
        return true;
    }

    let short_a = normalize_match_title(&strip_subtitle(title_a));
    let short_b = normalize_match_title(&strip_subtitle(title_b));
    if auth == AuthorMatch::BothMatch {
        if short_a.len() >= 4 && (short_a == short_b || short_a == norm_b) {
            return true;
        }
        if short_b.len() >= 4 && short_b == norm_a {
            return true;
        }
        // 2. Containment on longer titles by the same author (e.g. "Dune - Der Wüstenplanet" vs "Der Wüstenplanet")
        if norm_a.len() >= 5 && norm_b.len() >= 5 && (norm_a.contains(&norm_b) || norm_b.contains(&norm_a)) {
            return true;
        }
        // 3. Significant word-set overlap >= 75% by the same author
        let set_a = significant_words(&tok_a);
        let set_b = significant_words(&tok_b);
        let min_len = set_a.len().min(set_b.len());
        if min_len >= 2 {
            let shared = set_a.iter().filter(|w| set_b.contains(*w)).count();
            if shared * 4 >= min_len * 3 {
                return true;
            }
        }
    } else if short_a.len() >= 5 && short_a == short_b {
        return true;
    }

    false
}

/// Finds an existing book of this user by ISBN-13 or flexible title + author match.
/// Bücher anderer Nutzer zählen nie als Duplikat (strikte Isolation).
pub async fn find_duplicate(
    db: &SqlitePool,
    user_id: i64,
    title: &str,
    authors: &[String],
    isbn13: Option<&str>,
) -> AppResult<Option<String>> {
    if let Some(i13) = isbn13.map(str::trim).filter(|s| !s.is_empty()) {
        if let Some(id) = find_by_isbn(db, user_id, i13).await? {
            return Ok(Some(id));
        }
    }
    let clean_title = title.trim();
    if clean_title.is_empty() {
        return Ok(None);
    }

    let own_sql = format!("SELECT id, title, subtitle, authors FROM books b WHERE {}", crate::visibility::own("b", user_id));
    let rows: Vec<(String, String, Option<String>, String)> = sqlx::query_as(&own_sql).fetch_all(db).await?;

    let target_norm = normalize_match_title(clean_title);
    let mut fuzzy_hit: Option<String> = None;

    for (id, cand_title, cand_sub, cand_authors_json) in rows {
        let cand_authors = parse_authors(&cand_authors_json);
        let auth = compare_authors(authors, &cand_authors);
        if auth == AuthorMatch::Conflict {
            continue;
        }
        // Prefer exact normalized title match immediately.
        if !target_norm.is_empty() && normalize_match_title(&cand_title) == target_norm {
            if let (Some(va), Some(vb)) = (extract_explicit_volume(clean_title), extract_explicit_volume(&cand_title)) {
                if va != vb {
                    continue;
                }
            }
            return Ok(Some(id));
        }
        if fuzzy_hit.is_none() {
            let full_cand = match cand_sub.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                Some(sub) => format!("{cand_title}: {sub}"),
                None => cand_title.clone(),
            };
            if books_likely_same(clean_title, authors, &cand_title, &cand_authors)
                || books_likely_same(clean_title, authors, &full_cand, &cand_authors)
            {
                fuzzy_hit = Some(id);
            }
        }
    }
    Ok(fuzzy_hit)
}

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

/// Deserializes a JSON field into `Some(None)` when explicitly `null`, `Some(Some(v))` when present,
/// and `None` when omitted (used so partial updates preserve existing values).
fn deserialize_opt_opt<'de, T, D>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: serde::Deserializer<'de>,
{
    Ok(Some(Option::deserialize(deserializer)?))
}

#[derive(Debug, Deserialize, Default)]
pub struct ReadingInput {
    pub status: String,
    #[serde(default)]
    pub ownership: Option<String>,
    #[serde(default)]
    pub rating: Option<i64>,
    #[serde(default)]
    pub current_page: Option<i64>,
    #[serde(default)]
    pub current_chapter: Option<i64>,
    #[serde(default)]
    pub started_at: Option<String>,
    #[serde(default)]
    pub finished_at: Option<String>,
    #[serde(default)]
    pub notes: Option<String>,
    #[serde(default)]
    pub is_private: Option<bool>,
    #[serde(default, deserialize_with = "deserialize_opt_opt")]
    pub wishlist_rank: Option<Option<i64>>,
    #[serde(default, deserialize_with = "deserialize_opt_opt")]
    pub library_due_at: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_opt_opt")]
    pub lent_to: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_opt_opt")]
    pub lent_at: Option<Option<String>>,
}

#[derive(Debug, Serialize, FromRow)]
pub struct ReadingState {
    pub status: String,
    pub ownership: String,
    pub rating: Option<i64>,
    pub current_page: Option<i64>,
    pub current_chapter: Option<i64>,
    pub started_at: Option<String>,
    pub finished_at: Option<String>,
    pub notes: Option<String>,
    pub is_private: bool,
    pub wishlist_rank: Option<i64>,
    pub library_due_at: Option<String>,
    pub lent_to: Option<String>,
    pub lent_at: Option<String>,
    pub plan_target_date: Option<String>,
    pub plan_paused: bool,
}

pub async fn save_reading(db: &SqlitePool, user_id: i64, book_id: &str, input: ReadingInput) -> AppResult<ReadingState> {
    save_reading_inner(db, user_id, book_id, input, None).await
}

pub async fn save_reading_with_undo(
    db: &SqlitePool,
    user_id: i64,
    book_id: &str,
    input: ReadingInput,
    group_id: &str,
) -> AppResult<ReadingState> {
    save_reading_inner(db, user_id, book_id, input, Some(group_id)).await
}

async fn save_reading_inner(
    db: &SqlitePool,
    user_id: i64,
    book_id: &str,
    input: ReadingInput,
    undo_group_id: Option<&str>,
) -> AppResult<ReadingState> {
    use crate::util::{parse_date, today};

    let status = input.status.trim().to_ascii_lowercase();
    if !matches!(status.as_str(), "unread" | "reading" | "read" | "abandoned") {
        return Err(AppError::bad("Unbekannter Lesestatus."));
    }
    let ownership_override = match input.ownership.as_deref() {
        Some(raw) => Some(normalize_ownership(raw).ok_or_else(|| AppError::bad("Unbekannte Besitzart."))?),
        None => None,
    };
    if let Some(r) = input.rating {
        if !(2..=10).contains(&r) {
            return Err(AppError::bad("Die Bewertung muss zwischen 1 und 5 Sternen liegen."));
        }
    }
    if let Some(Some(wr)) = input.wishlist_rank {
        if !(1..=10).contains(&wr) {
            return Err(AppError::bad("Die Priorität muss zwischen 1 und 10 liegen."));
        }
    }
    if let Some(p) = input.current_page {
        if !(0..=100_000).contains(&p) {
            return Err(AppError::bad("Die aktuelle Seitenzahl ist ungültig."));
        }
    }
    let mut started = clean(input.started_at);
    let mut finished = clean(input.finished_at);
    for (label, value) in [("Beginn", &started), ("Ende", &finished)] {
        if let Some(v) = value {
            if parse_date(v).is_none() {
                return Err(AppError::bad(format!("Das Datum für {label} ist ungültig.")));
            }
        }
    }
    if status == "unread" {
        started = None;
        finished = None;
    }
    if status == "reading" && started.is_none() {
        started = Some(today());
    }
    if status == "read" && finished.is_none() {
        finished = Some(today());
    }
    if matches!(status.as_str(), "reading" | "abandoned") {
        finished = None;
    }
    if let (Some(s), Some(f)) = (started.as_deref().and_then(parse_date), finished.as_deref().and_then(parse_date)) {
        if f < s {
            return Err(AppError::bad("Das Enddatum liegt vor dem Beginn."));
        }
    }

    let page_count: Option<Option<i64>> = sqlx::query_scalar("SELECT page_count FROM books WHERE id = ?")
        .bind(book_id)
        .fetch_optional(db)
        .await?;
    let Some(book_pages) = page_count else {
        return Err(AppError::NotFound);
    };

    // Fetch previous state so we can track rating/status transitions and preserve omitted optional fields.
    #[derive(FromRow)]
    struct PrevState {
        status: String,
        ownership: String,
        current_page: Option<i64>,
        rating: Option<i64>,
        is_private: bool,
        wishlist_rank: Option<i64>,
        library_due_at: Option<String>,
        lent_to: Option<String>,
        lent_at: Option<String>,
    }
    let prev: Option<PrevState> = sqlx::query_as(
        "SELECT status, ownership, current_page, rating, is_private, wishlist_rank, library_due_at, lent_to, lent_at
         FROM reading_states WHERE user_id = ? AND book_id = ?",
    )
    .bind(user_id)
    .bind(book_id)
    .fetch_optional(db)
    .await?;

    let prev_status = prev.as_ref().map(|p| p.status.as_str()).unwrap_or("unread").to_string();
    let prev_ownership = prev.as_ref().map(|p| p.ownership.as_str()).unwrap_or("none").to_string();
    let prev_page = prev.as_ref().and_then(|p| p.current_page);
    let prev_rating = prev.as_ref().and_then(|p| p.rating);
    let next_private = input.is_private.unwrap_or_else(|| prev.as_ref().is_some_and(|p| p.is_private));
    let next_wishlist_rank = match input.wishlist_rank {
        Some(explicit) => explicit,
        None => prev.as_ref().and_then(|p| p.wishlist_rank),
    };
    let next_due = match input.library_due_at {
        Some(explicit) => {
            let cleaned = clean(explicit);
            if let Some(ref d) = cleaned {
                if parse_date(d).is_none() {
                    return Err(AppError::bad("Die Leihfrist ist ungültig (erwartet JJJJ-MM-TT)."));
                }
            }
            cleaned
        }
        None => prev.as_ref().and_then(|p| p.library_due_at.clone()),
    };
    let next_lent_to = match input.lent_to {
        Some(explicit) => clean(explicit).map(|s| s.chars().take(120).collect::<String>()),
        None => prev.as_ref().and_then(|p| p.lent_to.clone()),
    };
    let mut next_lent_at = match input.lent_at {
        Some(explicit) => {
            let cleaned = clean(explicit);
            if let Some(ref d) = cleaned {
                if parse_date(d).is_none() {
                    return Err(AppError::bad("Das Ausleihdatum ist ungültig (erwartet JJJJ-MM-TT)."));
                }
            }
            cleaned
        }
        None => prev.as_ref().and_then(|p| p.lent_at.clone()),
    };
    if next_lent_to.is_none() {
        next_lent_at = None;
    } else if next_lent_at.is_none() {
        next_lent_at = Some(today());
    }

    let current_page = match status.as_str() {
        "read" => book_pages.or(input.current_page),
        "unread" => None,
        _ => input.current_page,
    };

    let now = now_iso();
    let insert_ownership = ownership_override.unwrap_or("none");
    let state: ReadingState = sqlx::query_as(
        "INSERT INTO reading_states (user_id, book_id, status, ownership, rating, current_page, current_chapter,
                                     started_at, finished_at, notes, is_private, wishlist_rank,
                                     library_due_at, lent_to, lent_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, book_id) DO UPDATE SET
            status = excluded.status,
            ownership = CASE WHEN ? IS NOT NULL THEN ? ELSE reading_states.ownership END,
            rating = excluded.rating,
            current_page = excluded.current_page,
            current_chapter = COALESCE(excluded.current_chapter, reading_states.current_chapter),
            started_at = excluded.started_at, finished_at = excluded.finished_at,
            notes = excluded.notes,
            is_private = excluded.is_private,
            wishlist_rank = excluded.wishlist_rank,
            library_due_at = excluded.library_due_at,
            lent_to = excluded.lent_to,
            lent_at = excluded.lent_at,
            updated_at = excluded.updated_at
         RETURNING status, ownership, rating, current_page, current_chapter, started_at, finished_at, notes,
                   is_private, wishlist_rank, library_due_at, lent_to, lent_at, plan_target_date, plan_paused",
    )
    .bind(user_id)
    .bind(book_id)
    .bind(&status)
    .bind(insert_ownership)
    .bind(input.rating)
    .bind(current_page)
    .bind(input.current_chapter)
    .bind(&started)
    .bind(&finished)
    .bind(clean(input.notes))
    .bind(next_private)
    .bind(next_wishlist_rank)
    .bind(&next_due)
    .bind(&next_lent_to)
    .bind(&next_lent_at)
    .bind(&now)
    .bind(ownership_override)
    .bind(ownership_override)
    .fetch_one(db)
    .await?;

    if let Some(gid) = undo_group_id {
        if state.status != prev_status {
            record_undo_entry(
                db,
                user_id,
                gid,
                book_id,
                "status",
                Some(&prev_status),
                Some(&state.status),
                &now,
            )
            .await?;
        }
        if state.ownership != prev_ownership {
            record_undo_entry(
                db,
                user_id,
                gid,
                book_id,
                "ownership",
                Some(&prev_ownership),
                Some(&state.ownership),
                &now,
            )
            .await?;
        }
        if state.current_page != prev_page {
            let old_p = prev_page.map(|p| p.to_string());
            let new_p = state.current_page.map(|p| p.to_string());
            record_undo_entry(
                db,
                user_id,
                gid,
                book_id,
                "current_page",
                old_p.as_deref(),
                new_p.as_deref(),
                &now,
            )
            .await?;
        }
    }

    if state.rating != prev_rating {
        let _ = sqlx::query(
            "INSERT INTO rating_history (id, user_id, book_id, rating, changed_at) VALUES (?, ?, ?, ?, ?)",
        )
        .bind(new_id())
        .bind(user_id)
        .bind(book_id)
        .bind(state.rating)
        .bind(&now)
        .execute(db)
        .await;
    }

    // Auto-record a reading session when transitioning into 'read'.
    if state.status == "read" && prev_status != "read" {
        let already: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM reading_sessions
             WHERE user_id = ? AND book_id = ? AND COALESCE(finished_at, '') = COALESCE(?, '')",
        )
        .bind(user_id)
        .bind(book_id)
        .bind(&state.finished_at)
        .fetch_one(db)
        .await
        .unwrap_or(0);
        if already == 0 {
            let _ = sqlx::query(
                "INSERT INTO reading_sessions (id, user_id, book_id, started_at, finished_at, rating, notes, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, NULL, ?)",
            )
            .bind(new_id())
            .bind(user_id)
            .bind(book_id)
            .bind(&state.started_at)
            .bind(&state.finished_at)
            .bind(state.rating)
            .bind(&now)
            .execute(db)
            .await;
        }
    }

    if is_owned_in_library(&state.ownership) {
        let _ = crate::shelves::remove_from_wishlist(db, user_id, book_id).await;
    }
    if matches!(state.status.as_str(), "reading" | "read") {
        let _ = crate::shelves::remove_from_up_next(db, user_id, book_id).await;
    }

    Ok(state)
}

#[derive(Debug, Deserialize, Default)]
pub struct ReadingPlanInput {
    #[serde(default, deserialize_with = "deserialize_opt_opt")]
    pub target_date: Option<Option<String>>,
    #[serde(default)]
    pub paused: Option<bool>,
}

/// Setzt, verschiebt, pausiert oder entfernt den optionalen Leseplan des Nutzers für ein Buch.
pub async fn set_reading_plan(
    db: &SqlitePool,
    user_id: i64,
    book_id: &str,
    input: ReadingPlanInput,
) -> AppResult<ReadingState> {
    let exists: Option<i64> = sqlx::query_scalar("SELECT 1 FROM books WHERE id = ?")
        .bind(book_id)
        .fetch_optional(db)
        .await?;
    if exists.is_none() {
        return Err(AppError::NotFound);
    }

    let prev: Option<(Option<String>, bool)> = sqlx::query_as(
        "SELECT plan_target_date, plan_paused FROM reading_states WHERE user_id = ? AND book_id = ?",
    )
    .bind(user_id)
    .bind(book_id)
    .fetch_optional(db)
    .await?;

    let target_date_omitted = input.target_date.is_none();
    let next_target_date = match input.target_date {
        Some(explicit) => {
            let cleaned = clean(explicit);
            if let Some(ref d) = cleaned {
                if crate::util::parse_date(d).is_none() {
                    return Err(AppError::bad("Das Zieldatum ist ungültig (erwartet JJJJ-MM-TT)."));
                }
            }
            cleaned
        }
        None => prev.as_ref().and_then(|(d, _)| d.clone()),
    };

    let next_paused = if next_target_date.is_none() {
        if target_date_omitted && input.paused == Some(true) {
            return Err(AppError::bad("Für einen Leseplan ist ein Zieldatum erforderlich."));
        }
        false
    } else {
        input
            .paused
            .unwrap_or_else(|| prev.as_ref().is_some_and(|(_, p)| *p))
    };

    let now = now_iso();
    let state: ReadingState = sqlx::query_as(
        "INSERT INTO reading_states (user_id, book_id, status, plan_target_date, plan_paused, updated_at)
         VALUES (?, ?, 'unread', ?, ?, ?)
         ON CONFLICT(user_id, book_id) DO UPDATE SET
            plan_target_date = excluded.plan_target_date,
            plan_paused = excluded.plan_paused,
            updated_at = excluded.updated_at
         RETURNING status, ownership, rating, current_page, current_chapter, started_at, finished_at, notes,
                   is_private, wishlist_rank, library_due_at, lent_to, lent_at, plan_target_date, plan_paused",
    )
    .bind(user_id)
    .bind(book_id)
    .bind(&next_target_date)
    .bind(next_paused)
    .bind(&now)
    .fetch_one(db)
    .await?;

    Ok(state)
}

pub async fn create_session(
    db: &SqlitePool,
    user_id: i64,
    book_id: &str,
    input: SessionInput,
) -> AppResult<ReadingSession> {
    use crate::util::parse_date;

    let exists: Option<String> = sqlx::query_scalar("SELECT id FROM books WHERE id = ?")
        .bind(book_id)
        .fetch_optional(db)
        .await?;
    if exists.is_none() {
        return Err(AppError::NotFound);
    }

    let started = clean(input.started_at);
    let finished = clean(input.finished_at);
    for (label, value) in [("Beginn", &started), ("Ende", &finished)] {
        if let Some(v) = value {
            if parse_date(v).is_none() {
                return Err(AppError::bad(format!("Das Datum für {label} ist ungültig.")));
            }
        }
    }
    if let (Some(s), Some(f)) = (started.as_deref().and_then(parse_date), finished.as_deref().and_then(parse_date)) {
        if f < s {
            return Err(AppError::bad("Das Enddatum liegt vor dem Beginn."));
        }
    }
    if let Some(r) = input.rating {
        if !(2..=10).contains(&r) {
            return Err(AppError::bad("Die Bewertung muss zwischen 1 und 5 Sternen liegen."));
        }
    }
    let notes = clean(input.notes).map(|s| s.chars().take(1000).collect::<String>());
    let id = new_id();
    let now = now_iso();

    sqlx::query(
        "INSERT INTO reading_sessions (id, user_id, book_id, started_at, finished_at, rating, notes, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(user_id)
    .bind(book_id)
    .bind(&started)
    .bind(&finished)
    .bind(input.rating)
    .bind(&notes)
    .bind(&now)
    .execute(db)
    .await?;

    Ok(ReadingSession {
        id,
        started_at: started,
        finished_at: finished,
        rating: input.rating,
        notes,
        created_at: now,
    })
}

pub async fn delete_session(db: &SqlitePool, user_id: i64, book_id: &str, session_id: &str) -> AppResult<()> {
    let res = sqlx::query("DELETE FROM reading_sessions WHERE id = ? AND user_id = ? AND book_id = ?")
        .bind(session_id)
        .bind(user_id)
        .bind(book_id)
        .execute(db)
        .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    Ok(())
}

/// Archives the current completed read into reading_sessions (if not already recorded) and starts a fresh re-read.
pub async fn start_reread(db: &SqlitePool, user_id: i64, book_id: &str) -> AppResult<BookDetail> {
    use crate::util::today;

    let cur = summary(db, user_id, book_id).await?;
    let now = now_iso();
    if cur.status == "read" {
        let already: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM reading_sessions
             WHERE user_id = ? AND book_id = ? AND COALESCE(finished_at, '') = COALESCE(?, '')",
        )
        .bind(user_id)
        .bind(book_id)
        .bind(&cur.finished_at)
        .fetch_one(db)
        .await
        .unwrap_or(0);
        if already == 0 {
            let _ = sqlx::query(
                "INSERT INTO reading_sessions (id, user_id, book_id, started_at, finished_at, rating, notes, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, NULL, ?)",
            )
            .bind(new_id())
            .bind(user_id)
            .bind(book_id)
            .bind(&cur.started_at)
            .bind(&cur.finished_at)
            .bind(cur.rating)
            .bind(&now)
            .execute(db)
            .await;
        }
    }

    let start_day = today();
    sqlx::query(
        "INSERT INTO reading_states (user_id, book_id, status, started_at, finished_at, current_page, updated_at)
         VALUES (?, ?, 'reading', ?, NULL, 0, ?)
         ON CONFLICT(user_id, book_id) DO UPDATE SET
            status = 'reading',
            started_at = excluded.started_at,
            finished_at = NULL,
            current_page = 0,
            updated_at = excluded.updated_at",
    )
    .bind(user_id)
    .bind(book_id)
    .bind(&start_day)
    .bind(&now)
    .execute(db)
    .await?;

    detail(db, user_id, book_id).await
}

/// Builds a standards-compliant RFC 5545 .ics calendar reminder for a library due date.
pub fn build_due_ics(book: &BookDetail) -> AppResult<String> {
    let due_str = book
        .summary
        .library_due_at
        .as_deref()
        .ok_or_else(|| AppError::bad("Für dieses Buch ist keine Leihfrist hinterlegt."))?;
    let due = crate::util::parse_date(due_str)
        .ok_or_else(|| AppError::bad("Ungültiges Leihfrist-Datum."))?;
    let next_day = due
        .succ_opt()
        .unwrap_or(due);
    let dtstart = due.format("%Y%m%d");
    let dtend = next_day.format("%Y%m%d");
    let dtstamp = chrono::Utc::now().format("%Y%m%dT%H%M%SZ");
    let escape = |s: &str| {
        s.replace('\\', "\\\\")
            .replace(';', "\\;")
            .replace(',', "\\,")
            .replace('\n', "\\n")
    };
    let authors = if book.summary.authors.is_empty() {
        String::new()
    } else {
        format!(" ({})", book.summary.authors.join(", "))
    };
    let summary = escape(&format!("Bücherei-Rückgabe: {}{}", book.summary.title, authors));
    let desc = escape(&format!(
        "Leihfrist für {} endet am {}.",
        book.summary.title, due_str
    ));
    Ok(format!(
        "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Bibliothek//Leihfrist//DE\r\nCALSCALE:GREGORIAN\r\nBEGIN:VEVENT\r\nUID:due-{}@bibliothek.local\r\nDTSTAMP:{dtstamp}\r\nDTSTART;VALUE=DATE:{dtstart}\r\nDTEND;VALUE=DATE:{dtend}\r\nSUMMARY:{summary}\r\nDESCRIPTION:{desc}\r\nBEGIN:VALARM\r\nTRIGGER:-P2D\r\nACTION:DISPLAY\r\nDESCRIPTION:{summary}\r\nEND:VALARM\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n",
        book.summary.id
    ))
}

/// Sets per-user physical/digital/library ownership without modifying reading progress or notes.
pub async fn set_ownership(db: &SqlitePool, user_id: i64, book_id: &str, raw_ownership: &str) -> AppResult<()> {
    set_ownership_inner(db, user_id, book_id, raw_ownership, None).await
}

pub async fn set_ownership_with_undo(
    db: &SqlitePool,
    user_id: i64,
    book_id: &str,
    raw_ownership: &str,
    group_id: &str,
) -> AppResult<()> {
    set_ownership_inner(db, user_id, book_id, raw_ownership, Some(group_id)).await
}

async fn set_ownership_inner(
    db: &SqlitePool,
    user_id: i64,
    book_id: &str,
    raw_ownership: &str,
    undo_group_id: Option<&str>,
) -> AppResult<()> {
    let ownership = normalize_ownership(raw_ownership)
        .ok_or_else(|| AppError::bad("Unbekannte Besitzart (none, physical, digital, both, library)."))?;
    let prev_ownership: Option<String> = sqlx::query_scalar(
        "SELECT ownership FROM reading_states WHERE user_id = ? AND book_id = ?",
    )
    .bind(user_id)
    .bind(book_id)
    .fetch_optional(db)
    .await?;
    let old_own = prev_ownership.unwrap_or_else(|| "none".to_string());
    let now = now_iso();
    sqlx::query(
        "INSERT INTO reading_states (user_id, book_id, status, ownership, updated_at)
         VALUES (?, ?, 'unread', ?, ?)
         ON CONFLICT(user_id, book_id) DO UPDATE SET
            ownership = excluded.ownership,
            updated_at = excluded.updated_at",
    )
    .bind(user_id)
    .bind(book_id)
    .bind(ownership)
    .bind(&now)
    .execute(db)
    .await?;
    if let Some(gid) = undo_group_id {
        if ownership != old_own {
            record_undo_entry(
                db,
                user_id,
                gid,
                book_id,
                "ownership",
                Some(&old_own),
                Some(ownership),
                &now,
            )
            .await?;
        }
    }
    if is_owned_in_library(ownership) {
        let _ = crate::shelves::remove_from_wishlist(db, user_id, book_id).await;
    }
    Ok(())
}

// ─── UNDO LOG (T24) ───

#[derive(Debug, Clone, Serialize)]
pub struct UndoConflict {
    pub book_id: String,
    pub title: Option<String>,
    pub reason: String,
    pub updated_at: Option<String>,
    pub last_device: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct UndoReport {
    pub group_id: Option<String>,
    pub restored_count: usize,
    pub restored_book_ids: Vec<String>,
    pub conflicts: Vec<UndoConflict>,
}

pub async fn record_undo_entry(
    db: &SqlitePool,
    user_id: i64,
    group_id: &str,
    book_id: &str,
    field: &str,
    old_value: Option<&str>,
    new_value: Option<&str>,
    created_at: &str,
) -> AppResult<()> {
    sqlx::query(
        "INSERT INTO book_undo_log (user_id, group_id, book_id, field, old_value, new_value, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(user_id)
    .bind(group_id)
    .bind(book_id)
    .bind(field)
    .bind(old_value)
    .bind(new_value)
    .bind(created_at)
    .execute(db)
    .await?;
    Ok(())
}

pub async fn get_user_book_shelf_ids(db: &SqlitePool, user_id: i64, book_id: &str) -> AppResult<Vec<String>> {
    let rows: Vec<String> = sqlx::query_scalar(
        "SELECT sb.shelf_id
         FROM shelf_books sb
         JOIN shelves s ON s.id = sb.shelf_id
         WHERE sb.book_id = ? AND s.user_id = ?
         ORDER BY sb.shelf_id ASC",
    )
    .bind(book_id)
    .bind(user_id)
    .fetch_all(db)
    .await?;
    Ok(rows)
}

pub async fn get_user_book_ownership(db: &SqlitePool, user_id: i64, book_id: &str) -> AppResult<String> {
    let own: Option<String> = sqlx::query_scalar(
        "SELECT ownership FROM reading_states WHERE user_id = ? AND book_id = ?",
    )
    .bind(user_id)
    .bind(book_id)
    .fetch_optional(db)
    .await?;
    Ok(own.unwrap_or_else(|| "none".to_string()))
}

pub async fn record_shelves_undo(
    db: &SqlitePool,
    user_id: i64,
    group_id: &str,
    book_id: &str,
    old_shelves: &[String],
    new_shelves: &[String],
    created_at: &str,
) -> AppResult<()> {
    let mut old_sorted = old_shelves.to_vec();
    old_sorted.sort();
    old_sorted.dedup();
    let mut new_sorted = new_shelves.to_vec();
    new_sorted.sort();
    new_sorted.dedup();
    if old_sorted == new_sorted {
        return Ok(());
    }
    let old_json = serde_json::to_string(&old_sorted).unwrap_or_else(|_| "[]".into());
    let new_json = serde_json::to_string(&new_sorted).unwrap_or_else(|_| "[]".into());
    record_undo_entry(
        db,
        user_id,
        group_id,
        book_id,
        "shelves",
        Some(&old_json),
        Some(&new_json),
        created_at,
    )
    .await
}

fn undo_field_priority(field: &str) -> u8 {
    match field {
        "status" => 0,
        "ownership" => 1,
        "current_page" => 2,
        "shelves" => 3,
        _ => 4,
    }
}

pub async fn undo_last_change(
    pool: &SqlitePool,
    user_id: i64,
    group_id: Option<String>,
) -> AppResult<UndoReport> {
    let target_group: Option<String> = match group_id.map(|g| g.trim().to_string()).filter(|g| !g.is_empty()) {
        Some(g) => {
            sqlx::query_scalar(
                "SELECT group_id FROM book_undo_log WHERE user_id = ? AND group_id = ? LIMIT 1",
            )
            .bind(user_id)
            .bind(&g)
            .fetch_optional(pool)
            .await?
        }
        None => {
            sqlx::query_scalar(
                "SELECT group_id FROM book_undo_log WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 1",
            )
            .bind(user_id)
            .fetch_optional(pool)
            .await?
        }
    };

    let Some(gid) = target_group else {
        return Ok(UndoReport {
            group_id: None,
            restored_count: 0,
            restored_book_ids: Vec::new(),
            conflicts: Vec::new(),
        });
    };

    #[derive(FromRow)]
    struct UndoRow {
        id: i64,
        book_id: String,
        field: String,
        old_value: Option<String>,
        created_at: String,
    }

    let rows: Vec<UndoRow> = sqlx::query_as(
        "SELECT id, book_id, field, old_value, created_at
         FROM book_undo_log
         WHERE user_id = ? AND group_id = ?
         ORDER BY id ASC",
    )
    .bind(user_id)
    .bind(&gid)
    .fetch_all(pool)
    .await?;

    let mut per_book: Vec<(String, Vec<UndoRow>)> = Vec::new();
    for row in rows {
        if let Some((_, list)) = per_book.iter_mut().find(|(bid, _)| *bid == row.book_id) {
            list.push(row);
        } else {
            let bid = row.book_id.clone();
            per_book.push((bid, vec![row]));
        }
    }

    let mut restored_book_ids: Vec<String> = Vec::new();
    let mut conflicts: Vec<UndoConflict> = Vec::new();

    for (book_id, mut entries) in per_book {
        let title: Option<String> = sqlx::query_scalar("SELECT title FROM books WHERE id = ?")
            .bind(&book_id)
            .fetch_optional(pool)
            .await?;

        if title.is_none() || crate::visibility::ensure_accessible(pool, user_id, &book_id).await.is_err() {
            conflicts.push(UndoConflict {
                book_id,
                title,
                reason: "Das Buch ist nicht mehr verfügbar oder nicht mehr freigegeben.".into(),
                updated_at: None,
                last_device: None,
            });
            continue;
        }

        let ref_created_at = entries
            .iter()
            .map(|e| e.created_at.as_str())
            .max()
            .unwrap_or("")
            .to_string();
        let undo_ts = chrono::DateTime::parse_from_rfc3339(ref_created_at.trim())
            .ok()
            .map(|dt| dt.timestamp());

        // 1. Check reading_states.updated_at for newer updates after created_at.
        let rs_updated_at: Option<String> = sqlx::query_scalar(
            "SELECT updated_at FROM reading_states WHERE user_id = ? AND book_id = ?",
        )
        .bind(user_id)
        .bind(&book_id)
        .fetch_optional(pool)
        .await?;

        if let Some(ref rs_upd) = rs_updated_at {
            if server_is_newer(rs_upd, &ref_created_at) {
                conflicts.push(UndoConflict {
                    book_id,
                    title,
                    reason: "Der Lesestand wurde nach dieser Änderung erneut aktualisiert.".into(),
                    updated_at: Some(rs_upd.clone()),
                    last_device: None,
                });
                continue;
            }
        }

        // 2. Check koreader_sync_history for newer device sync after created_at.
        let hist_newer: Option<(String, i64, String)> = sqlx::query_as(
            "SELECT device, timestamp, created_at
             FROM koreader_sync_history
             WHERE user_id = ?
               AND (book_id = ? OR document IN (
                   SELECT h.koreader_hash FROM book_file_hashes h JOIN book_files f ON f.id = h.book_file_id WHERE f.book_id = ?
               ))
             ORDER BY timestamp DESC, created_at DESC
             LIMIT 1",
        )
        .bind(user_id)
        .bind(&book_id)
        .bind(&book_id)
        .fetch_optional(pool)
        .await?;

        if let Some((dev, ts, ks_created)) = hist_newer {
            let newer_by_iso = server_is_newer(&ks_created, &ref_created_at);
            let newer_by_ts = undo_ts.is_some_and(|u| ts > u);
            if newer_by_iso || newer_by_ts {
                let clean_dev = if dev.trim().is_empty() {
                    "KOReader".to_string()
                } else {
                    dev.trim().to_string()
                };
                conflicts.push(UndoConflict {
                    book_id,
                    title,
                    reason: format!("Neuerer Sync-Stand von {} vorhanden.", clean_dev),
                    updated_at: Some(ks_created),
                    last_device: Some(clean_dev),
                });
                continue;
            }
        }

        // 3. Check koreader_sync active row for newer timestamp after created_at.
        let sync_newer: Option<(String, i64)> = sqlx::query_as(
            "SELECT ks.device, ks.timestamp
             FROM koreader_sync ks
             JOIN book_file_hashes bfh ON bfh.koreader_hash = ks.document JOIN book_files bf ON bf.id = bfh.book_file_id
             WHERE ks.user_id = ? AND bf.book_id = ?
             ORDER BY ks.timestamp DESC
             LIMIT 1",
        )
        .bind(user_id)
        .bind(&book_id)
        .fetch_optional(pool)
        .await?;

        if let Some((dev, ts)) = sync_newer {
            if undo_ts.is_some_and(|u| ts > u) {
                let clean_dev = if dev.trim().is_empty() {
                    "KOReader".to_string()
                } else {
                    dev.trim().to_string()
                };
                conflicts.push(UndoConflict {
                    book_id,
                    title,
                    reason: format!("Neuerer KOReader-Stand von {} vorhanden.", clean_dev),
                    updated_at: rs_updated_at,
                    last_device: Some(clean_dev),
                });
                continue;
            }
        }

        entries.sort_by_key(|e| (undo_field_priority(&e.field), e.id));
        let now = now_iso();
        let today_str = crate::util::today();
        let mut tx = pool.begin().await?;

        for entry in &entries {
            match entry.field.as_str() {
                "status" => {
                    let old_status = entry.old_value.as_deref().unwrap_or("unread");
                    match old_status {
                        "unread" => {
                            sqlx::query(
                                "INSERT INTO reading_states (user_id, book_id, status, started_at, finished_at, current_page, updated_at)
                                 VALUES (?, ?, 'unread', NULL, NULL, NULL, ?)
                                 ON CONFLICT(user_id, book_id) DO UPDATE SET
                                    status = 'unread',
                                    started_at = NULL,
                                    finished_at = NULL,
                                    current_page = NULL,
                                    updated_at = excluded.updated_at",
                            )
                            .bind(user_id)
                            .bind(&book_id)
                            .bind(&now)
                            .execute(&mut *tx)
                            .await?;
                        }
                        "reading" => {
                            sqlx::query(
                                "INSERT INTO reading_states (user_id, book_id, status, started_at, finished_at, updated_at)
                                 VALUES (?, ?, 'reading', ?, NULL, ?)
                                 ON CONFLICT(user_id, book_id) DO UPDATE SET
                                    status = 'reading',
                                    started_at = COALESCE(reading_states.started_at, excluded.started_at),
                                    finished_at = NULL,
                                    updated_at = excluded.updated_at",
                            )
                            .bind(user_id)
                            .bind(&book_id)
                            .bind(&today_str)
                            .bind(&now)
                            .execute(&mut *tx)
                            .await?;
                        }
                        "abandoned" => {
                            sqlx::query(
                                "INSERT INTO reading_states (user_id, book_id, status, finished_at, updated_at)
                                 VALUES (?, ?, 'abandoned', NULL, ?)
                                 ON CONFLICT(user_id, book_id) DO UPDATE SET
                                    status = 'abandoned',
                                    finished_at = NULL,
                                    updated_at = excluded.updated_at",
                            )
                            .bind(user_id)
                            .bind(&book_id)
                            .bind(&now)
                            .execute(&mut *tx)
                            .await?;
                        }
                        "read" => {
                            sqlx::query(
                                "INSERT INTO reading_states (user_id, book_id, status, finished_at, updated_at)
                                 VALUES (?, ?, 'read', ?, ?)
                                 ON CONFLICT(user_id, book_id) DO UPDATE SET
                                    status = 'read',
                                    finished_at = COALESCE(reading_states.finished_at, excluded.finished_at),
                                    updated_at = excluded.updated_at",
                            )
                            .bind(user_id)
                            .bind(&book_id)
                            .bind(&today_str)
                            .bind(&now)
                            .execute(&mut *tx)
                            .await?;
                        }
                        _ => {}
                    }
                }
                "ownership" => {
                    let old_own = entry
                        .old_value
                        .as_deref()
                        .and_then(normalize_ownership)
                        .unwrap_or("none");
                    sqlx::query(
                        "INSERT INTO reading_states (user_id, book_id, status, ownership, updated_at)
                         VALUES (?, ?, 'unread', ?, ?)
                         ON CONFLICT(user_id, book_id) DO UPDATE SET
                            ownership = excluded.ownership,
                            updated_at = excluded.updated_at",
                    )
                    .bind(user_id)
                    .bind(&book_id)
                    .bind(old_own)
                    .bind(&now)
                    .execute(&mut *tx)
                    .await?;
                }
                "current_page" => {
                    let old_page: Option<i64> = entry
                        .old_value
                        .as_deref()
                        .and_then(|s| s.trim().parse::<i64>().ok());
                    sqlx::query(
                        "INSERT INTO reading_states (user_id, book_id, status, current_page, updated_at)
                         VALUES (?, ?, 'unread', ?, ?)
                         ON CONFLICT(user_id, book_id) DO UPDATE SET
                            current_page = excluded.current_page,
                            updated_at = excluded.updated_at",
                    )
                    .bind(user_id)
                    .bind(&book_id)
                    .bind(old_page)
                    .bind(&now)
                    .execute(&mut *tx)
                    .await?;
                }
                "shelves" => {
                    let old_shelves: Vec<String> = entry
                        .old_value
                        .as_deref()
                        .and_then(|s| serde_json::from_str(s).ok())
                        .unwrap_or_default();
                    sqlx::query(
                        "DELETE FROM shelf_books
                         WHERE book_id = ? AND shelf_id IN (SELECT id FROM shelves WHERE user_id = ?)",
                    )
                    .bind(&book_id)
                    .bind(user_id)
                    .execute(&mut *tx)
                    .await?;
                    for sid in old_shelves {
                        sqlx::query(
                            "INSERT OR IGNORE INTO shelf_books (shelf_id, book_id, added_at)
                             SELECT id, ?, ? FROM shelves WHERE id = ? AND user_id = ?",
                        )
                        .bind(&book_id)
                        .bind(&now)
                        .bind(&sid)
                        .bind(user_id)
                        .execute(&mut *tx)
                        .await?;
                    }
                }
                _ => {}
            }

            sqlx::query("DELETE FROM book_undo_log WHERE id = ? AND user_id = ?")
                .bind(entry.id)
                .bind(user_id)
                .execute(&mut *tx)
                .await?;
        }

        tx.commit().await?;
        restored_book_ids.push(book_id);
    }

    Ok(UndoReport {
        group_id: Some(gid),
        restored_count: restored_book_ids.len(),
        restored_book_ids,
        conflicts,
    })
}

/// Sets per-user private flag without modifying reading progress or notes.
pub async fn set_private(db: &SqlitePool, user_id: i64, book_id: &str, is_private: bool) -> AppResult<()> {
    sqlx::query(
        "INSERT INTO reading_states (user_id, book_id, status, is_private, updated_at)
         VALUES (?, ?, 'unread', ?, ?)
         ON CONFLICT(user_id, book_id) DO UPDATE SET
            is_private = excluded.is_private,
            updated_at = excluded.updated_at",
    )
    .bind(user_id)
    .bind(book_id)
    .bind(is_private)
    .bind(now_iso())
    .execute(db)
    .await?;
    Ok(())
}

/// Upgrades per-user ownership to 'digital' (or 'both' if already 'physical') when an e-book file is attached.
/// Also removes the book from the user's wishlist since it is now in the library.
pub async fn mark_digital_owned(db: &SqlitePool, user_id: i64, book_id: &str) -> AppResult<()> {
    sqlx::query(
        "INSERT INTO reading_states (user_id, book_id, status, ownership, updated_at)
         VALUES (?, ?, 'unread', 'digital', ?)
         ON CONFLICT(user_id, book_id) DO UPDATE SET
            ownership = CASE
                WHEN reading_states.ownership = 'physical' THEN 'both'
                WHEN reading_states.ownership IN ('none', 'library') THEN 'digital'
                ELSE reading_states.ownership
            END,
            updated_at = excluded.updated_at",
    )
    .bind(user_id)
    .bind(book_id)
    .bind(now_iso())
    .execute(db)
    .await?;
    let _ = crate::shelves::remove_from_wishlist(db, user_id, book_id).await;
    Ok(())
}

/// Upgrades per-user ownership to 'physical' (or 'both' if already 'digital' or files exist).
/// Also removes the book from the user's wishlist since it is now owned.
pub async fn mark_physical_owned(db: &SqlitePool, user_id: i64, book_id: &str) -> AppResult<()> {
    let has_file: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM book_files WHERE book_id = ?")
        .bind(book_id)
        .fetch_one(db)
        .await
        .unwrap_or(0);
    let insert_own = if has_file > 0 { "both" } else { "physical" };
    sqlx::query(
        "INSERT INTO reading_states (user_id, book_id, status, ownership, updated_at)
         VALUES (?, ?, 'unread', ?, ?)
         ON CONFLICT(user_id, book_id) DO UPDATE SET
            ownership = CASE
                WHEN reading_states.ownership IN ('digital', 'both') OR ? > 0 THEN 'both'
                ELSE 'physical'
            END,
            updated_at = excluded.updated_at",
    )
    .bind(user_id)
    .bind(book_id)
    .bind(insert_own)
    .bind(now_iso())
    .bind(has_file)
    .execute(db)
    .await?;
    let _ = crate::shelves::remove_from_wishlist(db, user_id, book_id).await;
    Ok(())
}

/// Updates only the chapter/page reading position (called by the built-in EPUB reader).
/// Gespeicherter Reader-Fortschritt eines Nutzers für ein Buch.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct ReaderProgressState {
    pub current_chapter: Option<i64>,
    pub current_page: Option<i64>,
    pub updated_at: Option<String>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum ReaderProgressOutcome {
    Saved(ReaderProgressState),
    /// Auf dem Server liegt ein neuerer, abweichender Stand (z. B. von KOReader).
    Conflict(ReaderProgressState),
}

async fn load_reader_progress(db: &SqlitePool, user_id: i64, book_id: &str) -> AppResult<Option<ReaderProgressState>> {
    let row: Option<(Option<i64>, Option<i64>, String)> = sqlx::query_as(
        "SELECT current_chapter, current_page, updated_at FROM reading_states WHERE user_id = ? AND book_id = ?",
    )
    .bind(user_id)
    .bind(book_id)
    .fetch_optional(db)
    .await?;
    Ok(row.map(|(current_chapter, current_page, updated_at)| ReaderProgressState {
        current_chapter,
        current_page,
        updated_at: Some(updated_at),
    }))
}

/// true, wenn `server` zeitlich nach `client` liegt. Unlesbare Werte gelten nicht als neuer.
fn server_is_newer(server: &str, client: &str) -> bool {
    match (
        chrono::DateTime::parse_from_rfc3339(server.trim()),
        chrono::DateTime::parse_from_rfc3339(client.trim()),
    ) {
        (Ok(s), Ok(c)) => s > c,
        _ => false,
    }
}

/// Explizites Speichern des Reader-Fortschritts (T07).
///
/// `client_updated_at` ist der Zeitpunkt, zu dem der Client den Stand erzeugt
/// hat (bei Offline-Updates der Zeitpunkt des Lesens). Ist der Serverstand
/// neuer und zeigt auf ein anderes Kapitel, wird nicht überschrieben, sondern
/// ein Konflikt gemeldet. `force` überschreibt bewusst.
pub async fn save_reader_progress_checked(
    db: &SqlitePool,
    user_id: i64,
    book_id: &str,
    chapter: i64,
    total_chapters: i64,
    client_updated_at: Option<&str>,
    force: bool,
) -> AppResult<ReaderProgressOutcome> {
    if !force {
        if let (Some(current), Some(client)) = (load_reader_progress(db, user_id, book_id).await?, client_updated_at) {
            let newer = current.updated_at.as_deref().is_some_and(|u| server_is_newer(u, client));
            let differs = current.current_chapter.is_some_and(|c| c != chapter);
            if newer && differs {
                return Ok(ReaderProgressOutcome::Conflict(current));
            }
        }
    }
    save_reader_progress(db, user_id, book_id, chapter, total_chapters).await?;
    let saved = load_reader_progress(db, user_id, book_id)
        .await?
        .ok_or_else(|| AppError::Internal(anyhow::anyhow!("Fortschritt nach dem Speichern nicht gefunden")))?;
    Ok(ReaderProgressOutcome::Saved(saved))
}

pub async fn save_reader_progress(
    db: &SqlitePool,
    user_id: i64,
    book_id: &str,
    chapter: i64,
    total_chapters: i64,
) -> AppResult<()> {
    use crate::util::today;
    let book_pages: Option<Option<i64>> = sqlx::query_scalar("SELECT page_count FROM books WHERE id = ?")
        .bind(book_id)
        .fetch_optional(db)
        .await?;
    let Some(pages) = book_pages else {
        return Err(AppError::NotFound);
    };
    let est_page = pages.map(|p| {
        if total_chapters <= 1 {
            p
        } else {
            (((chapter + 1) as f64 / total_chapters as f64) * p as f64).round().clamp(1.0, p as f64) as i64
        }
    });
    let now = now_iso();
    let today_str = today();
    sqlx::query(
        "INSERT INTO reading_states (user_id, book_id, status, current_page, current_chapter, started_at, updated_at)
         VALUES (?, ?, 'reading', ?, ?, ?, ?)
         ON CONFLICT(user_id, book_id) DO UPDATE SET
            status = CASE WHEN reading_states.status = 'unread' THEN 'reading' ELSE reading_states.status END,
            started_at = COALESCE(reading_states.started_at, excluded.started_at),
            current_page = COALESCE(excluded.current_page, reading_states.current_page),
            current_chapter = excluded.current_chapter,
            updated_at = excluded.updated_at",
    )
    .bind(user_id)
    .bind(book_id)
    .bind(est_page)
    .bind(chapter)
    .bind(&today_str)
    .bind(&now)
    .execute(db)
    .await?;
    let _ = crate::shelves::remove_from_up_next(db, user_id, book_id).await;
    Ok(())
}

/// Ensures every book on a user's "Kindle" shelf OR with attached e-book files (and without
/// a "Physisch" tag) is automatically marked 'digital' (or 'both' if also physical).
pub async fn sync_kindle_digital_ownership(db: &SqlitePool) -> AppResult<()> {
    let now = now_iso();
    let mut tx = db.begin().await?;

    // 1. Books explicitly on a "Physisch" shelf -> physical (or both if files exist)
    sqlx::query(
        "INSERT INTO reading_states (user_id, book_id, status, ownership, updated_at)
         SELECT DISTINCT s.user_id, sb.book_id, 'unread',
                CASE WHEN EXISTS (SELECT 1 FROM book_files bf WHERE bf.book_id = sb.book_id)
                     THEN 'both' ELSE 'physical' END,
                ?
         FROM shelf_books sb
         JOIN shelves s ON s.id = sb.shelf_id
         WHERE LOWER(TRIM(s.name)) IN ('physisch', 'physical')
         ON CONFLICT(user_id, book_id) DO UPDATE SET
             ownership = CASE
                 WHEN reading_states.ownership IN ('digital', 'both')
                      OR EXISTS (SELECT 1 FROM book_files bf WHERE bf.book_id = reading_states.book_id)
                 THEN 'both'
                 ELSE 'physical'
             END,
             updated_at = excluded.updated_at
         WHERE reading_states.ownership != CASE
                 WHEN reading_states.ownership IN ('digital', 'both')
                      OR EXISTS (SELECT 1 FROM book_files bf WHERE bf.book_id = reading_states.book_id)
                 THEN 'both'
                 ELSE 'physical'
             END",
    )
    .bind(&now)
    .execute(&mut *tx)
    .await?;

    // 2. Books on a user's "Kindle" shelf -> digital (or both if physical)
    sqlx::query(
        "INSERT INTO reading_states (user_id, book_id, status, ownership, updated_at)
         SELECT DISTINCT s.user_id, sb.book_id, 'unread', 'digital', ?
         FROM shelf_books sb
         JOIN shelves s ON s.id = sb.shelf_id
         WHERE LOWER(TRIM(s.name)) = 'kindle'
         ON CONFLICT(user_id, book_id) DO UPDATE SET
             ownership = CASE
                 WHEN reading_states.ownership = 'physical' THEN 'both'
                 WHEN reading_states.ownership IN ('none', 'library') THEN 'digital'
                 ELSE reading_states.ownership
             END,
             updated_at = excluded.updated_at
         WHERE reading_states.ownership IN ('physical', 'none', 'library')",
    )
    .bind(&now)
    .execute(&mut *tx)
    .await?;

    // 3. Books with attached files and without a physical ownership/tag -> automatically 'digital'
    sqlx::query(
        "INSERT INTO reading_states (user_id, book_id, status, ownership, updated_at)
         SELECT u.id, b.id, 'unread', 'digital', ?
         FROM users u
         JOIN books b ON EXISTS (SELECT 1 FROM book_files bf WHERE bf.book_id = b.id)
         LEFT JOIN reading_states rs ON rs.user_id = u.id AND rs.book_id = b.id
         WHERE COALESCE(rs.ownership, 'none') NOT IN ('digital', 'both', 'physical', 'library')
           AND NOT EXISTS (
               SELECT 1 FROM shelf_books sb
               JOIN shelves s ON s.id = sb.shelf_id
               WHERE s.user_id = u.id
                 AND sb.book_id = b.id
                 AND LOWER(TRIM(s.name)) IN ('physisch', 'physical')
           )
         ON CONFLICT(user_id, book_id) DO UPDATE SET
             ownership = CASE
                 WHEN reading_states.ownership = 'physical' THEN 'both'
                 WHEN reading_states.ownership IN ('none', 'library') THEN 'digital'
                 ELSE reading_states.ownership
             END,
             updated_at = excluded.updated_at
         WHERE reading_states.ownership IN ('physical', 'none', 'library')",
    )
    .bind(&now)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    let _ = crate::shelves::prune_owned_from_wishlists(db).await;
    Ok(())
}

// ─── INTERACTIVE LOOSE DUPLICATE FINDER & MERGE ───

#[derive(Debug, Serialize)]
pub struct DuplicateCandidate {
    pub book_a: BookSummary,
    pub book_b: BookSummary,
    pub reason: String,
    pub score: u8,
}

fn dice_bigrams(a: &str, b: &str) -> f64 {
    let ca: Vec<char> = a.chars().collect();
    let cb: Vec<char> = b.chars().collect();
    if ca.len() < 2 || cb.len() < 2 {
        return 0.0;
    }
    let mut map: std::collections::HashMap<(char, char), i32> = std::collections::HashMap::new();
    for w in ca.windows(2) {
        *map.entry((w[0], w[1])).or_insert(0) += 1;
    }
    let mut overlap = 0usize;
    for w in cb.windows(2) {
        if let Some(cnt) = map.get_mut(&(w[0], w[1])) {
            if *cnt > 0 {
                *cnt -= 1;
                overlap += 1;
            }
        }
    }
    (2.0 * overlap as f64) / ((ca.len() - 1 + cb.len() - 1) as f64)
}

fn loose_title_duplicate_score(title_a: &str, title_b: &str) -> Option<(u8, &'static str)> {
    let tok_a = normalize_match_tokens(title_a);
    let tok_b = normalize_match_tokens(title_b);
    let norm_a = tok_a.join(" ");
    let norm_b = tok_b.join(" ");
    if norm_a.len() < 3 || norm_b.len() < 3 {
        return None;
    }
    if norm_a == norm_b {
        return Some((98, "Gleicher Titel"));
    }
    let short_a = normalize_match_title(&strip_subtitle(title_a));
    let short_b = normalize_match_title(&strip_subtitle(title_b));
    if short_a.len() >= 4 && (short_a == short_b || short_a == norm_b) {
        return Some((92, "Gleicher Haupttitel"));
    }
    if short_b.len() >= 4 && short_b == norm_a {
        return Some((92, "Gleicher Haupttitel"));
    }
    if norm_a.len() >= 4 && norm_b.len() >= 4 && (norm_a.contains(&norm_b) || norm_b.contains(&norm_a)) {
        return Some((84, "Titel enthält Titel"));
    }
    let set_a = significant_words(&tok_a);
    let set_b = significant_words(&tok_b);
    let min_len = set_a.len().min(set_b.len());
    if min_len >= 2 {
        let shared = set_a.iter().filter(|w| set_b.contains(*w)).count();
        if shared * 2 >= min_len {
            return Some((76, "Ähnliche Titelwörter"));
        }
    }
    if norm_a.len() >= 5 && norm_b.len() >= 5 && dice_bigrams(&norm_a, &norm_b) >= 0.72 {
        return Some((70, "Ähnliche Schreibweise"));
    }
    None
}

/// Scans the library with intentionally loose title-only matching so the user can review
/// possible duplicates manually, mark false positives ("Kein Duplikat"), or merge true duplicates.
pub async fn find_duplicate_candidates(db: &SqlitePool, user_id: i64) -> AppResult<Vec<DuplicateCandidate>> {
    let all = list_own(db, user_id).await?;
    let dismissed_rows: Vec<(String, String)> = sqlx::query_as(
        "SELECT book_a, book_b FROM duplicate_dismissals WHERE user_id = ?",
    )
    .bind(user_id)
    .fetch_all(db)
    .await
    .unwrap_or_default();
    let dismissed: std::collections::HashSet<(String, String)> = dismissed_rows.into_iter().collect();
    // Ausgaben desselben Werks (T16) sind keine Dubletten.
    let work_of: std::collections::HashMap<String, String> = sqlx::query_as::<_, (String, String)>(
        "SELECT book_id, work_id FROM work_books WHERE user_id = ?",
    )
    .bind(user_id)
    .fetch_all(db)
    .await
    .unwrap_or_default()
    .into_iter()
    .collect();

    let mut out: Vec<DuplicateCandidate> = Vec::new();
    for i in 0..all.len() {
        for j in (i + 1)..all.len() {
            let a = &all[i];
            let b = &all[j];
            let key = if a.id < b.id {
                (a.id.clone(), b.id.clone())
            } else {
                (b.id.clone(), a.id.clone())
            };
            if dismissed.contains(&key) {
                continue;
            }
            if work_of.get(&a.id).is_some() && work_of.get(&a.id) == work_of.get(&b.id) {
                continue;
            }
            if let Some((score, reason)) = loose_title_duplicate_score(&a.title, &b.title) {
                out.push(DuplicateCandidate {
                    book_a: a.clone(),
                    book_b: b.clone(),
                    reason: reason.into(),
                    score,
                });
            }
        }
    }
    out.sort_by(|x, y| {
        y.score
            .cmp(&x.score)
            .then_with(|| x.book_a.title.to_lowercase().cmp(&y.book_a.title.to_lowercase()))
    });
    out.truncate(80);
    Ok(out)
}

pub async fn dismiss_duplicate(db: &SqlitePool, user_id: i64, book_a: &str, book_b: &str) -> AppResult<()> {
    let a = book_a.trim();
    let b = book_b.trim();
    if a.is_empty() || b.is_empty() || a == b {
        return Err(AppError::bad("Ungültiges Buchpaar."));
    }
    let (first, second) = if a < b { (a, b) } else { (b, a) };
    sqlx::query(
        "INSERT OR IGNORE INTO duplicate_dismissals (user_id, book_a, book_b, created_at)
         VALUES (?, ?, ?, ?)",
    )
    .bind(user_id)
    .bind(first)
    .bind(second)
    .bind(now_iso())
    .execute(db)
    .await?;
    Ok(())
}

fn combine_ownership(keep: &str, drop_own: &str) -> &'static str {
    match (keep, drop_own) {
        ("both", _) | (_, "both") => "both",
        ("physical", "digital") | ("digital", "physical") => "both",
        ("physical", _) | (_, "physical") => "physical",
        ("digital", _) | (_, "digital") => "digital",
        ("library", _) | (_, "library") => "library",
        _ => "none",
    }
}

/// Merges `drop_id` into `keep_id`, preserving all e-book files, shelves, genres, quotes,
/// reading sessions, activity logs, suggestions, and non-empty metadata, then deletes `drop_id`.
pub async fn merge_books(
    state: &crate::state::AppState,
    user_id: i64,
    keep_id: &str,
    drop_id: &str,
) -> AppResult<BookDetail> {
    let db = &state.db;
    if keep_id.trim().is_empty() || drop_id.trim().is_empty() || keep_id == drop_id {
        return Err(AppError::bad("Bitte zwei unterschiedliche Bücher zum Zusammenführen wählen."));
    }

    // Zusammenführen darf nur der Besitzer beider Bücher; fremde Bücher bleiben unsichtbar (404).
    let keep_exists: Option<i64> = sqlx::query_scalar("SELECT has_cover FROM books WHERE id = ? AND added_by = ?")
        .bind(keep_id)
        .bind(user_id)
        .fetch_optional(db)
        .await?;
    let drop_exists: Option<i64> = sqlx::query_scalar("SELECT has_cover FROM books WHERE id = ? AND added_by = ?")
        .bind(drop_id)
        .bind(user_id)
        .fetch_optional(db)
        .await?;
    let (Some(keep_has_cover), Some(drop_has_cover)) = (keep_exists, drop_exists) else {
        return Err(AppError::NotFound);
    };

    // If keeper has no cover yet and dropped book has one, copy its cover files over first.
    let mut copied_cover = false;
    if keep_has_cover == 0 && drop_has_cover != 0 {
        let src_full = crate::covers::cover_path(state, drop_id, false);
        let src_thumb = crate::covers::cover_path(state, drop_id, true);
        let dst_full = crate::covers::cover_path(state, keep_id, false);
        let dst_thumb = crate::covers::cover_path(state, keep_id, true);
        if tokio::fs::copy(&src_full, &dst_full).await.is_ok() {
            let _ = tokio::fs::copy(&src_thumb, &dst_thumb).await;
            copied_cover = true;
        }
    }

    let mut tx = db.begin().await?;

    // 1. Move non-duplicate e-book files to keep_id (skip exact same sha256 already on keep_id).
    sqlx::query(
        "DELETE FROM book_files
         WHERE book_id = ?
           AND sha256 IN (SELECT sha256 FROM book_files WHERE book_id = ?)",
    )
    .bind(drop_id)
    .bind(keep_id)
    .execute(&mut *tx)
    .await?;
    sqlx::query("UPDATE book_files SET book_id = ? WHERE book_id = ?")
        .bind(keep_id)
        .bind(drop_id)
        .execute(&mut *tx)
        .await?;

    // 2. Merge shelves, genres, quotes, sessions, history, activity, queues & suggestions.
    sqlx::query(
        "INSERT OR IGNORE INTO shelf_books (shelf_id, book_id, added_at)
         SELECT shelf_id, ?, added_at FROM shelf_books WHERE book_id = ?",
    )
    .bind(keep_id)
    .bind(drop_id)
    .execute(&mut *tx)
    .await?;

    // Eigene Tags des Nutzers wandern mit (fremde Tags bleiben beim Nutzer der Zuordnung).
    sqlx::query(
        "INSERT OR IGNORE INTO book_tags (book_id, tag_id)
         SELECT ?, bt.tag_id FROM book_tags bt JOIN tags t ON t.id = bt.tag_id
         WHERE bt.book_id = ? AND t.user_id = ?",
    )
    .bind(keep_id)
    .bind(drop_id)
    .bind(user_id)
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        "INSERT OR IGNORE INTO book_genres (book_id, genre_id)
         SELECT ?, genre_id FROM book_genres WHERE book_id = ?",
    )
    .bind(keep_id)
    .bind(drop_id)
    .execute(&mut *tx)
    .await?;

    for table in [
        "book_quotes",
        "reading_sessions",
        "rating_history",
        "reading_logs",
        "koreader_sync_history",
    ] {
        let sql = format!("UPDATE {table} SET book_id = ? WHERE book_id = ?");
        sqlx::query(&sql)
            .bind(keep_id)
            .bind(drop_id)
            .execute(&mut *tx)
            .await?;
    }
    sqlx::query("UPDATE book_suggestions SET accepted_book_id = ? WHERE accepted_book_id = ?")
        .bind(keep_id)
        .bind(drop_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("UPDATE OR IGNORE wishlist_reservations SET book_id = ? WHERE book_id = ?")
        .bind(keep_id)
        .bind(drop_id)
        .execute(&mut *tx)
        .await?;

    // 3. Merge reading_states per user (combining ownership & backfilling missing fields).
    #[derive(FromRow)]
    struct RsRow {
        user_id: i64,
        status: String,
        ownership: String,
        rating: Option<i64>,
        current_page: Option<i64>,
        current_chapter: Option<i64>,
        started_at: Option<String>,
        finished_at: Option<String>,
        notes: Option<String>,
        wishlist_rank: Option<i64>,
        library_due_at: Option<String>,
        lent_to: Option<String>,
        lent_at: Option<String>,
        plan_target_date: Option<String>,
        plan_paused: bool,
        is_private: i64,
        updated_at: String,
    }
    let drop_states: Vec<RsRow> = sqlx::query_as(
        "SELECT user_id, status, ownership, rating, current_page, current_chapter,
                started_at, finished_at, notes, wishlist_rank, library_due_at,
                lent_to, lent_at, plan_target_date, plan_paused, is_private, updated_at
         FROM reading_states WHERE book_id = ?",
    )
    .bind(drop_id)
    .fetch_all(&mut *tx)
    .await?;

    for ds in drop_states {
        let keep_state: Option<RsRow> = sqlx::query_as(
            "SELECT user_id, status, ownership, rating, current_page, current_chapter,
                    started_at, finished_at, notes, wishlist_rank, library_due_at,
                    lent_to, lent_at, plan_target_date, plan_paused, is_private, updated_at
             FROM reading_states WHERE user_id = ? AND book_id = ?",
        )
        .bind(ds.user_id)
        .bind(keep_id)
        .fetch_optional(&mut *tx)
        .await?;

        if let Some(ks) = keep_state {
            let status = if ks.status == "unread" && ds.status != "unread" {
                ds.status
            } else {
                ks.status
            };
            let ownership = combine_ownership(&ks.ownership, &ds.ownership);
            let notes = match (ks.notes, ds.notes) {
                (Some(a), Some(b)) if !a.trim().is_empty() && !b.trim().is_empty() && a != b => {
                    Some(format!("{a}\n\n{b}"))
                }
                (Some(a), _) if !a.trim().is_empty() => Some(a),
                (_, Some(b)) if !b.trim().is_empty() => Some(b),
                _ => None,
            };
            let ks_has_plan = ks.plan_target_date.is_some();
            let next_plan_date = ks.plan_target_date.or(ds.plan_target_date);
            let next_plan_paused = if ks_has_plan {
                ks.plan_paused
            } else if next_plan_date.is_some() {
                ds.plan_paused
            } else {
                false
            };
            sqlx::query(
                "UPDATE reading_states SET
                    status = ?, ownership = ?,
                    rating = COALESCE(rating, ?),
                    current_page = COALESCE(current_page, ?),
                    current_chapter = COALESCE(current_chapter, ?),
                    started_at = COALESCE(started_at, ?),
                    finished_at = COALESCE(finished_at, ?),
                    notes = ?,
                    wishlist_rank = COALESCE(wishlist_rank, ?),
                    library_due_at = COALESCE(library_due_at, ?),
                    lent_to = COALESCE(lent_to, ?),
                    lent_at = COALESCE(lent_at, ?),
                    plan_target_date = ?,
                    plan_paused = ?,
                    updated_at = ?
                 WHERE user_id = ? AND book_id = ?",
            )
            .bind(status)
            .bind(ownership)
            .bind(ds.rating)
            .bind(ds.current_page)
            .bind(ds.current_chapter)
            .bind(ds.started_at)
            .bind(ds.finished_at)
            .bind(notes)
            .bind(ds.wishlist_rank)
            .bind(ds.library_due_at)
            .bind(ds.lent_to)
            .bind(ds.lent_at)
            .bind(next_plan_date)
            .bind(next_plan_paused)
            .bind(now_iso())
            .bind(ds.user_id)
            .bind(keep_id)
            .execute(&mut *tx)
            .await?;
        } else {
            sqlx::query(
                "INSERT INTO reading_states
                    (user_id, book_id, status, ownership, rating, current_page, current_chapter,
                     started_at, finished_at, notes, wishlist_rank, library_due_at, lent_to, lent_at,
                     plan_target_date, plan_paused, is_private, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            )
            .bind(ds.user_id)
            .bind(keep_id)
            .bind(ds.status)
            .bind(ds.ownership)
            .bind(ds.rating)
            .bind(ds.current_page)
            .bind(ds.current_chapter)
            .bind(ds.started_at)
            .bind(ds.finished_at)
            .bind(ds.notes)
            .bind(ds.wishlist_rank)
            .bind(ds.library_due_at)
            .bind(ds.lent_to)
            .bind(ds.lent_at)
            .bind(ds.plan_target_date)
            .bind(ds.plan_paused)
            .bind(ds.is_private)
            .bind(ds.updated_at)
            .execute(&mut *tx)
            .await?;
        }
    }

    // 4. Backfill missing scalar metadata on keep_id from drop_id.
    sqlx::query(
        "UPDATE books SET
            subtitle       = COALESCE(NULLIF(TRIM(subtitle), ''), (SELECT subtitle FROM books WHERE id = ?)),
            isbn13         = COALESCE(NULLIF(TRIM(isbn13), ''), (SELECT isbn13 FROM books WHERE id = ?)),
            isbn10         = COALESCE(NULLIF(TRIM(isbn10), ''), (SELECT isbn10 FROM books WHERE id = ?)),
            publisher      = COALESCE(NULLIF(TRIM(publisher), ''), (SELECT publisher FROM books WHERE id = ?)),
            published_date = COALESCE(NULLIF(TRIM(published_date), ''), (SELECT published_date FROM books WHERE id = ?)),
            language       = COALESCE(NULLIF(TRIM(language), ''), (SELECT language FROM books WHERE id = ?)),
            description    = COALESCE(NULLIF(TRIM(description), ''), (SELECT description FROM books WHERE id = ?)),
            page_count     = COALESCE(page_count, (SELECT page_count FROM books WHERE id = ?)),
            series         = COALESCE(NULLIF(TRIM(series), ''), (SELECT series FROM books WHERE id = ?)),
            series_index   = COALESCE(series_index, (SELECT series_index FROM books WHERE id = ?)),
            annas_md5      = COALESCE(NULLIF(TRIM(annas_md5), ''), (SELECT annas_md5 FROM books WHERE id = ?)),
            has_cover      = CASE WHEN ? = 1 THEN 1 ELSE has_cover END,
            cover_version  = CASE WHEN ? = 1 THEN cover_version + 1 ELSE cover_version END,
            updated_at     = ?
         WHERE id = ?",
    )
    .bind(drop_id)
    .bind(drop_id)
    .bind(drop_id)
    .bind(drop_id)
    .bind(drop_id)
    .bind(drop_id)
    .bind(drop_id)
    .bind(drop_id)
    .bind(drop_id)
    .bind(drop_id)
    .bind(drop_id)
    .bind(i64::from(copied_cover))
    .bind(i64::from(copied_cover))
    .bind(now_iso())
    .bind(keep_id)
    .execute(&mut *tx)
    .await?;

    // 4b. Werk-Zuordnung (T16): Übernimmt das Behaltene die Gruppe des entfernten Buchs,
    // sofern es noch keine hat. Sonst fällt die Zuordnung mit dem Löschen weg.
    sqlx::query("UPDATE OR IGNORE work_books SET book_id = ? WHERE book_id = ? AND user_id = ?")
        .bind(keep_id)
        .bind(drop_id)
        .bind(user_id)
        .execute(&mut *tx)
        .await?;

    // 5. Delete the merged duplicate book row (cascading obsolete joins).
    sqlx::query("DELETE FROM books WHERE id = ?")
        .bind(drop_id)
        .execute(&mut *tx)
        .await?;

    tx.commit().await?;

    // Ensure digital/wishlist invariants remain clean after merge.
    let _ = sync_kindle_digital_ownership(db).await;
    let _ = crate::shelves::prune_owned_from_wishlists(db).await;
    tracing::info!(user_id, keep_id, drop_id, "merged duplicate books");

    detail(db, user_id, keep_id).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
    use std::str::FromStr;

    async fn progress_fixture() -> (SqlitePool, i64, String) {
        let (state, uid) = crate::test_support::test_state("reader_progress").await;
        let mut tx = state.db.begin().await.unwrap();
        let id = insert(
            &mut tx,
            &BookInput { title: "Fortschritt".into(), page_count: Some(100), ..Default::default() }
                .normalized()
                .unwrap(),
            uid,
        )
        .await
        .unwrap();
        tx.commit().await.unwrap();
        (state.db.clone(), uid, id)
    }

    async fn chapter_of(db: &SqlitePool, uid: i64, book: &str) -> Option<i64> {
        sqlx::query_scalar("SELECT current_chapter FROM reading_states WHERE user_id = ? AND book_id = ?")
            .bind(uid)
            .bind(book)
            .fetch_one(db)
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn reader_progress_saves_and_detects_newer_device_progress() {
        let (db, uid, book) = progress_fixture().await;

        // Erster Stand ohne Vorgeschichte.
        let out = save_reader_progress_checked(&db, uid, &book, 2, 10, Some("2026-12-11T08:00:00.123Z"), false)
            .await
            .unwrap();
        assert!(matches!(out, ReaderProgressOutcome::Saved(ref s) if s.current_chapter == Some(2)));

        // Anderes Gerät (z. B. KOReader) ist später weiter.
        sqlx::query("UPDATE reading_states SET current_chapter = 5, updated_at = '2030-01-01T00:00:00Z' WHERE user_id = ? AND book_id = ?")
            .bind(uid)
            .bind(&book)
            .execute(&db)
            .await
            .unwrap();

        // Veraltetes Offline-Update überschreibt nicht unbemerkt.
        let out = save_reader_progress_checked(&db, uid, &book, 3, 10, Some("2026-12-11T09:00:00Z"), false)
            .await
            .unwrap();
        assert!(matches!(out, ReaderProgressOutcome::Conflict(ref s) if s.current_chapter == Some(5)));
        assert_eq!(chapter_of(&db, uid, &book).await, Some(5));

        // Gleiches Kapitel ist kein Konflikt.
        let out = save_reader_progress_checked(&db, uid, &book, 5, 10, Some("2026-12-11T09:00:00Z"), false)
            .await
            .unwrap();
        assert!(matches!(out, ReaderProgressOutcome::Saved(_)));

        // Bewusst überschreiben.
        sqlx::query("UPDATE reading_states SET updated_at = '2030-01-01T00:00:00Z' WHERE user_id = ? AND book_id = ?")
            .bind(uid)
            .bind(&book)
            .execute(&db)
            .await
            .unwrap();
        let out = save_reader_progress_checked(&db, uid, &book, 3, 10, Some("2026-12-11T09:00:00Z"), true)
            .await
            .unwrap();
        assert!(matches!(out, ReaderProgressOutcome::Saved(ref s) if s.current_chapter == Some(3)));
        assert_eq!(chapter_of(&db, uid, &book).await, Some(3));

        // Neuerer Client-Stand und fehlender Zeitstempel speichern normal.
        let out = save_reader_progress_checked(&db, uid, &book, 4, 10, Some("2099-01-01T00:00:00Z"), false)
            .await
            .unwrap();
        assert!(matches!(out, ReaderProgressOutcome::Saved(_)));
        let out = save_reader_progress_checked(&db, uid, &book, 6, 10, None, false).await.unwrap();
        assert!(matches!(out, ReaderProgressOutcome::Saved(ref s) if s.current_chapter == Some(6)));
    }

    #[test]
    fn server_is_newer_handles_formats() {
        assert!(server_is_newer("2026-12-11T08:00:01Z", "2026-12-11T08:00:00.999Z"));
        assert!(!server_is_newer("2026-12-11T08:00:00Z", "2026-12-11T08:00:00.500Z"));
        assert!(!server_is_newer("kaputt", "2026-12-11T08:00:00Z"));
    }

    #[tokio::test]
    async fn kindle_shelf_marks_books_digital() {
        let opts = SqliteConnectOptions::from_str("sqlite::memory:").unwrap();
        let db = SqlitePoolOptions::new().connect_with(opts).await.unwrap();
        sqlx::migrate!("./migrations").run(&db).await.unwrap();

        let uid: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES ('moritz') RETURNING id")
            .fetch_one(&db)
            .await
            .unwrap();

        let mut tx = db.begin().await.unwrap();
        let b1 = insert(
            &mut tx,
            &BookInput { title: "Nur Kindle".into(), ..Default::default() }.normalized().unwrap(),
            uid,
        )
        .await
        .unwrap();
        let b2 = insert(
            &mut tx,
            &BookInput { title: "Physisch und Kindle".into(), ..Default::default() }.normalized().unwrap(),
            uid,
        )
        .await
        .unwrap();
        tx.commit().await.unwrap();

        set_ownership(&db, uid, &b2, "physical").await.unwrap();

        crate::shelves::ensure_and_attach(&db, uid, &b1, "Kindle", "blue").await.unwrap();
        crate::shelves::ensure_and_attach(&db, uid, &b2, "Kindle", "blue").await.unwrap();

        let s1 = summary(&db, uid, &b1).await.unwrap();
        let s2 = summary(&db, uid, &b2).await.unwrap();
        assert_eq!(s1.ownership, "digital");
        assert_eq!(s2.ownership, "both");
    }

    #[tokio::test]
    async fn feature_v2_end_to_end() {
        let opts = SqliteConnectOptions::from_str("sqlite::memory:").unwrap();
        let db = SqlitePoolOptions::new().connect_with(opts).await.unwrap();
        sqlx::migrate!("./migrations").run(&db).await.unwrap();

        let uid: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES ('moritz') RETURNING id")
            .fetch_one(&db)
            .await
            .unwrap();
        let wl_id = crate::shelves::ensure_default_wishlist(&db, uid).await.unwrap();

        // Auto-pinned shelves: Favoriten & Kindle
        let fav = crate::shelves::create_shelf(
            &db,
            uid,
            crate::shelves::ShelfInput { name: "Favoriten".into(), color: Some("yellow".into()), is_pinned: None, ..Default::default() },
        )
        .await
        .unwrap();
        let kindle = crate::shelves::create_shelf(
            &db,
            uid,
            crate::shelves::ShelfInput { name: "Kindle".into(), color: Some("blue".into()), is_pinned: None, ..Default::default() },
        )
        .await
        .unwrap();
        let custom = crate::shelves::create_shelf(
            &db,
            uid,
            crate::shelves::ShelfInput { name: "Urlaub".into(), color: None, is_pinned: None, ..Default::default() },
        )
        .await
        .unwrap();
        assert!(fav.is_pinned);
        assert!(kindle.is_pinned);
        assert!(!custom.is_pinned);

        // Pin & unpin custom shelf
        let pinned_custom = crate::shelves::set_shelf_pinned(&db, uid, &custom.id, true).await.unwrap();
        assert!(pinned_custom.is_pinned);

        // Insert book with explicit added_at, put on wishlist with rank 9
        let mut tx = db.begin().await.unwrap();
        let bid = insert(
            &mut tx,
            &BookInput {
                title: "Projekt Hail Mary".into(),
                added_at: Some("2025-05-01".into()),
                ..Default::default()
            }
            .normalized()
            .unwrap(),
            uid,
        )
        .await
        .unwrap();
        tx.commit().await.unwrap();

        crate::shelves::set_book_shelves(&db, uid, &bid, &[wl_id.clone()]).await.unwrap();
        save_reading(
            &db,
            uid,
            &bid,
            ReadingInput {
                status: "unread".into(),
                wishlist_rank: Some(Some(9)),
                is_private: Some(true),
                rating: Some(8),
                ..Default::default()
            },
        )
        .await
        .unwrap();

        let d1 = detail(&db, uid, &bid).await.unwrap();
        assert_eq!(d1.summary.added_at, "2025-05-01");
        assert_eq!(d1.summary.wishlist_rank, Some(9));
        assert!(d1.summary.is_private);
        assert!(d1.summary.shelf_ids.contains(&wl_id));
        assert_eq!(d1.rating_history.len(), 1);
        assert_eq!(d1.rating_history[0].rating, Some(8));

        // Update rating to 5.0 stars (10) and status to abandoned, ownership to library (geliehen)
        save_reading(
            &db,
            uid,
            &bid,
            ReadingInput {
                status: "abandoned".into(),
                ownership: Some("library".into()),
                rating: Some(10),
                ..Default::default()
            },
        )
        .await
        .unwrap();
        let d2 = detail(&db, uid, &bid).await.unwrap();
        assert_eq!(d2.summary.status, "abandoned");
        assert_eq!(d2.summary.ownership, "library");
        assert_eq!(d2.rating_history.len(), 2);
        assert_eq!(d2.rating_history[0].rating, Some(10));
        // Still on wishlist because "library" is borrowed, not owned!
        assert!(d2.summary.shelf_ids.contains(&wl_id));

        // Now mark as owned physically -> automatically removed from Wunschliste!
        set_ownership(&db, uid, &bid, "physical").await.unwrap();
        let d3 = detail(&db, uid, &bid).await.unwrap();
        assert_eq!(d3.summary.ownership, "physical");
        assert!(!d3.summary.shelf_ids.contains(&wl_id));
    }

    #[test]
    fn flexible_title_and_author_duplicate_matching() {
        let fh1 = vec!["Frank Herbert".to_string()];
        let fh2 = vec!["Herbert, Frank".to_string()];
        assert!(books_likely_same("Dune - Der Wüstenplanet", &fh1, "Der Wüstenplanet: Roman (Band 1)", &fh2));
        assert!(books_likely_same("Der Wuestenplanet", &fh1, "Der Wüstenplanet [eBook]", &fh2));
        // Different volumes of the same series must NOT be treated as duplicates!
        assert!(!books_likely_same("Dune Band 1", &fh1, "Dune Band 2", &fh2));
        assert!(!books_likely_same("Dune 1", &fh1, "Dune 2", &fh2));
        // Same title by different authors must NOT be treated as duplicates!
        assert!(!books_likely_same("Heimat", &["Max Mustermann".into()], "Heimat", &["Erika Beispiel".into()]));
        // Word-order / filler-word tolerance by same author
        assert!(books_likely_same(
            "Harry Potter 1 - Der Stein der Weisen",
            &["J.K. Rowling".into()],
            "Harry Potter und der Stein der Weisen",
            &["Rowling, Joanne K.".into()]
        ));
    }

    #[tokio::test]
    async fn up_next_removed_on_reading_and_files_auto_digital() {
        use sqlx::sqlite::SqlitePoolOptions;

        let db = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::migrate!("./migrations").run(&db).await.unwrap();

        let uid: i64 = sqlx::query_scalar(
            "INSERT INTO users (username, display_name) VALUES ('tester', 'Tester') RETURNING id",
        )
        .fetch_one(&db)
        .await
        .unwrap();

        let mut tx = db.begin().await.unwrap();
        let b_upnext = insert(
            &mut tx,
            &BookInput { title: "Nächstes Buch".into(), ..Default::default() }.normalized().unwrap(),
            uid,
        )
        .await
        .unwrap();
        let b_file_only = insert(
            &mut tx,
            &BookInput { title: "Nur E-Book Datei".into(), ..Default::default() }.normalized().unwrap(),
            uid,
        )
        .await
        .unwrap();
        let b_file_phys = insert(
            &mut tx,
            &BookInput { title: "Datei und Physisch".into(), ..Default::default() }.normalized().unwrap(),
            uid,
        )
        .await
        .unwrap();
        tx.commit().await.unwrap();

        // Put b_upnext on "Als Nächstes", then start reading -> must be removed automatically.
        crate::shelves::ensure_and_attach(&db, uid, &b_upnext, "Als Nächstes", "red").await.unwrap();
        let up_id: String = sqlx::query_scalar(
            "SELECT id FROM shelves WHERE user_id = ? AND name = 'Als Nächstes'",
        )
        .bind(uid)
        .fetch_one(&db)
        .await
        .unwrap();
        assert!(detail(&db, uid, &b_upnext).await.unwrap().summary.shelf_ids.contains(&up_id));

        save_reading(
            &db,
            uid,
            &b_upnext,
            ReadingInput {
                status: "reading".into(),
                ..Default::default()
            },
        )
        .await
        .unwrap();
        assert!(!detail(&db, uid, &b_upnext).await.unwrap().summary.shelf_ids.contains(&up_id));

        // Attach files to b_file_only and b_file_phys; put b_file_phys on "Physisch" shelf.
        sqlx::query(
            "INSERT INTO book_files (id, book_id, format, file_path, original_name, file_size, sha256)
             VALUES ('bf1', ?, 'epub', 'files/bf1.epub', 'a.epub', 100, 'hash1'),
                    ('bf2', ?, 'epub', 'files/bf2.epub', 'b.epub', 100, 'hash2')",
        )
        .bind(&b_file_only)
        .bind(&b_file_phys)
        .execute(&db)
        .await
        .unwrap();
        crate::shelves::ensure_and_attach(&db, uid, &b_file_phys, "Physisch", "ink").await.unwrap();

        sync_kindle_digital_ownership(&db).await.unwrap();

        let own_only: String = sqlx::query_scalar(
            "SELECT ownership FROM reading_states WHERE user_id = ? AND book_id = ?",
        )
        .bind(uid)
        .bind(&b_file_only)
        .fetch_one(&db)
        .await
        .unwrap();
        let own_phys: String = sqlx::query_scalar(
            "SELECT ownership FROM reading_states WHERE user_id = ? AND book_id = ?",
        )
        .bind(uid)
        .bind(&b_file_phys)
        .fetch_one(&db)
        .await
        .unwrap();
        assert_eq!(own_only, "digital");
        assert_eq!(own_phys, "both");
    }

    #[tokio::test]
    async fn loose_duplicates_dismiss_and_merge() {
        use sqlx::sqlite::SqlitePoolOptions;
        use std::sync::Arc;
        use tokio::sync::Semaphore;

        let db = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::migrate!("./migrations").run(&db).await.unwrap();

        let uid: i64 = sqlx::query_scalar(
            "INSERT INTO users (username, display_name) VALUES ('tester', 'Tester') RETURNING id",
        )
        .fetch_one(&db)
        .await
        .unwrap();

        let cfg = crate::config::Config {
            bind_addr: "127.0.0.1:0".into(),
            data_dir: std::env::temp_dir().join("lib_dup_unit_test"),
            database_url: "sqlite::memory:".into(),
            auth_mode: crate::config::AuthMode::None,
            header_user: axum::http::HeaderName::from_static("remote-user"),
            header_name: axum::http::HeaderName::from_static("remote-name"),
            header_email: axum::http::HeaderName::from_static("remote-email"),
            default_user: "tester".into(),
            admin_user: "moritz".into(),
            trusted_proxies: Vec::new(),
            google_api_key: None,
            annas_enabled: false,
            annas_base_url: None,
            annas_secret_key: None,
            max_upload_bytes: 1024 * 1024,
            page_chars: 1800,
            allow_private_urls: false,
            ingest_interval_secs: 0,
            opds_token: None,
            hardcover_api_key: None,
            koreader_sync_key: None,
            public_drops_pin: None,
            public_drops_allow_anonymous: false,
            ebook_convert_bin: None,
            logout_url: None,
        };
        let state = crate::AppState {
            db: db.clone(),
            config: Arc::new(cfg),
            http: reqwest::Client::new(),
            user_cache: Arc::default(),
            suggestion_limiter: Arc::default(),
            cover_semaphore: Arc::new(Semaphore::new(2)),
            circle_tx: tokio::sync::broadcast::channel(16).0,
            circle_sse_counts: Arc::default(),
        };

        let mut tx = db.begin().await.unwrap();
        let a1 = insert(
            &mut tx,
            &BookInput {
                title: "Der Wüstenplanet".into(),
                authors: vec!["Frank Herbert".into()],
                ..Default::default()
            }
            .normalized()
            .unwrap(),
            uid,
        )
        .await
        .unwrap();
        let a2 = insert(
            &mut tx,
            &BookInput {
                title: "Der Wüstenplanet: Roman".into(),
                authors: vec!["F. Herbert".into()],
                page_count: Some(688),
                ..Default::default()
            }
            .normalized()
            .unwrap(),
            uid,
        )
        .await
        .unwrap();
        let b1 = insert(
            &mut tx,
            &BookInput {
                title: "Solaris".into(),
                authors: vec!["Stanislaw Lem".into()],
                ..Default::default()
            }
            .normalized()
            .unwrap(),
            uid,
        )
        .await
        .unwrap();
        let b2 = insert(
            &mut tx,
            &BookInput {
                title: "Solaris (Roman)".into(),
                authors: vec!["Stanislaw Lem".into()],
                ..Default::default()
            }
            .normalized()
            .unwrap(),
            uid,
        )
        .await
        .unwrap();
        tx.commit().await.unwrap();

        // Attach a file & shelf to a2, physical ownership & another shelf to a1.
        set_ownership(&db, uid, &a1, "physical").await.unwrap();
        crate::shelves::ensure_and_attach(&db, uid, &a1, "Sci-Fi", "ink").await.unwrap();
        crate::shelves::ensure_and_attach(&db, uid, &a2, "Klassiker", "gold").await.unwrap();
        sqlx::query(
            "INSERT INTO book_files (id, book_id, format, file_path, original_name, file_size, sha256)
             VALUES ('dup_f1', ?, 'epub', 'files/dup_f1.epub', 'dune.epub', 123, 'duphash1')",
        )
        .bind(&a2)
        .execute(&db)
        .await
        .unwrap();

        let cands = find_duplicate_candidates(&db, uid).await.unwrap();
        assert_eq!(cands.len(), 2);

        // Dismiss Solaris pair -> only Wüstenplanet pair remains.
        dismiss_duplicate(&db, uid, &b1, &b2).await.unwrap();
        let cands2 = find_duplicate_candidates(&db, uid).await.unwrap();
        assert_eq!(cands2.len(), 1);

        // Merge a2 into a1 -> a2 deleted, a1 keeps file, both shelves, page_count, and 'both' ownership.
        let merged = merge_books(&state, uid, &a1, &a2).await.unwrap();
        assert_eq!(merged.summary.id, a1);
        assert_eq!(merged.summary.page_count, Some(688));
        assert_eq!(merged.summary.ownership, "both");
        assert_eq!(merged.files.len(), 1);
        assert_eq!(merged.summary.shelf_ids.len(), 2);
        assert!(detail(&db, uid, &a2).await.is_err());

        let cands3 = find_duplicate_candidates(&db, uid).await.unwrap();
        assert!(cands3.is_empty());
    }

    #[tokio::test]
    async fn undo_single_update_restores_status_ownership_page_and_shelves() {
        let (state, uid) = crate::test_support::test_state("undo_single").await;
        let db = &state.db;

        let mut tx = db.begin().await.unwrap();
        let bid = insert(
            &mut tx,
            &BookInput {
                title: "Undo Einzeltest".into(),
                page_count: Some(320),
                ..Default::default()
            }
            .normalized()
            .unwrap(),
            uid,
        )
        .await
        .unwrap();
        tx.commit().await.unwrap();

        let sh1 = crate::shelves::create_shelf(
            db,
            uid,
            crate::shelves::ShelfInput { name: "Alt".into(), color: None, is_pinned: None, ..Default::default() },
        )
        .await
        .unwrap();
        let sh2 = crate::shelves::create_shelf(
            db,
            uid,
            crate::shelves::ShelfInput { name: "Neu".into(), color: None, is_pinned: None, ..Default::default() },
        )
        .await
        .unwrap();
        crate::shelves::set_book_shelves(db, uid, &bid, &[sh1.id.clone()]).await.unwrap();

        // Initial state: reading on page 40, physical ownership
        save_reading(
            db,
            uid,
            &bid,
            ReadingInput {
                status: "reading".into(),
                ownership: Some("physical".into()),
                current_page: Some(40),
                ..Default::default()
            },
        )
        .await
        .unwrap();

        // Single update with undo group: change status -> read, ownership -> both, page -> 320
        let g1 = "grp-single-1";
        save_reading_with_undo(
            db,
            uid,
            &bid,
            ReadingInput {
                status: "read".into(),
                ownership: Some("both".into()),
                current_page: Some(320),
                ..Default::default()
            },
            g1,
        )
        .await
        .unwrap();

        let after_update = summary(db, uid, &bid).await.unwrap();
        assert_eq!(after_update.status, "read");
        assert_eq!(after_update.ownership, "both");
        assert_eq!(after_update.current_page, Some(320));

        // Undo last change -> restores reading, physical, page 40
        let rep = undo_last_change(db, uid, None).await.unwrap();
        assert_eq!(rep.group_id.as_deref(), Some(g1));
        assert_eq!(rep.restored_count, 1);
        assert!(rep.conflicts.is_empty());

        let restored = summary(db, uid, &bid).await.unwrap();
        assert_eq!(restored.status, "reading");
        assert_eq!(restored.ownership, "physical");
        assert_eq!(restored.current_page, Some(40));

        let remaining_logs: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM book_undo_log WHERE group_id = ?")
            .bind(g1)
            .fetch_one(db)
            .await
            .unwrap();
        assert_eq!(remaining_logs, 0);

        // Shelf update + undo
        let g2 = "grp-single-shelves";
        let old_shelves = get_user_book_shelf_ids(db, uid, &bid).await.unwrap();
        let new_shelves = crate::shelves::set_book_shelves(db, uid, &bid, &[sh2.id.clone()]).await.unwrap();
        record_shelves_undo(db, uid, g2, &bid, &old_shelves, &new_shelves, &now_iso()).await.unwrap();
        assert_eq!(summary(db, uid, &bid).await.unwrap().shelf_ids, vec![sh2.id.clone()]);

        let rep2 = undo_last_change(db, uid, Some(g2.into())).await.unwrap();
        assert_eq!(rep2.restored_count, 1);
        assert_eq!(summary(db, uid, &bid).await.unwrap().shelf_ids, vec![sh1.id.clone()]);

        let _ = std::fs::remove_dir_all(&state.config.data_dir);
    }

    #[tokio::test]
    async fn undo_bulk_action_restores_individual_values_and_deletes_applied_logs() {
        let (state, uid) = crate::test_support::test_state("undo_bulk").await;
        let db = &state.db;

        let mut tx = db.begin().await.unwrap();
        let b1 = insert(
            &mut tx,
            &BookInput { title: "Bulk Eins".into(), page_count: Some(200), ..Default::default() }
                .normalized()
                .unwrap(),
            uid,
        )
        .await
        .unwrap();
        let b2 = insert(
            &mut tx,
            &BookInput { title: "Bulk Zwei".into(), page_count: Some(400), ..Default::default() }
                .normalized()
                .unwrap(),
            uid,
        )
        .await
        .unwrap();
        tx.commit().await.unwrap();

        // b1 stays unread (no row); b2 is reading on page 85.
        save_reading(
            db,
            uid,
            &b2,
            ReadingInput {
                status: "reading".into(),
                current_page: Some(85),
                ..Default::default()
            },
        )
        .await
        .unwrap();

        // Bulk status -> read under shared group_id
        let bulk_gid = "grp-bulk-status";
        save_reading_with_undo(
            db,
            uid,
            &b1,
            ReadingInput { status: "read".into(), ..Default::default() },
            bulk_gid,
        )
        .await
        .unwrap();
        save_reading_with_undo(
            db,
            uid,
            &b2,
            ReadingInput { status: "read".into(), current_page: Some(85), ..Default::default() },
            bulk_gid,
        )
        .await
        .unwrap();

        assert_eq!(summary(db, uid, &b1).await.unwrap().status, "read");
        assert_eq!(summary(db, uid, &b2).await.unwrap().status, "read");

        let rep = undo_last_change(db, uid, None).await.unwrap();
        assert_eq!(rep.group_id.as_deref(), Some(bulk_gid));
        assert_eq!(rep.restored_count, 2);
        assert!(rep.conflicts.is_empty());

        let s1 = summary(db, uid, &b1).await.unwrap();
        let s2 = summary(db, uid, &b2).await.unwrap();
        assert_eq!(s1.status, "unread");
        assert_eq!(s1.current_page, None);
        assert_eq!(s2.status, "reading");
        assert_eq!(s2.current_page, Some(85));

        let remaining: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM book_undo_log WHERE user_id = ?")
            .bind(uid)
            .fetch_one(db)
            .await
            .unwrap();
        assert_eq!(remaining, 0);

        let _ = std::fs::remove_dir_all(&state.config.data_dir);
    }

    #[tokio::test]
    async fn undo_detects_conflict_on_newer_device_state_and_does_not_overwrite() {
        let (state, uid) = crate::test_support::test_state("undo_conflict").await;
        let db = &state.db;

        let mut tx = db.begin().await.unwrap();
        let b_clean = insert(
            &mut tx,
            &BookInput { title: "Ohne Konflikt".into(), ..Default::default() }.normalized().unwrap(),
            uid,
        )
        .await
        .unwrap();
        let b_rs_conflict = insert(
            &mut tx,
            &BookInput { title: "Neuerer Lesestand".into(), page_count: Some(300), ..Default::default() }
                .normalized()
                .unwrap(),
            uid,
        )
        .await
        .unwrap();
        let b_ko_conflict = insert(
            &mut tx,
            &BookInput { title: "Neuerer KOReader".into(), page_count: Some(300), ..Default::default() }
                .normalized()
                .unwrap(),
            uid,
        )
        .await
        .unwrap();
        tx.commit().await.unwrap();

        let gid = "grp-conflict-mix";
        for bid in [&b_clean, &b_rs_conflict, &b_ko_conflict] {
            set_ownership_with_undo(db, uid, bid, "physical", gid).await.unwrap();
        }

        // Simulate newer reading_states.updated_at on b_rs_conflict (e.g. another device)
        sqlx::query(
            "UPDATE reading_states SET ownership = 'both', updated_at = '2099-01-01T00:00:00Z'
             WHERE user_id = ? AND book_id = ?",
        )
        .bind(uid)
        .bind(&b_rs_conflict)
        .execute(db)
        .await
        .unwrap();

        // Simulate newer koreader_sync_history entry on b_ko_conflict
        let future_ts = chrono::Utc::now().timestamp() + 3600;
        sqlx::query(
            "INSERT INTO koreader_sync_history
                (id, user_id, document, book_id, percentage, page_estimate, device, timestamp, created_at)
             VALUES ('kh_future', ?, 'doc_hash_1', ?, 0.65, 195, 'Kobo Clara', ?, '2099-01-01T00:00:00Z')",
        )
        .bind(uid)
        .bind(&b_ko_conflict)
        .bind(future_ts)
        .execute(db)
        .await
        .unwrap();

        let rep = undo_last_change(db, uid, Some(gid.into())).await.unwrap();
        assert_eq!(rep.restored_count, 1);
        assert_eq!(rep.restored_book_ids, vec![b_clean.clone()]);
        assert_eq!(rep.conflicts.len(), 2);
        assert!(rep.conflicts.iter().any(|c| c.book_id == b_rs_conflict));
        assert!(rep
            .conflicts
            .iter()
            .any(|c| c.book_id == b_ko_conflict && c.last_device.as_deref() == Some("Kobo Clara")));

        // Clean book was restored and its undo log deleted; conflicted books were NOT overwritten.
        assert_eq!(summary(db, uid, &b_clean).await.unwrap().ownership, "none");
        assert_eq!(summary(db, uid, &b_rs_conflict).await.unwrap().ownership, "both");
        assert_eq!(summary(db, uid, &b_ko_conflict).await.unwrap().ownership, "physical");

        let clean_logs: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM book_undo_log WHERE group_id = ? AND book_id = ?",
        )
        .bind(gid)
        .bind(&b_clean)
        .fetch_one(db)
        .await
        .unwrap();
        assert_eq!(clean_logs, 0);

        let conflict_logs: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM book_undo_log WHERE group_id = ?",
        )
        .bind(gid)
        .fetch_one(db)
        .await
        .unwrap();
        assert_eq!(conflict_logs, 2);

        let _ = std::fs::remove_dir_all(&state.config.data_dir);
    }

    #[tokio::test]
    async fn reading_plan_set_pause_resume_remove_and_user_isolation() {
        let (state, u1) = crate::test_support::test_state("reading_plan").await;
        let db = &state.db;
        let u2: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES ('anna') RETURNING id")
            .fetch_one(db)
            .await
            .unwrap();

        let mut tx = db.begin().await.unwrap();
        let bid = insert(
            &mut tx,
            &BookInput {
                title: "Leseplan Buch".into(),
                page_count: Some(300),
                ..Default::default()
            }
            .normalized()
            .unwrap(),
            u1,
        )
        .await
        .unwrap();
        tx.commit().await.unwrap();

        // Standard: kein Leseplan gesetzt
        let initial = summary(db, u1, &bid).await.unwrap();
        assert_eq!(initial.plan_target_date, None);
        assert!(!initial.plan_paused);

        // 1. Plan setzen
        let st = set_reading_plan(
            db,
            u1,
            &bid,
            ReadingPlanInput {
                target_date: Some(Some("2026-12-31".into())),
                paused: None,
            },
        )
        .await
        .unwrap();
        assert_eq!(st.plan_target_date.as_deref(), Some("2026-12-31"));
        assert!(!st.plan_paused);

        let s1 = summary(db, u1, &bid).await.unwrap();
        assert_eq!(s1.plan_target_date.as_deref(), Some("2026-12-31"));
        assert!(!s1.plan_paused);

        // 2. Plan pausieren (Zieldatum bleibt erhalten)
        let pause_input: ReadingPlanInput = serde_json::from_str(r#"{"paused": true}"#).unwrap();
        let paused = set_reading_plan(db, u1, &bid, pause_input).await.unwrap();
        assert_eq!(paused.plan_target_date.as_deref(), Some("2026-12-31"));
        assert!(paused.plan_paused);

        let d1 = detail(db, u1, &bid).await.unwrap();
        assert_eq!(d1.summary.plan_target_date.as_deref(), Some("2026-12-31"));
        assert!(d1.summary.plan_paused);

        // 3. Plan fortsetzen und Zieldatum verschieben
        let resumed = set_reading_plan(
            db,
            u1,
            &bid,
            ReadingPlanInput {
                target_date: Some(Some("2027-01-15".into())),
                paused: Some(false),
            },
        )
        .await
        .unwrap();
        assert_eq!(resumed.plan_target_date.as_deref(), Some("2027-01-15"));
        assert!(!resumed.plan_paused);

        // Lesestatus-Update behält bestehenden Leseplan bei
        let after_reading = save_reading(
            db,
            u1,
            &bid,
            ReadingInput {
                status: "reading".into(),
                current_page: Some(60),
                ..Default::default()
            },
        )
        .await
        .unwrap();
        assert_eq!(after_reading.plan_target_date.as_deref(), Some("2027-01-15"));
        assert!(!after_reading.plan_paused);

        // Zweiter Nutzer (geteiltes Buch) hat eigenen Leseplan ohne u1 zu überschreiben
        sqlx::query("UPDATE books SET shared = 1 WHERE id = ?")
            .bind(&bid)
            .execute(db)
            .await
            .unwrap();
        let u2_plan = set_reading_plan(
            db,
            u2,
            &bid,
            ReadingPlanInput {
                target_date: Some(Some("2027-03-01".into())),
                paused: Some(true),
            },
        )
        .await
        .unwrap();
        assert_eq!(u2_plan.plan_target_date.as_deref(), Some("2027-03-01"));
        assert!(u2_plan.plan_paused);
        let u1_check = summary(db, u1, &bid).await.unwrap();
        assert_eq!(u1_check.plan_target_date.as_deref(), Some("2027-01-15"));
        assert!(!u1_check.plan_paused);

        // Ungültiges Datum wird abgelehnt
        let bad = set_reading_plan(
            db,
            u1,
            &bid,
            ReadingPlanInput {
                target_date: Some(Some("31.12.2026".into())),
                paused: None,
            },
        )
        .await;
        assert!(bad.is_err());

        // 4. Plan entfernen (auch wenn zuvor pausiert)
        let _ = set_reading_plan(
            db,
            u1,
            &bid,
            ReadingPlanInput {
                target_date: None,
                paused: Some(true),
            },
        )
        .await
        .unwrap();
        let remove_input: ReadingPlanInput = serde_json::from_str(r#"{"target_date": null}"#).unwrap();
        let removed = set_reading_plan(db, u1, &bid, remove_input).await.unwrap();
        assert_eq!(removed.plan_target_date, None);
        assert!(!removed.plan_paused);

        let s_final = summary(db, u1, &bid).await.unwrap();
        assert_eq!(s_final.plan_target_date, None);
        assert!(!s_final.plan_paused);

        let _ = std::fs::remove_dir_all(&state.config.data_dir);
    }
}

#[cfg(test)]
mod bench_tests {
    use super::*;
    use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions, SqliteSynchronous};
    use std::str::FromStr;
    use std::time::{Duration, Instant};

    struct BenchEnv {
        db: SqlitePool,
        uid: i64,
        dir: std::path::PathBuf,
    }

    impl Drop for BenchEnv {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    fn read_proc_mem_kb() -> (Option<u64>, Option<u64>) {
        let Ok(raw) = std::fs::read_to_string("/proc/self/status") else {
            return (None, None);
        };
        let mut rss = None;
        let mut hwm = None;
        for line in raw.lines() {
            if let Some(rest) = line.strip_prefix("VmRSS:") {
                rss = rest.split_whitespace().next().and_then(|v| v.parse().ok());
            } else if let Some(rest) = line.strip_prefix("VmHWM:") {
                hwm = rest.split_whitespace().next().and_then(|v| v.parse().ok());
            }
        }
        (rss, hwm)
    }

    fn stats_ms(samples: &[Duration]) -> (f64, f64, f64) {
        let mut ms: Vec<f64> = samples.iter().map(|d| d.as_secs_f64() * 1000.0).collect();
        ms.sort_by(|a, b| a.total_cmp(b));
        let mean = ms.iter().sum::<f64>() / ms.len().max(1) as f64;
        let p50 = ms[ms.len() / 2];
        let max = ms.last().copied().unwrap_or(0.0);
        (p50, mean, max)
    }

    async fn seed_catalog(book_count: usize) -> BenchEnv {
        let dir = std::env::temp_dir().join(format!("lib_bench_{book_count}_{}", new_id()));
        std::fs::create_dir_all(&dir).unwrap();
        let db_file = dir.join("library.sqlite");
        let db_url = format!("sqlite://{}?mode=rwc", db_file.display());
        let opts = SqliteConnectOptions::from_str(&db_url)
            .unwrap()
            .create_if_missing(true)
            .journal_mode(SqliteJournalMode::Wal)
            .synchronous(SqliteSynchronous::Normal)
            .foreign_keys(true)
            .busy_timeout(Duration::from_secs(5));
        let db = SqlitePoolOptions::new().max_connections(8).connect_with(opts).await.unwrap();
        sqlx::migrate!("./migrations").run(&db).await.unwrap();

        let uid: i64 = sqlx::query_scalar(
            "INSERT INTO users (username, display_name, public_profile, public_wishlist)
             VALUES ('moritz', 'Moritz', 1, 1) RETURNING id",
        )
        .fetch_one(&db)
        .await
        .unwrap();
        let other_uid: i64 = sqlx::query_scalar(
            "INSERT INTO users (username, display_name) VALUES ('anna', 'Anna') RETURNING id",
        )
        .fetch_one(&db)
        .await
        .unwrap();

        let wl_id = crate::shelves::ensure_default_wishlist(&db, uid).await.unwrap();
        let fav = crate::shelves::create_shelf(
            &db,
            uid,
            crate::shelves::ShelfInput { name: "Favoriten".into(), color: Some("yellow".into()), is_pinned: Some(true), ..Default::default() },
        )
        .await
        .unwrap();
        let kindle = crate::shelves::create_shelf(
            &db,
            uid,
            crate::shelves::ShelfInput { name: "Kindle".into(), color: Some("blue".into()), is_pinned: Some(true), ..Default::default() },
        )
        .await
        .unwrap();
        let sach = crate::shelves::create_shelf(
            &db,
            uid,
            crate::shelves::ShelfInput { name: "Sachbuch".into(), color: Some("ink".into()), is_pinned: Some(false), ..Default::default() },
        )
        .await
        .unwrap();
        let shelf_ids = [&wl_id, &fav.id, &kindle.id, &sach.id];

        let genre_names = [
            "Science-Fiction",
            "Fantasy",
            "Krimi",
            "Sachbuch",
            "Klassiker",
            "Geschichte",
            "Biografie",
            "Thriller",
        ];
        let mut genre_ids = Vec::with_capacity(genre_names.len());
        for g in genre_names {
            let gid: i64 = sqlx::query_scalar("INSERT INTO genres (name) VALUES (?) RETURNING id")
                .bind(g)
                .fetch_one(&db)
                .await
                .unwrap();
            genre_ids.push(gid);
        }

        let mut tx = db.begin().await.unwrap();
        for i in 0..book_count {
            let book_id = format!("bk_{i:05}");
            let title = format!("Benchmark Buch {i:04}: Die lange Reise durch die Datenwelt");
            let subtitle = if i % 3 == 0 { Some("Erweiterte Ausgabe".to_string()) } else { None };
            let authors_json = if i % 7 == 0 {
                format!("[\"Autor {:03}\", \"Co-Autor {:03}\"]", i % 180, (i + 17) % 180)
            } else {
                format!("[\"Autor {:03}\"]", i % 180)
            };
            let isbn13 = format!("97831614{:05}", i % 100_000);
            let page_count = 160 + (i as i64 % 640);
            let year = 1980 + (i % 46);
            let month = 1 + (i % 12);
            let day = 1 + (i % 28);
            let added_year = 2022 + (i % 5);
            let added_at = format!("{added_year}-{month:02}-{day:02}");
            let created_at = format!("{added_at}T10:15:30Z");
            let series = if i % 10 < 3 { Some(format!("Reihe {:03}", i / 10)) } else { None };
            let series_index = if i % 10 < 3 { Some(((i % 10) + 1) as f64) } else { None };
            let has_cover = i % 5 != 0;
            let shared = i % 5 == 0;

            sqlx::query(
                "INSERT INTO books (id, title, subtitle, authors, isbn13, published_date, language,
                                    page_count, page_count_source, series, series_index, has_cover,
                                    cover_version, added_by, shared, added_at, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'metadata', ?, ?, ?, 1, ?, ?, ?, ?, ?)",
            )
            .bind(&book_id)
            .bind(&title)
            .bind(&subtitle)
            .bind(&authors_json)
            .bind(&isbn13)
            .bind(format!("{year}-{month:02}-{day:02}"))
            .bind(if i % 4 == 0 { "en" } else { "de" })
            .bind(page_count)
            .bind(&series)
            .bind(series_index)
            .bind(has_cover)
            .bind(uid)
            .bind(shared)
            .bind(&added_at)
            .bind(&created_at)
            .bind(&created_at)
            .execute(&mut *tx)
            .await
            .unwrap();

            // 1-2 Genres pro Buch
            let g1 = genre_ids[i % genre_ids.len()];
            sqlx::query("INSERT INTO book_genres (book_id, genre_id) VALUES (?, ?)")
                .bind(&book_id)
                .bind(g1)
                .execute(&mut *tx)
                .await
                .unwrap();
            if i % 2 == 0 {
                let g2 = genre_ids[(i + 3) % genre_ids.len()];
                if g2 != g1 {
                    sqlx::query("INSERT INTO book_genres (book_id, genre_id) VALUES (?, ?)")
                        .bind(&book_id)
                        .bind(g2)
                        .execute(&mut *tx)
                        .await
                        .unwrap();
                }
            }

            let status = match i % 20 {
                0 => "reading",
                1..=10 => "read",
                11 => "abandoned",
                _ => "unread",
            };
            let ownership = match i % 10 {
                0 => "none",
                1..=4 => "digital",
                5..=6 => "physical",
                7..=8 => "both",
                _ => "library",
            };
            let rating: Option<i64> = if status == "read" { Some(6 + ((i as i64 % 3) * 2)) } else { None };
            let current_page: Option<i64> = if status == "reading" { Some(page_count / 2) } else { None };
            let started_at: Option<String> = if status == "read" || status == "reading" {
                Some(format!("{added_year}-{month:02}-01"))
            } else {
                None
            };
            let finished_at: Option<String> = if status == "read" {
                Some(format!("{added_year}-{month:02}-{day:02}"))
            } else {
                None
            };
            let wishlist_rank: Option<i64> = if ownership == "none" { Some(1 + (i as i64 % 10)) } else { None };

            sqlx::query(
                "INSERT INTO reading_states (user_id, book_id, status, ownership, rating, current_page,
                                             started_at, finished_at, is_private, wishlist_rank, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)",
            )
            .bind(uid)
            .bind(&book_id)
            .bind(status)
            .bind(ownership)
            .bind(rating)
            .bind(current_page)
            .bind(&started_at)
            .bind(&finished_at)
            .bind(wishlist_rank)
            .bind(&created_at)
            .execute(&mut *tx)
            .await
            .unwrap();

            if matches!(ownership, "digital" | "both") {
                sqlx::query(
                    "INSERT INTO book_files (id, book_id, format, file_path, original_name, file_size, sha256, uploaded_by, uploaded_at)
                     VALUES (?, ?, 'epub', ?, ?, 524288, ?, ?, ?)",
                )
                .bind(format!("bf_{i:05}"))
                .bind(&book_id)
                .bind(format!("{book_id}/book.epub"))
                .bind(format!("buch_{i:04}.epub"))
                .bind(format!("sha_{i:05}"))
                .bind(uid)
                .bind(&created_at)
                .execute(&mut *tx)
                .await
                .unwrap();
            }

            // 4 Regale abdecken: Wunschliste (wenn ownership == none) + Favoriten/Kindle/Sachbuch
            if ownership == "none" {
                sqlx::query("INSERT OR IGNORE INTO shelf_books (shelf_id, book_id, added_at) VALUES (?, ?, ?)")
                    .bind(shelf_ids[0])
                    .bind(&book_id)
                    .bind(&created_at)
                    .execute(&mut *tx)
                    .await
                    .unwrap();
            }
            if i % 4 == 0 {
                sqlx::query("INSERT OR IGNORE INTO shelf_books (shelf_id, book_id, added_at) VALUES (?, ?, ?)")
                    .bind(shelf_ids[1])
                    .bind(&book_id)
                    .bind(&created_at)
                    .execute(&mut *tx)
                    .await
                    .unwrap();
            }
            if i % 5 == 1 {
                sqlx::query("INSERT OR IGNORE INTO shelf_books (shelf_id, book_id, added_at) VALUES (?, ?, ?)")
                    .bind(shelf_ids[2])
                    .bind(&book_id)
                    .bind(&created_at)
                    .execute(&mut *tx)
                    .await
                    .unwrap();
            }
            if i % 6 == 0 {
                sqlx::query("INSERT OR IGNORE INTO shelf_books (shelf_id, book_id, added_at) VALUES (?, ?, ?)")
                    .bind(shelf_ids[3])
                    .bind(&book_id)
                    .bind(&created_at)
                    .execute(&mut *tx)
                    .await
                    .unwrap();
            }

            // Ca. 20 % der Bücher erhalten Zitate
            if i % 5 == 0 {
                sqlx::query(
                    "INSERT INTO book_quotes (id, user_id, book_id, quote_text, page_ref, is_favorite, is_shared, created_at)
                     VALUES (?, ?, ?, ?, ?, ?, 0, ?)",
                )
                .bind(format!("qt_{i:05}"))
                .bind(uid)
                .bind(&book_id)
                .bind(format!("Ein längeres literarisches Zitat aus Buch {i} über die Struktur großer Kataloge und ruhiges Lesen."))
                .bind(format!("S. {}", 20 + (i % 200)))
                .bind(i % 25 == 0)
                .bind(&created_at)
                .execute(&mut *tx)
                .await
                .unwrap();
            }
        }

        // 20 Bücher eines zweiten Nutzers (10 davon geteilt), um list_accessible real zu prüfen.
        for j in 0..20usize {
            let book_id = format!("other_{j:03}");
            sqlx::query(
                "INSERT INTO books (id, title, authors, added_by, shared, added_at, created_at, updated_at)
                 VALUES (?, ?, '[\"Fremdautor\"]', ?, ?, '2026-01-01', '2026-01-01T10:00:00Z', '2026-01-01T10:00:00Z')",
            )
            .bind(&book_id)
            .bind(format!("Fremdbuch {j:02}"))
            .bind(other_uid)
            .bind(j < 10)
            .execute(&mut *tx)
            .await
            .unwrap();
        }

        tx.commit().await.unwrap();
        let _ = sqlx::query("PRAGMA wal_checkpoint(TRUNCATE)").execute(&db).await;
        BenchEnv { db, uid, dir }
    }

    async fn measure_tier(book_count: usize, runs: usize) {
        let t_seed = Instant::now();
        let env = seed_catalog(book_count).await;
        let seed_ms = t_seed.elapsed().as_secs_f64() * 1000.0;

        let sqlite_ver: String = sqlx::query_scalar("SELECT sqlite_version()")
            .fetch_one(&env.db)
            .await
            .unwrap();
        let db_size_bytes = std::fs::metadata(env.dir.join("library.sqlite"))
            .map(|m| m.len())
            .unwrap_or(0);

        // Warmup
        let _ = list_own(&env.db, env.uid).await.unwrap();
        let _ = list(&env.db, env.uid, crate::visibility::Scope::All, None).await.unwrap();
        let _ = crate::stats::compute(&env.db, env.uid, None, crate::stats::PageMode::Finished).await.unwrap();
        let _ = crate::quotes::list_quotes(&env.db, env.uid, None, false, None, None, None, None).await.unwrap();
        let _ = crate::public::benchmark_partition_catalog(&env.db, env.uid).await.unwrap();

        let mut t_own = Vec::with_capacity(runs);
        let mut t_acc = Vec::with_capacity(runs);
        let mut t_json = Vec::with_capacity(runs);
        let mut t_stats = Vec::with_capacity(runs);
        let mut t_quotes = Vec::with_capacity(runs);
        let mut t_pub = Vec::with_capacity(runs);

        let mut payload_bytes = 0usize;
        let mut quotes_payload_bytes = 0usize;
        let mut own_len = 0usize;
        let mut acc_len = 0usize;
        let mut quotes_len = 0usize;
        let mut pub_counts = (0usize, 0usize, 0usize);

        for _ in 0..runs {
            let s = Instant::now();
            let books_own = list_own(&env.db, env.uid).await.unwrap();
            t_own.push(s.elapsed());
            own_len = books_own.len();

            let s = Instant::now();
            let json = serde_json::to_vec(&books_own).unwrap();
            t_json.push(s.elapsed());
            payload_bytes = json.len();

            let s = Instant::now();
            let books_acc = list(&env.db, env.uid, crate::visibility::Scope::All, None).await.unwrap();
            t_acc.push(s.elapsed());
            acc_len = books_acc.len();

            let s = Instant::now();
            let _stats = crate::stats::compute(&env.db, env.uid, None, crate::stats::PageMode::Finished)
                .await
                .unwrap();
            t_stats.push(s.elapsed());

            let s = Instant::now();
            let q = crate::quotes::list_quotes(&env.db, env.uid, None, false, None, None, None, None).await.unwrap();
            t_quotes.push(s.elapsed());
            quotes_len = q.len();
            quotes_payload_bytes = serde_json::to_vec(&q).unwrap().len();

            let s = Instant::now();
            pub_counts = crate::public::benchmark_partition_catalog(&env.db, env.uid).await.unwrap();
            t_pub.push(s.elapsed());
        }

        let (own_p50, own_mean, own_max) = stats_ms(&t_own);
        let (acc_p50, acc_mean, acc_max) = stats_ms(&t_acc);
        let (json_p50, json_mean, _) = stats_ms(&t_json);
        let (st_p50, st_mean, _) = stats_ms(&t_stats);
        let (qt_p50, qt_mean, _) = stats_ms(&t_quotes);
        let (pub_p50, pub_mean, pub_max) = stats_ms(&t_pub);

        let (rss_kb, hwm_kb) = read_proc_mem_kb();

        // DOM-Knoten-Modell aus web/js/app.js (renderBookCard: ~15 Element-Knoten / ~26 DOM-Knoten inkl. Text)
        // und web/js/public.js (T08: 24 Bestand + 8 Wunschliste + aktuell gelesene).
        let elem_per_card_avg = 15usize;
        let dom_unpaginated_grid_elems = own_len * elem_per_card_avg;
        let dom_paginated_60_elems = own_len.min(60) * elem_per_card_avg;
        let dom_paginated_120_elems = own_len.min(120) * elem_per_card_avg;
        let pub_rendered_cards = pub_counts.0 + pub_counts.1.min(24) + pub_counts.2.min(8);

        println!("=== BENCHMARK {book_count} BUECHER (SQLite {sqlite_ver}, seed {seed_ms:.1} ms, DB {:.1} KiB) ===", db_size_bytes as f64 / 1024.0);
        println!("  books::list_own ({own_len} B.):         p50={own_p50:.2} ms  mean={own_mean:.2} ms  max={own_max:.2} ms");
        println!("  books::list(All) ({acc_len} B.):        p50={acc_p50:.2} ms  mean={acc_mean:.2} ms  max={acc_max:.2} ms");
        println!("  JSON-Payload (/api/books):              {} B ({:.1} KiB / {:.2} MiB), ser p50={json_p50:.2} ms mean={json_mean:.2} ms",
            payload_bytes, payload_bytes as f64 / 1024.0, payload_bytes as f64 / (1024.0 * 1024.0));
        println!("  stats::compute:                         p50={st_p50:.2} ms  mean={st_mean:.2} ms");
        println!("  quotes::list_quotes ({quotes_len} Z.):  p50={qt_p50:.2} ms  mean={qt_mean:.2} ms, payload={:.1} KiB",
            quotes_payload_bytes as f64 / 1024.0);
        println!("  public::partition_catalog (r={},l={},w={}): p50={pub_p50:.2} ms  mean={pub_mean:.2} ms  max={pub_max:.2} ms",
            pub_counts.0, pub_counts.1, pub_counts.2);
        println!("  DOM-Schaetzung app.js Raster-Karten:    voll={dom_unpaginated_grid_elems} Elem. | cap60={dom_paginated_60_elems} Elem. | cap120={dom_paginated_120_elems} Elem.");
        println!("  DOM-Schaetzung public.js (T08 cap):     {pub_rendered_cards} Karten (~{} Elem.)", pub_rendered_cards * 14);
        println!("  Speicher (/proc/self/status):           VmRSS={:?} KiB, VmHWM={:?} KiB", rss_kb, hwm_kb);
    }

    #[tokio::test]
    async fn benchmark_smoke_350_books() {
        let env = seed_catalog(350).await;
        let own = list_own(&env.db, env.uid).await.unwrap();
        assert_eq!(own.len(), 350);
        let acc = list(&env.db, env.uid, crate::visibility::Scope::All, None).await.unwrap();
        assert_eq!(acc.len(), 360);
        let q = crate::quotes::list_quotes(&env.db, env.uid, None, false, None, None, None, None).await.unwrap();
        assert_eq!(q.len(), 70);
        let st = crate::stats::compute(&env.db, env.uid, None, crate::stats::PageMode::Finished).await.unwrap();
        assert_eq!(st.totals.total_books, 350);
        let payload = serde_json::to_vec(&own).unwrap();
        assert!(!payload.is_empty());
    }

    #[tokio::test]
    #[ignore]
    async fn benchmark_catalog_growth_350_1000_5000() {
        for n in [350usize, 1_000, 5_000] {
            measure_tier(n, 9).await;
        }
    }
}
