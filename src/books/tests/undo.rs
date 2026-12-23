use crate::util::now_iso;

use super::*;

#[tokio::test]
async fn undo_single_update_restores_status_ownership_page_and_shelves() {
    let (state, uid) = crate::test_support::test_state("undo_single").await;
    let db = &state.db;

    let mut tx = db.begin().await.unwrap();
    let bid = insert(
        &mut tx,
        &BookInput {
            title: "Undo Einzeltest".into(),
            page_count: Some(320),
            ..Default::default()
        }
        .normalized()
        .unwrap(),
        uid,
    )
    .await
    .unwrap();
    tx.commit().await.unwrap();

    let sh1 = crate::shelves::create_shelf(
        db,
        uid,
        crate::shelves::ShelfInput { name: "Alt".into(), color: None, is_pinned: None, ..Default::default() },
    )
    .await
    .unwrap();
    let sh2 = crate::shelves::create_shelf(
        db,
        uid,
        crate::shelves::ShelfInput { name: "Neu".into(), color: None, is_pinned: None, ..Default::default() },
    )
    .await
    .unwrap();
    crate::shelves::set_book_shelves(db, uid, &bid, &[sh1.id.clone()]).await.unwrap();

    // Initial state: reading on page 40, physical ownership
    save_reading(
        db,
        uid,
        &bid,
        ReadingInput {
            status: "reading".into(),
            ownership: Some("physical".into()),
            current_page: Some(40),
            ..Default::default()
        },
    )
    .await
    .unwrap();

    // Single update with undo group: change status -> read, ownership -> both, page -> 320
    let g1 = "grp-single-1";
    save_reading_with_undo(
        db,
        uid,
        &bid,
        ReadingInput {
            status: "read".into(),
            ownership: Some("both".into()),
            current_page: Some(320),
            ..Default::default()
        },
        g1,
    )
    .await
    .unwrap();

    let after_update = summary(db, uid, &bid).await.unwrap();
    assert_eq!(after_update.status, "read");
    assert_eq!(after_update.ownership, "both");
    assert_eq!(after_update.current_page, Some(320));

    // Undo last change -> restores reading, physical, page 40
    let rep = undo_last_change(db, uid, None).await.unwrap();
    assert_eq!(rep.group_id.as_deref(), Some(g1));
    assert_eq!(rep.restored_count, 1);
    assert!(rep.conflicts.is_empty());

    let restored = summary(db, uid, &bid).await.unwrap();
    assert_eq!(restored.status, "reading");
    assert_eq!(restored.ownership, "physical");
    assert_eq!(restored.current_page, Some(40));

    let remaining_logs: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM book_undo_log WHERE group_id = ?")
        .bind(g1)
        .fetch_one(db)
        .await
        .unwrap();
    assert_eq!(remaining_logs, 0);

    // Shelf update + undo
    let g2 = "grp-single-shelves";
    let old_shelves = get_user_book_shelf_ids(db, uid, &bid).await.unwrap();
    let new_shelves = crate::shelves::set_book_shelves(db, uid, &bid, &[sh2.id.clone()]).await.unwrap();
    record_shelves_undo(db, uid, g2, &bid, &old_shelves, &new_shelves, &now_iso()).await.unwrap();
    assert_eq!(summary(db, uid, &bid).await.unwrap().shelf_ids, vec![sh2.id.clone()]);

    let rep2 = undo_last_change(db, uid, Some(g2.into())).await.unwrap();
    assert_eq!(rep2.restored_count, 1);
    assert_eq!(summary(db, uid, &bid).await.unwrap().shelf_ids, vec![sh1.id.clone()]);

    let _ = std::fs::remove_dir_all(&state.config.data_dir);
}

