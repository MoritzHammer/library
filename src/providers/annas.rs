//! Anna's Archive search and member fast-download API client.
//!
//! If the configured mirror responds with an anti-bot or browser check, we never
//! attempt to bypass it: we return `AppError::Blocked` together with the direct
//! search URL so the user can open it in their own browser.

use std::{
    sync::OnceLock,
    time::{Duration, Instant},
};

use scraper::{Html, Selector};
use serde::{Deserialize, Serialize};
use tokio::sync::RwLock;
use url::Url;

use crate::{
    error::{AppError, AppResult},
    state::AppState,
    util::clean,
};

/// MediaWiki API returning ONLY section 0 (Infobox + lead, ~4 KB JSON instead of full HTML).
const WIKIPEDIA_API_URL: &str = "https://en.wikipedia.org/w/api.php?action=query&prop=revisions&rvprop=content&rvsection=0&rvslots=main&format=json&formatversion=2&titles=Anna%27s_Archive";
const WIKIPEDIA_HTML_URL: &str = "https://en.wikipedia.org/wiki/Anna%27s_Archive";
const CACHE_TTL_OK: Duration = Duration::from_secs(6 * 3600);
const CACHE_TTL_ERR: Duration = Duration::from_secs(10 * 60);
const SESSION_TTL: Duration = Duration::from_secs(45 * 60);

/// Verified fallback mirrors used ONLY if Wikipedia is unreachable and ANNAS_BASE_URL is unset.
/// Retired/squatted domains (such as .org or .li) are intentionally excluded so secret keys
/// are never sent to untrusted hosts.
const DEFAULT_OFFICIAL_MIRRORS: &[&str] = &[
    "https://annas-archive.gl",
    "https://annas-archive.pk",
    "https://annas-archive.gd",
];

fn is_known_retired_mirror(url: &str) -> bool {
    let low = url.trim().trim_end_matches('/').to_ascii_lowercase();
    matches!(
        low.as_str(),
        "https://annas-archive.org"
            | "http://annas-archive.org"
            | "https://annas-archive.li"
            | "http://annas-archive.li"
            | "https://annas-archive.se"
            | "http://annas-archive.se"
            | "https://annas-archive.gs"
            | "http://annas-archive.gs"
    )
}

#[derive(Debug, Clone)]
struct MirrorCache {
    mirrors: Vec<String>,
    preferred_idx: usize,
    fetched_at: Instant,
    ttl: Duration,
}

fn mirror_cache() -> &'static RwLock<Option<MirrorCache>> {
    static CACHE: OnceLock<RwLock<Option<MirrorCache>>> = OnceLock::new();
    CACHE.get_or_init(|| RwLock::new(None))
}

#[derive(Debug, Clone)]
struct SessionEntry {
    cookie: String,
    fetched_at: Instant,
}

fn session_cache() -> &'static RwLock<std::collections::HashMap<String, SessionEntry>> {
    static CACHE: OnceLock<RwLock<std::collections::HashMap<String, SessionEntry>>> = OnceLock::new();
    CACHE.get_or_init(|| RwLock::new(std::collections::HashMap::new()))
}

#[derive(Debug, Clone, Serialize)]
pub struct AnnasQuotaInfo {
    pub downloads_left: Option<i64>,
    pub downloads_per_day: Option<i64>,
    pub updated_at: String,
}

fn quota_cache() -> &'static RwLock<Option<AnnasQuotaInfo>> {
    static CACHE: OnceLock<RwLock<Option<AnnasQuotaInfo>>> = OnceLock::new();
    CACHE.get_or_init(|| RwLock::new(None))
}

#[derive(Debug, Serialize)]
pub struct AnnasStatusInfo {
    pub enabled: bool,
    pub legacy_config: bool,
    pub fast_download_enabled: bool,
    pub mirror_source: String,
    pub active_mirror: Option<String>,
    pub mirrors: Vec<String>,
    pub quota: Option<AnnasQuotaInfo>,
}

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
    pub mirror_source: String,
    pub mirrors: Vec<String>,
    pub search_url: String,
    pub fast_download_enabled: bool,
    pub results: Vec<AnnasSearchResult>,
}

#[derive(Debug, Deserialize)]
struct FastDownloadQuotaRaw {
    downloads_left: Option<i64>,
    downloads_per_day: Option<i64>,
}

#[derive(Debug, Deserialize)]
struct FastDownloadApi {
    download_url: Option<String>,
    error: Option<String>,
    account_fast_download_info: Option<FastDownloadQuotaRaw>,
}

