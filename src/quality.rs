//! Metadaten-Qualitätsinbox mit Feldherkunft und Schutz manueller Korrekturen (T10).

use std::collections::{HashMap, HashSet};

use axum::{
    extract::{Extension, State},
    http::StatusCode,
    Json,
};
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, SqliteConnection, SqlitePool};

use crate::{
    auth::CurrentUser,
    books::{self, BookDetail},
    error::{AppError, AppResult},
    state::AppState,
    util::now_iso,
    visibility,
};

pub const RULE_PLACEHOLDER_TITLE: &str = "placeholder_title";
pub const RULE_MISSING_AUTHOR: &str = "missing_author";
pub const RULE_SUSPICIOUS_PAGES: &str = "suspicious_pages";
pub const RULE_AUTHOR_VARIANT: &str = "author_variant";
pub const RULE_SERIES_CONFLICT: &str = "series_conflict";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct QualityIssue {
    pub book_id: String,
    pub book_title: String,
    pub rule: String,
    pub field: String,
    pub current_value: Option<String>,
    pub suggested_value: Option<String>,
    pub source: String,
    pub reason: String,
}

#[derive(Debug, Deserialize)]
pub struct DismissIssueBody {
    pub book_id: String,
    pub rule: String,
}

#[derive(Debug, Deserialize)]
pub struct ApplyIssueBody {
    pub book_id: String,
    pub rule: String,
    #[serde(default)]
    pub field: Option<String>,
    #[serde(default, alias = "new_value", alias = "suggested_value")]
    pub value: Option<serde_json::Value>,
}

#[derive(FromRow)]
struct QualityBookRow {
    id: String,
    title: String,
    authors: String,
    page_count: Option<i64>,
    page_count_source: Option<String>,
    series: Option<String>,
    series_index: Option<f64>,
    has_file: bool,
}

struct ParsedBook {
    id: String,
    title: String,
    authors: Vec<String>,
    page_count: Option<i64>,
    page_count_source: Option<String>,
    series: Option<String>,
    series_index: Option<f64>,
    has_file: bool,
}

pub fn normalize_rule(raw: &str) -> AppResult<&'static str> {
    match raw.trim() {
        RULE_PLACEHOLDER_TITLE => Ok(RULE_PLACEHOLDER_TITLE),
        RULE_MISSING_AUTHOR => Ok(RULE_MISSING_AUTHOR),
        RULE_SUSPICIOUS_PAGES => Ok(RULE_SUSPICIOUS_PAGES),
        RULE_AUTHOR_VARIANT => Ok(RULE_AUTHOR_VARIANT),
        RULE_SERIES_CONFLICT => Ok(RULE_SERIES_CONFLICT),
        _ => Err(AppError::bad("Unbekannte Qualitätsregel.")),
    }
}

fn rule_default_field(rule: &str) -> &'static str {
    match rule {
        RULE_PLACEHOLDER_TITLE => "title",
        RULE_MISSING_AUTHOR | RULE_AUTHOR_VARIANT => "authors",
        RULE_SUSPICIOUS_PAGES => "page_count",
        RULE_SERIES_CONFLICT => "series_index",
        _ => "title",
    }
}

fn normalize_field_name(raw: &str) -> AppResult<&'static str> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "title" => Ok("title"),
        "authors" | "author" => Ok("authors"),
        "page_count" | "pages" => Ok("page_count"),
        "series_index" => Ok("series_index"),
        "series" => Ok("series"),
        _ => Err(AppError::bad("Unbekanntes Metadatenfeld.")),
    }
}

fn is_manual_protected(manual_fields: &HashSet<(String, String)>, book_id: &str, field: &str) -> bool {
    if manual_fields.contains(&(book_id.to_string(), field.to_string())) {
        return true;
    }
    match field {
        "page_count" => manual_fields.contains(&(book_id.to_string(), "pages".to_string())),
        "authors" => manual_fields.contains(&(book_id.to_string(), "author".to_string())),
        _ => false,
    }
}

/// Markiert manuell gepflegte Felder in `book_manual_fields`, damit automatische
/// Hinweise oder Nachladungen sie nicht mehr unbeabsichtigt überschreiben.
pub async fn mark_manual_fields(
    conn: &mut SqliteConnection,
    book_id: &str,
    user_id: i64,
    fields: &[&str],
) -> AppResult<()> {
    if fields.is_empty() {
        return Ok(());
    }
    let now = now_iso();
    for raw in fields {
        let canonical = normalize_field_name(raw)?;
        sqlx::query(
            "INSERT INTO book_manual_fields (book_id, user_id, field, updated_at)
             VALUES (?, ?, ?, ?)
             ON CONFLICT(book_id, user_id, field) DO UPDATE SET updated_at = excluded.updated_at",
        )
        .bind(book_id)
        .bind(user_id)
        .bind(canonical)
        .bind(&now)
        .execute(&mut *conn)
        .await?;
    }
    Ok(())
}

