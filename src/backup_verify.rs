//! Prüfung einer Wiederherstellung (T06).
//!
//! `library verify-restore <DATA_DIR>` öffnet die Datenbank im Zielordner nur
//! lesend, prüft `PRAGMA integrity_check`, zählt Kerndaten und vergleicht jede
//! referenzierte Buchdatei per SHA-256. Fehlende Dateien und Cover werden
//! gemeldet. Am Zielordner wird nichts verändert (außer SQLite-Hilfsdateien
//! `-shm`/`-wal`, die SQLite beim Öffnen anlegen kann).

use std::path::{Path, PathBuf};

use serde::Serialize;
use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};

#[derive(Debug, Default, Serialize)]
pub struct RestoreReport {
    pub data_dir: String,
    pub integrity: String,
    pub users: i64,
    pub books: i64,
    pub reading_states: i64,
    pub shelf_assignments: i64,
    pub files_ok: usize,
    pub files_missing: Vec<String>,
    pub files_checksum_mismatch: Vec<String>,
    pub covers_missing: Vec<String>,
}

impl RestoreReport {
    pub fn is_ok(&self) -> bool {
        self.integrity == "ok"
            && self.files_missing.is_empty()
            && self.files_checksum_mismatch.is_empty()
            && self.covers_missing.is_empty()
    }

    pub fn render(&self) -> String {
        let mut out = vec![
            format!("Restore-Prüfung: {}", self.data_dir),
            format!("  SQLite integrity_check: {}", self.integrity),
            format!(
                "  Nutzer: {} · Bücher: {} · Lesestände: {} · Regalzuordnungen: {}",
                self.users, self.books, self.reading_states, self.shelf_assignments
            ),
            format!("  Dateien mit passender Prüfsumme: {}", self.files_ok),
        ];
        let list = |label: &str, items: &[String]| {
            if items.is_empty() {
                None
            } else {
                Some(format!("  {label} ({}): {}", items.len(), items.join(", ")))
            }
        };
        out.extend(list("FEHLENDE Dateien", &self.files_missing));
        out.extend(list("Prüfsumme ABWEICHEND", &self.files_checksum_mismatch));
        out.extend(list("FEHLENDE Cover", &self.covers_missing));
        out.push(if self.is_ok() { "  Ergebnis: OK".into() } else { "  Ergebnis: FEHLER".into() });
        out.join("\n")
    }
}

