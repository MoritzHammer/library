//! Gutendex API (Project Gutenberg): 70,000+ free, legal public-domain EPUBs.
//! Zero API keys required; supports 1-click EPUB import directly into the library.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use crate::{
    books,
    error::{AppError, AppResult},
    state::AppState,
    util::{clean, split_subjects},
};

#[derive(Deserialize)]
struct GutendexResponse {
    #[serde(default)]
    results: Vec<GutendexBook>,
}

#[derive(Deserialize)]
struct GutendexBook {
    id: i64,
    title: String,
    #[serde(default)]
    authors: Vec<GutendexPerson>,
    #[serde(default)]
    subjects: Vec<String>,
    #[serde(default)]
    languages: Vec<String>,
    #[serde(default)]
    formats: HashMap<String, String>,
    #[serde(default)]
    download_count: i64,
}

#[derive(Deserialize)]
struct GutendexPerson {
    name: String,
}

#[derive(Debug, Serialize)]
pub struct GutenbergResult {
    pub id: i64,
    pub title: String,
    pub authors: Vec<String>,
    pub languages: Vec<String>,
    pub genres: Vec<String>,
    pub download_count: i64,
    pub cover_url: Option<String>,
    pub epub_url: Option<String>,
    pub existing_book_id: Option<String>,
}

fn format_author(raw: &str) -> String {
    if let Some((last, first)) = raw.split_once(", ") {
        format!("{} {}", first.trim(), last.trim())
    } else {
        raw.trim().to_string()
    }
}

pub async fn search(state: &AppState, user_id: i64, q: &str, lang: Option<&str>) -> AppResult<Vec<GutenbergResult>> {
    if q.trim().is_empty() {
        return Err(AppError::bad("Bitte einen Suchbegriff für Project Gutenberg angeben."));
    }
    let mut params: Vec<(&str, String)> = vec![("search", q.trim().to_string())];
    if let Some(l) = lang.and_then(|s| clean(Some(s.to_string()))) {
        params.push(("languages", l.to_ascii_lowercase()));
    }

    let resp = state
        .http
        .get("https://gutendex.com/books")
        .query(&params)
        .send()
        .await?
        .error_for_status()?
        .json::<GutendexResponse>()
        .await?;

    let mut out = Vec::new();
    for b in resp.results.into_iter().take(20) {
        let epub_url = b
            .formats
            .get("application/epub+zip")
            .or_else(|| {
                b.formats
                    .iter()
                    .find(|(k, _)| k.starts_with("application/epub+zip"))
                    .map(|(_, v)| v)
            })
            .cloned();
        let cover_url = b
            .formats
            .get("image/jpeg")
            .cloned();
        let authors: Vec<String> = b.authors.into_iter().map(|a| format_author(&a.name)).collect();
        let existing_book_id = books::find_duplicate(&state.db, user_id, &b.title, &authors, None).await.ok().flatten();
        out.push(GutenbergResult {
            id: b.id,
            title: b.title,
            authors,
            languages: b.languages,
            genres: split_subjects(&b.subjects),
            download_count: b.download_count,
            cover_url,
            epub_url,
            existing_book_id,
        });
    }
    Ok(out)
}
