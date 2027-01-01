//! SQLite öffnen, vor Umstellungen sichern, sicher schreiben.

use std::time::Duration;

use anyhow::Context;
use sqlx::{
    migrate::Migrator,
    sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions, SqliteSynchronous},
    Sqlite, SqlitePool, Transaction,
};

use crate::{backup, KitConfig};

const KEEP_BACKUPS: usize = 3;

/// Eigene Tabellen des Kits, erkennbar am Anfang `kit_`. Migrationen der App fassen sie nicht an.
const KIT_TABLES: [&str; 13] = [
    "CREATE TABLE IF NOT EXISTS kit_cache (
        key TEXT PRIMARY KEY,
        body BLOB NOT NULL,
        fetched_at INTEGER NOT NULL
    ) STRICT",
    "CREATE TABLE IF NOT EXISTS kit_jobs (
        name TEXT PRIMARY KEY,
        success_at TEXT,
        attempt_at TEXT,
        attempts INTEGER NOT NULL DEFAULT 0,
        error TEXT
    ) STRICT",
    // Aufträge aus der Offline-Warteschlange (repeat.rs).
    "CREATE TABLE IF NOT EXISTS kit_once (
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        key TEXT NOT NULL,
        done INTEGER NOT NULL DEFAULT 0,
        at INTEGER NOT NULL DEFAULT (unixepoch()),
        PRIMARY KEY (user_id, key)
    ) STRICT",
    // Einrichtung und Tour (account.rs).
    "CREATE TABLE IF NOT EXISTS kit_progress (
        user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        setup TEXT NOT NULL DEFAULT 'offen',
        tour INTEGER NOT NULL DEFAULT 0
    ) STRICT",
    // Zugangsschlüssel (ext.rs).
    "CREATE TABLE IF NOT EXISTS kit_keys (
        id INTEGER PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        scopes TEXT NOT NULL,
        hash TEXT NOT NULL UNIQUE,
        created_at INTEGER NOT NULL DEFAULT (unixepoch()),
        last_used_at INTEGER
    ) STRICT",
    // Benachrichtigungen (notify.rs): Einstellungen, Geräte, zurückgehaltene, schon gesendete, Knöpfe.
    "CREATE TABLE IF NOT EXISTS kit_notify (
        user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        muted TEXT NOT NULL DEFAULT '',
        quiet_from TEXT,
        quiet_to TEXT,
        ntfy_server TEXT,
        ntfy_topic TEXT,
        ntfy_token TEXT
    ) STRICT",
    "CREATE TABLE IF NOT EXISTS kit_devices (
        id TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        endpoint TEXT NOT NULL,
        p256dh TEXT NOT NULL,
        auth TEXT NOT NULL,
        created_at INTEGER NOT NULL DEFAULT (unixepoch())
    ) STRICT",
    "CREATE TABLE IF NOT EXISTS kit_held (
        id INTEGER PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        tag TEXT,
        notice TEXT NOT NULL,
        at INTEGER NOT NULL DEFAULT (unixepoch())
    ) STRICT",
    "CREATE TABLE IF NOT EXISTS kit_notified (
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        key TEXT NOT NULL,
        at INTEGER NOT NULL DEFAULT (unixepoch()),
        PRIMARY KEY (user_id, key)
    ) STRICT",
    "CREATE TABLE IF NOT EXISTS kit_links (
        hash TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        action TEXT NOT NULL,
        payload TEXT NOT NULL,
        expires_at INTEGER NOT NULL
    ) STRICT",
    // Geteilte Regale (share.rs). Gesucht wird nach dem Hash, `sealed` zeigt dem Besitzer seinen Link wieder an.
    "CREATE TABLE IF NOT EXISTS kit_shares (
        id INTEGER PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        what TEXT NOT NULL,
        hash TEXT NOT NULL UNIQUE,
        sealed TEXT NOT NULL,
        created_at INTEGER NOT NULL DEFAULT (unixepoch()),
        UNIQUE (user_id, what)
    ) STRICT",
    "CREATE TABLE IF NOT EXISTS kit_share_options (
        share_id INTEGER PRIMARY KEY REFERENCES kit_shares(id) ON DELETE CASCADE,
        tips INTEGER NOT NULL,
        partner TEXT,
        mode TEXT NOT NULL DEFAULT 'eins'
    ) STRICT",
    // Empfehlungen von Besuchern (share_tips.rs). Sie bleiben, wenn der Link zurückgezogen wird.
    "CREATE TABLE IF NOT EXISTS kit_share_tips (
        id INTEGER PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        name TEXT NOT NULL,
        message TEXT NOT NULL,
        created_at INTEGER NOT NULL DEFAULT (unixepoch())
    ) STRICT",
];

