use serde::Serialize;
use sqlx::SqlitePool;

use crate::{
    error::{AppError, AppResult},
    util::now_iso,
};

use super::*;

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
    let rows: Vec<(String, String, Option<String>, String)> = sqlx::query_as(sqlx::AssertSqlSafe(own_sql.as_str())).fetch_all(db).await?;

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
