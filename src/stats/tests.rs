use super::*;
use sqlx::sqlite::SqlitePoolOptions;

fn pace(ppm: f64, estimated: bool) -> ReadingPace {
    ReadingPace { pages_per_minute: ppm, estimated, pages_per_day: 25.0 }
}

#[test]
fn pace_is_weighted_median_and_ignores_outliers() {
    // Normale Logs mit 1 Seite pro Minute, dazu ein Ausreißer nach oben und einer nach unten.
    let logs = [(10, 10), (20, 20), (30, 30), (12, 12), (1000, 1), (2, 600)];
    let (ppm, estimated) = pages_per_minute_from_logs(&logs);
    assert!((ppm - 1.0).abs() < 1e-9);
    assert!(!estimated);
}

#[test]
fn pace_uses_known_rate_when_data_is_sufficient() {
    let (ppm, estimated) = pages_per_minute_from_logs(&[(60, 30), (40, 20), (20, 10)]);
    assert!((ppm - 2.0).abs() < 1e-9);
    assert!(!estimated);
}

#[test]
fn pace_falls_back_to_default_with_too_little_data() {
    // Zwei Logs reichen nicht.
    assert_eq!(pages_per_minute_from_logs(&[(10, 5), (10, 5)]), (1.0, true));
    // Drei Logs, aber nur 30 Minuten insgesamt.
    assert_eq!(pages_per_minute_from_logs(&[(10, 10), (10, 10), (10, 10)]), (1.0, true));
}

#[test]
fn logs_without_pages_or_minutes_do_not_count() {
    assert_eq!(pages_per_minute_from_logs(&[(0, 30), (0, 30), (0, 30), (0, 30)]), (1.0, true));
}

#[test]
fn reading_time_for_book_in_progress() {
    let today = NaiveDate::from_ymd_opt(2026, 1, 1).unwrap();
    let t = book_reading_time(Some(300), Some(100), "reading", &pace(2.0, false), today).unwrap();
    assert_eq!(t.total_minutes, 150);
    assert_eq!(t.left_minutes, Some(100));
    // 200 Restseiten bei 25 Seiten pro Tag: 8 Tage.
    assert_eq!(t.finish_date.as_deref(), Some("2026-01-09"));
    assert!(!t.estimated);
}

#[test]
fn reading_time_for_unread_and_estimated_book() {
    let today = NaiveDate::from_ymd_opt(2026, 1, 1).unwrap();
    let t = book_reading_time(Some(90), None, "unread", &pace(1.0, true), today).unwrap();
    assert_eq!(t.total_minutes, 90);
    assert_eq!(t.left_minutes, Some(90));
    assert!(t.estimated);
}

#[test]
fn finished_book_has_total_but_no_remaining_time() {
    let today = NaiveDate::from_ymd_opt(2026, 1, 1).unwrap();
    for status in ["read", "abandoned"] {
        let t = book_reading_time(Some(300), Some(300), status, &pace(2.0, false), today).unwrap();
        assert_eq!(t.total_minutes, 150);
        assert_eq!(t.left_minutes, None);
        assert_eq!(t.finish_date, None);
    }
}

#[test]
fn no_estimate_without_page_count() {
    let today = NaiveDate::from_ymd_opt(2026, 1, 1).unwrap();
    assert!(book_reading_time(None, Some(10), "reading", &pace(1.0, true), today).is_none());
    assert!(book_reading_time(Some(0), None, "unread", &pace(1.0, true), today).is_none());
}

