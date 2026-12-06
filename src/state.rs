use std::{collections::HashMap, str::FromStr, sync::Arc, time::Duration};

use anyhow::Context;
use sqlx::{
    sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions, SqliteSynchronous},
    SqlitePool,
};
use tokio::sync::RwLock;

use crate::config::Config;

#[derive(Clone)]
pub struct AppState {
    pub db: SqlitePool,
    pub config: Arc<Config>,
    pub http: reqwest::Client,
    /// username -> user id, avoids a write on every request
    pub user_cache: Arc<RwLock<HashMap<String, i64>>>,
}

impl AppState {
    pub async fn init(config: Config) -> anyhow::Result<Self> {
        for dir in [
            config.data_dir.clone(),
            config.books_dir(),
            config.covers_dir(),
            config.tmp_dir(),
            config.inbox_dir(),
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

        let http = reqwest::Client::builder()
            .user_agent(concat!("MH-Bibliothek/", env!("CARGO_PKG_VERSION"), " (self-hosted)"))
            .timeout(Duration::from_secs(20))
            .connect_timeout(Duration::from_secs(8))
            .redirect(crate::net::redirect_policy())
            .build()?;

        Ok(Self { db, config: Arc::new(config), http, user_cache: Arc::default() })
    }
}
