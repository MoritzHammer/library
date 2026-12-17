//! Export (CSV / BookBuddy+ CSV / JSON) and universal CSV Import
//! supporting BookBuddy+ (EN & DE), Goodreads and this library's own CSV format.

use std::collections::HashMap;

use serde::Serialize;
use sqlx::{FromRow, SqlitePool};

use crate::{
    books::{self, BookInput, ReadingInput},
    covers,
    error::{AppError, AppResult},
    shelves,
    state::AppState,
    util::{clean, normalize_isbn},
};

#[derive(FromRow, Serialize)]
pub struct ExportRow {
    pub id: String,
    pub title: String,
    pub subtitle: Option<String>,
    pub authors: String,
    pub isbn13: Option<String>,
    pub isbn10: Option<String>,
    pub publisher: Option<String>,
    pub published_date: Option<String>,
    pub language: Option<String>,
    pub description: Option<String>,
    pub page_count: Option<i64>,
    pub series: Option<String>,
    pub series_index: Option<f64>,
    pub genres: Option<String>,
    pub shelves: Option<String>,
    pub tags: Option<String>,
    /// Gemeinsame Kennung aller Ausgaben desselben Werks (leer ohne Zuordnung).
    pub work_id: Option<String>,
    pub formats: Option<String>,
    pub status: String,
    pub rating: Option<i64>,
    pub current_page: Option<i64>,
    pub started_at: Option<String>,
    pub finished_at: Option<String>,
    pub notes: Option<String>,
    pub added_at: String,
    pub created_at: String,
}

async fn load_export_rows(db: &SqlitePool, user_id: i64) -> AppResult<Vec<ExportRow>> {
    let rows = sqlx::query_as::<_, ExportRow>(
        "SELECT b.id, b.title, b.subtitle, b.authors, b.isbn13, b.isbn10, b.publisher, b.published_date,
                b.language, b.description, b.page_count, b.series, b.series_index,
                COALESCE(b.added_at, substr(b.created_at, 1, 10)) AS added_at,
                b.created_at,
                COALESCE(rs.status, 'unread') AS status, rs.rating, rs.current_page,
                rs.started_at, rs.finished_at, rs.notes,
                (SELECT group_concat(g.name, '; ') FROM book_genres bg JOIN genres g ON g.id = bg.genre_id
                  WHERE bg.book_id = b.id) AS genres,
                (SELECT group_concat(s.name, '; ') FROM shelf_books sb JOIN shelves s ON s.id = sb.shelf_id
                  WHERE sb.book_id = b.id AND s.user_id = ?) AS shelves,
                (SELECT group_concat(t.name, '; ') FROM book_tags bt JOIN tags t ON t.id = bt.tag_id
                  WHERE bt.book_id = b.id AND t.user_id = ?) AS tags,
                (SELECT wb.work_id FROM work_books wb WHERE wb.book_id = b.id AND wb.user_id = ?) AS work_id,
                (SELECT group_concat(f.format, ', ') FROM book_files f WHERE f.book_id = b.id) AS formats
         FROM books b
         LEFT JOIN reading_states rs ON rs.book_id = b.id AND rs.user_id = ?
         WHERE b.added_by = ?
         ORDER BY b.title COLLATE NOCASE",
    )
    .bind(user_id)
    .bind(user_id)
    .bind(user_id)
    .bind(user_id)
    .bind(user_id)
    .fetch_all(db)
    .await?;
    Ok(rows)
}

fn csv_cell(v: &str) -> String {
    if v.contains([',', '"', '\n', '\r']) {
        format!("\"{}\"", v.replace('"', "\"\""))
    } else {
        v.to_string()
    }
}

pub async fn export_csv(db: &SqlitePool, user_id: i64) -> AppResult<String> {
    let rows = load_export_rows(db, user_id).await?;
    // UTF-8 BOM so Excel opens German umlauts cleanly.
    let mut out = String::from("\u{feff}Title,Subtitle,Authors,ISBN13,ISBN10,Publisher,Published,Language,Pages,Series,SeriesIndex,Genres,Shelves,Formats,Status,Stars,CurrentPage,StartedAt,FinishedAt,DateAdded,Notes,Work\r\n");
    for r in rows {
        let authors = books::parse_authors(&r.authors).join("; ");
        let stars = r.rating.map(|v| format!("{:.1}", v as f64 / 2.0)).unwrap_or_default();
        let line = [
            csv_cell(&r.title),
            csv_cell(r.subtitle.as_deref().unwrap_or("")),
            csv_cell(&authors),
            csv_cell(r.isbn13.as_deref().unwrap_or("")),
            csv_cell(r.isbn10.as_deref().unwrap_or("")),
            csv_cell(r.publisher.as_deref().unwrap_or("")),
            csv_cell(r.published_date.as_deref().unwrap_or("")),
            csv_cell(r.language.as_deref().unwrap_or("")),
            r.page_count.map(|n| n.to_string()).unwrap_or_default(),
            csv_cell(r.series.as_deref().unwrap_or("")),
            r.series_index.map(|n| n.to_string()).unwrap_or_default(),
            csv_cell(r.genres.as_deref().unwrap_or("")),
            csv_cell(r.shelves.as_deref().unwrap_or("")),
            csv_cell(r.formats.as_deref().unwrap_or("")),
            csv_cell(&r.status),
            stars,
            r.current_page.map(|n| n.to_string()).unwrap_or_default(),
            csv_cell(r.started_at.as_deref().unwrap_or("")),
            csv_cell(r.finished_at.as_deref().unwrap_or("")),
            csv_cell(&r.added_at),
            csv_cell(r.notes.as_deref().unwrap_or("")),
            csv_cell(r.work_id.as_deref().unwrap_or("")),
        ]
        .join(",");
        out.push_str(&line);
        out.push_str("\r\n");
    }
    Ok(out)
}