/// Was von selbst abläuft. Räumt die nächtliche Aufgabe weg.
pub(crate) const EXPIRED: [&str; 5] = [
    "DELETE FROM kit_cache WHERE fetched_at < unixepoch() - 180 * 86400",
    "DELETE FROM kit_once WHERE at < unixepoch() - 60 * 86400",
    "DELETE FROM kit_notified WHERE at < unixepoch() - 400 * 86400",
    "DELETE FROM kit_held WHERE at < unixepoch() - 2 * 86400",
    "DELETE FROM kit_links WHERE expires_at < unixepoch()",
];

/// Beginnt eine Schreibtransaktion und holt die Schreibsperre sofort. Eine normale Transaktion, die
/// erst liest und dann schreibt, scheitert bei gleichzeitigen Zugriffen mit „database is locked“.
/// Solange sie offen ist, nicht über den Pool schreiben.
pub async fn begin_write(db: &SqlitePool) -> sqlx::Result<Transaction<'static, Sqlite>> {
    db.begin_with("BEGIN IMMEDIATE").await
}

/// Öffnet die Datenbank, legt `users` an und führt die Migrationen der App aus.
pub async fn open(config: &KitConfig, migrator: &Migrator) -> anyhow::Result<SqlitePool> {
    std::fs::create_dir_all(config.backups_dir())
        .with_context(|| format!("Ordner {} lässt sich nicht anlegen", config.backups_dir().display()))?;
    let options = SqliteConnectOptions::new()
        .filename(config.db_path())
        .create_if_missing(true)
        .journal_mode(SqliteJournalMode::Wal)
        .synchronous(SqliteSynchronous::Normal)
        .foreign_keys(true)
        .busy_timeout(Duration::from_secs(5));
    let db = SqlitePoolOptions::new()
        .max_connections(5)
        .connect_with(options)
        .await
        .context("Datenbank lässt sich nicht öffnen")?;

    backup_before_migration(&db, config, migrator).await?;
    // Gehört dem Kit, damit Migrationen der App auf users(id) verweisen können. Bestandsapps legen sie selbst an.
    if !config.own_users_table {
        sqlx::query(
            "CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY,
                username TEXT NOT NULL UNIQUE,
                display_name TEXT,
                created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
            ) STRICT",
        )
        .execute(&db)
        .await?;
    }
    for table in KIT_TABLES {
        sqlx::query(table).execute(&db).await?;
    }
    migrator.run(&db).await.context("Migration fehlgeschlagen")?;
    Ok(db)
}

/// Schlägt die Sicherung fehl, wird nicht migriert: Ohne Kopie gäbe es keinen Weg zurück.
async fn backup_before_migration(db: &SqlitePool, config: &KitConfig, migrator: &Migrator) -> anyhow::Result<()> {
    let known: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE name = '_sqlx_migrations')")
        .fetch_one(db)
        .await?;
    if !known {
        return Ok(());
    }
    let current: i64 = sqlx::query_scalar("SELECT COALESCE(MAX(version), 0) FROM _sqlx_migrations").fetch_one(db).await?;
    let newest = migrator.iter().map(|m| m.version).max().unwrap_or(0);
    if newest <= current {
        return Ok(());
    }
    let stamp = chrono::Local::now().format("%Y-%m-%d-%H%M%S%3f");
    let file = config.backups_dir().join(format!("vor-update-{stamp}-schema-{current:04}.sqlite"));
    sqlx::query("VACUUM INTO ?")
        .bind(file.to_string_lossy().into_owned())
        .execute(db)
        .await
        .context("Sicherung vor dem Update fehlgeschlagen. Die Datenbank wurde nicht verändert")?;
    tracing::info!(file = %file.display(), "database backed up before migration");

    backup::keep_newest(&config.backups_dir(), "vor-update-", KEEP_BACKUPS)?;
    Ok(())
}
