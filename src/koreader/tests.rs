use super::*;
use super::history::{summarize_sync_events, SyncHistEvent};

#[test]
fn groups_kosync_history_into_sessions_and_milestones() {
    let base = 1_765_138_260i64; // arbitrary epoch
    let events = vec![
        SyncHistEvent { percentage: 0.42, page_estimate: Some(210), device: "Kobo Clara".into(), timestamp: base },
        SyncHistEvent { percentage: 0.50, page_estimate: Some(250), device: "Kobo Clara".into(), timestamp: base + 37 * 60 },
        SyncHistEvent { percentage: 0.61, page_estimate: Some(305), device: "Android Tablet".into(), timestamp: base + 5 * 3600 },
        SyncHistEvent { percentage: 0.75, page_estimate: Some(375), device: "Android Tablet".into(), timestamp: base + 5 * 3600 + 25 * 60 },
    ];
    let res = summarize_sync_events(&events, None, Some(500));
    assert_eq!(res.last_device.as_deref(), Some("Android Tablet"));
    assert_eq!(res.last_percentage, Some(75.0));
    assert_eq!(res.device_milestones.len(), 2);
    assert_eq!(res.device_milestones[0].device, "Kobo Clara");
    assert_eq!(res.device_milestones[0].percentage, 50.0);
    assert_eq!(res.device_milestones[1].device, "Android Tablet");
    assert_eq!(res.device_milestones[1].percentage, 75.0);
    assert_eq!(res.total_sessions, 2);
    assert_eq!(res.sessions[0].duration_minutes, 25);
    assert_eq!(res.sessions[0].pages_delta, 70);
    assert_eq!(res.sessions[1].duration_minutes, 37);
    assert_eq!(res.sessions[1].pages_delta, 40);
}

#[tokio::test]
async fn koreader_rejects_global_key_in_authelia_and_multiuser_mode() {
    let (mut state, uid) = crate::test_support::test_state("kosync_sec").await;
    let personal_tok = crate::activity::ensure_user_sync_token(&state.db, uid).await.unwrap();

    let mut cfg = (*state.config).clone();
    cfg.auth_mode = crate::config::AuthMode::Authelia;
    cfg.koreader_sync_key = Some("global-secret".into());
    state.config = std::sync::Arc::new(cfg);

    // 1. Authelia-Modus: globaler Sync-Key wird abgelehnt (403), persönlicher Token klappt.
    let mut hdr_global = HeaderMap::new();
    hdr_global.insert("x-auth-user", "moritz".parse().unwrap());
    hdr_global.insert("x-auth-key", "global-secret".parse().unwrap());
    let res = authenticate(&state, &hdr_global).await;
    assert!(matches!(res, Err(AppError::Forbidden(_))));

    let res_create = users_create(
        State(state.clone()),
        Json(CreateUserBody { username: "attacker".into(), password: "global-secret".into() }),
    )
    .await;
    assert!(matches!(res_create, Err(AppError::Forbidden(_))));

    let mut hdr_personal = HeaderMap::new();
    hdr_personal.insert("x-auth-user", "moritz".parse().unwrap());
    hdr_personal.insert("x-auth-key", personal_tok.parse().unwrap());
    assert_eq!(authenticate(&state, &hdr_personal).await.unwrap(), uid);

    // 2. AuthMode::None + Single-User (1 Nutzer): globaler Key weiterhin erlaubt.
    let mut cfg_none = (*state.config).clone();
    cfg_none.auth_mode = crate::config::AuthMode::None;
    state.config = std::sync::Arc::new(cfg_none);
    assert_eq!(authenticate(&state, &hdr_global).await.unwrap(), uid);

    // 3. AuthMode::None + Multi-User (> 1 Nutzer): globaler Key wird abgelehnt.
    sqlx::query("INSERT INTO users (username, display_name) VALUES ('ben', 'Ben')")
        .execute(&state.db)
        .await
        .unwrap();
    let res_multi = authenticate(&state, &hdr_global).await;
    assert!(matches!(res_multi, Err(AppError::Forbidden(_))));
}

