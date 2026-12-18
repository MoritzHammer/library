use super::*;
use crate::error::AppError;

#[test]
fn stages_follow_fixed_intervals() {
    assert_eq!(REVIEW_INTERVALS, [1, 3, 7, 16, 35, 90]);
    // Neu + „Kenne ich“ startet bei Stufe 1 (3 Tage), „Bald wieder“ setzt auf 0 (1 Tag).
    assert_eq!(next_stage(None, ReviewResult::Known), 1);
    assert_eq!(next_stage(None, ReviewResult::Again), 0);
    assert_eq!(next_stage(Some(2), ReviewResult::Known), 3);
    assert_eq!(next_stage(Some(4), ReviewResult::Again), 0);
    // Oberste Stufe bleibt bei 5 (90 Tage).
    assert_eq!(next_stage(Some(5), ReviewResult::Known), 5);
    assert_eq!(due_date_for("2026-12-17", 0).unwrap(), "2026-12-18");
    assert_eq!(due_date_for("2026-12-17", 3).unwrap(), "2027-01-02");
    assert_eq!(due_date_for("2026-12-17", 5).unwrap(), "2027-03-17");
    assert!(due_date_for("kein datum", 0).is_err());
    assert!(ReviewResult::parse("vielleicht").is_err());
}

async fn quote_for(state: &crate::state::AppState, uid: i64, title: &str, text: &str) -> String {
    let mut tx = state.db.begin().await.unwrap();
    let book_id = crate::books::insert(
        &mut tx,
        &crate::books::BookInput { title: title.into(), ..Default::default() }.normalized().unwrap(),
        uid,
    )
    .await
    .unwrap();
    tx.commit().await.unwrap();
    let q = create_quote(
        &state.db,
        uid,
        &book_id,
        QuoteInput {
            quote_text: text.into(),
            page_ref: None,
            note: None,
            is_favorite: false,
            is_shared: false,
            categories: vec![],
            rating: None,
        },
    )
    .await
    .unwrap();
    q.id
}

#[tokio::test]
async fn review_limit_order_and_removal_of_quotes() {
    let (state, uid) = crate::test_support::test_state("quote_review_limit").await;
    let mut ids = Vec::new();
    for i in 0..7 {
        ids.push(quote_for(&state, uid, &format!("Buch {i}"), &format!("Zitat Nummer {i}")).await);
    }
    // Leerer Text zählt nicht.
    let mut tx = state.db.begin().await.unwrap();
    let blank_book = crate::books::insert(
        &mut tx,
        &crate::books::BookInput { title: "Leer".into(), ..Default::default() }.normalized().unwrap(),
        uid,
    )
    .await
    .unwrap();
    tx.commit().await.unwrap();
    sqlx::query("INSERT INTO book_quotes (id, user_id, book_id, quote_text) VALUES ('leer', ?, ?, '  ')")
        .bind(uid)
        .bind(&blank_book)
        .execute(&state.db)
        .await
        .unwrap();

    let queue = review_queue(&state.db, uid, "2026-12-17").await.unwrap();
    assert_eq!(queue.due_total, 7);
    assert_eq!(queue.items.len(), 5, "höchstens 5 pro Tag");
    assert!(queue.items.iter().all(|i| i.is_new));

    // Zwei Antworten: eine erledigte Karte wandert in die Zukunft.
    let r1 = record_review(&state.db, uid, &ids[0], ReviewResult::Known, "2026-12-17").await.unwrap();
    assert_eq!(r1.stage, 1);
    assert_eq!(r1.due_on, "2026-12-20");
    record_review(&state.db, uid, &ids[1], ReviewResult::Again, "2026-12-17").await.unwrap();

    let queue = review_queue(&state.db, uid, "2026-12-17").await.unwrap();
    assert_eq!(queue.done_today, 2);
    assert_eq!(queue.items.len(), 3, "Rest des Tageslimits");
    assert_eq!(queue.due_total, 5);

    // Überfällige kommen vor neuen Zitaten.
    record_review(&state.db, uid, &ids[2], ReviewResult::Again, "2026-12-10").await.unwrap();
    let queue = review_queue(&state.db, uid, "2026-12-11").await.unwrap();
    assert_eq!(queue.items[0].id, ids[2]);
    assert!(!queue.items[0].is_new);

    // Nach fünf erledigten Zitaten ist Schluss, auch wenn mehr fällig sind.
    for id in &ids[3..6] {
        record_review(&state.db, uid, id, ReviewResult::Known, "2026-12-17").await.unwrap();
    }
    let queue = review_queue(&state.db, uid, "2026-12-17").await.unwrap();
    assert_eq!(queue.done_today, 5);
    assert!(queue.items.is_empty());
    assert!(queue.due_total > 0);

    // Löschen räumt den Lernstand mit auf (ON DELETE CASCADE).
    crate::quotes::delete_quote(&state.db, uid, &ids[0]).await.unwrap();
    let left: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM quote_reviews WHERE quote_id = ?")
        .bind(&ids[0])
        .fetch_one(&state.db)
        .await
        .unwrap();
    assert_eq!(left, 0);
}

#[tokio::test]
async fn reviews_only_own_quotes() {
    let (state, uid) = crate::test_support::test_state("quote_review_foreign").await;
    let id = quote_for(&state, uid, "Eigenes Buch", "Mein Zitat").await;
    let other: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES ('anna') RETURNING id")
        .fetch_one(&state.db)
        .await
        .unwrap();
    let err = record_review(&state.db, other, &id, ReviewResult::Known, "2026-12-17").await;
    assert!(matches!(err, Err(AppError::NotFound)));
    let err = record_review(&state.db, uid, "gibt-es-nicht", ReviewResult::Known, "2026-12-17").await;
    assert!(matches!(err, Err(AppError::NotFound)));
    // Die Warteschlange des anderen Nutzers enthält das Zitat nicht.
    let queue = review_queue(&state.db, other, "2026-12-17").await.unwrap();
    assert!(queue.items.is_empty());
    assert_eq!(queue.due_total, 0);
}
