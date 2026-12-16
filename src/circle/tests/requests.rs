use serde_json::json;

use crate::{
    auth::CurrentUser,
    books,
    error::AppError,
};

use super::*;

use crate::{
    books::ReadingInput,
    test_support::test_state,
};

#[tokio::test]
async fn visibility_enforced_on_catalog_clone_and_request() {
    let (state, alice_id) = test_state("circle_vis").await;
    let bob_id = create_user(&state.db, "bob", "Bob").await;

    let book_id = add_book_with_file(&state, alice_id, "Dune", Some("9780441172719"), "digital", true).await;

    // Default is private: catalog, clone, and request must all return 403.
    assert!(matches!(
        list_member_books(&state.db, bob_id, alice_id, None).await,
        Err(AppError::Forbidden(_))
    ));
    assert!(matches!(
        clone_book(&state, bob_id, &book_id, true).await,
        Err(AppError::Forbidden(_))
    ));
    assert!(matches!(
        create_request(&state, bob_id, &book_id, "ebook_copy", None).await,
        Err(AppError::Forbidden(_))
    ));

    // Alice enables direct_clone globally, but marks this specific book as private.
    save_settings(
        &state.db,
        alice_id,
        SharingSettingsInput {
            catalog_mode: "direct_clone".into(),
            share_reading_status: true,
            share_ratings: true,
            share_quotes: true,
            share_wishlist: true,
        },
    )
    .await
    .unwrap();

    let alice_user = CurrentUser {
        id: alice_id,
        username: "moritz".into(),
        display_name: None,
    };
    set_book_internal_visibility(&state.db, &state.config, &alice_user, &book_id, "private")
        .await
        .unwrap();

    let cat = list_member_books(&state.db, bob_id, alice_id, None).await.unwrap();
    assert!(cat.books.is_empty(), "private book must be omitted from member catalog");
    assert!(matches!(
        clone_book(&state, bob_id, &book_id, true).await,
        Err(AppError::Forbidden(_))
    ));
    assert!(matches!(
        create_request(&state, bob_id, &book_id, "ebook_copy", None).await,
        Err(AppError::Forbidden(_))
    ));
}

#[tokio::test]
async fn clone_creates_independent_copy_surviving_source_deletion() {
    let (state, alice_id) = test_state("circle_clone").await;
    let bob_id = create_user(&state.db, "bob", "Bob").await;

    let src_id = add_book_with_file(&state, alice_id, "Dune", Some("9780441172719"), "digital", true).await;
    save_settings(
        &state.db,
        alice_id,
        SharingSettingsInput {
            catalog_mode: "direct_clone".into(),
            share_reading_status: true,
            share_ratings: true,
            share_quotes: false,
            share_wishlist: false,
        },
    )
    .await
    .unwrap();

    // Isolation check BEFORE clone: Bob's own library does NOT include Alice's book.
    let bob_before = books::list_own(&state.db, bob_id).await.unwrap();
    assert!(bob_before.is_empty());

    // Clone to Bob.
    let cloned = clone_book(&state, bob_id, &src_id, true).await.unwrap();
    assert_eq!(cloned.files_cloned, 1);

    // Duplicate clone returns Conflict.
    assert!(matches!(
        clone_book(&state, bob_id, &src_id, true).await,
        Err(AppError::Conflict { .. })
    ));

    // Verify Bob's own library now has the cloned book.
    let bob_after = books::list_own(&state.db, bob_id).await.unwrap();
    assert_eq!(bob_after.len(), 1);
    assert_eq!(bob_after[0].id, cloned.book_id);

    // Delete Alice's book and files on disk.
    sqlx::query("DELETE FROM books WHERE id = ?")
        .bind(&src_id)
        .execute(&state.db)
        .await
        .unwrap();
    let _ = tokio::fs::remove_dir_all(state.config.books_dir().join(&src_id)).await;
    let _ = tokio::fs::remove_file(state.config.covers_dir().join(format!("{src_id}.jpg"))).await;

    // Bob's cloned file and cover MUST still exist and be readable!
    let bob_file_path: String = sqlx::query_scalar(
        "SELECT file_path FROM book_files WHERE book_id = ? LIMIT 1",
    )
    .bind(&cloned.book_id)
    .fetch_one(&state.db)
    .await
    .unwrap();
    let full_bob_file = state.config.books_dir().join(&bob_file_path);
    let bytes = tokio::fs::read(&full_bob_file).await.unwrap();
    assert_eq!(bytes, b"PK\x03\x04dummy-epub-content");

    let bob_cover = state.config.covers_dir().join(format!("{}.jpg", cloned.book_id));
    assert!(tokio::fs::try_exists(&bob_cover).await.unwrap());
}

