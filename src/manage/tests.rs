use serde_json::{json, Value};
use sqlx::SqlitePool;

use super::*;
use crate::{
    error::AppError,
    test_support::{isolated_app, test_state},
};

async fn add(db: &SqlitePool, uid: i64, id: &str, authors: &str, genres: &[&str], series: Option<&str>) {
    sqlx::query("INSERT INTO books (id, title, authors, added_by, series, series_index) VALUES (?, ?, ?, ?, ?, 2)")
        .bind(id)
        .bind(format!("Titel {id}"))
        .bind(authors)
        .bind(uid)
        .bind(series)
        .execute(db)
        .await
        .unwrap();
    let mut conn = db.acquire().await.unwrap();
    let g: Vec<String> = genres.iter().map(|g| g.to_string()).collect();
    crate::books::set_genres(&mut conn, id, &g).await.unwrap();
}

async fn add_user(db: &SqlitePool, name: &str) -> i64 {
    sqlx::query_scalar("INSERT INTO users (username) VALUES (?) RETURNING id").bind(name).fetch_one(db).await.unwrap()
}

async fn text(db: &SqlitePool, sql: &str) -> Option<String> {
    sqlx::query_scalar(sqlx::AssertSqlSafe(sql)).fetch_one(db).await.unwrap()
}

async fn genres(db: &SqlitePool, id: &str) -> Vec<String> {
    sqlx::query_scalar("SELECT g.name FROM genres g JOIN book_genres bg ON bg.genre_id = g.id WHERE bg.book_id = ? ORDER BY g.name COLLATE BINARY")
        .bind(id)
        .fetch_all(db)
        .await
        .unwrap()
}

async fn do_rename(db: &SqlitePool, uid: i64, kind: NameKind, from: &[&str], to: &str) -> crate::error::AppResult<usize> {
    let mut conn = db.acquire().await.unwrap();
    let body = RenameBody { kind, from: from.iter().map(|s| s.to_string()).collect(), to: to.into() };
    rename(&mut conn, uid, &body).await.map(|v| v.len())
}

