//! Abgleich und Indexierung: neue, geänderte und gelöschte EPUBs werden in `search.db` nachgezogen.

use std::{collections::HashMap, path::PathBuf};

use sqlx::SqlitePool;

use super::FullText;
use crate::reader;

/// Größere Dateien werden nicht gelesen (Speicher- und Zeitgrenze).
pub const MAX_EPUB_BYTES: i64 = 120 * 1024 * 1024;
/// Textbudget je Buch in Zeichen; darüber hinaus bleibt der Index unvollständig (Status `partial`).
pub const MAX_CHARS_PER_BOOK: usize = 3_000_000;

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct SyncReport {
    pub indexed: usize,
    pub removed: usize,
    pub failed: usize,
}

struct Todo {
    file_id: String,
    book_id: String,
    sha256: String,
    rel_path: String,
    size: i64,
}

struct ChapterBody {
    idx: usize,
    title: String,
    body: String,
    chars: usize,
}

struct Extracted {
    chapters: Vec<ChapterBody>,
    partial: bool,
}

/// Liest alle Kapitel eines EPUBs. Fehler landen als Notiz im Index, werden aber nicht wiederholt.
fn extract(path: &std::path::Path) -> Result<Extracted, String> {
    let mut chapters = Vec::new();
    let mut total = 0usize;
    let mut partial = false;
    reader::for_each_chapter_text(path, |idx, title, chars| {
        if chars.is_empty() {
            return true;
        }
        if total + chars.len() > MAX_CHARS_PER_BOOK {
            partial = true;
            return false;
        }
        total += chars.len();
        chapters.push(ChapterBody {
            idx,
            title: title.to_string(),
            body: chars.iter().collect(),
            chars: chars.len(),
        });
        true
    })
    .map_err(|e| format!("EPUB nicht lesbar: {e}"))?;
    Ok(Extracted { chapters, partial })
}

async fn remove_source(tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>, file_id: &str) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM passages WHERE rowid IN (SELECT rowid FROM chapters WHERE file_id = ?)")
        .bind(file_id)
        .execute(&mut **tx)
        .await?;
    sqlx::query("DELETE FROM chapters WHERE file_id = ?").bind(file_id).execute(&mut **tx).await?;
    sqlx::query("DELETE FROM sources WHERE file_id = ?").bind(file_id).execute(&mut **tx).await?;
    Ok(())
}

async fn index_one(pool: &SqlitePool, path: PathBuf, item: &Todo) -> Result<&'static str, sqlx::Error> {
    let (status, note, extracted) = if item.size > MAX_EPUB_BYTES {
        ("too_large", Some("Datei zu groß für die Suche".to_string()), None)
    } else if !path.exists() {
        ("error", Some("Datei fehlt".to_string()), None)
    } else {
        match tokio::task::spawn_blocking(move || extract(&path)).await {
            Ok(Ok(ex)) => {
                let status = if ex.partial { "partial" } else { "ok" };
                let note = ex.partial.then(|| "Text zu lang, nur Anfang erfasst".to_string());
                (status, note, Some(ex))
            }
            Ok(Err(msg)) => ("error", Some(msg), None),
            Err(_) => ("error", Some("Indexierung abgebrochen".to_string()), None),
        }
    };

    let mut tx = crate::util::begin_write(pool).await?;
    remove_source(&mut tx, &item.file_id).await?;
    let mut count = 0usize;
    if let Some(ex) = extracted {
        for ch in &ex.chapters {
            let rowid: i64 = sqlx::query_scalar(
                "INSERT INTO chapters (file_id, book_id, chapter_idx, chapter_title, chars) VALUES (?, ?, ?, ?, ?) RETURNING rowid",
            )
            .bind(&item.file_id)
            .bind(&item.book_id)
            .bind(ch.idx as i64)
            .bind(&ch.title)
            .bind(ch.chars as i64)
            .fetch_one(&mut *tx)
            .await?;
            sqlx::query("INSERT INTO passages (rowid, body) VALUES (?, ?)")
                .bind(rowid)
                .bind(&ch.body)
                .execute(&mut *tx)
                .await?;
            count += 1;
        }
    }
    sqlx::query(
        "INSERT INTO sources (file_id, book_id, sha256, status, note, chapters, indexed_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&item.file_id)
    .bind(&item.book_id)
    .bind(&item.sha256)
    .bind(status)
    .bind(note)
    .bind(count as i64)
    .bind(crate::util::now_iso())
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(status)
}

