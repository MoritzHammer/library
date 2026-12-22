//! Tests: Löschungen und Zusammenführungen werden mit Nutzer und Zeitpunkt protokolliert (T34).

use axum::extract::{Extension, Path, State};
use axum::http::StatusCode;
use axum::Json;
use sqlx::SqlitePool;

use super::{books as api_books, extra as api_extra};
use crate::{
    audit::{BOOK_DELETE, BOOK_FILE_DELETE, BOOK_MERGE},
    auth::CurrentUser,
    test_support::test_state,
    util::now_iso,
};

fn user(id: i64, name: &str) -> CurrentUser {
    CurrentUser { id, username: name.into(), display_name: None }
}

async fn add_book(db: &SqlitePool, owner: i64, id: &str, title: &str) {
    sqlx::query("INSERT INTO books (id, title, added_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?)")
        .bind(id)
        .bind(title)
        .bind(owner)
        .bind(now_iso())
        .bind(now_iso())
        .execute(db)
        .await
        .unwrap();
}

async fn entries(db: &SqlitePool) -> Vec<(String, String, String, Option<String>, Option<String>)> {
    sqlx::query_as(
        "SELECT username, action, book_id, book_title, detail FROM audit_log ORDER BY created_at, rowid",
    )
    .fetch_all(db)
    .await
    .unwrap()
}

#[tokio::test]
async fn delete_one_is_logged_with_user_and_title() {
    let (state, uid) = test_state("audit_delete").await;
    add_book(&state.db, uid, "b1", "Der Steppenwolf").await;

    let st = api_books::delete_one(State(state.clone()), Extension(user(uid, "moritz")), Path("b1".into()))
        .await
        .unwrap();
    assert_eq!(st, StatusCode::NO_CONTENT);

    let rows = entries(&state.db).await;
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].0, "moritz");
    assert_eq!(rows[0].1, BOOK_DELETE);
    assert_eq!(rows[0].2, "b1");
    assert_eq!(rows[0].3.as_deref(), Some("Der Steppenwolf"));
}

#[tokio::test]
async fn delete_of_missing_book_writes_no_entry() {
    let (state, uid) = test_state("audit_missing").await;
    let res = api_books::delete_one(State(state.clone()), Extension(user(uid, "moritz")), Path("nope".into())).await;
    assert!(res.is_err());
    assert!(entries(&state.db).await.is_empty());
}

#[tokio::test]
async fn merge_is_logged_for_dropped_book() {
    let (state, uid) = test_state("audit_merge").await;
    add_book(&state.db, uid, "keep", "Siddhartha").await;
    add_book(&state.db, uid, "drop", "Siddhartha (Dublette)").await;

    let body = api_extra::MergeDuplicateBody { keep_id: "keep".into(), drop_id: "drop".into() };
    let _merged = api_extra::merge_duplicates(State(state.clone()), Extension(user(uid, "moritz")), Json(body))
        .await
        .unwrap();

    let rows = entries(&state.db).await;
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].1, BOOK_MERGE);
    assert_eq!(rows[0].2, "drop");
    assert_eq!(rows[0].3.as_deref(), Some("Siddhartha (Dublette)"));
    assert!(rows[0].4.as_deref().unwrap().contains("keep"));
}

#[tokio::test]
async fn failed_merge_writes_no_entry() {
    let (state, uid) = test_state("audit_merge_fail").await;
    add_book(&state.db, uid, "keep", "A").await;
    let body = api_extra::MergeDuplicateBody { keep_id: "keep".into(), drop_id: "missing".into() };
    let res = api_extra::merge_duplicates(State(state.clone()), Extension(user(uid, "moritz")), Json(body)).await;
    assert!(res.is_err());
    assert!(entries(&state.db).await.is_empty());
}

#[tokio::test]
async fn bulk_delete_logs_only_existing_books() {
    let (state, uid) = test_state("audit_bulk").await;
    add_book(&state.db, uid, "b1", "Eins").await;
    add_book(&state.db, uid, "b2", "Zwei").await;

    let body = api_books::BulkActionBody {
        book_ids: vec!["b1".into(), "ghost".into(), "b2".into()],
        action: "delete".into(),
        status: None,
        ownership: None,
        shelf_id: None,
        tag_id: None,
        is_private: None,
        fields: None,
    };
    let Json(res) = api_books::bulk_action(State(state.clone()), Extension(user(uid, "moritz")), Json(body))
        .await
        .unwrap();
    assert_eq!(res["affected"], 2);

    let rows = entries(&state.db).await;
    assert_eq!(rows.len(), 2);
    assert!(rows.iter().all(|r| r.1 == BOOK_DELETE && r.0 == "moritz"));
    let ids: Vec<&str> = rows.iter().map(|r| r.2.as_str()).collect();
    assert!(ids.contains(&"b1") && ids.contains(&"b2") && !ids.contains(&"ghost"));
}

#[tokio::test]
async fn file_delete_is_logged_with_original_name() {
    let (state, uid) = test_state("audit_file").await;
    add_book(&state.db, uid, "b1", "Eins").await;
    sqlx::query(
        "INSERT INTO book_files (id, book_id, format, file_path, original_name, file_size, sha256)
         VALUES ('f1', 'b1', 'epub', 'b1/f1.epub', 'eins.epub', 10, 'abc')",
    )
    .execute(&state.db)
    .await
    .unwrap();

    let st = api_books::delete_file(
        State(state.clone()),
        Extension(user(uid, "moritz")),
        Path(("b1".into(), "f1".into())),
    )
    .await
    .unwrap();
    assert_eq!(st, StatusCode::NO_CONTENT);

    let rows = entries(&state.db).await;
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].1, BOOK_FILE_DELETE);
    assert_eq!(rows[0].3.as_deref(), Some("Eins"));
    assert_eq!(rows[0].4.as_deref(), Some("eins.epub"));

    // Zweiter Versuch: Datei existiert nicht mehr, kein weiterer Eintrag.
    let again = api_books::delete_file(
        State(state.clone()),
        Extension(user(uid, "moritz")),
        Path(("b1".into(), "f1".into())),
    )
    .await;
    assert!(again.is_err());
    assert_eq!(entries(&state.db).await.len(), 1);
}