#[tokio::test]
async fn pace_is_cached_and_refreshed_after_invalidation() {
    let db = SqlitePoolOptions::new().max_connections(1).connect("sqlite::memory:").await.unwrap();
    sqlx::migrate!("./migrations").run(&db).await.unwrap();
    // Eigene, hohe Nutzer-ID: der Cache ist prozessweit und die Tests laufen parallel.
    let uid: i64 = 77_001;
    sqlx::query("INSERT INTO users (id, username) VALUES (?, 'pace-test')")
        .bind(uid)
        .execute(&db)
        .await
        .unwrap();
    let today = chrono::Local::now().date_naive().format("%Y-%m-%d").to_string();
    for (i, (pages, minutes)) in [(60, 30), (40, 20), (20, 10)].into_iter().enumerate() {
        sqlx::query(
            "INSERT INTO reading_logs (id, user_id, log_date, pages_read, minutes_read, source, created_at)
             VALUES (?, ?, ?, ?, ?, 'manual', '2026-01-01T00:00:00Z')",
        )
        .bind(format!("pace-{i}"))
        .bind(uid)
        .bind(&today)
        .bind(pages)
        .bind(minutes)
        .execute(&db)
        .await
        .unwrap();
    }
    invalidate_pace(uid);
    let first = reading_pace(&db, uid).await.unwrap();
    assert!((first.pages_per_minute - 2.0).abs() < 1e-9);

    // Ohne Invalidierung bleibt der Cache-Wert, auch wenn sich die Logs ändern.
    sqlx::query("DELETE FROM reading_logs WHERE user_id = ?").bind(uid).execute(&db).await.unwrap();
    assert_eq!(reading_pace(&db, uid).await.unwrap(), first);

    invalidate_pace(uid);
    let after = reading_pace(&db, uid).await.unwrap();
    assert!(after.estimated, "ohne Logs gilt der Standardwert");
    assert_eq!(after.pages_per_minute, 1.0);
}

#[tokio::test]
async fn computes_multi_goals_continents_and_reading_dna() {
    let db = SqlitePoolOptions::new()
        .max_connections(1)
        .connect("sqlite::memory:")
        .await
        .unwrap();
    sqlx::migrate!("./migrations").run(&db).await.unwrap();

    let uid: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES ('reader') RETURNING id")
        .fetch_one(&db)
        .await
        .unwrap();

    crate::shelves::save_goal(
        &db,
        uid,
        2026,
        crate::shelves::GoalInput {
            target_books: Some(12),
            target_pages: Some(5000),
            target_authors: Some(10),
            target_genres: Some(4),
            target_continents: Some(3),
            ..Default::default()
        },
    )
    .await
    .unwrap();

    sqlx::query("INSERT INTO genres (id, name) VALUES (1, 'Science-Fiction'), (2, 'Fantasy')")
        .execute(&db)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO books (id, title, authors, page_count, published_date, created_at, updated_at)
         VALUES
         ('b1', 'Dune', '[\"Frank Herbert\"]', 720, '1965', '2026-01-01', '2026-01-01'),
         ('b2', 'Der letzte Wunsch', '[\"Andrzej Sapkowski\"]', 380, '1993', '2026-02-01', '2026-02-01')",
    )
    .execute(&db)
    .await
    .unwrap();
    sqlx::query("INSERT INTO book_genres (book_id, genre_id) VALUES ('b1', 1), ('b2', 2)")
        .execute(&db)
        .await
        .unwrap();
    sqlx::query("UPDATE books SET added_by = ?")
        .bind(uid)
        .execute(&db)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO reading_states (user_id, book_id, status, rating, started_at, finished_at, updated_at)
         VALUES
         (?, 'b1', 'read', 10, '2026-01-02', '2026-01-12', '2026-01-12'),
         (?, 'b2', 'read', 8, '2026-02-01', '2026-02-05', '2026-02-05')",
    )
    .bind(uid)
    .bind(uid)
    .execute(&db)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO author_geo (author_key, author_name, country, continent, updated_at)
         VALUES
         ('frank herbert', 'Frank Herbert', 'USA', 'Nordamerika', '2026-01-01'),
         ('andrzej sapkowski', 'Andrzej Sapkowski', 'Polen', 'Europa', '2026-01-01')",
    )
    .execute(&db)
    .await
    .unwrap();

    let res = compute(&db, uid, Some(2026), PageMode::Finished).await.unwrap();
    assert_eq!(res.totals.distinct_authors_read, 2);
    assert_eq!(res.totals.distinct_genres_read, 2);
    assert_eq!(res.totals.distinct_continents_read, 2);
    assert_eq!(res.continents.len(), 2);
    assert_eq!(res.goal.as_ref().unwrap().target_continents, Some(3));
    assert_eq!(res.goal_progress.high_rated_read, 1);
    assert_eq!(res.reading_dna.archetype, "Epos-Verschlinger");
    assert_eq!(res.reading_dna.top_genres.len(), 2);
    assert_eq!(res.reading_dna.length_buckets[3].count, 1); // Dune 720p -> Epos
    assert_eq!(res.reading_dna.length_buckets[1].count, 1); // 380p -> Mittel
}

