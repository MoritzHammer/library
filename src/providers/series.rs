//! Series discovery via Wikidata (bilingual DE/EN P179/P1545) and OpenLibrary fallback,
//! combined with local library matching so unlinked books in the user's catalog are found automatically.

use std::collections::{HashMap, HashSet};

use serde::Serialize;
use serde_json::Value;

use crate::{
    books::{self, BookSummary},
    error::AppResult,
    state::AppState,
    util::clean,
};

#[derive(Debug, Clone, Serialize)]
pub struct DiscoveredSeriesVolume {
    pub volume: Option<f64>,
    pub title: String,
    pub alt_title: Option<String>,
    pub authors: Vec<String>,
    pub published_date: Option<String>,
    pub isbn13: Option<String>,
    pub owned_book_id: Option<String>,
    pub owned_title: Option<String>,
    pub in_series_already: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct LibraryBookHint {
    pub id: String,
    pub title: String,
    pub authors: Vec<String>,
    pub series: Option<String>,
    pub series_index: Option<f64>,
    pub status: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct SeriesDiscoveryResponse {
    pub series_name: String,
    pub source: String,
    pub detected_volume_index: Option<f64>,
    pub volumes: Vec<DiscoveredSeriesVolume>,
    pub suggested_library_books: Vec<LibraryBookHint>,
}

#[derive(Debug, Clone)]
struct RawVolume {
    volume: Option<f64>,
    title: String,
    alt_title: Option<String>,
    authors: Vec<String>,
    published_date: Option<String>,
    isbn13: Option<String>,
}

pub async fn discover_series(
    state: &AppState,
    user_id: i64,
    book_id: Option<&str>,
    series_query: Option<&str>,
    author_query: Option<&str>,
) -> AppResult<SeriesDiscoveryResponse> {
    let all_books = books::list_own(&state.db, user_id).await?;
    let target_book = book_id.and_then(|id| all_books.iter().find(|b| b.id == id));

    let seed_series = series_query
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| target_book.and_then(|b| b.series.clone()));

    let seed_title = target_book.map(|b| b.title.clone());
    let seed_author = author_query
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| target_book.and_then(|b| b.authors.first().cloned()))
        .or_else(|| {
            seed_series.as_ref().and_then(|sname| {
                all_books
                    .iter()
                    .find(|b| b.series.as_deref().is_some_and(|s| s.eq_ignore_ascii_case(sname)))
                    .and_then(|b| b.authors.first().cloned())
            })
        });

    tracing::info!(
        book_id = book_id.unwrap_or("-"),
        series = seed_series.as_deref().unwrap_or("-"),
        title = seed_title.as_deref().unwrap_or("-"),
        author = seed_author.as_deref().unwrap_or("-"),
        "starting series discovery"
    );

    let mut discovered_name = seed_series.clone().or_else(|| seed_title.clone()).unwrap_or_default();
    let mut source = "Lokal".to_string();
    let mut raw_volumes: Vec<RawVolume> = Vec::new();

    // 1. Try Wikidata (bilingual DE/EN, exact P179 series & P1545 volume numbers).
    if let Some((wd_name, wd_vols)) = discover_via_wikidata(
        state,
        seed_series.as_deref(),
        seed_title.as_deref(),
        seed_author.as_deref(),
    )
    .await
    {
        if !wd_vols.is_empty() {
            if !wd_name.trim().is_empty() {
                discovered_name = wd_name;
            }
            source = "Wikidata".into();
            raw_volumes = wd_vols;
        }
    }

    // 2. Fallback to OpenLibrary if Wikidata found fewer than 2 volumes.
    if raw_volumes.len() < 2 {
        if let Some(ol_vols) = discover_via_openlibrary(
            state,
            seed_series.as_deref().or(Some(discovered_name.as_str())),
            seed_author.as_deref(),
        )
        .await
        {
            if ol_vols.len() > raw_volumes.len() {
                source = "OpenLibrary".into();
                raw_volumes = ol_vols;
            }
        }
    }

    // 3. Local title + author fallback if external APIs found < 2 volumes (e.g. German/indie series).
    if raw_volumes.len() < 2 {
        let local_vols = discover_locally_by_title_and_author(
            &all_books,
            seed_series.as_deref().or(Some(discovered_name.as_str())),
            target_book,
            seed_author.as_deref(),
        );
        if local_vols.len() > raw_volumes.len() {
            source = "Lokal".into();
            raw_volumes = local_vols;
        }
    }

