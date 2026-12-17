use crate::books::{self};

use super::*;

#[tokio::test]
async fn suggestions_require_name_and_isolate_multi_users() {
    let (state, u1, u2) = test_state().await;

    // 1. Missing suggester_name must fail!
    let err = create_suggestion_in_db(
        &state.db,
        SubmitSuggestionInput {
            target_username: "moritz".into(),
            suggester_name: " ".into(),
            title: "Hyperion".into(),
            author: Some("Dan Simmons".into()),
            isbn: None,
            cover_url: None,
            page_count: Some(482),
            publisher: None,
            published_date: None,
            message: None,
            website: None,
        },
    )
    .await;
    assert!(err.is_err());

    // 2. Valid suggestion targeted at 'moritz'
    let created = create_suggestion_in_db(
        &state.db,
        SubmitSuggestionInput {
            target_username: "moritz".into(),
            suggester_name: "Lukas".into(),
            title: "Hyperion".into(),
            author: Some("Dan Simmons".into()),
            isbn: None,
            cover_url: None,
            page_count: Some(482),
            publisher: None,
            published_date: None,
            message: Some("Grandioser Sci-Fi-Klassiker!".into()),
            website: None,
        },
    )
    .await
    .unwrap();

    // Anna must NOT see Moritz's suggestion
    let anna_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM book_suggestions WHERE target_user_id = ?",
    )
    .bind(u2)
    .fetch_one(&state.db)
    .await
    .unwrap();
    assert_eq!(anna_count, 0);

    // Moritz accepts suggestion directly onto his default Wunschliste
    let res = accept_suggestion_in_db(
        &state,
        u1,
        &created.id,
        AcceptSuggestionBody { add_to_wishlist: true, ownership: None },
    )
    .await
    .unwrap();
    assert_eq!(res["status"], "accepted");

    // Verify it now shows up in Moritz's public wishlist and NOT Anna's
    let (_, m_lib, m_wish) = partition_user_catalog(&state.db, u1).await.unwrap();
    let (_, a_lib, a_wish) = partition_user_catalog(&state.db, u2).await.unwrap();
    assert_eq!(m_wish.len(), 1);
    assert_eq!(m_wish[0].title, "Hyperion");
    assert_eq!(m_lib.len(), 0);
    assert_eq!(a_wish.len(), 0);
    assert_eq!(a_lib.len(), 0);

    // Mark Hyperion as physical for Moritz -> moves from wishlist to public physical library!
    books::set_ownership(&state.db, u1, res["book_id"].as_str().unwrap(), "physical")
        .await
        .unwrap();
    let (_, m_lib2, m_wish2) = partition_user_catalog(&state.db, u1).await.unwrap();
    assert_eq!(m_lib2.len(), 1);
    assert_eq!(m_lib2[0].ownership, "physical");
    assert_eq!(m_wish2.len(), 0);
}
