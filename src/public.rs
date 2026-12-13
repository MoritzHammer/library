//! Public unauthenticated storefront (currently reading, physical/digital library,
//! wishlist, book suggestions) and authenticated per-user suggestion inbox & profile settings.

use std::{
    net::SocketAddr,
    time::{Duration, Instant},
};

use axum::{
    body::Body,
    extract::{ConnectInfo, Extension, Path, Query, State},
    http::{header, HeaderMap, StatusCode},
    response::Response,
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::{FromRow, SqlitePool};

use crate::{
    auth::CurrentUser,
    books::{self, BookInput, BookSummary},
    covers,
    error::{AppError, AppResult},
    providers::{self, MetadataQuery},
    shelves,
    state::AppState,
    util::{clean, new_id, normalize_isbn, now_iso},
};

const RATE_WINDOW: Duration = Duration::from_secs(600);
const RATE_MAX_REQUESTS: usize = 10;

// ─── PUBLIC DTOs (NO PRIVATE NOTES, NO FILE PATHS, NO EMAILS) ───

#[derive(Debug, Serialize, Clone)]
pub struct PublicUserSummary {
    pub username: String,
    pub display_name: String,
    pub public_profile: bool,
    pub public_wishlist: bool,
    pub accept_suggestions: bool,
    pub reading_count: usize,
    pub library_count: usize,
    pub wishlist_count: usize,
}

#[derive(Debug, Serialize, Clone)]
pub struct PublicBook {
    pub id: String,
    pub title: String,
    pub subtitle: Option<String>,
    pub authors: Vec<String>,
    pub isbn13: Option<String>,
    pub page_count: Option<i64>,
    pub current_page: Option<i64>,
    pub progress_pct: Option<i64>,
    pub published_date: Option<String>,
    pub added_at: String,
    pub series: Option<String>,
    pub series_index: Option<f64>,
    pub genres: Vec<String>,
    pub ownership: String, // "physical" | "digital" | "both" | "library" | "none"
    pub status: String,
    pub rating: Option<i64>,
    pub wishlist_rank: Option<i64>,
    pub wishlist_reserved: bool,
    pub has_cover: bool,
    pub cover_version: i64,
}

#[derive(Debug, Serialize)]
pub struct PublicLibraryResponse {
    pub user: PublicUserSummary,
    pub currently_reading: Vec<PublicBook>,
    pub library: Vec<PublicBook>,
    pub wishlist: Vec<PublicBook>,
}

#[derive(FromRow)]
struct UserRow {
    id: i64,
    username: String,
    display_name: Option<String>,
    public_profile: bool,
    public_wishlist: bool,
    accept_suggestions: bool,
}

fn to_public_book(b: BookSummary, wishlist_reserved: bool) -> PublicBook {
    let progress_pct = match (b.current_page, b.page_count) {
        (Some(cur), Some(total)) if total > 0 => Some(((cur as f64 / total as f64) * 100.0).round().clamp(0.0, 100.0) as i64),
        _ => None,
    };
    PublicBook {
        id: b.id,
        title: b.title,
        subtitle: b.subtitle,
        authors: b.authors,
        isbn13: b.isbn13,
        page_count: b.page_count,
        current_page: b.current_page,
        progress_pct,
        published_date: b.published_date,
        added_at: b.added_at,
        series: b.series,
        series_index: b.series_index,
        genres: b.genres,
        ownership: b.ownership,
        status: b.status,
        rating: b.rating,
        wishlist_rank: b.wishlist_rank,
        wishlist_reserved,
        has_cover: b.has_cover,
        cover_version: b.cover_version,
    }
}

/// Splits a user's non-private catalog into (currently_reading, owned_or_tracked_library, wishlist).
async fn partition_user_catalog(
    db: &SqlitePool,
    user_id: i64,
) -> AppResult<(Vec<PublicBook>, Vec<PublicBook>, Vec<PublicBook>)> {
    let wl_id = shelves::ensure_default_wishlist(db, user_id).await?;
    let all = books::list_own(db, user_id).await?;

    let added_by_user: Vec<String> = sqlx::query_scalar("SELECT id FROM books WHERE added_by = ?")
        .bind(user_id)
        .fetch_all(db)
        .await?;

    let reserved_ids: std::collections::HashSet<String> = sqlx::query_scalar::<_, String>(
        "SELECT book_id FROM wishlist_reservations WHERE owner_user_id = ?",
    )
    .bind(user_id)
    .fetch_all(db)
    .await?
    .into_iter()
    .collect();

    let mut currently_reading = Vec::new();
    let mut library = Vec::new();
    let mut wishlist = Vec::new();

    for b in all {
        if b.is_private {
            continue;
        }
        let on_wishlist = b.shelf_ids.iter().any(|s| s == &wl_id);
        let is_owned = books::is_owned_in_library(&b.ownership);
        let has_ownership = b.ownership != "none";
        let has_activity = b.status != "unread"
            || b.rating.is_some()
            || !b.shelf_ids.is_empty()
            || added_by_user.iter().any(|id| id == &b.id);
        let is_reserved = reserved_ids.contains(&b.id);

        if b.status == "reading" {
            currently_reading.push(to_public_book(b.clone(), false));
        }
        if on_wishlist && !is_owned {
            wishlist.push(to_public_book(b, is_reserved));
        } else if has_ownership || (has_activity && !on_wishlist) {
            let mut pb = to_public_book(b, false);
            if pb.ownership == "none" {
                // Default books without files in the user's catalog to physical for public display clarity.
                pb.ownership = "physical".into();
            }
            library.push(pb);
        }
    }

    // Sort wishlist by priority rank (10 -> 1, unranked last), then newest added.
    wishlist.sort_by(|a, b| {
        b.wishlist_rank
            .unwrap_or(0)
            .cmp(&a.wishlist_rank.unwrap_or(0))
            .then_with(|| b.added_at.cmp(&a.added_at))
            .then_with(|| a.title.to_lowercase().cmp(&b.title.to_lowercase()))
    });

    Ok((currently_reading, library, wishlist))
}

// ─── PUBLIC HANDLERS ───

pub async fn list_public_users(State(state): State<AppState>) -> AppResult<Json<Vec<PublicUserSummary>>> {
    let users: Vec<UserRow> = sqlx::query_as(
        "SELECT id, username, display_name, public_profile, public_wishlist, accept_suggestions
         FROM users
         WHERE public_profile = 1 OR public_wishlist = 1 OR accept_suggestions = 1
         ORDER BY id ASC",
    )
    .fetch_all(&state.db)
    .await?;

    let mut out = Vec::with_capacity(users.len());
    for u in users {
        let (reading, lib, wish) = if u.public_profile || u.public_wishlist {
            partition_user_catalog(&state.db, u.id).await?
        } else {
            (Vec::new(), Vec::new(), Vec::new())
        };
        out.push(PublicUserSummary {
            display_name: u.display_name.clone().filter(|s| !s.trim().is_empty()).unwrap_or_else(|| u.username.clone()),
            username: u.username,
            public_profile: u.public_profile,
            public_wishlist: u.public_wishlist,
            accept_suggestions: u.accept_suggestions,
            reading_count: if u.public_profile { reading.len() } else { 0 },
            library_count: if u.public_profile { lib.len() } else { 0 },
            wishlist_count: if u.public_wishlist { wish.len() } else { 0 },
        });
    }
    Ok(Json(out))
}

pub async fn get_public_library(
    State(state): State<AppState>,
    Path(username): Path<String>,
) -> AppResult<Json<PublicLibraryResponse>> {
    let user: UserRow = sqlx::query_as(
        "SELECT id, username, display_name, public_profile, public_wishlist, accept_suggestions
         FROM users WHERE username = ? COLLATE NOCASE",
    )
    .bind(username.trim())
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;

    if !user.public_profile && !user.public_wishlist && !user.accept_suggestions {
        return Err(AppError::NotFound);
    }

    let (raw_reading, raw_library, raw_wishlist) = partition_user_catalog(&state.db, user.id).await?;
    let currently_reading = if user.public_profile { raw_reading } else { Vec::new() };
    let library = if user.public_profile { raw_library } else { Vec::new() };
    let wishlist = if user.public_wishlist { raw_wishlist } else { Vec::new() };

    let summary = PublicUserSummary {
        display_name: user
            .display_name
            .clone()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| user.username.clone()),
        username: user.username,
        public_profile: user.public_profile,
        public_wishlist: user.public_wishlist,
        accept_suggestions: user.accept_suggestions,
        reading_count: currently_reading.len(),
        library_count: library.len(),
        wishlist_count: wishlist.len(),
    };

    Ok(Json(PublicLibraryResponse {
        user: summary,
        currently_reading,
        library,
        wishlist,
    }))
}

