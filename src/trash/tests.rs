//! Rundlauf: Nach Löschen bzw. Zusammenführen und Wiederherstellen muss jede Zeile wieder stimmen.

use serde_json::Value;
use sqlx::SqlitePool;

use super::{snapshot::capture, *};
use crate::test_support::{isolated_app, isolated_app_as, test_state};

async fn exec(db: &SqlitePool, sql: &str) {
    sqlx::raw_sql(sqlx::AssertSqlSafe(sql)).execute(db).await.unwrap_or_else(|e| panic!("{e}"));
}

async fn count(db: &SqlitePool, sql: &str) -> i64 {
    sqlx::query_scalar(sqlx::AssertSqlSafe(sql)).fetch_one(db).await.unwrap()
}

/// Buch mit Zeilen in allen Tabellen, die im Alltag am Buch hängen.
async fn add_full_book(state: &AppState, uid: i64, id: &str) {
    let db = &state.db;
    exec(
        db,
        &format!(
            "INSERT INTO books (id, title, authors, added_by, has_cover, cover_version, series, series_index, page_count, description)
               VALUES ('{id}', 'Titel {id}', '[\"Autor {id}\"]', {uid}, 1, 3, 'Reihe', 1.0, 100, 'Zeile 1\nZeile \"2\"');
             INSERT INTO book_files (id, book_id, format, file_path, original_name, file_size, sha256, koreader_hash, original_path)
               VALUES ('f-{id}', '{id}', 'epub', '{id}/f-{id}.epub', 'x.epub', 7, 'sha-{id}', 'hash-{id}', '{id}/original/f-{id}.original.epub');
             INSERT OR IGNORE INTO genres (name) VALUES ('Genre {id}');
             INSERT INTO book_genres SELECT '{id}', id FROM genres WHERE name = 'Genre {id}';
             INSERT INTO reading_states (user_id, book_id, status, ownership, rating, notes)
               VALUES ({uid}, '{id}', 'read', 'digital', 8, 'Notiz {id}');
             INSERT INTO reading_sessions (id, user_id, book_id, created_at) VALUES ('s-{id}', {uid}, '{id}', '2026-01-01T00:00:00Z');
             INSERT INTO rating_history (id, user_id, book_id, rating) VALUES ('r-{id}', {uid}, '{id}', 8);
             INSERT INTO book_quotes (id, user_id, book_id, quote_text, created_at)
               VALUES ('q-{id}', {uid}, '{id}', 'Zitat {id}', '2026-01-01T00:00:00Z');
             INSERT INTO quote_shares (token, quote_id, user_id, created_at) VALUES ('qs-{id}', 'q-{id}', {uid}, '2026-01-01T00:00:00Z');
             INSERT INTO shelves (id, user_id, name) VALUES ('sh-{id}', {uid}, 'Regal {id}');
             INSERT INTO shelf_books (shelf_id, book_id, added_at) VALUES ('sh-{id}', '{id}', '2026-01-01');
             INSERT INTO tags (id, user_id, name, color, created_at) VALUES ('t-{id}', {uid}, 'Tag {id}', '#112233', '2026-01-01T00:00:00Z');
             INSERT INTO book_tags (book_id, tag_id) VALUES ('{id}', 't-{id}');
             INSERT INTO book_shares (token, book_id, user_id, created_at) VALUES ('bs-{id}', '{id}', {uid}, '2026-01-01T00:00:00Z');
             INSERT INTO koreader_sync_history (id, user_id, document, book_id, percentage, timestamp, created_at)
               VALUES ('k-{id}', {uid}, 'hash-{id}', '{id}', 0.5, 1, '2026-01-01T00:00:00Z');
             INSERT INTO activity_events (actor_id, event_type, book_id, quote_id, payload_json) VALUES ({uid}, 'quoted', '{id}', 'q-{id}', '{{}}');
             INSERT INTO reading_goal_books (user_id, year, book_id, position, added_at) VALUES ({uid}, 2026, '{id}', 1, '2026-01-01T00:00:00Z');
             INSERT INTO top_ten (user_id, year, book_id, position) VALUES ({uid}, 2026, '{id}', 1);"
        ),
    )
    .await;
    let dir = state.config.books_dir().join(id);
    std::fs::create_dir_all(dir.join("original")).unwrap();
    std::fs::write(dir.join(format!("f-{id}.epub")), format!("neu {id}")).unwrap();
    std::fs::write(dir.join(format!("original/f-{id}.original.epub")), "alt").unwrap();
    for thumb in [false, true] {
        std::fs::write(crate::covers::cover_path(state, id, thumb), format!("cover {id}")).unwrap();
    }
}

