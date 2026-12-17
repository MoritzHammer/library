//! Überraschungsbuch: zieht auf Knopfdruck genau ein Buch aus einer externen Empfehlungsquelle.
//!
//! - NPR "Books We Love": Jahresdatei mit Titel und Autor.
//! - Five Books: zufälliges Interview, daraus eine der Empfehlungen.
//! - Buchpreise: Preisträger über Wikidata.
//!
//! Übernommen werden nur Titel, Autor und der Link zur Quelle. Cover und Jahr kommen von OpenLibrary.
//! Abgerufen wird nur auf Anforderung; NPR- und Preislisten bleiben höchstens einen Tag im Arbeitsspeicher.

use std::{
    collections::{HashMap, HashSet},
    sync::{Arc, OnceLock},
    time::{Duration, Instant},
};

use chrono::Datelike;
use scraper::{ElementRef, Html, Selector};
use serde::Serialize;
use serde_json::Value;
use tokio::sync::RwLock;

use crate::{
    books::normalize_match_title,
    discover::parse_ol_discovery,
    error::{AppError, AppResult},
    state::AppState,
};

const FETCH_TIMEOUT: Duration = Duration::from_secs(12);
const MAX_BODY: usize = 4 * 1024 * 1024;
const CACHE_TTL: Duration = Duration::from_secs(24 * 3600);
const CACHE_MAX_LISTS: usize = 40;
const NPR_FIRST_YEAR: i32 = 2013;

