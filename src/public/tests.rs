mod cover;
mod suggestions;
mod visibility;
mod wishlist;

use axum::{
    extract::{Path, Query, State},
    response::Response,
};
use sqlx::SqlitePool;

use crate::{
    shelves,
    state::AppState,
    util::{new_id, now_iso},
};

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
        data_dir: std::env::temp_dir().join(format!("lib_pub_unit_test_{}", new_id())),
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
        logout_url: None,
    };
    let state = AppState {
        db,
        config: Arc::new(cfg),
        http: reqwest::Client::new(),
        user_cache: Arc::default(),
        suggestion_limiter: Arc::default(),
        cover_semaphore: Arc::new(tokio::sync::Semaphore::new(2)),
        circle_tx: tokio::sync::broadcast::channel(16).0,
        circle_sse_counts: Arc::default(),
        fulltext: crate::fulltext::FullText::new(&std::env::temp_dir()),
    };
    (state, u1, u2)
}

async fn response_html(resp: Response) -> String {
    let bytes = axum::body::to_bytes(resp.into_body(), 1024 * 1024).await.unwrap();
    String::from_utf8(bytes.to_vec()).unwrap()
}

async fn insert_test_book(
    db: &SqlitePool,
    owner_id: i64,
    title: &str,
    authors: &[&str],
    description: Option<&str>,
    has_cover: bool,
) -> String {
    let id = new_id();
    let now = now_iso();
    let authors_json = serde_json::to_string(authors).unwrap();
    sqlx::query(
        "INSERT INTO books (id, title, authors, description, has_cover, cover_version, added_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)",
    )
    .bind(&id)
    .bind(title)
    .bind(authors_json)
    .bind(description)
    .bind(has_cover as i64)
    .bind(owner_id)
    .bind(&now)
    .bind(&now)
    .execute(db)
    .await
    .unwrap();
    id
}

async fn cover_visible(state: &AppState, book_id: &str) -> bool {
    get_public_cover(
        State(state.clone()),
        Path(book_id.to_string()),
        Query(PublicCoverQuery::default()),
    )
    .await
    .is_ok()
}