    let final_series_name = seed_series
        .clone()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| discovered_name.clone());

    let (volumes, detected_volume_index) = match_volumes_to_library(
        raw_volumes,
        &all_books,
        &final_series_name,
        target_book,
    );

    // Suggest other library books by the same author that aren't already in this series.
    let mut target_surnames: HashSet<String> = HashSet::new();
    if let Some(ref a) = seed_author {
        for sn in books::author_surnames(std::slice::from_ref(a)) {
            target_surnames.insert(sn);
        }
    }
    for b in &all_books {
        if !final_series_name.is_empty()
            && b.series
                .as_deref()
                .is_some_and(|s| s.eq_ignore_ascii_case(&final_series_name))
        {
            for sn in books::author_surnames(&b.authors) {
                target_surnames.insert(sn);
            }
        }
    }
    for v in &volumes {
        for sn in books::author_surnames(&v.authors) {
            target_surnames.insert(sn);
        }
    }

    let matched_ids: HashSet<&str> = volumes
        .iter()
        .filter_map(|v| v.owned_book_id.as_deref())
        .collect();

    let suggested_library_books: Vec<LibraryBookHint> = all_books
        .iter()
        .filter(|b| {
            let already_in = !final_series_name.is_empty()
                && b.series
                    .as_deref()
                    .is_some_and(|s| s.eq_ignore_ascii_case(&final_series_name));
            if already_in || matched_ids.contains(b.id.as_str()) {
                return false;
            }
            if target_surnames.is_empty() {
                return false;
            }
            books::author_surnames(&b.authors)
                .iter()
                .any(|sn| target_surnames.contains(sn))
        })
        .take(20)
        .map(|b| LibraryBookHint {
            id: b.id.clone(),
            title: b.title.clone(),
            authors: b.authors.clone(),
            series: b.series.clone(),
            series_index: b.series_index,
            status: b.status.clone(),
        })
        .collect();

    tracing::info!(
        series = %final_series_name,
        %source,
        volumes = volumes.len(),
        matched_in_library = volumes.iter().filter(|v| v.owned_book_id.is_some()).count(),
        suggested_by_author = suggested_library_books.len(),
        "series discovery completed"
    );

    Ok(SeriesDiscoveryResponse {
        series_name: final_series_name,
        source,
        detected_volume_index,
        volumes,
        suggested_library_books,
    })
}

fn discover_locally_by_title_and_author(
    library: &[BookSummary],
    series_hint: Option<&str>,
    target_book: Option<&BookSummary>,
    author_hint: Option<&str>,
) -> Vec<RawVolume> {
    let mut surnames: HashSet<String> = HashSet::new();
    if let Some(a) = author_hint {
        surnames.extend(books::author_surnames(&[a.to_string()]));
    }
    if let Some(tb) = target_book {
        surnames.extend(books::author_surnames(&tb.authors));
    }
    if surnames.is_empty() {
        return Vec::new();
    }

    let seed_prefix = series_hint
        .map(books::normalize_match_title)
        .filter(|s| s.len() >= 4)
        .or_else(|| {
            target_book
                .map(|b| books::normalize_match_title(&books::strip_subtitle(&b.title)))
                .filter(|s| s.len() >= 4)
        });
    let Some(prefix) = seed_prefix else { return Vec::new() };
    let first_key = prefix
        .split_whitespace()
        .find(|w| w.len() >= 4)
        .unwrap_or(prefix.as_str());

    let mut hits: Vec<RawVolume> = library
        .iter()
        .filter(|b| {
            let same_auth = books::author_surnames(&b.authors)
                .iter()
                .any(|sn| surnames.contains(sn));
            if !same_auth {
                return false;
            }
            if target_book.is_some_and(|tb| tb.id == b.id) {
                return true;
            }
            let b_norm = books::normalize_match_title(&b.title);
            let same_series = series_hint.is_some_and(|sh| {
                !sh.trim().is_empty()
                    && b.series
                        .as_deref()
                        .is_some_and(|s| s.eq_ignore_ascii_case(sh.trim()))
            });
            same_series || b_norm.contains(&prefix) || (first_key.len() >= 4 && b_norm.contains(first_key))
        })
        .map(|b| RawVolume {
            volume: b
                .series_index
                .or_else(|| books::extract_explicit_volume(&b.title).map(f64::from)),
            title: b.title.clone(),
            alt_title: None,
            authors: b.authors.clone(),
            published_date: b.published_date.clone(),
            isbn13: b.isbn13.clone(),
        })
        .collect();

    hits.sort_by(|a, b| match (a.volume, b.volume) {
        (Some(va), Some(vb)) => va.partial_cmp(&vb).unwrap_or(std::cmp::Ordering::Equal),
        (Some(_), None) => std::cmp::Ordering::Less,
        (None, Some(_)) => std::cmp::Ordering::Greater,
        (None, None) => a.title.to_lowercase().cmp(&b.title.to_lowercase()),
    });
    hits
}