#[tokio::test]
async fn undo_bulk_action_restores_individual_values_and_deletes_applied_logs() {
    let (state, uid) = crate::test_support::test_state("undo_bulk").await;
    let db = &state.db;

    let mut tx = db.begin().await.unwrap();
    let b1 = insert(
        &mut tx,
        &BookInput { title: "Bulk Eins".into(), page_count: Some(200), ..Default::default() }
            .normalized()
            .unwrap(),
        uid,
    )
    .await
    .unwrap();
    let b2 = insert(
        &mut tx,
        &BookInput { title: "Bulk Zwei".into(), page_count: Some(400), ..Default::default() }
            .normalized()
            .unwrap(),
        uid,
    )
    .await
    .unwrap();
    tx.commit().await.unwrap();

    // b1 stays unread (no row); b2 is reading on page 85.
    save_reading(
        db,
        uid,
        &b2,
        ReadingInput {
            status: "reading".into(),
            current_page: Some(85),
            ..Default::default()
        },
    )
    .await
    .unwrap();

    // Bulk status -> read under shared group_id
    let bulk_gid = "grp-bulk-status";
    save_reading_with_undo(
        db,
        uid,
        &b1,
        ReadingInput { status: "read".into(), ..Default::default() },
        bulk_gid,
    )
    .await
    .unwrap();
    save_reading_with_undo(
        db,
        uid,
        &b2,
        ReadingInput { status: "read".into(), current_page: Some(85), ..Default::default() },
        bulk_gid,
    )
    .await
    .unwrap();

    assert_eq!(summary(db, uid, &b1).await.unwrap().status, "read");
    assert_eq!(summary(db, uid, &b2).await.unwrap().status, "read");

    let rep = undo_last_change(db, uid, None).await.unwrap();
    assert_eq!(rep.group_id.as_deref(), Some(bulk_gid));
    assert_eq!(rep.restored_count, 2);
    assert!(rep.conflicts.is_empty());

    let s1 = summary(db, uid, &b1).await.unwrap();
    let s2 = summary(db, uid, &b2).await.unwrap();
    assert_eq!(s1.status, "unread");
    assert_eq!(s1.current_page, None);
    assert_eq!(s2.status, "reading");
    assert_eq!(s2.current_page, Some(85));

    let remaining: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM book_undo_log WHERE user_id = ?")
        .bind(uid)
        .fetch_one(db)
        .await
        .unwrap();
    assert_eq!(remaining, 0);

    let _ = std::fs::remove_dir_all(&state.config.data_dir);
}

#[tokio::test]
async fn undo_detects_conflict_on_newer_device_state_and_does_not_overwrite() {
    let (state, uid) = crate::test_support::test_state("undo_conflict").await;
    let db = &state.db;

    let mut tx = db.begin().await.unwrap();
    let b_clean = insert(
        &mut tx,
        &BookInput { title: "Ohne Konflikt".into(), ..Default::default() }.normalized().unwrap(),
        uid,
    )
    .await
    .unwrap();
    let b_rs_conflict = insert(
        &mut tx,
        &BookInput { title: "Neuerer Lesestand".into(), page_count: Some(300), ..Default::default() }
            .normalized()
            .unwrap(),
        uid,
    )
    .await
    .unwrap();
    let b_ko_conflict = insert(
        &mut tx,
        &BookInput { title: "Neuerer KOReader".into(), page_count: Some(300), ..Default::default() }
            .normalized()
            .unwrap(),
        uid,
    )
    .await
    .unwrap();
    tx.commit().await.unwrap();

    let gid = "grp-conflict-mix";
    for bid in [&b_clean, &b_rs_conflict, &b_ko_conflict] {
        set_ownership_with_undo(db, uid, bid, "physical", gid).await.unwrap();
    }

    // Simulate newer reading_states.updated_at on b_rs_conflict (e.g. another device)
    sqlx::query(
        "UPDATE reading_states SET ownership = 'both', updated_at = '2099-01-01T00:00:00Z'
         WHERE user_id = ? AND book_id = ?",
    )
    .bind(uid)
    .bind(&b_rs_conflict)
    .execute(db)
    .await
    .unwrap();

    // Simulate newer koreader_sync_history entry on b_ko_conflict
    let future_ts = chrono::Utc::now().timestamp() + 3600;
    sqlx::query(
        "INSERT INTO koreader_sync_history
            (id, user_id, document, book_id, percentage, page_estimate, device, timestamp, created_at)
         VALUES ('kh_future', ?, 'doc_hash_1', ?, 0.65, 195, 'Kobo Clara', ?, '2099-01-01T00:00:00Z')",
    )
    .bind(uid)
    .bind(&b_ko_conflict)
    .bind(future_ts)
    .execute(db)
    .await
    .unwrap();

    let rep = undo_last_change(db, uid, Some(gid.into())).await.unwrap();
    assert_eq!(rep.restored_count, 1);
    assert_eq!(rep.restored_book_ids, vec![b_clean.clone()]);
    assert_eq!(rep.conflicts.len(), 2);
    assert!(rep.conflicts.iter().any(|c| c.book_id == b_rs_conflict));
    assert!(rep
        .conflicts
        .iter()
        .any(|c| c.book_id == b_ko_conflict && c.last_device.as_deref() == Some("Kobo Clara")));

    // Clean book was restored and its undo log deleted; conflicted books were NOT overwritten.
    assert_eq!(summary(db, uid, &b_clean).await.unwrap().ownership, "none");
    assert_eq!(summary(db, uid, &b_rs_conflict).await.unwrap().ownership, "both");
    assert_eq!(summary(db, uid, &b_ko_conflict).await.unwrap().ownership, "physical");

    let clean_logs: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM book_undo_log WHERE group_id = ? AND book_id = ?",
    )
    .bind(gid)
    .bind(&b_clean)
    .fetch_one(db)
    .await
    .unwrap();
    assert_eq!(clean_logs, 0);

    let conflict_logs: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM book_undo_log WHERE group_id = ?",
    )
    .bind(gid)
    .fetch_one(db)
    .await
    .unwrap();
    assert_eq!(conflict_logs, 2);

    let _ = std::fs::remove_dir_all(&state.config.data_dir);
}

