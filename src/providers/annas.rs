//! Anna's Archive search and member fast-download API client.
//!
//! If the configured mirror responds with an anti-bot or browser check, we never
//! attempt to bypass it: we return `AppError::Blocked` together with the direct
//! search URL so the user can open it in their own browser.

use scraper::{Html, Selector};
use serde::{Deserialize, Serialize};
use url::Url;

use crate::{
    error::{AppError, AppResult},
    state::AppState,
    util::clean,
};

#[derive(Debug, Serialize)]
pub struct AnnasSearchResult {
    pub md5: String,
    pub title: String,
    pub author: Option<String>,
    pub publisher: Option<String>,
    pub meta: String,
    pub format: Option<String>,
    pub size: Option<String>,
    pub language: Option<String>,
    pub cover_url: Option<String>,
    pub detail_url: String,
    pub existing_book_id: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct AnnasSearchResponse {
    pub base_url: String,
    pub search_url: String,
    pub fast_download_enabled: bool,
    pub results: Vec<AnnasSearchResult>,
}

#[derive(Debug, Deserialize)]
struct FastDownloadApi {
    download_url: Option<String>,
    error: Option<String>,
}

fn require_base_url(state: &AppState) -> AppResult<&str> {
    state.config.annas_base_url.as_deref().ok_or_else(|| {
        AppError::NotConfigured(
            "Anna's Archive ist nicht konfiguriert. Setze ANNAS_BASE_URL in docker-compose.yml.".into(),
        )
    })
}

pub fn build_search_url(base: &str, q: &str, ext: Option<&str>, lang: Option<&str>) -> AppResult<Url> {
    let mut url = Url::parse(&format!("{base}/search")).map_err(|_| AppError::bad("Ungültige ANNAS_BASE_URL."))?;
    {
        let mut pairs = url.query_pairs_mut();
        pairs.append_pair("q", q.trim());
        if let Some(ext) = ext.map(str::trim).filter(|s| !s.is_empty()) {
            pairs.append_pair("ext", ext);
        }
        if let Some(lang) = lang.map(str::trim).filter(|s| !s.is_empty()) {
            pairs.append_pair("lang", lang);
        }
    }
    Ok(url)
}

pub async fn search(state: &AppState, q: &str, ext: Option<&str>, lang: Option<&str>) -> AppResult<AnnasSearchResponse> {
    if q.trim().is_empty() {
        return Err(AppError::bad("Bitte einen Suchbegriff angeben."));
    }
    let base = require_base_url(state)?;
    let url = build_search_url(base, q, ext, lang)?;
    let search_url = url.to_string();

    let mut req = state.http.get(url).header("Accept", "text/html,application/xhtml+xml");
    if let Some(key) = &state.config.annas_secret_key {
        req = req.header("Cookie", format!("aa_account_id2={key}"));
    }
    let resp = req.send().await?;
    let status = resp.status();
    let body = resp.text().await?;

    // Detect Cloudflare / DDoS-Guard / browser challenge cleanly without bypassing it.
    let lower = body.to_ascii_lowercase();
    if status.as_u16() == 403
        || status.as_u16() == 429
        || status.as_u16() == 503
        || lower.contains("ddos-guard")
        || lower.contains("cf-challenge")
        || lower.contains("checking your browser")
        || lower.contains("verify you are human")
    {
        return Err(AppError::Blocked {
            message: "Anna's Archive verlangt aktuell eine Browser-Prüfung. Öffne die Suche direkt im Browser oder hinterlege einen Member-Key (ANNAS_SECRET_KEY).".into(),
            url: Some(search_url),
        });
    }
    if !status.is_success() {
        return Err(AppError::Upstream(format!("Anna's Archive antwortete mit Status {}.", status.as_u16())));
    }

    let mut results = parse_results(&body, base);
    for item in &mut results {
        let by_md5: Option<String> = sqlx::query_scalar("SELECT id FROM books WHERE annas_md5 = ? LIMIT 1")
            .bind(&item.md5)
            .fetch_optional(&state.db)
            .await
            .ok()
            .flatten();
        if by_md5.is_some() {
            item.existing_book_id = by_md5;
        } else if let Ok(Some(id)) = crate::books::find_by_title(&state.db, &item.title).await {
            item.existing_book_id = Some(id);
        }
    }
    Ok(AnnasSearchResponse {
        base_url: base.to_string(),
        search_url,
        fast_download_enabled: state.config.annas_secret_key.is_some(),
        results,
    })
}

/// Resolves an authenticated fast download URL via the official member JSON API.
pub async fn resolve_fast_download(state: &AppState, md5: &str) -> AppResult<Url> {
    let base = require_base_url(state)?;
    let key = state.config.annas_secret_key.as_deref().ok_or_else(|| {
        AppError::NotConfigured(
            "Für den direkten Download wird ANNAS_SECRET_KEY (Anna's Archive Member Key) in der Container-Konfiguration benötigt.".into(),
        )
    })?;
    let md5 = md5.trim().to_ascii_lowercase();
    if md5.len() != 32 || !md5.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(AppError::bad("Ungültige MD5-Prüfsumme."));
    }

