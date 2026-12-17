use crate::{error::AppError, test_support::test_state};

use super::*;

async fn make_visible(state: &AppState, user_id: i64) {
    save_settings(
        &state.db,
        user_id,
        SharingSettingsInput {
            catalog_mode: "metadata".into(),
            share_reading_status: false,
            share_ratings: false,
            share_quotes: false,
            share_wishlist: false,
        },
    )
    .await
    .unwrap();
}

async fn new_round(state: &AppState, owner: i64, title: &str) -> i64 {
    circle_read_create(state, owner, title).await.round.id
}

async fn circle_read_create(state: &AppState, owner: i64, title: &str) -> ReadDetail {
    create_read(
        &state.db,
        owner,
        CreateReadInput {
            book_id: None,
            title: Some(title.into()),
            authors: Some(vec!["Frank Herbert".into()]),
            isbn13: Some("9780441172719".into()),
            page_count: Some(412),
            target_date: None,
            note: Some("Bitte bis Kapitel 5 lesen.".into()),
        },
    )
    .await
    .unwrap()
}

async fn invite_and_accept(state: &AppState, owner: i64, read_id: i64, user: i64) {
    invite(state, owner, read_id, user).await.unwrap();
    accept(&state.db, user, read_id, AcceptInput { book_id: None, progress_percent: Some(0) })
        .await
        .unwrap();
}

async fn set_my_progress(state: &AppState, user: i64, read_id: i64, pct: i64) {
    set_progress(
        &state.db,
        user,
        read_id,
        ProgressInput { book_id: None, progress_percent: Some(pct) },
    )
    .await
    .unwrap();
}

async fn comment(state: &AppState, user: i64, read_id: i64, body: &str, pct: Option<i64>) -> ReadCommentView {
    add_comment(
        state,
        user,
        read_id,
        CommentInput { body: body.into(), progress_percent: pct },
    )
    .await
    .unwrap()
}

async fn count_notifications(state: &AppState, user: i64, kind: &str) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM notifications WHERE user_id = ? AND kind = ?")
        .bind(user)
        .bind(kind)
        .fetch_one(&state.db)
        .await
        .unwrap()
}

#[tokio::test]
async fn non_invited_user_gets_404_everywhere() {
    let (state, alice) = test_state("gr_404").await;
    let bob: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES ('bob') RETURNING id")
        .fetch_one(&state.db)
        .await
        .unwrap();
    let rid = new_round(&state, alice, "Dune").await;

    assert!(matches!(get_read(&state.db, rid, bob).await, Err(AppError::NotFound)));
    assert!(matches!(accept(&state.db, bob, rid, AcceptInput { book_id: None, progress_percent: None }).await, Err(AppError::NotFound)));
    assert!(matches!(leave(&state.db, bob, rid).await, Err(AppError::NotFound)));
    assert!(matches!(suggest_books(&state.db, bob, rid).await, Err(AppError::NotFound)));
    assert!(matches!(
        add_comment(&state, bob, rid, CommentInput { body: "Hallo".into(), progress_percent: None }).await,
        Err(AppError::NotFound)
    ));
    assert!(list_reads(&state.db, bob).await.unwrap().is_empty());
    // Unbekannte Runde: ebenfalls 404.
    assert!(matches!(get_read(&state.db, 9999, alice).await, Err(AppError::NotFound)));
}

#[tokio::test]
async fn invite_requires_visibility_in_circle() {
    let (state, alice) = test_state("gr_vis").await;
    let bob: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES ('bob') RETURNING id")
        .fetch_one(&state.db)
        .await
        .unwrap();
    let rid = new_round(&state, alice, "Dune").await;

    // Bob ist standardmäßig privat: Einladung nicht möglich, Bob erfährt nichts.
    assert!(matches!(invite(&state, alice, rid, bob).await, Err(AppError::NotFound)));

    make_visible(&state, bob).await;
    invite(&state, alice, rid, bob).await.unwrap();
    assert_eq!(count_notifications(&state, bob, "read_invite").await, 1);

    // Erneutes Einladen erzeugt keine zweite Benachrichtigung.
    invite(&state, alice, rid, bob).await.unwrap();
    assert_eq!(count_notifications(&state, bob, "read_invite").await, 1);
}