// ─── WIKIDATA PROVIDER ───

async fn discover_via_wikidata(
    state: &AppState,
    series_name: Option<&str>,
    book_title: Option<&str>,
    author: Option<&str>,
) -> Option<(String, Vec<RawVolume>)> {
    let surname = author.and_then(author_surname);
    let mut queries: Vec<(String, &'static str)> = Vec::new();
    if let Some(t) = book_title.map(str::trim).filter(|s| !s.is_empty()) {
        // Strip brackets like "(Band 1)", "(Roman)" and subtitles so Wikidata matches reliably.
        let short_t = books::strip_subtitle(t);
        if let Some(ref sn) = surname {
            queries.push((format!("{short_t} {sn}"), "de"));
            queries.push((format!("{short_t} {sn}"), "en"));
        }
        queries.push((short_t.clone(), "de"));
        queries.push((short_t, "en"));
    }
    if let Some(s) = series_name.map(str::trim).filter(|s| !s.is_empty()) {
        let clean_s = books::strip_brackets(s).trim().to_string();
        if let Some(ref sn) = surname {
            queries.push((format!("{clean_s} {sn}"), "de"));
            queries.push((format!("{clean_s} {sn}"), "en"));
        }
        queries.push((clean_s.clone(), "de"));
        queries.push((clean_s, "en"));
    }

    let mut candidate_qids: Vec<String> = Vec::new();
    let mut seen_q: HashSet<String> = HashSet::new();

    for (q, lang) in queries.into_iter().take(6) {
        if candidate_qids.len() >= 8 {
            break;
        }
        let Ok(resp) = state
            .http
            .get("https://www.wikidata.org/w/api.php")
            .query(&[
                ("action", "wbsearchentities"),
                ("search", q.as_str()),
                ("language", lang),
                ("uselang", lang),
                ("type", "item"),
                ("limit", "5"),
                ("format", "json"),
            ])
            .send()
            .await
        else {
            continue;
        };
        let Ok(json) = resp.json::<Value>().await else {
            continue;
        };
        if let Some(arr) = json.get("search").and_then(Value::as_array) {
            for entry in arr {
                let Some(qid) = entry.get("id").and_then(Value::as_str) else { continue };
                let desc = entry
                    .get("description")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_ascii_lowercase();
                // Skip obvious non-book entities (films, albums, places, games, TV episodes).
                if desc.contains("film")
                    || desc.contains("movie")
                    || desc.contains("video game")
                    || desc.contains("computerspiel")
                    || desc.contains("television")
                    || desc.contains("fernseh")
                    || desc.contains("album")
                    || desc.contains("song")
                    || desc.contains("municipality")
                {
                    continue;
                }
                if seen_q.insert(qid.to_string()) {
                    candidate_qids.push(qid.to_string());
                }
            }
        }
    }

    if candidate_qids.is_empty() {
        return None;
    }

    // Resolve P179 (part of series) on candidate items, or check if a candidate is itself a book series.
    let ids_param = candidate_qids.iter().take(10).cloned().collect::<Vec<_>>().join("|");
    let resp = state
        .http
        .get("https://www.wikidata.org/w/api.php")
        .query(&[
            ("action", "wbgetentities"),
            ("ids", ids_param.as_str()),
            ("props", "claims|labels"),
            ("languages", "de|en"),
            ("format", "json"),
        ])
        .send()
        .await
        .ok()?;
    let entities_json = resp.json::<Value>().await.ok()?;
    let entities = entities_json.get("entities")?.as_object()?;

    let mut series_qids: Vec<String> = Vec::new();
    let mut seen_series: HashSet<String> = HashSet::new();

    for qid in &candidate_qids {
        let Some(ent) = entities.get(qid) else { continue };
        let claims = ent.get("claims");
        // If item has P179 (part of series), prioritize the linked series entity.
        if let Some(p179) = claims.and_then(|c| c.get("P179")).and_then(Value::as_array) {
            for st in p179 {
                if let Some(sq) = st
                    .pointer("/mainsnak/datavalue/value/id")
                    .and_then(Value::as_str)
                {
                    if seen_series.insert(sq.to_string()) {
                        series_qids.push(sq.to_string());
                    }
                }
            }
        }
        // Check if this item itself is a book/novel/media series (Q277759, Q1667921, Q21198342, Q14406742).
        if let Some(p31) = claims.and_then(|c| c.get("P31")).and_then(Value::as_array) {
            let is_series = p31.iter().any(|st| {
                matches!(
                    st.pointer("/mainsnak/datavalue/value/id").and_then(Value::as_str),
                    Some("Q277759" | "Q1667921" | "Q21198342" | "Q14406742" | "Q7725310")
                )
            });
            if is_series && seen_series.insert(qid.clone()) {
                series_qids.push(qid.clone());
            }
        }
    }

    for sqid in series_qids.into_iter().take(3) {
        if !sqid.starts_with('Q') || !sqid[1..].chars().all(|c| c.is_ascii_digit()) {
            continue;
        }
        if let Some((sname, vols)) = fetch_wikidata_series_volumes(state, &sqid, author).await {
            if !vols.is_empty() {
                return Some((sname, vols));
            }
        }
    }
    None
}

async fn fetch_wikidata_series_volumes(
    state: &AppState,
    series_qid: &str,
    preferred_author: Option<&str>,
) -> Option<(String, Vec<RawVolume>)> {
    // Only fetch items that have an author (wdt:P50) so films/games/characters are excluded automatically.
    let sparql = format!(
        r#"
SELECT ?item ?seriesDe ?seriesEn ?labelDe ?labelEn ?ordinal ?pubDate ?authorLabel WHERE {{
  wd:{series_qid} rdfs:label ?seriesEn . FILTER(LANG(?seriesEn) = "en")
  OPTIONAL {{ wd:{series_qid} rdfs:label ?seriesDe . FILTER(LANG(?seriesDe) = "de") }}
  ?item wdt:P179 wd:{series_qid} .
  ?item wdt:P50 ?author .
  OPTIONAL {{ ?item rdfs:label ?labelDe . FILTER(LANG(?labelDe) = "de") }}
  OPTIONAL {{ ?item rdfs:label ?labelEn . FILTER(LANG(?labelEn) = "en") }}
  OPTIONAL {{ ?item p:P179 [ ps:P179 wd:{series_qid} ; pq:P1545 ?ordinal ] . }}
  OPTIONAL {{ ?item wdt:P577 ?pubDate . }}
  OPTIONAL {{ ?author rdfs:label ?authorLabel . FILTER(LANG(?authorLabel) = "en") }}
}}
LIMIT 120
"#
    );

    let resp = state
        .http
        .get("https://query.wikidata.org/sparql")
        .header("Accept", "application/sparql-results+json")
        .query(&[("query", sparql.as_str()), ("format", "json")])
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        tracing::warn!(status = resp.status().as_u16(), series_qid, "wikidata sparql returned error");
        return None;
    }
    let json = resp.json::<Value>().await.ok()?;
    Some(parse_wikidata_sparql(&json, preferred_author))
}