    let resp = state
        .http
        .get(format!("{base}/dyn/api/fast_download.json"))
        .query(&[("md5", md5.as_str()), ("key", key)])
        .send()
        .await?
        .json::<FastDownloadApi>()
        .await?;

    if let Some(err) = resp.error {
        return Err(AppError::Upstream(format!("Anna's Archive API: {err}")));
    }
    let raw = resp
        .download_url
        .ok_or_else(|| AppError::Upstream("Anna's Archive hat keine Download-URL zurückgegeben.".into()))?;
    Url::parse(&raw).map_err(|_| AppError::Upstream("Ungültige Download-URL von Anna's Archive.".into()))
}

fn parse_results(html: &str, base: &str) -> Vec<AnnasSearchResult> {
    // Anna's Archive wraps lower results in HTML comments for lazy rendering; uncommenting them exposes more hits.
    let uncommented = html.replace("<!--", "").replace("-->", "");
    let doc = Html::parse_document(&uncommented);
    let Ok(link_sel) = Selector::parse("a[href^='/md5/']") else { return Vec::new() };
    let Ok(img_sel) = Selector::parse("img") else { return Vec::new() };

    let mut out: Vec<AnnasSearchResult> = Vec::new();
    for a in doc.select(&link_sel) {
        let Some(href) = a.value().attr("href") else { continue };
        let md5 = href.trim_start_matches("/md5/").split(['/', '?', '#']).next().unwrap_or("");
        if md5.len() != 32 || !md5.bytes().all(|b| b.is_ascii_hexdigit()) {
            continue;
        }
        if out.iter().any(|r| r.md5 == md5) {
            continue;
        }

        // Collect non-empty text snippets inside the card/link.
        let mut lines: Vec<String> = a
            .text()
            .map(|t| t.split_whitespace().collect::<Vec<_>>().join(" "))
            .filter(|s| !s.is_empty())
            .collect();
        if lines.is_empty() {
            continue;
        }

        // Usually: [meta-line or cover-alt, title, publisher, author] depending on template version.
        let meta_idx = lines.iter().position(|l| {
            let low = l.to_ascii_lowercase();
            low.contains("epub") || low.contains("mobi") || low.contains("azw3") || low.contains("pdf") || low.contains("mb") || low.contains("kb")
        });
        let meta = meta_idx.map(|i| lines.remove(i)).unwrap_or_default();
        let title = lines.first().cloned().unwrap_or_else(|| format!("Dokument {md5}"));
        let author = lines.last().filter(|_| lines.len() >= 2).cloned();
        let publisher = if lines.len() >= 3 { Some(lines[1].clone()) } else { None };

        let (format, size, language) = parse_meta_line(&meta);
        let cover_url = a.select(&img_sel).next().and_then(|img| {
            img.value().attr("src").or_else(|| img.value().attr("data-src")).map(|src| {
                if src.starts_with("http://") || src.starts_with("https://") {
                    src.to_string()
                } else if src.starts_with('/') {
                    format!("{base}{src}")
                } else {
                    format!("{base}/{src}")
                }
            })
        });

        out.push(AnnasSearchResult {
            md5: md5.to_string(),
            title,
            author: clean(author),
            publisher: clean(publisher),
            meta,
            format,
            size,
            language,
            cover_url,
            detail_url: format!("{base}/md5/{md5}"),
            existing_book_id: None,
        });
        if out.len() >= 25 {
            break;
        }
    }
    out
}

fn parse_meta_line(meta: &str) -> (Option<String>, Option<String>, Option<String>) {
    let mut format = None;
    let mut size = None;
    let mut language = None;
    for part in meta.split([',', '·', '|']) {
        let p = part.trim();
        let low = p.to_ascii_lowercase();
        if format.is_none() && matches!(low.as_str(), "epub" | "mobi" | "azw3" | "pdf" | "fb2" | "cbz") {
            format = Some(low);
            continue;
        }
        if size.is_none() && (low.ends_with("mb") || low.ends_with("kb") || low.ends_with("gb")) && p.len() <= 14 {
            size = Some(p.to_string());
            continue;
        }
        if language.is_none() && (p.contains('[') && p.contains(']')) {
            language = Some(p.to_string());
        }
    }
    (format, size, language)
}