/// Exports the library in Kimico BookBuddy / BookBuddy+ compatible CSV format
/// so it can be imported directly via BookBuddy+ > Settings > Import & Export.
pub async fn export_bookbuddy_csv(db: &SqlitePool, user_id: i64) -> AppResult<String> {
    let rows = load_export_rows(db, user_id).await?;
    let mut out = String::from(
        "\u{feff}Title,Subtitle,Series,Volume,Author,Publisher,Date Published,Genre,Summary,Number of Pages,Language,ISBN,Rating,Status,Date Started,Date Finished,Current Page,Tags,Category,Notes,Favorites,Wish List,Date Added\r\n",
    );
    for r in rows {
        let authors = books::parse_authors(&r.authors).join(", ");
        let isbn = r.isbn13.as_deref().or(r.isbn10.as_deref()).unwrap_or("");
        let status = match r.status.as_str() {
            "read" => "Finished",
            "reading" => "Reading",
            "abandoned" => "Abandoned",
            _ => "Unread",
        };
        let rating = r
            .rating
            .map(|v| {
                if v % 2 == 0 {
                    (v / 2).to_string()
                } else {
                    format!("{:.1}", v as f64 / 2.0)
                }
            })
            .unwrap_or_default();
        let volume = r
            .series_index
            .map(|v| {
                if (v - v.round()).abs() < 1e-6 {
                    format!("{}", v.round() as i64)
                } else {
                    v.to_string()
                }
            })
            .unwrap_or_default();
        let genres = r
            .genres
            .as_deref()
            .unwrap_or("")
            .split(';')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join(", ");

        let raw_shelves: Vec<&str> = r
            .shelves
            .as_deref()
            .unwrap_or("")
            .split(';')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .collect();
        let is_fav = raw_shelves
            .iter()
            .any(|s| matches!(s.to_ascii_lowercase().as_str(), "favoriten" | "favorites" | "favorite"));
        let is_wish = raw_shelves
            .iter()
            .any(|s| matches!(s.to_ascii_lowercase().as_str(), "wunschliste" | "wish list" | "wishlist"));
        let tag_list: Vec<&str> = raw_shelves
            .iter()
            .copied()
            .filter(|s| {
                !matches!(
                    s.to_ascii_lowercase().as_str(),
                    "favoriten" | "favorites" | "favorite" | "wunschliste" | "wish list" | "wishlist"
                )
            })
            .collect();
        let category = tag_list.first().copied().unwrap_or("");
        let tags = tag_list.join(", ");
        let date_added = r.added_at.as_str();

        let line = [
            csv_cell(&r.title),
            csv_cell(r.subtitle.as_deref().unwrap_or("")),
            csv_cell(r.series.as_deref().unwrap_or("")),
            csv_cell(&volume),
            csv_cell(&authors),
            csv_cell(r.publisher.as_deref().unwrap_or("")),
            csv_cell(r.published_date.as_deref().unwrap_or("")),
            csv_cell(&genres),
            csv_cell(r.description.as_deref().unwrap_or("")),
            r.page_count.map(|n| n.to_string()).unwrap_or_default(),
            csv_cell(r.language.as_deref().unwrap_or("")),
            csv_cell(isbn),
            rating,
            status.to_string(),
            csv_cell(r.started_at.as_deref().unwrap_or("")),
            csv_cell(r.finished_at.as_deref().unwrap_or("")),
            r.current_page.map(|n| n.to_string()).unwrap_or_default(),
            csv_cell(&tags),
            csv_cell(category),
            csv_cell(r.notes.as_deref().unwrap_or("")),
            if is_fav { "1".to_string() } else { String::new() },
            if is_wish { "1".to_string() } else { String::new() },
            csv_cell(date_added),
        ]
        .join(",");
        out.push_str(&line);
        out.push_str("\r\n");
    }
    Ok(out)
}

pub async fn export_json(db: &SqlitePool, user_id: i64) -> AppResult<Vec<ExportRow>> {
    load_export_rows(db, user_id).await
}

// ─── UNIVERSAL CSV IMPORT (BOOKBUDDY+ EN/DE, GOODREADS, LIBRARY) ───

#[derive(Debug, Clone, Serialize)]
pub struct CsvUnresolvedItem {
    pub line: usize,
    pub title: String,
    pub author: Option<String>,
    pub isbn: Option<String>,
    pub page_count: Option<i64>,
    pub publisher: Option<String>,
    pub published_date: Option<String>,
    pub language: Option<String>,
    pub series: Option<String>,
    pub series_index: Option<f64>,
    pub reason: String,
}

#[derive(Debug, Serialize)]
pub struct CsvImportReport {
    pub format_detected: String,
    pub imported: usize,
    pub updated: usize,
    pub physical_updated: usize,
    pub skipped: usize,
    pub shelves_created: usize,
    pub covers_queued: usize,
    pub errors: Vec<String>,
    pub unresolved: Vec<CsvUnresolvedItem>,
}

#[derive(Debug, Default, Clone)]
pub struct CsvImportOptions {
    /// When set (e.g. `"Kindle"`), any non-wishlist book in the CSV that does NOT carry this
    /// tag/shelf (neither in CSV Categories/Tags/Format nor in SQLite shelves) is marked as
    /// physically owned (`physical`, or `both` if it also has digital files), including on
    /// re-imports of existing books.
    pub physical_unless_tag: Option<String>,
    /// When true, only updates already-existing books and collects all unmatched CSV rows
    /// into `report.unresolved` so the user can review and add them manually at the end.
    pub only_existing: bool,
}

/// Detects whether the header row uses ',' or ';' as delimiter (Excel in DE often saves ';').
fn detect_delimiter(text: &str) -> char {
    let first_line = text.lines().next().unwrap_or("");
    let mut in_quotes = false;
    let mut commas = 0usize;
    let mut semis = 0usize;
    for c in first_line.chars() {
        if c == '"' {
            in_quotes = !in_quotes;
        } else if !in_quotes {
            if c == ',' {
                commas += 1;
            } else if c == ';' {
                semis += 1;
            }
        }
    }
    if semis > commas { ';' } else { ',' }
}

/// RFC-4180 CSV parser handling quoted fields, escaped quotes, embedded newlines,
/// UTF-8 BOM and automatic comma/semicolon delimiter detection.
fn parse_csv(input: &str) -> Vec<Vec<String>> {
    let text = input.strip_prefix('\u{feff}').unwrap_or(input);
    let delim = detect_delimiter(text);
    let mut rows: Vec<Vec<String>> = Vec::new();
    let mut row: Vec<String> = Vec::new();
    let mut cell = String::new();
    let mut in_quotes = false;
    let mut chars = text.chars().peekable();

    while let Some(c) = chars.next() {
        if in_quotes {
            if c == '"' {
                if chars.peek() == Some(&'"') {
                    chars.next();
                    cell.push('"');
                } else {
                    in_quotes = false;
                }
            } else {
                cell.push(c);
            }
        } else if c == '"' {
            in_quotes = true;
        } else if c == delim {
            row.push(std::mem::take(&mut cell));
        } else if c == '\r' {
            if chars.peek() == Some(&'\n') {
                chars.next();
            }
            row.push(std::mem::take(&mut cell));
            if row.iter().any(|s| !s.trim().is_empty()) {
                rows.push(std::mem::take(&mut row));
            } else {
                row.clear();
            }
        } else if c == '\n' {
            row.push(std::mem::take(&mut cell));
            if row.iter().any(|s| !s.trim().is_empty()) {
                rows.push(std::mem::take(&mut row));
            } else {
                row.clear();
            }
        } else {
            cell.push(c);
        }
    }
    if !cell.is_empty() || !row.is_empty() {
        row.push(cell);
        if row.iter().any(|s| !s.trim().is_empty()) {
            rows.push(row);
        }
    }
    rows
}

