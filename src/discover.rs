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
    has_cover: bool,
    cover_version: i64,
    status: String,
    ownership: String,
    rating: Option<i64>,
    genres: Option<String>,
    score_avg: Option<f64>,
    awards_json: Option<String>,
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
        "SELECT b.id, b.title, b.authors, b.page_count, b.series, b.has_cover, b.cover_version,
                COALESCE(rs.status, 'unread') AS status,
                COALESCE(rs.ownership, 'none') AS ownership,
                rs.rating,
                (SELECT group_concat(g.name, char(31)) FROM book_genres bg
                   JOIN genres g ON g.id = bg.genre_id WHERE bg.book_id = b.id) AS genres,
                be.score_avg, be.awards_json
         FROM books b
         LEFT JOIN reading_states rs ON rs.book_id = b.id AND rs.user_id = ?
         LEFT JOIN book_enrichment be ON be.book_id = b.id",
    )
    .bind(user_id)
    .fetch_all(db)
    .await?;

    // 1. Build deterministic taste profile from user's read & highly-rated books
    let mut author_scores: HashMap<String, (String, i64, i64, String)> = HashMap::new(); // key -> (display, count, rating_sum, seed_title)
    let mut genre_scores: HashMap<String, (String, i64, i64)> = HashMap::new(); // key -> (display, count, rating_sum)
    let mut read_series: HashSet<String> = HashSet::new();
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
        if let Some(ser) = r.series.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            read_series.insert(norm_key(ser));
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

        // Series continuation
        if let Some(ser) = r.series.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            if read_series.contains(&norm_key(ser)) {
                pts += 38;
                reasons.push(format!("Reihe fortsetzen: {ser}"));
            }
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
             WHERE user_id != ? AND status = 'read' AND COALESCE(rating, 8) >= 8",
        )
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
    let owned_titles: HashSet<String> = sqlx::query_scalar::<_, String>("SELECT title FROM books")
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

fn parse_ol_discovery(doc: &Value, reason: String, subject: Option<String>) -> ExternalDiscovery {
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
         ORDER BY b.created_at DESC
         LIMIT 350",
    )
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