fn parse_wikidata_sparql(json: &Value, preferred_author: Option<&str>) -> (String, Vec<RawVolume>) {
    let bindings = json
        .pointer("/results/bindings")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();

    struct Acc {
        label_de: Option<String>,
        label_en: Option<String>,
        ordinal: Option<f64>,
        year: Option<String>,
        authors: Vec<String>,
    }

    let mut series_de: Option<String> = None;
    let mut series_en: Option<String> = None;
    let mut items: HashMap<String, Acc> = HashMap::new();

    for row in bindings {
        if series_de.is_none() {
            series_de = row.pointer("/seriesDe/value").and_then(Value::as_str).map(str::to_string);
        }
        if series_en.is_none() {
            series_en = row.pointer("/seriesEn/value").and_then(Value::as_str).map(str::to_string);
        }
        let Some(item_uri) = row.pointer("/item/value").and_then(Value::as_str) else { continue };
        let entry = items.entry(item_uri.to_string()).or_insert_with(|| Acc {
            label_de: None,
            label_en: None,
            ordinal: None,
            year: None,
            authors: Vec::new(),
        });
        if entry.label_de.is_none() {
            entry.label_de = row.pointer("/labelDe/value").and_then(Value::as_str).map(str::to_string);
        }
        if entry.label_en.is_none() {
            entry.label_en = row.pointer("/labelEn/value").and_then(Value::as_str).map(str::to_string);
        }
        if entry.ordinal.is_none() {
            entry.ordinal = row
                .pointer("/ordinal/value")
                .and_then(Value::as_str)
                .and_then(|s| s.replace(',', ".").trim().parse::<f64>().ok())
                .filter(|n| n.is_finite() && *n > 0.0 && *n < 1000.0);
        }
        if let Some(pd) = row.pointer("/pubDate/value").and_then(Value::as_str) {
            let y: String = pd.chars().take(4).collect();
            if y.len() == 4 && y.chars().all(|c| c.is_ascii_digit()) {
                match &entry.year {
                    Some(prev) if prev <= &y => {}
                    _ => entry.year = Some(y),
                }
            }
        }
        if let Some(author) = row.pointer("/authorLabel/value").and_then(Value::as_str) {
            if !entry.authors.iter().any(|a| a.eq_ignore_ascii_case(author)) {
                entry.authors.push(author.to_string());
            }
        }
    }

    let mut vols: Vec<RawVolume> = items
        .into_values()
        .filter_map(|acc| {
            let title = acc.label_de.clone().or_else(|| acc.label_en.clone())?;
            let alt_title = match (&acc.label_de, &acc.label_en) {
                (Some(de), Some(en)) if !de.eq_ignore_ascii_case(en) => Some(en.clone()),
                _ => None,
            };
            Some(RawVolume {
                volume: acc.ordinal,
                title,
                alt_title,
                authors: acc.authors,
                published_date: acc.year,
                isbn13: None,
            })
        })
        .collect();

    let pref_sn = preferred_author.and_then(author_surname);
    vols.sort_by(|a, b| {
        let a_pref = pref_sn.as_ref().is_some_and(|sn| a.authors.iter().any(|x| author_surname(x).as_deref() == Some(sn.as_str())));
        let b_pref = pref_sn.as_ref().is_some_and(|sn| b.authors.iter().any(|x| author_surname(x).as_deref() == Some(sn.as_str())));
        match (a.volume, b.volume) {
            (Some(va), Some(vb)) => va.partial_cmp(&vb).unwrap_or(std::cmp::Ordering::Equal),
            (Some(_), None) => std::cmp::Ordering::Less,
            (None, Some(_)) => std::cmp::Ordering::Greater,
            (None, None) => b_pref
                .cmp(&a_pref)
                .then_with(|| {
                    a.published_date
                        .as_deref()
                        .unwrap_or("9999")
                        .cmp(b.published_date.as_deref().unwrap_or("9999"))
                })
                .then_with(|| a.title.to_lowercase().cmp(&b.title.to_lowercase())),
        }
    });
    vols.truncate(30);

    let sname = series_de.or(series_en).unwrap_or_default();
    (sname, vols)
}

