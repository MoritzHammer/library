//! Schnellzugriff für Scriptable-Widgets und iOS-Kurzbefehle.
//!
//! - `GET/POST/DELETE /api/me/quick-key`: eigener Schnellzugriff-Schlüssel (hinter Authelia).
//!   Gespeichert wird nur der SHA-256-Hash; der Klartext erscheint genau einmal nach dem Erzeugen.
//! - `GET  /api/quick`: Widget-Werte wie `/api/widget`, dazu die heute gelesenen Seiten.
//! - `POST /api/quick/seiten`: Seiten für heute eintragen, ohne Buch („allgemein“).
//! - `POST /api/quick/buch`: Buch schnell anlegen, per ISBN (Metadaten-Suche) oder Titel.
//!
//! Die öffentlichen Pfade umgehen Authelia (siehe `deploy/nginx-authelia.conf`) und
//! akzeptieren den Schlüssel nur im Header `Authorization: Bearer`, nie im Query-String,
//! damit er nicht in Zugriffslogs landet. Der Schlüssel ist bewusst vom nur lesenden
//! Widget-Schlüssel getrennt und kann nichts außer diesen Aktionen.

use std::{net::SocketAddr, time::Duration};

use axum::{
    extract::{ConnectInfo, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Extension, Json,
};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use sqlx::SqlitePool;

use crate::{
    auth::CurrentUser,
    error::{AppError, AppResult},
    net::client_ip,
    state::AppState,
    util::{new_id, today},
};

const KEY_PREFIX: &str = "qck_";
/// Fehlversuche je Client-IP: höchstens 20 in 10 Minuten.
const KEY_FAIL_LIMIT: usize = 20;
const KEY_FAIL_WINDOW: Duration = Duration::from_secs(600);
/// Schreibaktionen je Nutzer: höchstens 60 in 10 Minuten (schützt vor Endlosschleifen im Skript).
const WRITE_LIMIT: usize = 60;
const WRITE_WINDOW: Duration = Duration::from_secs(600);
const LAST_USED_STALE_SECS: i64 = 3600;
const MAX_PAGES: i64 = 2000;

// ─── Schlüssel ───

fn hash_key(raw: &str) -> String {
    hex::encode(Sha256::digest(raw.as_bytes()))
}

fn generate_key() -> String {
    let mut h = Sha256::new();
    h.update(new_id().as_bytes());
    h.update(new_id().as_bytes());
    format!("{KEY_PREFIX}{}", hex::encode(h.finalize()))
}

async fn store_new_key(db: &SqlitePool, user_id: i64) -> AppResult<String> {
    let key = generate_key();
    sqlx::query(
        "INSERT INTO quick_keys (user_id, key_hash, created_at, last_used_at)
         VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), NULL)
         ON CONFLICT(user_id) DO UPDATE SET key_hash = excluded.key_hash,
            created_at = excluded.created_at, last_used_at = NULL",
    )
    .bind(user_id)
    .bind(hash_key(&key))
    .execute(db)
    .await?;
    Ok(key)
}

async fn lookup_key(db: &SqlitePool, raw: &str) -> AppResult<Option<i64>> {
    if !raw.starts_with(KEY_PREFIX) || raw.len() != KEY_PREFIX.len() + 64 {
        return Ok(None);
    }
    let found: Option<(i64, Option<String>)> =
        sqlx::query_as("SELECT user_id, last_used_at FROM quick_keys WHERE key_hash = ?")
            .bind(hash_key(raw))
            .fetch_optional(db)
            .await?;
    let Some((uid, last_used)) = found else {
        return Ok(None);
    };
    let stale = match last_used
        .as_deref()
        .and_then(|s| chrono::NaiveDateTime::parse_from_str(s, "%Y-%m-%dT%H:%M:%SZ").ok())
    {
        Some(ts) => (chrono::Utc::now().naive_utc() - ts).num_seconds() >= LAST_USED_STALE_SECS,
        None => true,
    };
    if stale {
        sqlx::query("UPDATE quick_keys SET last_used_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE user_id = ?")
            .bind(uid)
            .execute(db)
            .await?;
    }
    Ok(Some(uid))
}