pub async fn verify_restore(data_dir: &Path) -> anyhow::Result<RestoreReport> {
    let db_path = data_dir.join("library.sqlite");
    anyhow::ensure!(db_path.is_file(), "Keine Datenbank gefunden: {}", db_path.display());

    let opts = SqliteConnectOptions::new().filename(&db_path).read_only(true);
    let db = SqlitePoolOptions::new().max_connections(1).connect_with(opts).await?;

    let integrity_rows: Vec<String> = sqlx::query_scalar("PRAGMA integrity_check").fetch_all(&db).await?;
    let mut report = RestoreReport {
        data_dir: data_dir.display().to_string(),
        integrity: integrity_rows.join("; "),
        ..RestoreReport::default()
    };
    let count = |sql: &'static str| {
        let db = db.clone();
        async move { sqlx::query_scalar::<_, i64>(sql).fetch_one(&db).await }
    };
    report.users = count("SELECT COUNT(*) FROM users").await?;
    report.books = count("SELECT COUNT(*) FROM books").await?;
    report.reading_states = count("SELECT COUNT(*) FROM reading_states").await?;
    report.shelf_assignments = count("SELECT COUNT(*) FROM shelf_books").await?;

    let books_dir = data_dir.join("books");
    let files: Vec<(String, String, String)> =
        sqlx::query_as("SELECT id, file_path, sha256 FROM book_files ORDER BY id")
            .fetch_all(&db)
            .await?;
    for (id, rel, expected) in files {
        let path: PathBuf = books_dir.join(&rel);
        if !path.is_file() {
            report.files_missing.push(format!("{id} ({rel})"));
            continue;
        }
        let (actual, _) = crate::ingest::sha256_file(&path)
            .await
            .map_err(|e| anyhow::anyhow!("{rel}: {e}"))?;
        if actual.eq_ignore_ascii_case(&expected) {
            report.files_ok += 1;
        } else {
            report.files_checksum_mismatch.push(format!("{id} ({rel})"));
        }
    }

    let covers_dir = data_dir.join("covers");
    let with_cover: Vec<String> = sqlx::query_scalar("SELECT id FROM books WHERE has_cover = 1 ORDER BY id")
        .fetch_all(&db)
        .await?;
    for id in with_cover {
        if !covers_dir.join(format!("{id}.jpg")).is_file() {
            report.covers_missing.push(id);
        }
    }

    db.close().await;
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{state::AppState, test_support::test_state, util::new_id};
    use std::io::Write;
    use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

    fn write_epub(state: &AppState, title: &str) -> PathBuf {
        let path = state.config.tmp_dir().join(format!("{}.upload", new_id()));
        let f = std::fs::File::create(&path).unwrap();
        let mut z = ZipWriter::new(f);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        z.start_file("mimetype", opts).unwrap();
        z.write_all(b"application/epub+zip").unwrap();
        z.start_file("META-INF/container.xml", opts).unwrap();
        z.write_all(br#"<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>"#).unwrap();
        z.start_file("OEBPS/content.opf", opts).unwrap();
        z.write_all(
            format!(
                r#"<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>{title}</dc:title>
    <dc:creator>Restore Autorin</dc:creator>
    <dc:language>de</dc:language>
  </metadata>
  <manifest><item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/></manifest>
  <spine><itemref idref="ch1"/></spine>
</package>"#
            )
            .as_bytes(),
        )
        .unwrap();
        z.start_file("OEBPS/ch1.xhtml", opts).unwrap();
        z.write_all(format!("<html><body><h1>{title}</h1><p>Inhalt.</p></body></html>").as_bytes())
            .unwrap();
        z.finish().unwrap();
        path
    }

    fn png_bytes() -> Vec<u8> {
        let img = image::RgbImage::from_fn(200, 300, |x, y| image::Rgb([(x % 255) as u8, 40, (y % 255) as u8]));
        let mut buf = std::io::Cursor::new(Vec::new());
        image::DynamicImage::ImageRgb8(img)
            .write_to(&mut buf, image::ImageFormat::Png)
            .unwrap();
        buf.into_inner()
    }

    fn copy_dir(src: &Path, dst: &Path) {
        std::fs::create_dir_all(dst).unwrap();
        for e in std::fs::read_dir(src).unwrap().flatten() {
            let to = dst.join(e.file_name());
            if e.path().is_dir() {
                copy_dir(&e.path(), &to);
            } else {
                std::fs::copy(e.path(), to).unwrap();
            }
        }
    }

    /// Relative Pfade und Größen aller Dateien unter `dir`, sortiert.
    fn fingerprint(dir: &Path) -> Vec<(String, u64)> {
        let mut out = Vec::new();
        fn walk(base: &Path, dir: &Path, out: &mut Vec<(String, u64)>) {
            for e in std::fs::read_dir(dir).unwrap().flatten() {
                let p = e.path();
                if p.is_dir() {
                    walk(base, &p, out);
                } else {
                    let rel = p.strip_prefix(base).unwrap().to_string_lossy().to_string();
                    out.push((rel, e.metadata().unwrap().len()));
                }
            }
        }
        walk(dir, dir, &mut out);
        out.sort();
        out
    }

    #[tokio::test]
    async fn backup_restores_into_empty_target_and_detects_missing_media() {
        let (state, uid) = test_state("restore_src").await;
        let uid2: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES ('lisa') RETURNING id")
            .fetch_one(&state.db)
            .await
            .unwrap();

        // Fixture: zwei Bücher mit Datei, eins mit Cover, Lesestände für zwei Nutzer, Regal.
        let a = crate::ingest::ingest_temp_file(&state, uid, write_epub(&state, "Restore Eins"), "eins.epub", None, None)
            .await
            .unwrap();
        let b = crate::ingest::ingest_temp_file(&state, uid, write_epub(&state, "Restore Zwei"), "zwei.epub", None, None)
            .await
            .unwrap();
        crate::covers::store_cover(&state, &a.book.id, png_bytes()).await.unwrap();
        for (user, book, status, page) in [(uid, &a.book.id, "reading", 42), (uid2, &a.book.id, "read", 0), (uid2, &b.book.id, "reading", 7)] {
            sqlx::query(
                "INSERT INTO reading_states (user_id, book_id, status, current_page, updated_at)
                 VALUES (?, ?, ?, ?, '2026-12-01T10:00:00Z')
                 ON CONFLICT(user_id, book_id) DO UPDATE SET status = excluded.status, current_page = excluded.current_page",
            )
            .bind(user)
            .bind(book)
            .bind(status)
            .bind(page)
            .execute(&state.db)
            .await
            .unwrap();
        }
        sqlx::query("INSERT INTO shelves (id, user_id, name) VALUES ('s1', ?, 'Urlaub')")
            .bind(uid2)
            .execute(&state.db)
            .await
            .unwrap();
        sqlx::query("INSERT INTO shelf_books (shelf_id, book_id) VALUES ('s1', ?)")
            .bind(&b.book.id)
            .execute(&state.db)
            .await
            .unwrap();

        // Gesamtbackup laut SETUP.md: konsistenter DB-Snapshot + books/ + covers/.
        let snap = crate::jobs::run_sqlite_backup(&state, 3).await.unwrap();
        let src_dir = state.config.data_dir.clone();
        let before = fingerprint(&src_dir.join("books"));
        let covers_before = fingerprint(&src_dir.join("covers"));

        // Restore in ein leeres, isoliertes Ziel.
        let target = std::env::temp_dir().join(format!("lib_restore_target_{}", new_id()));
        assert!(!target.exists());
        std::fs::create_dir_all(&target).unwrap();
        std::fs::copy(state.config.backups_dir().join(&snap.filename), target.join("library.sqlite")).unwrap();
        copy_dir(&src_dir.join("books"), &target.join("books"));
        copy_dir(&src_dir.join("covers"), &target.join("covers"));

        let report = verify_restore(&target).await.unwrap();
        assert!(report.is_ok(), "{}", report.render());
        assert_eq!(report.integrity, "ok");
        assert_eq!(report.users, 2);
        assert_eq!(report.books, 2);
        assert_eq!(report.files_ok, 2);
        assert_eq!(report.shelf_assignments, 1);
        assert!(report.reading_states >= 3);

        // Lesestände und Nutzerzuordnung im Ziel prüfen.
        let opts = SqliteConnectOptions::new().filename(target.join("library.sqlite")).read_only(true);
        let restored = SqlitePoolOptions::new().max_connections(1).connect_with(opts).await.unwrap();
        let page: i64 = sqlx::query_scalar("SELECT current_page FROM reading_states WHERE user_id = ? AND book_id = ?")
            .bind(uid)
            .bind(&a.book.id)
            .fetch_one(&restored)
            .await
            .unwrap();
        assert_eq!(page, 42);
        let shelf_owner: i64 = sqlx::query_scalar("SELECT user_id FROM shelves WHERE id = 's1'")
            .fetch_one(&restored)
            .await
            .unwrap();
        assert_eq!(shelf_owner, uid2);

        // Ein Buch lässt sich nach Restore öffnen.
        let rel: String = sqlx::query_scalar("SELECT file_path FROM book_files WHERE book_id = ?")
            .bind(&a.book.id)
            .fetch_one(&restored)
            .await
            .unwrap();
        restored.close().await;
        let meta = crate::ebook::extract(&target.join("books").join(&rel), crate::ebook::Format::Epub, 1800).unwrap();
        assert_eq!(meta.title.as_deref(), Some("Restore Eins"));

        // Produktive (Quell-)Daten blieben unberührt.
        assert_eq!(fingerprint(&src_dir.join("books")), before);
        assert_eq!(fingerprint(&src_dir.join("covers")), covers_before);

        // Fehlende und veränderte Medien werden erkannt.
        std::fs::remove_file(target.join("books").join(&rel)).unwrap();
        let other_rel: String = {
            let opts = SqliteConnectOptions::new().filename(target.join("library.sqlite")).read_only(true);
            let db = SqlitePoolOptions::new().max_connections(1).connect_with(opts).await.unwrap();
            let r = sqlx::query_scalar("SELECT file_path FROM book_files WHERE book_id = ?")
                .bind(&b.book.id)
                .fetch_one(&db)
                .await
                .unwrap();
            db.close().await;
            r
        };
        std::fs::write(target.join("books").join(&other_rel), b"PK\x03\x04 kaputt").unwrap();
        std::fs::remove_file(target.join("covers").join(format!("{}.jpg", a.book.id))).unwrap();
        let report = verify_restore(&target).await.unwrap();
        assert!(!report.is_ok());
        assert_eq!(report.files_missing.len(), 1);
        assert_eq!(report.files_checksum_mismatch.len(), 1);
        assert_eq!(report.covers_missing, vec![a.book.id.clone()]);

        let _ = std::fs::remove_dir_all(&target);
    }
}
