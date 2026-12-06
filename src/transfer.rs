//! Export (CSV / JSON) and Goodreads CSV Import (inspired by Jelu & Ryot).

use std::collections::HashMap;

use serde::Serialize;
use sqlx::{FromRow, SqlitePool};

use crate::{
    books::{self, BookInput, ReadingInput},
    error::{AppError, AppResult},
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
    pub page_count: Option<i64>,
    pub series: Option<String>,
    pub series_index: Option<f64>,
    pub genres: Option<String>,
    pub formats: Option<String>,
    pub status: String,
    pub rating: Option<i64>,
    pub current_page: Option<i64>,
    pub started_at: Option<String>,
    pub finished_at: Option<String>,
    pub notes: Option<String>,
    pub created_at: String,
}

async fn load_export_rows(db: &SqlitePool, user_id: i64) -> AppResult<Vec<ExportRow>> {
    let rows = sqlx::query_as::<_, ExportRow>(
        "SELECT b.id, b.title, b.subtitle, b.authors, b.isbn13, b.isbn10, b.publisher, b.published_date,
                b.language, b.page_count, b.series, b.series_index, b.created_at,
                COALESCE(rs.status, 'unread') AS status, rs.rating, rs.current_page,
                rs.started_at, rs.finished_at, rs.notes,
                (SELECT group_concat(g.name, '; ') FROM book_genres bg JOIN genres g ON g.id = bg.genre_id
                  WHERE bg.book_id = b.id) AS genres,
                (SELECT group_concat(f.format, ', ') FROM book_files f WHERE f.book_id = b.id) AS formats
         FROM books b
         LEFT JOIN reading_states rs ON rs.book_id = b.id AND rs.user_id = ?
         ORDER BY b.title COLLATE NOCASE",
    )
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
    let mut out = String::from("\u{feff}Title,Subtitle,Authors,ISBN13,ISBN10,Publisher,Published,Language,Pages,Series,SeriesIndex,Genres,Formats,Status,Stars,CurrentPage,StartedAt,FinishedAt,Notes\r\n");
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
            csv_cell(r.formats.as_deref().unwrap_or("")),
            csv_cell(&r.status),
            stars,
            r.current_page.map(|n| n.to_string()).unwrap_or_default(),
            csv_cell(r.started_at.as_deref().unwrap_or("")),
            csv_cell(r.finished_at.as_deref().unwrap_or("")),
            csv_cell(r.notes.as_deref().unwrap_or("")),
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

// ─── GOODREADS CSV IMPORT ───

#[derive(Debug, Serialize)]
pub struct GoodreadsImportReport {
    pub imported: usize,
    pub updated: usize,
    pub skipped: usize,
    pub errors: Vec<String>,
}

/// Minimal RFC-4180 CSV parser handling quoted fields, escaped quotes and embedded newlines.
fn parse_csv(input: &str) -> Vec<Vec<String>> {
    let text = input.strip_prefix('\u{feff}').unwrap_or(input);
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
        } else {
            match c {
                '"' => in_quotes = true,
                ',' => {
                    row.push(std::mem::take(&mut cell));
                }
                '\r' => {
                    if chars.peek() == Some(&'\n') {
                        chars.next();
                    }
                    row.push(std::mem::take(&mut cell));
                    if row.iter().any(|s| !s.trim().is_empty()) {
                        rows.push(std::mem::take(&mut row));
                    } else {
                        row.clear();
                    }
                }
                '\n' => {
                    row.push(std::mem::take(&mut cell));
                    if row.iter().any(|s| !s.trim().is_empty()) {
                        rows.push(std::mem::take(&mut row));
                    } else {
                        row.clear();
                    }
                }
                _ => cell.push(c),
            }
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

fn clean_goodreads_isbn(raw: &str) -> Option<String> {
    // Goodreads wraps ISBNs like `="9780306406157"` to stop Excel stripping leading zeros.
    let stripped = raw.trim().trim_start_matches('=').trim_matches('"').trim();
    if stripped.is_empty() { None } else { Some(stripped.to_string()) }
}

fn parse_goodreads_date(raw: &str) -> Option<String> {
    let s = raw.trim().replace('/', "-");
    if crate::util::parse_date(&s).is_some() { Some(s) } else { None }
}

pub async fn import_goodreads_csv(db: &SqlitePool, user_id: i64, csv_text: &str) -> AppResult<GoodreadsImportReport> {
    let rows = parse_csv(csv_text);
    if rows.len() < 2 {
        return Err(AppError::bad("Die CSV-Datei enthält keine Bücher."));
    }
    let header: HashMap<String, usize> = rows[0]
        .iter()
        .enumerate()
        .map(|(i, h)| (h.trim().to_ascii_lowercase(), i))
        .collect();
    if !header.contains_key("title") {
        return Err(AppError::bad("Keine Spalte „Title“ gefunden. Handelt es sich um einen Goodreads-Export?"));
    }

    let get = |row: &[String], name: &str| -> String {
        header
            .get(name)
            .and_then(|&i| row.get(i))
            .map(|s| s.trim().to_string())
            .unwrap_or_default()
    };

    let mut report = GoodreadsImportReport { imported: 0, updated: 0, skipped: 0, errors: Vec::new() };

    for (line_idx, row) in rows.iter().skip(1).enumerate() {
        let title = get(row, "title");
        if title.is_empty() {
            report.skipped += 1;
            continue;
        }
        let mut authors = Vec::new();
        let main_author = get(row, "author");
        if !main_author.is_empty() {
            authors.push(main_author);
        }
        for a in get(row, "additional authors").split(',').map(str::trim).filter(|s| !s.is_empty()) {
            if !authors.iter().any(|x| x.eq_ignore_ascii_case(a)) {
                authors.push(a.to_string());
            }
        }

        let isbn_raw = clean_goodreads_isbn(&get(row, "isbn13")).or_else(|| clean_goodreads_isbn(&get(row, "isbn")));
        let (isbn13, isbn10) = isbn_raw
            .as_deref()
            .and_then(normalize_isbn)
            .map(|(i13, i10)| (Some(i13), i10))
            .unwrap_or((None, None));

        let page_count = get(row, "number of pages").parse::<i64>().ok().filter(|&p| p > 0);
        let published = clean(Some(get(row, "original publication year")))
            .or_else(|| clean(Some(get(row, "year published"))));
        let publisher = clean(Some(get(row, "publisher")));

        let genres: Vec<String> = get(row, "bookshelves")
            .split(',')
            .map(str::trim)
            .filter(|s| !s.is_empty() && !matches!(s.to_ascii_lowercase().as_str(), "read" | "to-read" | "currently-reading"))
            .map(str::to_string)
            .collect();

        // Find existing book by ISBN13 or exact title.
        let existing_id = if let Some(ref i13) = isbn13 {
            books::find_by_isbn(db, i13).await?
        } else {
            None
        }
        .or(books::find_by_title(db, &title).await?);

        let book_id = if let Some(id) = existing_id {
            report.updated += 1;
            id
        } else {
            let input = BookInput {
                title: title.clone(),
                subtitle: None,
                authors,
                isbn13,
                isbn10,
                publisher,
                published_date: published,
                language: None,
                description: None,
                page_count,
                page_count_source: page_count.map(|_| "metadata".into()),
                series: None,
                series_index: None,
                genres,
                cover_url: None,
            };
            match input.normalized() {
                Ok(norm) => {
                    let mut tx = db.begin().await?;
                    let id = books::insert(&mut tx, &norm, user_id).await?;
                    tx.commit().await?;
                    report.imported += 1;
                    id
                }
                Err(err) => {
                    report.errors.push(format!("Zeile {}: {}", line_idx + 2, err.user_message()));
                    continue;
                }
            }
        };

        let shelf = get(row, "exclusive shelf").to_ascii_lowercase();
        let status = match shelf.as_str() {
            "read" => "read",
            "currently-reading" => "reading",
            _ => "unread",
        };
        let rating = get(row, "my rating")
            .parse::<f64>()
            .ok()
            .filter(|&r| (1.0..=5.0).contains(&r))
            .map(|r| (r * 2.0).round() as i64);
        let finished_at = parse_goodreads_date(&get(row, "date read"));
        let notes = clean(Some(get(row, "my review")));

        if status != "unread" || rating.is_some() || notes.is_some() {
            let _ = books::save_reading(
                db,
                user_id,
                &book_id,
                ReadingInput {
                    status: status.into(),
                    rating,
                    current_page: None,
                    current_chapter: None,
                    started_at: None,
                    finished_at,
                    notes,
                },
            )
            .await;
        }
    }

    report.errors.truncate(20);
    Ok(report)
}