/// Extracts root `annas-archive.<tld>` mirror URLs from arbitrary text/markup,
/// skipping subdomains like `software.annas-archive.org` or `blog.annas-archive.org`.
pub fn extract_annas_domains(text: &str) -> Vec<String> {
    let lower = text.to_ascii_lowercase();
    let bytes = lower.as_bytes();
    let needle = "annas-archive.";
    let mut out: Vec<String> = Vec::new();
    let mut pos = 0;

    while let Some(rel) = lower[pos..].find(needle) {
        let start = pos + rel;
        pos = start + needle.len();

        // Skip subdomains (e.g. `software.annas-archive.org` or `my-annas-archive.org`)
        if start > 0 {
            let prev = bytes[start - 1];
            if prev.is_ascii_alphanumeric() || prev == b'-' || prev == b'.' {
                continue;
            }
        }

        // Read TLD label (2..=12 ASCII letters, e.g. pk, gd, gl, org, li, se, gs)
        let tld_start = start + needle.len();
        let mut tld_end = tld_start;
        while tld_end < bytes.len() && bytes[tld_end].is_ascii_alphabetic() && tld_end - tld_start < 12 {
            tld_end += 1;
        }
        let tld = &lower[tld_start..tld_end];
        if tld.len() < 2 {
            continue;
        }
        // Reject if immediately followed by hyphen/digit (broken token)
        if tld_end < bytes.len() && (bytes[tld_end].is_ascii_alphanumeric() || bytes[tld_end] == b'-') {
            continue;
        }
        // Skip common non-TLD file extensions
        if matches!(tld, "png" | "jpg" | "jpeg" | "svg" | "webp" | "gif" | "pdf" | "html" | "htm") {
            continue;
        }

        let url = format!("https://annas-archive.{tld}");
        if !out.contains(&url) {
            out.push(url);
            if out.len() >= 5 {
                break;
            }
        }
    }
    out
}

/// Extracts the mirror links from the Wikipedia Infobox Wikitext (Section 0).
pub fn extract_annas_mirrors_from_wikitext(wikitext: &str) -> Vec<String> {
    // Prefer the Infobox `| website = ...` / `| url = ...` field so historical domains in prose aren't picked first.
    let lower = wikitext.to_ascii_lowercase();
    for key in ["| website", "|website", "| url", "|url"] {
        if let Some(idx) = lower.find(key) {
            let slice = &wikitext[idx..];
            // Track nested `{{ ... }}` depth so multi-line `{{ubl | {{URL|...}} }}` isn't cut short.
            let bytes = slice.as_bytes();
            let mut depth: i32 = 0;
            let mut end = slice.len();
            let mut i = 1usize;
            while i < bytes.len() {
                if i + 1 < bytes.len() && bytes[i] == b'{' && bytes[i + 1] == b'{' {
                    depth += 1;
                    i += 2;
                    continue;
                }
                if i + 1 < bytes.len() && bytes[i] == b'}' && bytes[i + 1] == b'}' {
                    if depth == 0 {
                        end = i;
                        break;
                    }
                    depth -= 1;
                    i += 2;
                    continue;
                }
                if bytes[i] == b'\n' && depth == 0 {
                    let next_line = slice[i + 1..].trim_start();
                    if next_line.starts_with('|') || next_line.starts_with("}}") {
                        end = i;
                        break;
                    }
                }
                i += 1;
            }
            let found = extract_annas_domains(&slice[..end]);
            if !found.is_empty() {
                return found;
            }
        }
    }
    extract_annas_domains(wikitext)
}

/// Fallback HTML parser for the Wikipedia Infobox Website row.
pub fn extract_annas_mirrors_from_html(html: &str) -> Vec<String> {
    let doc = Html::parse_document(html);
    if let (Ok(tr_sel), Ok(th_sel), Ok(td_sel), Ok(a_sel)) = (
        Selector::parse("table.infobox tr"),
        Selector::parse("th"),
        Selector::parse("td"),
        Selector::parse("a[href]"),
    ) {
        for tr in doc.select(&tr_sel) {
            let is_website = tr
                .select(&th_sel)
                .any(|th| th.text().collect::<String>().trim().eq_ignore_ascii_case("website"));
            if !is_website {
                continue;
            }
            let mut urls = Vec::new();
            for td in tr.select(&td_sel) {
                for a in td.select(&a_sel) {
                    if let Some(href) = a.value().attr("href") {
                        for u in extract_annas_domains(href) {
                            if !urls.contains(&u) {
                                urls.push(u);
                            }
                        }
                    }
                }
                if urls.is_empty() {
                    urls = extract_annas_domains(&td.text().collect::<String>());
                }
            }
            if !urls.is_empty() {
                return urls;
            }
        }
    }
    Vec::new()
}

async fn fetch_wikipedia_mirrors(state: &AppState) -> Vec<String> {
    // 1. Fast path: MediaWiki section-0 JSON (~4 KB, zero HTML DOM parsing)
    if let Ok(resp) = state
        .http
        .get(WIKIPEDIA_API_URL)
        .timeout(Duration::from_secs(6))
        .header("Accept", "application/json")
        .send()
        .await
    {
        if resp.status().is_success() {
            if let Ok(val) = resp.json::<serde_json::Value>().await {
                let wikitext = val
                    .pointer("/query/pages/0/revisions/0/slots/main/content")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let found = extract_annas_mirrors_from_wikitext(wikitext);
                if !found.is_empty() {
                    tracing::info!(mirrors = ?found, "resolved Anna's Archive mirrors via Wikipedia API");
                    return found;
                }
            }
        }
    }

    // 2. Fallback: Wikipedia HTML infobox
    if let Ok(resp) = state
        .http
        .get(WIKIPEDIA_HTML_URL)
        .timeout(Duration::from_secs(7))
        .header("Accept", "text/html")
        .send()
        .await
    {
        if resp.status().is_success() {
            if let Ok(html) = resp.text().await {
                let found = extract_annas_mirrors_from_html(&html);
                if !found.is_empty() {
                    tracing::info!(mirrors = ?found, "resolved Anna's Archive mirrors via Wikipedia HTML");
                    return found;
                }
            }
        }
    }

    Vec::new()
}

