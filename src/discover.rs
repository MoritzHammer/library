//! Deterministic Recommendation Engine (zero AI/ML) & Book Universe Map (Paket 5).
//!
//! - Local recommendations over the user's unread/wishlist books using transparent weights:
//!   favorite authors, genre affinity, series continuation, Wikidata awards & community scores,
//!   and optional mood filters.
//! - Local multi-user "Readers of X also liked Y" overlap (pure SQL, zero ML).
//! - On-demand OpenLibrary external discovery based on top genres, favorite authors & mood.
//! - Lightweight Book Universe graph (nodes + series/author/genre edges) for interactive visualization.

use std::{
    collections::{HashMap, HashSet},
    time::Duration,
};

use serde::Serialize;
use serde_json::Value;
use sqlx::{FromRow, SqlitePool};

use crate::{
    books::parse_authors,
    error::AppResult,
    state::AppState,
};

#[derive(Debug, Clone, Serialize)]
pub struct RecommendedBook {
    pub id: String,
    pub title: String,
    pub authors: Vec<String>,
    pub genres: Vec<String>,
    pub page_count: Option<i64>,
    pub series: Option<String>,
    pub series_index: Option<f64>,
    pub has_cover: bool,
    pub cover_version: i64,
    pub status: String,
    pub ownership: String,
    pub score: i64,
    pub community_score: Option<f64>,
    pub awards: Vec<String>,
    pub reasons: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct CoReadRecommendation {
    pub seed_title: String,
    pub book: RecommendedBook,
}

#[derive(Debug, Serialize)]
pub struct RecommendationsResponse {
    pub mood: String,
    pub favorite_authors: Vec<String>,
    pub top_genres: Vec<String>,
    pub from_library: Vec<RecommendedBook>,
    pub co_readers: Vec<CoReadRecommendation>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ExternalDiscovery {
    pub title: String,
    pub authors: Vec<String>,
    pub published_year: Option<i64>,
    pub cover_url: Option<String>,
    pub isbn13: Option<String>,
    pub score_avg: Option<f64>,
    pub reason: String,
    pub subject: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct UniverseNode {
    pub id: String,
    pub title: String,
    pub author: String,
    pub genre: String,
    pub series: Option<String>,
    pub status: String,
    pub rating: Option<i64>,
    pub page_count: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct UniverseEdge {
    pub source: String,
    pub target: String,
    pub kind: &'static str, // "series" | "author" | "genre"
}

#[derive(Debug, Clone, Serialize)]
pub struct UniverseCluster {
    pub genre: String,
    pub count: usize,
}

#[derive(Debug, Serialize)]
pub struct UniverseResponse {
    pub nodes: Vec<UniverseNode>,
    pub edges: Vec<UniverseEdge>,
    pub clusters: Vec<UniverseCluster>,
}

#[derive(FromRow)]
struct LocalBookRow {
    id: String,
    title: String,
    authors: String,
    page_count: Option<i64>,
    series: Option<String>,
    series_index: Option<f64>,
    has_cover: bool,
    cover_version: i64,
    status: String,
    ownership: String,
    rating: Option<i64>,
    genres: Option<String>,
    score_avg: Option<f64>,
    awards_json: Option<String>,
}

// ─── SERIES ORDER (T09) ───

pub(crate) struct SeriesBook<'a> {
    pub id: &'a str,
    pub series: Option<&'a str>,
    pub index: Option<f64>,
    pub read: bool,
    pub unread: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum SeriesRole {
    /// Kleinster ungelesener Band mit bekannter Nummer.
    Next { missing: Vec<f64> },
    /// Späterer ungelesener Band; `next` sollte vorher gelesen werden.
    Later { next: f64 },
    /// Bandnummer dieses Buchs ist unbekannt.
    UnknownIndex,
    /// Nummern in der Reihe widersprechen sich (z. B. zwei Bücher mit Band 2).
    Contradictory,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct SeriesHint {
    pub series: String,
    pub index: Option<f64>,
    pub role: SeriesRole,
}

fn fmt_index(v: f64) -> String {
    if (v - v.round()).abs() < 1e-9 {
        format!("{}", v.round() as i64)
    } else {
        format!("{v:.1}").replace('.', ",")
    }
}

impl SeriesHint {
    pub(crate) fn score_and_reasons(&self) -> (i64, Vec<String>) {
        let ser = &self.series;
        match &self.role {
            SeriesRole::Next { missing } => {
                let idx = self.index.map(fmt_index).unwrap_or_default();
                let mut reasons = vec![format!("Nächster Band: {ser} #{idx}")];
                match missing.len() {
                    0 => {}
                    1 => reasons.push(format!("Band {} fehlt in der Bibliothek", fmt_index(missing[0]))),
                    _ => reasons.push(format!(
                        "Bände {} fehlen in der Bibliothek",
                        missing.iter().map(|m| fmt_index(*m)).collect::<Vec<_>>().join(", ")
                    )),
                }
                (45, reasons)
            }
            SeriesRole::Later { next } => {
                let idx = self.index.map(fmt_index).unwrap_or_default();
                (4, vec![format!("{ser} #{idx}: erst Band {} lesen", fmt_index(*next))])
            }
            SeriesRole::UnknownIndex => (15, vec![format!("Reihe fortsetzen: {ser} (Bandnummer unbekannt)")]),
            SeriesRole::Contradictory => (15, vec![format!("Reihe fortsetzen: {ser} (Reihenfolge widersprüchlich)")]),
        }
    }
}

/// Ordnet ungelesene Bücher begonnener Reihen ein. Nur Reihen mit mindestens
/// einem gelesenen Band werden betrachtet; abgeschlossene Reihen liefern nichts.
pub(crate) fn plan_series<'a, I>(books: I) -> HashMap<String, SeriesHint>
where
    I: IntoIterator<Item = SeriesBook<'a>>,
{
    let mut groups: HashMap<String, (String, Vec<SeriesBook<'a>>)> = HashMap::new();
    for b in books {
        let Some(ser) = b.series.map(str::trim).filter(|s| !s.is_empty()) else { continue };
        groups
            .entry(norm_key(ser))
            .or_insert_with(|| (ser.to_string(), Vec::new()))
            .1
            .push(b);
    }

    let mut out = HashMap::new();
    for (_, (display, members)) in groups {
        if !members.iter().any(|b| b.read) {
            continue;
        }
        // Widerspruch: zwei verschiedene Bücher mit derselben Bandnummer.
        let mut known: Vec<f64> = members.iter().filter_map(|b| b.index).collect();
        known.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        let contradictory = known.windows(2).any(|w| (w[0] - w[1]).abs() < 1e-9);

        let mut unread_known: Vec<&SeriesBook> = members.iter().filter(|b| b.unread && b.index.is_some()).collect();
        unread_known.sort_by(|a, b| a.index.partial_cmp(&b.index).unwrap_or(std::cmp::Ordering::Equal));
        let next = unread_known.first().and_then(|b| b.index);

        for b in members.iter().filter(|b| b.unread) {
            let role = if contradictory {
                SeriesRole::Contradictory
            } else {
                match (b.index, next) {
                    (None, _) => SeriesRole::UnknownIndex,
                    (Some(i), Some(n)) if (i - n).abs() < 1e-9 => {
                        // Fehlende ganzzahlige Bände zwischen letztem gelesenen davor und diesem.
                        let floor_read = members
                            .iter()
                            .filter(|m| m.read)
                            .filter_map(|m| m.index)
                            .filter(|&ri| ri < i)
                            .fold(0.0_f64, f64::max);
                        let mut missing = Vec::new();
                        let mut k = floor_read.floor() + 1.0;
                        while k < i && missing.len() < 20 {
                            if !known.iter().any(|&x| (x - k).abs() < 1e-9) {
                                missing.push(k);
                            }
                            k += 1.0;
                        }
                        SeriesRole::Next { missing }
                    }
                    (Some(_), Some(n)) => SeriesRole::Later { next: n },
                    (Some(_), None) => SeriesRole::UnknownIndex,
                }
            };
            out.insert(
                b.id.to_string(),
                SeriesHint { series: display.clone(), index: b.index, role },
            );
        }
    }
    out
}

fn norm_key(s: &str) -> String {
    s.trim().to_lowercase()
}

fn mood_matches(mood: &str, genres: &[String], page_count: Option<i64>) -> (i64, Option<&'static str>) {
    let g_lc: Vec<String> = genres.iter().map(|g| g.to_lowercase()).collect();
    let has_any = |needles: &[&str]| {
        g_lc.iter()
            .any(|g| needles.iter().any(|n| g.contains(n)))
    };
    match mood {
        "spannend" => {
            if has_any(&["krimi", "thriller", "mystery", "suspense", "action", "sci", "horror", "detektiv"]) {
                (25, Some("Mood: Spannend"))
            } else {
                (-10, None)
            }
        }
        "episch" => {
            let long = page_count.is_some_and(|p| p >= 480);
            let epic_genre = has_any(&["fantasy", "sci", "histor", "abenteuer", "epos", "phantastik"]);
            if long && epic_genre {
                (30, Some("Mood: Episch (480+ S.)"))
            } else if long || epic_genre {
                (15, Some("Mood: Episch"))
            } else {
                (-12, None)
            }
        }
        "kurz" => {
            if page_count.is_some_and(|p| p > 0 && p <= 280) {
                (30, Some("Mood: Kurz & kompakt"))
            } else if page_count.is_some_and(|p| p > 450) {
                (-20, None)
            } else {
                (0, None)
            }
        }
        "tief" => {
            if has_any(&["literatur", "klassik", "drama", "philosoph", "gegenwart", "roman", "psycholog"]) {
                (25, Some("Mood: Tiefgründig"))
            } else {
                (-8, None)
            }
        }
        "wissen" => {
            if has_any(&["sachbuch", "wissenschaft", "geschichte", "history", "biograf", "wirtschaft", "politik", "non-fiction", "nonfiction"]) {
                (28, Some("Mood: Wissen & Sachbuch"))
            } else {
                (-15, None)
            }
        }
        _ => (0, None),
    }
}

pub async fn compute_recommendations(
    db: &SqlitePool,
    user_id: i64,
    mood_raw: Option<&str>,
) -> AppResult<RecommendationsResponse> {
    let mood = match mood_raw.map(str::trim).unwrap_or("all") {
        "spannend" | "episch" | "kurz" | "tief" | "wissen" => mood_raw.unwrap().trim().to_string(),
        _ => "all".to_string(),
    };

    let rows: Vec<LocalBookRow> = sqlx::query_as(
        "SELECT b.id, b.title, b.authors, b.page_count, b.series, b.series_index, b.has_cover, b.cover_version,
                COALESCE(rs.status, 'unread') AS status,
                COALESCE(rs.ownership, 'none') AS ownership,
                rs.rating,
                (SELECT group_concat(g.name, char(31)) FROM book_genres bg
                   JOIN genres g ON g.id = bg.genre_id WHERE bg.book_id = b.id) AS genres,
                be.score_avg, be.awards_json
         FROM books b
         LEFT JOIN reading_states rs ON rs.book_id = b.id AND rs.user_id = ?
         LEFT JOIN book_enrichment be ON be.book_id = b.id
         WHERE b.added_by = ?",
    )
    .bind(user_id)
    .bind(user_id)
    .fetch_all(db)
    .await?;

    // 1. Build deterministic taste profile from user's read & highly-rated books
    let mut author_scores: HashMap<String, (String, i64, i64, String)> = HashMap::new(); // key -> (display, count, rating_sum, seed_title)
    let mut genre_scores: HashMap<String, (String, i64, i64)> = HashMap::new(); // key -> (display, count, rating_sum)
    let mut loved_book_ids: HashMap<String, String> = HashMap::new(); // book_id -> title
    let mut read_book_ids: HashSet<String> = HashSet::new();

    for r in &rows {
        if r.status != "read" {
            continue;
        }
        read_book_ids.insert(r.id.clone());
        let rt = r.rating.unwrap_or(7); // default neutral-positive 3.5★ if unrated
        if r.rating.is_some_and(|v| v >= 8) {
            loved_book_ids.insert(r.id.clone(), r.title.clone());
        }
        for a in parse_authors(&r.authors) {
            let k = norm_key(&a);
            if k.is_empty() {
                continue;
            }
            let e = author_scores
                .entry(k)
                .or_insert_with(|| (a.clone(), 0, 0, r.title.clone()));
            e.1 += 1;
            e.2 += rt;
        }
        if let Some(gs) = &r.genres {
            for g in gs.split('\u{1f}').filter(|s| !s.is_empty()) {
                let k = norm_key(g);
                let e = genre_scores.entry(k).or_insert_with(|| (g.to_string(), 0, 0));
                e.1 += 1;
                e.2 += rt;
            }
        }
    }

    let mut fav_authors_vec: Vec<(String, String, f64, String)> = author_scores
        .iter()
        .filter(|(_, (_, cnt, rsum, _))| *cnt >= 2 || (*rsum as f64 / *cnt as f64) >= 8.0)
        .map(|(k, (disp, cnt, rsum, seed))| {
            (k.clone(), disp.clone(), (*rsum as f64 / *cnt as f64) + (*cnt as f64 * 0.5), seed.clone())
        })
        .collect();
    fav_authors_vec.sort_by(|a, b| b.2.partial_cmp(&a.2).unwrap_or(std::cmp::Ordering::Equal));

    let mut top_genres_vec: Vec<(String, String, f64)> = genre_scores
        .iter()
        .map(|(k, (disp, cnt, rsum))| {
            let avg = *rsum as f64 / (*cnt as f64);
            (k.clone(), disp.clone(), (*cnt as f64) * (avg / 2.0))
        })
        .collect();
    top_genres_vec.sort_by(|a, b| b.2.partial_cmp(&a.2).unwrap_or(std::cmp::Ordering::Equal));

    let top_genre_rank: HashMap<String, (usize, String)> = top_genres_vec
        .iter()
        .take(6)
        .enumerate()
        .map(|(idx, (k, disp, _))| (k.clone(), (idx, disp.clone())))
        .collect();

    let series_hints = plan_series(rows.iter().map(|r| SeriesBook {
        id: r.id.as_str(),
        series: r.series.as_deref(),
        index: r.series_index,
        read: r.status == "read",
        unread: r.status == "unread",
    }));

    // 2. Score unread / wishlist books in library deterministically
    let mut scored: Vec<RecommendedBook> = Vec::new();
    for r in &rows {
        if r.status != "unread" {
            continue;
        }
        let authors = parse_authors(&r.authors);
        let genres: Vec<String> = r
            .genres
            .as_deref()
            .map(|s| s.split('\u{1f}').filter(|x| !x.is_empty()).map(str::to_string).collect())
            .unwrap_or_default();
        let awards: Vec<String> = r
            .awards_json
            .as_deref()
            .and_then(|j| serde_json::from_str(j).ok())
            .unwrap_or_default();

        let mut pts: i64 = 0;
        let mut reasons: Vec<String> = Vec::new();

        // Series continuation (T09): next known unread volume first.
        if let Some(hint) = series_hints.get(&r.id) {
            let (bonus, mut hint_reasons) = hint.score_and_reasons();
            pts += bonus;
            reasons.append(&mut hint_reasons);
        }

        // Favorite author match
        for a in &authors {
            let k = norm_key(a);
            if let Some((_, _, _, seed_title)) = author_scores.get(&k) {
                pts += 42;
                reasons.push(format!("Autor wie „{seed_title}“"));
                break;
            }
        }

        // Top genre match
        for g in &genres {
            if let Some((rank, disp)) = top_genre_rank.get(&norm_key(g)) {
                let bonus = (30 - (*rank as i64 * 4)).max(12);
                pts += bonus;
                reasons.push(format!("Top-Genre: {disp}"));
                break;
            }
        }

        // Prestigious awards boost (Hugo, Nebula, Pulitzer, etc.)
        if let Some(first_award) = awards.first() {
            pts += 22;
            reasons.push(format!("Auszeichnung: {first_award}"));
        }

        // External community score boost
        if let Some(avg) = r.score_avg.filter(|&v| v >= 4.0) {
            pts += 14;
            reasons.push(format!("Community-Score ★ {:.1}", avg));
        }

        // Mood adjustment
        let (mood_pts, mood_reason) = mood_matches(&mood, &genres, r.page_count);
        pts += mood_pts;
        if let Some(mr) = mood_reason {
            reasons.push(mr.into());
        }

        // Slight preference for books actually owned
        if r.ownership != "none" {
            pts += 6;
        }

        if pts > 0 || (mood == "all" && !reasons.is_empty()) {
            if reasons.is_empty() {
                reasons.push("Im Regal verfügbar".into());
            }
            scored.push(RecommendedBook {
                id: r.id.clone(),
                title: r.title.clone(),
                authors,
                genres,
                page_count: r.page_count,
                series: r.series.clone(),
                series_index: r.series_index,
                has_cover: r.has_cover,
                cover_version: r.cover_version,
                status: r.status.clone(),
                ownership: r.ownership.clone(),
                score: pts,
                community_score: r.score_avg,
                awards,
                reasons,
            });
        }
    }
    scored.sort_by(|a, b| b.score.cmp(&a.score).then_with(|| a.title.cmp(&b.title)));
    scored.truncate(12);

    // 3. Local Multi-User "Leser von Buch X lasen auch Y" (deterministic overlap, zero ML)
    let mut co_readers: Vec<CoReadRecommendation> = Vec::new();
    if !loved_book_ids.is_empty() {
        let other_likes: Vec<(i64, String)> = sqlx::query_as(
            "SELECT user_id, book_id FROM reading_states
             WHERE user_id != ? AND status = 'read' AND COALESCE(rating, 8) >= 8
               AND book_id IN (SELECT id FROM books WHERE added_by = ? AND shared = 1)",
        )
        .bind(user_id)
        .bind(user_id)
        .fetch_all(db)
        .await
        .unwrap_or_default();

        let mut per_other_user: HashMap<i64, Vec<String>> = HashMap::new();
        for (uid, bid) in other_likes {
            per_other_user.entry(uid).or_default().push(bid);
        }

        let book_lookup: HashMap<&str, &LocalBookRow> = rows.iter().map(|r| (r.id.as_str(), r)).collect();
        let mut seen_co: HashSet<String> = HashSet::new();

        for books_of_peer in per_other_user.values() {
            // Did this peer love at least one book we also loved?
            let shared_seed = books_of_peer
                .iter()
                .find_map(|bid| loved_book_ids.get(bid).cloned());
            let Some(seed_title) = shared_seed else {
                continue;
            };
            for candidate_id in books_of_peer {
                if read_book_ids.contains(candidate_id) || !seen_co.insert(candidate_id.clone()) {
                    continue;
                }
                if let Some(r) = book_lookup.get(candidate_id.as_str()) {
                    let awards: Vec<String> = r
                        .awards_json
                        .as_deref()
                        .and_then(|j| serde_json::from_str(j).ok())
                        .unwrap_or_default();
                    co_readers.push(CoReadRecommendation {
                        seed_title: seed_title.clone(),
                        book: RecommendedBook {
                            id: r.id.clone(),
                            title: r.title.clone(),
                            authors: parse_authors(&r.authors),
                            genres: r
                                .genres
                                .as_deref()
                                .map(|s| s.split('\u{1f}').filter(|x| !x.is_empty()).map(str::to_string).collect())
                                .unwrap_or_default(),
                            page_count: r.page_count,
                            series: r.series.clone(),
                            series_index: r.series_index,
                            has_cover: r.has_cover,
                            cover_version: r.cover_version,
                            status: r.status.clone(),
                            ownership: r.ownership.clone(),
                            score: 80,
                            community_score: r.score_avg,
                            awards,
                            reasons: vec![format!("Leser von „{seed_title}“ mochten auch dieses Buch")],
                        },
                    });
                }
            }
        }
        co_readers.truncate(8);
    }

    Ok(RecommendationsResponse {
        mood,
        favorite_authors: fav_authors_vec.into_iter().take(6).map(|(_, d, _, _)| d).collect(),
        top_genres: top_genres_vec.into_iter().take(6).map(|(_, d, _)| d).collect(),
        from_library: scored,
        co_readers,
    })
}

/// On-demand OpenLibrary discovery based on user's top genres, favorite authors & mood.
pub async fn discover_external(
    state: &AppState,
    user_id: i64,
    mood_raw: Option<&str>,
) -> AppResult<Vec<ExternalDiscovery>> {
    let local = compute_recommendations(&state.db, user_id, mood_raw).await?;
    let owned_titles: HashSet<String> = sqlx::query_scalar::<_, String>("SELECT title FROM books WHERE added_by = ?")
        .bind(user_id)
        .fetch_all(&state.db)
        .await?
        .into_iter()
        .map(|t| norm_key(&t))
        .collect();

    let mut results: Vec<ExternalDiscovery> = Vec::new();
    let mut seen_titles: HashSet<String> = HashSet::new();

    // 1. Author-based discovery for top 2 favorite authors
    for author in local.favorite_authors.iter().take(2) {
        let Ok(resp) = state
            .http
            .get("https://openlibrary.org/search.json")
            .query(&[
                ("author", author.as_str()),
                ("sort", "rating"),
                ("limit", "6"),
                ("fields", "title,author_name,first_publish_year,cover_i,isbn,ratings_average"),
            ])
            .timeout(Duration::from_secs(6))
            .send()
            .await
        else {
            continue;
        };
        let Ok(json) = resp.json::<Value>().await else {
            continue;
        };
        if let Some(docs) = json.get("docs").and_then(|v| v.as_array()) {
            for doc in docs {
                let Some(title) = doc.get("title").and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty()) else {
                    continue;
                };
                let tk = norm_key(title);
                if owned_titles.contains(&tk) || !seen_titles.insert(tk) {
                    continue;
                }
                results.push(parse_ol_discovery(doc, format!("Mehr von {author}"), None));
                if results.len() >= 6 {
                    break;
                }
            }
        }
    }

    // 2. Genre / Mood subject discovery
    let subject_query = match local.mood.as_str() {
        "spannend" => "thriller".to_string(),
        "episch" => "fantasy".to_string(),
        "kurz" => "novellas".to_string(),
        "tief" => "literary_fiction".to_string(),
        "wissen" => "popular_science".to_string(),
        _ => local
            .top_genres
            .first()
            .map(|g| map_genre_to_ol_subject(g))
            .unwrap_or_else(|| "science_fiction".to_string()),
    };

    let subject_url = format!("https://openlibrary.org/subjects/{subject_query}.json");
    if let Ok(resp) = state
        .http
        .get(&subject_url)
        .query(&[("limit", "12")])
        .timeout(Duration::from_secs(6))
        .send()
        .await
    {
        if let Ok(json) = resp.json::<Value>().await {
            if let Some(works) = json.get("works").and_then(|v| v.as_array()) {
                let reason_label = if local.mood != "all" {
                    format!("Passend zum Mood „{}“", local.mood)
                } else {
                    format!(
                        "Passend zu deinem Top-Genre {}",
                        local.top_genres.first().map(String::as_str).unwrap_or("Entdeckung")
                    )
                };
                for w in works {
                    let Some(title) = w.get("title").and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty()) else {
                        continue;
                    };
                    let tk = norm_key(title);
                    if owned_titles.contains(&tk) || !seen_titles.insert(tk) {
                        continue;
                    }
                    let authors: Vec<String> = w
                        .get("authors")
                        .and_then(|a| a.as_array())
                        .map(|arr| {
                            arr.iter()
                                .filter_map(|x| x.get("name").and_then(|n| n.as_str()).map(str::to_string))
                                .collect()
                        })
                        .unwrap_or_default();
                    let cover_url = w
                        .get("cover_id")
                        .and_then(|v| v.as_i64())
                        .map(|id| format!("https://covers.openlibrary.org/b/id/{id}-M.jpg"));
                    results.push(ExternalDiscovery {
                        title: title.to_string(),
                        authors,
                        published_year: w.get("first_publish_year").and_then(|v| v.as_i64()),
                        cover_url,
                        isbn13: None,
                        score_avg: None,
                        reason: reason_label.clone(),
                        subject: Some(subject_query.clone()),
                    });
                    if results.len() >= 14 {
                        break;
                    }
                }
            }
        }
    }

    Ok(results)
}

pub(crate) fn parse_ol_discovery(doc: &Value, reason: String, subject: Option<String>) -> ExternalDiscovery {
    let title = doc
        .get("title")
        .and_then(|v| v.as_str())
        .unwrap_or("Unbekannt")
        .trim()
        .to_string();
    let authors: Vec<String> = doc
        .get("author_name")
        .and_then(|v| v.as_array())
        .map(|arr| arr.iter().filter_map(|x| x.as_str().map(str::to_string)).take(3).collect())
        .unwrap_or_default();
    let cover_url = doc
        .get("cover_i")
        .and_then(|v| v.as_i64())
        .map(|id| format!("https://covers.openlibrary.org/b/id/{id}-M.jpg"));
    let isbn13 = doc
        .get("isbn")
        .and_then(|v| v.as_array())
        .and_then(|arr| {
            arr.iter()
                .filter_map(|x| x.as_str())
                .find(|s| s.len() == 13 && s.chars().all(|c| c.is_ascii_digit()))
                .map(str::to_string)
        });
    let score_avg = doc
        .get("ratings_average")
        .and_then(|v| v.as_f64())
        .map(|v| (v * 100.0).round() / 100.0);

    ExternalDiscovery {
        title,
        authors,
        published_year: doc.get("first_publish_year").and_then(|v| v.as_i64()),
        cover_url,
        isbn13,
        score_avg,
        reason,
        subject,
    }
}

fn map_genre_to_ol_subject(genre: &str) -> String {
    let g = genre.to_lowercase();
    if g.contains("sci") {
        "science_fiction".into()
    } else if g.contains("fantasy") || g.contains("phantastik") {
        "fantasy".into()
    } else if g.contains("krimi") || g.contains("thriller") || g.contains("mystery") {
        "thriller".into()
    } else if g.contains("geschichte") || g.contains("histor") {
        "history".into()
    } else if g.contains("biograf") {
        "biography".into()
    } else if g.contains("wissenschaft") || g.contains("sachbuch") {
        "science".into()
    } else if g.contains("horror") {
        "horror".into()
    } else if g.contains("roman") || g.contains("literatur") || g.contains("fiction") {
        "fiction".into()
    } else {
        let slug: String = g
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
            .collect();
        let trimmed = slug.trim_matches('_');
        if trimmed.is_empty() {
            "fiction".into()
        } else {
            trimmed.to_string()
        }
    }
}

/// Computes the Book Universe Graph (nodes + series/author/genre links) for the interactive map.
pub async fn build_universe(db: &SqlitePool, user_id: i64) -> AppResult<UniverseResponse> {
    #[derive(FromRow)]
    struct NodeRow {
        id: String,
        title: String,
        authors: String,
        series: Option<String>,
        page_count: Option<i64>,
        status: String,
        rating: Option<i64>,
        primary_genre: Option<String>,
    }

    let rows: Vec<NodeRow> = sqlx::query_as(
        "SELECT b.id, b.title, b.authors, b.series, b.page_count,
                COALESCE(rs.status, 'unread') AS status,
                rs.rating,
                (SELECT g.name FROM book_genres bg JOIN genres g ON g.id = bg.genre_id
                  WHERE bg.book_id = b.id ORDER BY g.name ASC LIMIT 1) AS primary_genre
         FROM books b
         LEFT JOIN reading_states rs ON rs.book_id = b.id AND rs.user_id = ?
         WHERE b.added_by = ?
         ORDER BY b.created_at DESC
         LIMIT 350",
    )
    .bind(user_id)
    .bind(user_id)
    .fetch_all(db)
    .await?;

    let mut nodes: Vec<UniverseNode> = Vec::with_capacity(rows.len());
    let mut by_series: HashMap<String, Vec<String>> = HashMap::new();
    let mut by_author: HashMap<String, Vec<String>> = HashMap::new();
    let mut by_genre: HashMap<String, Vec<String>> = HashMap::new();
    let mut genre_counts: HashMap<String, usize> = HashMap::new();

    for r in rows {
        let author = parse_authors(&r.authors)
            .into_iter()
            .next()
            .unwrap_or_else(|| "Unbekannt".into());
        let genre = r
            .primary_genre
            .filter(|g| !g.trim().is_empty())
            .unwrap_or_else(|| "Sonstige".into());

        *genre_counts.entry(genre.clone()).or_insert(0) += 1;
        by_genre.entry(norm_key(&genre)).or_default().push(r.id.clone());
        if author != "Unbekannt" {
            by_author.entry(norm_key(&author)).or_default().push(r.id.clone());
        }
        if let Some(ref ser) = r.series {
            let sk = norm_key(ser);
            if !sk.is_empty() {
                by_series.entry(sk).or_default().push(r.id.clone());
            }
        }

        nodes.push(UniverseNode {
            id: r.id,
            title: r.title,
            author,
            genre,
            series: r.series,
            status: r.status,
            rating: r.rating,
            page_count: r.page_count,
        });
    }

    let mut edges: Vec<UniverseEdge> = Vec::new();
    let mut edge_seen: HashSet<(String, String)> = HashSet::new();
    let mut add_edge = |a: &str, b: &str, kind: &'static str| {
        if a == b {
            return;
        }
        let pair = if a < b {
            (a.to_string(), b.to_string())
        } else {
            (b.to_string(), a.to_string())
        };
        if edge_seen.insert(pair.clone()) {
            edges.push(UniverseEdge {
                source: pair.0,
                target: pair.1,
                kind,
            });
        }
    };

    // Chain series books tightly
    for ids in by_series.values() {
        for w in ids.windows(2) {
            add_edge(&w[0], &w[1], "series");
        }
    }
    // Link books by same author (star/chain up to 6 neighbors so prolific authors don't clutter)
    for ids in by_author.values() {
        for w in ids.windows(2).take(12) {
            add_edge(&w[0], &w[1], "author");
        }
    }
    // Lightweight genre constellation edges (chain within genre cluster)
    for ids in by_genre.values() {
        for w in ids.windows(2).take(40) {
            add_edge(&w[0], &w[1], "genre");
        }
    }

    let mut clusters: Vec<UniverseCluster> = genre_counts
        .into_iter()
        .map(|(genre, count)| UniverseCluster { genre, count })
        .collect();
    clusters.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.genre.cmp(&b.genre)));