impl FullText {
    /// Gleicht den Index mit den EPUBs der Hauptdatenbank ab. Läuft nie parallel zu sich selbst.
    pub async fn sync(&self, db: &SqlitePool, books_dir: &std::path::Path) -> anyhow::Result<SyncReport> {
        let _guard = self.sync_lock().lock().await;
        let mut report = SyncReport::default();
        let Some(pool) = self.pool().await else {
            return Ok(report);
        };
        self.set_running(true);
        let result = self.sync_inner(db, &pool, books_dir, &mut report).await;
        self.set_running(false);
        // WAL zurückschreiben, damit die Indexdatei nach dem Abgleich nicht unnötig wächst.
        if let Some(pool) = self.pool().await {
            let _ = sqlx::query("PRAGMA wal_checkpoint(TRUNCATE)").execute(&pool).await;
        }
        result.map(|_| report)
    }

    async fn sync_inner(
        &self,
        db: &SqlitePool,
        pool: &SqlitePool,
        books_dir: &std::path::Path,
        report: &mut SyncReport,
    ) -> anyhow::Result<()> {
        let current: Vec<(String, String, String, String, i64)> = sqlx::query_as(
            "SELECT id, book_id, sha256, file_path, file_size FROM book_files WHERE format = 'epub'",
        )
        .fetch_all(db)
        .await?;
        let known: HashMap<String, (String, String)> =
            sqlx::query_as::<_, (String, String, String)>("SELECT file_id, sha256, book_id FROM sources")
                .fetch_all(pool)
                .await?
                .into_iter()
                .map(|(id, sha, book)| (id, (sha, book)))
                .collect();
        let current_ids: std::collections::HashSet<&str> = current.iter().map(|c| c.0.as_str()).collect();

        // Gelöschte oder nicht mehr epub-Dateien entfernen.
        let stale: Vec<String> = known.keys().filter(|k| !current_ids.contains(k.as_str())).cloned().collect();
        for file_id in stale {
            let mut tx = crate::util::begin_write(pool).await?;
            remove_source(&mut tx, &file_id).await?;
            tx.commit().await?;
            report.removed += 1;
        }

        // Neue und geänderte Dateien (Hash-Vergleich), auch nach Zusammenführen oder Aufteilen (anderes Buch). Unveränderte Fehler werden nicht wiederholt.
        let todo: Vec<Todo> = current
            .into_iter()
            .filter(|(id, book, sha, _, _)| known.get(id).map(|(s, b)| s != sha || b != book).unwrap_or(true))
            .map(|(file_id, book_id, sha256, rel_path, size)| Todo { file_id, book_id, sha256, rel_path, size })
            .collect();
        for item in todo {
            let path = books_dir.join(&item.rel_path);
            match index_one(pool, path, &item).await {
                Ok("error") => report.failed += 1,
                Ok(_) => report.indexed += 1,
                Err(e) => {
                    tracing::warn!(error = %e, file = %item.file_id, "Volltextindex: Schreibfehler");
                    return Err(e.into());
                }
            }
            tokio::time::sleep(self.pause()).await;
        }
        Ok(())
    }

}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kaputtes_epub_liefert_fehler() {
        let dir = std::env::temp_dir().join(format!("fulltext-index-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.join("kaputt.epub");
        std::fs::write(&p, b"kein zip").unwrap();
        assert!(extract(&p).is_err());
        let _ = std::fs::remove_file(&p);
    }
}