#[tokio::test]
async fn koreader_highlights_endpoint_authenticates_with_personal_sync_token() {
    let (state, uid) = crate::test_support::test_state("kosync_hl_api").await;
    let personal_tok = crate::activity::ensure_user_sync_token(&state.db, uid).await.unwrap();
    let md5_tok = hex::encode(Md5::digest(personal_tok.as_bytes()));

    let mut tx = state.db.begin().await.unwrap();
    let book_id = crate::books::insert(
        &mut tx,
        &crate::books::BookInput { title: "Der Steppenwolf".into(), ..Default::default() }
            .normalized()
            .unwrap(),
        uid,
    )
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO book_files (id, book_id, format, file_path, original_name, file_size, sha256, koreader_hash, uploaded_at)
         VALUES (?, ?, 'epub', 'steppenwolf.epub', 'steppenwolf.epub', 512, 'sha2', 'deadbeef1234', ?)",
    )
    .bind(crate::util::new_id())
    .bind(&book_id)
    .bind(now_iso())
    .execute(&mut *tx)
    .await
    .unwrap();
    tx.commit().await.unwrap();

    let app = Router::new()
        .nest("/koreader", router(state.config.max_upload_bytes))
        .with_state(state.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let srv = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    let client = reqwest::Client::new();
    let url = format!("http://{addr}/koreader/syncs/highlights");
    let payload = json!({
        "document": "deadbeef1234",
        "device": "Kobo Libra",
        "highlights": [
            {
                "text": "Nur für Verrückte.",
                "note": "Eintritt kostet den Verstand",
                "chapter": "Tractat",
                "page": 88,
                "external_id": "hl-88"
            }
        ]
    });

    // 1. Missing auth -> 401
    let r_unauth = client.post(&url).json(&payload).send().await.unwrap();
    assert_eq!(r_unauth.status(), reqwest::StatusCode::UNAUTHORIZED);

    // 2. Valid personal sync_token (MD5 hex, just like KOReader sends) -> 200 OK
    let r_ok = client
        .post(&url)
        .header("x-auth-user", "moritz")
        .header("x-auth-key", &md5_tok)
        .json(&payload)
        .send()
        .await
        .unwrap();
    assert_eq!(r_ok.status(), reqwest::StatusCode::OK);
    let body: Value = r_ok.json().await.unwrap();
    assert_eq!(body["ok"], true);
    assert_eq!(body["book_id"], book_id);
    assert_eq!(body["imported"], 1);
    assert_eq!(body["updated"], 0);
    assert_eq!(body["skipped"], 0);

    // 3. Second identical POST -> idempotent skip
    let r_dup = client
        .post(&url)
        .header("x-auth-user", "moritz")
        .header("x-auth-key", &md5_tok)
        .json(&payload)
        .send()
        .await
        .unwrap();
    assert_eq!(r_dup.status(), reqwest::StatusCode::OK);
    let body2: Value = r_dup.json().await.unwrap();
    assert_eq!(body2["imported"], 0);
    assert_eq!(body2["skipped"], 1);

    // 4. last_kosync_device was updated
    let last_dev: Option<String> =
        sqlx::query_scalar("SELECT last_kosync_device FROM users WHERE id = ?")
            .bind(uid)
            .fetch_one(&state.db)
            .await
            .unwrap();
    assert_eq!(last_dev.as_deref(), Some("Kobo Libra"));

    srv.abort();
}

fn write_test_epub(path: &Path, chapter_count: usize) {
    use std::io::Write;
    use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).unwrap();
    }
    let file = File::create(path).unwrap();
    let mut zip = ZipWriter::new(file);
    let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);

    zip.start_file("META-INF/container.xml", opts).unwrap();
    zip.write_all(
        br#"<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
<rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>"#,
    )
    .unwrap();

    let mut manifest_items = String::new();
    let mut spine_items = String::new();
    for i in 0..chapter_count {
        let fname = format!("ch{i}.xhtml");
        manifest_items.push_str(&format!(
            "<item id=\"c{i}\" href=\"{fname}\" media-type=\"application/xhtml+xml\"/>\n"
        ));
        spine_items.push_str(&format!("<itemref idref=\"c{i}\"/>\n"));
    }
    let opf = format!(
        "<?xml version=\"1.0\" encoding=\"utf-8\"?>
<package xmlns=\"http://www.idpf.org/2007/opf\" version=\"2.0\">
  <metadata xmlns:dc=\"http://purl.org/dc/elements/1.1/\"><dc:title>Test EPUB</dc:title></metadata>
  <manifest>{manifest_items}</manifest>
  <spine>{spine_items}</spine>
</package>"
    );
    zip.start_file("OEBPS/content.opf", opts).unwrap();
    zip.write_all(opf.as_bytes()).unwrap();

    for i in 0..chapter_count {
        let fname = format!("OEBPS/ch{i}.xhtml");
        let html = format!(
            "<html><body><h1>Kapitel {}</h1><p>Inhalt</p></body></html>",
            i + 1
        );
        zip.start_file(fname, opts).unwrap();
        zip.write_all(html.as_bytes()).unwrap();
    }
    zip.finish().unwrap();
}