fn is_placeholder_title(title: &str) -> bool {
    let trimmed = title.trim();
    if trimmed.is_empty() || trimmed.chars().count() <= 1 {
        return true;
    }
    matches!(
        trimmed.to_lowercase().as_str(),
        "unknown" | "unbekannt" | "untitled" | "ohne titel" | "test" | "book" | "ebook" | "buch"
    )
}

fn is_placeholder_author(author: &str) -> bool {
    let trimmed = author.trim();
    if trimmed.is_empty() {
        return true;
    }
    matches!(
        trimmed.to_lowercase().as_str(),
        "unknown" | "unbekannt" | "anonymous" | "n/a"
    )
}

fn collapse_spaces(raw: &str) -> String {
    raw.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn flip_comma_name(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.matches(',').count() == 1 {
        if let Some((last, first)) = trimmed.split_once(',') {
            let last = last.trim();
            let first = first.trim();
            let first_lower = first.to_ascii_lowercase();
            let is_suffix = matches!(
                first_lower.trim_end_matches('.'),
                "jr" | "sr" | "ii" | "iii" | "iv" | "phd" | "md"
            );
            if !last.is_empty() && !first.is_empty() && !is_suffix {
                return collapse_spaces(&format!("{first} {last}"));
            }
        }
    }
    collapse_spaces(trimmed)
}

fn fold_author_chars(raw: &str) -> String {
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
            'ó' | 'ò' | 'ô' | 'õ' | 'ø' => out.push('o'),
            'ú' | 'ù' | 'û' => out.push('u'),
            'ñ' | 'ń' => out.push('n'),
            'ç' | 'ć' | 'č' => out.push('c'),
            'ý' | 'ÿ' => out.push('y'),
            'ł' => out.push('l'),
            'ś' | 'š' => out.push('s'),
            'ź' | 'ż' | 'ž' => out.push('z'),
            '.' => out.push(' '),
            _ => out.push(c),
        }
    }
    collapse_spaces(&out)
}

pub(crate) fn author_group_key(raw: &str) -> String {
    fold_author_chars(&flip_comma_name(raw))
}

fn is_mixed_case(s: &str) -> bool {
    s.chars().any(|c| c.is_uppercase()) && s.chars().any(|c| c.is_lowercase())
}

fn pick_canonical_author(counts: &HashMap<String, usize>) -> Option<String> {
    counts
        .iter()
        .max_by(|(name_a, count_a), (name_b, count_b)| {
            count_a
                .cmp(count_b)
                .then_with(|| (!name_a.contains(',')).cmp(&(!name_b.contains(','))))
                .then_with(|| is_mixed_case(name_a).cmp(&is_mixed_case(name_b)))
                .then_with(|| (!name_a.contains("  ")).cmp(&(!name_b.contains("  "))))
                .then_with(|| name_b.chars().count().cmp(&name_a.chars().count()))
                .then_with(|| name_b.cmp(name_a))
        })
        .map(|(name, _)| name.clone())
}

fn quantize_series_index(idx: f64) -> i64 {
    (idx * 1000.0).round() as i64
}

fn format_series_index(idx: f64) -> String {
    if (idx - idx.round()).abs() < 1e-6 {
        format!("{}", idx.round() as i64)
    } else {
        let s = format!("{idx:.2}");
        s.trim_end_matches('0').trim_end_matches('.').to_string()
    }
}

fn book_default_source(has_file: bool) -> &'static str {
    if has_file {
        "ebook"
    } else {
        "library"
    }
}