pub async fn get_quick_key(State(state): State<AppState>, Extension(user): Extension<CurrentUser>) -> AppResult<Json<Value>> {
    let row: Option<(String, Option<String>)> =
        sqlx::query_as("SELECT created_at, last_used_at FROM quick_keys WHERE user_id = ?")
            .bind(user.id)
            .fetch_optional(&state.db)
            .await?;
    Ok(Json(match row {
        Some((created, last)) => json!({ "active": true, "created_at": created, "last_used_at": last }),
        None => json!({ "active": false }),
    }))
}

pub async fn create_quick_key(State(state): State<AppState>, Extension(user): Extension<CurrentUser>) -> AppResult<Json<Value>> {
    let key = store_new_key(&state.db, user.id).await?;
    Ok(Json(json!({ "active": true, "key": key })))
}

pub async fn revoke_quick_key(State(state): State<AppState>, Extension(user): Extension<CurrentUser>) -> AppResult<Json<Value>> {
    sqlx::query("DELETE FROM quick_keys WHERE user_id = ?")
        .bind(user.id)
        .execute(&state.db)
        .await?;
    Ok(Json(json!({ "active": false })))
}

// ─── Prüfung ───

fn bearer(headers: &HeaderMap) -> Option<String> {
    headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty() && s.len() <= 128)
}

/// Nutzer zum Schlüssel; bremst Fehlversuche je IP. Fehler ohne Hinweis auf den Grund.
async fn authorize(state: &AppState, headers: &HeaderMap, peer: SocketAddr) -> Result<i64, Response> {
    let bucket = format!("quickkey:{}", client_ip(state, headers, peer));
    if state.is_rate_limited(&bucket, KEY_FAIL_LIMIT, KEY_FAIL_WINDOW).await {
        return Err(bare(StatusCode::TOO_MANY_REQUESTS));
    }
    let found = match bearer(headers) {
        Some(raw) => lookup_key(&state.db, &raw).await.ok().flatten(),
        None => None,
    };
    match found {
        Some(uid) => Ok(uid),
        None => {
            let _ = state.check_rate_limit_bucket(&bucket, KEY_FAIL_LIMIT, KEY_FAIL_WINDOW).await;
            Err(bare(StatusCode::UNAUTHORIZED))
        }
    }
}

async fn write_allowed(state: &AppState, uid: i64) -> Result<(), Response> {
    let bucket = format!("quickwrite:{uid}");
    if state.check_rate_limit_bucket(&bucket, WRITE_LIMIT, WRITE_WINDOW).await.is_err() {
        return Err(error_json(StatusCode::TOO_MANY_REQUESTS, "Zu viele Einträge in kurzer Zeit."));
    }
    Ok(())
}

fn bare(status: StatusCode) -> Response {
    no_store(status.into_response())
}

fn no_store(mut resp: Response) -> Response {
    resp.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    resp
}

fn error_json(status: StatusCode, msg: &str) -> Response {
    no_store((status, Json(json!({ "message": msg }))).into_response())
}

fn from_app_error(err: AppError) -> Response {
    no_store(err.into_response())
}

async fn current_user(db: &SqlitePool, uid: i64) -> AppResult<CurrentUser> {
    let (username, display_name): (String, Option<String>) =
        sqlx::query_as("SELECT username, display_name FROM users WHERE id = ?")
            .bind(uid)
            .fetch_one(db)
            .await?;
    Ok(CurrentUser { id: uid, username, display_name })
}

async fn pages_today(db: &SqlitePool, uid: i64) -> AppResult<i64> {
    let n: i64 = sqlx::query_scalar(
        "SELECT COALESCE(SUM(pages_read), 0) FROM reading_logs WHERE user_id = ? AND log_date = ?",
    )
    .bind(uid)
    .bind(today())
    .fetch_one(db)
    .await?;
    Ok(n)
}

