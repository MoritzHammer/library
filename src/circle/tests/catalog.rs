use crate::books;

use super::*;

use crate::{
    books::ReadingInput,
    quotes::QuoteInput,
    test_support::test_state,
};

#[tokio::test]
async fn can_view_circle_cover_respects_private_catalog_boundaries() {
    let (state, alice_id) = test_state("circle_cover_priv").await;
    let bob_id = create_user(&state.db, "bob", "Bob").await;

    let regular_book = add_book_with_file(&state, alice_id, "Geheimes Buch", None, "digital", false).await;
    let wishlist_book = add_book_with_file(&state, alice_id, "Wunschbuch", None, "none", false).await;
    let reading_book = add_book_with_file(&state, alice_id, "Aktuelle Lektuere", None, "digital", false).await;
    let quoted_book = add_book_with_file(&state, alice_id, "Zitiertes Buch", None, "digital", false).await;

    let wl_shelf = crate::shelves::ensure_default_wishlist(&state.db, alice_id)
        .await
        .unwrap();
    crate::shelves::set_book_shelves(&state.db, alice_id, &wishlist_book, &[wl_shelf])
        .await
        .unwrap();

    books::save_reading(
        &state.db,
        alice_id,
        &reading_book,
        ReadingInput {
            status: "reading".into(),
            ..Default::default()
        },
    )
    .await
    .unwrap();

    crate::quotes::create_quote(
        &state.db,
        alice_id,
        &quoted_book,
        QuoteInput {
            quote_text: "Geteiltes Zitat".into(),
            page_ref: None,
            note: None,
            is_favorite: false,
            is_shared: true,
            categories: vec![],
            rating: None,
        },
    )
    .await
    .unwrap();

    // Catalog stays private, only share_wishlist enabled.
    save_settings(
        &state.db,
        alice_id,
        SharingSettingsInput {
            catalog_mode: "private".into(),
            share_reading_status: false,
            share_ratings: true,
            share_quotes: false,
            share_wishlist: true,
        },
    )
    .await
    .unwrap();

    assert!(
        !can_view_circle_cover(&state.db, bob_id, &regular_book).await.unwrap(),
        "non-wishlist book cover must be denied when catalog_mode is private"
    );
    assert!(
        can_view_circle_cover(&state.db, bob_id, &wishlist_book).await.unwrap(),
        "wishlist book cover must be allowed when share_wishlist is true"
    );
    assert!(
        !can_view_circle_cover(&state.db, bob_id, &reading_book).await.unwrap(),
        "reading book cover must be denied while share_reading_status is false"
    );
    assert!(
        !can_view_circle_cover(&state.db, bob_id, &quoted_book).await.unwrap(),
        "quoted book cover must be denied while share_quotes is false"
    );

    // Enable share_reading_status and share_quotes, still private catalog.
    save_settings(
        &state.db,
        alice_id,
        SharingSettingsInput {
            catalog_mode: "private".into(),
            share_reading_status: true,
            share_ratings: true,
            share_quotes: true,
            share_wishlist: false,
        },
    )
    .await
    .unwrap();

    assert!(
        !can_view_circle_cover(&state.db, bob_id, &regular_book).await.unwrap(),
        "regular unread book without shared quote must stay denied"
    );
    assert!(
        !can_view_circle_cover(&state.db, bob_id, &wishlist_book).await.unwrap(),
        "wishlist book must be denied once share_wishlist is turned off"
    );
    assert!(
        can_view_circle_cover(&state.db, bob_id, &reading_book).await.unwrap(),
        "currently reading book cover must be allowed when share_reading_status is true"
    );
    assert!(
        can_view_circle_cover(&state.db, bob_id, &quoted_book).await.unwrap(),
        "book with shared quote must be allowed when share_quotes is true"
    );
}