pub async fn list_issues(db: &SqlitePool, user_id: i64) -> AppResult<Vec<QualityIssue>> {
    let own_cond = visibility::own("b", user_id);
    let sql = format!(
        "SELECT b.id, b.title, b.authors, b.page_count, b.page_count_source,
                b.series, b.series_index,
                EXISTS(SELECT 1 FROM book_files bf WHERE bf.book_id = b.id) AS has_file
         FROM books b
         WHERE {own_cond}"
    );
    let rows: Vec<QualityBookRow> = sqlx::query_as(sqlx::AssertSqlSafe(sql.as_str())).fetch_all(db).await?;
    if rows.is_empty() {
        return Ok(Vec::new());
    }

    let dismissed_rows: Vec<(String, String)> = sqlx::query_as(
        "SELECT book_id, rule FROM quality_dismissals WHERE user_id = ?",
    )
    .bind(user_id)
    .fetch_all(db)
    .await?;
    let dismissed: HashSet<(String, String)> = dismissed_rows.into_iter().collect();

    let manual_rows: Vec<(String, String)> = sqlx::query_as(
        "SELECT book_id, field FROM book_manual_fields WHERE user_id = ?",
    )
    .bind(user_id)
    .fetch_all(db)
    .await?;
    let manual_fields: HashSet<(String, String)> = manual_rows
        .into_iter()
        .map(|(bid, f)| (bid, f.trim().to_ascii_lowercase()))
        .collect();

    let books: Vec<ParsedBook> = rows
        .into_iter()
        .map(|r| {
            let authors: Vec<String> = books::parse_authors(&r.authors)
                .into_iter()
                .map(|a| a.trim().to_string())
                .filter(|a| !a.is_empty())
                .collect();
            let series = r
                .series
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            ParsedBook {
                id: r.id,
                title: r.title,
                authors,
                page_count: r.page_count,
                page_count_source: r.page_count_source,
                series,
                series_index: r.series_index,
                has_file: r.has_file,
            }
        })
        .collect();

    // 1. Häufigste Autorenschreibweise je normalisierter Gruppe ermitteln.
    let mut author_groups: HashMap<String, HashMap<String, usize>> = HashMap::new();
    for book in &books {
        for author in &book.authors {
            if is_placeholder_author(author) {
                continue;
            }
            let key = author_group_key(author);
            if key.is_empty() {
                continue;
            }
            *author_groups
                .entry(key)
                .or_default()
                .entry(author.clone())
                .or_insert(0) += 1;
        }
    }
    let mut canonical_authors: HashMap<String, String> = HashMap::new();
    for (key, counts) in &author_groups {
        if counts.len() > 1 {
            if let Some(best) = pick_canonical_author(counts) {
                canonical_authors.insert(key.clone(), best);
            }
        }
    }

    // 2. Reihenstatistik für Konflikte (doppelte oder fehlende Bandnummern) ermitteln.
    struct SeriesStats {
        display_name: String,
        has_any_index: bool,
        index_counts: HashMap<i64, usize>,
    }
    let mut series_map: HashMap<String, SeriesStats> = HashMap::new();
    for book in &books {
        let Some(ref series_name) = book.series else {
            continue;
        };
        let key = series_name.to_lowercase();
        let entry = series_map.entry(key).or_insert_with(|| SeriesStats {
            display_name: series_name.clone(),
            has_any_index: false,
            index_counts: HashMap::new(),
        });
        if let Some(idx) = book.series_index {
            entry.has_any_index = true;
            *entry.index_counts.entry(quantize_series_index(idx)).or_insert(0) += 1;
        }
    }

    let mut issues: Vec<QualityIssue> = Vec::new();
    let should_skip = |book_id: &str, rule: &str, field: &str| -> bool {
        dismissed.contains(&(book_id.to_string(), rule.to_string()))
            || is_manual_protected(&manual_fields, book_id, field)
    };

    for book in &books {
        let default_src = book_default_source(book.has_file);

        // Regel 1: placeholder_title
        if !should_skip(&book.id, RULE_PLACEHOLDER_TITLE, "title") && is_placeholder_title(&book.title) {
            let trimmed = book.title.trim();
            let reason = if trimmed.is_empty() || trimmed.chars().count() <= 1 {
                "Der Titel ist leer oder zu kurz (Platzhalter).".to_string()
            } else {
                format!("„{trimmed}“ wirkt wie ein generischer Platzhaltertitel.")
            };
            issues.push(QualityIssue {
                book_id: book.id.clone(),
                book_title: book.title.clone(),
                rule: RULE_PLACEHOLDER_TITLE.into(),
                field: "title".into(),
                current_value: if trimmed.is_empty() {
                    None
                } else {
                    Some(book.title.clone())
                },
                suggested_value: None,
                source: default_src.into(),
                reason,
            });
        }

        // Regel 2: missing_author
        let has_missing_author = book.authors.is_empty()
            || book.authors.iter().any(|a| is_placeholder_author(a));
        if !should_skip(&book.id, RULE_MISSING_AUTHOR, "authors") && has_missing_author {
            let reason = if book.authors.is_empty() {
                "Für dieses Buch ist kein Autor eingetragen.".to_string()
            } else {
                format!(
                    "Der Autor „{}“ ist ein Platzhalter.",
                    book.authors.join(", ")
                )
            };
            issues.push(QualityIssue {
                book_id: book.id.clone(),
                book_title: book.title.clone(),
                rule: RULE_MISSING_AUTHOR.into(),
                field: "authors".into(),
                current_value: if book.authors.is_empty() {
                    None
                } else {
                    Some(book.authors.join(", "))
                },
                suggested_value: None,
                source: default_src.into(),
                reason,
            });
        }

        // Regel 3: suspicious_pages
        if !should_skip(&book.id, RULE_SUSPICIOUS_PAGES, "page_count") {
            if let Some(pages) = book.page_count {
                if pages <= 0 || pages > 4000 {
                    let source = book
                        .page_count_source
                        .clone()
                        .unwrap_or_else(|| default_src.into());
                    let reason = if pages <= 0 {
                        format!("Seitenzahl {pages} ist unplausibel (<= 0).")
                    } else {
                        format!("Seitenzahl {pages} ist ungewöhnlich hoch (> 4000).")
                    };
                    issues.push(QualityIssue {
                        book_id: book.id.clone(),
                        book_title: book.title.clone(),
                        rule: RULE_SUSPICIOUS_PAGES.into(),
                        field: "page_count".into(),
                        current_value: Some(pages.to_string()),
                        suggested_value: None,
                        source,
                        reason,
                    });
                }
            }
        }

        // Regel 4: author_variant
        if !should_skip(&book.id, RULE_AUTHOR_VARIANT, "authors") && !book.authors.is_empty() {
            let mut changed = false;
            let mut suggested_list: Vec<String> = Vec::with_capacity(book.authors.len());
            let mut changed_targets: Vec<String> = Vec::new();
            for author in &book.authors {
                if is_placeholder_author(author) {
                    suggested_list.push(author.clone());
                    continue;
                }
                let key = author_group_key(author);
                if let Some(canonical) = canonical_authors.get(&key) {
                    if canonical != author {
                        changed = true;
                        changed_targets.push(canonical.clone());
                        if !suggested_list.iter().any(|x| x == canonical) {
                            suggested_list.push(canonical.clone());
                        }
                        continue;
                    }
                }
                if !suggested_list.iter().any(|x| x == author) {
                    suggested_list.push(author.clone());
                }
            }
            if changed {
                let current_val = if book.authors.len() == 1 {
                    book.authors[0].clone()
                } else {
                    book.authors.join("; ")
                };
                let suggested_val = if suggested_list.len() == 1 {
                    suggested_list[0].clone()
                } else {
                    suggested_list.join("; ")
                };
                let primary_target = changed_targets
                    .into_iter()
                    .next()
                    .unwrap_or_else(|| suggested_val.clone());
                issues.push(QualityIssue {
                    book_id: book.id.clone(),
                    book_title: book.title.clone(),
                    rule: RULE_AUTHOR_VARIANT.into(),
                    field: "authors".into(),
                    current_value: Some(current_val),
                    suggested_value: Some(suggested_val),
                    source: "library".into(),
                    reason: format!(
                        "Abweichende Autorenschreibweise (häufigste Schreibweise im Bestand: „{primary_target}“)."
                    ),
                });
            }
        }

        // Regel 5: series_conflict
        if !should_skip(&book.id, RULE_SERIES_CONFLICT, "series_index") {
            if let Some(ref series_name) = book.series {
                if let Some(stats) = series_map.get(&series_name.to_lowercase()) {
                    match book.series_index {
                        None if stats.has_any_index => {
                            issues.push(QualityIssue {
                                book_id: book.id.clone(),
                                book_title: book.title.clone(),
                                rule: RULE_SERIES_CONFLICT.into(),
                                field: "series_index".into(),
                                current_value: None,
                                suggested_value: None,
                                source: "library".into(),
                                reason: format!(
                                    "Bandnummer in Reihe „{}“ fehlt, obwohl andere Bände nummeriert sind.",
                                    stats.display_name
                                ),
                            });
                        }
                        Some(idx) => {
                            let cnt = stats
                                .index_counts
                                .get(&quantize_series_index(idx))
                                .copied()
                                .unwrap_or(0);
                            if cnt >= 2 {
                                let formatted = format_series_index(idx);
                                issues.push(QualityIssue {
                                    book_id: book.id.clone(),
                                    book_title: book.title.clone(),
                                    rule: RULE_SERIES_CONFLICT.into(),
                                    field: "series_index".into(),
                                    current_value: Some(formatted.clone()),
                                    suggested_value: None,
                                    source: "library".into(),
                                    reason: format!(
                                        "Bandnummer {formatted} ist in Reihe „{}“ doppelt vergeben.",
                                        stats.display_name
                                    ),
                                });
                            }
                        }
                        _ => {}
                    }
                }
            }
        }
    }

    issues.sort_by(|a, b| {
        a.book_title
            .to_lowercase()
            .cmp(&b.book_title.to_lowercase())
            .then_with(|| a.book_id.cmp(&b.book_id))
            .then_with(|| a.rule.cmp(&b.rule))
    });

    Ok(issues)
}

