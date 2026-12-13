//! Tests: strikte Nutzer-Isolation, Teilen nur per Opt-in (Besitzer gibt ausdrücklich frei).

use axum::extract::{Extension, Path, Query, State};
use axum::http::StatusCode;
use axum::Json;
use sqlx::SqlitePool;

use super::books as api_books;
use crate::{
    auth::CurrentUser,
    books::{self, BookInput},
    error::AppError,
    state::AppState,
    test_support::test_state,
    visibility::Scope,
};

struct Duo {
    state: AppState,
    anna: CurrentUser,
    ben: CurrentUser,
}

async fn duo(tag: &str) -> Duo {
    let (state, anna_id) = test_state(tag).await;
    let ben_id: i64 = sqlx::query_scalar("INSERT INTO users (username, display_name) VALUES ('ben', 'Ben') RETURNING id")
        .fetch_one(&state.db)
        .await
        .unwrap();
    sqlx::query("UPDATE users SET display_name = 'Anna' WHERE id = ?")
        .bind(anna_id)
        .execute(&state.db)
        .await
        .unwrap();
    Duo {
        state,
        anna: CurrentUser { id: anna_id, username: "moritz".into(), display_name: Some("Anna".into()) },
        ben: CurrentUser { id: ben_id, username: "ben".into(), display_name: Some("Ben".into()) },
    }
}

async fn add_book(db: &SqlitePool, owner: i64, title: &str, isbn: Option<&str>) -> String {
    let input = BookInput { title: title.into(), isbn13: isbn.map(str::to_string), ..Default::default() };
    let mut conn = db.acquire().await.unwrap();
    books::insert(&mut conn, &input, owner).await.unwrap()
}

async fn ids(db: &SqlitePool, user: &CurrentUser, scope: Scope) -> Vec<String> {
    books::list(db, user.id, scope, None).await.unwrap().into_iter().map(|b| b.id).collect()
}

fn ext(u: &CurrentUser) -> Extension<CurrentUser> {
    Extension(u.clone())
}

#[tokio::test]
async fn new_books_are_private_by_default() {
    let d = duo("vis_default").await;
    let id = add_book(&d.state.db, d.anna.id, "Annas Buch", None).await;

    assert_eq!(ids(&d.state.db, &d.anna, Scope::Mine).await, vec![id.clone()]);
    // Ben sieht das Buch in keiner Ansicht.
    for scope in [Scope::Mine, Scope::Shared, Scope::All] {
        assert!(ids(&d.state.db, &d.ben, scope).await.is_empty(), "{scope:?}");
    }
    // Direktzugriff per ID: 404 statt 403, die Existenz wird nicht verraten.
    let res = api_books::get_one(State(d.state.clone()), ext(&d.ben), Path(id.clone())).await;
    assert!(matches!(res, Err(AppError::NotFound)));
    let res = api_books::download_file(State(d.state.clone()), ext(&d.ben), Path((id.clone(), "x".into()))).await;
    assert!(matches!(res, Err(AppError::NotFound)));
    let res = api_books::get_cover(
        State(d.state.clone()),
        ext(&d.ben),
        Path(id),
        Query(serde_json::from_str("{}").unwrap()),
    )
    .await;
    assert!(matches!(res, Err(AppError::NotFound)));
}

#[tokio::test]
async fn sharing_is_opt_in_and_only_visible_with_filter() {
    let d = duo("vis_optin").await;
    let id = add_book(&d.state.db, d.anna.id, "Geteiltes Buch", None).await;

    let Json(detail) = api_books::set_sharing(
        State(d.state.clone()),
        ext(&d.anna),
        Path(id.clone()),
        Json(api_books::SharingBody { shared: true }),
    )
    .await
    .unwrap();
    assert!(detail.summary.is_shared && detail.summary.is_mine);

    // Standardansicht bleibt eigenes Bestand: das freigegebene Buch erscheint bei Ben nur mit Filter.
    assert!(ids(&d.state.db, &d.ben, Scope::Mine).await.is_empty());
    assert_eq!(ids(&d.state.db, &d.ben, Scope::Shared).await, vec![id.clone()]);
    assert_eq!(ids(&d.state.db, &d.ben, Scope::All).await, vec![id.clone()]);
    // Bei Anna taucht es nicht in „Geteilt“ auf (nur fremde Bücher), aber in „Meine“ und „Alle“.
    assert!(ids(&d.state.db, &d.anna, Scope::Shared).await.is_empty());
    assert_eq!(ids(&d.state.db, &d.anna, Scope::All).await, vec![id.clone()]);

    let seen = books::list(&d.state.db, d.ben.id, Scope::Shared, None).await.unwrap();
    assert_eq!(seen[0].owner_name.as_deref(), Some("Anna"));
    assert!(seen[0].is_shared && !seen[0].is_mine);

    // Nach Widerruf ist es für Ben sofort wieder unsichtbar.
    let _revoked = api_books::set_sharing(
        State(d.state.clone()),
        ext(&d.anna),
        Path(id.clone()),
        Json(api_books::SharingBody { shared: false }),
    )
    .await
    .unwrap();
    assert!(ids(&d.state.db, &d.ben, Scope::All).await.is_empty());
    let res = api_books::get_one(State(d.state.clone()), ext(&d.ben), Path(id)).await;
    assert!(matches!(res, Err(AppError::NotFound)));
}