#[tokio::test]
async fn page_entry_counts_as_activity_status_clears_priority_and_undo_restores_both() {
    let (state, uid) = crate::test_support::test_state("page_activity").await;
    let db = &state.db;
    let mut tx = db.begin().await.unwrap();
    let bid = insert(
        &mut tx,
        &BookInput { title: "Papierbuch".into(), page_count: Some(300), ..Default::default() }.normalized().unwrap(),
        uid,
    )
    .await
    .unwrap();
    tx.commit().await.unwrap();

    let input = |status: &str, page: Option<i64>, rank: Option<i64>| ReadingInput {
        status: status.into(),
        current_page: page,
        wishlist_rank: Some(rank),
        ..Default::default()
    };
    let today_pages = || async {
        crate::activity::get_summary(db, uid, 30, None).await.unwrap().today_pages
    };
    save_reading(db, uid, &bid, input("unread", None, Some(8))).await.unwrap();

    // Das Formular schickt die alte Priorität mit: Der Statuswechsel leert sie trotzdem.
    let s = save_reading_with_activity(db, uid, &bid, input("reading", None, Some(8)), "g1").await.unwrap();
    assert_eq!(s.wishlist_rank, None);
    undo_last_change(db, uid, Some("g1".into())).await.unwrap();
    assert_eq!(summary(db, uid, &bid).await.unwrap().wishlist_rank, Some(8));
    save_reading_with_activity(db, uid, &bid, input("reading", None, Some(8)), "g2").await.unwrap();

    save_reading_with_activity(db, uid, &bid, input("reading", Some(40), None), "g3").await.unwrap();
    assert_eq!(today_pages().await, 40);
    save_reading_with_activity(db, uid, &bid, input("reading", Some(62), None), "g4").await.unwrap();
    assert_eq!(today_pages().await, 62);
    undo_last_change(db, uid, Some("g4".into())).await.unwrap();
    assert_eq!(today_pages().await, 40);
    save_reading_with_activity(db, uid, &bid, input("reading", Some(35), None), "g5").await.unwrap();
    assert_eq!(today_pages().await, 35);
    let rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM reading_logs").fetch_one(db).await.unwrap();
    assert_eq!(rows, 1);

    // Beendet: neu gesetzte Priorität bleibt; ein Wechsel an der Buchseite vorbei leert sie per Trigger.
    let s = save_reading_with_activity(db, uid, &bid, input("read", Some(300), Some(5)), "g6").await.unwrap();
    assert_eq!(s.wishlist_rank, Some(5));
    assert_eq!(today_pages().await, 300);
    start_reread(db, uid, &bid).await.unwrap();
    assert_eq!(summary(db, uid, &bid).await.unwrap().wishlist_rank, None);

    let _ = std::fs::remove_dir_all(&state.config.data_dir);
}

