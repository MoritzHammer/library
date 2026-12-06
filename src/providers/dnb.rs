//! Deutsche Nationalbibliothek (DNB) SRU metadata provider (inspired by Shelfmark).
//! Completely free, no API key required, strong coverage for German ISBNs & editions.

use quick_xml::{events::Event, Reader};

use super::{MetadataCandidate, MetadataQuery};
use crate::{
    error::AppResult,
    state::AppState,
    util::{clean, normalize_isbn, split_subjects},
};

fn build_cql(q: &MetadataQuery) -> Option<String> {
    let mut parts: Vec<String> = Vec::new();
    if let Some(isbn) = clean(q.isbn.clone()) {
        let digits: String = isbn.chars().filter(|c| c.is_ascii_alphanumeric()).collect();
        if !digits.is_empty() {
            parts.push(format!("num=\"{digits}\""));
        }
    }
    if let Some(title) = clean(q.title.clone()) {
        parts.push(format!("tit=\"{}\"", title.replace('"', "")));
    }
    if let Some(author) = clean(q.author.clone()) {
        parts.push(format!("per=\"{}\"", author.replace('"', "")));
    }
    if let Some(free) = clean(q.q.clone()) {
        parts.push(format!("all=\"{}\"", free.replace('"', "")));
    }
    if parts.is_empty() { None } else { Some(parts.join(" and ")) }
}

pub async fn search(state: &AppState, query: &MetadataQuery) -> AppResult<Vec<MetadataCandidate>> {
    // Only query DNB when language is unset or German (to keep English queries crisp).
    if let Some(lang) = query.lang.as_deref().map(str::trim) {
        if !lang.is_empty() && !lang.eq_ignore_ascii_case("de") {
            return Ok(Vec::new());
        }
    }
    let Some(cql) = build_cql(query) else {
        return Ok(Vec::new());
    };

    let xml = state
        .http
        .get("https://services.dnb.de/sru/dnb")
        .query(&[
            ("version", "1.1"),
            ("operation", "searchRetrieve"),
            ("recordSchema", "oai_dc"),
            ("maximumRecords", "8"),
            ("query", cql.as_str()),
        ])
        .send()
        .await?
        .error_for_status()?
        .text()
        .await?;

    Ok(parse_oai_dc(&xml))
}

fn parse_oai_dc(xml: &str) -> Vec<MetadataCandidate> {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().trim_text(true);
    let mut buf = Vec::new();
    let mut out = Vec::new();

    let mut in_dc = false;
    let mut field: Option<Vec<u8>> = None;
    let mut text = String::new();

    let mut title: Option<String> = None;
    let mut authors: Vec<String> = Vec::new();
    let mut publisher: Option<String> = None;
    let mut date: Option<String> = None;
    let mut language: Option<String> = None;
    let mut subjects: Vec<String> = Vec::new();
    let mut isbn13: Option<String> = None;
    let mut isbn10: Option<String> = None;
    let mut page_count: Option<i64> = None;

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(e)) => {
                let name = e.local_name().as_ref().to_vec();
                if name == b"dc" {
                    in_dc = true;
                    title = None;
                    authors.clear();
                    publisher = None;
                    date = None;
                    language = None;
                    subjects.clear();
                    isbn13 = None;
                    isbn10 = None;
                    page_count = None;
                } else if in_dc {
                    field = Some(name);
                    text.clear();
                }
            }
            Ok(Event::Text(t)) if in_dc && field.is_some() => {
                if let Ok(s) = t.unescape() {
                    text.push_str(&s);
                }
            }
            Ok(Event::End(e)) => {
                let name = e.local_name().as_ref().to_vec();
                if name == b"dc" && in_dc {
                    in_dc = false;
                    if let Some(raw_title) = title.take() {
                        // DNB often appends " / Author Name" to dc:title.
                        let clean_title = raw_title
                            .split(" / ")
                            .next()
                            .unwrap_or(&raw_title)
                            .trim()
                            .to_string();
                        if !clean_title.is_empty() {
                            let cover_url = isbn13.as_ref().map(|i| {
                                format!("https://covers.openlibrary.org/b/isbn/{i}-L.jpg?default=false")
                            });
                            out.push(MetadataCandidate {
                                source: "DNB (DE)".into(),
                                title: clean_title,
                                subtitle: None,
                                authors: authors.clone(),
                                isbn13: isbn13.clone(),
                                isbn10: isbn10.clone(),
                                publisher: publisher.clone(),
                                published_date: date.clone(),
                                language: language.clone().or_else(|| Some("de".into())),
                                description: None,
                                page_count,
                                genres: split_subjects(&subjects),
                                cover_url,
                                existing_book_id: None,
                            });
                        }
                    }
                } else if in_dc && field.as_deref() == Some(name.as_slice()) {
                    let val = text.trim().to_string();
                    if !val.is_empty() {
                        match name.as_slice() {
                            b"title" if title.is_none() => title = Some(val),
                            b"creator" => {
                                // Clean DNB role suffixes like "Hesse, Hermann (Verfasser)"
                                let cleaned = val.split(" (").next().unwrap_or(&val).trim();
                                let formatted = if let Some((last, first)) = cleaned.split_once(", ") {
                                    format!("{first} {last}")
                                } else {
                                    cleaned.to_string()
                                };
                                if !formatted.is_empty() && !authors.contains(&formatted) {
                                    authors.push(formatted);
                                }
                            }
                            b"publisher" if publisher.is_none() => publisher = Some(val),
                            b"date" if date.is_none() => {
                                let digits: String = val.chars().filter(|c| c.is_ascii_digit()).take(4).collect();
                                if digits.len() == 4 {
                                    date = Some(digits);
                                }
                            }
                            b"language" if language.is_none() => {
                                let low = val.to_ascii_lowercase();
                                language = Some(if low == "ger" || low == "deu" { "de".into() } else { low.chars().take(2).collect() });
                            }
                            b"subject" => subjects.push(val),
                            b"identifier" => {
                                let stripped = val.trim_start_matches("urn:isbn:");
                                if let Some((i13, i10)) = normalize_isbn(stripped) {
                                    if isbn13.is_none() {
                                        isbn13 = Some(i13);
                                    }
                                    if isbn10.is_none() && i10.is_some() {
                                        isbn10 = i10;
                                    }
                                }
                            }
                            b"format" if page_count.is_none() => {
                                // e.g. "320 Seiten" or "256 S."
                                for tok in val.split_whitespace() {
                                    if let Ok(n) = tok.parse::<i64>() {
                                        if (10..=10_000).contains(&n) {
                                            page_count = Some(n);
                                            break;
                                        }
                                    }
                                }
                            }
                            _ => {}
                        }
                    }
                    field = None;
                    text.clear();
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }
    out
}