async fn ensure_own_book_row(db: &SqlitePool, user_id: i64, book_id: &str) -> AppResult<()> {
    let sql = format!(
        "SELECT 1 FROM books b WHERE b.id = ? AND {}",
        visibility::own("b", user_id)
    );
    let hit: Option<i64> = sqlx::query_scalar(sqlx::AssertSqlSafe(sql.as_str()))
        .bind(book_id)
        .fetch_optional(db)
        .await?;
    hit.map(|_| ()).ok_or(AppError::NotFound)
}

pub async fn dismiss_issue(
    db: &SqlitePool,
    user_id: i64,
    book_id: &str,
    rule: &str,
) -> AppResult<()> {
    let rule = normalize_rule(rule)?;
    let bid = book_id.trim();
    if bid.is_empty() {
        return Err(AppError::bad("Buch-ID fehlt."));
    }
    ensure_own_book_row(db, user_id, bid).await?;

    sqlx::query(
        "INSERT INTO quality_dismissals (user_id, book_id, rule, dismissed_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id, book_id, rule) DO UPDATE SET dismissed_at = excluded.dismissed_at",
    )
    .bind(user_id)
    .bind(bid)
    .bind(rule)
    .bind(now_iso())
    .execute(db)
    .await?;
    Ok(())
}

