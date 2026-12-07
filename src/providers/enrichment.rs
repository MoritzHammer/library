//! External Book-Score ("IMDb score for books") & Wikidata enrichment
//! (awards, film/TV adaptations, original title, original language, author pseudonyms).
//!
//! Strictly on-demand and cached in SQLite (`book_enrichment`, `book_score_cache`)
//! so repeat views cost <1 ms and zero external requests.

use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{FromRow, SqlitePool};

use crate::{
    books::parse_authors,
    error::{AppError, AppResult},
    state::AppState,
    util::{clean, normalize_isbn, now_iso},
};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AdaptationInfo {
    pub title: String,
    pub year: Option<String>,
    pub director: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct BookScore {
    pub score_avg: Option<f64>,
    pub score_count: Option<i64>,
    pub score_source: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BookEnrichment {
    pub book_id: String,
    pub score_avg: Option<f64>,
    pub score_count: Option<i64>,
    pub score_source: Option<String>,
    pub awards: Vec<String>,
    pub adaptations: Vec<AdaptationInfo>,
    pub original_title: Option<String>,
    pub original_language: Option<String>,
    pub author_pseudonyms: Vec<String>,
    pub wikidata_qid: Option<String>,
    pub updated_at: String,
}

#[derive(FromRow)]
struct EnrichmentRow {
    book_id: String,
    score_avg: Option<f64>,
    score_count: Option<i64>,
    score_source: Option<String>,
    awards_json: String,
    adaptations_json: String,
    original_title: Option<String>,
    original_language: Option<String>,
    author_pseudonyms_json: String,
    wikidata_qid: Option<String>,
    updated_at: String,
}

impl From<EnrichmentRow> for BookEnrichment {
    fn from(r: EnrichmentRow) -> Self {
        Self {
            book_id: r.book_id,
            score_avg: r.score_avg,
            score_count: r.score_count,
            score_source: r.score_source,
            awards: serde_json::from_str(&r.awards_json).unwrap_or_default(),
            adaptations: serde_json::from_str(&r.adaptations_json).unwrap_or_default(),
            original_title: r.original_title,
            original_language: r.original_language,
            author_pseudonyms: serde_json::from_str(&r.author_pseudonyms_json).unwrap_or_default(),
            wikidata_qid: r.wikidata_qid,
            updated_at: r.updated_at,
        }
    }
}

/// Returns cached book enrichment or fetches & caches it on demand.
pub async fn get_or_fetch_book_enrichment(
    state: &AppState,
    book_id: &str,
    force_refresh: bool,
) -> AppResult<BookEnrichment> {
    if !force_refresh {
        if let Some(row) = sqlx::query_as::<_, EnrichmentRow>(
            "SELECT book_id, score_avg, score_count, score_source, awards_json, adaptations_json,
                    original_title, original_language, author_pseudonyms_json, wikidata_qid, updated_at
             FROM book_enrichment WHERE book_id = ?",
        )
        .bind(book_id)
        .fetch_optional(&state.db)
        .await?
        {
            return Ok(row.into());
        }
    }

    let book_row: Option<(String, String, Option<String>, Option<String>)> = sqlx::query_as(
        "SELECT title, authors, isbn13, isbn10 FROM books WHERE id = ?",
    )
    .bind(book_id)
    .fetch_optional(&state.db)
    .await?;
    let Some((title, authors_json, isbn13, isbn10)) = book_row else {
        return Err(AppError::NotFound);
    };
    let authors = parse_authors(&authors_json);
    let primary_author = authors.first().map(String::as_str);
    let isbn = isbn13.as_deref().or(isbn10.as_deref());

    let (score, wiki) = tokio::join!(
        lookup_score(state, Some(&title), primary_author, isbn, force_refresh),
        fetch_wikidata_enrichment(&state.http, &title, primary_author, isbn),
    );

    let now = now_iso();
    let awards_json = serde_json::to_string(&wiki.awards).unwrap_or_else(|_| "[]".into());
    let adaptations_json = serde_json::to_string(&wiki.adaptations).unwrap_or_else(|_| "[]".into());
    let pseudonyms_json = serde_json::to_string(&wiki.author_pseudonyms).unwrap_or_else(|_| "[]".into());

    sqlx::query(
        "INSERT INTO book_enrichment
            (book_id, score_avg, score_count, score_source, awards_json, adaptations_json,
             original_title, original_language, author_pseudonyms_json, wikidata_qid, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(book_id) DO UPDATE SET
            score_avg = excluded.score_avg,
            score_count = excluded.score_count,
            score_source = excluded.score_source,
            awards_json = excluded.awards_json,
            adaptations_json = excluded.adaptations_json,
            original_title = excluded.original_title,
            original_language = excluded.original_language,
            author_pseudonyms_json = excluded.author_pseudonyms_json,
            wikidata_qid = excluded.wikidata_qid,
            updated_at = excluded.updated_at",
    )
    .bind(book_id)
    .bind(score.score_avg)
    .bind(score.score_count)
    .bind(&score.score_source)
    .bind(&awards_json)
    .bind(&adaptations_json)
    .bind(&wiki.original_title)
    .bind(&wiki.original_language)
    .bind(&pseudonyms_json)
    .bind(&wiki.wikidata_qid)
    .bind(&now)
    .execute(&state.db)
    .await?;

    tracing::info!(
        book_id,
        score = ?score.score_avg,
        awards = wiki.awards.len(),
        adaptations = wiki.adaptations.len(),
        "book enrichment refreshed"
    );

    Ok(BookEnrichment {
        book_id: book_id.to_string(),
        score_avg: score.score_avg,
        score_count: score.score_count,
        score_source: score.score_source,
        awards: wiki.awards,
        adaptations: wiki.adaptations,
        original_title: wiki.original_title,
        original_language: wiki.original_language,
        author_pseudonyms: wiki.author_pseudonyms,
        wikidata_qid: wiki.wikidata_qid,
        updated_at: now,
    })
}

fn score_cache_key(title: Option<&str>, author: Option<&str>, isbn: Option<&str>) -> String {
    if let Some((clean_isbn, _)) = isbn.and_then(normalize_isbn) {
        return format!("isbn:{clean_isbn}");
    }
    let t = title.unwrap_or("").trim().to_lowercase();
    let a = author.unwrap_or("").trim().to_lowercase();
    format!("ta:{t}|{a}")
}

/// Looks up an external community rating score (0.0..=5.0) for a book or suggestion,
/// using SQLite `book_score_cache` first, then OpenLibrary Ratings & Google Books fallback.
pub async fn lookup_score(
    state: &AppState,
    title: Option<&str>,
    author: Option<&str>,
    isbn: Option<&str>,
    force_refresh: bool,
) -> BookScore {
    let key = score_cache_key(title, author, isbn);
    if key == "ta:|" {
        return BookScore::default();
    }

    if !force_refresh {
        if let Ok(Some((avg, cnt, src))) = sqlx::query_as::<_, (Option<f64>, Option<i64>, Option<String>)>(
            "SELECT score_avg, score_count, score_source FROM book_score_cache WHERE cache_key = ?",
        )
        .bind(&key)
        .fetch_optional(&state.db)
        .await
        {
            return BookScore {
                score_avg: avg,
                score_count: cnt,
                score_source: src,
            };
        }
    }

    // Try OpenLibrary first (rich ratings_average / ratings_count), then Google Books fallback.
    let mut best = fetch_openlibrary_score(&state.http, title, author, isbn).await;
    if best.score_avg.is_none() {
        let google_score = fetch_google_score(state, title, author, isbn).await;
        if google_score.score_avg.is_some() {
            best = google_score;
        }
    }

    let _ = save_score_cache(&state.db, &key, &best).await;
    best
}

async fn save_score_cache(db: &SqlitePool, key: &str, score: &BookScore) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO book_score_cache (cache_key, score_avg, score_count, score_source, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(cache_key) DO UPDATE SET
            score_avg = excluded.score_avg,
            score_count = excluded.score_count,
            score_source = excluded.score_source,
            updated_at = excluded.updated_at",
    )
    .bind(key)
    .bind(score.score_avg)
    .bind(score.score_count)
    .bind(&score.score_source)
    .bind(now_iso())
    .execute(db)
    .await?;
    Ok(())
}

async fn fetch_openlibrary_score(
    http: &reqwest::Client,
    title: Option<&str>,
    author: Option<&str>,
    isbn: Option<&str>,
) -> BookScore {
    let mut params: Vec<(&str, String)> = vec![
        ("fields", "key,title,ratings_average,ratings_count".into()),
        ("limit", "3".into()),
    ];
    if let Some(i) = isbn.map(str::trim).filter(|s| !s.is_empty()) {
        params.push(("isbn", i.into()));
    } else {
        if let Some(t) = title.map(str::trim).filter(|s| !s.is_empty()) {
            params.push(("title", t.into()));
        }
        if let Some(a) = author.map(str::trim).filter(|s| !s.is_empty()) {
            params.push(("author", a.into()));
        }
    }

    let Ok(resp) = http
        .get("https://openlibrary.org/search.json")
        .query(&params)
        .timeout(Duration::from_secs(6))
        .send()
        .await
    else {
        return BookScore::default();
    };
    let Ok(json) = resp.json::<Value>().await else {
        return BookScore::default();
    };
    parse_openlibrary_score(&json)
}

fn parse_openlibrary_score(json: &Value) -> BookScore {
    let Some(docs) = json.get("docs").and_then(|v| v.as_array()) else {
        return BookScore::default();
    };
    // Pick doc with highest ratings_count that has a valid ratings_average.
    let best = docs
        .iter()
        .filter_map(|doc| {
            let avg = doc.get("ratings_average").and_then(|v| v.as_f64())?;
            if !(0.5..=5.0).contains(&avg) {
                return None;
            }
            let cnt = doc.get("ratings_count").and_then(|v| v.as_i64()).unwrap_or(0);
            Some((avg, cnt))
        })
        .max_by_key(|(_, cnt)| *cnt);

    match best {
        Some((avg, cnt)) => BookScore {
            score_avg: Some((avg * 100.0).round() / 100.0),
            score_count: if cnt > 0 { Some(cnt) } else { None },
            score_source: Some("OpenLibrary".into()),
        },
        None => BookScore::default(),
    }
}

async fn fetch_google_score(
    state: &AppState,
    title: Option<&str>,
    author: Option<&str>,
    isbn: Option<&str>,
) -> BookScore {
    let q = if let Some(i) = isbn.map(str::trim).filter(|s| !s.is_empty()) {
        format!("isbn:{i}")
    } else {
        let mut parts = Vec::new();
        if let Some(t) = title.map(str::trim).filter(|s| !s.is_empty()) {
            parts.push(format!("intitle:{t}"));
        }
        if let Some(a) = author.map(str::trim).filter(|s| !s.is_empty()) {
            parts.push(format!("inauthor:{a}"));
        }
        parts.join(" ")
    };
    if q.trim().is_empty() {
        return BookScore::default();
    }

    let mut params: Vec<(&str, String)> = vec![("q", q), ("maxResults", "3".into())];
    if let Some(key) = state.config.google_api_key.as_deref() {
        params.push(("key", key.into()));
    }

    let Ok(resp) = state
        .http
        .get("https://www.googleapis.com/books/v1/volumes")
        .query(&params)
        .timeout(Duration::from_secs(6))
        .send()
        .await
    else {
        return BookScore::default();
    };
    let Ok(json) = resp.json::<Value>().await else {
        return BookScore::default();
    };
    parse_google_score(&json)
}

fn parse_google_score(json: &Value) -> BookScore {
    let Some(items) = json.get("items").and_then(|v| v.as_array()) else {
        return BookScore::default();
    };
    let best = items
        .iter()
        .filter_map(|it| {
            let vi = it.get("volumeInfo")?;
            let avg = vi.get("averageRating").and_then(|v| v.as_f64())?;
            if !(0.5..=5.0).contains(&avg) {
                return None;
            }
            let cnt = vi.get("ratingsCount").and_then(|v| v.as_i64()).unwrap_or(0);
            Some((avg, cnt))
        })
        .max_by_key(|(_, cnt)| *cnt);

    match best {
        Some((avg, cnt)) => BookScore {
            score_avg: Some((avg * 100.0).round() / 100.0),
            score_count: if cnt > 0 { Some(cnt) } else { None },
            score_source: Some("Google Books".into()),
        },
        None => BookScore::default(),
    }
}

#[derive(Default)]
struct WikiEnrichmentData {
    wikidata_qid: Option<String>,
    awards: Vec<String>,
    adaptations: Vec<AdaptationInfo>,
    original_title: Option<String>,
    original_language: Option<String>,
    author_pseudonyms: Vec<String>,
}

async fn fetch_wikidata_enrichment(
    http: &reqwest::Client,
    title: &str,
    author: Option<&str>,
    isbn: Option<&str>,
) -> WikiEnrichmentData {
    let mut out = WikiEnrichmentData::default();
    let qid = find_book_wikidata_qid(http, title, author, isbn).await;
    let Some(qid) = qid else {
        return out;
    };
    out.wikidata_qid = Some(qid.clone());

    let sparql = format!(
        r#"SELECT ?origTitle ?origLangLabel ?awardLabel ?awardYear ?filmLabel ?filmYear ?directorLabel ?pseudonym WHERE {{
          OPTIONAL {{ wd:{qid} wdt:P1476 ?origTitle . }}
          OPTIONAL {{ wd:{qid} wdt:P364 ?origLang . }}
          OPTIONAL {{
            wd:{qid} p:P166 ?awardStmt .
            ?awardStmt ps:P166 ?award .
            OPTIONAL {{ ?awardStmt pq:P585 ?awardTime . BIND(YEAR(?awardTime) AS ?awardYear) }}
          }}
          OPTIONAL {{
            {{ ?film wdt:P144 wd:{qid} . }} UNION {{ wd:{qid} wdt:P4969 ?film . }}
            ?film wdt:P31/wdt:P279* wd:Q11424 .
            OPTIONAL {{ ?film wdt:P577 ?filmDate . BIND(YEAR(?filmDate) AS ?filmYear) }}
            OPTIONAL {{ ?film wdt:P57 ?director . }}
          }}
          OPTIONAL {{
            wd:{qid} wdt:P50 ?author .
            ?author wdt:P742 ?pseudonym .
          }}
          SERVICE wikibase:label {{ bd:serviceParam wikibase:language "de,en". }}
        }} LIMIT 60"#
    );

    let Ok(resp) = http
        .get("https://query.wikidata.org/sparql")
        .query(&[("query", sparql.as_str()), ("format", "json")])
        .header("Accept", "application/sparql-results+json")
        .timeout(Duration::from_secs(7))
        .send()
        .await
    else {
        return out;
    };
    let Ok(json) = resp.json::<Value>().await else {
        return out;
    };
    parse_wikidata_enrichment(&json, &mut out);
    out
}