#[derive(Debug, Serialize)]
pub struct PublicBookDetail {
    pub user: PublicUserSummary,
    pub id: String,
    pub title: String,
    pub subtitle: Option<String>,
    pub authors: Vec<String>,
    pub description: Option<String>,
    pub publisher: Option<String>,
    pub published_date: Option<String>,
    pub language: Option<String>,
    pub isbn13: Option<String>,
    pub page_count: Option<i64>,
    pub current_page: Option<i64>,
    pub progress_pct: Option<i64>,
    pub series: Option<String>,
    pub series_index: Option<f64>,
    pub genres: Vec<String>,
    pub ownership: String,
    pub status: String,
    pub rating: Option<i64>,
    pub on_wishlist: bool,
    pub wishlist_rank: Option<i64>,
    pub wishlist_reserved: bool,
    pub has_cover: bool,
    pub cover_version: i64,
    pub series_books: Vec<PublicBook>,
}

pub async fn get_public_book(
    State(state): State<AppState>,
    Path((username, book_id)): Path<(String, String)>,
) -> AppResult<Json<PublicBookDetail>> {
    let user: UserRow = sqlx::query_as(
        "SELECT id, username, display_name, public_profile, public_wishlist, accept_suggestions
         FROM users WHERE username = ? COLLATE NOCASE",
    )
    .bind(username.trim())
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;

    if !user.public_profile && !user.public_wishlist {
        return Err(AppError::NotFound);
    }

    let (raw_reading, raw_library, raw_wishlist) = partition_user_catalog(&state.db, user.id).await?;
    let currently_reading = if user.public_profile { raw_reading } else { Vec::new() };
    let library = if user.public_profile { raw_library } else { Vec::new() };
    let wishlist = if user.public_wishlist { raw_wishlist } else { Vec::new() };

    let in_wishlist = wishlist.iter().find(|b| b.id == book_id).cloned();
    let in_library = library
        .iter()
        .find(|b| b.id == book_id)
        .or_else(|| currently_reading.iter().find(|b| b.id == book_id))
        .cloned();

    let Some(pub_book) = in_library.clone().or_else(|| in_wishlist.clone()) else {
        return Err(AppError::NotFound);
    };

    // Fetch public-safe rich fields (description, publisher, language) directly from `books` (never private notes/files).
    #[derive(FromRow)]
    struct BookExtra {
        description: Option<String>,
        publisher: Option<String>,
        language: Option<String>,
    }
    let extra: BookExtra = sqlx::query_as(
        "SELECT description, publisher, language FROM books WHERE id = ?",
    )
    .bind(&book_id)
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;

    let series_books: Vec<PublicBook> = if let Some(ref sname) = pub_book.series {
        let mut related: Vec<PublicBook> = library
            .iter()
            .chain(wishlist.iter())
            .filter(|b| b.id != book_id && b.series.as_deref().is_some_and(|s| s.eq_ignore_ascii_case(sname)))
            .cloned()
            .collect();
        related.sort_by(|a, b| {
            a.series_index
                .unwrap_or(9999.0)
                .partial_cmp(&b.series_index.unwrap_or(9999.0))
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| a.title.to_lowercase().cmp(&b.title.to_lowercase()))
        });
        related
    } else {
        Vec::new()
    };

    let summary = PublicUserSummary {
        display_name: user
            .display_name
            .clone()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| user.username.clone()),
        username: user.username,
        public_profile: user.public_profile,
        public_wishlist: user.public_wishlist,
        accept_suggestions: user.accept_suggestions,
        reading_count: currently_reading.len(),
        library_count: library.len(),
        wishlist_count: wishlist.len(),
    };

    Ok(Json(PublicBookDetail {
        user: summary,
        id: pub_book.id,
        title: pub_book.title,
        subtitle: pub_book.subtitle,
        authors: pub_book.authors,
        description: extra.description,
        publisher: extra.publisher,
        published_date: pub_book.published_date,
        language: extra.language,
        isbn13: pub_book.isbn13,
        page_count: pub_book.page_count,
        current_page: pub_book.current_page,
        progress_pct: pub_book.progress_pct,
        series: pub_book.series,
        series_index: pub_book.series_index,
        genres: pub_book.genres,
        ownership: pub_book.ownership,
        status: pub_book.status,
        rating: pub_book.rating,
        on_wishlist: in_wishlist.is_some(),
        wishlist_rank: in_wishlist.as_ref().and_then(|w| w.wishlist_rank).or(pub_book.wishlist_rank),
        wishlist_reserved: in_wishlist.as_ref().is_some_and(|w| w.wishlist_reserved),
        has_cover: pub_book.has_cover,
        cover_version: pub_book.cover_version,
        series_books,
    }))
}