/// Alles, was am Buch hängt, in vergleichbarer Form (ohne Zeitstempel der letzten Änderung).
async fn fingerprint(state: &AppState, id: &str) -> (Vec<String>, Vec<String>, Vec<String>) {
    let mut conn = state.db.acquire().await.unwrap();
    let mut s = capture(&mut conn, id).await.unwrap().unwrap_or_else(|| panic!("{id} fehlt"));
    for r in &mut s.rows {
        r.row.remove("updated_at");
        r.row.remove("cover_version");
    }
    let mut rows: Vec<String> = s.rows.iter().map(|r| format!("{} {}", r.table, Value::Object(r.row.clone()))).collect();
    let mut links: Vec<String> = s.links.iter().map(|l| format!("{l:?}")).collect();
    let mut rest = s.genres.clone();
    rest.extend(s.works.iter().chain(&s.work_books).map(|w| format!("{w:?}")));
    rows.sort();
    links.sort();
    rest.sort();
    (rows, links, rest)
}

async fn trash_id(db: &SqlitePool, book: &str) -> String {
    sqlx::query_scalar("SELECT id FROM book_trash WHERE book_id = ?").bind(book).fetch_one(db).await.unwrap()
}

#[tokio::test]
async fn delete_and_restore_brings_back_every_row_and_file() {
    let (state, uid) = test_state("trash_delete").await;
    let db = &state.db;
    add_full_book(&state, uid, "a").await;
    add_full_book(&state, uid, "b").await;
    // Zweiergruppe: Der Trigger löst das Werk beim Löschen auf.
    exec(db, &format!("INSERT INTO works (id, user_id) VALUES ('w', {uid}); INSERT INTO work_books (user_id, book_id, work_id) VALUES ({uid}, 'a', 'w'), ({uid}, 'b', 'w');")).await;
    let before = fingerprint(&state, "a").await;
    assert!(before.0.len() >= 12, "{:#?}", before.0);
    assert!(before.1.len() >= 3);

    assert!(delete_book(&state, uid, "a").await.unwrap());
    assert!(!delete_book(&state, uid, "a").await.unwrap());
    assert_eq!(count(db, "SELECT COUNT(*) FROM works").await, 0);
    assert_eq!(count(db, "SELECT COUNT(*) FROM genres WHERE name = 'Genre a'").await, 0);
    assert!(!state.config.books_dir().join("a").exists());
    assert!(!crate::covers::cover_path(&state, "a", false).exists());

    let tid = trash_id(db, "a").await;
    assert!(matches!(restore::run(&state, uid + 1, &tid).await, Err(AppError::NotFound)), "fremder Papierkorb");
    restore::run(&state, uid, &tid).await.unwrap();
    assert_eq!(fingerprint(&state, "a").await, before);
    assert_eq!(std::fs::read_to_string(state.config.books_dir().join("a/f-a.epub")).unwrap(), "neu a");
    assert_eq!(std::fs::read_to_string(state.config.books_dir().join("a/original/f-a.original.epub")).unwrap(), "alt");
    assert!(crate::covers::cover_path(&state, "a", true).exists());
    assert_eq!(count(db, "SELECT COUNT(*) FROM book_trash").await, 0);
    assert!(!state.config.data_dir.join("trash").join(tid).exists());
}

#[tokio::test]
async fn restore_skips_rows_whose_shelf_or_tag_is_gone() {
    let (state, uid) = test_state("trash_gone").await;
    let db = &state.db;
    add_full_book(&state, uid, "a").await;
    add_full_book(&state, uid, "quelle").await;
    exec(db, "UPDATE books SET cloned_from_book_id = 'quelle' WHERE id = 'a'").await;
    delete_book(&state, uid, "a").await.unwrap();
    exec(db, "DELETE FROM shelves WHERE id = 'sh-a'; DELETE FROM tags WHERE id = 't-a'; DELETE FROM books WHERE id = 'quelle';").await;

    restore::run(&state, uid, &trash_id(db, "a").await).await.unwrap();
    assert_eq!(count(db, "SELECT COUNT(*) FROM books WHERE id = 'a' AND cloned_from_book_id IS NULL").await, 1);
    assert_eq!(count(db, "SELECT COUNT(*) FROM shelf_books WHERE book_id = 'a'").await, 0);
    assert_eq!(count(db, "SELECT COUNT(*) FROM book_quotes WHERE book_id = 'a'").await, 1);
}