/// Wikidata-Preise mit genügend gepflegten Gewinnerbüchern (geprüft am 17.12.2026).
const AWARDS: &[(&str, &str)] = &[
    ("Q700236", "Deutscher Buchpreis"),
    ("Q691086", "Deutscher Jugendliteraturpreis"),
    ("Q160082", "Booker Prize"),
    ("Q2052291", "International Booker Prize"),
    ("Q833633", "Pulitzer-Preis für Belletristik"),
    ("Q3873144", "National Book Award"),
    ("Q18884", "Women's Prize for Fiction"),
    ("Q187300", "Prix Goncourt"),
    ("Q731542", "Premio Strega"),
    ("Q1328335", "Giller Prize"),
    ("Q898439", "Baillie Gifford Prize"),
    ("Q1157223", "Gold Dagger"),
    ("Q255032", "Hugo Award"),
    ("Q266012", "Nebula Award"),
    ("Q708830", "Arthur C. Clarke Award"),
    ("Q898527", "World Fantasy Award"),
    ("Q607354", "Locus Award (Fantasy)"),
    ("Q622813", "Newbery Medal"),
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Source {
    Npr,
    FiveBooks,
    Awards,
}

impl Source {
    fn id(self) -> &'static str {
        match self {
            Self::Npr => "npr",
            Self::FiveBooks => "fivebooks",
            Self::Awards => "preise",
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::Npr => "NPR Books We Love",
            Self::FiveBooks => "Five Books",
            Self::Awards => "Buchpreise",
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
struct Pick {
    title: String,
    authors: Vec<String>,
    reason: String,
    url: String,
}

#[derive(Debug, Serialize)]
pub struct SurpriseBook {
    pub title: String,
    pub authors: Vec<String>,
    pub published_year: Option<i64>,
    pub cover_url: Option<String>,
    pub isbn13: Option<String>,
    pub reason: String,
    pub source: &'static str,
    pub source_label: &'static str,
    pub source_url: String,
}

type ListCache = RwLock<HashMap<String, (Instant, Arc<Vec<Pick>>)>>;

fn cache() -> &'static ListCache {
    static CACHE: OnceLock<ListCache> = OnceLock::new();
    CACHE.get_or_init(Default::default)
}

fn random_index(len: usize) -> usize {
    (ulid::Ulid::new().random() % len.max(1) as u128) as usize
}

/// Reihenfolge der Versuche: gewählte Quelle, bei "zufall" alle drei ab einer zufälligen Stelle.
fn source_order(raw: Option<&str>) -> AppResult<Vec<Source>> {
    let all = [Source::Npr, Source::FiveBooks, Source::Awards];
    match raw.map(str::trim).unwrap_or("zufall") {
        "" | "zufall" => {
            let start = random_index(all.len());
            Ok((0..all.len()).map(|i| all[(start + i) % all.len()]).collect())
        }
        id => all
            .into_iter()
            .find(|s| s.id() == id)
            .map(|s| vec![s])
            .ok_or_else(|| AppError::bad("Unbekannte Quelle.")),
    }
}

pub async fn draw(state: &AppState, user_id: i64, source: Option<&str>) -> AppResult<SurpriseBook> {
    let order = source_order(source)?;
    let known: HashSet<String> = sqlx::query_scalar::<_, String>("SELECT title FROM books WHERE added_by = ?")
        .bind(user_id)
        .fetch_all(&state.db)
        .await?
        .iter()
        .map(|t| normalize_match_title(t))
        .collect();

    let mut last_err = None;
    for src in order {
        let picks = match load(state, src).await {
            Ok(p) => p,
            Err(err) => {
                tracing::warn!(source = src.id(), error = %err, "surprise source failed");
                last_err = Some(AppError::Upstream(format!("{} ist gerade nicht erreichbar.", src.label())));
                continue;
            }
        };
        let Some(pick) = choose(&picks, &known) else { continue };
        return Ok(enrich(state, src, pick).await);
    }
    Err(last_err.unwrap_or_else(|| AppError::Upstream("Kein neues Buch gefunden. Bitte noch einmal ziehen.".into())))
}

/// Zufälliges Buch, das noch nicht in der Bibliothek oder auf der Wunschliste steht.
fn choose(picks: &[Pick], known: &HashSet<String>) -> Option<Pick> {
    let fresh: Vec<&Pick> = picks.iter().filter(|p| !known.contains(&normalize_match_title(&p.title))).collect();
    if fresh.is_empty() {
        return None;
    }
    Some(fresh[random_index(fresh.len())].clone())
}

async fn load(state: &AppState, src: Source) -> AppResult<Arc<Vec<Pick>>> {
    let picks = match src {
        Source::Npr => {
            let newest = chrono::Utc::now().year().max(NPR_FIRST_YEAR);
            let year = NPR_FIRST_YEAR + random_index((newest - NPR_FIRST_YEAR + 1) as usize) as i32;
            match npr_year(state, year).await {
                // Die Ausgabe des laufenden Jahres erscheint erst im Lauf des Jahres.
                Err(_) if year == newest && year > NPR_FIRST_YEAR => npr_year(state, year - 1).await?,
                other => other?,
            }
        }
        Source::Awards => {
            let (qid, label) = AWARDS[random_index(AWARDS.len())];
            award_winners(state, qid, label).await?
        }
        Source::FiveBooks => {
            let (url, body) = get_limited(state, "https://fivebooks.com/random-interview", &[]).await?;
            if !matches!(url.host_str(), Some("fivebooks.com" | "www.fivebooks.com")) {
                return Err(AppError::Upstream("Unerwartete Weiterleitung.".into()));
            }
            Arc::new(parse_five_books(&String::from_utf8_lossy(&body), url.as_str()))
        }
    };
    if picks.is_empty() {
        return Err(AppError::Upstream("Die Quelle lieferte keine Bücher.".into()));
    }
    Ok(picks)
}

async fn cached(key: &str) -> Option<Arc<Vec<Pick>>> {
    let guard = cache().read().await;
    guard.get(key).filter(|(at, _)| at.elapsed() < CACHE_TTL).map(|(_, p)| p.clone())
}

async fn remember(key: String, picks: Vec<Pick>) -> Arc<Vec<Pick>> {
    let picks = Arc::new(picks);
    if !picks.is_empty() {
        let mut guard = cache().write().await;
        guard.retain(|_, (at, _)| at.elapsed() < CACHE_TTL);
        if guard.len() < CACHE_MAX_LISTS {
            guard.insert(key, (Instant::now(), picks.clone()));
        }
    }
    picks
}

async fn npr_year(state: &AppState, year: i32) -> AppResult<Arc<Vec<Pick>>> {
    let key = format!("npr-{year}");
    if let Some(hit) = cached(&key).await {
        return Ok(hit);
    }
    let (_, body) = get_limited(state, &format!("https://apps.npr.org/best-books/{year}.json"), &[]).await?;
    let json: Value = serde_json::from_slice(&body).map_err(|e| AppError::Upstream(e.to_string()))?;
    Ok(remember(key, parse_npr(&json, year)).await)
}

async fn award_winners(state: &AppState, qid: &str, label: &str) -> AppResult<Arc<Vec<Pick>>> {
    if let Some(hit) = cached(qid).await {
        return Ok(hit);
    }
    // Preise hängen in Wikidata entweder am Buch oder an der Person (dann mit "für das Werk", P1686).
    let sparql = format!(
        r#"SELECT ?w ?wLabel ?xLabel ?year WHERE {{
          {{ ?w p:P166 ?s . ?s ps:P166 wd:{qid} . ?w wdt:P50 ?x }}
          UNION {{ ?x p:P166 ?s . ?s ps:P166 wd:{qid} ; pq:P1686 ?w }}
          OPTIONAL {{ ?s pq:P585 ?d . BIND(YEAR(?d) AS ?year) }}
          SERVICE wikibase:label {{ bd:serviceParam wikibase:language "de,en,mul,fr,it" }}
        }} LIMIT 400"#
    );
    let (_, body) = get_limited(
        state,
        "https://query.wikidata.org/sparql",
        &[("query", sparql.as_str()), ("format", "json")],
    )
    .await?;
    let json: Value = serde_json::from_slice(&body).map_err(|e| AppError::Upstream(e.to_string()))?;
    Ok(remember(qid.to_string(), parse_awards(&json, label)).await)
}