#[tokio::test]
async fn list_book_peers_excludes_private_catalog_users() {
    let (state, alice_id) = test_state("circle_peers_priv").await;
    let bob_id = create_user(&state.db, "bob", "Bob").await;
    let carol_id = create_user(&state.db, "carol", "Carol").await;

    let alice_book = add_book_with_file(&state, alice_id, "Dune", Some("9780441172719"), "digital", false).await;
    let _bob_book = add_book_with_file(&state, bob_id, "Dune", Some("9780441172719"), "digital", false).await;
    let _carol_book = add_book_with_file(&state, carol_id, "Dune", Some("9780441172719"), "digital", false).await;

    // Bob keeps catalog private, even though share_ratings and share_reading_status are on.
    save_settings(
        &state.db,
        bob_id,
        SharingSettingsInput {
            catalog_mode: "private".into(),
            share_reading_status: true,
            share_ratings: true,
            share_quotes: false,
            share_wishlist: false,
        },
    )
    .await
    .unwrap();

    // Carol shares metadata catalog.
    save_settings(
        &state.db,
        carol_id,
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

    let peers = list_book_peers(&state.db, alice_id, &alice_book).await.unwrap();
    assert_eq!(peers.len(), 1);
    assert_eq!(peers[0].user_id, carol_id);
}

#[tokio::test]
async fn list_member_books_exposes_is_lent_without_borrower_name() {
    let (state, alice_id) = test_state("circle_lent_priv").await;
    let bob_id = create_user(&state.db, "bob", "Bob").await;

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

    let lent_book = add_book_with_file(&state, alice_id, "Verliehenes Buch", None, "physical", false).await;
    let free_book = add_book_with_file(&state, alice_id, "Freies Buch", None, "physical", false).await;

    books::save_reading(
        &state.db,
        alice_id,
        &lent_book,
        ReadingInput {
            status: "read".into(),
            ownership: Some("physical".into()),
            lent_to: Some(Some("Onkel Klaus".into())),
            ..Default::default()
        },
    )
    .await
    .unwrap();

    let cat = list_member_books(&state.db, bob_id, alice_id, None).await.unwrap();
    let json_str = serde_json::to_string(&cat).unwrap();
    assert!(
        !json_str.contains("Onkel Klaus") && !json_str.contains("lent_to"),
        "borrower name and lent_to field must never leak to other users: {json_str}"
    );

    let lent_item = cat.books.iter().find(|b| b.id == lent_book).unwrap();
    let free_item = cat.books.iter().find(|b| b.id == free_book).unwrap();
    assert!(lent_item.is_lent);
    assert!(!free_item.is_lent);
}

#[tokio::test]
async fn list_members_batches_counts_and_reading_status() {
    let (state, alice_id) = test_state("circle_members_batch").await;
    let bob_id = create_user(&state.db, "bob", "Bob").await;
    let carol_id = create_user(&state.db, "carol", "Carol").await;

    save_settings(
        &state.db,
        bob_id,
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
    save_settings(
        &state.db,
        carol_id,
        SharingSettingsInput {
            catalog_mode: "private".into(),
            share_reading_status: true,
            share_ratings: false,
            share_quotes: false,
            share_wishlist: false,
        },
    )
    .await
    .unwrap();

    let b_pub = add_book_with_file(&state, bob_id, "Bob Liest", None, "digital", false).await;
    let b_priv = add_book_with_file(&state, bob_id, "Bob Privat", None, "digital", false).await;
    let c_read = add_book_with_file(&state, carol_id, "Carol Liest", None, "digital", false).await;

    books::save_reading(
        &state.db,
        bob_id,
        &b_pub,
        ReadingInput { status: "reading".into(), ..Default::default() },
    )
    .await
    .unwrap();
    books::save_reading(
        &state.db,
        bob_id,
        &b_priv,
        ReadingInput { status: "reading".into(), is_private: Some(true), ..Default::default() },
    )
    .await
    .unwrap();
    books::save_reading(
        &state.db,
        carol_id,
        &c_read,
        ReadingInput { status: "reading".into(), ..Default::default() },
    )
    .await
    .unwrap();

    let members = list_members(&state.db, alice_id).await.unwrap();
    assert_eq!(members.len(), 2);

    let bob = members.iter().find(|m| m.user_id == bob_id).unwrap();
    assert_eq!(bob.book_count, 1);
    assert_eq!(bob.currently_reading.as_ref().map(|c| c.book_id.as_str()), Some(b_pub.as_str()));

    let carol = members.iter().find(|m| m.user_id == carol_id).unwrap();
    assert_eq!(carol.book_count, 0);
    assert_eq!(carol.currently_reading.as_ref().map(|c| c.book_id.as_str()), Some(c_read.as_str()));
}

#[tokio::test]
async fn list_book_peers_matches_isbn_and_umlaut_titles() {
    let (state, alice_id) = test_state("circle_peers_umlaut").await;
    let bob_id = create_user(&state.db, "bob", "Bob").await;
    let carol_id = create_user(&state.db, "carol", "Carol").await;

    for uid in [bob_id, carol_id] {
        save_settings(
            &state.db,
            uid,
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
    }

    let alice_book = add_book_with_file(&state, alice_id, "Der Wüstenplanet", Some("9780441172719"), "digital", false).await;
    // Bob has umlaut-folded variant without ISBN.
    let _bob_match = add_book_with_file(&state, bob_id, "Der Wuestenplanet (Band 1)", None, "digital", false).await;
    let _bob_other = add_book_with_file(&state, bob_id, "Ganz Anderes Buch", None, "digital", false).await;
    // Carol has matching ISBN with an alternate edition title.
    let _carol_isbn = add_book_with_file(&state, carol_id, "Dune Edition", Some("9780441172719"), "digital", false).await;

    let peers = list_book_peers(&state.db, alice_id, &alice_book).await.unwrap();
    let peer_ids: std::collections::HashSet<i64> = peers.into_iter().map(|p| p.user_id).collect();
    assert!(peer_ids.contains(&bob_id), "umlaut variant without ISBN must match");
    assert!(peer_ids.contains(&carol_id), "ISBN match with different title must match");
}
