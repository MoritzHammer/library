use axum::{
    extract::{Path, State},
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
async fn list_public_users_and_book_detail_match_catalog_counts_and_series() {
    let (state, u1, u2) = test_state().await;
    let now = now_iso();
    let wl_u1 = shelves::ensure_default_wishlist(&state.db, u1).await.unwrap();
    sqlx::query("UPDATE users SET public_reading = 1 WHERE id = ?")
        .bind(u1)
        .execute(&state.db)
        .await
        .unwrap();

    // u1: 1 reading + physical, 1 library series volume, 1 wishlist series volume (reserved), 1 private book.
    let b1 = insert_test_book(&state.db, u1, "Band 1", &["Autor"], Some("Desc 1"), true).await;
    let b2 = insert_test_book(&state.db, u1, "Band 2", &["Autor"], Some("Desc 2"), false).await;
    let b3 = insert_test_book(&state.db, u1, "Band 3 Wunsch", &["Autor"], None, false).await;
    let b_priv = insert_test_book(&state.db, u1, "Geheim", &["Autor"], None, false).await;

    for (id, idx) in [(&b1, 1.0), (&b2, 2.0), (&b3, 3.0)] {
        sqlx::query("UPDATE books SET series = 'TestSaga', series_index = ? WHERE id = ?")
            .bind(idx)
            .bind(id)
            .execute(&state.db)
            .await
            .unwrap();
    }
    sqlx::query(
        "INSERT INTO reading_states (user_id, book_id, status, ownership, updated_at)
         VALUES (?, ?, 'reading', 'physical', ?),
                (?, ?, 'read', 'digital', ?),
                (?, ?, 'read', 'physical', ?)",
    )
    .bind(u1).bind(&b1).bind(&now)
    .bind(u1).bind(&b2).bind(&now)
    .bind(u1).bind(&b_priv).bind(&now)
    .execute(&state.db)
    .await
    .unwrap();
    sqlx::query("UPDATE reading_states SET is_private = 1 WHERE user_id = ? AND book_id = ?")
        .bind(u1)
        .bind(&b_priv)
        .execute(&state.db)
        .await
        .unwrap();
    sqlx::query("INSERT INTO shelf_books (shelf_id, book_id, added_at) VALUES (?, ?, ?)")
        .bind(&wl_u1)
        .bind(&b3)
        .bind(&now)
        .execute(&state.db)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO wishlist_reservations (id, owner_user_id, book_id, reserved_by_name, cancel_token, created_at)
         VALUES ('res1', ?, ?, 'Gast', 'tok1', ?)",
    )
    .bind(u1)
    .bind(&b3)
    .bind(&now)
    .execute(&state.db)
    .await
    .unwrap();

    // u2 has only accept_suggestions = 1, profile & wishlist off.
    sqlx::query("UPDATE users SET public_profile = 0, public_wishlist = 0, accept_suggestions = 1 WHERE id = ?")
        .bind(u2)
        .execute(&state.db)
        .await
        .unwrap();
    let _u2_book = insert_test_book(&state.db, u2, "Annas Buch", &["Anna"], None, false).await;

    let Json(users) = list_public_users(State(state.clone())).await.unwrap();
    let m = users.iter().find(|u| u.username == "moritz").unwrap();
    assert_eq!(m.reading_count, 1);
    assert_eq!(m.library_count, 2);
    assert_eq!(m.wishlist_count, 1);

    let a = users.iter().find(|u| u.username == "anna").unwrap();
    assert_eq!(a.reading_count, 0);
    assert_eq!(a.library_count, 0);
    assert_eq!(a.wishlist_count, 0);

    let detail = load_public_book_detail(&state.db, "moritz", &b1).await.unwrap();
    assert_eq!(detail.user.reading_count, 1);
    assert_eq!(detail.user.library_count, 2);
    assert_eq!(detail.user.wishlist_count, 1);
    assert_eq!(detail.series_books.len(), 2);
    assert_eq!(detail.series_books[0].id, b2);
    assert_eq!(detail.series_books[1].id, b3);
    assert!(detail.series_books[1].wishlist_reserved);

    let _ = std::fs::remove_dir_all(&state.config.data_dir);
}

#[tokio::test]
async fn public_reading_defaults_to_off_for_new_users() {
    let (state, u1, _u2) = test_state().await;
    let v: i64 = sqlx::query_scalar("SELECT public_reading FROM users WHERE id = ?")
        .bind(u1)
        .fetch_one(&state.db)
        .await
        .unwrap();
    assert_eq!(v, 0);
    let _ = std::fs::remove_dir_all(&state.config.data_dir);
}