async fn get_limited(state: &AppState, url: &str, query: &[(&str, &str)]) -> AppResult<(reqwest::Url, Vec<u8>)> {
    let mut resp = state.http.get(url).query(query).timeout(FETCH_TIMEOUT).send().await?.error_for_status()?;
    let final_url = resp.url().clone();
    let mut body = Vec::new();
    while let Some(chunk) = resp.chunk().await? {
        if body.len() + chunk.len() > MAX_BODY {
            return Err(AppError::Upstream("Die Antwort der Quelle ist zu groß.".into()));
        }
        body.extend_from_slice(&chunk);
    }
    Ok((final_url, body))
}

/// Ergänzt Cover, Jahr und ISBN über OpenLibrary. Ohne Treffer bleibt der Vorschlag wie gezogen.
async fn enrich(state: &AppState, src: Source, pick: Pick) -> SurpriseBook {
    let mut query = vec![
        ("title", pick.title.as_str()),
        ("limit", "1"),
        ("fields", "title,author_name,first_publish_year,cover_i,isbn"),
    ];
    if let Some(a) = pick.authors.first() {
        query.push(("author", a.as_str()));
    }
    let found = async {
        let resp = state
            .http
            .get("https://openlibrary.org/search.json")
            .query(&query)
            .timeout(Duration::from_secs(5))
            .send()
            .await
            .ok()?;
        let json: Value = resp.json().await.ok()?;
        json.get("docs")?.get(0).map(|d| parse_ol_discovery(d, String::new(), None))
    }
    .await;
    SurpriseBook {
        published_year: found.as_ref().and_then(|f| f.published_year),
        cover_url: found.as_ref().and_then(|f| f.cover_url.clone()),
        isbn13: found.and_then(|f| f.isbn13),
        title: pick.title,
        authors: pick.authors,
        reason: pick.reason,
        source: src.id(),
        source_label: src.label(),
        source_url: pick.url,
    }
}

// ─── PARSER ───

