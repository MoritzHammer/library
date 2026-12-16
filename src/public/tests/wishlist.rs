use axum::{
    extract::{ConnectInfo, Path, State},
    http::{HeaderMap, StatusCode},
    Json,
};

use crate::{
    covers,
    error::AppError,
    shelves,
    util::now_iso,
};

use super::*;

#[tokio::test]
async fn reserve_wishlist_book_is_rate_limited() {
    let (state, u1, _u2) = test_state().await;
    let peer = ConnectInfo("127.0.0.50:9000".parse().unwrap());
    let wl_id = shelves::ensure_default_wishlist(&state.db, u1).await.unwrap();
    let now = now_iso();

    for i in 0..15 {
        let bid = insert_test_book(&state.db, u1, &format!("Wunsch {i}"), &["Autor"], None, false).await;
        sqlx::query("INSERT INTO shelf_books (shelf_id, book_id, added_at) VALUES (?, ?, ?)")
            .bind(&wl_id)
            .bind(&bid)
            .bind(&now)
            .execute(&state.db)
            .await
            .unwrap();

        let (status, _) = reserve_wishlist_book(
            State(state.clone()),
            peer,
            HeaderMap::new(),
            Path(("moritz".into(), bid)),
            Json(ReserveWishlistInput::default()),
        )
        .await
        .unwrap();
        assert_eq!(status, StatusCode::CREATED);
    }

    // 16th reservation from same IP must be rate-limited.
    let extra_bid = insert_test_book(&state.db, u1, "Wunsch 16", &["Autor"], None, false).await;
    sqlx::query("INSERT INTO shelf_books (shelf_id, book_id, added_at) VALUES (?, ?, ?)")
        .bind(&wl_id)
        .bind(&extra_bid)
        .bind(&now)
        .execute(&state.db)
        .await
        .unwrap();

    let err = reserve_wishlist_book(
        State(state.clone()),
        peer,
        HeaderMap::new(),
        Path(("moritz".into(), extra_bid)),
        Json(ReserveWishlistInput::default()),
    )
    .await;
    assert!(matches!(err, Err(AppError::BadRequest(_))));

    let _ = std::fs::remove_dir_all(&state.config.data_dir);
}

/// Ein gelesenes Wunschlistenbuch darf bei öffentlichem Bestand nicht auftauchen,
/// sonst verriete allein seine Sichtbarkeit den verborgenen Lesestatus.
#[tokio::test]
async fn wishlist_book_in_reading_is_not_revealed_by_public_profile() {
    let (state, u1, _u2) = test_state().await;
    std::fs::create_dir_all(state.config.covers_dir()).unwrap();
    let wl = shelves::ensure_default_wishlist(&state.db, u1).await.unwrap();
    let book = insert_test_book(&state.db, u1, "Geliehen", &["Autor"], None, true).await;
    std::fs::write(covers::cover_path(&state, &book, true), b"\xff\xd8\xff\xd9").unwrap();
    sqlx::query("INSERT INTO shelf_books (shelf_id, book_id) VALUES (?, ?)")
        .bind(&wl).bind(&book).execute(&state.db).await.unwrap();
    sqlx::query(
        "INSERT INTO reading_states (user_id, book_id, status, ownership, is_private, updated_at)
         VALUES (?, ?, 'reading', 'none', 0, ?)",
    )
    .bind(u1).bind(&book).bind(now_iso()).execute(&state.db).await.unwrap();

    for reading in [false, true] {
        sqlx::query("UPDATE users SET public_profile = 1, public_reading = ?, public_wishlist = 0 WHERE id = ?")
            .bind(reading).bind(u1).execute(&state.db).await.unwrap();
        assert_eq!(load_public_book_detail(&state.db, "moritz", &book).await.is_ok(), reading);
        assert_eq!(cover_visible(&state, &book).await, reading);
    }
    let _ = std::fs::remove_dir_all(&state.config.data_dir);
}
