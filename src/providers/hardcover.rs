//! Hardcover.app GraphQL API provider (inspired by Tome & Shelfmark).
//! Enabled automatically when HARDCOVER_API_KEY is configured in the environment.

use serde::Deserialize;
use serde_json::json;

use super::{MetadataCandidate, MetadataQuery};
use crate::{
    error::AppResult,
    state::AppState,
    util::{clean, normalize_isbn, split_subjects, strip_html},
};

#[derive(Deserialize)]
struct GqlResponse {
    data: Option<GqlData>,
}

#[derive(Deserialize)]
struct GqlData {
    #[serde(default)]
    books: Vec<HcBook>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct HcBook {
    title: Option<String>,
    subtitle: Option<String>,
    pages: Option<i64>,
    release_date: Option<String>,
    description: Option<String>,
    image: Option<HcImage>,
    contributions: Vec<HcContribution>,
    editions: Vec<HcEdition>,
    cached_tags: Option<serde_json::Value>,
}

#[derive(Deserialize)]
struct HcImage {
    url: Option<String>,
}

#[derive(Deserialize)]
struct HcContribution {
    author: Option<HcAuthor>,
}

#[derive(Deserialize)]
struct HcAuthor {
    name: Option<String>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct HcEdition {
    isbn_13: Option<String>,
    isbn_10: Option<String>,
    pages: Option<i64>,
}

pub async fn search(state: &AppState, query: &MetadataQuery) -> AppResult<Vec<MetadataCandidate>> {
    let Some(raw_key) = state.config.hardcover_api_key.as_deref() else {
        return Ok(Vec::new());
    };
    let auth = if raw_key.to_ascii_lowercase().starts_with("bearer ") {
        raw_key.to_string()
    } else {
        format!("Bearer {raw_key}")
    };

    let (gql, vars) = if let Some(isbn) = clean(query.isbn.clone()) {
        let i13 = normalize_isbn(&isbn).map(|(x, _)| x).unwrap_or(isbn);
        (
            r#"query BookByIsbn($isbn: String!) {
              books(where: { editions: { isbn_13: { _eq: $isbn } } }, limit: 6) {
                title subtitle pages release_date description
                image { url }
                contributions { author { name } }
                editions(limit: 3) { isbn_13 isbn_10 pages }
                cached_tags
              }
            }"#,
            json!({ "isbn": i13 }),
        )
    } else {
        let term = clean(query.title.clone())
            .or_else(|| clean(query.q.clone()))
            .unwrap_or_default();
        if term.is_empty() {
            return Ok(Vec::new());
        }
        (
            r#"query BooksByTitle($pattern: String!) {
              books(where: { title: { _ilike: $pattern } }, order_by: { users_count: desc }, limit: 8) {
                title subtitle pages release_date description
                image { url }
                contributions { author { name } }
                editions(limit: 3) { isbn_13 isbn_10 pages }
                cached_tags
              }
            }"#,
            json!({ "pattern": format!("%{term}%") }),
        )
    };

    let resp = state
        .http
        .post("https://api.hardcover.app/v1/graphql")
        .header("Authorization", auth)
        .json(&json!({ "query": gql, "variables": vars }))
        .send()
        .await?
        .error_for_status()?
        .json::<GqlResponse>()
        .await?;

    let books = resp.data.map(|d| d.books).unwrap_or_default();
    let mut out = Vec::new();
    for b in books {
        let Some(title) = clean(b.title) else { continue };
        let authors: Vec<String> = b
            .contributions
            .into_iter()
            .filter_map(|c| c.author.and_then(|a| clean(a.name)))
            .collect();
        let mut isbn13 = None;
        let mut isbn10 = None;
        let mut ed_pages = None;
        for ed in b.editions {
            if isbn13.is_none() {
                isbn13 = ed.isbn_13.as_deref().and_then(normalize_isbn).map(|(x, _)| x);
            }
            if isbn10.is_none() {
                isbn10 = clean(ed.isbn_10);
            }
            if ed_pages.is_none() {
                ed_pages = ed.pages.filter(|&p| p > 0);
            }
        }

        let raw_genres = extract_hardcover_genres(b.cached_tags.as_ref());
        out.push(MetadataCandidate {
            source: "Hardcover".into(),
            title,
            subtitle: clean(b.subtitle),
            authors,
            isbn13,
            isbn10,
            publisher: None,
            published_date: clean(b.release_date),
            language: None,
            description: clean(b.description).map(|d| strip_html(&d)),
            page_count: b.pages.filter(|&p| p > 0).or(ed_pages),
            genres: split_subjects(&raw_genres),
            cover_url: b.image.and_then(|i| clean(i.url)),
            existing_book_id: None,
        });
    }
    Ok(out)
}

fn extract_hardcover_genres(val: Option<&serde_json::Value>) -> Vec<String> {
    let mut out = Vec::new();
    if let Some(arr) = val.and_then(|v| v.get("Genre")).and_then(|g| g.as_array()) {
        for item in arr {
            if let Some(tag) = item.get("tag").and_then(|t| t.as_str()) {
                out.push(tag.to_string());
            }
        }
    }
    out
}