/// Resolves ordered Anna's Archive base URLs: live Wikipedia Infobox mirrors (cached 6h)
/// with the last working mirror prioritized, plus non-retired `ANNAS_BASE_URL` or verified 2026 fallbacks.
async fn resolve_mirrors_inner(state: &AppState, force_refresh: bool) -> AppResult<(Vec<String>, &'static str)> {
    let mut wiki_mirrors: Vec<String> = Vec::new();
    let mut preferred_idx = 0usize;
    let mut cache_hit = false;

    if !force_refresh {
        let guard = mirror_cache().read().await;
        if let Some(entry) = guard.as_ref() {
            if entry.fetched_at.elapsed() < entry.ttl {
                wiki_mirrors = entry.mirrors.clone();
                preferred_idx = entry.preferred_idx;
                cache_hit = true;
            }
        }
    }

    if !cache_hit {
        let fetched: Vec<String> = fetch_wikipedia_mirrors(state)
            .await
            .into_iter()
            .filter(|m| !is_known_retired_mirror(m))
            .collect();
        let ttl = if fetched.is_empty() { CACHE_TTL_ERR } else { CACHE_TTL_OK };
        let mut guard = mirror_cache().write().await;
        *guard = Some(MirrorCache {
            mirrors: fetched.clone(),
            preferred_idx: 0,
            fetched_at: Instant::now(),
            ttl,
        });
        wiki_mirrors = fetched;
        preferred_idx = 0;
    }

    let mut ordered: Vec<String> = Vec::new();
    let mut source = if !wiki_mirrors.is_empty() { "wikipedia" } else { "fallback" };

    if !wiki_mirrors.is_empty() {
        let idx = preferred_idx.min(wiki_mirrors.len() - 1);
        ordered.push(wiki_mirrors[idx].clone());
        for (i, m) in wiki_mirrors.iter().enumerate() {
            if i != idx && !ordered.contains(m) {
                ordered.push(m.clone());
            }
        }
    }

    if let Some(cfg) = state.config.annas_base_url.as_deref() {
        let clean_cfg = cfg.trim_end_matches('/').to_string();
        if !clean_cfg.is_empty() && !is_known_retired_mirror(&clean_cfg) && !ordered.contains(&clean_cfg) {
            if ordered.is_empty() {
                source = "config";
            }
            ordered.push(clean_cfg);
        }
    }

    for fb in DEFAULT_OFFICIAL_MIRRORS {
        let s = (*fb).to_string();
        if !ordered.contains(&s) {
            ordered.push(s);
        }
    }

    Ok((ordered, source))
}

async fn resolve_mirrors(state: &AppState) -> AppResult<(Vec<String>, &'static str)> {
    resolve_mirrors_inner(state, false).await
}

async fn mark_preferred_mirror(base: &str) {
    let mut guard = mirror_cache().write().await;
    if let Some(entry) = guard.as_mut() {
        if let Some(idx) = entry.mirrors.iter().position(|m| m == base) {
            entry.preferred_idx = idx;
        }
    }
}

pub fn require_enabled(state: &AppState) -> AppResult<()> {
    if !state.config.annas_enabled {
        return Err(AppError::NotConfigured(
            "Anna's Archive ist standardmäßig deaktiviert. Zum Aktivieren ANNAS_ENABLED=true in der Konfiguration setzen.".into(),
        ));
    }
    Ok(())
}

/// Validates and normalizes the explicitly configured `ANNAS_BASE_URL` for authenticated
/// member requests. Wikipedia-discovered mirrors are never accepted here.
pub fn configured_member_base(cfg: &crate::config::Config) -> AppResult<String> {
    if !cfg.annas_enabled {
        return Err(AppError::NotConfigured(
            "Anna's Archive ist standardmäßig deaktiviert. Zum Aktivieren ANNAS_ENABLED=true in der Konfiguration setzen.".into(),
        ));
    }
    let raw = cfg
        .annas_base_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            AppError::NotConfigured(
                "Für Anna's-Archive-Mitgliedsfunktionen muss ANNAS_BASE_URL explizit konfiguriert sein.".into(),
            )
        })?;
    let url = Url::parse(raw).map_err(|_| {
        AppError::NotConfigured(
            "ANNAS_BASE_URL muss eine gültige https://-URL mit öffentlichem Host sein.".into(),
        )
    })?;
    if url.scheme() != "https" {
        return Err(AppError::NotConfigured(
            "ANNAS_BASE_URL muss https:// verwenden.".into(),
        ));
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(AppError::NotConfigured(
            "ANNAS_BASE_URL darf keine Zugangsdaten in der URL enthalten.".into(),
        ));
    }
    if url.port() == Some(0) {
        return Err(AppError::NotConfigured(
            "ANNAS_BASE_URL enthält einen ungültigen Port.".into(),
        ));
    }
    match url.host() {
        Some(url::Host::Ipv4(ip)) => {
            if !crate::net::is_public(std::net::IpAddr::V4(ip)) {
                return Err(AppError::NotConfigured(
                    "ANNAS_BASE_URL muss auf einen öffentlichen Host zeigen.".into(),
                ));
            }
        }
        Some(url::Host::Ipv6(ip)) => {
            if !crate::net::is_public(std::net::IpAddr::V6(ip)) {
                return Err(AppError::NotConfigured(
                    "ANNAS_BASE_URL muss auf einen öffentlichen Host zeigen.".into(),
                ));
            }
        }
        Some(url::Host::Domain(d)) => {
            if crate::net::is_blocked_hostname(d) {
                return Err(AppError::NotConfigured(
                    "ANNAS_BASE_URL muss auf einen öffentlichen Host zeigen.".into(),
                ));
            }
        }
        None => {
            return Err(AppError::NotConfigured(
                "ANNAS_BASE_URL enthält keinen gültigen Host.".into(),
            ));
        }
    }
    let normalized = url.origin().ascii_serialization();
    if is_known_retired_mirror(&normalized) {
        return Err(AppError::NotConfigured(
            "ANNAS_BASE_URL verweist auf einen stillgelegten Mirror.".into(),
        ));
    }
    Ok(normalized)
}