#[derive(Deserialize, Default)]
pub struct PublicCoverQuery {
    pub size: Option<String>,
}

pub async fn get_public_cover(
    State(state): State<AppState>,
    Path(book_id): Path<String>,
    Query(q): Query<PublicCoverQuery>,
) -> AppResult<Response> {
    // Only serve cover publicly if:
    // 1. No user has explicitly marked the book private, OR at least one user publicly
    //    displays this specific book on their public profile / public wishlist with is_private = 0,
    // 2. And specifically: it must actually appear on a public profile (owned/reading/has files)
    //    or on a public wishlist shelf (not just exist in the DB).
    let visible: Option<i64> = sqlx::query_scalar(
        "SELECT 1 FROM books b
         WHERE b.id = ? AND b.has_cover = 1
           AND NOT EXISTS (
               SELECT 1 FROM reading_states rs_priv
               WHERE rs_priv.book_id = b.id AND rs_priv.is_private = 1
           )
           AND (
               EXISTS (
                   SELECT 1 FROM users u
                   LEFT JOIN reading_states rs ON rs.user_id = u.id AND rs.book_id = b.id
                   WHERE u.public_profile = 1
                     AND COALESCE(rs.is_private, 0) = 0
                     AND (
                         b.added_by = u.id
                         OR COALESCE(rs.ownership, 'none') != 'none'
                         OR COALESCE(rs.status, 'unread') != 'unread'
                         OR rs.rating IS NOT NULL
                         OR EXISTS (SELECT 1 FROM book_files bf WHERE bf.book_id = b.id)
                         OR EXISTS (
                             SELECT 1 FROM shelf_books sb
                             JOIN shelves s ON s.id = sb.shelf_id
                             WHERE sb.book_id = b.id AND s.user_id = u.id
                         )
                     )
               )
               OR EXISTS (
                   SELECT 1 FROM users u
                   JOIN shelves s ON s.user_id = u.id
                       AND (s.is_default = 1 OR LOWER(TRIM(s.name)) = 'wunschliste')
                   JOIN shelf_books sb ON sb.shelf_id = s.id AND sb.book_id = b.id
                   LEFT JOIN reading_states rs ON rs.user_id = u.id AND rs.book_id = b.id
                   WHERE u.public_wishlist = 1
                     AND COALESCE(rs.is_private, 0) = 0
               )
           )
         LIMIT 1",
    )
    .bind(&book_id)
    .fetch_optional(&state.db)
    .await?;
    if visible.is_none() {
        return Err(AppError::NotFound);
    }

    let thumb = q.size.as_deref() != Some("full");
    let data = covers::read_cover_bytes(&state, &book_id, thumb).await?;
    Ok(Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "image/jpeg")
        .header(header::CACHE_CONTROL, "public, max-age=86400")
        .body(Body::from(data))
        .unwrap())
}