async fn find_book_wikidata_qid(
    http: &reqwest::Client,
    title: &str,
    author: Option<&str>,
    isbn: Option<&str>,
) -> Option<String> {
    // Try ISBN match in SPARQL first (exact & language-agnostic)
    if let Some(raw) = isbn {
        if let Some((i13, _)) = normalize_isbn(raw) {
            if i13.len() == 13 {
                let dashed = format!(
                    "{}-{}-{}-{}-{}",
                    &i13[0..3],
                    &i13[3..4],
                    &i13[4..8],
                    &i13[8..12],
                    &i13[12..13]
                );
                let q = format!(
                    r#"SELECT ?work WHERE {{
                      {{ ?ed wdt:P212 "{i13}" }} UNION {{ ?ed wdt:P212 "{dashed}" }} .
                      OPTIONAL {{ ?ed wdt:P629 ?mainWork . }}
                      BIND(COALESCE(?mainWork, ?ed) AS ?work)
                    }} LIMIT 1"#
                );
                if let Ok(resp) = http
                    .get("https://query.wikidata.org/sparql")
                    .query(&[("query", q.as_str()), ("format", "json")])
                    .header("Accept", "application/sparql-results+json")
                    .timeout(Duration::from_secs(5))
                    .send()
                    .await
                {
                    if let Ok(v) = resp.json::<Value>().await {
                        if let Some(uri) = v
                            .get("results")
                            .and_then(|r| r.get("bindings"))
                            .and_then(|b| b.as_array())
                            .and_then(|a| a.first())
                            .and_then(|row| row.get("work"))
                            .and_then(|w| w.get("value"))
                            .and_then(|s| s.as_str())
                        {
                            if let Some(qid) = uri.rsplit('/').next().filter(|s| s.starts_with('Q')) {
                                return Some(qid.to_string());
                            }
                        }
                    }
                }
            }
        }
    }

    // Fallback: wbsearchentities with title (+ author if helpful)
    let queries: Vec<String> = match author.map(str::trim).filter(|s| !s.is_empty()) {
        Some(a) => vec![format!("{title} {a}"), title.to_string()],
        None => vec![title.to_string()],
    };

    for q in queries {
        for lang in ["de", "en"] {
            let Ok(resp) = http
                .get("https://www.wikidata.org/w/api.php")
                .query(&[
                    ("action", "wbsearchentities"),
                    ("search", q.as_str()),
                    ("language", lang),
                    ("uselang", "de"),
                    ("limit", "5"),
                    ("format", "json"),
                ])
                .timeout(Duration::from_secs(5))
                .send()
                .await
            else {
                continue;
            };
            let Ok(v) = resp.json::<Value>().await else {
                continue;
            };
            if let Some(arr) = v.get("search").and_then(|s| s.as_array()) {
                // Prefer items whose description mentions book/novel/Roman/Werk
                let preferred = arr.iter().find(|it| {
                    let desc = it
                        .get("description")
                        .and_then(|d| d.as_str())
                        .unwrap_or("")
                        .to_lowercase();
                    desc.contains("roman")
                        || desc.contains("buch")
                        || desc.contains("novel")
                        || desc.contains("book")
                        || desc.contains("literar")
                        || desc.contains("erzählung")
                        || desc.contains("sachbuch")
                        || desc.contains("fantasy")
                        || desc.contains("science-fiction")
                });
                if let Some(qid) = preferred
                    .or_else(|| arr.first())
                    .and_then(|it| it.get("id"))
                    .and_then(|id| id.as_str())
                {
                    return Some(qid.to_string());
                }
            }
        }
    }
    None
}