/// Returns true only when `base` matches the exact origin of the explicitly configured `ANNAS_BASE_URL`.
pub fn matches_configured_member_host(cfg: &crate::config::Config, base: &str) -> bool {
    let Ok(member_base) = configured_member_base(cfg) else {
        return false;
    };
    let (Ok(expected), Ok(candidate)) = (Url::parse(&member_base), Url::parse(base.trim())) else {
        return false;
    };
    candidate.scheme() == "https"
        && candidate.username().is_empty()
        && candidate.password().is_none()
        && candidate.origin() == expected.origin()
}

/// Removes raw and URL-encoded forms of `secret` from error messages and logs.
pub fn redact_secret(msg: &str, secret: &str) -> String {
    if secret.is_empty() {
        return msg.to_string();
    }
    let mut out = msg.replace(secret, "[REDACTED]");
    let form_encoded: String = url::form_urlencoded::byte_serialize(secret.as_bytes()).collect();
    if !form_encoded.is_empty() && form_encoded != secret {
        out = out.replace(&form_encoded, "[REDACTED]");
    }
    let pct_encoded = percent_encode_all_special(secret);
    if !pct_encoded.is_empty() && pct_encoded != secret && pct_encoded != form_encoded {
        out = out.replace(&pct_encoded, "[REDACTED]");
    }
    out
}