fn squash(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn element_text(el: ElementRef) -> String {
    squash(&el.text().collect::<Vec<_>>().join(" "))
}

/// "Air" von "Christian Kracht, translated by Daniel Bowles": nur die eigentlichen Autoren.
fn split_authors(raw: &str) -> Vec<String> {
    let raw = squash(raw);
    let lower = raw.to_ascii_lowercase();
    let cut = [", translated by", ", illustrated by", ", with ", ", edited by", " (translator"]
        .iter()
        .filter_map(|m| lower.find(m))
        .min()
        .unwrap_or(raw.len());
    raw[..cut]
        .replace(" and ", ",")
        .replace(" & ", ",")
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .take(4)
        .map(str::to_string)
        .collect()
}

fn parse_npr(json: &Value, year: i32) -> Vec<Pick> {
    let Some(rows) = json.as_array() else { return Vec::new() };
    rows.iter()
        .filter_map(|r| {
            let title = squash(r.get("title")?.as_str()?);
            if title.is_empty() {
                return None;
            }
            let id = r.get("id").map(|v| v.to_string().trim_matches('"').to_string()).unwrap_or_default();
            let url = if !id.is_empty() && id.bytes().all(|b| b.is_ascii_digit()) {
                format!("https://apps.npr.org/best-books/#year={year}&book={id}")
            } else {
                format!("https://apps.npr.org/best-books/#year={year}")
            };
            Some(Pick {
                title,
                authors: split_authors(r.get("author").and_then(Value::as_str).unwrap_or("")),
                reason: format!("Empfohlen von NPR im Jahrgang {year}"),
                url,
            })
        })
        .collect()
}

fn parse_awards(json: &Value, label: &str) -> Vec<Pick> {
    let Some(rows) = json.pointer("/results/bindings").and_then(Value::as_array) else { return Vec::new() };
    let is_qid = |s: &str| s.len() > 1 && s.starts_with('Q') && s[1..].bytes().all(|b| b.is_ascii_digit());
    let mut order: Vec<Pick> = Vec::new();
    let mut seen: HashMap<String, usize> = HashMap::new();
    for row in rows {
        let field = |k: &str| row.get(k).and_then(|v| v.get("value")).and_then(Value::as_str).map(str::trim);
        let (Some(work), Some(title)) = (field("w"), field("wLabel")) else { continue };
        let Some(qid) = work.rsplit('/').next().filter(|q| is_qid(q)) else { continue };
        if title.is_empty() || is_qid(title) {
            continue;
        }
        let idx = *seen.entry(qid.to_string()).or_insert_with(|| {
            let reason = match field("year") {
                Some(y) => format!("{label} {y}"),
                None => label.to_string(),
            };
            order.push(Pick {
                title: title.to_string(),
                authors: Vec::new(),
                reason,
                url: format!("https://www.wikidata.org/wiki/{qid}"),
            });
            order.len() - 1
        });
        if let Some(author) = field("xLabel").filter(|a| !a.is_empty() && !is_qid(a)) {
            let authors = &mut order[idx].authors;
            if !authors.iter().any(|a| a == author) && authors.len() < 4 {
                authors.push(author.to_string());
            }
        }
    }
    order
}

/// Die Empfehlungen stehen im Kopf des Interviews als verlinkte Überschrift "Titel by Autor".
fn parse_five_books(html: &str, page_url: &str) -> Vec<Pick> {
    let sel = |s: &str| Selector::parse(s).expect("gültiger Selektor");
    let doc = Html::parse_document(html);
    let topic = doc.select(&sel("h1")).next().map(element_text).unwrap_or_default();
    let reason = if topic.is_empty() { "Empfehlung von Five Books".to_string() } else { format!("Aus „{topic}“") };
    let mut seen = HashSet::new();
    doc.select(&sel(r#"a[href*="/book/"] h2"#))
        .filter_map(|h| {
            let text = element_text(h);
            let (title, author) = text.rsplit_once(" by ")?;
            let title = title.trim();
            if title.is_empty() || !seen.insert(title.to_string()) {
                return None;
            }
            Some(Pick {
                title: title.to_string(),
                authors: split_authors(author),
                reason: reason.clone(),
                url: page_url.to_string(),
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn npr_reads_title_author_and_link() {
        let picks = parse_npr(
            &json!([
                { "title": "Air", "author": "Christian Kracht, translated by Daniel Bowles", "id": 25 },
                { "title": " ", "author": "Niemand", "id": 1 },
                { "title": "A Pair of Aces", "author": "Marie Benedict and Victoria Christopher Murray", "id": "x" }
            ]),
            2026,
        );
        assert_eq!(picks.len(), 2);
        assert_eq!(picks[0].authors, vec!["Christian Kracht"]);
        assert_eq!(picks[0].url, "https://apps.npr.org/best-books/#year=2026&book=25");
        assert_eq!(picks[1].authors, vec!["Marie Benedict", "Victoria Christopher Murray"]);
        assert_eq!(picks[1].url, "https://apps.npr.org/best-books/#year=2026");
        assert!(parse_npr(&json!({}), 2026).is_empty());
    }

    #[test]
    fn awards_group_authors_and_skip_unlabelled_works() {
        let row = |w: &str, t: &str, a: &str| {
            json!({
                "w": { "value": format!("http://www.wikidata.org/entity/{w}") },
                "wLabel": { "value": t }, "xLabel": { "value": a }, "year": { "value": "2019" }
            })
        };
        let picks = parse_awards(
            &json!({ "results": { "bindings": [
                row("Q89189056", "Herkunft", "Saša Stanišić"),
                row("Q89189056", "Herkunft", "Saša Stanišić"),
                row("Q1", "Gemeinsam", "A"), row("Q1", "Gemeinsam", "B"),
                row("Q5", "Q5", "C")
            ] } }),
            "Deutscher Buchpreis",
        );
        assert_eq!(picks.len(), 2);
        assert_eq!(picks[0].authors, vec!["Saša Stanišić"]);
        assert_eq!(picks[0].reason, "Deutscher Buchpreis 2019");
        assert_eq!(picks[0].url, "https://www.wikidata.org/wiki/Q89189056");
        assert_eq!(picks[1].authors, vec!["A", "B"]);
    }

    #[test]
    fn five_books_reads_only_the_recommendations() {
        let html = r#"<h1>The best books on <b>The Art of Living</b></h1>
            <h2>Carpe Diem Regained <span>by Roman Krznaric</span></h2>
            <ul><li><a href="https://fivebooks.com/book/walden/buy"><span>Read</span></a>
            <a href="https://fivebooks.com/book/walden/buy"><p>1</p><h2>Walden<span>by Henry David Thoreau</span></h2></a></li>
            <li><a href="/book/down/buy"><h2>Down by the River
              by George Orwell</h2></a></li></ul>
            <a href="/category/x/"><h2>Other by Nobody</h2></a>"#;
        let picks = parse_five_books(html, "https://fivebooks.com/best-books/art-living-roman-krznaric/");
        assert_eq!(picks.len(), 2);
        assert_eq!((picks[0].title.as_str(), picks[0].authors[0].as_str()), ("Walden", "Henry David Thoreau"));
        assert_eq!((picks[1].title.as_str(), picks[1].authors[0].as_str()), ("Down by the River", "George Orwell"));
        assert_eq!(picks[0].reason, "Aus „The best books on The Art of Living“");
    }

    #[test]
    fn choose_skips_known_books() {
        let pick = |t: &str| Pick { title: t.into(), authors: vec![], reason: String::new(), url: String::new() };
        let known = HashSet::from([normalize_match_title("Walden")]);
        for _ in 0..20 {
            assert_eq!(choose(&[pick("Walden"), pick("Kruso")], &known).unwrap().title, "Kruso");
        }
        assert!(choose(&[pick("walden")], &known).is_none());
    }

    #[test]
    fn source_order_covers_all_or_exactly_one() {
        assert_eq!(source_order(None).unwrap().len(), 3);
        assert_eq!(source_order(Some("preise")).unwrap(), vec![Source::Awards]);
        assert!(source_order(Some("quatsch")).is_err());
    }
}
