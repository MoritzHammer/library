//! External metadata, cover, author and public-domain e-book providers.

pub mod annas;
pub mod bookcover;
pub mod dnb;
pub mod enrichment;
pub mod google;
pub mod gutendex;
pub mod hardcover;
pub mod itunes;
pub mod openlibrary;
pub mod series;
pub mod wikipedia;

use serde::{Deserialize, Serialize};

use crate::{
    books,
    error::AppResult,
    state::AppState,
    util::normalize_isbn,
};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MetadataCandidate {
    pub source: String,
    pub title: String,
    pub subtitle: Option<String>,
    pub authors: Vec<String>,
    pub isbn13: Option<String>,
    pub isbn10: Option<String>,
    pub publisher: Option<String>,
    pub published_date: Option<String>,
    pub language: Option<String>,
    pub description: Option<String>,
    pub page_count: Option<i64>,
    pub genres: Vec<String>,
    pub cover_url: Option<String>,
    /// Shelfmark-style Library Check: ID if this book is already in the local library.
    #[serde(default)]
    pub existing_book_id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct CoverCandidate {
    pub source: String,
    pub title: String,
    pub author: Option<String>,
    pub url: String,
    pub thumb_url: String,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct MetadataQuery {
    pub q: Option<String>,
    pub title: Option<String>,
    pub author: Option<String>,
    pub isbn: Option<String>,
    pub subject: Option<String>,
    pub lang: Option<String>,
}

/// Refined metadata search: queries Google Books, Hardcover (if key configured), DNB (DE)
/// and OpenLibrary in parallel, deduplicates by ISBN-13 and flags books already owned.
/// `user_id`: Nutzer, dessen eigene Bücher als „schon vorhanden“ markiert werden; `None` markiert nichts
/// (öffentliche Suche), damit keine Bestandsinformationen nach außen gelangen.
pub async fn search_metadata(state: &AppState, user_id: Option<i64>, query: &MetadataQuery) -> AppResult<Vec<MetadataCandidate>> {
    let (google_res, hc_res, dnb_res, ol_res) = tokio::join!(
        google::search(state, query),
        hardcover::search(state, query),
        dnb::search(state, query),
        openlibrary::search(state, query),
    );

    let mut out: Vec<MetadataCandidate> = Vec::new();
    let mut g_err = None;
    let mut all_failed = true;

    let mut push_dedup = |items: Vec<MetadataCandidate>| {
        for item in items {
            let dup = item.isbn13.as_ref().is_some_and(|isbn| {
                out.iter().any(|existing| existing.isbn13.as_deref() == Some(isbn.as_str()))
            });
            if !dup {
                out.push(item);
            }
        }
    };

    match google_res {
        Ok(items) => {
            all_failed = false;
            push_dedup(items);
        }
        Err(err) => {
            tracing::warn!(error = %err, "google books search failed");
            g_err = Some(err);
        }
    }
    match hc_res {
        Ok(items) => {
            if !items.is_empty() {
                all_failed = false;
            }
            push_dedup(items);
        }
        Err(err) => tracing::warn!(error = %err, "hardcover search failed"),
    }
    match dnb_res {
        Ok(items) => {
            all_failed = false;
            push_dedup(items);
        }
        Err(err) => tracing::warn!(error = %err, "dnb search failed"),
    }
    match ol_res {
        Ok(items) => {
            all_failed = false;
            push_dedup(items);
        }
        Err(err) => tracing::warn!(error = %err, "openlibrary search failed"),
    }

    if out.is_empty() && all_failed {
        if let Some(e) = g_err {
            return Err(e);
        }
    }

    out.truncate(24);
    if let Some(uid) = user_id {
        for item in &mut out {
            if let Ok(Some(id)) =
                books::find_duplicate(&state.db, uid, &item.title, &item.authors, item.isbn13.as_deref()).await
            {
                item.existing_book_id = Some(id);
            }
        }
    }
    Ok(out)
}

/// Dedicated ISBN lookup used by the mobile barcode scanner.
pub async fn lookup_isbn(state: &AppState, user_id: i64, raw: &str) -> AppResult<Vec<MetadataCandidate>> {
    let isbn = normalize_isbn(raw).map(|(i13, _)| i13).unwrap_or_else(|| raw.trim().to_string());
    let query = MetadataQuery { isbn: Some(isbn), ..Default::default() };
    search_metadata(state, Some(user_id), &query).await
}

/// Combined cover search across Goodreads Bookcover API, Apple Books, Hardcover, Google Books & OpenLibrary.
pub async fn search_covers(state: &AppState, q: &str, author: Option<&str>, isbn: Option<&str>) -> AppResult<Vec<CoverCandidate>> {
    let meta_q = MetadataQuery {
        q: if isbn.is_some() { None } else { Some(q.to_string()) },
        author: author.map(str::to_string),
        isbn: isbn.map(str::to_string),
        ..Default::default()
    };

    let itunes_term = match author {
        Some(a) if !a.trim().is_empty() => format!("{} {}", q.trim(), a.trim()),
        _ => q.trim().to_string(),
    };

    let (bc_res, it_res, hc_res, g_res, ol_res) = tokio::join!(
        bookcover::search_cover(state, q, author, isbn),
        itunes::search_covers(state, &itunes_term),
        hardcover::search(state, &meta_q),
        google::search(state, &meta_q),
        openlibrary::search(state, &meta_q),
    );

    let mut covers: Vec<CoverCandidate> = Vec::new();
    let mut push_unique = |cand: CoverCandidate| {
        if !covers.iter().any(|c| c.url == cand.url) {
            covers.push(cand);
        }
    };

    if let Ok(Some(c)) = bc_res {
        push_unique(c);
    }

    if let Some(raw_isbn) = isbn {
        if let Some((i13, _)) = normalize_isbn(raw_isbn) {
            push_unique(CoverCandidate {
                source: "DNB / VLB".into(),
                title: q.to_string(),
                author: author.map(str::to_string),
                url: format!("https://portal.dnb.de/opac/mvb/cover?isbn={i13}"),
                thumb_url: format!("https://portal.dnb.de/opac/mvb/cover?isbn={i13}"),
            });
            push_unique(CoverCandidate {
                source: "OpenLibrary".into(),
                title: q.to_string(),
                author: author.map(str::to_string),
                url: format!("https://covers.openlibrary.org/b/isbn/{i13}-L.jpg?default=false"),
                thumb_url: format!("https://covers.openlibrary.org/b/isbn/{i13}-M.jpg?default=false"),
            });
        }
    }

    if let Ok(items) = it_res {
        for c in items {
            push_unique(c);
        }
    }
    if let Ok(items) = hc_res {
        for item in items {
            if let Some(url) = item.cover_url {
                push_unique(CoverCandidate {
                    source: "Hardcover".into(),
                    title: item.title,
                    author: item.authors.first().cloned(),
                    thumb_url: url.clone(),
                    url,
                });
            }
        }
    }
    if let Ok(items) = g_res {
        for item in items {
            if let Some(url) = item.cover_url {
                push_unique(CoverCandidate {
                    source: "Google Books".into(),
                    title: item.title,
                    author: item.authors.first().cloned(),
                    thumb_url: url.clone(),
                    url,
                });
            }
        }
    }
    if let Ok(items) = ol_res {
        for item in items {
            if let Some(url) = item.cover_url {
                push_unique(CoverCandidate {
                    source: "OpenLibrary".into(),
                    title: item.title,
                    author: item.authors.first().cloned(),
                    thumb_url: url.clone(),
                    url,
                });
            }
        }
    }

    covers.truncate(28);
    Ok(covers)
}
