//! Integrated RSS & Atom book-blog feed subscriptions and article stream.

use quick_xml::{events::Event, Reader};
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, SqlitePool};

use crate::{
    error::{AppError, AppResult},
    net::fetch_text_limited,
    state::AppState,
    util::{clean, new_id, now_iso, strip_html},
};

const MAX_FEED_BYTES: usize = 2 * 1024 * 1024;
const MAX_ITEMS_PER_FEED: usize = 35;

#[derive(Debug, Serialize, Clone)]
pub struct FeedPreset {
    pub title: &'static str,
    pub url: &'static str,
    pub site_url: &'static str,
    pub category: &'static str,
    pub description: &'static str,
}

pub const PRESET_FEEDS: &[FeedPreset] = &[
    FeedPreset {
        title: "Kaffeehaussitzer",
        url: "https://kaffeehaussitzer.de/feed/",
        site_url: "https://kaffeehaussitzer.de/",
        category: "Deutsch · Belletristik",
        description: "Anspruchsvolle Belletristik, internationale Literatur & Übersetzungen.",
    },
    FeedPreset {
        title: "Die Buchbloggerin",
        url: "https://www.diebuchbloggerin.de/feed/",
        site_url: "https://www.diebuchbloggerin.de/",
        category: "Deutsch · Geheimtipps",
        description: "Buchhändlerin mit Monatsrückblicken & Romantipps abseits der Bestseller.",
    },
    FeedPreset {
        title: "Aufgeblättert",
        url: "https://aufgeblaettert.de/feed/",
        site_url: "https://aufgeblaettert.de/",
        category: "Deutsch · Literatur & Sachbuch",
        description: "Zeitgenössische Romane und ausgewählte Sachbücher.",
    },
    FeedPreset {
        title: "Buchleserin",
        url: "https://www.buchleserin.de/feed/",
        site_url: "https://www.buchleserin.de/",
        category: "Deutsch · Querbeet",
        description: "Unabhängige, nicht-kommerzielle Buchtipps über viele Genres.",
    },
    FeedPreset {
        title: "Bücherkaffee",
        url: "https://buecherkaffee.de/feed/",
        site_url: "https://buecherkaffee.de/",
        category: "Deutsch · Rezensionen",
        description: "Ausführliche Buchbesprechungen, Interviews & Leselisten.",
    },
    FeedPreset {
        title: "Five Books",
        url: "https://fivebooks.com/feed/",
        site_url: "https://fivebooks.com/",
        category: "Englisch · Kuratiert",
        description: "Experten empfehlen die jeweils 5 besten Bücher zu einem Thema.",
    },
    FeedPreset {
        title: "Reactor Magazine",
        url: "https://reactormag.com/feed/",
        site_url: "https://reactormag.com/",
        category: "Englisch · Sci-Fi & Fantasy",
        description: "Empfehlungslisten & Rezensionen für Science-Fiction und Fantasy.",
    },
    FeedPreset {
        title: "BookTok Trends (DE)",
        url: "https://news.google.com/rss/search?q=BookTok+B%C3%BCcher+OR+BookTok+Bestseller&hl=de&gl=DE&ceid=DE:de",
        site_url: "https://news.google.com/search?q=BookTok%20B%C3%BCcher&hl=de&gl=DE",
        category: "BookTok · Deutsch",
        description: "Aktuelle deutschsprachige BookTok-Trends, Bestsellerlisten & virale Buchempfehlungen.",
    },
    FeedPreset {
        title: "Book Riot · BookTok",
        url: "https://bookriot.com/tag/booktok/feed/",
        site_url: "https://bookriot.com/tag/booktok/",
        category: "BookTok · Englisch",
        description: "Kuratierte BookTok-Leselisten, Romantasy, Thriller & Hype-Checks.",
    },
    FeedPreset {
        title: "Reddit r/BookTok (Top)",
        url: "https://www.reddit.com/r/booktok/top/.rss?t=week",
        site_url: "https://www.reddit.com/r/booktok/",
        category: "BookTok · Community",
        description: "Die meistdiskutierten BookTok-Empfehlungen der Woche aus der Community.",
    },
    FeedPreset {
        title: "Reddit r/booksuggestions",
        url: "https://www.reddit.com/r/booksuggestions/top/.rss?t=week",
        site_url: "https://www.reddit.com/r/booksuggestions/",
        category: "BookTok · Community",
        description: "Wöchentliche Top-Buchempfehlungen nach Tropes, Stimmung und Genre.",
    },
    FeedPreset {
        title: "Book Riot",
        url: "https://bookriot.com/feed/",
        site_url: "https://bookriot.com/",
        category: "Englisch · Genres",
        description: "Kuratierte Leselisten und Buch-Empfehlungen nach Genres.",
    },
];