#[derive(Deserialize)]
pub struct PublicSearchParams {
    pub q: String,
}

pub async fn public_search(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Query(params): Query<PublicSearchParams>,
) -> AppResult<Json<Value>> {
    let ip = client_ip_key(&state, &headers, peer);
    check_rate_limit_bucket(&state, &format!("pubsearch:{ip}"), 30).await?;

    let q = params.q.trim().to_string();
    if q.chars().count() < 2 {
        return Err(AppError::bad("Bitte mindestens 2 Zeichen für die Suche eingeben."));
    }
    let resp = providers::search_metadata(
        &state,
        None,
        &MetadataQuery {
            q: Some(q),
            title: None,
            author: None,
            isbn: None,
            subject: None,
            lang: None,
        },
    )
    .await?;
    // Strip internal library check IDs so visitors only get clean public search results.
    let items: Vec<Value> = resp
        .into_iter()
        .take(8)
        .map(|it| {
            json!({
                "title": it.title,
                "authors": it.authors,
                "isbn13": it.isbn13,
                "publisher": it.publisher,
                "published_date": it.published_date,
                "page_count": it.page_count,
                "cover_url": it.cover_url,
                "source": it.source,
            })
        })
        .collect();
    Ok(Json(json!({ "items": items })))
}

#[derive(Debug, Deserialize)]
pub struct SubmitSuggestionInput {
    pub target_username: String,
    pub suggester_name: String,
    pub title: String,
    #[serde(default)]
    pub author: Option<String>,
    #[serde(default)]
    pub isbn: Option<String>,
    #[serde(default)]
    pub cover_url: Option<String>,
    #[serde(default)]
    pub page_count: Option<i64>,
    #[serde(default)]
    pub publisher: Option<String>,
    #[serde(default)]
    pub published_date: Option<String>,
    #[serde(default)]
    pub message: Option<String>,
    /// Anti-spam honeypot field (must remain empty).
    #[serde(default)]
    pub website: Option<String>,
}

fn client_ip_key(state: &AppState, headers: &HeaderMap, peer: SocketAddr) -> String {
    let peer_ip = peer.ip().to_canonical();
    let trust_forwarded = state.config.trusted_proxies.is_empty()
        || state.config.trusted_proxies.iter().any(|net| net.contains(&peer_ip));
    if trust_forwarded {
        if let Some(xff) = headers.get("x-forwarded-for").and_then(|v| v.to_str().ok()) {
            if let Some(first) = xff.split(',').next().map(str::trim).filter(|s| !s.is_empty()) {
                return first.to_string();
            }
        }
    }
    peer_ip.to_string()
}

async fn check_rate_limit_bucket(state: &AppState, bucket: &str, max_reqs: usize) -> AppResult<()> {
    let now = Instant::now();
    let mut map = state.suggestion_limiter.write().await;
    let list = map.entry(bucket.to_string()).or_default();
    list.retain(|&ts| now.duration_since(ts) < RATE_WINDOW);
    if list.len() >= max_reqs {
        return Err(AppError::bad(
            "Zu viele Anfragen in kurzer Zeit. Bitte versuche es in ein paar Minuten erneut.",
        ));
    }
    list.push(now);
    Ok(())
}

async fn check_rate_limit(state: &AppState, ip: &str) -> AppResult<()> {
    check_rate_limit_bucket(state, ip, RATE_MAX_REQUESTS).await
}

pub async fn create_suggestion_in_db(
    db: &SqlitePool,
    input: SubmitSuggestionInput,
) -> AppResult<SuggestionRecord> {
    if input.website.as_deref().is_some_and(|w| !w.trim().is_empty()) {
        return Err(AppError::bad("Ungültige Anfrage."));
    }

    let suggester_name = input.suggester_name.trim().to_string();
    if suggester_name.chars().count() < 2 || suggester_name.chars().count() > 80 {
        return Err(AppError::bad(
            "Bitte gib deinen Namen an (2 bis 80 Zeichen), um einen Vorschlag einzureichen.",
        ));
    }

    let title = input.title.trim().to_string();
    if title.is_empty() || title.chars().count() > 200 {
        return Err(AppError::bad("Bitte gib einen gültigen Buchtitel an."));
    }

    let target: UserRow = sqlx::query_as(
        "SELECT id, username, display_name, public_profile, public_wishlist, accept_suggestions
         FROM users WHERE username = ? COLLATE NOCASE",
    )
    .bind(input.target_username.trim())
    .fetch_optional(db)
    .await?
    .ok_or_else(|| AppError::bad("Der gewählte Benutzer existiert nicht."))?;

    if !target.accept_suggestions {
        return Err(AppError::bad("Dieser Benutzer nimmt aktuell keine Buchvorschläge an."));
    }

    let author = clean(input.author).map(|s| s.chars().take(160).collect::<String>());
    let isbn13 = clean(input.isbn)
        .as_deref()
        .and_then(normalize_isbn)
        .map(|(i13, _)| i13);
    let cover_url = clean(input.cover_url).filter(|u| u.starts_with("http://") || u.starts_with("https://"));
    let page_count = input.page_count.filter(|&p| (1..=50_000).contains(&p));
    let publisher = clean(input.publisher).map(|s| s.chars().take(120).collect::<String>());
    let published_date = clean(input.published_date).map(|s| s.chars().take(32).collect::<String>());
    let message = clean(input.message).map(|s| s.chars().take(600).collect::<String>());

    let id = new_id();
    let now = now_iso();
    sqlx::query(
        "INSERT INTO book_suggestions
            (id, target_user_id, suggester_name, title, author, isbn13, cover_url, page_count,
             publisher, published_date, message, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)",
    )
    .bind(&id)
    .bind(target.id)
    .bind(&suggester_name)
    .bind(&title)
    .bind(&author)
    .bind(&isbn13)
    .bind(&cover_url)
    .bind(page_count)
    .bind(&publisher)
    .bind(&published_date)
    .bind(&message)
    .bind(&now)
    .execute(db)
    .await?;

    Ok(SuggestionRecord {
        id,
        suggester_name,
        title,
        author,
        isbn13,
        cover_url,
        page_count,
        publisher,
        published_date,
        message,
        status: "pending".into(),
        accepted_book_id: None,
        created_at: now,
        resolved_at: None,
    })
}

