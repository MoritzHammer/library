use super::*;

use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};

use std::str::FromStr;

#[tokio::test]
async fn reader_progress_saves_and_detects_newer_device_progress() {
    let (db, uid, book) = progress_fixture().await;

    // Erster Stand ohne Vorgeschichte.
    let out = save_reader_progress_checked(&db, uid, &book, 2, 10, Some("2026-12-11T08:00:00.123Z"), false)
        .await
        .unwrap();
    assert!(matches!(out, ReaderProgressOutcome::Saved(ref s) if s.current_chapter == Some(2)));

    // Anderes Gerät (z. B. KOReader) ist später weiter.
    sqlx::query("UPDATE reading_states SET current_chapter = 5, updated_at = '2030-01-01T00:00:00Z' WHERE user_id = ? AND book_id = ?")
        .bind(uid)
        .bind(&book)
        .execute(&db)
        .await
        .unwrap();

    // Veraltetes Offline-Update überschreibt nicht unbemerkt.
    let out = save_reader_progress_checked(&db, uid, &book, 3, 10, Some("2026-12-11T09:00:00Z"), false)
        .await
        .unwrap();
    assert!(matches!(out, ReaderProgressOutcome::Conflict(ref s) if s.current_chapter == Some(5)));
    assert_eq!(chapter_of(&db, uid, &book).await, Some(5));

    // Gleiches Kapitel ist kein Konflikt.
    let out = save_reader_progress_checked(&db, uid, &book, 5, 10, Some("2026-12-11T09:00:00Z"), false)
        .await
        .unwrap();
    assert!(matches!(out, ReaderProgressOutcome::Saved(_)));

    // Bewusst überschreiben.
    sqlx::query("UPDATE reading_states SET updated_at = '2030-01-01T00:00:00Z' WHERE user_id = ? AND book_id = ?")
        .bind(uid)
        .bind(&book)
        .execute(&db)
        .await
        .unwrap();
    let out = save_reader_progress_checked(&db, uid, &book, 3, 10, Some("2026-12-11T09:00:00Z"), true)
        .await
        .unwrap();
    assert!(matches!(out, ReaderProgressOutcome::Saved(ref s) if s.current_chapter == Some(3)));
    assert_eq!(chapter_of(&db, uid, &book).await, Some(3));

    // Neuerer Client-Stand und fehlender Zeitstempel speichern normal.
    let out = save_reader_progress_checked(&db, uid, &book, 4, 10, Some("2099-01-01T00:00:00Z"), false)
        .await
        .unwrap();
    assert!(matches!(out, ReaderProgressOutcome::Saved(_)));
    let out = save_reader_progress_checked(&db, uid, &book, 6, 10, None, false).await.unwrap();
    assert!(matches!(out, ReaderProgressOutcome::Saved(ref s) if s.current_chapter == Some(6)));
}

#[tokio::test]
async fn reader_counts_pages_only_when_turning_chapters() {
    let (db, uid, book) = progress_fixture().await;
    sqlx::query("UPDATE books SET page_count = 100 WHERE id = ?").bind(&book).execute(&db).await.unwrap();
    let steps = [(2, 0), (3, 10), (4, 20), (3, 10), (4, 20), (9, 20), (4, 20), (5, 30)];
    for (chapter, expected) in steps {
        save_reader_progress(&db, uid, &book, chapter, 10).await.unwrap();
        let pages: i64 = sqlx::query_scalar("SELECT COALESCE(SUM(pages_read), 0) FROM reading_logs").fetch_one(&db).await.unwrap();
        assert_eq!(pages, expected, "Kapitel {chapter}");
    }
}

#[test]
fn compose_pins_the_current_version() {
    let compose = include_str!("../../../docker-compose.yml");
    assert!(compose.contains(concat!("${LIBRARY_VERSION:-", env!("CARGO_PKG_VERSION"), "}")));
}

#[test]
fn server_is_newer_handles_formats() {
    assert!(server_is_newer("2026-12-11T08:00:01Z", "2026-12-11T08:00:00.999Z"));
    assert!(!server_is_newer("2026-12-11T08:00:00Z", "2026-12-11T08:00:00.500Z"));
    assert!(!server_is_newer("kaputt", "2026-12-11T08:00:00Z"));
}

