//! Eigene SQLite-Datei `search.db` für den Volltextindex (getrennt von der Hauptdatenbank).
//!
//! Die Datei ist jederzeit neu aufbaubar: Fehlt sie, ist sie beschädigt oder hat eine andere
//! Schemaversion (`PRAGMA user_version`), wird sie gelöscht und leer neu angelegt.

use std::{
    path::{Path, PathBuf},
    str::FromStr,
    time::Duration,
};

use anyhow::{bail, Context};
use sqlx::{
    sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions, SqliteSynchronous},
    SqlitePool,
};

pub const SCHEMA_VERSION: i64 = 1;
pub const FILE_NAME: &str = "search.db";

const SCHEMA: &[&str] = &[
    "CREATE TABLE IF NOT EXISTS sources (
        file_id    TEXT PRIMARY KEY,
        book_id    TEXT NOT NULL,
        sha256     TEXT NOT NULL,
        status     TEXT NOT NULL,
        note       TEXT,
        chapters   INTEGER NOT NULL DEFAULT 0,
        indexed_at TEXT NOT NULL
    )",
    "CREATE INDEX IF NOT EXISTS idx_sources_book ON sources(book_id)",
    "CREATE TABLE IF NOT EXISTS chapters (
        rowid         INTEGER PRIMARY KEY AUTOINCREMENT,
        file_id       TEXT NOT NULL,
        book_id       TEXT NOT NULL,
        chapter_idx   INTEGER NOT NULL,
        chapter_title TEXT NOT NULL,
        chars         INTEGER NOT NULL
    )",
    "CREATE INDEX IF NOT EXISTS idx_chapters_file ON chapters(file_id)",
    "CREATE INDEX IF NOT EXISTS idx_chapters_book ON chapters(book_id)",
    // Contentless: Der Text wird nicht gespeichert, nur der Index. Auszüge liest die Suche aus dem EPUB.
    "CREATE VIRTUAL TABLE IF NOT EXISTS passages USING fts5(
        body,
        content='',
        contentless_delete=1,
        tokenize='unicode61 remove_diacritics 2'
    )",
];

pub fn db_path(data_dir: &Path) -> PathBuf {
    data_dir.join(FILE_NAME)
}

/// Löscht die Indexdatei samt WAL- und SHM-Dateien. Fehlende Dateien sind kein Fehler.
pub fn remove_files(path: &Path) {
    for suffix in ["", "-wal", "-shm", "-journal"] {
        let mut p = path.as_os_str().to_owned();
        p.push(suffix);
        let _ = std::fs::remove_file(PathBuf::from(p));
    }
}

/// Gesamtgröße der Indexdateien in Bytes.
pub fn size_bytes(path: &Path) -> u64 {
    ["", "-wal", "-shm"]
        .iter()
        .filter_map(|suffix| {
            let mut p = path.as_os_str().to_owned();
            p.push(suffix);
            std::fs::metadata(PathBuf::from(p)).ok().map(|m| m.len())
        })
        .sum()
}

/// Öffnet die Datei, prüft sie und legt bei Bedarf das Schema an.
pub async fn open(path: &Path) -> anyhow::Result<SqlitePool> {
    let options = SqliteConnectOptions::from_str(&format!("sqlite://{}", path.display()))
        .context("ungültiger Pfad für search.db")?
        .create_if_missing(true)
        .journal_mode(SqliteJournalMode::Wal)
        .synchronous(SqliteSynchronous::Normal)
        .busy_timeout(Duration::from_secs(5));
    let pool = SqlitePoolOptions::new()
        .max_connections(2)
        .idle_timeout(Duration::from_secs(120))
        .connect_with(options)
        .await?;

    let check: String = sqlx::query_scalar("PRAGMA quick_check(1)").fetch_one(&pool).await?;
    if check != "ok" {
        bail!("search.db fehlerhaft: {check}");
    }
    let version: i64 = sqlx::query_scalar("PRAGMA user_version").fetch_one(&pool).await?;
    match version {
        0 => {
            for stmt in SCHEMA {
                sqlx::query(*stmt).execute(&pool).await?;
            }
            sqlx::query(sqlx::AssertSqlSafe(format!("PRAGMA user_version = {SCHEMA_VERSION}")))
                .execute(&pool)
                .await?;
        }
        v if v == SCHEMA_VERSION => {}
        other => bail!("search.db hat Schemaversion {other}, erwartet {SCHEMA_VERSION}"),
    }
    Ok(pool)
}

/// Öffnet den Index; bei jedem Fehler wird die Datei verworfen und neu angelegt.
/// Gibt `true` zurück, wenn ein Neuaufbau nötig war.
pub async fn open_or_rebuild(path: &Path) -> anyhow::Result<(SqlitePool, bool)> {
    match open(path).await {
        Ok(pool) => Ok((pool, false)),
        Err(err) => {
            tracing::warn!(error = %err, "search.db ist unbrauchbar, wird neu aufgebaut");
            remove_files(path);
            Ok((open(path).await?, true))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp_path(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("fulltext-store-{tag}-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir.join(FILE_NAME)
    }

    #[tokio::test]
    async fn neu_anlegen_und_wiederöffnen() {
        let path = tmp_path("neu");
        remove_files(&path);
        let (_pool, rebuilt) = open_or_rebuild(&path).await.unwrap();
        assert!(!rebuilt);
        drop(_pool);
        let (_pool, rebuilt) = open_or_rebuild(&path).await.unwrap();
        assert!(!rebuilt);
        remove_files(&path);
    }

    #[tokio::test]
    async fn kaputte_datei_wird_neu_aufgebaut() {
        let path = tmp_path("kaputt");
        remove_files(&path);
        std::fs::write(&path, b"das ist keine sqlite datei, sondern muell").unwrap();
        let (pool, rebuilt) = open_or_rebuild(&path).await.unwrap();
        assert!(rebuilt);
        let n: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sources").fetch_one(&pool).await.unwrap();
        assert_eq!(n, 0);
        drop(pool);
        remove_files(&path);
    }

    #[tokio::test]
    async fn alte_schemaversion_wird_neu_aufgebaut() {
        let path = tmp_path("alt");
        remove_files(&path);
        {
            let pool = open(&path).await.unwrap();
            sqlx::query("PRAGMA user_version = 99").execute(&pool).await.unwrap();
        }
        let (_pool, rebuilt) = open_or_rebuild(&path).await.unwrap();
        assert!(rebuilt);
        drop(_pool);
        remove_files(&path);
    }
}