#[tokio::test]
async fn invited_user_sees_only_title_and_owner() {
    let (state, alice) = test_state("gr_invited_view").await;
    let bob: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES ('bob') RETURNING id")
        .fetch_one(&state.db)
        .await
        .unwrap();
    make_visible(&state, bob).await;
    let rid = new_round(&state, alice, "Dune").await;
    invite(&state, alice, rid, bob).await.unwrap();
    set_my_progress(&state, alice, rid, 40).await;
    comment(&state, alice, rid, "Geheimer Spoiler", Some(40)).await;

    let detail = get_read(&state.db, rid, bob).await.unwrap();
    assert_eq!(detail.viewer.state, "invited");
    assert_eq!(detail.round.title, "Dune");
    assert!(detail.round.note.is_none());
    assert!(detail.round.isbn13.is_none());
    assert!(detail.members.is_empty());
    assert!(detail.comments.is_empty());
    assert!(!detail.viewer.can_write);

    let list = list_reads(&state.db, bob).await.unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].my_state, "invited");
    assert!(list[0].members.is_empty());
    assert!(list[0].my_progress_percent.is_none());

    // Eingeladen, aber nicht angenommen: kein Kommentar und kein Fortschritt schreiben.
    assert!(matches!(
        add_comment(&state, bob, rid, CommentInput { body: "x".into(), progress_percent: None }).await,
        Err(AppError::Forbidden(_))
    ));
    assert!(matches!(
        set_progress(&state.db, bob, rid, ProgressInput { book_id: None, progress_percent: Some(10) }).await,
        Err(AppError::Forbidden(_))
    ));
}

#[tokio::test]
async fn invite_stops_for_lost_visibility_but_accepted_round_stays() {
    let (state, alice) = test_state("gr_lost_vis").await;
    let bob: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES ('bob') RETURNING id")
        .fetch_one(&state.db)
        .await
        .unwrap();
    let carol: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES ('carol') RETURNING id")
        .fetch_one(&state.db)
        .await
        .unwrap();
    make_visible(&state, bob).await;
    make_visible(&state, carol).await;
    let rid = new_round(&state, alice, "Dune").await;
    invite_and_accept(&state, alice, rid, bob).await;

    // Bob wird im Kreis unsichtbar.
    save_settings(
        &state.db,
        bob,
        SharingSettingsInput {
            catalog_mode: "private".into(),
            share_reading_status: false,
            share_ratings: false,
            share_quotes: false,
            share_wishlist: false,
        },
    )
    .await
    .unwrap();

    // Angenommene Runde bleibt für Bob bestehen.
    assert!(get_read(&state.db, rid, bob).await.is_ok());
    // Neue Einladungen an Bob gehen nicht mehr.
    make_visible(&state, carol).await;
    let rid2 = new_round(&state, alice, "Zwei").await;
    assert!(matches!(invite(&state, alice, rid2, bob).await, Err(AppError::NotFound)));
}