#[tokio::test]
async fn internal_requests_ebook_copy_and_physical_loan() {
    let (state, alice_id) = test_state("circle_req").await;
    let bob_id = create_user(&state.db, "bob", "Bob Leser").await;

    save_settings(
        &state.db,
        alice_id,
        SharingSettingsInput {
            catalog_mode: "metadata".into(),
            share_reading_status: true,
            share_ratings: true,
            share_quotes: false,
            share_wishlist: false,
        },
    )
    .await
    .unwrap();

    let ebook_id = add_book_with_file(&state, alice_id, "Hyperion", None, "digital", true).await;
    let phys_id = add_book_with_file(&state, alice_id, "Der Name des Windes", None, "physical", false).await;

    // 1. E-Book copy request -> approve -> clones book to Bob.
    let req1 = create_request(&state, bob_id, &ebook_id, "ebook_copy", Some("Darf ich lesen?".into()))
        .await
        .unwrap();
    assert_eq!(req1.status, "pending");
    assert_eq!(unread_notification_count(&state.db, alice_id).await, 1);

    let res1 = respond_request(&state, alice_id, req1.id, "approve").await.unwrap();
    assert_eq!(res1.request.status, "approved");
    assert!(res1.cloned_book_id.is_some());

    let bob_books = books::list_own(&state.db, bob_id).await.unwrap();
    assert_eq!(bob_books.len(), 1);
    assert_eq!(bob_books[0].title, "Hyperion");

    // 2. Physical loan request -> approve sets lent_to -> return clears lent_to.
    books::save_reading(
        &state.db,
        alice_id,
        &phys_id,
        ReadingInput {
            status: "read".into(),
            ownership: Some("physical".into()),
            ..Default::default()
        },
    )
    .await
    .unwrap();

    let req2 = create_request(&state, bob_id, &phys_id, "physical_loan", None)
        .await
        .unwrap();
    let res2 = respond_request(&state, alice_id, req2.id, "approve").await.unwrap();
    assert_eq!(res2.request.status, "approved");

    let lent_to: Option<String> = sqlx::query_scalar(
        "SELECT lent_to FROM reading_states WHERE user_id = ? AND book_id = ?",
    )
    .bind(alice_id)
    .bind(&phys_id)
    .fetch_one(&state.db)
    .await
    .unwrap();
    assert_eq!(lent_to.as_deref(), Some("Bob Leser"));

    let res3 = respond_request(&state, alice_id, req2.id, "return").await.unwrap();
    assert_eq!(res3.request.status, "returned");

    let lent_after: Option<String> = sqlx::query_scalar(
        "SELECT lent_to FROM reading_states WHERE user_id = ? AND book_id = ?",
    )
    .bind(alice_id)
    .bind(&phys_id)
    .fetch_one(&state.db)
    .await
    .unwrap();
    assert!(lent_after.is_none());
}

#[tokio::test]
async fn physical_loan_blocks_parallel_requests_when_already_lent() {
    let (state, alice_id) = test_state("circle_lent_conflict").await;
    let bob_id = create_user(&state.db, "bob", "Bob").await;
    let carol_id = create_user(&state.db, "carol", "Carol").await;

    save_settings(
        &state.db,
        alice_id,
        SharingSettingsInput {
            catalog_mode: "metadata".into(),
            share_reading_status: true,
            share_ratings: false,
            share_quotes: false,
            share_wishlist: false,
        },
    )
    .await
    .unwrap();
    follow_user(&state.db, bob_id, alice_id).await.unwrap();

    let phys_id = add_book_with_file(&state, alice_id, "Leihbuch", None, "physical", false).await;
    books::save_reading(
        &state.db,
        alice_id,
        &phys_id,
        ReadingInput {
            status: "read".into(),
            ownership: Some("physical".into()),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    record_event(
        &state,
        alice_id,
        "added",
        Some(&phys_id),
        None,
        json!({ "title": "Leihbuch", "authors": ["Autor"] }),
    )
    .await
    .unwrap();

    // Bob and Carol both send pending requests while the book is still free.
    let req_bob = create_request(&state, bob_id, &phys_id, "physical_loan", None)
        .await
        .unwrap();
    let req_carol = create_request(&state, carol_id, &phys_id, "physical_loan", None)
        .await
        .unwrap();
    assert!(!req_bob.book_is_lent);

    // Alice approves Bob -> book becomes lent.
    respond_request(&state, alice_id, req_bob.id, "approve").await.unwrap();

    // Approving Carol's parallel request while still lent must fail with Conflict.
    assert!(matches!(
        respond_request(&state, alice_id, req_carol.id, "approve").await,
        Err(AppError::Conflict { .. })
    ));

    // Incoming request view reflects book_is_lent = true without leaking lent_to.
    let bundle = list_requests(&state.db, alice_id).await.unwrap();
    let carol_view = bundle.incoming.iter().find(|r| r.id == req_carol.id).unwrap();
    assert!(carol_view.book_is_lent);

    // Feed item also exposes is_lent = true without leaking borrower name.
    let feed = list_feed(&state.db, bob_id, None, 20).await.unwrap();
    let feed_item = feed.items.iter().find(|f| f.book_id.as_deref() == Some(&phys_id)).unwrap();
    assert!(feed_item.is_lent);

    // A new physical_loan request while already lent must fail with Conflict.
    let dave_id = create_user(&state.db, "dave", "Dave").await;
    assert!(matches!(
        create_request(&state, dave_id, &phys_id, "physical_loan", None).await,
        Err(AppError::Conflict { .. })
    ));

    // After Bob returns it, Dave can request again.
    respond_request(&state, alice_id, req_bob.id, "return").await.unwrap();
    let req_dave = create_request(&state, dave_id, &phys_id, "physical_loan", None)
        .await
        .unwrap();
    assert!(!req_dave.book_is_lent);
}