#[test]
fn goal_progress_counts_only_finishes_in_goal_year() {
    let rows = [
        ("read", Some("2025-12-31"), Some(300)),
        ("read", Some("2026-01-01"), Some(200)),
        ("read", Some("2026-06-15"), None),
        ("read", None, Some(150)),
        ("reading", Some("2026-03-01"), Some(400)),
        ("read", Some("kein datum"), Some(100)),
    ];
    let p2026 = goal_progress_for(rows.iter().copied(), 2026);
    assert_eq!(
        p2026,
        GoalProgress { year: 2026, books_read: 2, pages_read: 200, ..GoalProgress::default() }
    );
    let p2025 = goal_progress_for(rows.iter().copied(), 2025);
    assert_eq!(
        p2025,
        GoalProgress { year: 2025, books_read: 1, pages_read: 300, ..GoalProgress::default() }
    );
    let empty = goal_progress_for(rows.iter().copied(), 2024);
    assert_eq!(
        empty,
        GoalProgress { year: 2024, books_read: 0, pages_read: 0, ..GoalProgress::default() }
    );
}

#[tokio::test]
async fn goal_progress_matches_selected_year_and_ignores_total() {
    let db = SqlitePoolOptions::new()
        .max_connections(1)
        .connect("sqlite::memory:")
        .await
        .unwrap();
    sqlx::migrate!("./migrations").run(&db).await.unwrap();
    let uid: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES ('reader') RETURNING id")
        .fetch_one(&db)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO books (id, title, authors, page_count, created_at, updated_at)
         VALUES
         ('a', 'A', '[\"X\"]', 100, '2025-01-01', '2025-01-01'),
         ('b', 'B', '[\"X\"]', 200, '2025-01-01', '2025-01-01'),
         ('c', 'C', '[\"Y\"]', 300, '2026-01-01', '2026-01-01')",
    )
    .execute(&db)
    .await
    .unwrap();
    sqlx::query("UPDATE books SET added_by = ?")
        .bind(uid)
        .execute(&db)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO reading_states (user_id, book_id, status, started_at, finished_at, updated_at)
         VALUES
         (?, 'a', 'read', '2025-02-01', '2025-02-10', '2025-02-10'),
         (?, 'b', 'read', '2025-05-01', '2025-05-10', '2025-05-10'),
         (?, 'c', 'read', '2026-03-01', '2026-03-10', '2026-03-10')",
    )
    .bind(uid)
    .bind(uid)
    .bind(uid)
    .execute(&db)
    .await
    .unwrap();

    // Ohne gespeichertes Ziel: Fortschritt trotzdem jahresbezogen.
    let res = compute(&db, uid, Some(2026), PageMode::Finished).await.unwrap();
    assert!(res.goal.is_none());
    assert_eq!(res.totals.read_books, 3);
    assert_eq!(
        res.goal_progress,
        GoalProgress { year: 2026, books_read: 1, pages_read: 300, max_streak: 10, ..GoalProgress::default() }
    );
    assert_eq!(res.goal_progress.books_read, res.totals.period_books_read);

    let res = compute(&db, uid, Some(2025), PageMode::Finished).await.unwrap();
    assert_eq!(
        res.goal_progress,
        GoalProgress { year: 2025, books_read: 2, pages_read: 300, max_streak: 10, ..GoalProgress::default() }
    );

    // Jahr ohne Abschlüsse.
    let res = compute(&db, uid, Some(2024), PageMode::Finished).await.unwrap();
    assert_eq!(res.goal_progress.books_read, 0);
    assert_eq!(res.totals.read_books, 3);
}