// ─── OPENLIBRARY FALLBACK ───

async fn discover_via_openlibrary(
    state: &AppState,
    series_name: Option<&str>,
    author: Option<&str>,
) -> Option<Vec<RawVolume>> {
    let q = match (
        series_name.map(str::trim).filter(|s| !s.is_empty()),
        author.map(str::trim).filter(|s| !s.is_empty()),
    ) {
        (Some(s), Some(a)) => format!("{s} {a}"),
        (Some(s), None) => s.to_string(),
        (None, Some(a)) => a.to_string(),
        (None, None) => return None,
    };

    let resp = state
        .http
        .get("https://openlibrary.org/search.json")
        .query(&[
            ("q", q.as_str()),
            ("limit", "20"),
            ("fields", "title,author_name,first_publish_year,isbn"),
        ])
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let json = resp.json::<Value>().await.ok()?;
    let docs = json.get("docs")?.as_array()?;
    let pref_sn = author.and_then(author_surname);
    let mut seen: HashSet<String> = HashSet::new();
    let mut out: Vec<RawVolume> = Vec::new();

    for d in docs {
        let Some(title) = clean(d.get("title").and_then(Value::as_str).map(str::to_string)) else {
            continue;
        };
        let authors: Vec<String> = d
            .get("author_name")
            .and_then(Value::as_array)
            .map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect())
            .unwrap_or_default();
        if let Some(ref sn) = pref_sn {
            if !authors.is_empty() && !authors.iter().any(|a| author_surname(a).as_deref() == Some(sn.as_str())) {
                continue;
            }
        }
        let norm = normalize_title(&title);
        if norm.is_empty() || !seen.insert(norm) {
            continue;
        }
        let year = d
            .get("first_publish_year")
            .and_then(Value::as_i64)
            .map(|y| y.to_string());
        let isbn13 = d
            .get("isbn")
            .and_then(Value::as_array)
            .and_then(|arr| {
                arr.iter()
                    .filter_map(Value::as_str)
                    .find_map(|raw| crate::util::normalize_isbn(raw).map(|(i13, _)| i13))
            });
        let vol = extract_volume_from_title(&title);
        out.push(RawVolume {
            volume: vol,
            title,
            alt_title: None,
            authors,
            published_date: year,
            isbn13,
        });
    }

    out.sort_by(|a, b| match (a.volume, b.volume) {
        (Some(va), Some(vb)) => va.partial_cmp(&vb).unwrap_or(std::cmp::Ordering::Equal),
        (Some(_), None) => std::cmp::Ordering::Less,
        (None, Some(_)) => std::cmp::Ordering::Greater,
        (None, None) => a
            .published_date
            .as_deref()
            .unwrap_or("9999")
            .cmp(b.published_date.as_deref().unwrap_or("9999")),
    });
    out.truncate(20);
    Some(out)
}

// ─── LOCAL LIBRARY MATCHING ───