fn parse_authors_value(val: &serde_json::Value) -> AppResult<Vec<String>> {
    let raw_list: Vec<String> = match val {
        serde_json::Value::Array(arr) => arr
            .iter()
            .filter_map(|v| v.as_str().map(str::to_string))
            .collect(),
        serde_json::Value::String(s) => {
            let trimmed = s.trim();
            if trimmed.starts_with('[') && trimmed.ends_with(']') {
                if let Ok(parsed) = serde_json::from_str::<Vec<String>>(trimmed) {
                    parsed
                } else {
                    vec![trimmed.to_string()]
                }
            } else if trimmed.contains(';') {
                trimmed.split(';').map(|p| p.trim().to_string()).collect()
            } else if let Some((before_comma, after_comma)) = trimmed.split_once(',') {
                if before_comma.trim().split_whitespace().count() >= 2
                    && after_comma.trim().split_whitespace().count() >= 2
                {
                    trimmed.split(',').map(|p| p.trim().to_string()).collect()
                } else {
                    vec![trimmed.to_string()]
                }
            } else {
                vec![trimmed.to_string()]
            }
        }
        _ => return Err(AppError::bad("Ungültige Autorenangabe.")),
    };

    let mut out: Vec<String> = Vec::new();
    for a in raw_list.iter().map(|s| s.trim()).filter(|s| !s.is_empty()) {
        if !out.iter().any(|x| x.eq_ignore_ascii_case(a)) {
            out.push(a.to_string());
        }
    }
    if out.is_empty() {
        return Err(AppError::bad("Mindestens ein Autor ist erforderlich."));
    }
    Ok(out)
}

fn parse_pages_value(val: &serde_json::Value) -> AppResult<i64> {
    let pages = match val {
        serde_json::Value::Number(n) => n
            .as_i64()
            .or_else(|| n.as_f64().map(|f| f.round() as i64))
            .ok_or_else(|| AppError::bad("Ungültige Seitenzahl."))?,
        serde_json::Value::String(s) => s
            .trim()
            .parse::<i64>()
            .map_err(|_| AppError::bad("Ungültige Seitenzahl."))?,
        _ => return Err(AppError::bad("Ungültige Seitenzahl.")),
    };
    if !(1..=100_000).contains(&pages) {
        return Err(AppError::bad(
            "Die Seitenzahl muss zwischen 1 und 100.000 liegen.",
        ));
    }
    Ok(pages)
}

fn parse_series_index_value(val: &serde_json::Value) -> AppResult<f64> {
    let idx = match val {
        serde_json::Value::Number(n) => n
            .as_f64()
            .ok_or_else(|| AppError::bad("Ungültige Bandnummer."))?,
        serde_json::Value::String(s) => s
            .trim()
            .replace(',', ".")
            .parse::<f64>()
            .map_err(|_| AppError::bad("Ungültige Bandnummer."))?,
        _ => return Err(AppError::bad("Ungültige Bandnummer.")),
    };
    if !idx.is_finite() || idx < 0.0 || idx > 100_000.0 {
        return Err(AppError::bad("Die Bandnummer ist ungültig."));
    }
    Ok(idx)
}

pub async fn apply_issue(
    db: &SqlitePool,
    user_id: i64,
    input: ApplyIssueBody,
) -> AppResult<BookDetail> {
    let rule = normalize_rule(&input.rule)?;
    let bid = input.book_id.trim();
    if bid.is_empty() {
        return Err(AppError::bad("Buch-ID fehlt."));
    }
    ensure_own_book_row(db, user_id, bid).await?;

    let expected_field = rule_default_field(rule);
    let target_field = match input.field.as_deref() {
        Some(raw) if !raw.trim().is_empty() => normalize_field_name(raw)?,
        _ => expected_field,
    };
    if target_field != expected_field {
        return Err(AppError::bad("Das Feld passt nicht zur Qualitätsregel."));
    }

    let effective_value = match input.value {
        Some(serde_json::Value::Null) | None => {
            if rule == RULE_AUTHOR_VARIANT {
                let current_issues = list_issues(db, user_id).await?;
                let suggested = current_issues
                    .into_iter()
                    .find(|i| i.book_id == bid && i.rule == RULE_AUTHOR_VARIANT)
                    .and_then(|i| i.suggested_value);
                suggested
                    .map(serde_json::Value::String)
                    .ok_or_else(|| AppError::bad("Ein korrigierter Wert ist erforderlich."))?
            } else {
                return Err(AppError::bad("Ein korrigierter Wert ist erforderlich."));
            }
        }
        Some(v) => v,
    };

    let now = now_iso();
    let mut tx = crate::util::begin_write(db).await?;

    match target_field {
        "title" => {
            let title = effective_value
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| AppError::bad("Ein Titel ist erforderlich."))?
                .to_string();
            sqlx::query("UPDATE books SET title = ?, updated_at = ? WHERE id = ?")
                .bind(&title)
                .bind(&now)
                .bind(bid)
                .execute(&mut *tx)
                .await?;
        }
        "authors" => {
            let authors = parse_authors_value(&effective_value)?;
            let authors_json = serde_json::to_string(&authors).unwrap_or_else(|_| "[]".into());
            sqlx::query("UPDATE books SET authors = ?, updated_at = ? WHERE id = ?")
                .bind(&authors_json)
                .bind(&now)
                .bind(bid)
                .execute(&mut *tx)
                .await?;
        }
        "page_count" => {
            let pages = parse_pages_value(&effective_value)?;
            sqlx::query(
                "UPDATE books SET page_count = ?, page_count_source = 'manual', updated_at = ? WHERE id = ?",
            )
            .bind(pages)
            .bind(&now)
            .bind(bid)
            .execute(&mut *tx)
            .await?;
        }
        "series_index" => {
            let idx = parse_series_index_value(&effective_value)?;
            sqlx::query("UPDATE books SET series_index = ?, updated_at = ? WHERE id = ?")
                .bind(idx)
                .bind(&now)
                .bind(bid)
                .execute(&mut *tx)
                .await?;
        }
        _ => return Err(AppError::bad("Feld wird nicht unterstützt.")),
    }

    mark_manual_fields(&mut tx, bid, user_id, &[target_field]).await?;

    sqlx::query(
        "INSERT INTO quality_dismissals (user_id, book_id, rule, dismissed_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id, book_id, rule) DO UPDATE SET dismissed_at = excluded.dismissed_at",
    )
    .bind(user_id)
    .bind(bid)
    .bind(rule)
    .bind(&now)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    books::detail(db, user_id, bid).await
}

