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
