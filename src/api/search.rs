use axum::{
    body::Body,
    extract::{Extension, Path, Query, State},
    http::{header, StatusCode},
    response::Response,
    Json,
};
use serde::Deserialize;
use tokio::io::AsyncWriteExt;

use crate::{
    auth::CurrentUser,
    covers::MAX_COVER_BYTES,
    error::{AppError, AppResult},
    ingest::{self, IngestOutcome},
    net,
    providers::{self, annas, CoverCandidate, MetadataCandidate, MetadataQuery},
    state::AppState,
    util::{clean, new_id},
};

pub async fn metadata(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Query(q): Query<MetadataQuery>,
) -> AppResult<Json<Vec<MetadataCandidate>>> {
    Ok(Json(providers::search_metadata(&state, Some(user.id), &q).await?))
}

pub async fn isbn(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(isbn): Path<String>,
) -> AppResult<Json<Vec<MetadataCandidate>>> {
    Ok(Json(providers::lookup_isbn(&state, user.id, &isbn).await?))
}

#[derive(Deserialize)]
pub struct CoverSearchQuery {
    q: Option<String>,
    author: Option<String>,
    isbn: Option<String>,
}

pub async fn covers(
    State(state): State<AppState>,
    Query(q): Query<CoverSearchQuery>,
) -> AppResult<Json<Vec<CoverCandidate>>> {
    let query_text = clean(q.q).or_else(|| clean(q.isbn.clone())).ok_or_else(|| {
        AppError::bad("Bitte einen Titel oder eine ISBN für die Cover-Suche angeben.")
    })?;
    let list = providers::search_covers(&state, &query_text, q.author.as_deref(), q.isbn.as_deref()).await?;
    Ok(Json(list))
}

#[derive(Deserialize)]
pub struct ProxyQuery {
    url: String,
}

/// Proxies external cover previews so the frontend stays within a strict `img-src 'self'` CSP
/// and never sends the user's browser IP/referrer to external image hosts.
pub async fn cover_proxy(State(state): State<AppState>, Query(q): Query<ProxyQuery>) -> AppResult<Response> {
    let (bytes, mime) = net::fetch_image(&state, &q.url, MAX_COVER_BYTES.min(8 * 1024 * 1024)).await?;
    let resp = Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, mime)
        .header(header::CACHE_CONTROL, "public, max-age=3600")
        .body(Body::from(bytes))
        .map_err(|e| AppError::Internal(e.into()))?;
    Ok(resp)
}

#[derive(Deserialize)]
pub struct AnnasQuery {
    q: String,
    ext: Option<String>,
    lang: Option<String>,
}

pub async fn annas(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Query(q): Query<AnnasQuery>,
) -> AppResult<Json<annas::AnnasSearchResponse>> {
    annas::require_enabled(&state)?;
    Ok(Json(annas::search(&state, user.id, &q.q, q.ext.as_deref(), q.lang.as_deref()).await?))
}

#[derive(Deserialize, Default)]
pub struct AnnasStatusQuery {
    #[serde(default)]
    pub refresh: Option<bool>,
}

pub async fn annas_status(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Query(q): Query<AnnasStatusQuery>,
) -> AppResult<Json<annas::AnnasStatusInfo>> {
    // Mirror-, Quota- und Schlüsselstatus ist Verwaltungsinfo und nur für den Admin.
    if !state.config.is_admin(&user.username) {
        return Err(AppError::Forbidden(
            "Anna's-Archive-Status ist nur für den Administrator sichtbar.".into(),
        ));
    }
    Ok(Json(annas::status_info(&state, q.refresh.unwrap_or(false)).await?))
}

#[derive(Deserialize)]
pub struct AnnasImportBody {
    pub md5: String,
    pub book_id: Option<String>,
    pub filename: Option<String>,
}

struct TempFileGuard {
    path: Option<std::path::PathBuf>,
}

impl TempFileGuard {
    fn new(path: std::path::PathBuf) -> Self {
        Self { path: Some(path) }
    }

    fn disarm(&mut self) -> std::path::PathBuf {
        self.path.take().expect("TempFileGuard already disarmed")
    }
}

impl Drop for TempFileGuard {
    fn drop(&mut self) {
        if let Some(path) = self.path.take() {
            let _ = std::fs::remove_file(path);
        }
    }
}

pub async fn annas_import(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Json(body): Json<AnnasImportBody>,
) -> AppResult<Json<IngestOutcome>> {
    annas::require_enabled(&state)?;
    let dl_url = annas::resolve_fast_download(&state, &body.md5).await?;
    let checked = net::guard_public_url(&state, dl_url.as_str()).await?;

    let mut resp = state.http.get(checked.clone()).send().await?.error_for_status()?;
    if resp.content_length().is_some_and(|l| l as usize > state.config.max_upload_bytes) {
        return Err(AppError::bad("Die Datei überschreitet das Upload-Limit."));
    }

    let inferred_name = body
        .filename
        .filter(|s| !s.trim().is_empty())
        .or_else(|| {
            resp.headers()
                .get(header::CONTENT_DISPOSITION)
                .and_then(|v| v.to_str().ok())
                .and_then(filename_from_disposition)
        })
        .or_else(|| {
            checked
                .path_segments()
                .and_then(|mut s| s.next_back())
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string())
        })
        .unwrap_or_else(|| format!("{}.epub", body.md5));

    let tmp_path = state.config.tmp_dir().join(format!("aa_{}", new_id()));
    let mut guard = TempFileGuard::new(tmp_path.clone());
    let mut file = tokio::fs::File::create(&tmp_path).await?;
    let mut written: usize = 0;
    while let Some(chunk) = resp.chunk().await? {
        written += chunk.len();
        if written > state.config.max_upload_bytes {
            drop(file);
            return Err(AppError::bad("Die Datei überschreitet das Upload-Limit."));
        }
        file.write_all(&chunk).await?;
    }
    file.flush().await?;
    drop(file);

    let outcome = ingest::ingest_temp_file(
        &state,
        user.id,
        guard.disarm(),
        &inferred_name,
        body.book_id.as_deref(),
        Some(&body.md5),
    )
    .await?;
    Ok(Json(outcome))
}

