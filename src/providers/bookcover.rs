//! Bookcover API (https://bookcover.longitood.com): key-less Goodreads cover lookup.

use serde::Deserialize;

use super::CoverCandidate;
use crate::{
    error::AppResult,
    state::AppState,
    util::{clean, normalize_isbn},
};

#[derive(Deserialize)]
struct BookcoverResponse {
    url: Option<String>,
}

pub async fn search_cover(
    state: &AppState,
    title: &str,
    author: Option<&str>,
    isbn: Option<&str>,
) -> AppResult<Option<CoverCandidate>> {
    let mut params: Vec<(&str, String)> = vec![("image_size", "large".into())];
    if let Some(raw_isbn) = isbn.and_then(|s| normalize_isbn(s).map(|(i13, _)| i13)) {
        params.push(("isbn", raw_isbn));
    } else if let Some(a) = author.and_then(|s| clean(Some(s.to_string()))) {
        if title.trim().is_empty() {
            return Ok(None);
        }
        params.push(("book_title", title.trim().to_string()));
        params.push(("author_name", a));
    } else {
        return Ok(None);
    }

    let resp = state
        .http
        .get("https://bookcover.longitood.com/bookcover")
        .query(&params)
        .send()
        .await?;
    if !resp.status().is_success() {
        return Ok(None);
    }
    let body = resp.json::<BookcoverResponse>().await?;
    let Some(url) = clean(body.url) else { return Ok(None) };
    Ok(Some(CoverCandidate {
        source: "Goodreads Cover".into(),
        title: title.to_string(),
        author: author.map(str::to_string),
        thumb_url: url.clone(),
        url,
    }))
}
