use std::{collections::HashMap, str::FromStr, sync::Arc, time::{Duration, Instant}};

use anyhow::Context;
use sqlx::{
    sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions, SqliteSynchronous},
    SqlitePool,
};
use tokio::sync::{RwLock, Semaphore};

use crate::{config::Config, shelves};

#[derive(Clone)]
pub struct AppState {
    pub db: SqlitePool,
    pub config: Arc<Config>,
    pub http: reqwest::Client,
    /// username -> user id, avoids a write on every request
    pub user_cache: Arc<RwLock<HashMap<String, i64>>>,
    /// client IP -> recent public suggestion timestamps (rate limit)
    pub suggestion_limiter: Arc<RwLock<HashMap<String, Vec<Instant>>>>,
    /// bounds concurrent background cover downloads & image resizing to avoid OOM spikes on large ZIP imports
    pub cover_semaphore: Arc<Semaphore>,
    /// broadcast channel for internal circle SSE live events
    pub circle_tx: tokio::sync::broadcast::Sender<crate::circle::CircleBroadcastEvent>,
}

impl AppState {
    pub async fn init(config: Config) -> anyhow::Result<Self> {
        for dir in [
            config.data_dir.clone(),
            config.books_dir(),
            config.covers_dir(),
            config.tmp_dir(),
            config.inbox_dir(),
            config.public_drops_dir(),
            config.backups_dir(),
        ] {
            tokio::fs::create_dir_all(&dir)
                .await
                .with_context(|| format!("cannot create directory {}", dir.display()))?;
        }
        // Leftovers from interrupted uploads.
        if let Ok(mut entries) = tokio::fs::read_dir(config.tmp_dir()).await {
            while let Ok(Some(entry)) = entries.next_entry().await {
                let _ = tokio::fs::remove_file(entry.path()).await;
            }
        }

        let options = SqliteConnectOptions::from_str(&config.database_url)
            .context("invalid DATABASE_URL")?
            .create_if_missing(true)
            .journal_mode(SqliteJournalMode::Wal)
            .synchronous(SqliteSynchronous::Normal)
            .foreign_keys(true)
            .busy_timeout(Duration::from_secs(5));

        let db = SqlitePoolOptions::new()
            .max_connections(8)
            .connect_with(options)
            .await
            .context("cannot open SQLite database")?;

        sqlx::migrate!("./migrations").run(&db).await.context("database migration failed")?;
        tracing::info!(database_url = %config.database_url, "database connected and migrations applied");

        // Ensure at least the default user exists so the public storefront is ready on first boot,
        // and guarantee every existing user has the default "Wunschliste" shelf.
        let user_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM users")
            .fetch_one(&db)
            .await
            .unwrap_or(0);
        if user_count == 0 && !config.default_user.trim().is_empty() {
            let _ = sqlx::query("INSERT OR IGNORE INTO users (username) VALUES (?)")
                .bind(config.default_user.trim())
                .execute(&db)
                .await;
        }
        let user_ids: Vec<i64> = sqlx::query_scalar("SELECT id FROM users")
            .fetch_all(&db)
            .await
            .unwrap_or_default();
        for uid in &user_ids {
            let _ = shelves::ensure_default_wishlist(&db, *uid).await;
            let _ = crate::activity::ensure_user_sync_token(&db, *uid).await;
        }
        let _ = crate::books::sync_kindle_digital_ownership(&db).await;
        let _ = shelves::prune_owned_from_wishlists(&db).await;
        let book_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM books").fetch_one(&db).await.unwrap_or(0);
        tracing::info!(users = user_ids.len(), books = book_count, "library state initialized");

        if !config.annas_enabled {
            let queued_annas_jobs: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM nightly_jobs WHERE kind LIKE 'annas_%' AND status IN ('queued', 'running')",
            )
            .fetch_one(&db)
            .await
            .unwrap_or(0);
            if config.annas_legacy_config() || queued_annas_jobs > 0 {
                tracing::warn!(
                    legacy_config = config.annas_legacy_config(),
                    queued_annas_jobs,
                    "Anna's Archive ist standardmaessig deaktiviert. Bestehende Konfiguration oder wartende Jobs bleiben inaktiv, bis ANNAS_ENABLED=true gesetzt wird."
                );
            }
        }

        if !config.public_drops_public_enabled() {
            let existing_drop_files: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM public_drop_files")
                .fetch_one(&db)
                .await
                .unwrap_or(0);
            let open_requests: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM public_book_requests WHERE status = 'open'",
            )
            .fetch_one(&db)
            .await
            .unwrap_or(0);
            if existing_drop_files > 0 || open_requests > 0 {
                tracing::warn!(
                    existing_drop_files,
                    open_requests,
                    "Oeffentliche E-Book-Ablage und Anfragen sind ohne Anmeldung standardmaessig deaktiviert. Zum Freischalten PUBLIC_DROPS_PIN setzen oder PUBLIC_DROPS_ALLOW_UNAUTHENTICATED=true aktivieren."
                );
            }
        }

        let http = reqwest::Client::builder()
            .user_agent(concat!("MH-Bibliothek/", env!("CARGO_PKG_VERSION"), " (self-hosted)"))
            .timeout(Duration::from_secs(20))
            .connect_timeout(Duration::from_secs(8))
            .dns_resolver(Arc::new(crate::net::PublicDnsResolver::new(config.allow_private_urls)))
            .redirect(crate::net::redirect_policy(config.allow_private_urls))
            .build()?;

        let (circle_tx, _) = tokio::sync::broadcast::channel(128);

        Ok(Self {
            db,
            config: Arc::new(config),
            http,
            user_cache: Arc::default(),
            suggestion_limiter: Arc::default(),
            cover_semaphore: Arc::new(Semaphore::new(3)),
            circle_tx,
        })
    }
}
