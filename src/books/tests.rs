mod merge;
mod reading;
mod undo;

use sqlx::SqlitePool;

use super::*;

async fn progress_fixture() -> (SqlitePool, i64, String) {
    let (state, uid) = crate::test_support::test_state("reader_progress").await;
    let mut tx = state.db.begin().await.unwrap();
    let id = insert(
        &mut tx,
        &BookInput { title: "Fortschritt".into(), page_count: Some(100), ..Default::default() }
            .normalized()
            .unwrap(),
        uid,
    )
    .await
    .unwrap();
    tx.commit().await.unwrap();
    (state.db.clone(), uid, id)
}

async fn chapter_of(db: &SqlitePool, uid: i64, book: &str) -> Option<i64> {
    sqlx::query_scalar("SELECT current_chapter FROM reading_states WHERE user_id = ? AND book_id = ?")
        .bind(uid)
        .bind(book)
        .fetch_one(db)
        .await
        .unwrap()
}