#[derive(Debug, Serialize, FromRow, Clone)]
pub struct RssFeed {
    pub id: String,
    pub title: String,
    pub url: String,
    pub site_url: Option<String>,
    pub category: Option<String>,
    pub last_fetched_at: Option<String>,
    pub last_error: Option<String>,
    pub item_count: i64,
    pub created_at: String,
}

#[derive(Debug, Serialize, FromRow, Clone)]
pub struct RssItem {
    pub id: String,
    pub feed_id: String,
    pub feed_title: String,
    pub feed_category: Option<String>,
    pub title: String,
    pub link: String,
    pub summary: Option<String>,
    pub published_at: Option<String>,
    pub book_hint: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Deserialize)]
pub struct FeedInput {
    pub url: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub site_url: Option<String>,
    #[serde(default)]
    pub category: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct FeedsBundle {
    pub feeds: Vec<RssFeed>,
    pub items: Vec<RssItem>,
    pub presets: &'static [FeedPreset],
}

#[derive(Debug, Serialize)]
pub struct RefreshReport {
    pub refreshed: usize,
    pub new_items: usize,
    pub errors: Vec<String>,
}

pub async fn list_bundle(
    db: &SqlitePool,
    user_id: i64,
    feed_id: Option<&str>,
    limit: i64,
) -> AppResult<FeedsBundle> {
    let feeds = sqlx::query_as::<_, RssFeed>(
        r#"
        SELECT f.id, f.title, f.url, f.site_url, f.category,
               f.last_fetched_at, f.last_error, f.created_at,
               (SELECT COUNT(*) FROM rss_items i WHERE i.feed_id = f.id) AS item_count
        FROM rss_feeds f
        WHERE f.user_id = ?
        ORDER BY f.title COLLATE NOCASE
        "#,
    )
    .bind(user_id)
    .fetch_all(db)
    .await?;

    let items = sqlx::query_as::<_, RssItem>(
        r#"
        SELECT i.id, i.feed_id, f.title AS feed_title, f.category AS feed_category,
               i.title, i.link, i.summary, i.published_at, i.book_hint, i.created_at
        FROM rss_items i
        JOIN rss_feeds f ON f.id = i.feed_id
        WHERE f.user_id = ?
          AND (? IS NULL OR i.feed_id = ?)
        ORDER BY COALESCE(i.published_at, i.created_at) DESC, i.created_at DESC
        LIMIT ?
        "#,
    )
    .bind(user_id)
    .bind(feed_id)
    .bind(feed_id)
    .bind(limit.clamp(1, 200))
    .fetch_all(db)
    .await?;

    Ok(FeedsBundle {
        feeds,
        items,
        presets: PRESET_FEEDS,
    })
}

pub async fn add_feed(state: &AppState, user_id: i64, input: FeedInput) -> AppResult<RssFeed> {
    let url = crate::net::guard_public_url(state, &input.url).await?.to_string();
    let fallback_title = clean(input.title).unwrap_or_else(|| {
        url::Url::parse(&url)
            .ok()
            .and_then(|u| u.host_str().map(str::to_string))
            .unwrap_or_else(|| "RSS-Feed".into())
    });
    let site_url = clean(input.site_url);
    let category = clean(input.category);

    // Check if already subscribed.
    if let Some(existing_id) = sqlx::query_scalar::<_, String>(
        "SELECT id FROM rss_feeds WHERE user_id = ? AND url = ?",
    )
    .bind(user_id)
    .bind(&url)
    .fetch_optional(&state.db)
    .await?
    {
        let _ = refresh_single_feed(state, user_id, &existing_id).await;
        return get_feed(&state.db, user_id, &existing_id).await;
    }

    let id = new_id();
    let now = now_iso();
    sqlx::query(
        "INSERT INTO rss_feeds (id, user_id, title, url, site_url, category, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(user_id)
    .bind(&fallback_title)
    .bind(&url)
    .bind(&site_url)
    .bind(&category)
    .bind(&now)
    .execute(&state.db)
    .await?;

    // Best-effort immediate fetch so user sees articles right away.
    let _ = refresh_single_feed(state, user_id, &id).await;
    get_feed(&state.db, user_id, &id).await
}

pub async fn delete_feed(db: &SqlitePool, user_id: i64, feed_id: &str) -> AppResult<()> {
    let res = sqlx::query("DELETE FROM rss_feeds WHERE id = ? AND user_id = ?")
        .bind(feed_id)
        .bind(user_id)
        .execute(db)
        .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    Ok(())
}

async fn get_feed(db: &SqlitePool, user_id: i64, feed_id: &str) -> AppResult<RssFeed> {
    sqlx::query_as::<_, RssFeed>(
        r#"
        SELECT f.id, f.title, f.url, f.site_url, f.category,
               f.last_fetched_at, f.last_error, f.created_at,
               (SELECT COUNT(*) FROM rss_items i WHERE i.feed_id = f.id) AS item_count
        FROM rss_feeds f
        WHERE f.user_id = ? AND f.id = ?
        "#,
    )
    .bind(user_id)
    .bind(feed_id)
    .fetch_optional(db)
    .await?
    .ok_or(AppError::NotFound)
}

pub async fn refresh_all_feeds(state: &AppState, user_id: i64) -> AppResult<RefreshReport> {
    let feed_ids: Vec<String> = sqlx::query_scalar(
        "SELECT id FROM rss_feeds WHERE user_id = ? ORDER BY title COLLATE NOCASE",
    )
    .bind(user_id)
    .fetch_all(&state.db)
    .await?;

    let mut refreshed = 0usize;
    let mut new_items = 0usize;
    let mut errors = Vec::new();

    for fid in feed_ids {
        match refresh_single_feed(state, user_id, &fid).await {
            Ok(added) => {
                refreshed += 1;
                new_items += added;
            }
            Err(err) => {
                errors.push(err.to_string());
            }
        }
    }

    Ok(RefreshReport {
        refreshed,
        new_items,
        errors,
    })
}

pub async fn refresh_single_feed(state: &AppState, user_id: i64, feed_id: &str) -> AppResult<usize> {
    let (url, current_title): (String, String) = sqlx::query_as(
        "SELECT url, title FROM rss_feeds WHERE id = ? AND user_id = ?",
    )
    .bind(feed_id)
    .bind(user_id)
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;

    let now = now_iso();
    let xml = match fetch_text_limited(state, &url, MAX_FEED_BYTES).await {
        Ok(text) => text,
        Err(err) => {
            let msg = err.to_string();
            tracing::warn!(feed_id, %url, error = %msg, "rss feed fetch failed");
            let _ = sqlx::query("UPDATE rss_feeds SET last_fetched_at = ?, last_error = ? WHERE id = ?")
                .bind(&now)
                .bind(&msg)
                .bind(feed_id)
                .execute(&state.db)
                .await;
            return Err(err);
        }
    };

    let parsed = parse_feed_xml(&xml);
    tracing::info!(feed_id, %url, items = parsed.items.len(), "rss feed fetched");
    let next_title = if current_title.contains('.') || current_title == "RSS-Feed" {
        parsed.title.clone().unwrap_or(current_title)
    } else {
        current_title
    };

    sqlx::query(
        "UPDATE rss_feeds SET title = ?, site_url = COALESCE(site_url, ?), last_fetched_at = ?, last_error = NULL WHERE id = ?",
    )
    .bind(&next_title)
    .bind(&parsed.site_url)
    .bind(&now)
    .bind(feed_id)
    .execute(&state.db)
    .await?;

    let mut inserted = 0usize;
    for entry in parsed.items.into_iter().take(MAX_ITEMS_PER_FEED) {
        let id = new_id();
        let res = sqlx::query(
            "INSERT OR IGNORE INTO rss_items (id, feed_id, guid, title, link, summary, published_at, book_hint, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(&id)
        .bind(feed_id)
        .bind(&entry.guid)
        .bind(&entry.title)
        .bind(&entry.link)
        .bind(&entry.summary)
        .bind(&entry.published_at)
        .bind(&entry.book_hint)
        .bind(&now)
        .execute(&state.db)
        .await?;
        if res.rows_affected() > 0 {
            inserted += 1;
        }
    }

    // Keep DB compact: retain at most 60 newest items per feed.
    let _ = sqlx::query(
        "DELETE FROM rss_items WHERE feed_id = ? AND id NOT IN (
            SELECT id FROM rss_items WHERE feed_id = ? ORDER BY COALESCE(published_at, created_at) DESC, created_at DESC LIMIT 60
        )",
    )
    .bind(feed_id)
    .bind(feed_id)
    .execute(&state.db)
    .await;

    Ok(inserted)
}

#[derive(Debug, Default)]
pub struct ParsedFeed {
    pub title: Option<String>,
    pub site_url: Option<String>,
    pub items: Vec<ParsedFeedItem>,
}

#[derive(Debug, Clone)]
pub struct ParsedFeedItem {
    pub guid: String,
    pub title: String,
    pub link: String,
    pub summary: Option<String>,
    pub published_at: Option<String>,
    pub book_hint: Option<String>,
}

/// Parses RSS 2.0 and Atom feeds into normalized entries.
pub fn parse_feed_xml(xml: &str) -> ParsedFeed {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().trim_text(true);
    let mut buf = Vec::new();

    let mut feed = ParsedFeed::default();
    let mut in_item = false;
    let mut cur_tag = String::new();
    let mut cur_title = String::new();
    let mut cur_link = String::new();
    let mut cur_guid = String::new();
    let mut cur_desc = String::new();
    let mut cur_date = String::new();

    let flush_item = |feed: &mut ParsedFeed,
                      title: &mut String,
                      link: &mut String,
                      guid: &mut String,
                      desc: &mut String,
                      date: &mut String| {
        let t = strip_html(title).trim().to_string();
        let l = link.trim().to_string();
        if !t.is_empty() && !l.is_empty() {
            let g = if guid.trim().is_empty() { l.clone() } else { guid.trim().to_string() };
            let raw_sum = strip_html(desc);
            let summary = if raw_sum.is_empty() {
                None
            } else {
                Some(truncate_chars(&raw_sum, 320))
            };
            let published_at = normalize_feed_date(date);
            let book_hint = extract_book_hint(&t, summary.as_deref().unwrap_or(""));
            feed.items.push(ParsedFeedItem {
                guid: g,
                title: t,
                link: l,
                summary,
                published_at,
                book_hint,
            });
        }
        title.clear();
        link.clear();
        guid.clear();
        desc.clear();
        date.clear();
    };

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(ref e)) => {
                let name = local_name(e.name().as_ref());
                if name == "item" || name == "entry" {
                    in_item = true;
                    cur_title.clear();
                    cur_link.clear();
                    cur_guid.clear();
                    cur_desc.clear();
                    cur_date.clear();
                } else if name == "link" {
                    if let Some(href) = attr_value(e, "href") {
                        if in_item {
                            if cur_link.is_empty() {
                                cur_link = href;
                            }
                        } else if feed.site_url.is_none() {
                            feed.site_url = Some(href);
                        }
                    }
                }
                cur_tag = name;
            }
            Ok(Event::Empty(ref e)) => {
                let name = local_name(e.name().as_ref());
                if name == "link" {
                    if let Some(href) = attr_value(e, "href") {
                        let rel = attr_value(e, "rel").unwrap_or_else(|| "alternate".into());
                        if rel == "alternate" || rel.is_empty() {
                            if in_item {
                                if cur_link.is_empty() {
                                    cur_link = href;
                                }
                            } else if feed.site_url.is_none() {
                                feed.site_url = Some(href);
                            }
                        }
                    }
                }
            }
            Ok(Event::Text(ref e)) => {
                let txt = e.unescape().map(|c| c.into_owned()).unwrap_or_default();
                if txt.is_empty() {
                    buf.clear();
                    continue;
                }
                if in_item {
                    match cur_tag.as_str() {
                        "title" => cur_title.push_str(&txt),
                        "link" if cur_link.is_empty() => cur_link.push_str(&txt),
                        "guid" | "id" => cur_guid.push_str(&txt),
                        "description" | "summary" | "content" | "encoded" => {
                            if cur_desc.len() < 4000 {
                                cur_desc.push_str(&txt);
                            }
                        }
                        "pubdate" | "published" | "updated" | "date" => {
                            if cur_date.is_empty() {
                                cur_date.push_str(&txt);
                            }
                        }
                        _ => {}
                    }
                } else {
                    match cur_tag.as_str() {
                        "title" if feed.title.is_none() => {
                            let clean_t = strip_html(&txt);
                            if !clean_t.is_empty() {
                                feed.title = Some(clean_t);
                            }
                        }
                        "link" if feed.site_url.is_none() && txt.starts_with("http") => {
                            feed.site_url = Some(txt.trim().to_string());
                        }
                        _ => {}
                    }
                }
            }
            Ok(Event::CData(ref e)) => {
                let txt = String::from_utf8_lossy(e.as_ref()).into_owned();
                if in_item {
                    match cur_tag.as_str() {
                        "title" => cur_title.push_str(&txt),
                        "description" | "summary" | "content" | "encoded" => {
                            if cur_desc.len() < 4000 {
                                cur_desc.push_str(&txt);
                            }
                        }
                        _ => {}
                    }
                } else if cur_tag == "title" && feed.title.is_none() {
                    let clean_t = strip_html(&txt);
                    if !clean_t.is_empty() {
                        feed.title = Some(clean_t);
                    }
                }
            }
            Ok(Event::End(ref e)) => {
                let name = local_name(e.name().as_ref());
                if name == "item" || name == "entry" {
                    flush_item(
                        &mut feed,
                        &mut cur_title,
                        &mut cur_link,
                        &mut cur_guid,
                        &mut cur_desc,
                        &mut cur_date,
                    );
                    in_item = false;
                }
                cur_tag.clear();
            }
            Ok(Event::Eof) => break,
            Err(_) => break,
            _ => {}
        }
        buf.clear();
    }

    feed
}