fn clean_isbn_cell(raw: &str) -> Option<String> {
    // Goodreads wraps ISBNs like `="9780306406157"` to stop Excel stripping leading zeros.
    let stripped = raw.trim().trim_start_matches('=').trim_matches('"').trim();
    if stripped.is_empty() { None } else { Some(stripped.to_string()) }
}

fn month_name_to_num(tok: &str) -> Option<u32> {
    let t = tok.trim_end_matches('.').to_lowercase();
    match t.as_str() {
        "jan" | "january" | "januar" => Some(1),
        "feb" | "february" | "februar" => Some(2),
        "mar" | "march" | "mär" | "märz" | "mrz" => Some(3),
        "apr" | "april" => Some(4),
        "may" | "mai" => Some(5),
        "jun" | "june" | "juni" => Some(6),
        "jul" | "july" | "juli" => Some(7),
        "aug" | "august" => Some(8),
        "sep" | "sept" | "september" => Some(9),
        "oct" | "october" | "okt" | "oktober" => Some(10),
        "nov" | "november" => Some(11),
        "dec" | "december" | "dez" | "dezember" => Some(12),
        _ => None,
    }
}

fn format_ymd(y: i32, m: u32, d: u32) -> Option<String> {
    if !(1900..=2200).contains(&y) || !(1..=12).contains(&m) || !(1..=31).contains(&d) {
        return None;
    }
    let s = format!("{y:04}-{m:02}-{d:02}");
    if crate::util::parse_date(&s).is_some() { Some(s) } else { None }
}

/// Parses ISO (`YYYY-MM-DD`, `YYYY/MM/DD`, ISO timestamps), German (`DD.MM.YYYY`),
/// US (`MM/DD/YYYY`), and textual dates (`Jan 18, 2026`, `18. Jan. 2026`) into `YYYY-MM-DD`.
pub fn parse_flexible_date(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    // Strip trailing time component if ISO-like (`2026-01-18T12:30:00Z` or `2026-01-18 12:30`).
    let date_part = trimmed
        .split('T')
        .next()
        .unwrap_or(trimmed)
        .trim();

    // 1. YYYY-MM-DD or YYYY/MM/DD (optionally followed by " HH:MM...")
    let first_word = date_part.split_whitespace().next().unwrap_or(date_part);
    let iso_cand = first_word.replace('/', "-");
    if crate::util::parse_date(&iso_cand).is_some() {
        return Some(iso_cand);
    }

    // 2. Numeric dot format: DD.MM.YYYY or YYYY.MM.DD
    let dot_parts: Vec<&str> = first_word.split('.').filter(|s| !s.is_empty()).collect();
    if dot_parts.len() == 3 {
        if let (Ok(a), Ok(b), Ok(c)) = (
            dot_parts[0].parse::<i32>(),
            dot_parts[1].parse::<u32>(),
            dot_parts[2].parse::<i32>(),
        ) {
            if a >= 1900 {
                return format_ymd(a, b, c as u32);
            }
            if c >= 1900 {
                return format_ymd(c, b, a as u32);
            }
            if (0..100).contains(&c) {
                let full_year = if c >= 70 { 1900 + c } else { 2000 + c };
                return format_ymd(full_year, b, a as u32);
            }
        }
    }

    // 3. Slash format: MM/DD/YYYY or DD/MM/YYYY or YYYY/M/D
    let slash_parts: Vec<&str> = first_word.split('/').collect();
    if slash_parts.len() == 3 {
        if let (Ok(a), Ok(b), Ok(c)) = (
            slash_parts[0].parse::<i32>(),
            slash_parts[1].parse::<u32>(),
            slash_parts[2].parse::<i32>(),
        ) {
            if a >= 1900 {
                return format_ymd(a, b, c as u32);
            }
            if c >= 1900 {
                // If first number > 12 it must be DD/MM/YYYY; otherwise US MM/DD/YYYY (BookBuddy EN default).
                if a > 12 {
                    return format_ymd(c, b, a as u32);
                } else {
                    return format_ymd(c, a as u32, b);
                }
            }
        }
    }

    // 4. Textual months: "Jan 18, 2026" or "18. Jan. 2026" or "18 January 2026"
    let cleaned = date_part.replace(',', " ");
    let tokens: Vec<&str> = cleaned.split_whitespace().collect();
    if tokens.len() >= 3 {
        // Pattern A: Month Day Year ("Jan 18 2026")
        if let Some(m) = month_name_to_num(tokens[0]) {
            if let (Ok(d), Ok(y)) = (
                tokens[1].trim_end_matches('.').parse::<u32>(),
                tokens[2].parse::<i32>(),
            ) {
                if let Some(out) = format_ymd(y, m, d) {
                    return Some(out);
                }
            }
        }
        // Pattern B: Day Month Year ("18. Januar 2026")
        if let Some(m) = month_name_to_num(tokens[1]) {
            if let (Ok(d), Ok(y)) = (
                tokens[0].trim_end_matches('.').parse::<u32>(),
                tokens[2].parse::<i32>(),
            ) {
                if let Some(out) = format_ymd(y, m, d) {
                    return Some(out);
                }
            }
        }
    }

    None
}

fn parse_rating_half_stars(raw: &str) -> Option<i64> {
    let cleaned = raw.trim().replace(',', ".");
    if cleaned.is_empty() {
        return None;
    }
    let val = cleaned.parse::<f64>().ok()?;
    if val <= 0.0 {
        return None;
    }
    // Support both 1..5 stars (BookBuddy, Goodreads, ours) and rare 1..10 scales.
    let stars = if val > 5.0 && val <= 10.0 { val / 2.0 } else { val };
    if !(0.5..=5.0).contains(&stars) {
        return None;
    }
    let half = (stars * 2.0).round() as i64;
    Some(half.clamp(2, 10))
}

fn parse_volume(raw: &str) -> Option<f64> {
    let s = raw.trim().replace(',', ".");
    if s.is_empty() {
        return None;
    }
    if let Ok(v) = s.parse::<f64>() {
        return Some(v);
    }
    // Extract leading numeric token from strings like "#3" or "Band 2.5".
    let num: String = s
        .chars()
        .skip_while(|c| !c.is_ascii_digit())
        .take_while(|c| c.is_ascii_digit() || *c == '.')
        .collect();
    num.parse::<f64>().ok()
}

fn is_truthy_cell(raw: &str) -> bool {
    matches!(
        raw.trim().to_lowercase().as_str(),
        "1" | "true" | "yes" | "ja" | "y" | "j" | "x" | "✓" | "checked"
    )
}

fn normalize_author_last_first(raw: &str) -> String {
    let mut parts = raw.splitn(2, ',');
    match (parts.next(), parts.next()) {
        (Some(last), Some(first)) if !first.trim().is_empty() && !last.trim().is_empty() => {
            format!("{} {}", first.trim(), last.trim())
        }
        _ => raw.trim().to_string(),
    }
}