#[tokio::test]
async fn only_percent_of_own_book_is_shared() {
    let (state, alice) = test_state("gr_book").await;
    let bob: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES ('bob') RETURNING id")
        .fetch_one(&state.db)
        .await
        .unwrap();
    make_visible(&state, bob).await;
    let rid = new_round(&state, alice, "Dune").await;
    invite(&state, alice, rid, bob).await.unwrap();

    // Bobs eigenes Buch mit Seiten und Lesestand.
    let book_id: String = {
        let input = crate::books::BookInput {
            title: "Dune".into(),
            authors: vec!["Frank Herbert".into()],
            isbn13: Some("9780441172719".into()),
            page_count: Some(400),
            ..Default::default()
        };
        let mut tx = state.db.begin().await.unwrap();
        let id = crate::books::insert(&mut tx, &input, bob).await.unwrap();
        tx.commit().await.unwrap();
        id
    };
    // Fremdes Buch (Alices Buch) darf Bob nicht verknüpfen.
    let alice_book = {
        let input = crate::books::BookInput { title: "Alices Buch".into(), ..Default::default() };
        let mut tx = state.db.begin().await.unwrap();
        let id = crate::books::insert(&mut tx, &input, alice).await.unwrap();
        tx.commit().await.unwrap();
        id
    };
    assert!(matches!(
        accept(&state.db, bob, rid, AcceptInput { book_id: Some(alice_book), progress_percent: None }).await,
        Err(AppError::NotFound)
    ));

    sqlx::query("INSERT INTO reading_states (user_id, book_id, status, current_page) VALUES (?, ?, 'reading', 100)")
        .bind(bob)
        .bind(&book_id)
        .execute(&state.db)
        .await
        .unwrap();
    let detail = accept(&state.db, bob, rid, AcceptInput { book_id: Some(book_id.clone()), progress_percent: None })
        .await
        .unwrap();
    assert_eq!(detail.viewer.my_progress_percent, Some(25));
    assert_eq!(detail.viewer.my_book_id.as_deref(), Some(book_id.as_str()));

    // Alice sieht nur den Prozentwert, keine Buch-ID.
    let alice_view = get_read(&state.db, rid, alice).await.unwrap();
    let bob_member = alice_view.members.iter().find(|m| m.user_id == bob).unwrap();
    assert_eq!(bob_member.progress_percent, 25);
    let member_json = serde_json::to_string(&alice_view.members).unwrap();
    assert!(!member_json.contains(&book_id), "Buch-ID darf nicht an andere gehen");
}

#[tokio::test]
async fn comment_text_is_hidden_beyond_own_progress() {
    let (state, alice) = test_state("gr_spoiler").await;
    let bob: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES ('bob') RETURNING id")
        .fetch_one(&state.db)
        .await
        .unwrap();
    make_visible(&state, bob).await;
    let rid = new_round(&state, alice, "Dune").await;
    invite_and_accept(&state, alice, rid, bob).await;
    set_my_progress(&state, bob, rid, 20).await;

    // Alice kommentiert bei 62 %. Bob ist bei 20 %.
    set_my_progress(&state, alice, rid, 70).await;
    let c = comment(&state, alice, rid, "Der Verrat kommt!", Some(62)).await;
    assert!(c.is_own);
    assert!(c.body.is_some(), "eigener Kommentar ist immer sichtbar");

    let bob_view = get_read(&state.db, rid, bob).await.unwrap();
    let hidden = bob_view.comments.iter().find(|x| x.id == c.id).unwrap();
    assert!(hidden.hidden);
    assert!(hidden.body.is_none());
    assert_eq!(hidden.progress_percent, 62);
    let raw = serde_json::to_value(hidden).unwrap();
    assert!(raw.get("body").is_none(), "Kommentartext fehlt in der Antwort: {raw}");
    assert!(!serde_json::to_string(&bob_view).unwrap().contains("Verrat"));

    // Bob erreicht 62 %: Text sichtbar.
    set_my_progress(&state, bob, rid, 62).await;
    let bob_view = get_read(&state.db, rid, bob).await.unwrap();
    let shown = bob_view.comments.iter().find(|x| x.id == c.id).unwrap();
    assert!(!shown.hidden);
    assert_eq!(shown.body.as_deref(), Some("Der Verrat kommt!"));
}

