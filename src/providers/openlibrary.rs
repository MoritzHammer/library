//! OpenLibrary search & ISBN fallback (no API key required).

use serde::Deserialize;

use super::{MetadataCandidate, MetadataQuery};
use crate::{
    error::AppResult,
    state::AppState,
    util::{clean, normalize_isbn, split_subjects},
};

#[derive(Deserialize)]
struct SearchResponse {
    #[serde(default)]
    docs: Vec<Doc>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Doc {
    title: Option<String>,
    subtitle: Option<String>,
    author_name: Vec<String>,
    isbn: Vec<String>,
    publisher: Vec<String>,
    first_publish_year: Option<i32>,
    language: Vec<String>,
    number_of_pages_median: Option<i64>,
    subject: Vec<String>,
    cover_i: Option<i64>,
}

fn map_lang(code: &str) -> String {
    match code.to_ascii_lowercase().as_str() {
        "ger" | "deu" => "de".into(),
        "eng" => "en".into(),
        "fre" | "fra" => "fr".into(),
        "spa" => "es".into(),
        "ita" => "it".into(),
        other => other.chars().take(2).collect(),
    }
}

pub async fn search(state: &AppState, query: &MetadataQuery) -> AppResult<Vec<MetadataCandidate>> {
    let mut params: Vec<(&str, String)> = vec![
        ("limit", "10".into()),
        ("fields", "title,subtitle,author_name,isbn,publisher,first_publish_year,language,number_of_pages_median,subject,cover_i".into()),
    ];

    if let Some(isbn) = clean(query.isbn.clone()) {
        params.push(("isbn", isbn));
    }
    if let Some(title) = clean(query.title.clone()) {
        params.push(("title", title));
    }
    if let Some(author) = clean(query.author.clone()) {
        params.push(("author", author));
    }
    if let Some(subject) = clean(query.subject.clone()) {
        params.push(("subject", subject));
    }
    if let Some(q) = clean(query.q.clone()) {
        params.push(("q", q));
    }
    if params.len() == 2 {
        return Ok(Vec::new());
    }

    let resp = state
        .http
        .get("https://openlibrary.org/search.json")
        .query(&params)
        .send()
        .await?
        .error_for_status()?
        .json::<SearchResponse>()
        .await?;

    let mut out = Vec::new();
    for d in resp.docs {
        let Some(title) = clean(d.title) else { continue };
        let mut isbn13 = None;
        let mut isbn10 = None;
        for raw in &d.isbn {
            if let Some((i13, i10)) = normalize_isbn(raw) {
                if isbn13.is_none() {
                    isbn13 = Some(i13);
                }
                if isbn10.is_none() && i10.is_some() {
                    isbn10 = i10;
                }
                if isbn13.is_some() && isbn10.is_some() {
                    break;
                }
            }
        }
        let cover_url = d
            .cover_i
            .map(|id| format!("https://covers.openlibrary.org/b/id/{id}-L.jpg"))
            .or_else(|| isbn13.as_ref().map(|i| format!("https://covers.openlibrary.org/b/isbn/{i}-L.jpg?default=false")));

        let genres = split_subjects(&d.subject.into_iter().take(6).collect::<Vec<_>>());
        out.push(MetadataCandidate {
            source: "OpenLibrary".into(),
            title,
            subtitle: clean(d.subtitle),
            authors: d.author_name,
            isbn13,
            isbn10,
            publisher: d.publisher.into_iter().next(),
            published_date: d.first_publish_year.map(|y| y.to_string()),
            language: d.language.first().map(|l| map_lang(l)),
            description: None,
            page_count: d.number_of_pages_median.filter(|&p| p > 0),
            genres,
            cover_url,
            existing_book_id: None,
        });
    }
    Ok(out)
}