fn split_authors_cell(raw: &str) -> Vec<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    // Prefer ';' when present (unambiguous multi-author separator); otherwise split on ','.
    let sep = if trimmed.contains(';') { ';' } else { ',' };
    trimmed
        .split(sep)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect()
}

fn map_reading_status(raw: &str, started_at: &Option<String>, finished_at: &Option<String>, current_page: Option<i64>) -> &'static str {
    let s = raw.trim().to_lowercase();
    match s.as_str() {
        "finished" | "read" | "completed" | "complete" | "gelesen" | "beendet" | "abgeschlossen" | "fertig" => "read",
        "reading" | "currently reading" | "currently-reading" | "in progress" | "wird gelesen"
        | "lese ich" | "aktuell" | "am lesen" => "reading",
        "abandoned" | "dnf" | "did not finish" | "abgebrochen" | "aufgegeben" => "abandoned",
        "unread" | "not started" | "to-read" | "to read" | "unfinished"
        | "ungelesen" | "nicht begonnen" | "merkliste" => "unread",
        _ => {
            if finished_at.is_some() {
                "read"
            } else if started_at.is_some() || current_page.is_some_and(|p| p > 0) {
                "reading"
            } else {
                "unread"
            }
        }
    }
}

fn detect_csv_format(header: &HashMap<String, usize>) -> &'static str {
    if header.contains_key("exclusive shelf") || header.contains_key("my rating") || header.contains_key("book id") {
        "goodreads"
    } else if header.contains_key("uploaded image url")
        || header.contains_key("google volumeid")
        || header.contains_key("date started")
        || header.contains_key("date finished")
        || header.contains_key("begonnen am")
        || header.contains_key("beendet am")
        || header.contains_key("author (last, first)")
        || header.contains_key("physical location")
        || header.contains_key("wish list")
        || header.contains_key("wunschliste")
    {
        "bookbuddy"
    } else if header.contains_key("startedat") || header.contains_key("finishedat") || header.contains_key("seriesindex") {
        "library"
    } else {
        "generic"
    }
}

/// Imports books, reading states, ratings, dates, shelves and cover URLs from
/// BookBuddy+ (EN & DE), Goodreads or this library's own CSV exports.
#[cfg(test)]
pub async fn import_csv(state: &AppState, user_id: i64, csv_text: &str) -> AppResult<CsvImportReport> {
    import_csv_with_options(state, user_id, csv_text, CsvImportOptions::default()).await
}