pub async fn submit_suggestion(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(input): Json<SubmitSuggestionInput>,
) -> AppResult<(StatusCode, Json<SuggestionRecord>)> {
    let ip = client_ip_key(&state, &headers, peer);
    check_rate_limit(&state, &ip).await?;
    let created = create_suggestion_in_db(&state.db, input).await?;
    Ok((StatusCode::CREATED, Json(created)))
}

// ─── AUTHENTICATED SUGGESTION INBOX & USER PROFILE SETTINGS ───

#[derive(Debug, Serialize, FromRow)]
pub struct SuggestionRecord {
    pub id: String,
    pub suggester_name: String,
    pub title: String,
    pub author: Option<String>,
    pub isbn13: Option<String>,
    pub cover_url: Option<String>,
    pub page_count: Option<i64>,
    pub publisher: Option<String>,
    pub published_date: Option<String>,
    pub message: Option<String>,
    pub status: String,
    pub accepted_book_id: Option<String>,
    pub created_at: String,
    pub resolved_at: Option<String>,
}

pub async fn list_my_suggestions(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
) -> AppResult<Json<Vec<SuggestionRecord>>> {
    let rows: Vec<SuggestionRecord> = sqlx::query_as(
        "SELECT id, suggester_name, title, author, isbn13, cover_url, page_count,
                publisher, published_date, message, status, accepted_book_id, created_at, resolved_at
         FROM book_suggestions
         WHERE target_user_id = ?
         ORDER BY CASE status WHEN 'pending' THEN 0 WHEN 'accepted' THEN 1 ELSE 2 END, created_at DESC",
    )
    .bind(user.id)
    .fetch_all(&state.db)
    .await?;
    Ok(Json(rows))
}

#[derive(Debug, Deserialize)]
pub struct AcceptSuggestionBody {
    #[serde(default = "default_true")]
    pub add_to_wishlist: bool,
    #[serde(default)]
    pub ownership: Option<String>,
}

fn default_true() -> bool {
    true
}

pub async fn accept_suggestion_in_db(
    state: &AppState,
    user_id: i64,
    suggestion_id: &str,
    body: AcceptSuggestionBody,
) -> AppResult<Value> {
    let row: SuggestionRecord = sqlx::query_as(
        "SELECT id, suggester_name, title, author, isbn13, cover_url, page_count,
                publisher, published_date, message, status, accepted_book_id, created_at, resolved_at
         FROM book_suggestions WHERE id = ? AND target_user_id = ?",
    )
    .bind(suggestion_id)
    .bind(user_id)
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;

    let authors: Vec<String> = row
        .author
        .as_deref()
        .unwrap_or("")
        .split([',', ';'])
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect();

    let existing_id = books::find_duplicate(&state.db, user_id, &row.title, &authors, row.isbn13.as_deref()).await?;

    let book_id = if let Some(id) = existing_id {
        id
    } else {
        let input = BookInput {
            title: row.title.clone(),
            authors,
            isbn13: row.isbn13.clone(),
            publisher: row.publisher.clone(),
            published_date: row.published_date.clone(),
            page_count: row.page_count,
            page_count_source: row.page_count.map(|_| "metadata".into()),
            cover_url: row.cover_url.clone(),
            ..Default::default()
        }
        .normalized()?;
        let mut tx = state.db.begin().await?;
        let id = books::insert(&mut tx, &input, user_id).await?;
        tx.commit().await?;

        let st = state.clone();
        let bid = id.clone();
        let preferred: Vec<String> = row.cover_url.clone().into_iter().collect();
        let title_clone = row.title.clone();
        let first_author = input.authors.first().cloned();
        let isbn_clone = row.isbn13.clone();
        tokio::spawn(async move {
            let _ = covers::resolve_and_store_cover(
                &st,
                &bid,
                &preferred,
                &title_clone,
                first_author.as_deref(),
                isbn_clone.as_deref(),
            )
            .await;
        });
        id
    };

    if let Some(ref own) = body.ownership {
        if !own.trim().is_empty() && own != "none" {
            let _ = books::set_ownership(&state.db, user_id, &book_id, own).await;
        }
    }
    if body.add_to_wishlist {
        let wl_id = shelves::ensure_default_wishlist(&state.db, user_id).await?;
        let _ = sqlx::query(
            "INSERT OR IGNORE INTO shelf_books (shelf_id, book_id, added_at) VALUES (?, ?, ?)",
        )
        .bind(&wl_id)
        .bind(&book_id)
        .bind(now_iso())
        .execute(&state.db)
        .await;
    }

    // Store who recommended the book in notes if the user has no notes yet.
    let rec_note = match row.message.as_deref() {
        Some(m) => format!("Empfohlen von {}: {}", row.suggester_name, m),
        None => format!("Empfohlen von {}", row.suggester_name),
    };
    let _ = sqlx::query(
        "INSERT INTO reading_states (user_id, book_id, status, notes, updated_at)
         VALUES (?, ?, 'unread', ?, ?)
         ON CONFLICT(user_id, book_id) DO UPDATE SET
            notes = COALESCE(reading_states.notes, excluded.notes),
            updated_at = excluded.updated_at",
    )
    .bind(user_id)
    .bind(&book_id)
    .bind(&rec_note)
    .bind(now_iso())
    .execute(&state.db)
    .await;

    sqlx::query(
        "UPDATE book_suggestions SET status = 'accepted', accepted_book_id = ?, resolved_at = ?
         WHERE id = ? AND target_user_id = ?",
    )
    .bind(&book_id)
    .bind(now_iso())
    .bind(suggestion_id)
    .bind(user_id)
    .execute(&state.db)
    .await?;

    Ok(json!({ "status": "accepted", "book_id": book_id }))
}