#[tokio::test]
async fn migration_backfills_recent_page_entries() {
    let (state, uid) = crate::test_support::test_state("page_backfill").await;
    let db = &state.db;
    let mut tx = db.begin().await.unwrap();
    let bid = insert(&mut tx, &BookInput { title: "Verlauf".into(), ..Default::default() }.normalized().unwrap(), uid)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    save_reading(db, uid, &bid, ReadingInput { status: "reading".into(), ..Default::default() }).await.unwrap();
    for (group, days, old, new) in [("a", 1, None, "30"), ("b", 0, Some("30"), "45"), ("c", 0, Some("45"), "50")] {
        let at = (chrono::Utc::now() - chrono::Duration::days(days)).format("%Y-%m-%dT%H:%M:%SZ").to_string();
        record_undo_entry(db, uid, group, &bid, "current_page", old, Some(new), &at).await.unwrap();
    }
    let sql = include_str!("../../../migrations/0051_page_activity_and_priority.sql");
    let insert_sql = &sql[sql.find("INSERT INTO reading_logs").unwrap()..];
    sqlx::query(insert_sql).execute(db).await.unwrap();
    let pages: Vec<i64> = sqlx::query_scalar("SELECT pages_read FROM reading_logs ORDER BY log_date")
        .fetch_all(db)
        .await
        .unwrap();
    assert_eq!(pages, vec![30, 20]);
    let _ = std::fs::remove_dir_all(&state.config.data_dir);
}

#[tokio::test]
async fn page_endpoint_input_keeps_notes_and_books_to_the_given_day() {
    let (state, uid) = crate::test_support::test_state("page_input").await;
    let db = &state.db;
    let mut tx = db.begin().await.unwrap();
    let bid = insert(
        &mut tx,
        &BookInput { title: "Papier".into(), page_count: Some(300), ..Default::default() }.normalized().unwrap(),
        uid,
    )
    .await
    .unwrap();
    tx.commit().await.unwrap();
    let day = |n: i64| (chrono::Local::now().date_naive() - chrono::Duration::days(n)).format("%Y-%m-%d").to_string();
    let base = ReadingInput {
        status: "reading".into(),
        current_page: Some(40),
        rating: Some(8),
        notes: Some("Notiz".into()),
        started_at: Some(day(5)),
        ..Default::default()
    };
    save_reading(db, uid, &bid, base).await.unwrap();

    let input = page_input(db, uid, &bid, 62, Some(day(1))).await.unwrap();
    let s = save_reading_with_activity(db, uid, &bid, input, "p1").await.unwrap();
    assert_eq!((s.current_page, s.rating, s.notes.as_deref()), (Some(62), Some(8), Some("Notiz")));
    assert_eq!(s.started_at, Some(day(5)));
    let logs = crate::activity::logs_of_day(db, uid, &day(1)).await.unwrap();
    assert_eq!(logs.len(), 1);
    assert_eq!(logs[0].pages_read, 22);
    assert!(crate::activity::logs_of_day(db, uid, &day(0)).await.unwrap().is_empty());

    // Korrigieren: fremde Nutzer nicht, Zukunft nicht, der Seitenstand bleibt.
    let edit = |date: String, pages: i64| crate::activity::LogEdit { book_id: Some(bid.clone()), log_date: date, pages_read: pages, minutes_read: 0 };
    let id = logs[0].id.clone();
    assert!(crate::activity::update_log(db, uid + 99, &id, crate::activity::LogEdit { book_id: None, ..edit(day(1), 5) }).await.is_err());
    assert!(crate::activity::update_log(db, uid, &id, edit(day(-1), 5)).await.is_err());
    let e = crate::activity::update_log(db, uid, &id, edit(day(2), 30)).await.unwrap();
    assert_eq!((e.log_date, e.pages_read), (day(2), 30));
    assert_eq!(summary(db, uid, &bid).await.unwrap().current_page, Some(62));

    // Letzte Seite beendet das Buch, ungültige Seiten werden abgelehnt.
    assert!(page_input(db, uid, &bid, 301, None).await.is_err());
    let input = page_input(db, uid, &bid, 300, None).await.unwrap();
    let s = save_reading_with_activity(db, uid, &bid, input, "p2").await.unwrap();
    assert_eq!((s.status.as_str(), s.finished_at), ("read", Some(day(0))));
    assert_eq!(crate::activity::logs_of_day(db, uid, &day(0)).await.unwrap()[0].pages_read, 238);
    let _ = std::fs::remove_dir_all(&state.config.data_dir);
}

