//! Gemeinsame Test-Hilfen: isolierte Datenbank und Datenordner pro Test.

use std::sync::Arc;

use sqlx::sqlite::SqlitePoolOptions;
use tokio::sync::Semaphore;

use crate::{state::AppState, util::new_id};

/// Frischer AppState mit eigener SQLite-Datei und eigenem DATA_DIR unter temp.
/// Liefert zusätzlich die ID des angelegten Nutzers `moritz` (Admin).
pub async fn test_state(tag: &str) -> (AppState, i64) {
    let dir = std::env::temp_dir().join(format!("lib_{tag}_{}", new_id()));
    std::fs::create_dir_all(&dir).unwrap();
    let db_file = dir.join("library.sqlite");
    let db_url = format!("sqlite://{}?mode=rwc", db_file.display());
    let db = SqlitePoolOptions::new()
        .max_connections(1)
        .connect(&db_url)
        .await
        .unwrap();
    sqlx::migrate!("./migrations").run(&db).await.unwrap();
    let uid: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES ('moritz') RETURNING id")
        .fetch_one(&db)
        .await
        .unwrap();

    let cfg = crate::config::Config {
        bind_addr: "127.0.0.1:0".into(),
        data_dir: dir,
        database_url: db_url,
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
        // 0 Plätze: Hintergrund-Cover-Downloads nach Importen warten für immer und
        // laufen in Tests nie los. Tests bleiben so offline und deterministisch.
        cover_semaphore: Arc::new(Semaphore::new(0)),
        circle_tx: tokio::sync::broadcast::channel(64).0,
        circle_sse_counts: Arc::default(),
        fulltext: crate::fulltext::FullText::new(&std::env::temp_dir()),
    };
    for d in [
        state.config.books_dir(),
        state.config.tmp_dir(),
        state.config.covers_dir(),
        state.config.public_drops_dir(),
        state.config.backups_dir(),
    ] {
        std::fs::create_dir_all(d).unwrap();
    }
    (state, uid)
}

/// Vollständige isolierte Test-App mit echtem Axum-Router, HTTP-Client und eigener SQLite-DB.
pub struct IsolatedApp {
    pub state: AppState,
    pub uid: i64,
    pub base_url: String,
    pub client: reqwest::Client,
    server: tokio::task::JoinHandle<()>,
}

impl IsolatedApp {
    pub fn url(&self, path: &str) -> String {
        format!("{}{}", self.base_url, path)
    }
}

impl Drop for IsolatedApp {
    fn drop(&mut self) {
        self.server.abort();
        let _ = std::fs::remove_dir_all(&self.state.config.data_dir);
    }
}

pub async fn isolated_app(tag: &str) -> IsolatedApp {
    isolated_app_as(tag, "moritz").await
}

/// Wie `isolated_app`, aber alle Anfragen laufen als `username` (AUTH_MODE=none).
/// Mit einem Nicht-Admin-Namen lassen sich Admin-Sperren testen.
pub async fn isolated_app_as(tag: &str, username: &str) -> IsolatedApp {
    let (mut state, uid) = test_state(tag).await;
    if username != state.config.default_user {
        let mut cfg = (*state.config).clone();
        cfg.default_user = username.to_string();
        state.config = Arc::new(cfg);
    }
    let app = axum::Router::new()
        .nest("/api", crate::api::router(state.clone()))
        .with_state(state.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        let _ = axum::serve(
            listener,
            app.into_make_service_with_connect_info::<std::net::SocketAddr>(),
        )
        .await;
    });
    IsolatedApp {
        state,
        uid,
        base_url: format!("http://{addr}"),
        client: reqwest::Client::new(),
        server,
    }
}