    Ok(UniverseResponse {
        nodes,
        edges,
        clusters,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;

    fn sb<'a>(id: &'a str, series: &'a str, index: Option<f64>, read: bool) -> SeriesBook<'a> {
        SeriesBook { id, series: Some(series), index, read, unread: !read }
    }

    #[test]
    fn series_next_volume_after_first() {
        let plan = plan_series(vec![
            sb("b1", "Dune", Some(1.0), true),
            sb("b2", "Dune", Some(2.0), false),
            sb("b3", "Dune", Some(3.0), false),
        ]);
        assert_eq!(plan["b2"].role, SeriesRole::Next { missing: vec![] });
        assert_eq!(plan["b3"].role, SeriesRole::Later { next: 2.0 });
        assert!(plan["b2"].score_and_reasons().0 > plan["b3"].score_and_reasons().0);
        assert_eq!(plan["b2"].score_and_reasons().1[0], "Nächster Band: Dune #2");
        assert_eq!(plan["b3"].score_and_reasons().1[0], "Dune #3: erst Band 2 lesen");
    }

    #[test]
    fn series_skipped_intermediate_volume_is_next() {
        let plan = plan_series(vec![
            sb("b1", "Expanse", Some(1.0), true),
            sb("b2", "Expanse", Some(2.0), false),
            sb("b3", "Expanse", Some(3.0), true),
            sb("b4", "Expanse", Some(4.0), false),
        ]);
        assert_eq!(plan["b2"].role, SeriesRole::Next { missing: vec![] });
        assert_eq!(plan["b4"].role, SeriesRole::Later { next: 2.0 });
    }

    #[test]
    fn series_missing_volumes_are_named() {
        let plan = plan_series(vec![sb("b1", "Saga", Some(1.0), true), sb("b4", "Saga", Some(4.0), false)]);
        assert_eq!(plan["b4"].role, SeriesRole::Next { missing: vec![2.0, 3.0] });
        let reasons = plan["b4"].score_and_reasons().1;
        assert_eq!(reasons[1], "Bände 2, 3 fehlen in der Bibliothek");
    }

    #[test]
    fn series_unknown_and_contradictory_order_is_marked() {
        let plan = plan_series(vec![
            sb("b1", "Saga", Some(1.0), true),
            sb("b2", "Saga", None, false),
            sb("b3", "Saga", Some(2.0), false),
        ]);
        assert_eq!(plan["b2"].role, SeriesRole::UnknownIndex);
        assert_eq!(plan["b3"].role, SeriesRole::Next { missing: vec![] });

        let plan = plan_series(vec![
            sb("b1", "Kram", Some(1.0), true),
            sb("b2", "Kram", Some(2.0), false),
            sb("b3", "kram ", Some(2.0), false),
        ]);
        assert_eq!(plan["b2"].role, SeriesRole::Contradictory);
        assert_eq!(plan["b3"].role, SeriesRole::Contradictory);
        assert!(plan["b2"].score_and_reasons().1[0].contains("widersprüchlich"));
    }

    #[test]
    fn series_completed_or_unstarted_gives_no_hint() {
        let plan = plan_series(vec![sb("b1", "Fertig", Some(1.0), true), sb("b2", "Fertig", Some(2.0), true)]);
        assert!(plan.is_empty());
        let plan = plan_series(vec![sb("b1", "Neu", Some(1.0), false), sb("b2", "Neu", Some(2.0), false)]);
        assert!(plan.is_empty());
    }

    #[tokio::test]
    async fn recommends_next_volume_before_later_one_and_keeps_mood() {
        let db = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::migrate!("./migrations").run(&db).await.unwrap();
        let uid: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES ('u1') RETURNING id")
            .fetch_one(&db)
            .await
            .unwrap();
        // Children of Dune (Band 3) ist alphabetisch vor Dune Messiah und war vorher vorn.
        sqlx::query(
            "INSERT INTO books (id, title, authors, page_count, series, series_index, created_at, updated_at)
             VALUES
             ('d1', 'Dune', '[\"Frank Herbert\"]', 700, 'Dune', 1, '2026-01-01', '2026-01-01'),
             ('d3', 'Children of Dune', '[\"Frank Herbert\"]', 250, 'Dune', 3, '2026-01-01', '2026-01-01'),
             ('d2', 'Dune Messiah', '[\"Frank Herbert\"]', 260, 'Dune', 2, '2026-01-01', '2026-01-01')",
        )
        .execute(&db)
        .await
        .unwrap();
        sqlx::query("UPDATE books SET added_by = ?")
            .bind(uid)
            .execute(&db)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO reading_states (user_id, book_id, status, ownership, rating, updated_at)
             VALUES (?, 'd1', 'read', 'physical', 10, '2026-01-10'),
                    (?, 'd2', 'unread', 'physical', NULL, '2026-01-10'),
                    (?, 'd3', 'unread', 'physical', NULL, '2026-01-10')",
        )
        .bind(uid)
        .bind(uid)
        .bind(uid)
        .execute(&db)
        .await
        .unwrap();

        let rec = compute_recommendations(&db, uid, Some("all")).await.unwrap();
        assert_eq!(rec.from_library[0].id, "d2");
        assert_eq!(rec.from_library[0].series_index, Some(2.0));
        assert!(rec.from_library[0].reasons.iter().any(|r| r == "Nächster Band: Dune #2"));
        assert!(rec.from_library[1].reasons.iter().any(|r| r.contains("erst Band 2")));

        // Mood-Filter funktioniert weiter und behält den Empfehlungsgrund.
        let rec = compute_recommendations(&db, uid, Some("kurz")).await.unwrap();
        assert_eq!(rec.mood, "kurz");
        let first = &rec.from_library[0];
        assert_eq!(first.id, "d2");
        assert!(first.reasons.iter().any(|r| r.starts_with("Mood: Kurz")));
        assert!(first.reasons.iter().any(|r| r.starts_with("Nächster Band")));
    }

    #[tokio::test]
    async fn deterministic_recommendations_and_universe_graph() {
        let db = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::migrate!("./migrations").run(&db).await.unwrap();

        let u1: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES ('u1') RETURNING id")
            .fetch_one(&db)
            .await
            .unwrap();
        let u2: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES ('u2') RETURNING id")
            .fetch_one(&db)
            .await
            .unwrap();

        sqlx::query("INSERT INTO genres (id, name) VALUES (1, 'Science-Fiction'), (2, 'Krimi')")
            .execute(&db)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO books (id, title, authors, page_count, series, created_at, updated_at)
             VALUES
             ('b1', 'Dune', '[\"Frank Herbert\"]', 700, 'Dune', '2026-01-01', '2026-01-01'),
             ('b2', 'Dune Messiah', '[\"Frank Herbert\"]', 320, 'Dune', '2026-01-02', '2026-01-02'),
             ('b3', 'Hyperion', '[\"Dan Simmons\"]', 540, NULL, '2026-01-03', '2026-01-03')",
        )
        .execute(&db)
        .await
        .unwrap();
        sqlx::query("INSERT INTO book_genres (book_id, genre_id) VALUES ('b1', 1), ('b2', 1), ('b3', 1)")
            .execute(&db)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO book_enrichment (book_id, score_avg, awards_json, updated_at)
             VALUES ('b3', 4.4, '[\"Hugo Award (1990)\"]', '2026-01-03')",
        )
        .execute(&db)
        .await
        .unwrap();