pub async fn accept_suggestion(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(id): Path<String>,
    Json(body): Json<AcceptSuggestionBody>,
) -> AppResult<Json<Value>> {
    Ok(Json(accept_suggestion_in_db(&state, user.id, &id, body).await?))
}

pub async fn dismiss_suggestion(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(id): Path<String>,
) -> AppResult<StatusCode> {
    let res = sqlx::query(
        "UPDATE book_suggestions SET status = 'dismissed', resolved_at = ?
         WHERE id = ? AND target_user_id = ?",
    )
    .bind(now_iso())
    .bind(&id)
    .bind(user.id)
    .execute(&state.db)
    .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    Ok(StatusCode::NO_CONTENT)
}

pub async fn delete_suggestion(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(id): Path<String>,
) -> AppResult<StatusCode> {
    let res = sqlx::query("DELETE FROM book_suggestions WHERE id = ? AND target_user_id = ?")
        .bind(&id)
        .bind(user.id)
        .execute(&state.db)
        .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Debug, Deserialize)]
pub struct UserSettingsInput {
    #[serde(default)]
    pub display_name: Option<String>,
    #[serde(default)]
    pub public_profile: Option<bool>,
    #[serde(default)]
    pub public_wishlist: Option<bool>,
    #[serde(default)]
    pub accept_suggestions: Option<bool>,
}

pub async fn update_my_settings(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Json(input): Json<UserSettingsInput>,
) -> AppResult<Json<Value>> {
    if let Some(dn) = input.display_name {
        let trimmed = dn.trim().chars().take(60).collect::<String>();
        let val = if trimmed.is_empty() { None } else { Some(trimmed) };
        sqlx::query("UPDATE users SET display_name = ? WHERE id = ?")
            .bind(val)
            .bind(user.id)
            .execute(&state.db)
            .await?;
    }
    if let Some(pp) = input.public_profile {
        sqlx::query("UPDATE users SET public_profile = ? WHERE id = ?")
            .bind(pp)
            .bind(user.id)
            .execute(&state.db)
            .await?;
    }
    if let Some(pw) = input.public_wishlist {
        sqlx::query("UPDATE users SET public_wishlist = ? WHERE id = ?")
            .bind(pw)
            .bind(user.id)
            .execute(&state.db)
            .await?;
    }
    if let Some(acc) = input.accept_suggestions {
        sqlx::query("UPDATE users SET accept_suggestions = ? WHERE id = ?")
            .bind(acc)
            .bind(user.id)
            .execute(&state.db)
            .await?;
    }
    let row: UserRow = sqlx::query_as(
        "SELECT id, username, display_name, public_profile, public_wishlist, accept_suggestions FROM users WHERE id = ?",
    )
    .bind(user.id)
    .fetch_one(&state.db)
    .await?;
    Ok(Json(json!({
        "username": row.username,
        "display_name": row.display_name,
        "public_profile": row.public_profile,
        "public_wishlist": row.public_wishlist,
        "accept_suggestions": row.accept_suggestions,
    })))
}

