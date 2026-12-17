use chrono::{NaiveDate, NaiveDateTime};

use crate::{
    error::AppError,
    public_drops::{self},
    state::AppState,
    util::{new_id, now_iso},
};

use super::*;
use sqlx::sqlite::SqlitePoolOptions;
use std::io::Write;
use std::sync::Arc;
use tokio::sync::Semaphore;

async fn test_state(tag: &str) -> (AppState, i64) {
    let dir = std::env::temp_dir().join(format!("lib_jobs_{tag}_{}", new_id()));
    std::fs::create_dir_all(&dir).unwrap();
    let db_file = dir.join("library.sqlite");
    let db_url = format!("sqlite://{}?mode=rwc", db_file.display());
    let db = SqlitePoolOptions::new()
        .max_connections(1)
        .connect(&db_url)
        .await
        .unwrap();
    sqlx::migrate!("./migrations").run(&db).await.unwrap();
    let uid: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES ('moritz') RETURNING id")
        .fetch_one(&db)
        .await
        .unwrap();

    let cfg = crate::config::Config {
        bind_addr: "127.0.0.1:0".into(),
        data_dir: dir,
        database_url: db_url,
        auth_mode: crate::config::AuthMode::None,
        header_user: axum::http::HeaderName::from_static("remote-user"),
        header_name: axum::http::HeaderName::from_static("remote-name"),
        header_email: axum::http::HeaderName::from_static("remote-email"),
        default_user: "moritz".into(),
        admin_user: "moritz".into(),
        trusted_proxies: Vec::new(),
        google_api_key: None,
        annas_enabled: false,
        annas_base_url: None,
        annas_secret_key: None,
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
    let state = AppState {
        db,
        config: Arc::new(cfg),
        http: reqwest::Client::new(),
        user_cache: Arc::default(),
        suggestion_limiter: Arc::default(),
        cover_semaphore: Arc::new(Semaphore::new(2)),
        circle_tx: tokio::sync::broadcast::channel(16).0,
        circle_sse_counts: Arc::default(),
        fulltext: crate::fulltext::FullText::new(&std::env::temp_dir()),
    };
    std::fs::create_dir_all(state.config.books_dir()).unwrap();
    std::fs::create_dir_all(state.config.public_drops_dir()).unwrap();
    std::fs::create_dir_all(state.config.backups_dir()).unwrap();
    (state, uid)
}

fn at(d: &str, hm: &str) -> NaiveDateTime {
    NaiveDateTime::parse_from_str(&format!("{d}T{hm}:00"), LOCAL_TS_FMT).unwrap()
}
fn day(d: &str) -> NaiveDate {
    NaiveDate::parse_from_str(d, "%Y-%m-%d").unwrap()
}

#[test]
fn scheduler_runs_after_restart_outside_old_window() {
    let st = SchedulerState { last_success_date: Some(day("2026-12-10")), ..Default::default() };
    // Vorher nur 03:00 bis 03:15. Jetzt holt ein Start um 14:30 den Lauf nach.
    assert_eq!(scheduler_decision(at("2026-12-11", "14:30"), "03:00", &st), SchedulerDecision::Run);
    assert_eq!(scheduler_decision(at("2026-12-11", "02:59"), "03:00", &st), SchedulerDecision::NotYetDue);
    assert_eq!(scheduler_decision(at("2026-12-11", "03:00"), "03:00", &st), SchedulerDecision::Run);
}

#[test]
fn scheduler_collapses_missed_days_and_handles_day_change() {
    // Mehrere Tage verpasst: ein einziger Lauf heute nach Zielzeit.
    let st = SchedulerState { last_success_date: Some(day("2026-12-01")), ..Default::default() };
    assert_eq!(scheduler_decision(at("2026-12-11", "03:05"), "03:00", &st), SchedulerDecision::Run);
    // Erfolg kurz vor Mitternacht, nach Tageswechsel wieder fällig ab Zielzeit.
    let st = SchedulerState { last_success_date: Some(day("2026-12-10")), ..Default::default() };
    assert_eq!(scheduler_decision(at("2026-12-10", "23:59"), "23:30", &st), SchedulerDecision::AlreadyDone);
    assert_eq!(scheduler_decision(at("2026-12-11", "00:01"), "23:30", &st), SchedulerDecision::NotYetDue);
    assert_eq!(scheduler_decision(at("2026-12-11", "23:31"), "23:30", &st), SchedulerDecision::Run);
    // Uhr zurückgestellt: Erfolg in der "Zukunft" gilt als erledigt.
    let st = SchedulerState { last_success_date: Some(day("2026-12-12")), ..Default::default() };
    assert_eq!(scheduler_decision(at("2026-12-11", "04:00"), "03:00", &st), SchedulerDecision::AlreadyDone);
}

#[test]
fn scheduler_disabled_and_invalid_schedule() {
    let st = SchedulerState::default();
    assert_eq!(scheduler_decision(at("2026-12-11", "04:00"), "off", &st), SchedulerDecision::Disabled);
    assert_eq!(scheduler_decision(at("2026-12-11", "04:00"), "OFF", &st), SchedulerDecision::Disabled);
    assert_eq!(scheduler_decision(at("2026-12-11", "04:00"), "25:00", &st), SchedulerDecision::Disabled);
}

#[test]
fn scheduler_retries_with_backoff_and_limit() {
    let mut st = SchedulerState {
        last_success_date: Some(day("2026-12-10")),
        attempts_date: Some(day("2026-12-11")),
        attempts: 1,
        last_attempt_at: Some(at("2026-12-11", "03:00")),
    };
    assert_eq!(scheduler_decision(at("2026-12-11", "03:10"), "03:00", &st), SchedulerDecision::RetryLater);
    assert_eq!(scheduler_decision(at("2026-12-11", "03:30"), "03:00", &st), SchedulerDecision::Run);
    st.attempts = NIGHTLY_MAX_ATTEMPTS;
    assert_eq!(scheduler_decision(at("2026-12-11", "09:00"), "03:00", &st), SchedulerDecision::GiveUpToday);
    // Versuche von gestern zählen heute nicht.
    st.attempts_date = Some(day("2026-12-10"));
    assert_eq!(scheduler_decision(at("2026-12-11", "09:00"), "03:00", &st), SchedulerDecision::Run);
}

// Einziger Test, der den globalen Queue-Lock benutzt (Tests laufen parallel).
#[tokio::test]
async fn scheduler_tick_records_attempts_errors_and_success() {
    let (state, _uid) = test_state("sched").await;
    save_settings(
        &state.db,
        UpdateNightlySettingsBody {
            nightly_job_time: Some("03:00".into()),
            public_drops_ttl_days: None,
            backup_keep_days: Some(2),
        },
    )
    .await
    .unwrap();

    // Vor der Zielzeit passiert nichts.
    assert_eq!(scheduler_tick(&state, at("2026-12-11", "02:00")).await, SchedulerDecision::NotYetDue);
    assert_eq!(load_scheduler_state(&state.db).await.attempts, 0);

    // Belegter Lock: kein Versuch verbraucht, kein Erfolg gespeichert.
    {
        let _held = RunGuard::acquire().expect("lock frei");
        assert_eq!(scheduler_tick(&state, at("2026-12-11", "03:01")).await, SchedulerDecision::Busy);
    }
    let st = load_scheduler_state(&state.db).await;
    assert_eq!(st.attempts, 0);
    assert_eq!(st.last_success_date, None);

    // Backup schlägt fehl (Datei statt Ordner): Versuch und Fehler gespeichert, kein Erfolg.
    let backups = state.config.backups_dir();
    std::fs::remove_dir_all(&backups).unwrap();
    std::fs::write(&backups, b"kein ordner").unwrap();
    assert_eq!(scheduler_tick(&state, at("2026-12-11", "03:02")).await, SchedulerDecision::Run);
    let settings = load_settings(&state.db).await;
    assert_eq!(settings.attempts_today, 1);
    assert!(settings.last_error.as_deref().unwrap_or("").contains("Backup"));
    assert_eq!(settings.last_run_date, None);

    // Wiederholung erst nach Wartezeit.
    assert_eq!(scheduler_tick(&state, at("2026-12-11", "03:10")).await, SchedulerDecision::RetryLater);

    // Problem behoben: späterer Versuch gelingt, Fehler wird geleert.
    std::fs::remove_file(&backups).unwrap();
    std::fs::create_dir_all(&backups).unwrap();
    assert_eq!(scheduler_tick(&state, at("2026-12-11", "03:40")).await, SchedulerDecision::Run);
    let settings = load_settings(&state.db).await;
    assert_eq!(settings.last_run_date.as_deref(), Some("2026-12-11"));
    assert_eq!(settings.last_error, None);
    assert_eq!(settings.attempts_today, 2);
    assert_eq!(list_backups(&state).await.unwrap().len(), 1);

    // Doppelte Ticks danach: kein zweiter erfolgreicher Lauf am selben Tag.
    assert_eq!(scheduler_tick(&state, at("2026-12-11", "03:41")).await, SchedulerDecision::AlreadyDone);
    assert_eq!(scheduler_tick(&state, at("2026-12-11", "23:59")).await, SchedulerDecision::AlreadyDone);
    assert_eq!(load_scheduler_state(&state.db).await.attempts, 2);

    // Deaktivierter Zeitplan läuft am Folgetag nicht.
    save_settings(
        &state.db,
        UpdateNightlySettingsBody {
            nightly_job_time: Some("off".into()),
            public_drops_ttl_days: None,
            backup_keep_days: None,
        },
    )
    .await
    .unwrap();
    assert_eq!(scheduler_tick(&state, at("2026-12-12", "04:00")).await, SchedulerDecision::Disabled);
}

#[tokio::test]
async fn settings_backup_and_ttl_pruning_work() {
    let (state, uid) = test_state("maint").await;

    let saved = save_settings(
        &state.db,
        UpdateNightlySettingsBody {
            nightly_job_time: Some("04:15".into()),
            public_drops_ttl_days: Some(5),
            backup_keep_days: Some(3),
        },
    )
    .await
    .unwrap();
    assert_eq!(saved.nightly_job_time, "04:15");
    assert_eq!(saved.public_drops_ttl_days, 5);
    assert_eq!(saved.backup_keep_days, 3);

    // SQLite VACUUM INTO backup produces a valid non-empty file.
    let b = run_sqlite_backup(&state, 3).await.unwrap();
    assert!(is_valid_backup_filename(&b.filename));
    assert!(b.size_bytes > 4096);
    let list = list_backups(&state).await.unwrap();
    assert_eq!(list.len(), 1);

    // Expired public drop gets pruned while fresh drop remains.
    let fresh = public_drops::store_drop_file(&state, Some(uid), "fresh.mobi", b"fresh")
        .await
        .unwrap();
    let old = public_drops::store_drop_file(&state, Some(uid), "old.mobi", b"old")
        .await
        .unwrap();
    let old_id = old.file.unwrap().id;
    sqlx::query("UPDATE public_drop_files SET created_at = '2020-01-01T00:00:00Z' WHERE id = ?")
        .bind(&old_id)
        .execute(&state.db)
        .await
        .unwrap();

    let removed = prune_expired_public_drops(&state, 5).await.unwrap();
    assert_eq!(removed, 1);
    let remaining = public_drops::list_drop_files_db(&state.db).await.unwrap();
    assert_eq!(remaining.len(), 1);
    assert_eq!(remaining[0].id, fresh.file.unwrap().id);

    let _ = std::fs::remove_dir_all(&state.config.data_dir);
}

#[tokio::test]
async fn epub_to_mobi_drop_and_missing_physical_enqueue_work() {
    let (state, uid) = test_state("queue").await;

    // Create a minimal valid EPUB on disk and attach it to book 1.
    let epub_rel = "sample.epub";
    let epub_abs = state.config.books_dir().join(epub_rel);
    {
        let f = std::fs::File::create(&epub_abs).unwrap();
        let mut zip = zip::ZipWriter::new(f);
        let opts = zip::write::SimpleFileOptions::default();
        zip.start_file("META-INF/container.xml", opts).unwrap();
        zip.write_all(br#"<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>"#).unwrap();
        zip.start_file("content.opf", opts).unwrap();
        zip.write_all(br#"<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Der Steppenwolf</dc:title><dc:creator>Hermann Hesse</dc:creator></metadata><manifest><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>"#).unwrap();
        zip.start_file("c1.xhtml", opts).unwrap();
        zip.write_all(r#"<html><body><h1>Kapitel 1</h1><p>Nur für Verrückte.</p></body></html>"#.as_bytes()).unwrap();
        zip.finish().unwrap();
    }

    let b1 = new_id();
    let b2 = new_id();
    let now = now_iso();
    sqlx::query("INSERT INTO books (id, title, created_at, updated_at) VALUES (?, 'Der Steppenwolf', ?, ?)")
        .bind(&b1).bind(&now).bind(&now).execute(&state.db).await.unwrap();
    sqlx::query("INSERT INTO book_files (id, book_id, format, file_path, original_name, file_size, sha256) VALUES (?, ?, 'epub', ?, 'steppenwolf.epub', 500, 'sha1')")
        .bind(new_id()).bind(&b1).bind(epub_rel).execute(&state.db).await.unwrap();

    // Book 2 is physical without any file.
    sqlx::query("INSERT INTO books (id, title, created_at, updated_at) VALUES (?, 'Siddhartha', ?, ?)")
        .bind(&b2).bind(&now).bind(&now).execute(&state.db).await.unwrap();
    sqlx::query("INSERT INTO reading_states (user_id, book_id, status, ownership, updated_at) VALUES (?, ?, 'read', 'physical', ?)")
        .bind(uid).bind(&b2).bind(&now).execute(&state.db).await.unwrap();

    assert_eq!(count_missing_physical_books(&state.db, uid).await, 1);
    // Disabled by default: enqueue_missing_physical_books returns NotConfigured.
    assert!(matches!(
        enqueue_missing_physical_books(&state.db, uid, false).await,
        Err(AppError::NotConfigured(_))
    ));
    assert_eq!(enqueue_missing_physical_books(&state.db, uid, true).await.unwrap(), 1);
    // Second call is idempotent.
    assert_eq!(enqueue_missing_physical_books(&state.db, uid, true).await.unwrap(), 0);

    // Create a public request and fulfill it via copy_or_convert_book_to_drop.
    let reqs = public_drops::create_requests_db(
        &state.db,
        public_drops::SubmitPublicRequestsBody {
            requester_name: Some("Lena".into()),
            note: None,
            website: None,
            books: vec![public_drops::RequestedBookItem {
                title: "Der Steppenwolf".into(),
                author: Some("Hermann Hesse".into()),
            }],
        },
    )
    .await
    .unwrap();

    let res = copy_or_convert_book_to_drop(&state, uid, &b1, Some(&reqs[0].id))
        .await
        .unwrap();
    assert!(res.converted_from_epub);
    assert!(res.upload.ok);
    assert!(res.upload.is_mobi);

    let status: String = sqlx::query_scalar("SELECT status FROM public_book_requests WHERE id = ?")
        .bind(&reqs[0].id)
        .fetch_one(&state.db)
        .await
        .unwrap();
    assert_eq!(status, "fulfilled");

    let _ = std::fs::remove_dir_all(&state.config.data_dir);
}

#[tokio::test]
async fn annas_jobs_rejected_and_blocked_when_disabled() {
    let (mut state, uid) = test_state("annas_disabled").await;
    let mut cfg = (*state.config).clone();
    cfg.annas_secret_key = Some("legacy-secret".into());
    cfg.annas_base_url = Some("http://127.0.0.1:1".into());
    cfg.annas_enabled = false;
    state.config = Arc::new(cfg);

    let bid = new_id();
    let now = now_iso();
    sqlx::query("INSERT INTO books (id, title, added_by, created_at, updated_at) VALUES (?, 'Testbuch', ?, ?, ?)")
        .bind(&bid)
        .bind(uid)
        .bind(&now)
        .bind(&now)
        .execute(&state.db)
        .await
        .unwrap();

    // Enqueueing Anna's jobs fails when disabled.
    assert!(matches!(
        enqueue_job_db(
            &state.db,
            uid,
            true,
            false,
            EnqueueJobBody {
                kind: "annas_to_drop".into(),
                book_id: None,
                request_id: None,
                query_title: Some("Testbuch".into()),
                query_author: None,
                query_isbn: None,
                preferred_format: Some("mobi".into()),
            },
        )
        .await,
        Err(AppError::NotConfigured(_))
    ));
    assert!(matches!(
        enqueue_job_db(
            &state.db,
            uid,
            true,
            false,
            EnqueueJobBody {
                kind: "annas_to_library".into(),
                book_id: Some(bid.clone()),
                request_id: None,
                query_title: None,
                query_author: None,
                query_isbn: None,
                preferred_format: Some("epub".into()),
            },
        )
        .await,
        Err(AppError::NotConfigured(_))
    ));

    // Local epub_to_mobi_drop still works when Anna's is disabled.
    let local_job = enqueue_job_db(
        &state.db,
        uid,
        true,
        false,
        EnqueueJobBody {
            kind: "epub_to_mobi_drop".into(),
            book_id: Some(bid.clone()),
            request_id: None,
            query_title: None,
            query_author: None,
            query_isbn: None,
            preferred_format: Some("mobi".into()),
        },
    )
    .await
    .unwrap();
    assert_eq!(local_job.kind, "epub_to_mobi_drop");

    // Pre-existing queued Anna's jobs fail cleanly without network calls.
    let pre_drop = NightlyJob {
        id: new_id(),
        user_id: Some(uid),
        kind: "annas_to_drop".into(),
        book_id: None,
        request_id: None,
        query_title: Some("Testbuch".into()),
        query_author: None,
        query_isbn: None,
        preferred_format: "mobi".into(),
        status: "queued".into(),
        result_message: None,
        created_at: now.clone(),
        updated_at: now.clone(),
        completed_at: None,
    };
    let err_drop = run_single_job(&state, &pre_drop).await.unwrap_err();
    assert_eq!(err_drop.0, "failed");
    assert!(err_drop.1.contains("ANNAS_ENABLED=true"));

    let pre_lib = NightlyJob {
        kind: "annas_to_library".into(),
        book_id: Some(bid),
        ..pre_drop
    };
    let err_lib = run_single_job(&state, &pre_lib).await.unwrap_err();
    assert_eq!(err_lib.0, "failed");
    assert!(err_lib.1.contains("ANNAS_ENABLED=true"));

    let _ = std::fs::remove_dir_all(&state.config.data_dir);
}