        // Alle Bücher gehören u1 und sind freigegeben: Nur dann zählen die Bewertungen von u2.
        sqlx::query("UPDATE books SET added_by = ?, shared = 1")
            .bind(u1)
            .execute(&db)
            .await
            .unwrap();
        // u1 read & loved Dune; u2 loved both Dune and Hyperion
        sqlx::query(
            "INSERT INTO reading_states (user_id, book_id, status, ownership, rating, updated_at)
             VALUES
             (?, 'b1', 'read', 'physical', 10, '2026-01-10'),
             (?, 'b2', 'unread', 'physical', NULL, '2026-01-10'),
             (?, 'b3', 'unread', 'none', NULL, '2026-01-10'),
             (?, 'b1', 'read', 'physical', 10, '2026-01-11'),
             (?, 'b3', 'read', 'physical', 10, '2026-01-12')",
        )
        .bind(u1)
        .bind(u1)
        .bind(u1)
        .bind(u2)
        .bind(u2)
        .execute(&db)
        .await
        .unwrap();

        let rec = compute_recommendations(&db, u1, Some("all")).await.unwrap();
        assert_eq!(rec.from_library.len(), 2);
        // Dune Messiah should rank #1 (series continuation + favorite author + top genre)
        assert_eq!(rec.from_library[0].id, "b2");
        // Hyperion gets award + score + top genre AND appears in co_readers!
        assert_eq!(rec.co_readers.len(), 1);
        assert_eq!(rec.co_readers[0].book.id, "b3");

        let uni = build_universe(&db, u1).await.unwrap();
        assert_eq!(uni.nodes.len(), 3);
        assert!(uni.edges.iter().any(|e| e.kind == "series"));
        assert_eq!(uni.clusters[0].genre, "Science-Fiction");
    }
}
