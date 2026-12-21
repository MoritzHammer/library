use std::collections::HashSet;
use serde::Serialize;
use sqlx::SqlitePool;
use crate::{books::parse_authors, error::AppResult, util::now_iso};
use super::normalize_author_key;

#[derive(Debug, Serialize)]
pub struct EnrichContinentsReport {
    pub checked: usize,
    pub resolved: usize,
    pub remaining: usize,
}

/// Looks up up to 15 uncached authors of the user's read books on Wikidata (`P27` -> `P30`)
/// and caches their country/continent in `author_geo`. Lightweight & strictly on-demand.
pub async fn enrich_author_continents(
    http: &reqwest::Client,
    db: &SqlitePool,
    user_id: i64,
) -> AppResult<EnrichContinentsReport> {
    let raw_authors: Vec<String> = sqlx::query_scalar(
        "SELECT b.authors
         FROM books b
         JOIN reading_states rs ON rs.book_id = b.id AND rs.user_id = ?
         WHERE rs.status = 'read' AND b.added_by = ?",
    )
    .bind(user_id)
    .bind(user_id)
    .fetch_all(db)
    .await?;

    let cached: HashSet<String> = sqlx::query_scalar::<_, String>("SELECT author_key FROM author_geo")
        .fetch_all(db)
        .await
        .unwrap_or_default()
        .into_iter()
        .collect();

    let mut missing: Vec<(String, String)> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for raw in raw_authors {
        for name in parse_authors(&raw) {
            let key = normalize_author_key(&name);
            if key.is_empty() || cached.contains(&key) || !seen.insert(key.clone()) {
                continue;
            }
            missing.push((key, name));
        }
    }

    let total_missing = missing.len();
    let batch: Vec<(String, String)> = missing.into_iter().take(15).collect();
    let checked = batch.len();
    let mut resolved = 0usize;

    for (key, name) in batch {
        let lookup = fetch_author_geo_wikidata(http, &name).await;
        let (country, continent) = match lookup {
            Some((c, cont)) => {
                resolved += 1;
                (c, Some(cont))
            }
            None => (None, None),
        };
        let _ = sqlx::query(
            "INSERT INTO author_geo (author_key, author_name, country, continent, updated_at)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(author_key) DO UPDATE SET
                country = excluded.country,
                continent = excluded.continent,
                updated_at = excluded.updated_at",
        )
        .bind(&key)
        .bind(&name)
        .bind(&country)
        .bind(&continent)
        .bind(now_iso())
        .execute(db)
        .await;
    }

    tracing::info!(user_id, checked, resolved, remaining = total_missing.saturating_sub(checked), "enriched author continents");

    Ok(EnrichContinentsReport {
        checked,
        resolved,
        remaining: total_missing.saturating_sub(checked),
    })
}

async fn fetch_author_geo_wikidata(http: &reqwest::Client, author_name: &str) -> Option<(Option<String>, String)> {
    // 1. Search Wikidata entity for the author
    let search: serde_json::Value = http
        .get("https://www.wikidata.org/w/api.php")
        .query(&[
            ("action", "wbsearchentities"),
            ("search", author_name),
            ("language", "de"),
            ("uselang", "de"),
            ("limit", "3"),
            ("format", "json"),
        ])
        .timeout(std::time::Duration::from_secs(6))
        .send()
        .await
        .ok()?
        .json()
        .await
        .ok()?;

    let qid = search
        .get("search")?
        .as_array()?
        .iter()
        .find_map(|item| item.get("id").and_then(|v| v.as_str()).map(str::to_string))?;

    // 2. Query SPARQL for P27 (country of citizenship) -> P30 (continent)
    let sparql = format!(
        "SELECT ?countryLabel ?continent ?continentLabel WHERE {{
            wd:{qid} wdt:P27 ?country .
            ?country wdt:P30 ?continent .
            SERVICE wikibase:label {{ bd:serviceParam wikibase:language \"de,en\". }}
        }} LIMIT 3"
    );
    let resp: serde_json::Value = http
        .get("https://query.wikidata.org/sparql")
        .query(&[("query", sparql.as_str()), ("format", "json")])
        .header("Accept", "application/sparql-results+json")
        .timeout(std::time::Duration::from_secs(6))
        .send()
        .await
        .ok()?
        .json()
        .await
        .ok()?;

    let bindings = resp.get("results")?.get("bindings")?.as_array()?;
    for row in bindings {
        let cont_uri = row.get("continent").and_then(|v| v.get("value")).and_then(|v| v.as_str()).unwrap_or("");
        let cont_label = row.get("continentLabel").and_then(|v| v.get("value")).and_then(|v| v.as_str()).unwrap_or("");
        let country_label = row.get("countryLabel").and_then(|v| v.get("value")).and_then(|v| v.as_str()).map(str::to_string);
        if let Some(norm) = normalize_continent(cont_uri, cont_label) {
            return Some((country_label, norm.into()));
        }
    }
    None
}

pub(super) fn normalize_continent(uri: &str, label: &str) -> Option<&'static str> {
    // Canonical Wikidata QIDs for continents
    if uri.ends_with("/Q46") {
        return Some("Europa");
    }
    if uri.ends_with("/Q49") {
        return Some("Nordamerika");
    }
    if uri.ends_with("/Q18") {
        return Some("Südamerika");
    }
    if uri.ends_with("/Q48") {
        return Some("Asien");
    }
    if uri.ends_with("/Q15") {
        return Some("Afrika");
    }
    if uri.ends_with("/Q55643") || uri.ends_with("/Q3960") {
        return Some("Ozeanien");
    }
    let l = label.to_lowercase();
    if l.contains("europ") {
        Some("Europa")
    } else if l.contains("nordamerika") || l.contains("north america") {
        Some("Nordamerika")
    } else if l.contains("südamerika") || l.contains("south america") {
        Some("Südamerika")
    } else if l.contains("asien") || l.contains("asia") {
        Some("Asien")
    } else if l.contains("afrika") || l.contains("africa") {
        Some("Afrika")
    } else if l.contains("ozean") || l.contains("ocean") || l.contains("austral") {
        Some("Ozeanien")
    } else {
        None
    }
}