fn local_name(raw: &[u8]) -> String {
    let s = String::from_utf8_lossy(raw);
    s.rsplit(':').next().unwrap_or(&s).to_ascii_lowercase()
}

fn attr_value(e: &quick_xml::events::BytesStart<'_>, key: &str) -> Option<String> {
    for attr in e.attributes().flatten() {
        if local_name(attr.key.as_ref()) == key {
            if let Ok(v) = attr.unescape_value() {
                return Some(v.into_owned());
            }
        }
    }
    None
}

fn truncate_chars(s: &str, max_chars: usize) -> String {
    let mut out: String = s.chars().take(max_chars).collect();
    if s.chars().count() > max_chars {
        if let Some(pos) = out.rfind(' ') {
            out.truncate(pos);
        }
        out.push_str(" …");
    }
    out
}

fn normalize_feed_date(raw: &str) -> Option<String> {
    let s = raw.trim();
    if s.is_empty() {
        return None;
    }
    if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(s) {
        return Some(dt.with_timezone(&chrono::Utc).format("%Y-%m-%dT%H:%M:%SZ").to_string());
    }
    if let Ok(dt) = chrono::DateTime::parse_from_rfc2822(s) {
        return Some(dt.with_timezone(&chrono::Utc).format("%Y-%m-%dT%H:%M:%SZ").to_string());
    }
    // Tolerant fallback when RSS generator emits an incorrect weekday prefix ("Tue, 01 Apr 2026 10:00:00 +0000").
    if let Some((_, rest)) = s.split_once(',') {
        let trimmed = rest.trim();
        for fmt in ["%d %b %Y %H:%M:%S %z", "%d %b %Y %H:%M %z"] {
            if let Ok(dt) = chrono::DateTime::parse_from_str(trimmed, fmt) {
                return Some(dt.with_timezone(&chrono::Utc).format("%Y-%m-%dT%H:%M:%SZ").to_string());
            }
        }
        let no_tz: String = trimmed.split_whitespace().take(4).collect::<Vec<_>>().join(" ");
        if let Ok(ndt) = chrono::NaiveDateTime::parse_from_str(&no_tz, "%d %b %Y %H:%M:%S") {
            return Some(ndt.format("%Y-%m-%dT%H:%M:%SZ").to_string());
        }
    }
    // Fallback for plain YYYY-MM-DD prefix.
    if s.len() >= 10 && s.as_bytes()[4] == b'-' && s.as_bytes()[7] == b'-' {
        return Some(format!("{}T12:00:00Z", &s[..10]));
    }
    None
}