fn percent_encode_all_special(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for b in input.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

fn sanitize_reqwest_err(err: &reqwest::Error, secret: Option<&str>) -> String {
    let without_url = err.to_string();
    let base = if let Some(u) = err.url() {
        let mut scrubbed = u.clone();
        scrubbed.set_query(None);
        scrubbed.set_fragment(None);
        without_url.replace(u.as_str(), scrubbed.as_str())
    } else {
        without_url
    };
    match secret {
        Some(s) => redact_secret(&base, s),
        None => base,
    }
}

/// Builds a dedicated HTTP client for authenticated Anna's Archive requests:
/// automatic redirects are disabled and DNS resolution is guarded by `PublicDnsResolver`.
fn build_member_http_client(cfg: &crate::config::Config) -> AppResult<reqwest::Client> {
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .dns_resolver(std::sync::Arc::new(crate::net::PublicDnsResolver::new(
            cfg.allow_private_urls,
        )))
        .timeout(Duration::from_secs(12))
        .connect_timeout(Duration::from_secs(8))
        .user_agent("Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0")
        .build()
        .map_err(|e| AppError::Internal(e.into()))
}

/// Returns current mirror & fast-download quota status for Tools UI without exposing the secret key.
pub async fn status_info(state: &AppState, force_refresh: bool) -> AppResult<AnnasStatusInfo> {
    if !state.config.annas_enabled {
        return Ok(AnnasStatusInfo {
            enabled: false,
            legacy_config: state.config.annas_legacy_config(),
            fast_download_enabled: false,
            mirror_source: "disabled".into(),
            active_mirror: None,
            mirrors: Vec::new(),
            quota: None,
        });
    }
    let (mirrors, source) = resolve_mirrors_inner(state, force_refresh).await?;
    let quota = quota_cache().read().await.clone();
    let fast_download_enabled =
        state.config.annas_secret_key.is_some() && configured_member_base(&state.config).is_ok();
    Ok(AnnasStatusInfo {
        enabled: true,
        legacy_config: false,
        fast_download_enabled,
        mirror_source: source.into(),
        active_mirror: mirrors.first().cloned(),
        mirrors,
        quota,
    })
}

/// Exchanges the member secret key for a session cookie on `base` via `POST /account/`,
/// strictly restricted to the explicitly configured `ANNAS_BASE_URL` host and with redirects disabled.
async fn session_cookie_for(state: &AppState, base: &str, key: &str) -> Option<String> {
    if !matches_configured_member_host(&state.config, base) {
        return None;
    }
    {
        let guard = session_cache().read().await;
        if let Some(entry) = guard.get(base) {
            if entry.fetched_at.elapsed() < SESSION_TTL {
                return Some(entry.cookie.clone());
            }
        }
    }

    let mut cookie = format!("aa_account_id2={key}");
    if let Ok(no_redir) = build_member_http_client(&state.config) {
        if let Ok(resp) = no_redir
            .post(format!("{base}/account/"))
            .timeout(Duration::from_secs(8))
            .form(&[("key", key)])
            .send()
            .await
        {
            let cookies: Vec<String> = resp
                .headers()
                .get_all(reqwest::header::SET_COOKIE)
                .iter()
                .filter_map(|v| v.to_str().ok())
                .filter_map(|s| s.split(';').next().map(str::trim))
                .filter(|s| s.contains('='))
                .map(str::to_string)
                .collect();
            if !cookies.is_empty() {
                cookie = cookies.join("; ");
            }
        }
    }

    let mut guard = session_cache().write().await;
    guard.insert(
        base.to_string(),
        SessionEntry {
            cookie: cookie.clone(),
            fetched_at: Instant::now(),
        },
    );
    Some(cookie)
}

async fn invalidate_session_cookie(base: &str) {
    session_cache().write().await.remove(base);
}

pub fn build_search_url(base: &str, q: &str, ext: Option<&str>, lang: Option<&str>) -> AppResult<Url> {
    let mut url = Url::parse(&format!("{base}/search")).map_err(|_| AppError::bad("Ungültige Anna's-Archive-URL."))?;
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

pub async fn search(state: &AppState, user_id: i64, q: &str, ext: Option<&str>, lang: Option<&str>) -> AppResult<AnnasSearchResponse> {
    require_enabled(state)?;
    if q.trim().is_empty() {
        return Err(AppError::bad("Bitte einen Suchbegriff angeben."));
    }
    let (mirrors, mirror_source) = resolve_mirrors(state).await?;

    let mut first_blocked_url: Option<String> = None;
    let mut last_err: Option<String> = None;
    let fast_download_enabled =
        state.config.annas_secret_key.is_some() && configured_member_base(&state.config).is_ok();

    for base in &mirrors {
        let Ok(url) = build_search_url(base, q, ext, lang) else { continue };
        let search_url = url.to_string();

        // Send member session cookie ONLY to the explicitly configured ANNAS_BASE_URL host,
        // and disable automatic redirects whenever a Cookie is attached.
        let auth_key = state
            .config
            .annas_secret_key
            .as_deref()
            .filter(|_| matches_configured_member_host(&state.config, base));

        let resp_res = if let Some(key) = auth_key {
            let member_client = build_member_http_client(&state.config)?;
            let mut req = member_client
                .get(url)
                .timeout(Duration::from_secs(12))
                .header("Accept", "text/html,application/xhtml+xml");
            if let Some(cookie) = session_cookie_for(state, base, key).await {
                req = req.header("Cookie", cookie);
            }
            req.send().await
        } else {
            state
                .http
                .get(url)
                .timeout(Duration::from_secs(12))
                .header("Accept", "text/html,application/xhtml+xml")
                .send()
                .await
        };

        let resp = match resp_res {
            Ok(r) => r,
            Err(err) => {
                let safe_err = sanitize_reqwest_err(&err, auth_key);
                tracing::warn!(mirror = %base, error = %safe_err, "Anna's Archive mirror unreachable, trying next");
                last_err = Some(safe_err);
                continue;
            }
        };
        let status = resp.status();
        if auth_key.is_some() && status.is_redirection() {
            tracing::warn!(mirror = %base, status = status.as_u16(), "Anna's Archive authenticated search returned redirect, refusing to follow");
            last_err = Some(format!("HTTP {} (Weiterleitung abgelehnt)", status.as_u16()));
            continue;
        }
        let body = match resp.text().await {
            Ok(b) => b,
            Err(err) => {
                let safe_err = sanitize_reqwest_err(&err, auth_key);
                tracing::warn!(mirror = %base, error = %safe_err, "Anna's Archive body read failed, trying next");
                last_err = Some(safe_err);
                continue;
            }
        };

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
            tracing::info!(mirror = %base, status = status.as_u16(), "Anna's Archive mirror returned browser check");
            invalidate_session_cookie(base).await;
            if first_blocked_url.is_none() {
                first_blocked_url = Some(search_url);
            }
            continue;
        }
        if !status.is_success() {
            tracing::warn!(mirror = %base, status = status.as_u16(), "Anna's Archive mirror non-200, trying next");
            last_err = Some(format!("HTTP {}", status.as_u16()));
            continue;
        }

        mark_preferred_mirror(base).await;
        let mut results = parse_results(&body, base);
        for item in &mut results {
            let md5_sql = format!(
                "SELECT id FROM books b WHERE b.annas_md5 = ? AND {} LIMIT 1",
                crate::visibility::own("b", user_id)
            );
            let by_md5: Option<String> = sqlx::query_scalar(&md5_sql)
                .bind(&item.md5)
                .fetch_optional(&state.db)
                .await
                .ok()
                .flatten();
            if by_md5.is_some() {
                item.existing_book_id = by_md5;
            } else {
                let authors: Vec<String> = item.author.iter().cloned().collect();
                if let Ok(Some(id)) = crate::books::find_duplicate(&state.db, user_id, &item.title, &authors, None).await {
                    item.existing_book_id = Some(id);
                }
            }
        }
        return Ok(AnnasSearchResponse {
            base_url: base.clone(),
            mirror_source: mirror_source.into(),
            mirrors,
            search_url,
            fast_download_enabled,
            results,
        });
    }

    if let Some(blocked_url) = first_blocked_url {
        return Err(AppError::Blocked {
            message: "Anna's Archive verlangt aktuell eine Browser-Prüfung. Öffne die Suche direkt im Browser oder prüfe ANNAS_SECRET_KEY.".into(),
            url: Some(blocked_url),
        });
    }

    Err(AppError::Upstream(format!(
        "Kein Anna's-Archive-Mirror erreichbar ({}).",
        last_err.unwrap_or_else(|| "Timeout".into())
    )))
}

async fn update_quota_cache(raw: &FastDownloadQuotaRaw) -> AnnasQuotaInfo {
    let info = AnnasQuotaInfo {
        downloads_left: raw.downloads_left,
        downloads_per_day: raw.downloads_per_day,
        updated_at: crate::util::now_iso(),
    };
    *quota_cache().write().await = Some(info.clone());
    info
}

#[derive(Debug)]
pub enum FastDownloadOutcome {
    Ready {
        url: Url,
    },
    QuotaExhausted,
}

/// Resolves an authenticated fast download URL via the official member JSON API.
/// Strictly sends `ANNAS_SECRET_KEY` ONLY to the explicitly configured `ANNAS_BASE_URL`
/// (never to Wikipedia-discovered mirrors) and disables automatic redirects.
pub async fn resolve_fast_download_checked(state: &AppState, md5: &str) -> AppResult<FastDownloadOutcome> {
    require_enabled(state)?;
    let member_base = configured_member_base(&state.config)?;
    let key = state.config.annas_secret_key.as_deref().ok_or_else(|| {
        AppError::NotConfigured(
            "Für den direkten Download wird ANNAS_SECRET_KEY (Anna's Archive Member Key) in der Container-Konfiguration benötigt.".into(),
        )
    })?;
    let md5 = md5.trim().to_ascii_lowercase();
    if md5.len() != 32 || !md5.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(AppError::bad("Ungültige MD5-Prüfsumme."));
    }

    let member_client = build_member_http_client(&state.config)?;
    let resp = member_client
        .get(format!("{member_base}/dyn/api/fast_download.json"))
        .timeout(Duration::from_secs(12))
        .query(&[("md5", md5.as_str()), ("key", key)])
        .send()
        .await
        .map_err(|err| {
            let safe = sanitize_reqwest_err(&err, Some(key));
            tracing::warn!(mirror = %member_base, error = %safe, "Anna's Archive fast_download request failed");
            AppError::Upstream(format!("Anna's Archive Fast-Download fehlgeschlagen ({safe})."))
        })?;

    if resp.status().is_redirection() {
        tracing::warn!(
            mirror = %member_base,
            status = resp.status().as_u16(),
            "Anna's Archive fast_download returned redirect; refusing to follow with member key"
        );
        return Err(AppError::Upstream(
            "Anna's Archive Fast-Download wurde weitergeleitet; Weiterleitungen mit Mitgliedsschlüssel sind nicht erlaubt.".into(),
        ));
    }
    if !resp.status().is_success() {
        return Err(AppError::Upstream(format!(
            "Anna's Archive Fast-Download fehlgeschlagen (HTTP {}).",
            resp.status().as_u16()
        )));
    }

    let api_resp = resp.json::<FastDownloadApi>().await.map_err(|err| {
        let safe = sanitize_reqwest_err(&err, Some(key));
        tracing::warn!(mirror = %member_base, error = %safe, "Anna's Archive fast_download JSON parse failed");
        AppError::Upstream(format!("Anna's Archive Fast-Download fehlgeschlagen ({safe})."))
    })?;

    let quota = match api_resp.account_fast_download_info.as_ref() {
        Some(q) => Some(update_quota_cache(q).await),
        None => None,
    };

    if let Some(err) = api_resp.error {
        if err.to_ascii_lowercase().contains("limit") || err.to_ascii_lowercase().contains("quota") {
            return Ok(FastDownloadOutcome::QuotaExhausted);
        }
        let safe_api_err = redact_secret(&err, key);
        return Err(AppError::Upstream(format!("Anna's Archive API: {safe_api_err}")));
    }
    if let Some(raw) = api_resp.download_url {
        mark_preferred_mirror(&member_base).await;
        let url = Url::parse(&raw)
            .map_err(|_| AppError::Upstream("Ungültige Download-URL von Anna's Archive.".into()))?;
        return Ok(FastDownloadOutcome::Ready { url });
    }
    if quota.as_ref().and_then(|q| q.downloads_left) == Some(0) {
        return Ok(FastDownloadOutcome::QuotaExhausted);
    }

    Err(AppError::Upstream(
        "Anna's Archive Fast-Download fehlgeschlagen (keine Download-URL).".into(),
    ))
}