fn filename_from_disposition(header_val: &str) -> Option<String> {
    for part in header_val.split(';') {
        let p = part.trim();
        if let Some(rest) = p.strip_prefix("filename=") {
            let trimmed = rest.trim_matches('"').trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

// ─── GUTENDEX (PROJECT GUTENBERG PUBLIC-DOMAIN EPUBS) ───

#[derive(Deserialize)]
pub struct GutenbergQuery {
    q: String,
    lang: Option<String>,
}

pub async fn gutenberg(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Query(q): Query<GutenbergQuery>,
) -> AppResult<Json<Vec<providers::gutendex::GutenbergResult>>> {
    Ok(Json(providers::gutendex::search(&state, user.id, &q.q, q.lang.as_deref()).await?))
}

#[derive(Deserialize)]
pub struct GutenbergImportBody {
    pub epub_url: String,
    pub title: Option<String>,
}

pub async fn gutenberg_import(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Json(body): Json<GutenbergImportBody>,
) -> AppResult<Json<IngestOutcome>> {
    let checked = net::guard_public_url(&state, &body.epub_url).await?;
    let host = checked.host_str().unwrap_or("").to_ascii_lowercase();
    if !(host == "gutenberg.org" || host.ends_with(".gutenberg.org")) {
        return Err(AppError::bad("Nur offizielle gutenberg.org EPUB-Links sind für den Direktimport erlaubt."));
    }

    let mut resp = state.http.get(checked).send().await?.error_for_status()?;
    if resp.content_length().is_some_and(|l| l as usize > state.config.max_upload_bytes) {
        return Err(AppError::bad("Die Datei überschreitet das Upload-Limit."));
    }

    let tmp_path = state.config.tmp_dir().join(format!("gt_{}", new_id()));
    let mut guard = TempFileGuard::new(tmp_path.clone());
    let mut file = tokio::fs::File::create(&tmp_path).await?;
    let mut written: usize = 0;
    while let Some(chunk) = resp.chunk().await? {
        written += chunk.len();
        if written > state.config.max_upload_bytes {
            drop(file);
            return Err(AppError::bad("Die Datei überschreitet das Upload-Limit."));
        }
        file.write_all(&chunk).await?;
    }
    file.flush().await?;
    drop(file);

    let filename = body
        .title
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|t| format!("{t}.epub"))
        .unwrap_or_else(|| "gutenberg.epub".into());

    let outcome = ingest::ingest_temp_file(&state, user.id, guard.disarm(), &filename, None, None).await?;
    Ok(Json(outcome))
}

// ─── WIKIPEDIA AUTHOR PROFILE ───

pub async fn author_info(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(name): Path<String>,
) -> AppResult<Json<providers::wikipedia::AuthorInfo>> {
    Ok(Json(providers::wikipedia::author_info(&state, user.id, &name).await?))
}

// ─── SERIES DISCOVERY (WIKIDATA + OPENLIBRARY + LOCAL MATCHING) ───

#[derive(Deserialize)]
pub struct SeriesDiscoverQuery {
    pub book_id: Option<String>,
    pub series: Option<String>,
    pub author: Option<String>,
}

pub async fn series_discover(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Query(q): Query<SeriesDiscoverQuery>,
) -> AppResult<Json<providers::series::SeriesDiscoveryResponse>> {
    if q.book_id.as_deref().map(str::trim).filter(|s| !s.is_empty()).is_none()
        && q.series.as_deref().map(str::trim).filter(|s| !s.is_empty()).is_none()
    {
        return Err(AppError::bad("Bitte ein Buch oder einen Seriennamen angeben."));
    }
    let res = providers::series::discover_series(
        &state,
        user.id,
        q.book_id.as_deref(),
        q.series.as_deref(),
        q.author.as_deref(),
    )
    .await?;
    Ok(Json(res))
}

// ─── BOOK SCORE & WIKIDATA ENRICHMENT (PAKET 4) ───

#[derive(Deserialize, Default)]
pub struct EnrichmentQuery {
    #[serde(default)]
    pub refresh: Option<bool>,
}

pub async fn book_enrichment(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(book_id): Path<String>,
    Query(q): Query<EnrichmentQuery>,
) -> AppResult<Json<providers::enrichment::BookEnrichment>> {
    crate::visibility::ensure_accessible(&state.db, user.id, &book_id).await?;
    let data = providers::enrichment::get_or_fetch_book_enrichment(
        &state,
        &book_id,
        q.refresh.unwrap_or(false),
    )
    .await?;
    Ok(Json(data))
}

#[derive(Deserialize, Default)]
pub struct ScoreQuery {
    pub title: Option<String>,
    pub author: Option<String>,
    pub isbn: Option<String>,
    #[serde(default)]
    pub refresh: Option<bool>,
}

pub async fn book_score(
    State(state): State<AppState>,
    Query(q): Query<ScoreQuery>,
) -> AppResult<Json<providers::enrichment::BookScore>> {
    let score = providers::enrichment::lookup_score(
        &state,
        q.title.as_deref(),
        q.author.as_deref(),
        q.isbn.as_deref(),
        q.refresh.unwrap_or(false),
    )
    .await;
    Ok(Json(score))
}