#[tokio::test]
async fn finished_readers_see_all_comments_and_reveal_returns_single_text() {
    let (state, alice) = test_state("gr_finished").await;
    let bob: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES ('bob') RETURNING id")
        .fetch_one(&state.db)
        .await
        .unwrap();
    make_visible(&state, bob).await;
    let rid = new_round(&state, alice, "Dune").await;
    invite_and_accept(&state, alice, rid, bob).await;
    let c = comment(&state, alice, rid, "Ende!", Some(95)).await;

    // Bob bei 10 %: verborgen.
    let v = get_read(&state.db, rid, bob).await.unwrap();
    assert!(v.comments.iter().find(|x| x.id == c.id).unwrap().body.is_none());

    // Bob bei 100 %: alles sichtbar.
    set_my_progress(&state, bob, rid, 100).await;
    let v = get_read(&state.db, rid, bob).await.unwrap();
    assert!(v.comments.iter().find(|x| x.id == c.id).unwrap().body.is_some());

    // Bewusstes Aufdecken: liefert genau diesen Text, speichert nichts.
    set_my_progress(&state, bob, rid, 10).await;
    let rev = reveal_comment(&state.db, bob, rid, c.id).await.unwrap();
    assert_eq!(rev.body.as_deref(), Some("Ende!"));
    let v = get_read(&state.db, rid, bob).await.unwrap();
    assert!(v.comments.iter().find(|x| x.id == c.id).unwrap().body.is_none());
}

#[tokio::test]
async fn leaving_removes_progress_and_keeps_round_for_owner() {
    let (state, alice) = test_state("gr_leave").await;
    let bob: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES ('bob') RETURNING id")
        .fetch_one(&state.db)
        .await
        .unwrap();
    make_visible(&state, bob).await;
    let rid = new_round(&state, alice, "Dune").await;
    invite_and_accept(&state, alice, rid, bob).await;
    set_my_progress(&state, bob, rid, 50).await;

    leave(&state.db, bob, rid).await.unwrap();
    assert!(matches!(get_read(&state.db, rid, bob).await, Err(AppError::NotFound)));
    let v = get_read(&state.db, rid, alice).await.unwrap();
    assert!(v.members.iter().all(|m| m.user_id != bob), "Fortschritt ist weg");

    // Der Ersteller kann nicht gehen.
    assert!(matches!(leave(&state.db, alice, rid).await, Err(AppError::BadRequest(_))));
}

#[tokio::test]
async fn comment_delete_rules() {
    let (state, alice) = test_state("gr_delete").await;
    let bob: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES ('bob') RETURNING id")
        .fetch_one(&state.db)
        .await
        .unwrap();
    let carol: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES ('carol') RETURNING id")
        .fetch_one(&state.db)
        .await
        .unwrap();
    make_visible(&state, bob).await;
    make_visible(&state, carol).await;
    let rid = new_round(&state, alice, "Dune").await;
    invite_and_accept(&state, alice, rid, bob).await;
    invite_and_accept(&state, alice, rid, carol).await;

    let bobs = comment(&state, bob, rid, "Bobs Kommentar", Some(10)).await;
    let carols = comment(&state, carol, rid, "Carols Kommentar", Some(10)).await;

    // Carol darf Bobs Kommentar nicht löschen.
    assert!(matches!(delete_comment(&state.db, carol, rid, bobs.id).await, Err(AppError::Forbidden(_))));
    // Bob löscht seinen eigenen.
    delete_comment(&state.db, bob, rid, bobs.id).await.unwrap();
    // Der Ersteller darf jeden löschen.
    delete_comment(&state.db, alice, rid, carols.id).await.unwrap();
    let v = get_read(&state.db, rid, alice).await.unwrap();
    assert!(v.comments.is_empty());
}