// ─── GET /api/quick ───

pub async fn status(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> Response {
    let uid = match authorize(&state, &headers, peer).await {
        Ok(uid) => uid,
        Err(resp) => return resp,
    };
    let snap = match crate::widgets::snapshot(&state, uid).await {
        Ok(s) => s,
        Err(e) => return from_app_error(e),
    };
    let heute = match pages_today(&state.db, uid).await {
        Ok(n) => n,
        Err(e) => return from_app_error(e),
    };
    let mut body = snap.to_json();
    body["heute"] = json!({ "datum": today(), "seiten": heute });
    no_store(Json(body).into_response())
}

// ─── POST /api/quick/seiten ───

#[derive(Debug, Deserialize)]
pub struct PagesInput {
    pub seiten: i64,
}

pub async fn log_pages(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(input): Json<PagesInput>,
) -> Response {
    let uid = match authorize(&state, &headers, peer).await {
        Ok(uid) => uid,
        Err(resp) => return resp,
    };
    if let Err(resp) = write_allowed(&state, uid).await {
        return resp;
    }
    if !(1..=MAX_PAGES).contains(&input.seiten) {
        return error_json(StatusCode::BAD_REQUEST, "Seiten müssen zwischen 1 und 2000 liegen.");
    }
    let log = crate::activity::ReadingLogInput {
        book_id: None,
        log_date: None,
        pages_read: input.seiten,
        minutes_read: 0,
        note: None,
        update_book_progress: false,
    };
    if let Err(e) = crate::activity::log_reading(&state.db, uid, log, "quick").await {
        return from_app_error(e);
    }
    match pages_today(&state.db, uid).await {
        Ok(heute) => no_store(
            (StatusCode::CREATED, Json(json!({ "eingetragen": input.seiten, "heute": heute }))).into_response(),
        ),
        Err(e) => from_app_error(e),
    }
}

// ─── POST /api/quick/buch ───

#[derive(Debug, Deserialize, Default)]
#[serde(default)]
pub struct BookInputQuick {
    /// Titel oder ISBN.
    pub eingabe: String,
    pub autor: Option<String>,
    /// `physical`, `digital`, `both`, `library` oder `wunschliste` (Standard).
    pub besitz: Option<String>,
}

/// ISBN-10 oder ISBN-13 ohne Bindestriche und Leerzeichen, sonst `None`.
pub fn as_isbn(raw: &str) -> Option<String> {
    let s: String = raw.chars().filter(|c| !matches!(c, '-' | ' ')).collect();
    let ok13 = s.len() == 13 && s.chars().all(|c| c.is_ascii_digit());
    let ok10 = s.len() == 10
        && s[..9].chars().all(|c| c.is_ascii_digit())
        && s[9..].chars().all(|c| c.is_ascii_digit() || c == 'X' || c == 'x');
    (ok13 || ok10).then(|| s.to_ascii_uppercase())
}

pub async fn add_book(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(input): Json<BookInputQuick>,
) -> Response {
    let uid = match authorize(&state, &headers, peer).await {
        Ok(uid) => uid,
        Err(resp) => return resp,
    };
    if let Err(resp) = write_allowed(&state, uid).await {
        return resp;
    }
    match add_book_inner(&state, uid, input).await {
        Ok((status, body)) => no_store((status, Json(body)).into_response()),
        Err(e) => from_app_error(e),
    }
}

async fn add_book_inner(state: &AppState, uid: i64, input: BookInputQuick) -> AppResult<(StatusCode, Value)> {
    let eingabe = input.eingabe.trim();
    if eingabe.is_empty() {
        return Err(AppError::bad("Bitte einen Titel oder eine ISBN angeben."));
    }
    if eingabe.chars().count() > 300 {
        return Err(AppError::bad("Die Eingabe ist zu lang."));
    }
    let (ownership, wishlist) = match input.besitz.as_deref().map(str::trim).unwrap_or("") {
        "" | "wunschliste" | "wishlist" => (None, true),
        other => match crate::books::normalize_ownership(other) {
            Some("none") | None => return Err(AppError::bad("Unbekannte Besitzart.")),
            Some(o) => (Some(o.to_string()), false),
        },
    };
    let autor = input.autor.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);

    let mut book = crate::books::BookInput::default();
    if let Some(isbn) = as_isbn(eingabe) {
        let found = crate::providers::lookup_isbn(state, uid, &isbn).await.unwrap_or_default();
        if let Some(c) = found.into_iter().next() {
            if let Some(existing) = c.existing_book_id.clone() {
                return Ok((StatusCode::OK, json!({ "angelegt": false, "id": existing, "titel": c.title })));
            }
            book.title = c.title;
            book.subtitle = c.subtitle;
            book.authors = c.authors;
            book.isbn13 = c.isbn13;
            book.isbn10 = c.isbn10;
            book.publisher = c.publisher;
            book.published_date = c.published_date;
            book.language = c.language;
            book.description = c.description;
            book.page_count = c.page_count;
            book.genres = c.genres;
            book.cover_url = c.cover_url;
        } else {
            return Err(AppError::bad("Zu dieser ISBN wurde nichts gefunden. Bitte den Titel eingeben."));
        }
        if book.isbn13.is_none() && isbn.len() == 13 {
            book.isbn13 = Some(isbn);
        }
    } else {
        book.title = eingabe.to_string();
        book.authors = autor.clone().into_iter().collect();
    }
    if book.authors.is_empty() {
        book.authors = autor.into_iter().collect();
    }

    if let Some(existing) = crate::books::find_duplicate(
        &state.db,
        uid,
        &book.title,
        &book.authors,
        book.isbn13.as_deref(),
    )
    .await?
    {
        return Ok((StatusCode::OK, json!({ "angelegt": false, "id": existing, "titel": book.title })));
    }

    let user = current_user(&state.db, uid).await?;
    let body = crate::api::books::CreateBookBody { input: book, ownership, add_to_wishlist: wishlist };
    let (_, Json(detail)) =
        crate::api::books::create(State(state.clone()), Extension(user), Json(body)).await?;
    Ok((
        StatusCode::CREATED,
        json!({
            "angelegt": true,
            "id": detail.summary.id,
            "titel": detail.summary.title,
            "autor": detail.summary.authors.join(", "),
            "wunschliste": wishlist,
        }),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn isbn_detection() {
        assert_eq!(as_isbn("978-3-16-148410-0").as_deref(), Some("9783161484100"));
        assert_eq!(as_isbn("3 16 148410 x").as_deref(), Some("316148410X"));
        assert_eq!(as_isbn("Der Zauberberg"), None);
        assert_eq!(as_isbn("12345"), None);
    }

    #[tokio::test]
    async fn key_is_hashed_and_scoped_to_prefix() {
        let db = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::migrate!("./migrations").run(&db).await.unwrap();
        let uid: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES ('anna') RETURNING id")
            .fetch_one(&db)
            .await
            .unwrap();
        let key = store_new_key(&db, uid).await.unwrap();
        assert!(key.starts_with(KEY_PREFIX));
        let stored: String = sqlx::query_scalar("SELECT key_hash FROM quick_keys WHERE user_id = ?")
            .bind(uid)
            .fetch_one(&db)
            .await
            .unwrap();
        assert_ne!(stored, key, "nur der Hash wird gespeichert");
        assert_eq!(lookup_key(&db, &key).await.unwrap(), Some(uid));
        // Ein Widget-Schlüssel (anderes Präfix) gilt hier nicht.
        let wgt = key.replacen(KEY_PREFIX, "wgt_", 1);
        assert_eq!(lookup_key(&db, &wgt).await.unwrap(), None);
        // Neu erzeugen macht den alten Schlüssel ungültig.
        let key2 = store_new_key(&db, uid).await.unwrap();
        assert_eq!(lookup_key(&db, &key).await.unwrap(), None);
        assert_eq!(lookup_key(&db, &key2).await.unwrap(), Some(uid));
    }

    fn headers(key: &str) -> HeaderMap {
        let mut h = HeaderMap::new();
        h.insert(header::AUTHORIZATION, HeaderValue::from_str(&format!("Bearer {key}")).unwrap());
        h
    }

    fn peer() -> ConnectInfo<SocketAddr> {
        ConnectInfo("127.0.0.1:5000".parse().unwrap())
    }

    async fn body(resp: Response) -> (StatusCode, Value) {
        let status = resp.status();
        let bytes = axum::body::to_bytes(resp.into_body(), 1 << 20).await.unwrap();
        (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
    }

    #[tokio::test]
    async fn pages_and_quick_add_flow() {
        let (state, uid) = crate::test_support::test_state("quick_flow").await;
        let key = store_new_key(&state.db, uid).await.unwrap();

        // Falscher Schlüssel: 401 ohne Text.
        let resp = log_pages(State(state.clone()), peer(), headers("qck_falsch"), Json(PagesInput { seiten: 15 })).await;
        assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);

        // Zweimal 15 Seiten ergibt 30 heute, ohne Buch.
        for expected in [15, 30] {
            let resp = log_pages(State(state.clone()), peer(), headers(&key), Json(PagesInput { seiten: 15 })).await;
            let (status, v) = body(resp).await;
            assert_eq!(status, StatusCode::CREATED);
            assert_eq!(v["heute"], expected);
        }
        let without_book: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM reading_logs WHERE user_id = ? AND book_id IS NULL AND source = 'quick'",
        )
        .bind(uid)
        .fetch_one(&state.db)
        .await
        .unwrap();
        assert_eq!(without_book, 2);

        let resp = log_pages(State(state.clone()), peer(), headers(&key), Json(PagesInput { seiten: 0 })).await;
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

        // Buch per Titel anlegen: landet auf der Wunschliste; zweites Mal ist eine Dublette.
        let input = || BookInputQuick { eingabe: "Der Zauberberg".into(), autor: Some("Thomas Mann".into()), besitz: None };
        let (status, v) = body(add_book(State(state.clone()), peer(), headers(&key), Json(input())).await).await;
        assert_eq!(status, StatusCode::CREATED, "{v}");
        assert_eq!(v["angelegt"], true);
        assert_eq!(v["autor"], "Thomas Mann");
        let id = v["id"].as_str().unwrap().to_string();
        let on_wishlist: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM shelf_books sb JOIN shelves s ON s.id = sb.shelf_id WHERE s.user_id = ? AND sb.book_id = ?",
        )
        .bind(uid)
        .bind(&id)
        .fetch_one(&state.db)
        .await
        .unwrap();
        assert_eq!(on_wishlist, 1);

        let (status, v) = body(add_book(State(state.clone()), peer(), headers(&key), Json(input())).await).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(v["angelegt"], false);
        assert_eq!(v["id"], id.as_str());

        // Im Besitz anlegen.
        let (status, v) = body(
            add_book(
                State(state.clone()),
                peer(),
                headers(&key),
                Json(BookInputQuick { eingabe: "Momo".into(), autor: None, besitz: Some("physical".into()) }),
            )
            .await,
        )
        .await;
        assert_eq!(status, StatusCode::CREATED, "{v}");
        assert_eq!(v["wunschliste"], false);

        // Status enthält die heutigen Seiten.
        let (status, v) = body(status_handler_call(&state, &key).await).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(v["heute"]["seiten"], 30);
    }

    async fn status_handler_call(state: &AppState, key: &str) -> Response {
        super::status(State(state.clone()), peer(), headers(key)).await
    }
}