#[tokio::test]
async fn kindle_shelf_marks_books_digital() {
    let opts = SqliteConnectOptions::from_str("sqlite::memory:").unwrap();
    let db = SqlitePoolOptions::new().connect_with(opts).await.unwrap();
    sqlx::migrate!("./migrations").run(&db).await.unwrap();

    let uid: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES ('moritz') RETURNING id")
        .fetch_one(&db)
        .await
        .unwrap();

    let mut tx = db.begin().await.unwrap();
    let b1 = insert(
        &mut tx,
        &BookInput { title: "Nur Kindle".into(), ..Default::default() }.normalized().unwrap(),
        uid,
    )
    .await
    .unwrap();
    let b2 = insert(
        &mut tx,
        &BookInput { title: "Physisch und Kindle".into(), ..Default::default() }.normalized().unwrap(),
        uid,
    )
    .await
    .unwrap();
    tx.commit().await.unwrap();

    set_ownership(&db, uid, &b2, "physical").await.unwrap();

    crate::shelves::ensure_and_attach(&db, uid, &b1, "Kindle", "blue").await.unwrap();
    crate::shelves::ensure_and_attach(&db, uid, &b2, "Kindle", "blue").await.unwrap();

    let s1 = summary(&db, uid, &b1).await.unwrap();
    let s2 = summary(&db, uid, &b2).await.unwrap();
    assert_eq!(s1.ownership, "digital");
    assert_eq!(s2.ownership, "both");
}