// ─── API HANDLERS ───

pub async fn api_list_issues(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
) -> AppResult<Json<Vec<QualityIssue>>> {
    Ok(Json(list_issues(&state.db, user.id).await?))
}

pub async fn api_dismiss_issue(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Json(body): Json<DismissIssueBody>,
) -> AppResult<StatusCode> {
    visibility::ensure_owner(&state.db, &state.config, &user, &body.book_id).await?;
    dismiss_issue(&state.db, user.id, &body.book_id, &body.rule).await?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn api_apply_issue(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Json(body): Json<ApplyIssueBody>,
) -> AppResult<Json<BookDetail>> {
    visibility::ensure_owner(&state.db, &state.config, &user, &body.book_id).await?;
    Ok(Json(apply_issue(&state.db, user.id, body).await?))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        books,
        test_support::{isolated_app, test_state},
    };
    use serde_json::json;

    async fn insert_raw_book(
        db: &SqlitePool,
        owner: i64,
        title: &str,
        authors: Vec<&str>,
        page_count: Option<i64>,
        page_count_source: Option<&str>,
        series: Option<&str>,
        series_index: Option<f64>,
    ) -> String {
        let id = crate::util::new_id();
        let now = now_iso();
        let authors_json = serde_json::to_string(&authors).unwrap();
        sqlx::query(
            "INSERT INTO books (id, title, authors, page_count, page_count_source, series, series_index, added_by, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(&id)
        .bind(title)
        .bind(authors_json)
        .bind(page_count)
        .bind(page_count_source)
        .bind(series)
        .bind(series_index)
        .bind(owner)
        .bind(&now)
        .bind(&now)
        .execute(db)
        .await
        .unwrap();
        id
    }

    #[tokio::test]
    async fn quality_detects_all_five_rules_and_respects_ownership() {
        let (state, uid) = test_state("quality_rules").await;
        let other_uid: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES ('anna') RETURNING id")
            .fetch_one(&state.db)
            .await
            .unwrap();

        // 1. placeholder_title (leer, 1 Zeichen, generisch)
        let b_empty = insert_raw_book(&state.db, uid, "", vec!["Max Muster"], Some(200), None, None, None).await;
        let b_short = insert_raw_book(&state.db, uid, "X", vec!["Max Muster"], Some(200), None, None, None).await;
        let b_gen = insert_raw_book(&state.db, uid, "Untitled", vec!["Max Muster"], Some(200), None, None, None).await;

        // 2. missing_author
        let b_no_auth = insert_raw_book(&state.db, uid, "Ohne Autor", vec![], Some(250), None, None, None).await;
        let b_unk_auth = insert_raw_book(&state.db, uid, "Unbekannter Autor", vec!["Unbekannt"], Some(250), None, None, None).await;

        // 3. suspicious_pages (0 und > 4000)
        let b_zero_pages = insert_raw_book(&state.db, uid, "Null Seiten", vec!["Autor Eins"], Some(0), Some("estimate"), None, None).await;
        let b_huge_pages = insert_raw_book(&state.db, uid, "Riesenband", vec!["Autor Eins"], Some(4500), Some("metadata"), None, None).await;

        // 4. author_variant (haeufigste Schreibweise gewinnen lassen)
        let b_av_1 = insert_raw_book(&state.db, uid, "Dune 1", vec!["Frank Herbert"], Some(500), None, Some("Dune"), Some(1.0)).await;
        let b_av_2 = insert_raw_book(&state.db, uid, "Dune 2", vec!["Frank Herbert"], Some(300), None, Some("Dune"), Some(2.0)).await;
        let b_av_3 = insert_raw_book(&state.db, uid, "Dune 3", vec!["Herbert, Frank"], Some(400), None, Some("Dune"), Some(3.0)).await;
        let b_av_case = insert_raw_book(&state.db, uid, "Dune 4", vec!["frank herbert"], Some(420), None, Some("Dune"), Some(4.0)).await;

        // 5. series_conflict (doppelter Index und fehlender Index bei nummerierter Reihe)
        let b_ser_dup1 = insert_raw_book(&state.db, uid, "Foundation 1", vec!["Isaac Asimov"], Some(250), None, Some("Foundation"), Some(1.0)).await;
        let b_ser_dup2 = insert_raw_book(&state.db, uid, "Foundation 1 Alt", vec!["Isaac Asimov"], Some(260), None, Some("foundation"), Some(1.0)).await;
        let b_ser_missing = insert_raw_book(&state.db, uid, "Foundation ohne Nr", vec!["Isaac Asimov"], Some(270), None, Some("Foundation"), None).await;

        // Fremdes geteiltes Buch darf in eigener Inbox nicht erscheinen.
        let b_foreign = insert_raw_book(&state.db, other_uid, "Untitled", vec![], Some(0), None, Some("Dune"), Some(1.0)).await;
        sqlx::query("UPDATE books SET shared = 1 WHERE id = ?")
            .bind(&b_foreign)
            .execute(&state.db)
            .await
            .unwrap();

        let issues = list_issues(&state.db, uid).await.unwrap();
        let has = |bid: &str, rule: &str| issues.iter().any(|i| i.book_id == bid && i.rule == rule);

        assert!(has(&b_empty, RULE_PLACEHOLDER_TITLE));
        assert!(has(&b_short, RULE_PLACEHOLDER_TITLE));
        assert!(has(&b_gen, RULE_PLACEHOLDER_TITLE));
        assert!(has(&b_no_auth, RULE_MISSING_AUTHOR));
        assert!(has(&b_unk_auth, RULE_MISSING_AUTHOR));
        assert!(has(&b_zero_pages, RULE_SUSPICIOUS_PAGES));
        assert!(has(&b_huge_pages, RULE_SUSPICIOUS_PAGES));
        assert!(!has(&b_av_1, RULE_AUTHOR_VARIANT));
        assert!(!has(&b_av_2, RULE_AUTHOR_VARIANT));
        assert!(has(&b_av_3, RULE_AUTHOR_VARIANT));
        assert!(has(&b_av_case, RULE_AUTHOR_VARIANT));
        assert!(has(&b_ser_dup1, RULE_SERIES_CONFLICT));
        assert!(has(&b_ser_dup2, RULE_SERIES_CONFLICT));
        assert!(has(&b_ser_missing, RULE_SERIES_CONFLICT));
        assert!(!issues.iter().any(|i| i.book_id == b_foreign));

        let av_issue = issues
            .iter()
            .find(|i| i.book_id == b_av_3 && i.rule == RULE_AUTHOR_VARIANT)
            .unwrap();
        assert_eq!(av_issue.field, "authors");
        assert_eq!(av_issue.current_value.as_deref(), Some("Herbert, Frank"));
        assert_eq!(av_issue.suggested_value.as_deref(), Some("Frank Herbert"));
        assert_eq!(av_issue.source, "library");

        let zero_issue = issues
            .iter()
            .find(|i| i.book_id == b_zero_pages && i.rule == RULE_SUSPICIOUS_PAGES)
            .unwrap();
        assert_eq!(zero_issue.field, "page_count");
        assert_eq!(zero_issue.source, "estimate");
        assert_eq!(zero_issue.current_value.as_deref(), Some("0"));

        let _ = std::fs::remove_dir_all(&state.config.data_dir);
    }

    #[tokio::test]
    async fn quality_dismiss_and_apply_and_manual_protection() {
        let app = isolated_app("quality_http").await;

        let b_title = insert_raw_book(&app.state.db, app.uid, "Book", vec!["Autor A"], Some(200), None, None, None).await;
        let b_pages = insert_raw_book(&app.state.db, app.uid, "Langes Werk", vec!["Autor A"], Some(4500), Some("estimate"), None, None).await;
        let b_var1 = insert_raw_book(&app.state.db, app.uid, "Solaris", vec!["Stanislaw Lem"], Some(220), None, None, None).await;
        let _b_var2 = insert_raw_book(&app.state.db, app.uid, "Der Unbesiegbare", vec!["Stanislaw Lem"], Some(210), None, None, None).await;
        let b_var3 = insert_raw_book(&app.state.db, app.uid, "Eden", vec!["Lem, Stanislaw"], Some(260), None, None, None).await;

        // 1. GET /api/quality/issues liefert alle erwarteten Hinweise.
        let initial: Vec<QualityIssue> = app
            .client
            .get(app.url("/api/quality/issues"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(initial.len(), 3);

        // 2. POST /api/quality/dismiss entfernt den Hinweis dauerhaft.
        let res = app
            .client
            .post(app.url("/api/quality/dismiss"))
            .json(&json!({ "book_id": b_pages, "rule": RULE_SUSPICIOUS_PAGES }))
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), reqwest::StatusCode::NO_CONTENT);

        let after_dismiss: Vec<QualityIssue> = app
            .client
            .get(app.url("/api/quality/issues"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert!(!after_dismiss.iter().any(|i| i.book_id == b_pages));
        assert_eq!(after_dismiss.len(), 2);

        // 3. POST /api/quality/apply uebernimmt Vorschlag fuer author_variant, markiert book_manual_fields + quality_dismissals.
        let res = app
            .client
            .post(app.url("/api/quality/apply"))
            .json(&json!({
                "book_id": b_var3,
                "rule": RULE_AUTHOR_VARIANT,
                "field": "authors",
                "value": "Stanislaw Lem"
            }))
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), reqwest::StatusCode::OK);
        let detail: serde_json::Value = res.json().await.unwrap();
        assert_eq!(detail["authors"], json!(["Stanislaw Lem"]));

        let manual_cnt: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM book_manual_fields WHERE book_id = ? AND user_id = ? AND field = 'authors'",
        )
        .bind(&b_var3)
        .bind(app.uid)
        .fetch_one(&app.state.db)
        .await
        .unwrap();
        assert_eq!(manual_cnt, 1);

        let dism_cnt: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM quality_dismissals WHERE book_id = ? AND user_id = ? AND rule = ?",
        )
        .bind(&b_var3)
        .bind(app.uid)
        .bind(RULE_AUTHOR_VARIANT)
        .fetch_one(&app.state.db)
        .await
        .unwrap();
        assert_eq!(dism_cnt, 1);

        // 4. Manuelles Ueberschreiben per PUT /api/books/{id} schuetzt geaendertes Feld in book_manual_fields:
        //    Selbst wenn der Nutzer bewusst 4500 Seiten oder einen 1-Zeichen-Titel setzt, erscheint kein neuer Hinweis.
        let update_payload = json!({
            "title": "X",
            "authors": ["Autor A"],
            "page_count": 4500,
            "page_count_source": "manual"
        });
        let put_res = app
            .client
            .put(app.url(&format!("/api/books/{b_title}")))
            .json(&update_payload)
            .send()
            .await
            .unwrap();
        assert_eq!(put_res.status(), reqwest::StatusCode::OK);

        // Schutz greift auch fuer spaeter neu auftretende Regeln auf demselben Feld:
        // Wenn 4 neue Buecher "Lem, Stanislaw" nutzen (4 vs 3), bleibt b_var3 durch book_manual_fields geschuetzt.
        let _b_var4 = insert_raw_book(&app.state.db, app.uid, "Fiasko", vec!["Lem, Stanislaw"], Some(300), None, None, None).await;
        let _b_var5 = insert_raw_book(&app.state.db, app.uid, "Transfer", vec!["Lem, Stanislaw"], Some(310), None, None, None).await;
        let _b_var6 = insert_raw_book(&app.state.db, app.uid, "Memoiren", vec!["Lem, Stanislaw"], Some(320), None, None, None).await;
        let _b_var7 = insert_raw_book(&app.state.db, app.uid, "Der futurologische Kongress", vec!["Lem, Stanislaw"], Some(240), None, None, None).await;

        let final_issues: Vec<QualityIssue> = app
            .client
            .get(app.url("/api/quality/issues"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert!(!final_issues.iter().any(|i| i.book_id == b_title));
        assert!(!final_issues.iter().any(|i| i.book_id == b_var3));
        // b_var1 (nicht geschuetzt) bekommt jetzt den Vorschlag "Lem, Stanislaw".
        assert!(final_issues
            .iter()
            .any(|i| i.book_id == b_var1 && i.rule == RULE_AUTHOR_VARIANT && i.suggested_value.as_deref() == Some("Lem, Stanislaw")));
    }

    #[tokio::test]
    async fn quality_apply_accepts_pages_and_series_index() {
        let (state, uid) = test_state("quality_apply_fields").await;
        let b_pages = insert_raw_book(&state.db, uid, "Seiten Test", vec!["Autor"], Some(0), Some("estimate"), None, None).await;
        let b_ser1 = insert_raw_book(&state.db, uid, "Band Eins", vec!["Autor"], Some(200), None, Some("Testreihe"), Some(1.0)).await;
        let b_ser2 = insert_raw_book(&state.db, uid, "Band Zwei", vec!["Autor"], Some(210), None, Some("Testreihe"), None).await;

        let detail = apply_issue(
            &state.db,
            uid,
            ApplyIssueBody {
                book_id: b_pages.clone(),
                rule: RULE_SUSPICIOUS_PAGES.into(),
                field: Some("pages".into()),
                value: Some(json!(4200)),
            },
        )
        .await
        .unwrap();
        assert_eq!(detail.summary.page_count, Some(4200));
        assert_eq!(detail.summary.page_count_source.as_deref(), Some("manual"));

        let detail_ser = apply_issue(
            &state.db,
            uid,
            ApplyIssueBody {
                book_id: b_ser2.clone(),
                rule: RULE_SERIES_CONFLICT.into(),
                field: None,
                value: Some(json!(2)),
            },
        )
        .await
        .unwrap();
        assert_eq!(detail_ser.summary.series_index, Some(2.0));

        let remaining = list_issues(&state.db, uid).await.unwrap();
        assert!(remaining.is_empty(), "expected no remaining issues, got {remaining:?}");
        let _ = b_ser1;
        let _ = books::detail(&state.db, uid, &b_pages).await.unwrap();

        let _ = std::fs::remove_dir_all(&state.config.data_dir);
    }
}
