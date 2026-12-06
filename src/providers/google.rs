//! Refined Google Books API v1 client.

use serde::Deserialize;

use super::{MetadataCandidate, MetadataQuery};
use crate::{
    error::{AppError, AppResult},
    state::AppState,
    util::{clean, normalize_isbn, split_subjects, strip_html},
};

#[derive(Deserialize)]
struct VolumesResponse {
    #[serde(default)]
    items: Vec<Volume>,
}

#[derive(Deserialize)]
struct Volume {
    #[serde(rename = "volumeInfo")]
    info: VolumeInfo,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct VolumeInfo {
    title: Option<String>,
    subtitle: Option<String>,
    authors: Vec<String>,
    publisher: Option<String>,
    published_date: Option<String>,
    description: Option<String>,
    page_count: Option<i64>,
    categories: Vec<String>,
    language: Option<String>,
    industry_identifiers: Vec<IndustryId>,
    image_links: Option<ImageLinks>,
}

#[derive(Deserialize)]
struct IndustryId {
    #[serde(rename = "type")]
    kind: String,
    identifier: String,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct ImageLinks {
    extra_large: Option<String>,
    large: Option<String>,
    medium: Option<String>,
    thumbnail: Option<String>,
    small_thumbnail: Option<String>,
}

fn build_query(q: &MetadataQuery) -> Option<String> {
    let mut parts: Vec<String> = Vec::new();
    if let Some(isbn) = clean(q.isbn.clone()) {
        let digits: String = isbn.chars().filter(|c| c.is_ascii_alphanumeric()).collect();
        if !digits.is_empty() {
            parts.push(format!("isbn:{digits}"));
        }
    }
    if let Some(title) = clean(q.title.clone()) {
        parts.push(format!("intitle:\"{}\"", title.replace('"', "")));
    }
    if let Some(author) = clean(q.author.clone()) {
        parts.push(format!("inauthor:\"{}\"", author.replace('"', "")));
    }
    if let Some(subject) = clean(q.subject.clone()) {
        parts.push(format!("subject:\"{}\"", subject.replace('"', "")));
    }
    if let Some(free) = clean(q.q.clone()) {
        parts.push(free);
    }
    if parts.is_empty() { None } else { Some(parts.join("+")) }
}

fn upgrade_cover(links: &ImageLinks) -> Option<String> {
    let raw = links
        .extra_large
        .as_ref()
        .or(links.large.as_ref())
        .or(links.medium.as_ref())
        .or(links.thumbnail.as_ref())
        .or(links.small_thumbnail.as_ref())?;
    let https = raw.replace("http://", "https://").replace("&edge=curl", "");
    // Request a sharper resolution than Google's default zoom=1 thumbnail.
    let upgraded = if https.contains("zoom=1") {
        format!("{}&fife=w800", https.replace("zoom=1", "zoom=0"))
    } else if !https.contains("fife=") {
        format!("{https}&fife=w800")
    } else {
        https
    };
    Some(upgraded)
}

pub async fn search(state: &AppState, query: &MetadataQuery) -> AppResult<Vec<MetadataCandidate>> {
    let Some(q_str) = build_query(query) else {
        return Err(AppError::bad("Bitte einen Suchbegriff, Titel, Autor oder eine ISBN angeben."));
    };

    let mut params: Vec<(&str, String)> = vec![
        ("q", q_str),
        ("maxResults", "12".into()),
        ("printType", "books".into()),
    ];
    if let Some(lang) = clean(query.lang.clone()) {
        if lang.len() == 2 {
            params.push(("langRestrict", lang.to_ascii_lowercase()));
        }
    }
    if let Some(key) = &state.config.google_api_key {
        params.push(("key", key.clone()));
    }

    let resp = state
        .http
        .get("https://www.googleapis.com/books/v1/volumes")
        .query(&params)
        .send()
        .await?
        .error_for_status()?
        .json::<VolumesResponse>()
        .await?;

    let mut out = Vec::new();
    for v in resp.items {
        let info = v.info;
        let Some(title) = clean(info.title) else { continue };
        let mut isbn13: Option<String> = None;
        let mut isbn10: Option<String> = None;
        for id in &info.industry_identifiers {
            match id.kind.as_str() {
                "ISBN_13" => {
                    if let Some((i13, _)) = normalize_isbn(&id.identifier) {
                        isbn13 = Some(i13);
                    }
                }
                "ISBN_10" => {
                    if let Some((i13, i10)) = normalize_isbn(&id.identifier) {
                        isbn10 = i10;
                        if isbn13.is_none() {
                            isbn13 = Some(i13);
                        }
                    }
                }
                _ => {}
            }
        }
        out.push(MetadataCandidate {
            source: "Google Books".into(),
            title,
            subtitle: clean(info.subtitle),
            authors: info.authors,
            isbn13,
            isbn10,
            publisher: clean(info.publisher),
            published_date: clean(info.published_date),
            language: clean(info.language).map(|l| l.to_ascii_lowercase()),
            description: clean(info.description).map(|d| strip_html(&d)),
            page_count: info.page_count.filter(|&p| p > 0),
            genres: split_subjects(&info.categories),
            cover_url: info.image_links.as_ref().and_then(upgrade_cover),
            existing_book_id: None,
        });
    }
    Ok(out)
}