#[tokio::test]
async fn up_next_removed_on_reading_and_files_auto_digital() {
    use sqlx::sqlite::SqlitePoolOptions;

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

    let mut tx = db.begin().await.unwrap();
    let b_upnext = insert(
        &mut tx,
        &BookInput { title: "Nächstes Buch".into(), ..Default::default() }.normalized().unwrap(),
        uid,
    )
    .await
    .unwrap();
    let b_file_only = insert(
        &mut tx,
        &BookInput { title: "Nur E-Book Datei".into(), ..Default::default() }.normalized().unwrap(),
        uid,
    )
    .await
    .unwrap();
    let b_file_phys = insert(
        &mut tx,
        &BookInput { title: "Datei und Physisch".into(), ..Default::default() }.normalized().unwrap(),
        uid,
    )
    .await
    .unwrap();
    tx.commit().await.unwrap();

    // Put b_upnext on "Als Nächstes", then start reading -> must be removed automatically.
    crate::shelves::ensure_and_attach(&db, uid, &b_upnext, "Als Nächstes", "red").await.unwrap();
    let up_id: String = sqlx::query_scalar(
        "SELECT id FROM shelves WHERE user_id = ? AND name = 'Als Nächstes'",
    )
    .bind(uid)
    .fetch_one(&db)
    .await
    .unwrap();
    assert!(detail(&db, uid, &b_upnext).await.unwrap().summary.shelf_ids.contains(&up_id));

    save_reading(
        &db,
        uid,
        &b_upnext,
        ReadingInput {
            status: "reading".into(),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    assert!(!detail(&db, uid, &b_upnext).await.unwrap().summary.shelf_ids.contains(&up_id));

    // Attach files to b_file_only and b_file_phys; put b_file_phys on "Physisch" shelf.
    sqlx::query(
        "INSERT INTO book_files (id, book_id, format, file_path, original_name, file_size, sha256)
         VALUES ('bf1', ?, 'epub', 'files/bf1.epub', 'a.epub', 100, 'hash1'),
                ('bf2', ?, 'epub', 'files/bf2.epub', 'b.epub', 100, 'hash2')",
    )
    .bind(&b_file_only)
    .bind(&b_file_phys)
    .execute(&db)
    .await
    .unwrap();
    crate::shelves::ensure_and_attach(&db, uid, &b_file_phys, "Physisch", "ink").await.unwrap();

    sync_kindle_digital_ownership(&db).await.unwrap();

    let own_only: String = sqlx::query_scalar(
        "SELECT ownership FROM reading_states WHERE user_id = ? AND book_id = ?",
    )
    .bind(uid)
    .bind(&b_file_only)
    .fetch_one(&db)
    .await
    .unwrap();
    let own_phys: String = sqlx::query_scalar(
        "SELECT ownership FROM reading_states WHERE user_id = ? AND book_id = ?",
    )
    .bind(uid)
    .bind(&b_file_phys)
    .fetch_one(&db)
    .await
    .unwrap();
    assert_eq!(own_only, "digital");
    assert_eq!(own_phys, "both");
}

#[tokio::test]
async fn reading_plan_set_pause_resume_remove_and_user_isolation() {
    let (state, u1) = crate::test_support::test_state("reading_plan").await;
    let db = &state.db;
    let u2: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES ('anna') RETURNING id")
        .fetch_one(db)
        .await
        .unwrap();

    let mut tx = db.begin().await.unwrap();
    let bid = insert(
        &mut tx,
        &BookInput {
            title: "Leseplan Buch".into(),
            page_count: Some(300),
            ..Default::default()
        }
        .normalized()
        .unwrap(),
        u1,
    )
    .await
    .unwrap();
    tx.commit().await.unwrap();

    // Standard: kein Leseplan gesetzt
    let initial = summary(db, u1, &bid).await.unwrap();
    assert_eq!(initial.plan_target_date, None);
    assert!(!initial.plan_paused);

    // 1. Plan setzen
    let st = set_reading_plan(
        db,
        u1,
        &bid,
        ReadingPlanInput {
            target_date: Some(Some("2026-12-31".into())),
            paused: None,
        },
    )
    .await
    .unwrap();
    assert_eq!(st.plan_target_date.as_deref(), Some("2026-12-31"));
    assert!(!st.plan_paused);

    let s1 = summary(db, u1, &bid).await.unwrap();
    assert_eq!(s1.plan_target_date.as_deref(), Some("2026-12-31"));
    assert!(!s1.plan_paused);

    // 2. Plan pausieren (Zieldatum bleibt erhalten)
    let pause_input: ReadingPlanInput = serde_json::from_str(r#"{"paused": true}"#).unwrap();
    let paused = set_reading_plan(db, u1, &bid, pause_input).await.unwrap();
    assert_eq!(paused.plan_target_date.as_deref(), Some("2026-12-31"));
    assert!(paused.plan_paused);

    let d1 = detail(db, u1, &bid).await.unwrap();
    assert_eq!(d1.summary.plan_target_date.as_deref(), Some("2026-12-31"));
    assert!(d1.summary.plan_paused);

    // 3. Plan fortsetzen und Zieldatum verschieben
    let resumed = set_reading_plan(
        db,
        u1,
        &bid,
        ReadingPlanInput {
            target_date: Some(Some("2027-01-15".into())),
            paused: Some(false),
        },
    )
    .await
    .unwrap();
    assert_eq!(resumed.plan_target_date.as_deref(), Some("2027-01-15"));
    assert!(!resumed.plan_paused);

    // Lesestatus-Update behält bestehenden Leseplan bei
    let after_reading = save_reading(
        db,
        u1,
        &bid,
        ReadingInput {
            status: "reading".into(),
            current_page: Some(60),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    assert_eq!(after_reading.plan_target_date.as_deref(), Some("2027-01-15"));
    assert!(!after_reading.plan_paused);

    // Zweiter Nutzer (geteiltes Buch) hat eigenen Leseplan ohne u1 zu überschreiben
    sqlx::query("UPDATE books SET shared = 1 WHERE id = ?")
        .bind(&bid)
        .execute(db)
        .await
        .unwrap();
    let u2_plan = set_reading_plan(
        db,
        u2,
        &bid,
        ReadingPlanInput {
            target_date: Some(Some("2027-03-01".into())),
            paused: Some(true),
        },
    )
    .await
    .unwrap();
    assert_eq!(u2_plan.plan_target_date.as_deref(), Some("2027-03-01"));
    assert!(u2_plan.plan_paused);
    let u1_check = summary(db, u1, &bid).await.unwrap();
    assert_eq!(u1_check.plan_target_date.as_deref(), Some("2027-01-15"));
    assert!(!u1_check.plan_paused);

    // Ungültiges Datum wird abgelehnt
    let bad = set_reading_plan(
        db,
        u1,
        &bid,
        ReadingPlanInput {
            target_date: Some(Some("31.12.2026".into())),
            paused: None,
        },
    )
    .await;
    assert!(bad.is_err());

    // 4. Plan entfernen (auch wenn zuvor pausiert)
    let _ = set_reading_plan(
        db,
        u1,
        &bid,
        ReadingPlanInput {
            target_date: None,
            paused: Some(true),
        },
    )
    .await
    .unwrap();
    let remove_input: ReadingPlanInput = serde_json::from_str(r#"{"target_date": null}"#).unwrap();
    let removed = set_reading_plan(db, u1, &bid, remove_input).await.unwrap();
    assert_eq!(removed.plan_target_date, None);
    assert!(!removed.plan_paused);

    let s_final = summary(db, u1, &bid).await.unwrap();
    assert_eq!(s_final.plan_target_date, None);
    assert!(!s_final.plan_paused);

    let _ = std::fs::remove_dir_all(&state.config.data_dir);
}