#[tokio::test]
async fn ended_round_is_read_only() {
    let (state, alice) = test_state("gr_ended").await;
    let bob: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES ('bob') RETURNING id")
        .fetch_one(&state.db)
        .await
        .unwrap();
    make_visible(&state, bob).await;
    let rid = new_round(&state, alice, "Dune").await;
    invite_and_accept(&state, alice, rid, bob).await;
    let c = comment(&state, bob, rid, "Vor dem Ende", Some(10)).await;

    end_read(&state.db, alice, rid).await.unwrap();
    assert!(matches!(end_read(&state.db, alice, rid).await, Err(AppError::BadRequest(_))));
    assert!(matches!(
        add_comment(&state, bob, rid, CommentInput { body: "Nachher".into(), progress_percent: None }).await,
        Err(AppError::BadRequest(_))
    ));
    assert!(matches!(delete_comment(&state.db, bob, rid, c.id).await, Err(AppError::BadRequest(_))));
    make_visible(&state, alice).await;
    let carol: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES ('carol') RETURNING id")
        .fetch_one(&state.db)
        .await
        .unwrap();
    make_visible(&state, carol).await;
    assert!(matches!(invite(&state, alice, rid, carol).await, Err(AppError::BadRequest(_))));
    // Lesen bleibt möglich.
    assert!(get_read(&state.db, rid, bob).await.is_ok());
}

#[tokio::test]
async fn one_unread_comment_notification_per_round() {
    let (state, alice) = test_state("gr_notify").await;
    let bob: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES ('bob') RETURNING id")
        .fetch_one(&state.db)
        .await
        .unwrap();
    make_visible(&state, bob).await;
    let rid = new_round(&state, alice, "Dune").await;
    invite_and_accept(&state, alice, rid, bob).await;

    comment(&state, alice, rid, "Eins", Some(5)).await;
    comment(&state, alice, rid, "Zwei", Some(5)).await;
    assert_eq!(count_notifications(&state, bob, "read_comment").await, 1);
    // Der Verfasser bekommt nichts für eigene Kommentare.
    assert_eq!(count_notifications(&state, alice, "read_comment").await, 0);

    sqlx::query("UPDATE notifications SET read_at = '2026-12-17T00:00:00Z' WHERE user_id = ?")
        .bind(bob)
        .execute(&state.db)
        .await
        .unwrap();
    comment(&state, alice, rid, "Drei", Some(5)).await;
    assert_eq!(count_notifications(&state, bob, "read_comment").await, 2);
}

#[tokio::test]
async fn deleting_book_keeps_progress_and_owner_copy_is_independent() {
    let (state, alice) = test_state("gr_book_fk").await;
    let bob: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES ('bob') RETURNING id")
        .fetch_one(&state.db)
        .await
        .unwrap();
    make_visible(&state, bob).await;
    let bob_book = {
        let input = crate::books::BookInput { title: "Dune".into(), ..Default::default() };
        let mut tx = state.db.begin().await.unwrap();
        let id = crate::books::insert(&mut tx, &input, bob).await.unwrap();
        tx.commit().await.unwrap();
        id
    };
    // Alice legt die Runde aus ihrem eigenen Buch an (Kopie).
    let alice_book = {
        let input = crate::books::BookInput {
            title: "Dune (Original)".into(),
            authors: vec!["Frank Herbert".into()],
            isbn13: Some("9780441172719".into()),
            page_count: Some(500),
            ..Default::default()
        };
        let mut tx = state.db.begin().await.unwrap();
        let id = crate::books::insert(&mut tx, &input, alice).await.unwrap();
        tx.commit().await.unwrap();
        id
    };
    let detail = create_read(
        &state.db,
        alice,
        CreateReadInput {
            book_id: Some(alice_book.clone()),
            title: None,
            authors: None,
            isbn13: None,
            page_count: None,
            target_date: None,
            note: None,
        },
    )
    .await
    .unwrap();
    assert_eq!(detail.round.title, "Dune (Original)");
    assert_eq!(detail.round.page_count, Some(500));
    assert_eq!(detail.round.isbn13.as_deref(), Some("9780441172719"));
    let rid = detail.round.id;

    invite(&state, alice, rid, bob).await.unwrap();
    accept(&state.db, bob, rid, AcceptInput { book_id: Some(bob_book.clone()), progress_percent: Some(33) })
        .await
        .unwrap();

    // Bobs Buch wird gelöscht: Fortschritt bleibt, Verknüpfung ist weg.
    sqlx::query("DELETE FROM books WHERE id = ?").bind(&bob_book).execute(&state.db).await.unwrap();
    let v = get_read(&state.db, rid, alice).await.unwrap();
    let m = v.members.iter().find(|m| m.user_id == bob).unwrap();
    assert_eq!(m.progress_percent, 33);

    // Ersteller-Kopie unabhängig vom Originalbuch.
    sqlx::query("DELETE FROM books WHERE id = ?").bind(&alice_book).execute(&state.db).await.unwrap();
    assert_eq!(get_read(&state.db, rid, alice).await.unwrap().round.title, "Dune (Original)");
}

