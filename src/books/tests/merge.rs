use super::*;

use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};

use std::str::FromStr;

#[tokio::test]
async fn feature_v2_end_to_end() {
    let opts = SqliteConnectOptions::from_str("sqlite::memory:").unwrap();
    let db = SqlitePoolOptions::new().connect_with(opts).await.unwrap();
    sqlx::migrate!("./migrations").run(&db).await.unwrap();

    let uid: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES ('moritz') RETURNING id")
        .fetch_one(&db)
        .await
        .unwrap();
    let wl_id = crate::shelves::ensure_default_wishlist(&db, uid).await.unwrap();

    // Auto-pinned shelves: Favoriten & Kindle
    let fav = crate::shelves::create_shelf(
        &db,
        uid,
        crate::shelves::ShelfInput { name: "Favoriten".into(), color: Some("yellow".into()), is_pinned: None, ..Default::default() },
    )
    .await
    .unwrap();
    let kindle = crate::shelves::create_shelf(
        &db,
        uid,
        crate::shelves::ShelfInput { name: "Kindle".into(), color: Some("blue".into()), is_pinned: None, ..Default::default() },
    )
    .await
    .unwrap();
    let custom = crate::shelves::create_shelf(
        &db,
        uid,
        crate::shelves::ShelfInput { name: "Urlaub".into(), color: None, is_pinned: None, ..Default::default() },
    )
    .await
    .unwrap();
    assert!(fav.is_pinned);
    assert!(kindle.is_pinned);
    assert!(!custom.is_pinned);

    // Pin & unpin custom shelf
    let pinned_custom = crate::shelves::set_shelf_pinned(&db, uid, &custom.id, true).await.unwrap();
    assert!(pinned_custom.is_pinned);

    // Insert book with explicit added_at, put on wishlist with rank 9
    let mut tx = db.begin().await.unwrap();
    let bid = insert(
        &mut tx,
        &BookInput {
            title: "Projekt Hail Mary".into(),
            added_at: Some("2025-05-01".into()),
            ..Default::default()
        }
        .normalized()
        .unwrap(),
        uid,
    )
    .await
    .unwrap();
    tx.commit().await.unwrap();

    crate::shelves::set_book_shelves(&db, uid, &bid, &[wl_id.clone()]).await.unwrap();
    save_reading(
        &db,
        uid,
        &bid,
        ReadingInput {
            status: "unread".into(),
            wishlist_rank: Some(Some(9)),
            is_private: Some(true),
            rating: Some(8),
            ..Default::default()
        },
    )
    .await
    .unwrap();

    let d1 = detail(&db, uid, &bid).await.unwrap();
    assert_eq!(d1.summary.added_at, "2025-05-01");
    assert_eq!(d1.summary.wishlist_rank, Some(9));
    assert!(d1.summary.is_private);
    assert!(d1.summary.shelf_ids.contains(&wl_id));
    assert_eq!(d1.rating_history.len(), 1);
    assert_eq!(d1.rating_history[0].rating, Some(8));

    // Update rating to 5.0 stars (10) and status to abandoned, ownership to library (geliehen)
    save_reading(
        &db,
        uid,
        &bid,
        ReadingInput {
            status: "abandoned".into(),
            ownership: Some("library".into()),
            rating: Some(10),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    let d2 = detail(&db, uid, &bid).await.unwrap();
    assert_eq!(d2.summary.status, "abandoned");
    assert_eq!(d2.summary.ownership, "library");
    assert_eq!(d2.rating_history.len(), 2);
    assert_eq!(d2.rating_history[0].rating, Some(10));
    // Still on wishlist because "library" is borrowed, not owned!
    assert!(d2.summary.shelf_ids.contains(&wl_id));

    // Now mark as owned physically -> automatically removed from Wunschliste!
    set_ownership(&db, uid, &bid, "physical").await.unwrap();
    let d3 = detail(&db, uid, &bid).await.unwrap();
    assert_eq!(d3.summary.ownership, "physical");
    assert!(!d3.summary.shelf_ids.contains(&wl_id));
}

#[test]
fn flexible_title_and_author_duplicate_matching() {
    let fh1 = vec!["Frank Herbert".to_string()];
    let fh2 = vec!["Herbert, Frank".to_string()];
    assert!(books_likely_same("Dune - Der Wüstenplanet", &fh1, "Der Wüstenplanet: Roman (Band 1)", &fh2));
    assert!(books_likely_same("Der Wuestenplanet", &fh1, "Der Wüstenplanet [eBook]", &fh2));
    // Different volumes of the same series must NOT be treated as duplicates!
    assert!(!books_likely_same("Dune Band 1", &fh1, "Dune Band 2", &fh2));
    assert!(!books_likely_same("Dune 1", &fh1, "Dune 2", &fh2));
    // Same title by different authors must NOT be treated as duplicates!
    assert!(!books_likely_same("Heimat", &["Max Mustermann".into()], "Heimat", &["Erika Beispiel".into()]));
    // Word-order / filler-word tolerance by same author
    assert!(books_likely_same(
        "Harry Potter 1 - Der Stein der Weisen",
        &["J.K. Rowling".into()],
        "Harry Potter und der Stein der Weisen",
        &["Rowling, Joanne K.".into()]
    ));
}

#[tokio::test]
async fn loose_duplicates_dismiss_and_merge() {
    use sqlx::sqlite::SqlitePoolOptions;
    use std::sync::Arc;
    use tokio::sync::Semaphore;

    let db = SqlitePoolOptions::new()
        .max_connections(1)
        .connect("sqlite::memory:")
        .await
        .unwrap();
    sqlx::migrate!("./migrations").run(&db).await.unwrap();

    let uid: i64 = sqlx::query_scalar(
        "INSERT INTO users (username, display_name) VALUES ('tester', 'Tester') RETURNING id",
    )
    .fetch_one(&db)
    .await
    .unwrap();

    let cfg = crate::config::Config {
        bind_addr: "127.0.0.1:0".into(),
        data_dir: std::env::temp_dir().join("lib_dup_unit_test"),
        database_url: "sqlite::memory:".into(),
        auth_mode: crate::config::AuthMode::None,
        header_user: axum::http::HeaderName::from_static("remote-user"),
        header_name: axum::http::HeaderName::from_static("remote-name"),
        header_email: axum::http::HeaderName::from_static("remote-email"),
        default_user: "tester".into(),
        admin_user: "moritz".into(),
        trusted_proxies: Vec::new(),
        google_api_key: None,
        max_upload_bytes: 1024 * 1024,
        page_chars: 1800,
        allow_private_urls: false,
        ingest_interval_secs: 0,
        opds_token: None,
        hardcover_api_key: None,
        koreader_sync_key: None,
        public_drops_pin: None,
        public_drops_allow_anonymous: false,
        ebook_convert_bin: None,
        logout_url: None,
    };
    let state = crate::AppState {
        db: db.clone(),
        config: Arc::new(cfg),
        http: reqwest::Client::new(),
        user_cache: Arc::default(),
        suggestion_limiter: Arc::default(),
        cover_semaphore: Arc::new(Semaphore::new(2)),
        circle_tx: tokio::sync::broadcast::channel(16).0,
        circle_sse_counts: Arc::default(),
        fulltext: crate::fulltext::FullText::new(&std::env::temp_dir()),
    };

    let mut tx = db.begin().await.unwrap();
    let a1 = insert(
        &mut tx,
        &BookInput {
            title: "Der Wüstenplanet".into(),
            authors: vec!["Frank Herbert".into()],
            ..Default::default()
        }
        .normalized()
        .unwrap(),
        uid,
    )
    .await
    .unwrap();
    let a2 = insert(
        &mut tx,
        &BookInput {
            title: "Der Wüstenplanet: Roman".into(),
            authors: vec!["F. Herbert".into()],
            page_count: Some(688),
            ..Default::default()
        }
        .normalized()
        .unwrap(),
        uid,
    )
    .await
    .unwrap();
    let b1 = insert(
        &mut tx,
        &BookInput {
            title: "Solaris".into(),
            authors: vec!["Stanislaw Lem".into()],
            ..Default::default()
        }
        .normalized()
        .unwrap(),
        uid,
    )
    .await
    .unwrap();
    let b2 = insert(
        &mut tx,
        &BookInput {
            title: "Solaris (Roman)".into(),
            authors: vec!["Stanislaw Lem".into()],
            ..Default::default()
        }
        .normalized()
        .unwrap(),
        uid,
    )
    .await
    .unwrap();
    tx.commit().await.unwrap();

    // Attach a file & shelf to a2, physical ownership & another shelf to a1.
    set_ownership(&db, uid, &a1, "physical").await.unwrap();
    crate::shelves::ensure_and_attach(&db, uid, &a1, "Sci-Fi", "ink").await.unwrap();
    crate::shelves::ensure_and_attach(&db, uid, &a2, "Klassiker", "gold").await.unwrap();
    sqlx::query(
        "INSERT INTO book_files (id, book_id, format, file_path, original_name, file_size, sha256)
         VALUES ('dup_f1', ?, 'epub', 'files/dup_f1.epub', 'dune.epub', 123, 'duphash1')",
    )
    .bind(&a2)
    .execute(&db)
    .await
    .unwrap();

    // Teilen-Link und Lesekreis-Anfrage am Buch, das entfernt wird.
    sqlx::query("INSERT INTO book_shares (token, book_id, user_id, created_at) VALUES ('tok', ?, ?, '2026-01-01T00:00:00Z')")
        .bind(&a2)
        .bind(uid)
        .execute(&db)
        .await
        .unwrap();
    sqlx::query("INSERT INTO internal_requests (requester_id, owner_id, book_id, request_type) VALUES (?, ?, ?, 'ebook_copy')")
        .bind(uid)
        .bind(uid)
        .bind(&a2)
        .execute(&db)
        .await
        .unwrap();

    let cands = find_duplicate_candidates(&db, uid).await.unwrap();
    assert_eq!(cands.len(), 2);

    // Dismiss Solaris pair -> only Wüstenplanet pair remains.
    dismiss_duplicate(&db, uid, &b1, &b2).await.unwrap();
    let cands2 = find_duplicate_candidates(&db, uid).await.unwrap();
    assert_eq!(cands2.len(), 1);

    // Merge a2 into a1 -> a2 deleted, a1 keeps file, both shelves, page_count, and 'both' ownership.
    let merged = merge_books(&state, uid, &a1, &a2).await.unwrap();
    assert_eq!(merged.summary.id, a1);
    assert_eq!(merged.summary.page_count, Some(688));
    assert_eq!(merged.summary.ownership, "both");
    assert_eq!(merged.files.len(), 1);
    assert_eq!(merged.summary.shelf_ids.len(), 2);
    assert!(detail(&db, uid, &a2).await.is_err());

    for table in ["book_shares", "internal_requests"] {
        let sql = format!("SELECT book_id FROM {table}");
        let ids: Vec<String> = sqlx::query_scalar(sqlx::AssertSqlSafe(sql.as_str())).fetch_all(&db).await.unwrap();
        assert_eq!(ids, vec![a1.clone()], "{table} zieht zum behaltenen Buch um");
    }

    let cands3 = find_duplicate_candidates(&db, uid).await.unwrap();
    assert!(cands3.is_empty());
}