#[tokio::test]
async fn sync_diagnosis_reports_reading_state_and_kosync_entries() {
    let (state, uid) = crate::test_support::test_state("sync_diag").await;
    let mut tx = state.db.begin().await.unwrap();
    let book_id = crate::books::insert(
        &mut tx,
        &crate::books::BookInput {
            title: "Sync Diagnose".into(),
            page_count: Some(400),
            ..Default::default()
        }
        .normalized()
        .unwrap(),
        uid,
    )
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO book_files (id, book_id, format, file_path, original_name, file_size, sha256, koreader_hash, uploaded_at)
         VALUES ('bf_diag', ?, 'epub', 'diag.epub', 'diag.epub', 100, 'sha_diag', 'hash_diag', ?)",
    )
    .bind(&book_id)
    .bind(now_iso())
    .execute(&mut *tx)
    .await
    .unwrap();
    tx.commit().await.unwrap();

    let t1 = 1_765_100_000i64;
    let t2 = t1 + 600;
    sqlx::query(
        "INSERT INTO koreader_sync (user_id, document, progress, percentage, device, device_id, timestamp)
         VALUES (?, 'hash_diag', '/body/DocFragment[4]/p[1]', 0.40, 'Kobo Clara', 'dev1', ?)",
    )
    .bind(uid)
    .bind(t2)
    .execute(&state.db)
    .await
    .unwrap();

    sqlx::query(
        "INSERT INTO koreader_sync_history (id, user_id, document, book_id, percentage, page_estimate, device, timestamp, created_at)
         VALUES ('h1', ?, 'hash_diag', ?, 0.20, 80, 'Kobo Clara', ?, '2026-12-01T10:00:00Z'),
                ('h2', ?, 'hash_diag', ?, 0.40, 160, 'Kobo Clara', ?, '2026-12-01T10:10:00Z')",
    )
    .bind(uid)
    .bind(&book_id)
    .bind(t1)
    .bind(uid)
    .bind(&book_id)
    .bind(t2)
    .execute(&state.db)
    .await
    .unwrap();

    sqlx::query(
        "INSERT INTO reading_states (user_id, book_id, status, current_page, current_chapter, updated_at)
         VALUES (?, ?, 'reading', 160, 2, ?)",
    )
    .bind(uid)
    .bind(&book_id)
    .bind(now_iso())
    .execute(&state.db)
    .await
    .unwrap();

    let diag = get_sync_diagnosis(&state, uid, &book_id).await.unwrap();
    assert_eq!(diag.reading_state.current_page, Some(160));
    assert_eq!(diag.reading_state.current_chapter, Some(2));
    assert_eq!(diag.reading_state.last_device.as_deref(), Some("Kobo Clara"));
    assert!(!diag.has_conflict);
    assert_eq!(diag.entries.len(), 3);
    let prog = diag
        .entries
        .iter()
        .find(|e| e.source == "kosync_progress")
        .unwrap();
    assert_eq!(prog.progress.as_deref(), Some("/body/DocFragment[4]/p[1]"));
    assert!(prog.confirmed);
    assert_eq!(prog.timestamp, t2);
    let old_hist = diag
        .entries
        .iter()
        .find(|e| e.source == "kosync_history" && e.timestamp == t1)
        .unwrap();
    assert!(!old_hist.confirmed);

    // Diverging local page creates a sync conflict
    sqlx::query("UPDATE reading_states SET current_page = 280 WHERE user_id = ? AND book_id = ?")
        .bind(uid)
        .bind(&book_id)
        .execute(&state.db)
        .await
        .unwrap();
    let diag_conflict = get_sync_diagnosis(&state, uid, &book_id).await.unwrap();
    assert!(diag_conflict.has_conflict);
    assert!(!diag_conflict
        .entries
        .iter()
        .find(|e| e.source == "kosync_progress")
        .unwrap()
        .confirmed);

    let _ = std::fs::remove_dir_all(&state.config.data_dir);
}

