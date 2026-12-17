//! Integrationstests: Index, Abgleich, Sichtbarkeit, Suche gegen echte EPUB-Dateien.

use std::{io::Write, path::PathBuf, time::Duration};

use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

use super::{query, search::search_books, FullText};
use crate::{state::AppState, test_support::test_state, util::new_id};

/// Schreibt ein minimales EPUB mit den angegebenen Kapiteln (Titel, Text).
pub(crate) fn write_epub(dir: &std::path::Path, title: &str, chapters: &[(&str, &str)]) -> PathBuf {
    let path = dir.join(format!("{}.upload", new_id()));
    let f = std::fs::File::create(&path).unwrap();
    let mut z = ZipWriter::new(f);
    let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
    z.start_file("mimetype", opts).unwrap();
    z.write_all(b"application/epub+zip").unwrap();
    z.start_file("META-INF/container.xml", opts).unwrap();
    z.write_all(br#"<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>"#).unwrap();
    let mut manifest = String::new();
    let mut spine = String::new();
    for (i, _) in chapters.iter().enumerate() {
        manifest.push_str(&format!(r#"<item id="c{i}" href="c{i}.xhtml" media-type="application/xhtml+xml"/>"#));
        spine.push_str(&format!(r#"<itemref idref="c{i}"/>"#));
    }
    z.start_file("OEBPS/content.opf", opts).unwrap();
    z.write_all(
        format!(
            r#"<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>{title}</dc:title><dc:creator>Testautor</dc:creator><dc:language>de</dc:language></metadata>
  <manifest>{manifest}</manifest><spine>{spine}</spine></package>"#
        )
        .as_bytes(),
    )
    .unwrap();
    for (i, (ch_title, body)) in chapters.iter().enumerate() {
        z.start_file(format!("OEBPS/c{i}.xhtml"), opts).unwrap();
        z.write_all(format!("<html><body><h1>{ch_title}</h1><p>{body}</p></body></html>").as_bytes())
            .unwrap();
    }
    z.finish().unwrap();
    path
}

/// Test-Zustand mit eigenem Index im Datenordner (ohne Drosselung).
async fn setup(tag: &str) -> (AppState, i64, PathBuf) {
    let (mut state, uid) = test_state(tag).await;
    let ft = FullText::with_pause(&state.config.data_dir, Duration::ZERO);
    ft.enable().await.unwrap();
    state.fulltext = ft;
    let dir = state.config.tmp_dir();
    (state, uid, dir)
}

async fn find(state: &AppState, uid: i64, q: &str) -> Vec<(String, Vec<String>)> {
    let pool = state.fulltext.pool().await.unwrap();
    let parsed = query::parse(q).expect("Suchbegriff gültig");
    let page = search_books(state, &pool, uid, &parsed, 10, 0).await.unwrap();
    page.books
        .into_iter()
        .map(|b| (b.title, b.stellen.into_iter().map(|s| s.text).collect()))
        .collect()
}

#[tokio::test]
async fn umlaute_phrase_und_praefix_finden_die_stelle() {
    let (state, uid, dir) = setup("ft_basis").await;
    let epub = write_epub(
        &dir,
        "Der Bücherwurm",
        &[("Kapitel Eins", "Im Hof stand die Bücherei mit ihren Fenstern."), ("Kapitel Zwei", "Am Abend regnete es ohne Ende.")],
    );
    crate::ingest::ingest_temp_file(&state, uid, epub, "wurm.epub", None, None).await.unwrap();
    let report = state.fulltext.sync(&state.db, &state.config.books_dir()).await.unwrap();
    assert_eq!(report.indexed, 1);

    let hits = find(&state, uid, "bucherei").await;
    assert_eq!(hits.len(), 1, "Diakritika werden ignoriert");
    assert!(hits[0].1[0].contains("Bücherei"));

    let hits = find(&state, uid, "\"ohne ende\"").await;
    assert_eq!(hits.len(), 1, "Phrase");
    assert!(find(&state, uid, "\"ende ohne\"").await.is_empty(), "Reihenfolge der Phrase zählt");

    let hits = find(&state, uid, "regn").await;
    assert_eq!(hits.len(), 1, "letztes Wort als Präfix");
    assert!(find(&state, uid, "bücherei abend").await.is_empty(), "alle Wörter müssen vorkommen");
}

#[tokio::test]
async fn sichtbarkeit_zwischen_zwei_nutzern() {
    let (state, uid, dir) = setup("ft_sicht").await;
    let lisa: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES ('lisa') RETURNING id")
        .fetch_one(&state.db)
        .await
        .unwrap();
    let epub = write_epub(&dir, "Geheimbuch", &[("Eins", "Der geheime Schlüssel liegt unter dem Stein.")]);
    let out = crate::ingest::ingest_temp_file(&state, uid, epub, "geheim.epub", None, None).await.unwrap();
    state.fulltext.sync(&state.db, &state.config.books_dir()).await.unwrap();

    assert_eq!(find(&state, uid, "geheime").await.len(), 1);
    assert!(find(&state, lisa, "geheime").await.is_empty(), "privates Buch ist für andere unsichtbar");

    sqlx::query("UPDATE books SET shared = 1 WHERE id = ?").bind(&out.book.id).execute(&state.db).await.unwrap();
    assert_eq!(find(&state, lisa, "geheime").await.len(), 1, "freigegebenes Buch ist lesbar");
}

#[tokio::test]
async fn aendern_und_loeschen_halten_den_index_aktuell() {
    let (state, uid, dir) = setup("ft_aendern").await;
    let epub = write_epub(&dir, "Wandel", &[("Eins", "Das alte Wort ist Holunder.")]);
    let out = crate::ingest::ingest_temp_file(&state, uid, epub, "wandel.epub", None, None).await.unwrap();
    state.fulltext.sync(&state.db, &state.config.books_dir()).await.unwrap();
    assert_eq!(find(&state, uid, "holunder").await.len(), 1);

    // Datei ersetzen (neuer Hash): alter Text verschwindet, neuer ist da.
    let (rel, _): (String, String) = sqlx::query_as("SELECT file_path, sha256 FROM book_files WHERE id = ?")
        .bind(&out.file_id)
        .fetch_one(&state.db)
        .await
        .unwrap();
    let target = state.config.books_dir().join(&rel);
    let replacement = write_epub(&dir, "Wandel", &[("Eins", "Jetzt steht hier Kastanie.")]);
    std::fs::copy(&replacement, &target).unwrap();
    sqlx::query("UPDATE book_files SET sha256 = 'neu-' || ? WHERE id = ?")
        .bind(&out.file_id)
        .bind(&out.file_id)
        .execute(&state.db)
        .await
        .unwrap();
    let report = state.fulltext.sync(&state.db, &state.config.books_dir()).await.unwrap();
    assert_eq!(report.indexed, 1);
    assert!(find(&state, uid, "holunder").await.is_empty());
    assert_eq!(find(&state, uid, "kastanie").await.len(), 1);

    // Buch löschen: Abgleich entfernt alle Zeilen.
    sqlx::query("DELETE FROM books WHERE id = ?").bind(&out.book.id).execute(&state.db).await.unwrap();
    let report = state.fulltext.sync(&state.db, &state.config.books_dir()).await.unwrap();
    assert_eq!(report.removed, 1);
    assert!(find(&state, uid, "kastanie").await.is_empty());
    let left: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM chapters").fetch_one(&state.fulltext.pool().await.unwrap()).await.unwrap();
    assert_eq!(left, 0);
}

#[tokio::test]
async fn kaputte_search_db_wird_neu_aufgebaut() {
    let (state, uid, dir) = setup("ft_kaputt_db").await;
    let epub = write_epub(&dir, "Trümmer", &[("Eins", "Ein seltenes Wort: Bernstein.")]);
    crate::ingest::ingest_temp_file(&state, uid, epub, "t.epub", None, None).await.unwrap();
    state.fulltext.sync(&state.db, &state.config.books_dir()).await.unwrap();

    // Index von außen beschädigen, dann neu öffnen: Die App startet, der Index wird neu gefüllt.
    state.fulltext.disable().await;
    std::fs::write(state.fulltext.path(), b"muell statt sqlite").unwrap();
    state.fulltext.enable().await.unwrap();
    assert!(find(&state, uid, "bernstein").await.is_empty());
    state.fulltext.sync(&state.db, &state.config.books_dir()).await.unwrap();
    assert_eq!(find(&state, uid, "bernstein").await.len(), 1);
}

#[tokio::test]
async fn kaputtes_epub_wird_vermerkt_und_nicht_wiederholt() {
    let (state, uid, dir) = setup("ft_kaputt_epub").await;
    let epub = write_epub(&dir, "Defekt", &[("Eins", "Unsichtbarer Text.")]);
    let out = crate::ingest::ingest_temp_file(&state, uid, epub, "d.epub", None, None).await.unwrap();
    let (rel,): (String,) = sqlx::query_as("SELECT file_path FROM book_files WHERE id = ?")
        .bind(&out.file_id)
        .fetch_one(&state.db)
        .await
        .unwrap();
    std::fs::write(state.config.books_dir().join(&rel), b"kein zip").unwrap();
    sqlx::query("UPDATE book_files SET sha256 = 'defekt' WHERE id = ?").bind(&out.file_id).execute(&state.db).await.unwrap();

    let r1 = state.fulltext.sync(&state.db, &state.config.books_dir()).await.unwrap();
    assert_eq!(r1.failed, 1);
    let r2 = state.fulltext.sync(&state.db, &state.config.books_dir()).await.unwrap();
    assert_eq!(r2.failed, 0, "unveränderte Datei wird nicht erneut versucht");
    let (status,): (String,) = sqlx::query_as("SELECT status FROM sources WHERE file_id = ?")
        .bind(&out.file_id)
        .fetch_one(&state.fulltext.pool().await.unwrap())
        .await
        .unwrap();
    assert_eq!(status, "error");
    assert!(find(&state, uid, "unsichtbarer").await.is_empty());
}

#[tokio::test]
async fn ausgeschaltet_loescht_den_index() {
    let (state, uid, dir) = setup("ft_aus").await;
    let epub = write_epub(&dir, "Aus", &[("Eins", "Text zum Löschen.")]);
    crate::ingest::ingest_temp_file(&state, uid, epub, "a.epub", None, None).await.unwrap();
    state.fulltext.sync(&state.db, &state.config.books_dir()).await.unwrap();
    assert!(state.fulltext.path().exists());
    state.fulltext.disable().await;
    assert!(!state.fulltext.path().exists());
    assert!(state.fulltext.pool().await.is_none());
}

#[tokio::test]
async fn unicode_und_operatoren_loesen_keinen_fehler_aus() {
    let (state, uid, dir) = setup("ft_ops").await;
    let epub = write_epub(&dir, "Zeichen", &[("Eins", "Er sagte: \"AND (x) NEAR/2 * ^ :\" und ging.")]);
    crate::ingest::ingest_temp_file(&state, uid, epub, "z.epub", None, None).await.unwrap();
    state.fulltext.sync(&state.db, &state.config.books_dir()).await.unwrap();
    for q in ["AND (", "\"", "x* OR y", "NEAR/2 sagte", "sagte \"", "(((( ging", "*** und", "zéro ÄÖÜ ß"] {
        if query::parse(q).is_some() {
            let _ = find(&state, uid, q).await;
        }
    }
    assert_eq!(find(&state, uid, "sagte und").await.len(), 1);
}
