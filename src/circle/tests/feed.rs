use serde_json::json;

use crate::error::AppError;

use super::*;

use crate::{
    quotes::QuoteInput,
    test_support::test_state,
};

#[tokio::test]
async fn feed_follow_and_retroactive_revocation() {
    let (state, alice_id) = test_state("circle_feed").await;
    let bob_id = create_user(&state.db, "bob", "Bob").await;

    let book_id = add_book_with_file(&state, alice_id, "1984", None, "physical", false).await;
    save_settings(
        &state.db,
        alice_id,
        SharingSettingsInput {
            catalog_mode: "metadata".into(),
            share_reading_status: true,
            share_ratings: true,
            share_quotes: true,
            share_wishlist: false,
        },
    )
    .await
    .unwrap();

    let quote = crate::quotes::create_quote(
        &state.db,
        alice_id,
        &book_id,
        QuoteInput {
            quote_text: "Big Brother is watching you.".into(),
            page_ref: Some("S. 3".into()),
            note: None,
            is_favorite: true,
            is_shared: true,
            categories: vec![],
            rating: None,
        },
    )
    .await
    .unwrap();

    record_event(
        &state,
        alice_id,
        "quoted",
        Some(&book_id),
        Some(&quote.id),
        json!({ "title": "1984", "quote_text": quote.quote_text }),
    )
    .await
    .unwrap();
    record_event(
        &state,
        alice_id,
        "finished",
        Some(&book_id),
        None,
        json!({ "title": "1984", "rating": 10 }),
    )
    .await
    .unwrap();

    // Before following: Bob's feed is empty.
    let feed_empty = list_feed(&state.db, bob_id, None, 20).await.unwrap();
    assert!(feed_empty.items.is_empty());

    // Follow Alice -> Bob sees both events.
    follow_user(&state.db, bob_id, alice_id).await.unwrap();
    let feed1 = list_feed(&state.db, bob_id, None, 20).await.unwrap();
    assert_eq!(feed1.items.len(), 2);

    // Alice revokes share_quotes and share_ratings -> quote event disappears immediately,
    // and rating is stripped from finished event!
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

    let feed2 = list_feed(&state.db, bob_id, None, 20).await.unwrap();
    assert_eq!(feed2.items.len(), 1);
    assert_eq!(feed2.items[0].event_type, "finished");
    assert!(feed2.items[0].payload.get("rating").is_none());

    // Unfollow -> feed empty again.
    unfollow_user(&state.db, bob_id, alice_id).await.unwrap();
    let feed3 = list_feed(&state.db, bob_id, None, 20).await.unwrap();
    assert!(feed3.items.is_empty());
}

#[tokio::test]
async fn own_feed_events_are_listed_and_only_author_can_delete() {
    let (state, alice_id) = test_state("circle_own_feed").await;
    let bob_id = create_user(&state.db, "bob_own", "Bob").await;

    let event_id = record_event(
        &state,
        alice_id,
        "finished",
        None,
        None,
        json!({ "title": "Eigenes Buch" }),
    )
    .await
    .unwrap();

    // Eigene Beiträge erscheinen ohne Follow-Beziehung, markiert als eigene.
    let own_feed = list_feed(&state.db, alice_id, None, 20).await.unwrap();
    assert_eq!(own_feed.items.len(), 1);
    assert!(own_feed.items[0].is_own);

    // Fremder Nutzer (auch ohne Follow) sieht den Beitrag nicht.
    let bob_feed = list_feed(&state.db, bob_id, None, 20).await.unwrap();
    assert!(bob_feed.items.is_empty());

    // Fremder kann nicht löschen: NotFound, ohne Existenz preiszugeben.
    let foreign = delete_feed_event(&state, bob_id, event_id).await;
    assert!(matches!(foreign, Err(AppError::NotFound)));
    let still_there = list_feed(&state.db, alice_id, None, 20).await.unwrap();
    assert_eq!(still_there.items.len(), 1);

    // Urheber darf löschen.
    delete_feed_event(&state, alice_id, event_id).await.unwrap();
    let after = list_feed(&state.db, alice_id, None, 20).await.unwrap();
    assert!(after.items.is_empty());

    // Zweiter Löschversuch auf eine nicht mehr vorhandene ID -> NotFound.
    let again = delete_feed_event(&state, alice_id, event_id).await;
    assert!(matches!(again, Err(AppError::NotFound)));
}