#[tokio::test]
async fn extra_goal_progress_metrics_and_isolation() {
    let db = SqlitePoolOptions::new()
        .max_connections(1)
        .connect("sqlite::memory:")
        .await
        .unwrap();
    sqlx::migrate!("./migrations").run(&db).await.unwrap();

    let u1: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES ('u1') RETURNING id")
        .fetch_one(&db)
        .await
        .unwrap();
    let u2: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES ('u2') RETURNING id")
        .fetch_one(&db)
        .await
        .unwrap();

    let today_date = chrono::Local::now().date_naive();
    let today_str = today_date.format("%Y-%m-%d").to_string();
    let other_day_in_month = if today_date.day() > 10 {
        NaiveDate::from_ymd_opt(today_date.year(), today_date.month(), 1).unwrap()
    } else {
        NaiveDate::from_ymd_opt(today_date.year(), today_date.month(), 20).unwrap()
    };
    let other_day_str = other_day_in_month.format("%Y-%m-%d").to_string();
    let prev_month_str = if today_date.month() == 1 {
        format!("{:04}-12-15", today_date.year() - 1)
    } else {
        format!("{:04}-{:02}-15", today_date.year(), today_date.month() - 1)
    };

    // Logs for pages_today, pages_this_month, current_streak (3 days), max_streak (4 days).
    let yest_str = (today_date - Duration::days(1)).format("%Y-%m-%d").to_string();
    let two_days_ago_str = (today_date - Duration::days(2)).format("%Y-%m-%d").to_string();
    let log_entries = [
        ("l1", u1, today_str.as_str(), 25i64),
        ("l2", u1, today_str.as_str(), 15),
        ("l3", u1, other_day_str.as_str(), 40),
        ("l4", u1, prev_month_str.as_str(), 100),
        ("l5", u1, yest_str.as_str(), 10),
        ("l6", u1, two_days_ago_str.as_str(), 10),
        ("l7", u1, "2025-01-01", 20),
        ("l8", u1, "2025-01-02", 20),
        ("l9", u1, "2025-01-03", 20),
        ("l10", u1, "2025-01-04", 20),
        // Another user's log today must not leak into u1.
        ("l11", u2, today_str.as_str(), 500),
    ];
    for (id, uid, d, pages) in log_entries {
        sqlx::query(
            "INSERT INTO reading_logs (id, user_id, log_date, pages_read, minutes_read, source, created_at)
             VALUES (?, ?, ?, ?, 0, 'manual', '2026-01-01T00:00:00Z')",
        )
        .bind(id)
        .bind(uid)
        .bind(d)
        .bind(pages)
        .execute(&db)
        .await
        .unwrap();
    }

    // Books for series_completed, backlog_cleared, high_rated_read.
    let books_seed = [
        // Series "Alpha" (2 own books, both read) -> completed
        ("s1", "Alpha 1", u1, 0, Some("Alpha"), "2024-05-01", "read", Some(9), Some("2026-04-01")),
        ("s2", "Alpha 2", u1, 0, Some("Alpha"), "2026-01-10", "read", Some(8), Some("2026-05-01")),
        // Series "Beta" (1 read, 1 unread) -> not completed
        ("s3", "Beta 1", u1, 0, Some("Beta"), "2025-06-01", "read", Some(10), Some("2026-06-01")),
        ("s4", "Beta 2", u1, 0, Some("Beta"), "2026-02-01", "unread", None, None),
        // Series "Gamma" (own book read; u2's shared book unread) -> completed for u1 (visibility::own)
        ("s5", "Gamma 1", u1, 0, Some("Gamma"), "2026-01-01", "read", Some(6), Some("2026-03-01")),
        ("s6", "Gamma 2", u2, 1, Some("Gamma"), "2024-01-01", "unread", None, None),
        // Previous year finish with rating 10 -> does not count toward 2026 high_rated_read or backlog_cleared
        ("s7", "Old High", u1, 0, None, "2024-01-01", "read", Some(10), Some("2025-12-31")),
    ];
    for (id, title, owner, shared, series, added_at, status, rating, finished_at) in books_seed {
        sqlx::query(
            "INSERT INTO books (id, title, authors, page_count, series, added_by, shared, added_at, created_at, updated_at)
             VALUES (?, ?, '[\"Autor\"]', 250, ?, ?, ?, ?, ?, ?)",
        )
        .bind(id)
        .bind(title)
        .bind(series)
        .bind(owner)
        .bind(shared)
        .bind(added_at)
        .bind(added_at)
        .bind(added_at)
        .execute(&db)
        .await
        .unwrap();

        if status != "unread" {
            sqlx::query(
                "INSERT INTO reading_states (user_id, book_id, status, rating, finished_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, '2026-06-01')",
            )
            .bind(owner)
            .bind(id)
            .bind(status)
            .bind(rating)
            .bind(finished_at)
            .execute(&db)
            .await
            .unwrap();
        }
    }

    // Seiten und laufende Serie gelten nur im laufenden Jahr.
    let res_now = compute(&db, u1, Some(today_date.year()), PageMode::Finished).await.unwrap();
    let gp = &res_now.goal_progress;

    // pages_today: 25 + 15 = 40
    assert_eq!(gp.pages_today, 40);
    // pages_this_month: today (40) + other_day_in_month (40) + any streak days that fell in current month
    let mut expected_month_pages = 40 + 40;
    if (today_date - Duration::days(1)).month() == today_date.month()
        && (today_date - Duration::days(1)).year() == today_date.year()
    {
        expected_month_pages += 10;
    }
    if (today_date - Duration::days(2)).month() == today_date.month()
        && (today_date - Duration::days(2)).year() == today_date.year()
    {
        expected_month_pages += 10;
    }
    assert_eq!(gp.pages_this_month, expected_month_pages);

    assert_eq!(gp.current_streak, 3);
    assert_eq!(gp.max_streak, 4);

    // Zukünftiges Jahr: noch kein Fortschritt aus dem laufenden Jahr.
    let res_next = compute(&db, u1, Some(today_date.year() + 1), PageMode::Finished).await.unwrap();
    let gn = &res_next.goal_progress;
    assert_eq!(gn.pages_today, 0);
    assert_eq!(gn.pages_this_month, 0);
    assert_eq!(gn.current_streak, 0);
    assert_eq!(gn.series_completed, 0);
    assert_eq!(gn.backlog_cleared, 0);
    assert_eq!(gn.high_rated_read, 0);

    let res = compute(&db, u1, Some(2026), PageMode::Finished).await.unwrap();
    let gp = &res.goal_progress;
    // Alpha and Gamma completed
    assert_eq!(gp.series_completed, 2);
    // s1 (added 2024, finished 2026) and s3 (added 2025, finished 2026)
    assert_eq!(gp.backlog_cleared, 2);
    // s1 (rating 9) and s3 (rating 10); s2 has rating 8 (4.0 stars, not > 8)
    assert_eq!(gp.high_rated_read, 2);

    // Abgeschlossene Serien zählen nur im Jahr des letzten Bandes.
    let res_2025 = compute(&db, u1, Some(2025), PageMode::Finished).await.unwrap();
    assert_eq!(res_2025.goal_progress.series_completed, 0);
}

#[test]
fn recent_pace_needs_three_days_and_spans_at_least_a_week() {
    let d = |s: &str| crate::util::parse_date(s);
    let today = d("2026-12-22").unwrap();
    assert_eq!(super::reading_time::recent_pages_per_day(280, 10, d("2026-11-25"), today), Some(10.0));
    assert_eq!(super::reading_time::recent_pages_per_day(140, 3, d("2026-12-20"), today), Some(20.0));
    assert_eq!(super::reading_time::recent_pages_per_day(400, 2, d("2026-12-20"), today), None);
    assert_eq!(super::reading_time::recent_pages_per_day(0, 0, None, today), None);
}
