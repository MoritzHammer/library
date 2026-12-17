//! Volltextsuche über den Text der eigenen EPUBs („In welchem Buch stand das?“).
//!
//! Der Index liegt in `DATA_DIR/search.db` und ist jederzeit neu aufbaubar. Er speichert nur
//! Wörter (keine Textkopien); Ausschnitte liest die Suche beim Abfragen aus dem EPUB.

pub mod api;
mod index;
mod search;
mod snippet;
mod store;
pub mod query;

use std::{
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::Duration,
};

use sqlx::SqlitePool;
use tokio::sync::{Mutex, RwLock};

use crate::{jobs::get_setting, state::AppState};



/// Schlüssel in `app_settings`. Fehlt er, ist die Suche eingeschaltet.
pub const SETTING_KEY: &str = "fulltext_enabled";

/// Abstand zwischen Büchern beim Indexieren (Drosselung).
const DEFAULT_PAUSE: Duration = Duration::from_millis(300);
/// Abgleich mit der Bibliothek (neue, geänderte und gelöschte Dateien).
const SYNC_EVERY: Duration = Duration::from_secs(600);

struct Inner {
    path: PathBuf,
    pool: RwLock<Option<SqlitePool>>,
    sync_lock: Mutex<()>,
    running: AtomicBool,
    pause: Duration,
}

/// Handle auf den Volltextindex. Günstig klonbar.
#[derive(Clone)]
pub struct FullText {
    inner: Arc<Inner>,
}

impl FullText {
    pub fn new(data_dir: &Path) -> Self {
        Self::with_pause(data_dir, DEFAULT_PAUSE)
    }

    pub fn with_pause(data_dir: &Path, pause: Duration) -> Self {
        Self {
            inner: Arc::new(Inner {
                path: store::db_path(data_dir),
                pool: RwLock::new(None),
                sync_lock: Mutex::new(()),
                running: AtomicBool::new(false),
                pause,
            }),
        }
    }

    pub fn path(&self) -> &Path {
        &self.inner.path
    }

    pub(crate) async fn pool(&self) -> Option<SqlitePool> {
        self.inner.pool.read().await.clone()
    }

    pub(crate) fn sync_lock(&self) -> &Mutex<()> {
        &self.inner.sync_lock
    }

    pub(crate) fn set_running(&self, on: bool) {
        self.inner.running.store(on, Ordering::SeqCst);
    }

    pub fn is_running(&self) -> bool {
        self.inner.running.load(Ordering::SeqCst)
    }

    pub(crate) fn pause(&self) -> Duration {
        self.inner.pause
    }

    /// Öffnet den Index (legt ihn bei Bedarf neu an). Ohne Wirkung, wenn er schon offen ist.
    pub async fn enable(&self) -> anyhow::Result<()> {
        let mut guard = self.inner.pool.write().await;
        if guard.is_some() {
            return Ok(());
        }
        let (pool, rebuilt) = store::open_or_rebuild(&self.inner.path).await?;
        if rebuilt {
            tracing::info!("search.db neu angelegt");
        }
        *guard = Some(pool);
        Ok(())
    }

    /// Schließt den Index und löscht die Dateien. Wartet auf einen laufenden Abgleich.
    pub async fn disable(&self) {
        let _guard = self.inner.sync_lock.lock().await;
        let pool = self.inner.pool.write().await.take();
        if let Some(pool) = pool {
            pool.close().await;
        }
        store::remove_files(&self.inner.path);
    }

    /// Verwirft den Index und baut ihn leer neu auf (ohne Abgleich).
    pub async fn rebuild(&self) -> anyhow::Result<()> {
        self.disable().await;
        self.enable().await
    }

    pub fn index_bytes(&self) -> u64 {
        store::size_bytes(&self.inner.path)
    }
}

/// Ist die Suche laut Einstellung eingeschaltet? Standard: ja.
pub async fn is_enabled(db: &SqlitePool) -> bool {
    get_setting(db, SETTING_KEY).await.as_deref() != Some("0")
}

/// Beim Start: Index öffnen, wenn eingeschaltet, sonst Dateien entfernen.
pub async fn init(db: &SqlitePool, fulltext: &FullText) {
    if is_enabled(db).await {
        if let Err(e) = fulltext.enable().await {
            tracing::warn!(error = %e, "Volltextindex konnte nicht geöffnet werden");
        }
    } else {
        fulltext.disable().await;
    }
}

/// Hintergrundlauf: nach kurzer Wartezeit und danach alle 10 Minuten abgleichen.
pub fn spawn_worker(state: AppState) {
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(30)).await;
        let mut interval = tokio::time::interval(SYNC_EVERY);
        loop {
            interval.tick().await;
            if !is_enabled(&state.db).await {
                continue;
            }
            if state.fulltext.pool().await.is_none() {
                let _ = state.fulltext.enable().await;
            }
            if let Err(e) = state.fulltext.sync(&state.db, &state.config.books_dir()).await {
                tracing::warn!(error = %e, "Volltextindex: Abgleich fehlgeschlagen");
            }
        }
    });
}

/// Zählt erfasste Bücher aus dem Index (mit vollständigem oder begrenztem Text).
pub async fn captured_books(fulltext: &FullText) -> i64 {
    let Some(pool) = fulltext.pool().await else {
        return 0;
    };
    sqlx::query_scalar("SELECT COUNT(DISTINCT book_id) FROM sources WHERE status IN ('ok', 'partial')")
        .fetch_one(&pool)
        .await
        .unwrap_or(0)
}

#[cfg(test)]
mod tests;