#[tokio::test]
async fn merge_and_restore_separates_both_books_again() {
    let (state, uid) = test_state("trash_merge").await;
    let db = &state.db;
    add_full_book(&state, uid, "keep").await;
    add_full_book(&state, uid, "drop").await;
    add_full_book(&state, uid, "other").await;
    // Das behaltene Buch hat Lücken, die das Zusammenführen füllt; eine Datei liegt doppelt vor.
    exec(
        db,
        &format!(
            "UPDATE books SET has_cover = 0, page_count = NULL, publisher = NULL WHERE id = 'keep';
             UPDATE books SET publisher = 'Verlag' WHERE id = 'drop';
             UPDATE reading_states SET status = 'unread', ownership = 'physical', rating = NULL WHERE book_id = 'keep';
             INSERT INTO book_files (id, book_id, format, file_path, original_name, file_size, sha256)
               VALUES ('dup', 'drop', 'epub', 'drop/dup.epub', 'dup.epub', 3, 'sha-keep');
             INSERT INTO works (id, user_id) VALUES ('w', {uid});
             INSERT INTO work_books (user_id, book_id, work_id) VALUES ({uid}, 'drop', 'w'), ({uid}, 'other', 'w');"
        ),
    )
    .await;
    std::fs::write(state.config.books_dir().join("drop/dup.epub"), "dup").unwrap();
    for thumb in [false, true] {
        std::fs::remove_file(crate::covers::cover_path(&state, "keep", thumb)).unwrap();
    }
    let (keep_before, drop_before, other_before) =
        (fingerprint(&state, "keep").await, fingerprint(&state, "drop").await, fingerprint(&state, "other").await);

    let merged = crate::books::merge_books(&state, uid, "keep", "drop").await.unwrap();
    assert_eq!(merged.files.len(), 2);
    assert!(merged.summary.has_cover);
    assert!(!state.config.books_dir().join("drop/dup.epub").exists(), "doppelte Datei liegt im Papierkorb");

    restore::run(&state, uid, &trash_id(db, "drop").await).await.unwrap();
    assert_eq!(fingerprint(&state, "drop").await, drop_before);
    assert_eq!(fingerprint(&state, "keep").await, keep_before);
    assert_eq!(fingerprint(&state, "other").await, other_before);
    assert_eq!(std::fs::read_to_string(state.config.books_dir().join("drop/dup.epub")).unwrap(), "dup");
    assert!(state.config.books_dir().join("drop/f-drop.epub").exists());
    assert!(crate::covers::cover_path(&state, "drop", false).exists());
    assert!(!crate::covers::cover_path(&state, "keep", false).exists());
}

#[tokio::test]
async fn undoing_a_merge_keeps_later_changes() {
    let (state, uid) = test_state("trash_later").await;
    let db = &state.db;
    add_full_book(&state, uid, "keep").await;
    add_full_book(&state, uid, "drop").await;
    exec(db, "UPDATE books SET publisher = NULL, page_count = NULL WHERE id = 'keep'; UPDATE books SET publisher = 'Alt' WHERE id = 'drop'").await;
    crate::books::merge_books(&state, uid, "keep", "drop").await.unwrap();
    // Danach: Verlag selbst gesetzt, ein umgezogenes Zitat gelöscht.
    exec(db, "UPDATE books SET publisher = 'Neu' WHERE id = 'keep'; DELETE FROM book_quotes WHERE id = 'q-drop'").await;

    restore::run(&state, uid, &trash_id(db, "drop").await).await.unwrap();
    let (publisher, pages): (Option<String>, Option<i64>) =
        sqlx::query_as("SELECT publisher, page_count FROM books WHERE id = 'keep'").fetch_one(db).await.unwrap();
    assert_eq!(publisher.as_deref(), Some("Neu"));
    assert_eq!(pages, None);
    assert_eq!(count(db, "SELECT COUNT(*) FROM book_quotes").await, 1, "gelöschtes Zitat bleibt gelöscht");
}