pub async fn resolve_fast_download(state: &AppState, md5: &str) -> AppResult<Url> {
    match resolve_fast_download_checked(state, md5).await? {
        FastDownloadOutcome::Ready { url, .. } => Ok(url),
        FastDownloadOutcome::QuotaExhausted => Err(AppError::Upstream(
            "Anna's Archive Tageslimit (Fast-Downloads) ist aufgebraucht. Bitte morgen erneut versuchen.".into(),
        )),
    }
}

pub struct AutoDownloadedBook {
    pub bytes: Vec<u8>,
    pub format: String,
    pub filename: String,
    pub md5: String,
}

/// Searches Anna's Archive for `query`, ranks matches by `preferred_formats` (e.g. `["mobi", "epub"]`),
/// and sequentially downloads the first working candidate via Fast-Download API.
pub async fn search_and_download_best(
    state: &AppState,
    query: &str,
    preferred_formats: &[&str],
) -> AppResult<Result<AutoDownloadedBook, &'static str>> {
    require_enabled(state)?;
    // Kein Nutzerbezug nötig (nur Trefferliste); 0 passt auf kein Buch.
    let resp = search(state, 0, query, None, None).await?;
    let mut ranked: Vec<(&AnnasSearchResult, usize)> = resp
        .results
        .iter()
        .filter_map(|r| {
            let fmt = r.format.as_deref()?.trim().to_ascii_lowercase();
            let pos = preferred_formats.iter().position(|&p| p == fmt)?;
            Some((r, pos))
        })
        .collect();
    ranked.sort_by_key(|(_, pos)| *pos);

    if ranked.is_empty() {
        return Ok(Err("not_found"));
    }

    for (cand, _) in ranked.into_iter().take(3) {
        let fmt = cand
            .format
            .as_deref()
            .unwrap_or("epub")
            .trim()
            .to_ascii_lowercase();
        match resolve_fast_download_checked(state, &cand.md5).await {
            Ok(FastDownloadOutcome::QuotaExhausted) => return Ok(Err("quota_exhausted")),
            Ok(FastDownloadOutcome::Ready { url, .. }) => {
                let guarded = crate::net::guard_public_url(state, url.as_str()).await?;
                if let Ok((bytes, _)) = crate::net::fetch_limited(state, guarded, state.config.max_upload_bytes).await {
                    if bytes.len() >= 1024 {
                        let safe_title: String = cand
                            .title
                            .chars()
                            .map(|c| if c.is_alphanumeric() || matches!(c, ' ' | '-' | '_') { c } else { '_' })
                            .take(80)
                            .collect();
                        let stem = safe_title.trim();
                        let filename = format!("{}.{fmt}", if stem.is_empty() { &cand.md5 } else { stem });
                        return Ok(Ok(AutoDownloadedBook {
                            bytes,
                            format: fmt,
                            filename,
                            md5: cand.md5.clone(),
                        }));
                    }
                }
            }
            Err(_) => continue,
        }
    }

    Ok(Err("download_failed"))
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_wikipedia_wikitext_infobox_mirrors() {
        let wikitext = r#"
{{Infobox website
| name = Anna's Archive
| logo = Annas-archive.png
| url = {{ubl
  | {{URL|https://annas-archive.pk}}
  | {{URL|annas-archive.gd}}
  | {{URL|https://annas-archive.gl}}
}}
| advertising = No
}}
Historical prose mentioning software.annas-archive.org and annas-archive.org.
"#;
        let mirrors = extract_annas_mirrors_from_wikitext(wikitext);
        assert_eq!(
            mirrors,
            vec![
                "https://annas-archive.pk",
                "https://annas-archive.gd",
                "https://annas-archive.gl",
            ]
        );
    }

    #[test]
    fn parses_wikipedia_html_infobox_mirrors_and_skips_subdomains() {
        let html = r#"
<table class="infobox vcard">
  <tr><th>Founders</th><td>Anna Archivist</td></tr>
  <tr>
    <th>Website</th>
    <td>
      <a href="https://annas-archive.pk/">annas-archive.pk</a><br/>
      <a href="https://annas-archive.gd/">annas-archive.gd</a><br/>
      <a href="https://annas-archive.gl/">annas-archive.gl</a>
      <a href="https://software.annas-archive.org/">code</a>
    </td>
  </tr>
</table>
"#;
        let mirrors = extract_annas_mirrors_from_html(html);
        assert_eq!(
            mirrors,
            vec![
                "https://annas-archive.pk",
                "https://annas-archive.gd",
                "https://annas-archive.gl",
            ]
        );
    }

    #[tokio::test]
    async fn annas_disabled_by_default_makes_zero_network_calls_even_with_legacy_config() {
        let (mut state, uid) = crate::test_support::test_state("annas_off").await;
        assert!(!state.config.annas_enabled);
        assert!(!state.config.annas_legacy_config());

        // Even with legacy key & base URL configured, annas_enabled=false blocks all network calls.
        let mut cfg = (*state.config).clone();
        cfg.annas_secret_key = Some("secret-key".into());
        cfg.annas_base_url = Some("http://127.0.0.1:1".into());
        state.config = std::sync::Arc::new(cfg);
        assert!(state.config.annas_legacy_config());

        let status = status_info(&state, true).await.unwrap();
        assert!(!status.enabled);
        assert!(status.legacy_config);
        assert!(!status.fast_download_enabled);
        assert_eq!(status.mirror_source, "disabled");
        assert!(status.active_mirror.is_none());
        assert!(status.mirrors.is_empty());
        assert!(status.quota.is_none());

        assert!(matches!(
            search(&state, uid, "Kafka", None, None).await,
            Err(AppError::NotConfigured(_))
        ));
        assert!(matches!(
            resolve_fast_download_checked(&state, "0123456789abcdef0123456789abcdef").await,
            Err(AppError::NotConfigured(_))
        ));
        assert!(matches!(
            search_and_download_best(&state, "Kafka", &["epub"]).await,
            Err(AppError::NotConfigured(_))
        ));

        let _ = std::fs::remove_dir_all(&state.config.data_dir);
    }

    #[tokio::test]
    async fn fast_download_refuses_to_send_key_without_explicit_base_url_even_with_cached_wiki_mirrors() {
        let (mut state, _uid) = crate::test_support::test_state("annas_no_base").await;

        // Populate mirror cache as if Wikipedia discovery succeeded.
        {
            let mut guard = mirror_cache().write().await;
            *guard = Some(MirrorCache {
                mirrors: vec!["https://annas-archive.pk".into(), "https://annas-archive.gl".into()],
                preferred_idx: 0,
                fetched_at: Instant::now(),
                ttl: CACHE_TTL_OK,
            });
        }

        let mut cfg = (*state.config).clone();
        cfg.annas_enabled = true;
        cfg.annas_secret_key = Some("super-secret-member-key".into());
        cfg.annas_base_url = None;
        state.config = std::sync::Arc::new(cfg);

        let err = resolve_fast_download_checked(&state, "0123456789abcdef0123456789abcdef")
            .await
            .expect_err("fast_download must refuse without explicit ANNAS_BASE_URL");
        assert!(
            matches!(err, AppError::NotConfigured(ref msg) if msg.contains("ANNAS_BASE_URL")),
            "expected NotConfigured mentioning ANNAS_BASE_URL, got: {err:?}"
        );

        // Wikipedia-discovered mirror must never receive session cookies either.
        assert!(
            session_cookie_for(&state, "https://annas-archive.pk", "super-secret-member-key")
                .await
                .is_none()
        );

        let _ = std::fs::remove_dir_all(&state.config.data_dir);
    }

    #[tokio::test]
    async fn authenticated_host_check_only_matches_explicit_https_public_base_url() {
        let (state, _uid) = crate::test_support::test_state("annas_host_match").await;
        let mut cfg = (*state.config).clone();
        cfg.annas_enabled = true;
        cfg.annas_secret_key = Some("secret".into());

        // Reject http://, credentials, private IP, localhost, retired mirrors
        for bad in [
            "http://annas-archive.gl",
            "https://user:pass@annas-archive.gl",
            "https://127.0.0.1",
            "https://10.0.0.5",
            "https://localhost",
            "https://sub.localhost",
            "https://annas-archive.org",
        ] {
            cfg.annas_base_url = Some(bad.into());
            assert!(
                configured_member_base(&cfg).is_err(),
                "expected {bad} to be rejected by configured_member_base"
            );
        }

        // Valid explicit mirror matches only its exact origin, never other Wikipedia mirrors.
        cfg.annas_base_url = Some("https://annas-archive.gl/some/path".into());
        assert_eq!(configured_member_base(&cfg).unwrap(), "https://annas-archive.gl");
        assert!(matches_configured_member_host(&cfg, "https://annas-archive.gl"));
        assert!(matches_configured_member_host(&cfg, "https://annas-archive.gl/"));
        assert!(!matches_configured_member_host(&cfg, "https://annas-archive.pk"));
        assert!(!matches_configured_member_host(&cfg, "https://annas-archive.gd"));
        assert!(!matches_configured_member_host(&cfg, "http://annas-archive.gl"));
        assert!(!matches_configured_member_host(&cfg, "https://evil.annas-archive.gl"));

        let _ = std::fs::remove_dir_all(&state.config.data_dir);
    }

    #[test]
    fn redact_secret_strips_raw_and_url_encoded_values() {
        let secret = "aa_key+with/special=chars&more";
        let form_encoded: String = url::form_urlencoded::byte_serialize(secret.as_bytes()).collect();
        let raw_msg = format!(
            "error sending request for url (https://annas-archive.gl/dyn/api/fast_download.json?md5=abc&key={form_encoded}) raw={secret}"
        );
        let cleaned = redact_secret(&raw_msg, secret);
        assert!(!cleaned.contains(secret), "raw secret leaked: {cleaned}");
        assert!(!cleaned.contains(&form_encoded), "encoded secret leaked: {cleaned}");
        assert!(cleaned.contains("[REDACTED]"), "expected redaction marker: {cleaned}");
    }

    #[tokio::test]
    async fn member_http_client_does_not_follow_redirects() {
        use std::sync::{
            atomic::{AtomicUsize, Ordering},
            Arc,
        };
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let (state, _uid) = crate::test_support::test_state("annas_no_redir").await;
        let mut cfg = (*state.config).clone();
        cfg.allow_private_urls = true;

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let stolen_hits = Arc::new(AtomicUsize::new(0));
        let stolen_srv = stolen_hits.clone();

        let srv = tokio::spawn(async move {
            while let Ok((mut sock, _)) = listener.accept().await {
                let mut buf = [0u8; 1024];
                let n = sock.read(&mut buf).await.unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]);
                let first_line = req.lines().next().unwrap_or("");
                let resp = if first_line.contains("/stolen") {
                    stolen_srv.fetch_add(1, Ordering::SeqCst);
                    "HTTP/1.1 200 OK\r\nContent-Length: 6\r\n\r\nstolen".to_string()
                } else {
                    format!(
                        "HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:{port}/stolen\r\nContent-Length: 0\r\n\r\n"
                    )
                };
                let _ = sock.write_all(resp.as_bytes()).await;
            }
        });

        let client = build_member_http_client(&cfg).unwrap();
        let resp = client
            .get(format!("http://127.0.0.1:{port}/dyn/api/fast_download.json?key=my-secret"))
            .header("Cookie", "aa_account_id2=my-secret")
            .send()
            .await
            .unwrap();

        assert!(resp.status().is_redirection(), "expected 302 response without following redirect");
        assert_eq!(
            stolen_hits.load(Ordering::SeqCst),
            0,
            "redirect target must never be contacted on authenticated request"
        );

        srv.abort();
        let _ = std::fs::remove_dir_all(&state.config.data_dir);
    }
}