#[tokio::test]
async fn typo_and_jump_back_do_not_inflate_pages_and_undo_is_exact() {
    let (state, uid) = crate::test_support::test_state("page_debt").await;
    let db = &state.db;
    let mut tx = db.begin().await.unwrap();
    let bid = insert(
        &mut tx,
        &BookInput { title: "Tippfehler".into(), page_count: Some(300), ..Default::default() }.normalized().unwrap(),
        uid,
    )
    .await
    .unwrap();
    tx.commit().await.unwrap();
    let at = |page: i64| ReadingInput { status: "reading".into(), current_page: Some(page), ..Default::default() };
    let pages = || async {
        let logs = crate::activity::logs_of_day(db, uid, &crate::util::today()).await.unwrap();
        logs.iter().map(|l| l.pages_read).sum::<i64>()
    };
    save_reading(db, uid, &bid, at(40)).await.unwrap();

    save_reading_with_activity(db, uid, &bid, at(6), "d1").await.unwrap();
    assert_eq!(pages().await, 0);
    save_reading_with_activity(db, uid, &bid, at(62), "d2").await.unwrap();
    assert_eq!(pages().await, 22);
    undo_last_change(db, uid, Some("d2".into())).await.unwrap();
    assert_eq!(pages().await, 0);
    save_reading_with_activity(db, uid, &bid, at(62), "d3").await.unwrap();
    assert_eq!(pages().await, 22);

    let mut conn = db.acquire().await.unwrap();
    assert_eq!(crate::activity::device_pages(&mut conn, uid, &bid, -60).await.unwrap(), 0);
    assert_eq!(crate::activity::device_pages(&mut conn, uid, &bid, 60).await.unwrap(), 0);
    assert_eq!(crate::activity::device_pages(&mut conn, uid, &bid, 5).await.unwrap(), 5);
    drop(conn);
    let _ = std::fs::remove_dir_all(&state.config.data_dir);
}

#[tokio::test]
async fn partial_and_stale_updates_keep_stored_values() {
    use serde_json::json;
    let (state, uid) = crate::test_support::test_state("merge_input").await;
    let db = &state.db;
    let mut tx = db.begin().await.unwrap();
    let bid = insert(&mut tx, &BookInput { title: "Stand".into(), page_count: Some(300), ..Default::default() }.normalized().unwrap(), uid)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    let put = |raw: serde_json::Value| {
        let bid = bid.clone();
        async move {
            let input = merge_reading_input(db, uid, &bid, raw).await.unwrap();
            save_reading(db, uid, &bid, input).await.unwrap()
        }
    };
    put(json!({ "status": "reading", "current_page": 180, "rating": 7, "notes": "Notiz" })).await;

    // Schnellaktionen schicken nur einen Teil der Felder.
    let s = put(json!({ "status": "reading", "started_at": "2024-01-02" })).await;
    assert_eq!((s.current_page, s.rating, s.notes.as_deref()), (Some(180), Some(7), Some("Notiz")));

    // Alter Tab: Nur die Bewertung wurde geändert, die Seite stammt noch von gestern.
    let base = json!({ "status": "reading", "current_page": 30, "rating": 7, "notes": null });
    let s = put(json!({ "status": "reading", "current_page": 30, "rating": 9, "notes": "", "base": base })).await;
    assert_eq!((s.current_page, s.rating, s.notes.as_deref()), (Some(180), Some(9), Some("Notiz")));

    // Bewusst geleert bleibt geleert.
    let base = json!({ "rating": 9, "notes": "Notiz" });
    let s = put(json!({ "rating": null, "notes": "", "base": base })).await;
    assert_eq!((s.status.as_str(), s.rating, s.notes), ("reading", None, None));
    let _ = std::fs::remove_dir_all(&state.config.data_dir);
}

#[tokio::test]
async fn concurrent_page_updates_wait_instead_of_failing() {
    let (state, uid) = crate::test_support::test_state("busy").await;
    let mut tasks = Vec::new();
    for i in 0..8 {
        let db = state.db.clone();
        let mut tx = db.begin().await.unwrap();
        let bid = insert(&mut tx, &BookInput { title: format!("P{i}"), page_count: Some(300), ..Default::default() }.normalized().unwrap(), uid)
            .await
            .unwrap();
        tx.commit().await.unwrap();
        tasks.push(tokio::spawn(async move {
            for n in 1..=10 {
                let input = ReadingInput { status: "reading".into(), current_page: Some(n * 3), ..Default::default() };
                save_reading_with_activity(&db, uid, &bid, input, &format!("b{i}-{n}")).await.unwrap();
            }
        }));
    }
    for t in tasks {
        t.await.unwrap();
    }
    let _ = std::fs::remove_dir_all(&state.config.data_dir);
}