#[tokio::test]
async fn merged_book_needs_the_kept_book_first() {
    let (state, uid) = test_state("trash_order").await;
    let db = &state.db;
    add_full_book(&state, uid, "keep").await;
    add_full_book(&state, uid, "drop").await;
    let before = fingerprint(&state, "drop").await;
    crate::books::merge_books(&state, uid, "keep", "drop").await.unwrap();
    delete_book(&state, uid, "keep").await.unwrap();
    assert!(!state.config.books_dir().join("drop").exists(), "umgezogene Datei liegt im Papierkorb");

    let tid = trash_id(db, "drop").await;
    let err = restore::run(&state, uid, &tid).await.unwrap_err().to_string();
    assert!(err.contains("Stelle zuerst „Titel keep“ wieder her"), "{err}");
    restore::run(&state, uid, &trash_id(db, "keep").await).await.unwrap();
    restore::run(&state, uid, &tid).await.unwrap();
    assert_eq!(fingerprint(&state, "drop").await, before);
    assert!(state.config.books_dir().join("drop/f-drop.epub").exists());
}

#[tokio::test]
async fn deleting_a_book_leaves_files_of_other_books_alone() {
    let (state, uid) = test_state("trash_foreign").await;
    add_full_book(&state, uid, "a").await;
    add_full_book(&state, uid, "b").await;
    // Datei gehört zu b, liegt aber noch im Ordner von a.
    exec(&state.db, "UPDATE book_files SET book_id = 'b' WHERE id = 'f-a'").await;
    delete_book(&state, uid, "a").await.unwrap();
    assert!(state.config.books_dir().join("a/f-a.epub").exists());
}

#[tokio::test]
async fn expired_entries_and_unknown_folders_are_purged() {
    let (state, uid) = test_state("trash_purge").await;
    let db = &state.db;
    add_full_book(&state, uid, "alt").await;
    add_full_book(&state, uid, "neu").await;
    delete_book(&state, uid, "alt").await.unwrap();
    delete_book(&state, uid, "neu").await.unwrap();
    exec(db, "UPDATE book_trash SET deleted_at = '2020-01-01T00:00:00Z' WHERE book_id = 'alt'").await;
    let (alt, neu) = (trash_id(db, "alt").await, trash_id(db, "neu").await);
    let root = state.config.data_dir.join("trash");
    std::fs::create_dir_all(root.join("fremd")).unwrap();

    assert_eq!(purge_expired(&state).await.unwrap(), 1);
    assert!(!root.join(alt).exists());
    assert!(!root.join("fremd").exists());
    assert!(root.join(neu).join("books/neu/f-neu.epub").exists());
}

#[tokio::test]
async fn http_delete_undo_and_empty() {
    let app = isolated_app("trash_http").await;
    add_full_book(&app.state, app.uid, "a").await;
    add_full_book(&app.state, app.uid, "b").await;
    let c = &app.client;
    assert_eq!(c.delete(app.url("/api/books/a")).send().await.unwrap().status(), 204);
    let list: Value = c.get(app.url("/api/trash")).send().await.unwrap().json().await.unwrap();
    assert_eq!(list[0]["title"], "Titel a");
    assert_eq!(list[0]["days_left"], 30);
    assert_eq!(list[0]["file_size"], 7);
    assert!(list[0].get("snapshot").is_none());

    assert_eq!(c.post(app.url("/api/trash/books/a/restore")).send().await.unwrap().status(), 200);
    assert_eq!(c.get(app.url("/api/books/a")).send().await.unwrap().status(), 200);

    let body = serde_json::json!({ "book_ids": ["a", "b"], "action": "delete" });
    let res: Value = c.post(app.url("/api/books/bulk")).json(&body).send().await.unwrap().json().await.unwrap();
    assert_eq!(res["affected"], 2);
    let res: Value = c.delete(app.url("/api/trash")).send().await.unwrap().json().await.unwrap();
    assert_eq!(res["removed"], 2);
    assert_eq!(c.post(app.url("/api/trash/books/a/restore")).send().await.unwrap().status(), 404);
    assert_eq!(count(&app.state.db, "SELECT COUNT(*) FROM audit_log WHERE action = 'book_purge'").await, 2);
}

#[tokio::test]
async fn other_users_never_see_the_entry() {
    let app = isolated_app_as("trash_iso", "anna").await;
    add_full_book(&app.state, app.uid, "a").await; // gehört moritz
    delete_book(&app.state, app.uid, "a").await.unwrap();
    let list: Value = app.client.get(app.url("/api/trash")).send().await.unwrap().json().await.unwrap();
    assert_eq!(list, serde_json::json!([]));
    let tid = trash_id(&app.state.db, "a").await;
    assert_eq!(app.client.post(app.url(&format!("/api/trash/{tid}/restore"))).send().await.unwrap().status(), 404);
    assert_eq!(app.client.delete(app.url(&format!("/api/trash/{tid}"))).send().await.unwrap().status(), 404);
}
