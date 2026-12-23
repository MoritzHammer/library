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
    /// user_id -> active SSE stream count (bounded per user)
    pub circle_sse_counts: Arc<std::sync::Mutex<HashMap<i64, usize>>>,
    /// Volltextindex der EPUB-Texte (eigene Datei `search.db`).
    pub fulltext: crate::fulltext::FullText,
}

/// Anzahl der Sicherungen vor Updates, die aufgehoben werden.
const KEEP_UPDATE_BACKUPS: usize = 3;

/// Sichert die Datenbank, bevor ein Update sie umstellt. Danach startet eine ältere Version nicht mehr
/// mit ihr; ohne diese Kopie gäbe es keinen Rückweg. Schlägt die Sicherung fehl, wird nicht migriert.
async fn backup_before_migration(
    db: &SqlitePool,
    config: &Config,
    migrator: &sqlx::migrate::Migrator,
) -> anyhow::Result<()> {
    let known: bool =
        sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '_sqlx_migrations')")
            .fetch_one(db)
            .await?;
    if !known {
        return Ok(()); // neue, leere Datenbank
    }
    let current: i64 = sqlx::query_scalar("SELECT COALESCE(MAX(version), 0) FROM _sqlx_migrations").fetch_one(db).await?;
    let newest = migrator.iter().map(|m| m.version).max().unwrap_or(0);
    if current == 0 || newest <= current {
        return Ok(());
    }
    let dir = config.backups_dir();
    let stamp = chrono::Local::now().format("%Y-%m-%d-%H%M%S");
    let path = dir.join(format!("vor-update-{stamp}-schema-{current:04}.sqlite"));
    sqlx::query("VACUUM INTO ?")
        .bind(path.to_string_lossy().to_string())
        .execute(db)
        .await
        .context("Sicherung vor dem Datenbank-Update fehlgeschlagen (Speicherplatz in /data/backups prüfen). Die Datenbank wurde nicht verändert")?;
    tracing::info!(file = %path.display(), from = current, to = newest, "database backed up before migration");

    let mut old: Vec<_> = std::fs::read_dir(&dir)?
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.starts_with("vor-update-") && n.ends_with(".sqlite")))
        .collect();
    old.sort();
    let surplus = old.len().saturating_sub(KEEP_UPDATE_BACKUPS);
    for path in old.into_iter().take(surplus) {
        let _ = std::fs::remove_file(path);
    }
    Ok(())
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
            .busy_timeout(Duration::from_secs(5))
            .pragma("cache_size", "-4000")
            .pragma("temp_store", "FILE");

        let db = SqlitePoolOptions::new()
            .max_connections(5)
            .idle_timeout(Duration::from_secs(300))
            .connect_with(options)
            .await
            .context("cannot open SQLite database")?;

        let migrator = sqlx::migrate!("./migrations");
        backup_before_migration(&db, &config, &migrator).await?;
        migrator.run(&db).await.context("database migration failed")?;
        tracing::info!(database_url = %config.database_url, "database connected and migrations applied");

        // Ensure at least the default user exists so the public storefront is ready on first boot,
        // and guarantee every existing user has the default "Wunschliste" shelf.
        let user_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM users")
            .fetch_one(&db)
            .await
            .unwrap_or(0);
        if user_count == 0 && !config.default_user.trim().is_empty() {
            let _ = sqlx::query("INSERT OR IGNORE INTO users (username, public_profile, public_wishlist, accept_suggestions) VALUES (?, 0, 0, 0)")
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
        let fulltext = crate::fulltext::FullText::new(&config.data_dir);
        crate::fulltext::init(&db, &fulltext).await;
        let _ = crate::books::sync_kindle_digital_ownership(&db).await;
        let _ = shelves::prune_owned_from_wishlists(&db).await;
        let book_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM books").fetch_one(&db).await.unwrap_or(0);
        tracing::info!(users = user_ids.len(), books = book_count, "library state initialized");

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
            circle_sse_counts: Arc::default(),
            fulltext,
        })
    }

    /// Prunes expired timestamps from all buckets and removes empty keys so
    /// `suggestion_limiter` never grows unbounded in RAM.
    fn prune_limiter_map(map: &mut HashMap<String, Vec<Instant>>, now: Instant, window: Duration) {
        map.retain(|_, list| {
            list.retain(|&ts| now.duration_since(ts) < window);
            !list.is_empty()
        });
    }

    pub async fn check_rate_limit_bucket(
        &self,
        key: &str,
        max_reqs: usize,
        window: Duration,
    ) -> crate::error::AppResult<()> {
        let now = Instant::now();
        let mut map = self.suggestion_limiter.write().await;
        Self::prune_limiter_map(&mut map, now, window);
        let list = map.entry(key.to_string()).or_default();
        if list.len() >= max_reqs {
            return Err(crate::error::AppError::bad(
                "Zu viele Anfragen in kurzer Zeit. Bitte versuche es in ein paar Minuten erneut.",
            ));
        }
        list.push(now);
        Ok(())
    }

    pub async fn is_rate_limited(&self, key: &str, max_reqs: usize, window: Duration) -> bool {
        let now = Instant::now();
        let mut map = self.suggestion_limiter.write().await;
        Self::prune_limiter_map(&mut map, now, window);
        map.get(key).is_some_and(|list| list.len() >= max_reqs)
    }

    pub async fn record_rate_limit_hit(&self, key: &str, window: Duration) {
        let now = Instant::now();
        let mut map = self.suggestion_limiter.write().await;
        Self::prune_limiter_map(&mut map, now, window);
        map.entry(key.to_string()).or_default().push(now);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::test_state;

    #[tokio::test]
    async fn suggestion_limiter_prunes_expired_ip_keys() {
        let (state, _) = test_state("limiter_prune").await;
        let window = Duration::from_secs(600);
        let expired = Instant::now().checked_sub(Duration::from_secs(900)).unwrap_or_else(Instant::now);

        // Seed >256 stale IP buckets plus one active bucket.
        {
            let mut map = state.suggestion_limiter.write().await;
            for i in 0..300 {
                map.insert(format!("stale:{i}"), vec![expired]);
            }
            map.insert("active:1".into(), vec![Instant::now()]);
        }

        state.check_rate_limit_bucket("fresh:1", 5, window).await.unwrap();

        let map = state.suggestion_limiter.read().await;
        assert!(map.contains_key("fresh:1"));
        assert!(map.contains_key("active:1"));
        // On systems where Instant can subtract 900s, all 300 stale keys must be pruned.
        if Instant::now().duration_since(expired) >= window {
            assert_eq!(map.len(), 2, "all stale IP keys must be pruned");
        }
    }

    #[tokio::test]
    async fn database_is_backed_up_only_before_a_real_migration() {
        let (state, _) = test_state("migration_backup").await;
        let count = || {
            std::fs::read_dir(state.config.backups_dir())
                .map(|d| d.flatten().filter(|e| e.file_name().to_string_lossy().starts_with("vor-update-")).count())
                .unwrap_or(0)
        };
        std::fs::create_dir_all(state.config.backups_dir()).unwrap();
        let migrator = sqlx::migrate!("./migrations");
        backup_before_migration(&state.db, &state.config, &migrator).await.unwrap();
        assert_eq!(count(), 0, "nichts zu migrieren");
        sqlx::query("DELETE FROM _sqlx_migrations WHERE version = (SELECT MAX(version) FROM _sqlx_migrations)")
            .execute(&state.db)
            .await
            .unwrap();
        backup_before_migration(&state.db, &state.config, &migrator).await.unwrap();
        assert_eq!(count(), 1);
        let _ = std::fs::remove_dir_all(&state.config.data_dir);
    }
}