#[tokio::test]
async fn similar_names_are_grouped() {
    let (state, uid) = test_state("names_groups").await;
    let db = &state.db;
    add(db, uid, "1", r#"["Stanisław Lem"]"#, &["Sci-Fi", "Krimi"], Some("Die Foundation Reihe")).await;
    add(db, uid, "2", r#"["Lem, Stanislaw"]"#, &["Science Fiction"], Some("Foundation")).await;
    add(db, uid, "3", r#"["Stanisław Lem", "Karl Dedecius"]"#, &["Fantasy"], Some("Der Turm")).await;
    let mut conn = db.acquire().await.unwrap();
    let a = list_names(&mut conn, uid, NameKind::Author).await.unwrap();
    assert_eq!(a.items.len(), 3);
    assert_eq!(a.groups, vec![vec!["Stanisław Lem".to_string(), "Lem, Stanislaw".into()]], "häufigste zuerst");
    assert_eq!(list_names(&mut conn, uid, NameKind::Genre).await.unwrap().groups, vec![vec!["Sci-Fi".to_string(), "Science Fiction".into()]]);
    assert_eq!(list_names(&mut conn, uid, NameKind::Series).await.unwrap().groups, vec![vec!["Die Foundation Reihe".to_string(), "Foundation".into()]]);
}

#[tokio::test]
async fn renaming_merges_and_only_touches_own_books() {
    let (state, uid) = test_state("names_rename").await;
    let db = &state.db;
    let anna = add_user(db, "anna").await;
    add(db, uid, "1", r#"["A. Autor","B"]"#, &["Sci-Fi", "Science-Fiction", "fantasy"], Some("Alt")).await;
    add(db, uid, "2", r#"["Anton Autor","A. Autor"]"#, &["krimi"], None).await;
    add(db, anna, "x", r#"["A. Autor"]"#, &["Sci-Fi", "krimi"], Some("Alt")).await;

    assert_eq!(do_rename(db, uid, NameKind::Author, &["A. Autor"], " Anton  Autor ").await.unwrap(), 2);
    assert_eq!(text(db, "SELECT authors FROM books WHERE id = '1'").await.unwrap(), r#"["Anton Autor","B"]"#);
    assert_eq!(text(db, "SELECT authors FROM books WHERE id = '2'").await.unwrap(), r#"["Anton Autor"]"#);
    assert_eq!(text(db, "SELECT authors FROM books WHERE id = 'x'").await.unwrap(), r#"["A. Autor"]"#);

    assert_eq!(do_rename(db, uid, NameKind::Genre, &["Sci-Fi"], "Science-Fiction").await.unwrap(), 1);
    assert_eq!(genres(db, "1").await, ["Science-Fiction", "fantasy"]);
    assert_eq!(genres(db, "x").await, ["Sci-Fi", "krimi"]);
    // Nur die Schreibweise: geht bei allein genutzten Genres, gemeinsame bleiben unverändert.
    do_rename(db, uid, NameKind::Genre, &["fantasy"], "Fantasy").await.unwrap();
    assert_eq!(genres(db, "1").await, ["Fantasy", "Science-Fiction"]);
    do_rename(db, uid, NameKind::Genre, &["krimi"], "Krimi").await.unwrap();
    assert_eq!(genres(db, "x").await, ["Sci-Fi", "krimi"]);

    assert_eq!(do_rename(db, uid, NameKind::Series, &["Alt"], "Neu").await.unwrap(), 1);
    assert_eq!(text(db, "SELECT series FROM books WHERE id = 'x'").await.as_deref(), Some("Alt"));
    assert!(do_rename(db, uid, NameKind::Series, &["Neu"], "  ").await.is_err());
    assert!(matches!(do_rename(db, uid, NameKind::Series, &["Gibt es nicht"], "Egal").await, Err(AppError::NotFound)));
}

#[tokio::test]
async fn bulk_fields_and_bulk_tags_over_http() {
    let app = isolated_app("bulk_fields").await;
    let db = &app.state.db;
    let anna = add_user(db, "anna").await;
    add(db, app.uid, "1", r#"["Alt"]"#, &["Krimi"], Some("Reihe")).await;
    add(db, app.uid, "2", r#"["Alt"]"#, &[], None).await;
    add(db, anna, "x", r#"["Fremd"]"#, &[], None).await;
    sqlx::query("UPDATE books SET shared = 1 WHERE id = 'x'").execute(db).await.unwrap();
    let post = |body: Value| app.client.post(app.url("/api/books/bulk")).json(&body).send();

    let ids = json!(["1", "2", "x"]);
    let res: Value = post(json!({ "book_ids": ids, "action": "fields", "fields": { "genres": ["krimi", "Roman"], "language": "DE", "series": "reihe" } }))
        .await.unwrap().json().await.unwrap();
    assert_eq!(res["affected"], 2);
    assert_eq!(genres(db, "1").await, ["Krimi", "Roman"]);
    assert_eq!(text(db, "SELECT language FROM books WHERE id = '2'").await.as_deref(), Some("de"));
    assert_eq!(text(db, "SELECT authors FROM books WHERE id = '1'").await.as_deref(), Some(r#"["Alt"]"#), "leeres Feld bleibt");
    assert_eq!(text(db, "SELECT CAST(series_index AS TEXT) FROM books WHERE id = '1'").await.as_deref(), Some("2.0"), "gleiche Reihe behält die Nummer");
    assert_eq!(text(db, "SELECT CAST(series_index AS TEXT) FROM books WHERE id = '2'").await, None);
    assert_eq!(text(db, "SELECT language FROM books WHERE id = 'x'").await, None, "fremdes Buch bleibt unberührt");

    post(json!({ "book_ids": ["1"], "action": "fields", "fields": { "genres": ["Lyrik"], "replace_genres": true, "authors": ["Neu", " neu "] } })).await.unwrap();
    assert_eq!(genres(db, "1").await, ["Lyrik"]);
    assert_eq!(text(db, "SELECT authors FROM books WHERE id = '1'").await.as_deref(), Some(r#"["Neu"]"#));
    assert_eq!(post(json!({ "book_ids": ["1"], "action": "fields", "fields": { "publisher": " " } })).await.unwrap().status(), 400);

    // Früher ein Serverfehler: Tag für mehrere Bücher setzen.
    let tag: Value = app.client.post(app.url("/api/tags")).json(&json!({ "name": "Test", "color": "#112233" })).send().await.unwrap().json().await.unwrap();
    let res: Value = post(json!({ "book_ids": ["1", "2"], "action": "tag_add", "tag_id": tag["id"] })).await.unwrap().json().await.unwrap();
    assert_eq!(res["affected"], 2);
}

async fn add_file(state: &crate::AppState, id: &str, book: &str, size: i64) {
    let rel = format!("{book}/{id}.epub");
    std::fs::create_dir_all(state.config.books_dir().join(book)).unwrap();
    std::fs::write(state.config.books_dir().join(&rel), vec![b'x'; size as usize]).unwrap();
    sqlx::query(
        "INSERT INTO book_files (id, book_id, format, file_path, original_name, file_size, sha256, koreader_hash)
         VALUES (?1, ?2, 'epub', ?3, ?1 || ' - Autorin.epub', ?4, 'sha-' || ?1, 'hash-' || ?1)",
    )
    .bind(id)
    .bind(book)
    .bind(rel)
    .bind(size)
    .execute(&state.db)
    .await
    .unwrap();
}

fn split(files: &[&str], target: Option<&str>, title: Option<&str>) -> SplitBody {
    SplitBody {
        file_ids: files.iter().map(|f| f.to_string()).collect(),
        target_book_id: target.map(String::from),
        title: title.map(String::from),
        authors: vec![],
    }
}

#[tokio::test]
async fn split_moves_files_quotes_and_positions() {
    let (state, uid) = test_state("split").await;
    let db = &state.db;
    let anna = add_user(db, "anna").await;
    add(db, uid, "a", r#"["Autor"]"#, &[], None).await;
    add(db, uid, "b", r#"["Autor"]"#, &[], None).await;
    add(db, anna, "x", "[]", &[], None).await;
    add_file(&state, "f1", "a", 10).await;
    add_file(&state, "f2", "a", 20).await;
    for sql in [
        "INSERT INTO reading_states (user_id, book_id, ownership) VALUES (1, 'a', 'both')",
        "INSERT INTO book_quotes (id, user_id, book_id, quote_text, file_id) VALUES ('q1', 1, 'a', 'eins', 'f1'), ('q2', 1, 'a', 'zwei', NULL)",
        "INSERT INTO koreader_sync_history (id, user_id, document, book_id, percentage, timestamp, created_at) VALUES ('k', 1, 'hash-f1', 'a', 0.5, 1, '')",
    ] {
        sqlx::query(sql).execute(db).await.unwrap();
    }

    let new = split_book(&state, uid, "a", split(&["f1"], None, Some("Neues Buch"))).await.unwrap();
    assert_eq!(new.summary.title, "Neues Buch");
    assert_eq!(new.summary.ownership, "digital");
    assert_eq!(new.files.len(), 1);
    assert_eq!(new.quotes.len(), 1);
    let id = new.summary.id.clone();
    assert_eq!(text(db, "SELECT book_id FROM koreader_sync_history").await, Some(id.clone()));
    assert_eq!(text(db, "SELECT ownership FROM reading_states WHERE book_id = 'a'").await.as_deref(), Some("both"), "eine Datei ist noch da");

    // Letzte Datei in ein vorhandenes Buch: Das alte bleibt als physisches Buch.
    split_book(&state, uid, "a", split(&["f2"], Some("b"), None)).await.unwrap();
    assert_eq!(text(db, "SELECT ownership FROM reading_states WHERE book_id = 'a'").await.as_deref(), Some("physical"));
    assert_eq!(text(db, "SELECT book_id FROM book_files WHERE id = 'f2'").await.as_deref(), Some("b"));

    // Das alte Buch zu löschen darf die verschobene Datei nicht mitnehmen.
    crate::trash::delete_book(&state, uid, "a").await.unwrap();
    assert!(state.config.books_dir().join("a/f2.epub").exists());

    assert!(split_book(&state, uid, "b", split(&[], None, None)).await.is_err());
    assert!(split_book(&state, uid, "b", split(&["f1"], None, None)).await.is_err(), "Datei gehört zu einem anderen Buch");
    assert!(split_book(&state, uid, "b", split(&["f2"], Some("b"), None)).await.is_err());
    assert!(matches!(split_book(&state, uid, "b", split(&["f2"], Some("x"), None)).await, Err(AppError::NotFound)), "fremdes Ziel");
    assert!(matches!(split_book(&state, anna, "b", split(&["f2"], None, None)).await, Err(AppError::NotFound)), "fremde Quelle");
}

#[tokio::test]
async fn storage_report_counts_own_files_and_finds_missing_ones() {
    let (state, uid) = test_state("storage").await;
    let db = &state.db;
    let anna = add_user(db, "anna").await;
    add(db, uid, "a", "[]", &[], None).await;
    add(db, uid, "b", "[]", &[], None).await;
    add(db, anna, "x", "[]", &[], None).await;
    add_file(&state, "f1", "a", 10).await;
    add_file(&state, "f2", "a", 30).await;
    add_file(&state, "f3", "b", 5).await;
    add_file(&state, "fx", "x", 999).await;
    std::fs::remove_file(state.config.books_dir().join("b/f3.epub")).unwrap();

    let r = storage_report(&state, uid).await.unwrap();
    assert_eq!((r.file_count, r.files_size), (2, 40));
    assert_eq!(r.largest[0].file_id, "f2");
    assert_eq!(r.missing.iter().map(|f| f.file_id.as_str()).collect::<Vec<_>>(), ["f3"]);
    assert_eq!(r.multi.len(), 1);
    assert_eq!(r.formats[0].count, 2);
    let json = serde_json::to_string(&r).unwrap();
    assert!(!json.contains("file_path"), "interne Pfade bleiben auf dem Server");
}
