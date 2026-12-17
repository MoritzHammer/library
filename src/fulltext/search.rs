//! Suche über den Index: Treffer nur für Bücher, die der Nutzer öffnen darf, nach Buch gruppiert.

use std::collections::HashMap;

use serde::Serialize;
use sqlx::SqlitePool;

use super::{
    query::ParsedQuery,
    snippet::{find_snippets, MAX_SNIPPETS_PER_CHAPTER},
};
use crate::{
    books::parse_authors,
    error::AppResult,
    reader,
    state::AppState,
    visibility,
};

/// Obergrenze für Treffer (Kapitel), die die Suche vor dem Gruppieren einliest.
const MAX_CHAPTER_HITS: i64 = 5000;
/// Höchstens so viele Kapitel je Anfrage aus EPUBs lesen (Ausschnitte).
const MAX_CHAPTER_READS: usize = 60;
/// Je Buch höchstens so viele Kapitel prüfen.
const MAX_CHAPTER_READS_PER_BOOK: usize = 6;
pub const MAX_LIMIT: usize = 30;

#[derive(Debug, Clone, Serialize)]
pub struct Stelle {
    pub chapter_idx: usize,
    pub chapter_title: String,
    pub file_id: String,
    pub text: String,
    /// Hervorhebungen als `[start, end]` im `text`.
    pub marks: Vec<[usize; 2]>,
    /// Position des Treffers im Kapiteltext (Zeichen), für die Sprungmarke im Reader.
    pub chapter_start: usize,
    pub chapter_end: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct BookHit {
    pub book_id: String,
    pub title: String,
    pub authors: Vec<String>,
    pub has_cover: bool,
    pub cover_version: i64,
    /// Anzahl der Kapitel mit Treffer.
    pub chapter_count: usize,
    pub stellen: Vec<Stelle>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SearchPage {
    pub total_books: usize,
    pub offset: usize,
    pub limit: usize,
    pub has_more: bool,
    pub books: Vec<BookHit>,
}

struct Hit {
    file_id: String,
    chapter_idx: usize,
    chapter_title: String,
}

/// Führt die Suche aus. `pool` ist der geöffnete Index.
pub async fn search_books(
    state: &AppState,
    pool: &SqlitePool,
    user_id: i64,
    parsed: &ParsedQuery,
    limit: usize,
    offset: usize,
) -> AppResult<SearchPage> {
    let limit = limit.clamp(1, MAX_LIMIT);
    let fts = super::query::to_fts(parsed);
    let rows: Vec<(String, String, i64, String)> = sqlx::query_as(
        "SELECT c.book_id, c.file_id, c.chapter_idx, c.chapter_title
         FROM passages JOIN chapters c ON c.rowid = passages.rowid
         WHERE passages MATCH ?
         ORDER BY passages.rank
         LIMIT ?",
    )
    .bind(&fts)
    .bind(MAX_CHAPTER_HITS)
    .fetch_all(pool)
    .await?;

    // Gruppieren in Trefferreihenfolge, danach nur sichtbare Bücher behalten.
    let mut order: Vec<String> = Vec::new();
    let mut groups: HashMap<String, Vec<Hit>> = HashMap::new();
    for (book_id, file_id, idx, title) in rows {
        if !groups.contains_key(&book_id) {
            order.push(book_id.clone());
        }
        groups.entry(book_id).or_default().push(Hit {
            file_id,
            chapter_idx: idx as usize,
            chapter_title: title,
        });
    }
    let visible: std::collections::HashSet<String> =
        visibility::filter_accessible(&state.db, user_id, &order).await?.into_iter().collect();
    let order: Vec<String> = order.into_iter().filter(|id| visible.contains(id)).collect();

    let total_books = order.len();
    let page_ids: Vec<String> = order.iter().skip(offset).take(limit).cloned().collect();
    let has_more = offset + page_ids.len() < total_books;

    let mut books = Vec::with_capacity(page_ids.len());
    let mut reads_left = MAX_CHAPTER_READS;
    for book_id in page_ids {
        let hits = groups.remove(&book_id).unwrap_or_default();
        let chapter_count = hits.len();
        let info: Option<(String, String, bool, i64)> = sqlx::query_as(
            "SELECT title, authors, has_cover, cover_version FROM books WHERE id = ?",
        )
        .bind(&book_id)
        .fetch_optional(&state.db)
        .await?;
        let Some((title, authors, has_cover, cover_version)) = info else {
            continue;
        };
        let stellen = collect_stellen(state, &book_id, &hits, parsed, &mut reads_left).await?;
        // Ohne lesbaren Ausschnitt (z. B. veraltete Datei) wird das Buch nicht gezeigt.
        if stellen.is_empty() {
            continue;
        }
        books.push(BookHit {
            book_id,
            title,
            authors: parse_authors(&authors),
            has_cover,
            cover_version,
            chapter_count,
            stellen,
        });
    }

    Ok(SearchPage {
        total_books,
        offset,
        limit,
        has_more,
        books,
    })
}

async fn collect_stellen(
    state: &AppState,
    book_id: &str,
    hits: &[Hit],
    parsed: &ParsedQuery,
    reads_left: &mut usize,
) -> AppResult<Vec<Stelle>> {
    let mut out: Vec<Stelle> = Vec::new();
    let mut paths: HashMap<String, Option<std::path::PathBuf>> = HashMap::new();
    let mut checked = 0usize;
    for hit in hits {
        if out.len() >= MAX_SNIPPETS_PER_CHAPTER || *reads_left == 0 || checked >= MAX_CHAPTER_READS_PER_BOOK {
            break;
        }
        let path = match paths.get(&hit.file_id) {
            Some(p) => p.clone(),
            None => {
                let p = resolve_path(state, book_id, &hit.file_id).await?;
                paths.insert(hit.file_id.clone(), p.clone());
                p
            }
        };
        let Some(path) = path else { continue };
        checked += 1;
        *reads_left -= 1;
        let idx = hit.chapter_idx;
        let chars = match tokio::task::spawn_blocking(move || reader::chapter_text(&path, idx)).await {
            Ok(Ok(chars)) => chars,
            _ => continue,
        };
        let terms = parsed.terms.clone();
        let prefix = parsed.prefix_last;
        let snippets = tokio::task::spawn_blocking(move || find_snippets(&chars, &terms, prefix))
            .await
            .unwrap_or_default();
        for sn in snippets {
            if out.len() >= MAX_SNIPPETS_PER_CHAPTER {
                break;
            }
            out.push(Stelle {
                chapter_idx: hit.chapter_idx,
                chapter_title: hit.chapter_title.clone(),
                file_id: hit.file_id.clone(),
                text: sn.text,
                marks: sn.marks.into_iter().map(|(a, b)| [a, b]).collect(),
                chapter_start: sn.chapter_start,
                chapter_end: sn.chapter_end,
            });
        }
    }
    Ok(out)
}

/// Absoluter Pfad eines EPUBs der Hauptdatenbank. `None`, wenn die Datei nicht mehr existiert.
async fn resolve_path(state: &AppState, book_id: &str, file_id: &str) -> AppResult<Option<std::path::PathBuf>> {
    let rel: Option<String> = sqlx::query_scalar(
        "SELECT file_path FROM book_files WHERE id = ? AND book_id = ? AND format = 'epub'",
    )
    .bind(file_id)
    .bind(book_id)
    .fetch_optional(&state.db)
    .await?;
    Ok(rel.map(|r| state.config.books_dir().join(r)).filter(|p| p.exists()))
}