#[tokio::test]
async fn owner_filter_narrows_the_shared_view() {
    let d = duo("vis_owner").await;
    let a = add_book(&d.state.db, d.anna.id, "Von Anna", None).await;
    let b = add_book(&d.state.db, d.ben.id, "Von Ben", None).await;
    sqlx::query("UPDATE books SET shared = 1").execute(&d.state.db).await.unwrap();

    let only_anna = books::list(&d.state.db, d.ben.id, Scope::All, Some(d.anna.id)).await.unwrap();
    assert_eq!(only_anna.iter().map(|x| x.id.clone()).collect::<Vec<_>>(), vec![a.clone()]);
    let all = ids(&d.state.db, &d.ben, Scope::All).await;
    assert!(all.contains(&a) && all.contains(&b));
}

#[tokio::test]
async fn only_the_owner_may_change_share_or_delete() {
    let d = duo("vis_owner_only").await;
    let id = add_book(&d.state.db, d.anna.id, "Annas Buch", None).await;

    // Privat: Ben bekommt 404, ändern ist unmöglich und verrät nichts.
    let res = api_books::delete_one(State(d.state.clone()), ext(&d.ben), Path(id.clone())).await;
    assert!(matches!(res, Err(AppError::NotFound)));
    let res = api_books::set_sharing(
        State(d.state.clone()),
        ext(&d.ben),
        Path(id.clone()),
        Json(api_books::SharingBody { shared: true }),
    )
    .await;
    assert!(matches!(res, Err(AppError::NotFound)));

    // Freigegeben: Ben sieht es, darf es aber weder ändern noch löschen noch umhängen (403).
    sqlx::query("UPDATE books SET shared = 1").execute(&d.state.db).await.unwrap();
    let res = api_books::delete_one(State(d.state.clone()), ext(&d.ben), Path(id.clone())).await;
    assert!(matches!(res, Err(AppError::Forbidden(_))));
    let res = api_books::update(
        State(d.state.clone()),
        ext(&d.ben),
        Path(id.clone()),
        Json(BookInput { title: "Gekapert".into(), ..Default::default() }),
    )
    .await;
    assert!(matches!(res, Err(AppError::Forbidden(_))));
    let res = api_books::set_sharing(
        State(d.state.clone()),
        ext(&d.ben),
        Path(id.clone()),
        Json(api_books::SharingBody { shared: false }),
    )
    .await;
    assert!(matches!(res, Err(AppError::Forbidden(_))));

    // Stapel-Löschen übergeht fremde Bücher.
    let body = api_books::BulkActionBody {
        book_ids: vec![id.clone()],
        action: "delete".into(),
        status: None,
        ownership: None,
        shelf_id: None,
        is_private: None,
    };
    let Json(out) = api_books::bulk_action(State(d.state.clone()), ext(&d.ben), Json(body)).await.unwrap();
    assert_eq!(out["affected"], 0);

    let title: String = sqlx::query_scalar("SELECT title FROM books WHERE id = ?")
        .bind(&id)
        .fetch_one(&d.state.db)
        .await
        .unwrap();
    assert_eq!(title, "Annas Buch");

    // Der Besitzer darf.
    let st = api_books::delete_one(State(d.state.clone()), ext(&d.anna), Path(id)).await.unwrap();
    assert_eq!(st, StatusCode::NO_CONTENT);
}