fn match_volumes_to_library(
    raw_volumes: Vec<RawVolume>,
    library: &[BookSummary],
    series_name: &str,
    target_book: Option<&BookSummary>,
) -> (Vec<DiscoveredSeriesVolume>, Option<f64>) {
    let mut used_book_ids: HashSet<String> = HashSet::new();
    let mut detected_vol: Option<f64> = None;
    let mut out = Vec::with_capacity(raw_volumes.len());

    for rv in raw_volumes {
        let matched = find_matching_library_book(&rv, library, series_name, &used_book_ids);
        let (owned_book_id, owned_title, in_series_already) = match matched {
            Some(b) => {
                used_book_ids.insert(b.id.clone());
                if target_book.is_some_and(|tb| tb.id == b.id) {
                    detected_vol = rv.volume;
                }
                let in_series = !series_name.is_empty()
                    && b.series
                        .as_deref()
                        .is_some_and(|s| s.eq_ignore_ascii_case(series_name));
                (Some(b.id.clone()), Some(b.title.clone()), in_series)
            }
            None => (None, None, false),
        };
        out.push(DiscoveredSeriesVolume {
            volume: rv.volume,
            title: rv.title,
            alt_title: rv.alt_title,
            authors: rv.authors,
            published_date: rv.published_date,
            isbn13: rv.isbn13,
            owned_book_id,
            owned_title,
            in_series_already,
        });
    }

    (out, detected_vol)
}

fn find_matching_library_book<'a>(
    rv: &RawVolume,
    library: &'a [BookSummary],
    series_name: &str,
    used_ids: &HashSet<String>,
) -> Option<&'a BookSummary> {
    let v_raws: Vec<&str> = std::iter::once(rv.title.as_str())
        .chain(rv.alt_title.as_deref())
        .collect();
    let v_norms: Vec<String> = v_raws
        .iter()
        .map(|t| books::normalize_match_title(t))
        .filter(|s| s.len() >= 3)
        .collect();
    let v_surnames = books::author_surnames(&rv.authors);

    // Pass 1: exact normalized title (DE or EN) + compatible author
    for b in library {
        if used_ids.contains(&b.id) {
            continue;
        }
        if !authors_compatible(&v_surnames, &b.authors) {
            continue;
        }
        let b_norm = books::normalize_match_title(&b.title);
        let b_short = books::normalize_match_title(&books::strip_subtitle(&b.title));
        if v_norms.iter().any(|vn| vn == &b_norm || vn == &b_short) {
            return Some(b);
        }
    }

    // Pass 2: already in same series with same volume number
    if let Some(vol) = rv.volume {
        for b in library {
            if used_ids.contains(&b.id) {
                continue;
            }
            if !series_name.is_empty()
                && b.series.as_deref().is_some_and(|s| s.eq_ignore_ascii_case(series_name))
                && b.series_index.is_some_and(|idx| (idx - vol).abs() < 0.01)
            {
                return Some(b);
            }
        }
    }

    // Pass 3: substring match on normalized titles (e.g. "Dune - Der Herr des Wüstenplaneten" vs "Der Herr des Wüstenplaneten")
    for b in library {
        if used_ids.contains(&b.id) {
            continue;
        }
        if !authors_compatible(&v_surnames, &b.authors) {
            continue;
        }
        let b_norm = books::normalize_match_title(&b.title);
        if b_norm.len() < 4 {
            continue;
        }
        if v_norms
            .iter()
            .any(|vn| vn.len() >= 4 && (b_norm.contains(vn.as_str()) || vn.contains(b_norm.as_str())))
        {
            return Some(b);
        }
    }

    // Pass 4: flexible title + author matching (word overlap / books_likely_same)
    for b in library {
        if used_ids.contains(&b.id) {
            continue;
        }
        if !authors_compatible(&v_surnames, &b.authors) {
            continue;
        }
        if v_raws
            .iter()
            .any(|vt| books::books_likely_same(vt, &rv.authors, &b.title, &b.authors))
        {
            return Some(b);
        }
        // Slightly more relaxed 60% significant-word overlap for series volumes by the same author.
        let b_words: HashSet<String> = books::normalize_match_tokens(&b.title)
            .into_iter()
            .filter(|w| w.len() >= 3 && !matches!(w.as_str(), "der" | "die" | "das" | "des" | "und" | "the" | "and" | "band" | "teil" | "book" | "vol"))
            .collect();
        if b_words.len() >= 2 {
            for vt in &v_raws {
                let v_words: HashSet<String> = books::normalize_match_tokens(vt)
                    .into_iter()
                    .filter(|w| w.len() >= 3 && !matches!(w.as_str(), "der" | "die" | "das" | "des" | "und" | "the" | "and" | "band" | "teil" | "book" | "vol"))
                    .collect();
                let min_len = b_words.len().min(v_words.len());
                if min_len >= 2 {
                    let shared = b_words.iter().filter(|w| v_words.contains(*w)).count();
                    if shared * 5 >= min_len * 3 {
                        return Some(b);
                    }
                }
            }
        }
    }

    // Pass 5: explicit volume number in title + series keyword + same author (e.g. "Dune 2" -> Volume 2)
    if let Some(vol) = rv.volume.filter(|v| v.fract().abs() < 0.01 && *v >= 1.0 && *v <= 50.0) {
        let vol_u = vol.round() as u32;
        let series_keys: Vec<String> = books::normalize_match_tokens(series_name)
            .into_iter()
            .filter(|w| w.len() >= 4)
            .collect();
        if !series_keys.is_empty() {
            for b in library {
                if used_ids.contains(&b.id) {
                    continue;
                }
                if !authors_compatible(&v_surnames, &b.authors) {
                    continue;
                }
                let b_vol = b
                    .series_index
                    .filter(|v| v.fract().abs() < 0.01)
                    .map(|v| v.round() as u32)
                    .or_else(|| books::extract_explicit_volume(&b.title));
                if b_vol == Some(vol_u) {
                    let b_norm = books::normalize_match_title(&b.title);
                    if series_keys.iter().any(|k| b_norm.contains(k.as_str())) {
                        return Some(b);
                    }
                }
            }
        }
    }

    None
}