#[derive(Debug, Deserialize, Default)]
pub struct ReserveWishlistInput {
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub note: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct CancelReserveQuery {
    pub token: String,
}

/// Public visitor reserves a wishlist book as "Already bought / gift" without spoiling the owner.
pub async fn reserve_wishlist_book(
    State(state): State<AppState>,
    Path((username, book_id)): Path<(String, String)>,
    Json(input): Json<ReserveWishlistInput>,
) -> AppResult<(StatusCode, Json<Value>)> {
    let user: UserRow = sqlx::query_as(
        "SELECT id, username, display_name, public_profile, public_wishlist, accept_suggestions
         FROM users WHERE username = ? COLLATE NOCASE",
    )
    .bind(username.trim())
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;

    if !user.public_wishlist {
        return Err(AppError::NotFound);
    }

    // Verify book is actually on the user's non-private public wishlist.
    let (_, _, wishlist) = partition_user_catalog(&state.db, user.id).await?;
    let Some(target) = wishlist.into_iter().find(|b| b.id == book_id) else {
        return Err(AppError::NotFound);
    };
    if target.wishlist_reserved {
        return Err(AppError::bad("Dieses Buch wurde bereits als Geschenk reserviert."));
    }

    let id = new_id();
    let cancel_token = new_id();
    let name = clean(input.name).map(|s| s.chars().take(80).collect::<String>());
    let note = clean(input.note).map(|s| s.chars().take(300).collect::<String>());
    let now = now_iso();

    sqlx::query(
        "INSERT INTO wishlist_reservations (id, owner_user_id, book_id, reserved_by_name, note, cancel_token, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(user.id)
    .bind(&book_id)
    .bind(&name)
    .bind(&note)
    .bind(&cancel_token)
    .bind(&now)
    .execute(&state.db)
    .await
    .map_err(|_| AppError::bad("Dieses Buch wurde bereits als Geschenk reserviert."))?;

    Ok((
        StatusCode::CREATED,
        Json(json!({
            "reserved": true,
            "book_id": book_id,
            "cancel_token": cancel_token,
        })),
    ))
}

/// Visitor can undo their own reservation using the cancel_token saved in their browser.
pub async fn cancel_wishlist_reservation(
    State(state): State<AppState>,
    Path((username, book_id)): Path<(String, String)>,
    Query(q): Query<CancelReserveQuery>,
) -> AppResult<StatusCode> {
    let owner_id: Option<i64> = sqlx::query_scalar(
        "SELECT id FROM users WHERE username = ? COLLATE NOCASE",
    )
    .bind(username.trim())
    .fetch_optional(&state.db)
    .await?;
    let Some(uid) = owner_id else {
        return Err(AppError::NotFound);
    };
    let res = sqlx::query(
        "DELETE FROM wishlist_reservations WHERE owner_user_id = ? AND book_id = ? AND cancel_token = ?",
    )
    .bind(uid)
    .bind(&book_id)
    .bind(q.token.trim())
    .execute(&state.db)
    .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::bad("Reservierung konnte nicht aufgehoben werden (ungültiger Code)."));
    }
    Ok(StatusCode::NO_CONTENT)
}