fn parse_wikidata_enrichment(json: &Value, out: &mut WikiEnrichmentData) {
    let Some(bindings) = json
        .get("results")
        .and_then(|r| r.get("bindings"))
        .and_then(|b| b.as_array())
    else {
        return;
    };

    let get_val = |row: &Value, key: &str| -> Option<String> {
        let s = row.get(key)?.get("value")?.as_str()?.trim();
        if s.is_empty() || (s.starts_with('Q') && s[1..].chars().all(|c| c.is_ascii_digit())) {
            return None;
        }
        Some(s.to_string())
    };

    for row in bindings {
        if out.original_title.is_none() {
            out.original_title = get_val(row, "origTitle");
        }
        if out.original_language.is_none() {
            out.original_language = get_val(row, "origLangLabel");
        }
        if let Some(award) = get_val(row, "awardLabel") {
            let formatted = match get_val(row, "awardYear") {
                Some(yr) => format!("{award} ({yr})"),
                None => award,
            };
            if !out.awards.iter().any(|a| a.eq_ignore_ascii_case(&formatted)) {
                out.awards.push(formatted);
            }
        }
        if let Some(film) = get_val(row, "filmLabel") {
            let year = get_val(row, "filmYear");
            let director = get_val(row, "directorLabel");
            let exists = out
                .adaptations
                .iter()
                .any(|a| a.title.eq_ignore_ascii_case(&film) && a.year == year);
            if !exists && out.adaptations.len() < 8 {
                out.adaptations.push(AdaptationInfo {
                    title: film,
                    year,
                    director,
                });
            }
        }
        if let Some(pseudo) = get_val(row, "pseudonym") {
            if !out
                .author_pseudonyms
                .iter()
                .any(|p| p.eq_ignore_ascii_case(&pseudo))
            {
                out.author_pseudonyms.push(pseudo);
            }
        }
    }
    out.awards.truncate(12);
    out.author_pseudonyms.truncate(6);
    out.original_title = clean(out.original_title.take());
    out.original_language = clean(out.original_language.take());
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_openlibrary_and_google_scores() {
        let ol = json!({
            "docs": [
                { "title": "Dune", "ratings_average": 4.35, "ratings_count": 120 },
                { "title": "Dune", "ratings_average": 4.412, "ratings_count": 9420 }
            ]
        });
        let s = parse_openlibrary_score(&ol);
        assert_eq!(s.score_avg, Some(4.41));
        assert_eq!(s.score_count, Some(9420));
        assert_eq!(s.score_source.as_deref(), Some("OpenLibrary"));

        let gb = json!({
            "items": [
                { "volumeInfo": { "averageRating": 4.5, "ratingsCount": 310 } }
            ]
        });
        let g = parse_google_score(&gb);
        assert_eq!(g.score_avg, Some(4.5));
        assert_eq!(g.score_count, Some(310));
        assert_eq!(g.score_source.as_deref(), Some("Google Books"));
    }

    #[test]
    fn parses_wikidata_awards_adaptations_and_pseudonyms() {
        let sparql = json!({
            "results": {
                "bindings": [
                    {
                        "origTitle": { "value": "The Martian" },
                        "origLangLabel": { "value": "Englisch" },
                        "awardLabel": { "value": "Seiun Award" },
                        "awardYear": { "value": "2015" },
                        "filmLabel": { "value": "Der Marsianer – Rettet Mark Watney" },
                        "filmYear": { "value": "2015" },
                        "directorLabel": { "value": "Ridley Scott" },
                        "pseudonym": { "value": "A. Weir" }
                    },
                    {
                        "awardLabel": { "value": "Goodreads Choice Award" },
                        "awardYear": { "value": "2014" }
                    }
                ]
            }
        });
        let mut out = WikiEnrichmentData::default();
        parse_wikidata_enrichment(&sparql, &mut out);
        assert_eq!(out.original_title.as_deref(), Some("The Martian"));
        assert_eq!(out.original_language.as_deref(), Some("Englisch"));
        assert_eq!(out.awards, vec!["Seiun Award (2015)", "Goodreads Choice Award (2014)"]);
        assert_eq!(out.adaptations.len(), 1);
        assert_eq!(out.adaptations[0].director.as_deref(), Some("Ridley Scott"));
        assert_eq!(out.adaptations[0].year.as_deref(), Some("2015"));
        assert_eq!(out.author_pseudonyms, vec!["A. Weir"]);
    }
}