#[tokio::test]
async fn bulk_status_ignores_invisible_books() {
    let d = duo("vis_bulk").await;
    let id = add_book(&d.state.db, d.anna.id, "Privat", None).await;
    let body = api_books::BulkActionBody {
        book_ids: vec![id.clone()],
        action: "status".into(),
        status: Some("read".into()),
        ownership: None,
        shelf_id: None,
        is_private: None,
    };
    let Json(out) = api_books::bulk_action(State(d.state.clone()), ext(&d.ben), Json(body)).await.unwrap();
    assert_eq!(out["affected"], 0);
    let n: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM reading_states WHERE user_id = ?")
        .bind(d.ben.id)
        .fetch_one(&d.state.db)
        .await
        .unwrap();
    assert_eq!(n, 0, "Ben darf für unsichtbare Bücher keinen Lesestatus anlegen");
}

#[tokio::test]
async fn duplicates_are_detected_per_user_only() {
    let d = duo("vis_dupes").await;
    let a = add_book(&d.state.db, d.anna.id, "Siddhartha", Some("9783518366820")).await;

    // Für Ben ist Annas Buch kein Duplikat (auch nicht bei gleicher ISBN oder gleichem Titel).
    assert!(books::find_duplicate(&d.state.db, d.ben.id, "Siddhartha", &[], Some("9783518366820"))
        .await
        .unwrap()
        .is_none());
    // Für Anna schon.
    assert_eq!(
        books::find_duplicate(&d.state.db, d.anna.id, "Siddhartha", &[], Some("9783518366820")).await.unwrap(),
        Some(a)
    );
    // Ben kann sein eigenes Exemplar anlegen.
    let b = add_book(&d.state.db, d.ben.id, "Siddhartha", Some("9783518366820")).await;
    assert_eq!(ids(&d.state.db, &d.ben, Scope::Mine).await, vec![b]);
}

#[tokio::test]
async fn aggregates_only_use_own_books() {
    let d = duo("vis_aggr").await;
    let a = add_book(&d.state.db, d.anna.id, "Annas Buch", None).await;
    sqlx::query("UPDATE books SET shared = 1").execute(&d.state.db).await.unwrap();

    // Ben markiert Annas freigegebenes Buch als gelesen: Das zählt nicht in seine Statistik.
    sqlx::query("INSERT INTO reading_states (user_id, book_id, status) VALUES (?, ?, 'read')")
        .bind(d.ben.id)
        .bind(&a)
        .execute(&d.state.db)
        .await
        .unwrap();
    let stats = crate::stats::compute(&d.state.db, d.ben.id, None, crate::stats::PageMode::Finished).await.unwrap();
    assert_eq!(stats.totals.total_books, 0);
    let stats = crate::stats::compute(&d.state.db, d.anna.id, None, crate::stats::PageMode::Finished).await.unwrap();
    assert_eq!(stats.totals.total_books, 1);

    let rec = crate::discover::compute_recommendations(&d.state.db, d.ben.id, Some("all")).await.unwrap();
    assert!(rec.from_library.is_empty());

    let rows = books::list_own(&d.state.db, d.ben.id).await.unwrap();
    assert!(rows.is_empty());
}

#[tokio::test]
async fn merge_requires_owning_both_books() {
    let d = duo("vis_merge").await;
    let a = add_book(&d.state.db, d.anna.id, "Eins", None).await;
    let b = add_book(&d.state.db, d.ben.id, "Zwei", None).await;
    sqlx::query("UPDATE books SET shared = 1").execute(&d.state.db).await.unwrap();

    let res = books::merge_books(&d.state, d.ben.id, &b, &a).await;
    assert!(matches!(res, Err(AppError::NotFound)));
    let n: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM books").fetch_one(&d.state.db).await.unwrap();
    assert_eq!(n, 2);
}

#[tokio::test]
async fn same_file_may_exist_for_different_users() {
    let d = duo("vis_sha").await;
    let a = add_book(&d.state.db, d.anna.id, "Eins", None).await;
    let b = add_book(&d.state.db, d.ben.id, "Eins", None).await;
    let ins = |book: String, id: &'static str| {
        let db = d.state.db.clone();
        async move {
            sqlx::query(
                "INSERT INTO book_files (id, book_id, format, file_path, original_name, file_size, sha256)
                 VALUES (?, ?, 'epub', 'p', 'n.epub', 1, 'samehash')",
            )
            .bind(id)
            .bind(book)
            .execute(&db)
            .await
        }
    };
    assert!(ins(a.clone(), "f1").await.is_ok());
    assert!(ins(b, "f2").await.is_ok(), "gleiche Datei bei anderem Nutzer muss erlaubt sein");
    assert!(ins(a, "f3").await.is_err(), "dieselbe Datei am selben Buch bleibt verboten");
}