fn authors_compatible(v_surnames: &HashSet<String>, book_authors: &[String]) -> bool {
    if v_surnames.is_empty() || book_authors.is_empty() {
        return true;
    }
    books::author_surnames(book_authors)
        .iter()
        .any(|sn| v_surnames.contains(sn))
}

fn author_surname(name: &str) -> Option<String> {
    books::author_surnames(&[name.to_string()]).into_iter().next()
}

fn normalize_title(raw: &str) -> String {
    books::normalize_match_title(raw)
}

fn extract_volume_from_title(title: &str) -> Option<f64> {
    let lower = title.to_lowercase();
    for marker in ["band ", "book ", "volume ", "vol. ", "vol ", "teil ", "#"] {
        if let Some(pos) = lower.find(marker) {
            let rest = &lower[pos + marker.len()..];
            let num: String = rest
                .chars()
                .take_while(|c| c.is_ascii_digit() || *c == '.')
                .collect();
            if let Ok(v) = num.parse::<f64>() {
                if v > 0.0 && v < 100.0 {
                    return Some(v);
                }
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn sample_book(id: &str, title: &str, author: &str, series: Option<&str>, idx: Option<f64>) -> BookSummary {
        BookSummary {
            id: id.into(),
            title: title.into(),
            subtitle: None,
            authors: vec![author.into()],
            isbn13: None,
            page_count: Some(400),
            page_count_source: None,
            published_date: None,
            language: Some("de".into()),
            series: series.map(str::to_string),
            series_index: idx,
            has_cover: false,
            cover_version: 0,
            added_at: "2026-01-01".into(),
            created_at: "2026-01-01T00:00:00Z".into(),
            owner_id: Some(1),
            owner_name: None,
            is_shared: false,
            is_mine: true,
            reading_time: None,
            work_id: None,
            work_size: None,
            status: "unread".into(),
            ownership: "physical".into(),
            rating: None,
            current_page: None,
            started_at: None,
            finished_at: None,
            is_private: false,
            wishlist_rank: None,
            library_due_at: None,
            lent_to: None,
            lent_at: None,
            plan_target_date: None,
            plan_paused: false,
            read_count: 0,
            current_chapter: None,
            genres: vec![],
            formats: vec![],
            epub_file_id: None,
            shelf_ids: vec![],
            tags: vec![],
        }
    }

    #[test]
    fn parses_wikidata_dune_and_matches_unlinked_german_library_books() {
        let sparql_json = json!({
            "results": {
                "bindings": [
                    {
                        "seriesDe": { "value": "Dune" },
                        "seriesEn": { "value": "Dune" },
                        "item": { "value": "http://www.wikidata.org/entity/Q190192" },
                        "labelDe": { "value": "Der Wüstenplanet" },
                        "labelEn": { "value": "Dune" },
                        "ordinal": { "value": "1" },
                        "pubDate": { "value": "1965-08-01T00:00:00Z" },
                        "authorLabel": { "value": "Frank Herbert" }
                    },
                    {
                        "seriesDe": { "value": "Dune" },
                        "seriesEn": { "value": "Dune" },
                        "item": { "value": "http://www.wikidata.org/entity/Q749312" },
                        "labelDe": { "value": "Der Herr des Wüstenplaneten" },
                        "labelEn": { "value": "Dune Messiah" },
                        "ordinal": { "value": "2" },
                        "pubDate": { "value": "1969-10-15T00:00:00Z" },
                        "authorLabel": { "value": "Frank Herbert" }
                    },
                    {
                        "seriesDe": { "value": "Dune" },
                        "seriesEn": { "value": "Dune" },
                        "item": { "value": "http://www.wikidata.org/entity/Q841621" },
                        "labelDe": { "value": "Die Kinder des Wüstenplaneten" },
                        "labelEn": { "value": "Children of Dune" },
                        "ordinal": { "value": "3" },
                        "pubDate": { "value": "1976-04-01T00:00:00Z" },
                        "authorLabel": { "value": "Frank Herbert" }
                    },
                    {
                        "seriesDe": { "value": "Dune" },
                        "seriesEn": { "value": "Dune" },
                        "item": { "value": "http://www.wikidata.org/entity/Q685923" },
                        "labelDe": { "value": "Der Gottkaiser des Wüstenplaneten" },
                        "labelEn": { "value": "God Emperor of Dune" },
                        "ordinal": { "value": "4" },
                        "pubDate": { "value": "1981-05-28T00:00:00Z" },
                        "authorLabel": { "value": "Frank Herbert" }
                    }
                ]
            }
        });

        let (sname, raw) = parse_wikidata_sparql(&sparql_json, Some("Frank Herbert"));
        assert_eq!(sname, "Dune");
        assert_eq!(raw.len(), 4);
        assert_eq!(raw[0].volume, Some(1.0));
        assert_eq!(raw[3].title, "Der Gottkaiser des Wüstenplaneten");

        // User has 3 Dune books, only book 1 has series="Dune"; books 2 and 3 have series=None!
        let lib = vec![
            sample_book("b1", "Dune - Der Wüstenplanet", "Frank Herbert", Some("Dune"), Some(1.0)),
            sample_book("b2", "Der Herr des Wüstenplaneten", "Frank Herbert", None, None),
            sample_book("b3", "Children of Dune", "Frank Herbert", None, None),
        ];
        let (matched, det) = match_volumes_to_library(raw, &lib, "Dune", Some(&lib[0]));
        assert_eq!(det, Some(1.0));
        assert_eq!(matched[0].owned_book_id.as_deref(), Some("b1"));
        assert!(matched[0].in_series_already);
        assert_eq!(matched[1].owned_book_id.as_deref(), Some("b2"));
        assert!(!matched[1].in_series_already);
        assert_eq!(matched[2].owned_book_id.as_deref(), Some("b3"));
        assert!(!matched[2].in_series_already);
        assert_eq!(matched[3].owned_book_id, None); // Band 4 is missing!
    }

    #[test]
    fn relaxed_series_matching_by_title_and_author() {
        let raw = vec![
            RawVolume {
                volume: Some(1.0),
                title: "Harry Potter und der Stein der Weisen".into(),
                alt_title: Some("Harry Potter and the Philosopher's Stone".into()),
                authors: vec!["J. K. Rowling".into()],
                published_date: Some("1997".into()),
                isbn13: None,
            },
            RawVolume {
                volume: Some(2.0),
                title: "Dune Messiah".into(),
                alt_title: None,
                authors: vec!["Frank Herbert".into()],
                published_date: Some("1969".into()),
                isbn13: None,
            },
        ];
        let lib = vec![
            sample_book("hp1", "Harry Potter 1 - Der Stein der Weisen (Roman)", "Rowling, Joanne K.", None, None),
            sample_book("d2", "Dune Band 2", "Herbert, Frank", None, None),
        ];
        let (matched_hp, _) = match_volumes_to_library(vec![raw[0].clone()], &lib, "Harry Potter", None);
        assert_eq!(matched_hp[0].owned_book_id.as_deref(), Some("hp1"));

        let (matched_d2, _) = match_volumes_to_library(vec![raw[1].clone()], &lib, "Dune", None);
        assert_eq!(matched_d2[0].owned_book_id.as_deref(), Some("d2"));

        let local_lib = vec![
            sample_book("s1", "Klingen-Chronik 1: Erster Teil", "Joe Abercrombie", None, None),
            sample_book("s2", "Klingen-Chronik 2: Zweiter Teil", "Abercrombie, Joe", None, None),
            sample_book("other", "Ein ganz anderes Buch", "Anderer Autor", None, None),
        ];
        let local = discover_locally_by_title_and_author(&local_lib, Some("Klingen-Chronik"), Some(&local_lib[0]), Some("Joe Abercrombie"));
        assert_eq!(local.len(), 2);
        assert_eq!(local[0].volume, Some(1.0));
        assert_eq!(local[1].volume, Some(2.0));
    }
}