#[tokio::test]
async fn cascade_on_deleted_owner_and_validation() {
    let (state, alice) = test_state("gr_validation").await;
    let bob: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES ('bob') RETURNING id")
        .fetch_one(&state.db)
        .await
        .unwrap();
    make_visible(&state, bob).await;

    // Ungültiges Datum und Vergangenheit.
    let bad = create_read(
        &state.db,
        alice,
        CreateReadInput {
            book_id: None,
            title: Some("X".into()),
            authors: None,
            isbn13: None,
            page_count: None,
            target_date: Some("31.12.2026".into()),
            note: None,
        },
    )
    .await;
    assert!(matches!(bad, Err(AppError::BadRequest(_))));
    let past = create_read(
        &state.db,
        alice,
        CreateReadInput {
            book_id: None,
            title: Some("X".into()),
            authors: None,
            isbn13: None,
            page_count: None,
            target_date: Some("2000-01-01".into()),
            note: None,
        },
    )
    .await;
    assert!(matches!(past, Err(AppError::BadRequest(_))));

    // Kommentar-Grenzen: leer und 2001 Zeichen.
    let rid = new_round(&state, alice, "Dune").await;
    invite_and_accept(&state, alice, rid, bob).await;
    assert!(matches!(
        add_comment(&state, bob, rid, CommentInput { body: "   ".into(), progress_percent: None }).await,
        Err(AppError::BadRequest(_))
    ));
    let too_long = "x".repeat(2001);
    assert!(matches!(
        add_comment(&state, bob, rid, CommentInput { body: too_long, progress_percent: None }).await,
        Err(AppError::BadRequest(_))
    ));
    let ok = "x".repeat(2000);
    assert!(add_comment(&state, bob, rid, CommentInput { body: ok, progress_percent: None }).await.is_ok());
    assert!(matches!(
        set_progress(&state.db, bob, rid, ProgressInput { book_id: None, progress_percent: Some(101) }).await,
        Err(AppError::BadRequest(_))
    ));

    // Gelöschter Ersteller: Runde und Mitglieder verschwinden sauber.
    sqlx::query("DELETE FROM users WHERE id = ?").bind(alice).execute(&state.db).await.unwrap();
    let left: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM group_read_members WHERE read_id = ?")
        .bind(rid)
        .fetch_one(&state.db)
        .await
        .unwrap();
    assert_eq!(left, 0);
}