pub async fn import_csv_with_options(
    state: &AppState,
    user_id: i64,
    csv_text: &str,
    opts: CsvImportOptions,
) -> AppResult<CsvImportReport> {
    let db = &state.db;
    let rows = parse_csv(csv_text);
    if rows.len() < 2 {
        return Err(AppError::bad("Die CSV-Datei enthält keine Bücher."));
    }
    let header: HashMap<String, usize> = rows[0]
        .iter()
        .enumerate()
        .map(|(i, h)| (h.trim().to_lowercase(), i))
        .collect();

    if !header.contains_key("title") && !header.contains_key("titel") {
        return Err(AppError::bad(
            "Keine Spalte „Title“ oder „Titel“ gefunden. Bitte exportiere in BookBuddy+ oder Goodreads als CSV.",
        ));
    }

    let format_detected = detect_csv_format(&header).to_string();

    let get_any = |row: &[String], names: &[&str]| -> String {
        for name in names {
            if let Some(&i) = header.get(*name) {
                if let Some(val) = row.get(i) {
                    let t = val.trim();
                    if !t.is_empty() {
                        return t.to_string();
                    }
                }
            }
        }
        String::new()
    };

    let mut report = CsvImportReport {
        format_detected,
        imported: 0,
        updated: 0,
        physical_updated: 0,
        skipped: 0,
        shelves_created: 0,
        covers_queued: 0,
        errors: Vec::new(),
        unresolved: Vec::new(),
    };
    let mut cover_jobs: Vec<(String, Vec<String>, String, Option<String>, Option<String>)> = Vec::new();

    // Ausgaben desselben Werks aus dem eigenen Export (Spalte „Work“): Kennung -> Bücher.
    let mut work_groups: HashMap<String, Vec<String>> = HashMap::new();

    for (line_idx, row) in rows.iter().skip(1).enumerate() {
        let csv_line = line_idx + 2;
        let title = get_any(row, &["title", "titel", "original title", "originaltitel"]);
        if title.is_empty() {
            report.skipped += 1;
            let raw_author = clean(Some(get_any(row, &["author", "authors", "autor", "autoren"])));
            let raw_isbn = clean_isbn_cell(&get_any(row, &["isbn13", "isbn-13", "isbn", "isbn10", "isbn-10"]));
            let has_any_cell = row.iter().any(|c| !c.trim().is_empty());
            if has_any_cell && (raw_author.is_some() || raw_isbn.is_some()) {
                report.unresolved.push(CsvUnresolvedItem {
                    line: csv_line,
                    title: String::new(),
                    author: raw_author,
                    isbn: raw_isbn,
                    page_count: None,
                    publisher: None,
                    published_date: None,
                    language: None,
                    series: None,
                    series_index: None,
                    reason: "Titel fehlt in der CSV-Zeile".into(),
                });
            }
            continue;
        }
        let subtitle = clean(Some(get_any(row, &["subtitle", "untertitel"])));

        // Authors: support BookBuddy EN/DE, Goodreads `Additional Authors`, and `Author (Last, First)`.
        let mut authors = split_authors_cell(&get_any(row, &["author", "authors", "autor", "autoren"]));
        if authors.is_empty() {
            let lf = get_any(row, &["author (last, first)", "author l-f", "autor (nachname, vorname)"]);
            if !lf.is_empty() {
                for part in lf.split(';').map(str::trim).filter(|s| !s.is_empty()) {
                    authors.push(normalize_author_last_first(part));
                }
            }
        }
        for a in get_any(row, &["additional authors", "weitere autoren"])
            .split([',', ';'])
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            if !authors.iter().any(|x| x.eq_ignore_ascii_case(a)) {
                authors.push(a.to_string());
            }
        }

        let isbn_raw = clean_isbn_cell(&get_any(row, &["isbn13", "isbn-13"]))
            .or_else(|| clean_isbn_cell(&get_any(row, &["isbn", "isbn10", "isbn-10"])));
        let (isbn13, isbn10) = isbn_raw
            .as_deref()
            .and_then(normalize_isbn)
            .map(|(i13, i10)| (Some(i13), i10))
            .unwrap_or((None, None));

        let page_count = get_any(row, &["number of pages", "pages", "seitenzahl", "seiten"])
            .parse::<i64>()
            .ok()
            .filter(|&p| p > 0);
        let published = clean(Some(get_any(
            row,
            &[
                "date published",
                "published",
                "veröffentlichungsdatum",
                "erscheinungsdatum",
                "original publication date",
                "original publication year",
                "year published",
            ],
        )));
        let publisher = clean(Some(get_any(row, &["publisher", "verlag"])));
        let language = clean(Some(get_any(row, &["language", "sprache"])));
        let description = clean(Some(get_any(row, &["summary", "description", "zusammenfassung", "beschreibung"])));
        let series = clean(Some(get_any(row, &["series", "reihe", "serie"])));
        let series_index = parse_volume(&get_any(row, &["volume", "band", "seriesindex", "series index"]));
        let added_at = parse_flexible_date(&get_any(
            row,
            &["date added", "dateadded", "hinzugefügt am", "hinzugefügt", "added"],
        ));

        // Genres: BookBuddy `Genre` + Goodreads `Bookshelves` (excluding standard reading shelves).
        let mut genres: Vec<String> = Vec::new();
        for src in [
            get_any(row, &["genre", "genres"]),
            get_any(row, &["bookshelves"]),
        ] {
            for g in src.split([',', ';']).map(str::trim).filter(|s| !s.is_empty()) {
                if matches!(
                    g.to_ascii_lowercase().as_str(),
                    "read" | "to-read" | "currently-reading"
                ) {
                    continue;
                }
                if !genres.iter().any(|x| x.eq_ignore_ascii_case(g)) {
                    genres.push(g.to_string());
                }
            }
        }

        let input = BookInput {
            title: title.clone(),
            subtitle,
            authors: authors.clone(),
            isbn13: isbn13.clone(),
            isbn10,
            publisher: publisher.clone(),
            published_date: published.clone(),
            language: language.clone(),
            description,
            page_count,
            page_count_source: page_count.map(|_| "metadata".into()),
            series: series.clone(),
            series_index,
            genres,
            added_at,
            cover_url: None,
        };

        // Find existing book by ISBN-13 or flexible title + author match.
        let mut existing_id = books::find_duplicate(db, user_id, &title, &input.authors, isbn13.as_deref()).await?;
        let work = get_any(row, &["work"]);
        // Ausgaben eines Werks tragen oft denselben Titel. Mit abweichender ISBN sind es zwei Bücher.
        if let (false, Some(id), Some(isbn)) = (work.is_empty(), &existing_id, &isbn13) {
            let other: Option<String> = sqlx::query_scalar("SELECT isbn13 FROM books WHERE id = ?")
                .bind(id)
                .fetch_one(db)
                .await?;
            if other.is_some_and(|o| &o != isbn) {
                existing_id = None;
            }
        }

        let is_duplicate = existing_id.is_some();
        let book_id = if let Some(id) = existing_id {
            if let Ok(norm) = input.normalized() {
                let _ = books::backfill_missing_metadata(db, &id, &norm).await;
            }
            report.updated += 1;
            id
        } else if opts.only_existing {
            report.skipped += 1;
            report.unresolved.push(CsvUnresolvedItem {
                line: csv_line,
                title: title.clone(),
                author: (!authors.is_empty()).then(|| authors.join(", ")),
                isbn: isbn13.clone().or(isbn_raw.clone()),
                page_count,
                publisher: publisher.clone(),
                published_date: published.clone(),
                language: language.clone(),
                series: series.clone(),
                series_index,
                reason: "Nicht in Bibliothek gefunden".into(),
            });
            continue;
        } else {
            match input.normalized() {
                Ok(norm) => {
                    let mut tx = db.begin().await?;
                    let id = books::insert(&mut tx, &norm, user_id).await?;
                    tx.commit().await?;
                    report.imported += 1;
                    id
                }
                Err(err) => {
                    let msg = err.user_message().to_string();
                    report.errors.push(format!("Zeile {csv_line}: {msg}"));
                    report.unresolved.push(CsvUnresolvedItem {
                        line: csv_line,
                        title: title.clone(),
                        author: (!authors.is_empty()).then(|| authors.join(", ")),
                        isbn: isbn13.clone().or(isbn_raw.clone()),
                        page_count,
                        publisher: publisher.clone(),
                        published_date: published.clone(),
                        language: language.clone(),
                        series: series.clone(),
                        series_index,
                        reason: msg,
                    });
                    continue;
                }
            }
        };

        if !work.is_empty() {
            let group = work_groups.entry(work).or_default();
            if !group.contains(&book_id) {
                group.push(book_id.clone());
            }
        }

        // Reading state, rating, dates, current page & notes.
        let started_at = parse_flexible_date(&get_any(
            row,
            &["date started", "startedat", "begonnen am", "startdatum"],
        ));
        let finished_at = parse_flexible_date(&get_any(
            row,
            &["date finished", "finishedat", "date read", "beendet am", "enddatum"],
        ));
        let current_page = get_any(row, &["current page", "currentpage", "aktuelle seite"])
            .parse::<i64>()
            .ok()
            .filter(|&p| p >= 0);
        let status_raw = get_any(
            row,
            &["status", "reading status", "lesestatus", "exclusive shelf"],
        );
        let status = map_reading_status(&status_raw, &started_at, &finished_at, current_page);
        let rating = parse_rating_half_stars(&get_any(
            row,
            &["rating", "my rating", "stars", "bewertung"],
        ));

        let mut note_parts: Vec<String> = Vec::new();
        if let Some(n) = clean(Some(get_any(row, &["notes", "notizen", "my review", "rezension"]))) {
            note_parts.push(n);
        }
        if let Some(loc) = clean(Some(get_any(row, &["physical location", "standort", "ablageort"]))) {
            note_parts.push(format!("Standort: {loc}"));
        }
        if let Some(loaned) = clean(Some(get_any(row, &["loaned to", "verliehen an"]))) {
            note_parts.push(format!("Verliehen an: {loaned}"));
        }
        let notes = if note_parts.is_empty() {
            None
        } else {
            Some(note_parts.join("\n"))
        };

        let format_raw = get_any(row, &["format", "einband", "binding"]).to_lowercase();
        let inferred_ownership = if format_raw.contains("bücherei")
            || format_raw.contains("buecherei")
            || format_raw.contains("geliehen")
            || format_raw.contains("library")
        {
            Some("library".to_string())
        } else if format_raw.contains("ebook")
            || format_raw.contains("e-book")
            || format_raw.contains("kindle")
            || format_raw.contains("epub")
            || format_raw.contains("digital")
        {
            Some("digital".to_string())
        } else if format_raw.contains("hardcover")
            || format_raw.contains("paperback")
            || format_raw.contains("gebunden")
            || format_raw.contains("taschenbuch")
            || format_raw.contains("broschiert")
            || format_raw.contains("print")
        {
            Some("physical".to_string())
        } else {
            None
        };

        let has_reading_data = status != "unread"
            || inferred_ownership.is_some()
            || rating.is_some()
            || current_page.is_some()
            || started_at.is_some()
            || finished_at.is_some()
            || notes.is_some();

        if has_reading_data {
            if is_duplicate {
                // On duplicates, only fill missing reading fields without overwriting existing user data.
                let existing_rs: Option<(String, String, Option<i64>, Option<i64>, Option<String>, Option<String>, Option<String>)> =
                    sqlx::query_as(
                        "SELECT status, ownership, rating, current_page, started_at, finished_at, notes
                         FROM reading_states WHERE user_id = ? AND book_id = ?",
                    )
                    .bind(user_id)
                    .bind(&book_id)
                    .fetch_optional(db)
                    .await?;
                if let Some((ex_st, ex_own, ex_rat, ex_pg, ex_start, ex_fin, ex_notes)) = existing_rs {
                    let merged_status = if ex_st == "unread" { status.to_string() } else { ex_st };
                    let merged_own = if ex_own == "none" { inferred_ownership } else { Some(ex_own) };
                    let _ = books::save_reading(
                        db,
                        user_id,
                        &book_id,
                        ReadingInput {
                            status: merged_status,
                            ownership: merged_own,
                            rating: ex_rat.or(rating),
                            current_page: ex_pg.or(current_page),
                            started_at: ex_start.or(started_at),
                            finished_at: ex_fin.or(finished_at),
                            notes: ex_notes.or(notes),
                            ..Default::default()
                        },
                    )
                    .await;
                } else {
                    let _ = books::save_reading(
                        db,
                        user_id,
                        &book_id,
                        ReadingInput {
                            status: status.into(),
                            ownership: inferred_ownership,
                            rating,
                            current_page,
                            started_at,
                            finished_at,
                            notes,
                            ..Default::default()
                        },
                    )
                    .await;
                }
            } else {
                let _ = books::save_reading(
                    db,
                    user_id,
                    &book_id,
                    ReadingInput {
                        status: status.into(),
                        ownership: inferred_ownership,
                        rating,
                        current_page,
                        started_at,
                        finished_at,
                        notes,
                        ..Default::default()
                    },
                )
                .await;
            }
        }

        // Shelves from BookBuddy+ Category, Tags, Favorites, Wish List, Up Next and own Shelves column.
        let mut shelf_targets: Vec<(String, &'static str)> = Vec::new();
        for src in [
            get_any(row, &["category", "kategorie"]),
            get_any(row, &["tags", "schlagwörter", "stichwörter"]),
            get_any(row, &["shelves", "regale"]),
        ] {
            for s in src.split([',', ';']).map(str::trim).filter(|s| !s.is_empty()) {
                if !shelf_targets.iter().any(|(x, _)| x.eq_ignore_ascii_case(s)) {
                    shelf_targets.push((s.to_string(), "ink"));
                }
            }
        }
        if is_truthy_cell(&get_any(row, &["favorites", "favorite", "favoriten", "favorit"])) {
            shelf_targets.push(("Favoriten".into(), "yellow"));
        }
        let is_wishlist_row = is_truthy_cell(&get_any(row, &["wish list", "wishlist", "wunschliste"]))
            || shelf_targets.iter().any(|(s, _)| s.eq_ignore_ascii_case("wunschliste"));
        if is_wishlist_row && !shelf_targets.iter().any(|(s, _)| s.eq_ignore_ascii_case("wunschliste")) {
            shelf_targets.push(("Wunschliste".into(), "blue"));
        }
        if is_truthy_cell(&get_any(row, &["up next", "als nächstes"])) && !matches!(status, "reading" | "read") {
            shelf_targets.push(("Als Nächstes".into(), "red"));
        }

        let has_excluded_tag_in_csv = opts.physical_unless_tag.as_deref().is_some_and(|tag| {
            let low_tag = tag.trim().to_ascii_lowercase();
            !low_tag.is_empty()
                && (shelf_targets.iter().any(|(s, _)| s.trim().eq_ignore_ascii_case(&low_tag))
                    || format_raw.contains(&low_tag))
        });

        for (sname, scolor) in shelf_targets {
            if let Ok(created) = shelves::ensure_and_attach(db, user_id, &book_id, &sname, scolor).await {
                if created {
                    report.shelves_created += 1;
                }
            }
        }

        // Optional BookBuddy re-import rule: mark every non-wishlist book NOT tagged/shelved with
        // `physical_unless_tag` (e.g. "Kindle") as physically owned (or "both" if digital/files exist).
        if let Some(ref exclude_tag) = opts.physical_unless_tag {
            let tag_trim = exclude_tag.trim();
            if !tag_trim.is_empty() && !is_wishlist_row && !has_excluded_tag_in_csv {
                let in_excluded_shelf: i64 = sqlx::query_scalar(
                    "SELECT COUNT(*) FROM shelf_books sb
                     JOIN shelves s ON s.id = sb.shelf_id
                     WHERE sb.book_id = ? AND s.user_id = ? AND LOWER(TRIM(s.name)) = LOWER(?)",
                )
                .bind(&book_id)
                .bind(user_id)
                .bind(tag_trim)
                .fetch_one(db)
                .await
                .unwrap_or(0);
                if in_excluded_shelf == 0 {
                    if books::mark_physical_owned(db, user_id, &book_id).await.is_ok() {
                        report.physical_updated += 1;
                    }
                }
            }
        }

        // Queue cover download for books without a local cover yet.
        let has_cover: i64 = sqlx::query_scalar("SELECT has_cover FROM books WHERE id = ?")
            .bind(&book_id)
            .fetch_optional(db)
            .await?
            .unwrap_or(0);
        if has_cover == 0 {
            let mut urls = Vec::new();
            let uploaded_img = get_any(row, &["uploaded image url", "cover url", "cover"]);
            if uploaded_img.starts_with("http://") || uploaded_img.starts_with("https://") {
                urls.push(uploaded_img);
            }
            let gvol = get_any(row, &["google volumeid", "google volume id"]);
            if !gvol.is_empty() && gvol.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
                urls.push(format!(
                    "https://books.google.com/books/content?id={gvol}&printsec=frontcover&img=1&zoom=1"
                ));
            }
            cover_jobs.push((
                book_id,
                urls,
                title,
                authors.first().cloned(),
                isbn13,
            ));
        }
    }

    let _ = books::sync_kindle_digital_ownership(db).await;
    report.covers_queued = cover_jobs.len();
    if !cover_jobs.is_empty() {
        let st = state.clone();
        tokio::spawn(async move {
            let sem = st.cover_semaphore.clone();
            let mut handles = Vec::new();
            for (book_id, urls, title, first_author, isbn13) in cover_jobs {
                let st2 = st.clone();
                let permit = match sem.clone().acquire_owned().await {
                    Ok(p) => p,
                    Err(_) => break,
                };
                handles.push(tokio::spawn(async move {
                    let _permit = permit;
                    let _ = covers::resolve_and_store_cover(
                        &st2,
                        &book_id,
                        &urls,
                        &title,
                        first_author.as_deref(),
                        isbn13.as_deref(),
                    )
                    .await;
                }));
            }
            for h in handles {
                let _ = h.await;
            }
        });
    }

    for (_, ids) in work_groups {
        for other in ids.iter().skip(1) {
            if let Err(err) = crate::works::link(db, user_id, &ids[0], other).await {
                tracing::warn!(user_id, error = %err.user_message(), "edition link from import failed");
            }
        }
    }

    report.errors.truncate(20);
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    use tokio::sync::Semaphore;

    #[test]
    fn flexible_dates() {
        assert_eq!(parse_flexible_date("2026-01-18").as_deref(), Some("2026-01-18"));
        assert_eq!(parse_flexible_date("2026/01/18").as_deref(), Some("2026-01-18"));
        assert_eq!(parse_flexible_date("18.01.2026").as_deref(), Some("2026-01-18"));
        assert_eq!(parse_flexible_date("01/18/2026").as_deref(), Some("2026-01-18"));
        assert_eq!(parse_flexible_date("18/01/2026").as_deref(), Some("2026-01-18"));
        assert_eq!(parse_flexible_date("2026-01-18T14:30:00Z").as_deref(), Some("2026-01-18"));
        assert_eq!(parse_flexible_date("Jan 18, 2026").as_deref(), Some("2026-01-18"));
        assert_eq!(parse_flexible_date("18. Jan. 2026").as_deref(), Some("2026-01-18"));
        assert_eq!(parse_flexible_date("5. März 2026").as_deref(), Some("2026-03-05"));
        assert_eq!(parse_flexible_date(""), None);
    }

    #[test]
    fn ratings_and_volumes() {
        assert_eq!(parse_rating_half_stars("4.5"), Some(9));
        assert_eq!(parse_rating_half_stars("4,5"), Some(9));
        assert_eq!(parse_rating_half_stars("5"), Some(10));
        assert_eq!(parse_rating_half_stars("0"), None);
        assert_eq!(parse_volume("3"), Some(3.0));
        assert_eq!(parse_volume("Band 2,5"), Some(2.5));
        assert_eq!(parse_volume("#1"), Some(1.0));
    }

    #[test]
    fn parses_semicolon_bookbuddy_csv() {
        let sample = "\u{feff}Titel;Autor;ISBN;Seitenzahl;Bewertung;Lesestatus;Begonnen am;Beendet am;Kategorie\r\nDer Prozess;Franz Kafka;978-0-306-40615-7;256;4,5;Gelesen;05.01.2026;18.01.2026;Klassiker\r\n";
        let rows = parse_csv(sample);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0][0], "Titel");
        assert_eq!(rows[1][0], "Der Prozess");
        assert_eq!(rows[1][4], "4,5");
        assert_eq!(rows[1][7], "18.01.2026");
    }

    #[test]
    fn detects_formats() {
        let bb: HashMap<String, usize> = [("title", 0), ("date started", 1), ("uploaded image url", 2)]
            .into_iter()
            .map(|(k, v)| (k.to_string(), v))
            .collect();
        assert_eq!(detect_csv_format(&bb), "bookbuddy");

        let gr: HashMap<String, usize> = [("title", 0), ("exclusive shelf", 1), ("my rating", 2)]
            .into_iter()
            .map(|(k, v)| (k.to_string(), v))
            .collect();
        assert_eq!(detect_csv_format(&gr), "goodreads");
    }

    #[tokio::test]
    async fn own_export_restores_edition_groups_on_import() {
        let (state, _) = crate::test_support::test_state("works-export").await;
        let mut users = Vec::new();
        for name in ["quelle", "ziel"] {
            let id: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES (?) RETURNING id")
                .bind(name)
                .fetch_one(&state.db)
                .await
                .unwrap();
            users.push(id);
        }
        let csv = "Title,Authors,ISBN13,Language,Work\r\n\
Der Prozess,Franz Kafka,9783596512881,de,w1\r\n\
The Trial,Franz Kafka,9780805209990,en,w1\r\n\
1984,George Orwell,9783548234106,de,w2\r\n\
1984,George Orwell,9780451524935,en,w2\r\n\
Dune,Frank Herbert,,en,\r\n";
        import_csv(&state, users[0], csv).await.unwrap();
        let groups = "SELECT COUNT(DISTINCT work_id), COUNT(*) FROM work_books WHERE user_id = ?";
        let first: (i64, i64) = sqlx::query_as(groups).bind(users[0]).fetch_one(&state.db).await.unwrap();
        assert_eq!(first, (2, 4));

        // Der eigene Export stellt die Gruppe in einer anderen Bibliothek wieder her, auch wiederholt.
        let exported = export_csv(&state.db, users[0]).await.unwrap();
        for _ in 0..2 {
            import_csv(&state, users[1], &exported).await.unwrap();
        }
        let second: (i64, i64) = sqlx::query_as(groups).bind(users[1]).fetch_one(&state.db).await.unwrap();
        assert_eq!(second, (2, 4));
        let json = export_json(&state.db, users[0]).await.unwrap();
        assert_eq!(json.iter().filter(|r| r.work_id.is_some()).count(), 4);
        assert_eq!(books::list_own(&state.db, users[1]).await.unwrap().len(), 5);
    }

    #[tokio::test]
    async fn bookbuddy_import_and_export_roundtrip() {
        use sqlx::sqlite::SqlitePoolOptions;

        let db = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::migrate!("./migrations").run(&db).await.unwrap();

        let user_id: i64 = sqlx::query_scalar(
            "INSERT INTO users (username, display_name) VALUES ('tester', 'Tester') RETURNING id",
        )
        .fetch_one(&db)
        .await
        .unwrap();

        let cfg = crate::config::Config {
            bind_addr: "127.0.0.1:0".into(),
            data_dir: std::env::temp_dir().join("lib_bb_unit_test"),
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
        let state = AppState {
            db: db.clone(),
            config: Arc::new(cfg),
            http: reqwest::Client::new(),
            user_cache: Arc::default(),
            suggestion_limiter: Arc::default(),
            cover_semaphore: Arc::new(Semaphore::new(2)),
            circle_tx: tokio::sync::broadcast::channel(16).0,
            circle_sse_counts: Arc::default(),
            fulltext: crate::fulltext::FullText::new(&std::env::temp_dir()),
        };

        let bb_csv = "\u{feff}Title,Subtitle,Series,Volume,Author,Publisher,Date Published,Genre,Summary,Number of Pages,Language,ISBN,Rating,Status,Date Started,Date Finished,Current Page,Tags,Category,Notes,Favorites,Wish List,Up Next,Physical Location\r\n\
Der Prozess,Roman,, ,Franz Kafka,Fischer,1925,Klassiker,Ein Klassiker.,256,de,978-0-306-40615-7,4.5,Finished,05.01.2026,18.01.2026,,Must-Read,Literatur,Großartig,1,0,0,Wohnzimmer\r\n\
Dune,,Dune Chronicles,1,Frank Herbert,Chilton,1965,Science-Fiction,Arrakis.,688,en,,5,Reading,02/01/2026,,312,SciFi,,Spannend,0,0,1,\r\n";

        let rep = import_csv(&state, user_id, bb_csv).await.unwrap();
        assert_eq!(rep.format_detected, "bookbuddy");
        assert_eq!(rep.imported, 2);
        assert_eq!(rep.errors.len(), 0);
        // Shelves: Literatur, Must-Read, Favoriten, SciFi (Dune is already Reading so not placed on Als Nächstes)
        assert_eq!(rep.shelves_created, 4);

        let all = books::list_own(&db, user_id).await.unwrap();
        assert_eq!(all.len(), 2);
        let prozess = all.iter().find(|b| b.title == "Der Prozess").unwrap();
        assert_eq!(prozess.status, "read");
        assert_eq!(prozess.rating, Some(9));
        assert_eq!(prozess.started_at.as_deref(), Some("2026-01-05"));
        assert_eq!(prozess.finished_at.as_deref(), Some("2026-01-18"));
        assert_eq!(prozess.page_count, Some(256));

        let dune = all.iter().find(|b| b.title == "Dune").unwrap();
        assert_eq!(dune.status, "reading");
        assert_eq!(dune.rating, Some(10));
        assert_eq!(dune.current_page, Some(312));
        assert_eq!(dune.series.as_deref(), Some("Dune Chronicles"));
        assert_eq!(dune.series_index, Some(1.0));
        assert_eq!(dune.started_at.as_deref(), Some("2026-02-01"));

        let exported = export_bookbuddy_csv(&db, user_id).await.unwrap();
        assert!(exported.contains("Title,Subtitle,Series,Volume,Author"));
        assert!(exported.contains("Der Prozess,Roman,,,Franz Kafka,Fischer,1925,Klassiker,Ein Klassiker.,256,de,9780306406157,4.5,Finished,2026-01-05,2026-01-18"));
        assert!(exported.contains("Dune,,Dune Chronicles,1,Frank Herbert,Chilton,1965,Science-Fiction,Arrakis.,688,en,,5,Reading,2026-02-01,,312"));
    }

    #[tokio::test]
    async fn bookbuddy_reimport_physical_unless_kindle_tag() {
        use sqlx::sqlite::SqlitePoolOptions;

        let db = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::migrate!("./migrations").run(&db).await.unwrap();

        let user_id: i64 = sqlx::query_scalar(
            "INSERT INTO users (username, display_name) VALUES ('tester', 'Tester') RETURNING id",
        )
        .fetch_one(&db)
        .await
        .unwrap();

        let cfg = crate::config::Config {
            bind_addr: "127.0.0.1:0".into(),
            data_dir: std::env::temp_dir().join("lib_bb_reimport_test"),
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
        let state = AppState {
            db: db.clone(),
            config: Arc::new(cfg),
            http: reqwest::Client::new(),
            user_cache: Arc::default(),
            suggestion_limiter: Arc::default(),
            cover_semaphore: Arc::new(Semaphore::new(2)),
            circle_tx: tokio::sync::broadcast::channel(16).0,
            circle_sse_counts: Arc::default(),
            fulltext: crate::fulltext::FullText::new(&std::env::temp_dir()),
        };

        let bb_csv = "\u{feff}Title,Author,Status,Tags,Wish List\r\n\
Regalbuch,Max Autor,Unread,Favoriten,0\r\n\
Kindlebuch,Max Autor,Unread,Kindle,0\r\n\
Wunschbuch,Max Autor,Unread,,1\r\n";

        // 1. Initial normal import (none marked physical yet)
        let rep1 = import_csv(&state, user_id, bb_csv).await.unwrap();
        assert_eq!(rep1.imported, 3);
        assert_eq!(rep1.physical_updated, 0);

        // Attach an e-book file to Regalbuch to ensure re-import upgrades it to 'both'
        let all1 = books::list_own(&db, user_id).await.unwrap();
        let regal_id = all1.iter().find(|b| b.title == "Regalbuch").unwrap().id.clone();
        sqlx::query(
            "INSERT INTO book_files (id, book_id, format, file_path, original_name, file_size, sha256)
             VALUES ('f1', ?, 'epub', 'files/f1.epub', 'regal.epub', 100, 'abc123')",
        )
        .bind(&regal_id)
        .execute(&db)
        .await
        .unwrap();

        // 2. Re-import with physical_unless_tag = "Kindle"
        let rep2 = import_csv_with_options(
            &state,
            user_id,
            bb_csv,
            CsvImportOptions {
                physical_unless_tag: Some("Kindle".into()),
                only_existing: false,
            },
        )
        .await
        .unwrap();
        assert_eq!(rep2.imported, 0);
        assert_eq!(rep2.physical_updated, 1);

        let all2 = books::list_own(&db, user_id).await.unwrap();
        let regal = all2.iter().find(|b| b.title == "Regalbuch").unwrap();
        let kindle = all2.iter().find(|b| b.title == "Kindlebuch").unwrap();
        let wunsch = all2.iter().find(|b| b.title == "Wunschbuch").unwrap();
        assert_eq!(regal.ownership, "both");
        assert_eq!(kindle.ownership, "digital");
        assert_eq!(wunsch.ownership, "none");

        // 3. Re-import with only_existing = true -> unknown book collected in unresolved for manual add
        let bb_csv_extra = "\u{feff}Title,Author,ISBN,Status\r\n\
Regalbuch,Max Autor,,Unread\r\n\
Unbekanntes Buch,Erika Autor,9780306406157,Unread\r\n\
,Nur Autor Ohne Titel,,Unread\r\n";
        let rep3 = import_csv_with_options(
            &state,
            user_id,
            bb_csv_extra,
            CsvImportOptions {
                physical_unless_tag: None,
                only_existing: true,
            },
        )
        .await
        .unwrap();
        assert_eq!(rep3.imported, 0);
        assert_eq!(rep3.updated, 1);
        assert_eq!(rep3.unresolved.len(), 2);
        assert_eq!(rep3.unresolved[0].title, "Unbekanntes Buch");
        assert_eq!(rep3.unresolved[0].isbn.as_deref(), Some("9780306406157"));
        assert_eq!(rep3.unresolved[1].title, "");
        assert_eq!(rep3.unresolved[1].author.as_deref(), Some("Nur Autor Ohne Titel"));
    }
}