/// Owner can reset all old gift reservations (e.g. after birthday/Christmas) without ever revealing who reserved what.
pub async fn clear_my_wishlist_reservations(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
) -> AppResult<Json<Value>> {
    let res = sqlx::query("DELETE FROM wishlist_reservations WHERE owner_user_id = ?")
        .bind(user.id)
        .execute(&state.db)
        .await?;
    Ok(Json(json!({ "cleared": res.rows_affected() })))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    use sqlx::sqlite::SqlitePoolOptions;

    async fn test_state() -> (AppState, i64, i64) {
        let db = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::migrate!("./migrations").run(&db).await.unwrap();

        let u1: i64 = sqlx::query_scalar(
            "INSERT INTO users (username, display_name) VALUES ('moritz', 'Moritz') RETURNING id",
        )
        .fetch_one(&db)
        .await
        .unwrap();
        let u2: i64 = sqlx::query_scalar(
            "INSERT INTO users (username, display_name) VALUES ('anna', 'Anna') RETURNING id",
        )
        .fetch_one(&db)
        .await
        .unwrap();

        shelves::ensure_default_wishlist(&db, u1).await.unwrap();
        shelves::ensure_default_wishlist(&db, u2).await.unwrap();

        let cfg = crate::config::Config {
            bind_addr: "127.0.0.1:0".into(),
            data_dir: std::env::temp_dir().join("lib_pub_unit_test"),
            database_url: "sqlite::memory:".into(),
            auth_mode: crate::config::AuthMode::None,
            header_user: axum::http::HeaderName::from_static("remote-user"),
            header_name: axum::http::HeaderName::from_static("remote-name"),
            header_email: axum::http::HeaderName::from_static("remote-email"),
            default_user: "moritz".into(),
            admin_user: "moritz".into(),
            trusted_proxies: Vec::new(),
            google_api_key: None,
            annas_enabled: false,
            annas_base_url: None,
            annas_secret_key: None,
            max_upload_bytes: 1024 * 1024,
            page_chars: 1800,
            allow_private_urls: false,
            ingest_interval_secs: 0,
            opds_token: None,
            hardcover_api_key: None,
            koreader_sync_key: None,
            public_drops_pin: None,
            public_drops_allow_anonymous: false,
            ebook_convert_bin: None,
        };
        let state = AppState {
            db,
            config: Arc::new(cfg),
            http: reqwest::Client::new(),
            user_cache: Arc::default(),
            suggestion_limiter: Arc::default(),
            cover_semaphore: Arc::new(tokio::sync::Semaphore::new(2)),
            circle_tx: tokio::sync::broadcast::channel(16).0,
        };
        (state, u1, u2)
    }

    #[tokio::test]
    async fn suggestions_require_name_and_isolate_multi_users() {
        let (state, u1, u2) = test_state().await;

        // 1. Missing suggester_name must fail!
        let err = create_suggestion_in_db(
            &state.db,
            SubmitSuggestionInput {
                target_username: "moritz".into(),
                suggester_name: " ".into(),
                title: "Hyperion".into(),
                author: Some("Dan Simmons".into()),
                isbn: None,
                cover_url: None,
                page_count: Some(482),
                publisher: None,
                published_date: None,
                message: None,
                website: None,
            },
        )
        .await;
        assert!(err.is_err());

        // 2. Valid suggestion targeted at 'moritz'
        let created = create_suggestion_in_db(
            &state.db,
            SubmitSuggestionInput {
                target_username: "moritz".into(),
                suggester_name: "Lukas".into(),
                title: "Hyperion".into(),
                author: Some("Dan Simmons".into()),
                isbn: None,
                cover_url: None,
                page_count: Some(482),
                publisher: None,
                published_date: None,
                message: Some("Grandioser Sci-Fi-Klassiker!".into()),
                website: None,
            },
        )
        .await
        .unwrap();

        // Anna must NOT see Moritz's suggestion
        let anna_count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM book_suggestions WHERE target_user_id = ?",
        )
        .bind(u2)
        .fetch_one(&state.db)
        .await
        .unwrap();
        assert_eq!(anna_count, 0);

        // Moritz accepts suggestion directly onto his default Wunschliste
        let res = accept_suggestion_in_db(
            &state,
            u1,
            &created.id,
            AcceptSuggestionBody { add_to_wishlist: true, ownership: None },
        )
        .await
        .unwrap();
        assert_eq!(res["status"], "accepted");

        // Verify it now shows up in Moritz's public wishlist and NOT Anna's
        let (_, m_lib, m_wish) = partition_user_catalog(&state.db, u1).await.unwrap();
        let (_, a_lib, a_wish) = partition_user_catalog(&state.db, u2).await.unwrap();
        assert_eq!(m_wish.len(), 1);
        assert_eq!(m_wish[0].title, "Hyperion");
        assert_eq!(m_lib.len(), 0);
        assert_eq!(a_wish.len(), 0);
        assert_eq!(a_lib.len(), 0);

        // Mark Hyperion as physical for Moritz -> moves from wishlist to public physical library!
        books::set_ownership(&state.db, u1, res["book_id"].as_str().unwrap(), "physical")
            .await
            .unwrap();
        let (_, m_lib2, m_wish2) = partition_user_catalog(&state.db, u1).await.unwrap();
        assert_eq!(m_lib2.len(), 1);
        assert_eq!(m_lib2[0].ownership, "physical");
        assert_eq!(m_wish2.len(), 0);
    }

    #[tokio::test]
    async fn public_cover_respects_privacy_and_serves_public_books() {
        let (state, u1, u2) = test_state().await;
        std::fs::create_dir_all(state.config.covers_dir()).unwrap();

        let now = now_iso();
        let b_pub = new_id();
        let b_wish = new_id();
        let b_priv = new_id();

        for (id, title) in [(&b_pub, "Öffentlich"), (&b_wish, "Wunsch"), (&b_priv, "Privat")] {
            sqlx::query(
                "INSERT INTO books (id, title, has_cover, cover_version, added_by, created_at, updated_at)
                 VALUES (?, ?, 1, 1, ?, ?, ?)",
            )
            .bind(id)
            .bind(title)
            .bind(u1)
            .bind(&now)
            .bind(&now)
            .execute(&state.db)
            .await
            .unwrap();
            std::fs::write(covers::cover_path(&state, id, true), b"\xff\xd8\xff\xd9").unwrap();
        }

        // Put b_wish on u1's wishlist (with u1's profile disabled, wishlist enabled).
        let wl_id = shelves::ensure_default_wishlist(&state.db, u1).await.unwrap();
        sqlx::query("INSERT INTO shelf_books (shelf_id, book_id, added_at) VALUES (?, ?, ?)")
            .bind(&wl_id)
            .bind(&b_wish)
            .bind(&now)
            .execute(&state.db)
            .await
            .unwrap();

        // Mark b_priv private.
        sqlx::query(
            "INSERT INTO reading_states (user_id, book_id, status, is_private, updated_at)
             VALUES (?, ?, 'read', 1, ?)",
        )
        .bind(u1)
        .bind(&b_priv)
        .bind(&now)
        .execute(&state.db)
        .await
        .unwrap();

        // Public library book -> 200 OK.
        let r_pub = get_public_cover(
            State(state.clone()),
            Path(b_pub.clone()),
            Query(PublicCoverQuery::default()),
        )
        .await
        .unwrap();
        assert_eq!(r_pub.status(), StatusCode::OK);

        // Private book -> 404 NotFound.
        let r_priv = get_public_cover(
            State(state.clone()),
            Path(b_priv.clone()),
            Query(PublicCoverQuery::default()),
        )
        .await;
        assert!(matches!(r_priv, Err(AppError::NotFound)));

        // Disable public_profile for both users, keep public_wishlist=1 for u1 -> wishlist cover still 200 OK, non-wishlist 404.
        sqlx::query("UPDATE users SET public_profile = 0 WHERE id IN (?, ?)")
            .bind(u1)
            .bind(u2)
            .execute(&state.db)
            .await
            .unwrap();

        let r_wish = get_public_cover(
            State(state.clone()),
            Path(b_wish.clone()),
            Query(PublicCoverQuery::default()),
        )
        .await
        .unwrap();
        assert_eq!(r_wish.status(), StatusCode::OK);

        let r_hidden = get_public_cover(
            State(state.clone()),
            Path(b_pub.clone()),
            Query(PublicCoverQuery::default()),
        )
        .await;
        assert!(matches!(r_hidden, Err(AppError::NotFound)));

        let _ = std::fs::remove_dir_all(&state.config.data_dir);
    }
}