#[tokio::test]
async fn suggestions_match_isbn_title_and_work_group() {
    let (state, alice) = test_state("gr_suggest").await;
    let bob: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES ('bob') RETURNING id")
        .fetch_one(&state.db)
        .await
        .unwrap();
    make_visible(&state, bob).await;
    // Runde: Titel „Dune“, ISBN 9780441172719.
    let rid = new_round(&state, alice, "Dune").await;
    invite_and_accept(&state, alice, rid, bob).await;

    let mk = |title: &str, isbn: Option<&str>| crate::books::BookInput {
        title: title.into(),
        isbn13: isbn.map(str::to_string),
        ..Default::default()
    };
    let mut tx = state.db.begin().await.unwrap();
    // Treffer per Titel (exakt, ohne Groß/Klein).
    let by_title = crate::books::insert(&mut tx, &mk("dune", None), bob).await.unwrap();
    // Treffer per ISBN.
    let by_isbn = crate::books::insert(&mut tx, &mk("Ganz anders", Some("9780441172719")), bob).await.unwrap();
    // Nur über die Werkgruppe erreichbar (andere Ausgabe desselben Werks).
    let by_work = crate::books::insert(&mut tx, &mk("Der Wüstenplanet", Some("9783453315178")), bob).await.unwrap();
    // Kein Treffer.
    let unrelated = crate::books::insert(&mut tx, &mk("Ein ganz anderes Buch", None), bob).await.unwrap();
    tx.commit().await.unwrap();
    sqlx::query("INSERT INTO works (id, user_id, title) VALUES ('w1', ?, 'Dune')")
        .bind(bob)
        .execute(&state.db)
        .await
        .unwrap();
    for b in [&by_title, &by_work] {
        sqlx::query("INSERT INTO work_books (user_id, book_id, work_id) VALUES (?, ?, 'w1')")
            .bind(bob)
            .bind(b)
            .execute(&state.db)
            .await
            .unwrap();
    }

    let sug = suggest_books(&state.db, bob, rid).await.unwrap();
    let ids: Vec<&str> = sug.iter().map(|s| s.id.as_str()).collect();
    assert!(ids.contains(&by_title.as_str()), "Titeltreffer fehlt");
    assert!(ids.contains(&by_isbn.as_str()), "ISBN-Treffer fehlt");
    assert!(ids.contains(&by_work.as_str()), "Werkgruppe fehlt");
    assert!(!ids.contains(&unrelated.as_str()), "Fremdtreffer");
}

#[tokio::test]
async fn linked_book_progress_follows_reading_and_freezes_at_end() {
    let (state, alice) = test_state("gr_live").await;
    let bob: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES ('bob') RETURNING id")
        .fetch_one(&state.db)
        .await
        .unwrap();
    make_visible(&state, bob).await;
    let input = crate::books::BookInput { title: "Dune".into(), page_count: Some(200), ..Default::default() };
    let mut tx = state.db.begin().await.unwrap();
    let book = crate::books::insert(&mut tx, &input, bob).await.unwrap();
    tx.commit().await.unwrap();
    let page = |n: i64| {
        let (db, book) = (state.db.clone(), book.clone());
        async move {
            sqlx::query(
                "INSERT INTO reading_states (user_id, book_id, status, current_page, updated_at)
                 VALUES (?, ?, 'reading', ?, '2026-12-17T00:00:00Z')
                 ON CONFLICT(user_id, book_id) DO UPDATE SET current_page = excluded.current_page",
            )
            .bind(bob)
            .bind(&book)
            .bind(n)
            .execute(&db)
            .await
            .unwrap();
        }
    };
    let rid = new_round(&state, alice, "Dune").await;
    invite(&state, alice, rid, bob).await.unwrap();
    page(20).await;
    accept(&state.db, bob, rid, AcceptInput { book_id: Some(book.clone()), progress_percent: None }).await.unwrap();
    comment(&state, alice, rid, "Geheim", Some(50)).await;
    let seen = |d: &ReadDetail| d.members.iter().find(|m| m.user_id == bob).unwrap().progress_percent;

    assert_eq!(seen(&get_read(&state.db, rid, alice).await.unwrap()), 10);
    assert!(get_read(&state.db, rid, bob).await.unwrap().comments[0].body.is_none());

    // Weitergelesen: Balken und Spoilerschutz folgen ohne weiteres Zutun.
    page(120).await;
    assert_eq!(seen(&get_read(&state.db, rid, alice).await.unwrap()), 60);
    assert_eq!(get_read(&state.db, rid, bob).await.unwrap().comments[0].body.as_deref(), Some("Geheim"));

    // Nach dem Ende wird nichts mehr geteilt.
    end_read(&state.db, alice, rid).await.unwrap();
    page(180).await;
    assert_eq!(seen(&get_read(&state.db, rid, alice).await.unwrap()), 60);
}