/// Datenschutz-Matrix: Bestand (public_profile) und "Aktuell am Lesen" (public_reading)
/// sind getrennt. Wunschliste und Vorschläge sind aus, damit nur die beiden Schalter wirken.
/// Bücher: ein lesendes (Bestand), ein gelesenes Regalbuch (Bestand), ein privates lesendes.
#[tokio::test]
async fn public_reading_matrix_controls_list_detail_cover_and_reading_status() {
    for (profile, reading) in [(true, true), (true, false), (false, true), (false, false)] {
        let (state, u1, _u2) = test_state().await;
        std::fs::create_dir_all(state.config.covers_dir()).unwrap();
        sqlx::query(
            "UPDATE users SET public_profile = ?, public_reading = ?, public_wishlist = 0, accept_suggestions = 0 WHERE id = ?",
        )
        .bind(profile)
        .bind(reading)
        .bind(u1)
        .execute(&state.db)
        .await
        .unwrap();

        let lesebuch = insert_test_book(&state.db, u1, "Lesebuch", &["Autor"], Some("Lesetext"), true).await;
        let regal = insert_test_book(&state.db, u1, "Regalbuch", &["Autor"], None, true).await;
        let geheim = insert_test_book(&state.db, u1, "Geheimlesen", &["Autor"], None, true).await;
        for id in [&lesebuch, &regal, &geheim] {
            std::fs::write(covers::cover_path(&state, id, true), b"\xff\xd8\xff\xd9").unwrap();
        }
        for (id, idx) in [(&lesebuch, 1.0), (&regal, 2.0), (&geheim, 3.0)] {
            sqlx::query("UPDATE books SET series = 'Saga', series_index = ?, page_count = 100 WHERE id = ?")
                .bind(idx)
                .bind(id)
                .execute(&state.db)
                .await
                .unwrap();
        }
        let now = now_iso();
        sqlx::query(
            "INSERT INTO reading_states (user_id, book_id, status, ownership, current_page, is_private, updated_at)
             VALUES (?, ?, 'reading', 'physical', 50, 0, ?),
                    (?, ?, 'read', 'physical', NULL, 0, ?),
                    (?, ?, 'reading', 'physical', 20, 1, ?)",
        )
        .bind(u1)
        .bind(&lesebuch)
        .bind(&now)
        .bind(u1)
        .bind(&regal)
        .bind(&now)
        .bind(u1)
        .bind(&geheim)
        .bind(&now)
        .execute(&state.db)
        .await
        .unwrap();

        let any_scope = profile || reading;
        let ctx = format!("profile={profile} reading={reading}");

        // Liste der Nutzer: nur sichtbar, wenn ein Bereich offen ist.
        let Json(users) = list_public_users(State(state.clone())).await.unwrap();
        let listed = users.iter().find(|u| u.username == "moritz");
        assert_eq!(listed.is_some(), any_scope, "{ctx}: listing");
        if let Some(m) = listed {
            assert_eq!(m.public_profile, profile, "{ctx}");
            assert_eq!(m.public_reading, reading, "{ctx}");
            assert_eq!(m.reading_count, usize::from(reading), "{ctx}: reading_count");
            assert_eq!(m.library_count, if profile { 2 } else { 0 }, "{ctx}: library_count");
        }

        // Bibliotheksseite.
        let lib = get_public_library(State(state.clone()), Path("moritz".to_string())).await;
        if !any_scope {
            assert!(matches!(lib, Err(AppError::NotFound)), "{ctx}: library must be 404");
        } else {
            let Json(resp) = lib.unwrap();
            let json = serde_json::to_string(&resp).unwrap();
            assert!(!json.contains("Geheimlesen"), "{ctx}: private book leaked");
            let cur: Vec<&str> = resp.currently_reading.iter().map(|b| b.id.as_str()).collect();
            assert_eq!(cur, if reading { vec![lesebuch.as_str()] } else { vec![] }, "{ctx}: reading section");
            let lib_ids: Vec<&str> = resp.library.iter().map(|b| b.id.as_str()).collect();
            if profile {
                assert_eq!(lib_ids.len(), 2, "{ctx}: library section");
                assert!(lib_ids.contains(&lesebuch.as_str()) && lib_ids.contains(&regal.as_str()), "{ctx}");
            } else {
                assert!(lib_ids.is_empty(), "{ctx}: library must be empty without public_profile");
            }
            if reading {
                let r = resp.currently_reading.first().unwrap();
                assert_eq!(r.status, "reading", "{ctx}");
                assert_eq!(r.progress_pct, Some(50), "{ctx}");
            } else {
                // Status-Leck: kein "reading" und kein Fortschritt, auch nicht im Bestand.
                assert!(!json.contains("\"reading\""), "{ctx}: reading status leaked: {json}");
                assert!(!json.contains("\"progress_pct\":50"), "{ctx}: progress leaked");
                if let Some(b) = resp.library.iter().find(|b| b.id == lesebuch) {
                    assert_eq!(b.status, MASKED_READING_STATUS, "{ctx}");
                    assert_eq!(b.current_page, None, "{ctx}");
                    assert_eq!(b.progress_pct, None, "{ctx}");
                }
            }
        }

        // Detailseiten.
        let lesebuch_detail = load_public_book_detail(&state.db, "moritz", &lesebuch).await;
        assert_eq!(lesebuch_detail.is_ok(), any_scope, "{ctx}: detail of reading book");
        if let Ok(d) = lesebuch_detail {
            if reading {
                assert_eq!(d.status, "reading", "{ctx}");
                assert_eq!(d.progress_pct, Some(50), "{ctx}");
            } else {
                assert_eq!(d.status, MASKED_READING_STATUS, "{ctx}: detail status");
                assert_eq!(d.progress_pct, None, "{ctx}: detail progress");
                assert_eq!(d.current_page, None, "{ctx}: detail page");
            }
            let rel: Vec<&str> = d.series_books.iter().map(|b| b.id.as_str()).collect();
            assert_eq!(rel, if profile { vec![regal.as_str()] } else { vec![] }, "{ctx}: series");
            assert!(!rel.contains(&geheim.as_str()), "{ctx}: private series member leaked");
        }
        let regal_detail = load_public_book_detail(&state.db, "moritz", &regal).await;
        assert_eq!(regal_detail.is_ok(), profile, "{ctx}: detail of shelf book");
        assert!(load_public_book_detail(&state.db, "moritz", &geheim).await.is_err(), "{ctx}: private detail");

        // Cover.
        assert_eq!(cover_visible(&state, &lesebuch).await, any_scope, "{ctx}: cover of reading book");
        assert_eq!(cover_visible(&state, &regal).await, profile, "{ctx}: cover of shelf book");
        assert!(!cover_visible(&state, &geheim).await, "{ctx}: private cover");

        let _ = std::fs::remove_dir_all(&state.config.data_dir);
    }
}
