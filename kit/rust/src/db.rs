//! SQLite öffnen, vor Umstellungen sichern, sicher schreiben.

use std::time::Duration;

use anyhow::Context;
use sqlx::{
    migrate::Migrator,
    sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions, SqliteSynchronous},
    Sqlite, SqlitePool, Transaction,
};

use crate::KitConfig;

const KEEP_BACKUPS: usize = 3;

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

    let mut old: Vec<_> = std::fs::read_dir(config.backups_dir())?
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.file_name().is_some_and(|n| n.to_string_lossy().starts_with("vor-update-")))
        .collect();
    old.sort();
    for path in old.iter().take(old.len().saturating_sub(KEEP_BACKUPS)) {
        let _ = std::fs::remove_file(path);
    }
    Ok(())
}
