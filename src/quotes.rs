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
    pub is_shared: bool,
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
    is_shared: bool,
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
            is_shared: r.is_shared,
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
    #[serde(default)]
    pub is_shared: bool,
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
    #[serde(default)]
    pub is_shared: Option<bool>,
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
               q.quote_text, q.page_ref, q.note, q.is_favorite, q.is_shared, q.created_at
        FROM book_quotes q
        JOIN books b ON b.id = q.book_id
        WHERE q.user_id = ?
          AND (b.added_by = q.user_id OR b.shared = 1)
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
    let exists: Option<String> = sqlx::query_scalar("SELECT id FROM books WHERE id = ? AND (added_by = ? OR shared = 1)")
        .bind(book_id)
        .bind(user_id)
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
        "INSERT INTO book_quotes (id, user_id, book_id, quote_text, page_ref, note, is_favorite, is_shared, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(user_id)
    .bind(book_id)
    .bind(&text)
    .bind(&page_ref)
    .bind(&note)
    .bind(input.is_favorite)
    .bind(input.is_shared)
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
               q.quote_text, q.page_ref, q.note, q.is_favorite, q.is_shared, q.created_at
        FROM book_quotes q
        JOIN books b ON b.id = q.book_id
        WHERE q.user_id = ? AND q.id = ? AND (b.added_by = q.user_id OR b.shared = 1)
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
    let next_shared = patch.is_shared.unwrap_or(cur.is_shared);

    sqlx::query(
        "UPDATE book_quotes SET quote_text = ?, page_ref = ?, note = ?, is_favorite = ?, is_shared = ?
         WHERE id = ? AND user_id = ?",
    )
    .bind(&next_text)
    .bind(&next_page)
    .bind(&next_note)
    .bind(next_fav)
    .bind(next_shared)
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
            let mut conn = db.acquire().await?;
            let new_id = crate::books::insert(&mut conn, &input, user_id).await?;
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
            "INSERT INTO book_quotes (id, user_id, book_id, quote_text, page_ref, note, is_favorite, created_at)
             VALUES (?, ?, ?, ?, ?, ?, 0, ?)",
        )
        .bind(new_id())
        .bind(user_id)
        .bind(&book_id)
        .bind(&text)
        .bind(&clip.page_ref)
        .bind(&note)
        .bind(clip.added_at.clone().unwrap_or_else(now_iso))
        .execute(db)
        .await?;
        imported += 1;
    }

    let mut unmatched_books: Vec<String> = unmatched_set.into_iter().collect();
    unmatched_books.sort();

    Ok(ClippingsImportReport { parsed, imported, skipped_duplicates, created_books, unmatched_books })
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
        let quotes = list_quotes(&state.db, uid, None, false, None).await.unwrap();
        assert_eq!(quotes.len(), 1);
        assert_eq!(quotes[0].book_title, "Dune");
        assert_eq!(quotes[0].book_authors, vec!["Frank Herbert".to_string()]);
        assert_eq!(quotes[0].created_at, "2025-03-04T14:05:09Z");

        // Zweiter Import: Duplikate werden übersprungen, kein zweites Buch.
        let rep = import_kindle_clippings(&state.db, uid, sample, true).await.unwrap();
        assert_eq!((rep.imported, rep.skipped_duplicates, rep.created_books), (0, 1, 0));
    }
}
