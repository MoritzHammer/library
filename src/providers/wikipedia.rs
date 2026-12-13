//! Wikipedia REST API client (inspired by Jelu's automatic author bio import).
//! Queries German Wikipedia first, falling back to English Wikipedia.

use serde::{Deserialize, Serialize};

use crate::{
    books::{self, BookSummary},
    error::AppResult,
    state::AppState,
    util::{clean, encode_rfc5987},
};

#[derive(Deserialize)]
struct WikiSummary {
    #[serde(rename = "type")]
    kind: Option<String>,
    title: Option<String>,
    description: Option<String>,
    extract: Option<String>,
    thumbnail: Option<WikiThumb>,
    content_urls: Option<WikiUrls>,
}

#[derive(Deserialize)]
struct WikiThumb {
    source: Option<String>,
}

#[derive(Deserialize)]
struct WikiUrls {
    desktop: Option<WikiPageUrl>,
}

#[derive(Deserialize)]
struct WikiPageUrl {
    page: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct AuthorInfo {
    pub name: String,
    pub description: Option<String>,
    pub bio: Option<String>,
    pub image_url: Option<String>,
    pub wikipedia_url: Option<String>,
    pub wikipedia_lang: Option<String>,
    pub books: Vec<BookSummary>,
}

async fn fetch_wiki(state: &AppState, lang: &str, name: &str) -> Option<WikiSummary> {
    let slug = encode_rfc5987(&name.trim().replace(' ', "_"));
    let url = format!("https://{lang}.wikipedia.org/api/rest_v1/page/summary/{slug}");
    let resp = state
        .http
        .get(url)
        .header("Accept", "application/json")
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let summary = resp.json::<WikiSummary>().await.ok()?;
    // Skip disambiguation pages so we fall back or stay clean.
    if summary.kind.as_deref() == Some("disambiguation") {
        return None;
    }
    Some(summary)
}

pub async fn author_info(state: &AppState, user_id: i64, author_name: &str) -> AppResult<AuthorInfo> {
    let trimmed = author_name.trim();
    let all_books = books::list_own(&state.db, user_id).await?;
    let matching: Vec<BookSummary> = all_books
        .into_iter()
        .filter(|b| b.authors.iter().any(|a| a.eq_ignore_ascii_case(trimmed)))
        .collect();

    let (wiki_lang, summary) = if let Some(de) = fetch_wiki(state, "de", trimmed).await {
        (Some("de".to_string()), Some(de))
    } else if let Some(en) = fetch_wiki(state, "en", trimmed).await {
        (Some("en".to_string()), Some(en))
    } else {
        (None, None)
    };

    Ok(AuthorInfo {
        name: summary.as_ref().and_then(|s| clean(s.title.clone())).unwrap_or_else(|| trimmed.to_string()),
        description: summary.as_ref().and_then(|s| clean(s.description.clone())),
        bio: summary.as_ref().and_then(|s| clean(s.extract.clone())),
        image_url: summary.as_ref().and_then(|s| s.thumbnail.as_ref().and_then(|t| clean(t.source.clone()))),
        wikipedia_url: summary
            .as_ref()
            .and_then(|s| s.content_urls.as_ref().and_then(|u| u.desktop.as_ref().and_then(|d| clean(d.page.clone())))),
        wikipedia_lang: wiki_lang,
        books: matching,
    })
}