/// Extracts a concise book query hint (ISBN, quoted title, or cleaned headline) for 1-click wishlist lookup.
pub fn extract_book_hint(title: &str, summary: &str) -> Option<String> {
    // 1. Check for an ISBN-13 in title or summary.
    for src in [title, summary] {
        for tok in src.split(|c: char| !c.is_ascii_digit() && c != '-') {
            let digits: String = tok.chars().filter(|c| c.is_ascii_digit()).collect();
            if digits.len() == 13 && (digits.starts_with("978") || digits.starts_with("979")) {
                return Some(digits);
            }
        }
    }
    // 2. Quoted title like „Der Zauberberg“, »Dune«, "Project Hail Mary".
    for (open, close) in [('„', '“'), ('»', '«'), ('"', '"'), ('“', '”')] {
        if let Some(a) = title.find(open) {
            let rest = &title[a + open.len_utf8()..];
            if let Some(b) = rest.find(close) {
                let candidate = rest[..b].trim();
                if candidate.chars().count() >= 2 && candidate.chars().count() <= 100 {
                    return Some(candidate.to_string());
                }
            }
        }
    }
    // 3. Strip common review prefixes ("Rezension:", "Buchtipp:", "Review:").
    let mut cleaned = title.trim();
    for prefix in ["Rezension:", "Buchtipp:", "Buchvorstellung:", "Review:", "Tipp:", "Neu:"] {
        if let Some(rest) = cleaned.strip_prefix(prefix) {
            cleaned = rest.trim();
        }
    }
    if cleaned.is_empty() {
        None
    } else {
        Some(cleaned.chars().take(100).collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_rss_and_atom_and_extracts_book_hint() {
        let rss = r#"<?xml version="1.0" encoding="UTF-8"?>
        <rss version="2.0"><channel>
          <title>Test Buchblog</title>
          <link>https://example.org/</link>
          <item>
            <title>Rezension: „Die Vermessung der Welt“ von Daniel Kehlmann</title>
            <link>https://example.org/post-1</link>
            <guid>post-1</guid>
            <pubDate>Tue, 01 Apr 2026 10:00:00 +0000</pubDate>
            <description><![CDATA[<p>Großartiger Roman über Humboldt und Gauß.</p>]]></description>
          </item>
        </channel></rss>"#;
        let parsed = parse_feed_xml(rss);
        assert_eq!(parsed.title.as_deref(), Some("Test Buchblog"));
        assert_eq!(parsed.items.len(), 1);
        assert_eq!(parsed.items[0].book_hint.as_deref(), Some("Die Vermessung der Welt"));
        assert_eq!(parsed.items[0].published_at.as_deref(), Some("2026-04-01T10:00:00Z"));
    }
}