#[tokio::test]
async fn resolve_sync_conflict_updates_position_with_epub_chapters_and_preserves_history() {
    let (state, uid) = crate::test_support::test_state("sync_resolve").await;
    let rel_epub = "resolve_book/book.epub";
    write_test_epub(&state.config.books_dir().join(rel_epub), 4);

    let mut tx = state.db.begin().await.unwrap();
    let book_id = crate::books::insert(
        &mut tx,
        &crate::books::BookInput {
            title: "Konfliktaufloesung EPUB".into(),
            page_count: Some(400),
            ..Default::default()
        }
        .normalized()
        .unwrap(),
        uid,
    )
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO book_files (id, book_id, format, file_path, original_name, file_size, sha256, koreader_hash, uploaded_at)
         VALUES ('bf_res', ?, 'epub', ?, 'book.epub', 100, 'sha_res', 'hash_res', ?)",
    )
    .bind(&book_id)
    .bind(rel_epub)
    .bind(now_iso())
    .execute(&mut *tx)
    .await
    .unwrap();
    tx.commit().await.unwrap();

    let t1 = 1_765_200_000i64;
    let t2 = t1 + 300;
    sqlx::query(
        "INSERT INTO koreader_sync (user_id, document, progress, percentage, device, device_id, timestamp)
         VALUES (?, 'hash_res', '/body/DocFragment[3]/p[1]', 0.50, 'Kobo Libra', 'dev2', ?)",
    )
    .bind(uid)
    .bind(t2)
    .execute(&state.db)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO koreader_sync_history (id, user_id, document, book_id, percentage, page_estimate, device, timestamp, created_at)
         VALUES ('hr1', ?, 'hash_res', ?, 0.25, 100, 'Kobo Libra', ?, '2026-12-02T10:00:00Z'),
                ('hr2', ?, 'hash_res', ?, 0.50, 200, 'Kobo Libra', ?, '2026-12-02T10:05:00Z')",
    )
    .bind(uid)
    .bind(&book_id)
    .bind(t1)
    .bind(uid)
    .bind(&book_id)
    .bind(t2)
    .execute(&state.db)
    .await
    .unwrap();

    // Explicit conflict resolution from kosync_progress (50% -> page 200, chapter 2 of 4)
    let res1 = resolve_sync_conflict(
        &state,
        uid,
        &book_id,
        "kosync_progress",
        Some(0.50),
        None,
        None,
    )
    .await
    .unwrap();
    assert_eq!(res1.total_chapters, Some(4));
    assert_eq!(res1.reading_state.current_page, Some(200));
    assert_eq!(res1.reading_state.current_chapter, Some(2));
    assert_eq!(res1.reading_state.status, "reading");
    assert!(!res1.has_conflict);

    let hist_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM koreader_sync_history WHERE user_id = ? AND book_id = ?",
    )
    .bind(uid)
    .bind(&book_id)
    .fetch_one(&state.db)
    .await
    .unwrap();
    assert_eq!(hist_count, 2);

    // Explicit conflict resolution from Browser Reader (chapter 3 of 4 -> 100% / page 400 / read)
    let res2 = resolve_sync_conflict(
        &state,
        uid,
        &book_id,
        "reader",
        None,
        None,
        Some(3),
    )
    .await
    .unwrap();
    assert_eq!(res2.reading_state.current_chapter, Some(3));
    assert_eq!(res2.reading_state.current_page, Some(400));
    assert_eq!(res2.reading_state.status, "read");
    assert!(!res2.has_conflict);

    // Existing koreader_sync_history is preserved intact
    let hist_count_after: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM koreader_sync_history WHERE user_id = ? AND book_id = ?",
    )
    .bind(uid)
    .bind(&book_id)
    .fetch_one(&state.db)
    .await
    .unwrap();
    assert_eq!(hist_count_after, 2);

    let _ = std::fs::remove_dir_all(&state.config.data_dir);
}
