use std::net::SocketAddr;
use axum::{
    extract::{ConnectInfo, Extension, Path as AxumPath, Query, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    Json,
};
use serde_json::json;
use super::*;
use super::access::*;
use sqlx::sqlite::SqlitePoolOptions;
use std::sync::Arc;
use tokio::sync::Semaphore;

async fn test_state(tag: &str) -> AppState {
    let db = SqlitePoolOptions::new()
        .max_connections(1)
        .connect("sqlite::memory:")
        .await
        .unwrap();
    sqlx::migrate!("./migrations").run(&db).await.unwrap();

    let dir = std::env::temp_dir().join(format!("lib_public_drops_{tag}_{}", new_id()));
    let cfg = crate::config::Config {
        bind_addr: "127.0.0.1:0".into(),
        data_dir: dir,
        database_url: "sqlite::memory:".into(),
        auth_mode: crate::config::AuthMode::None,
        header_user: axum::http::HeaderName::from_static("remote-user"),
        header_name: axum::http::HeaderName::from_static("remote-name"),
        header_email: axum::http::HeaderName::from_static("remote-email"),
        default_user: "moritz".into(),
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
    AppState {
        db,
        config: Arc::new(cfg),
        http: reqwest::Client::new(),
        user_cache: Arc::default(),
        suggestion_limiter: Arc::default(),
        cover_semaphore: Arc::new(Semaphore::new(2)),
        circle_tx: tokio::sync::broadcast::channel(16).0,
        circle_sse_counts: Arc::default(),
        fulltext: crate::fulltext::FullText::new(&std::env::temp_dir()),
    }
}

fn admin_user() -> CurrentUser {
    CurrentUser {
        id: 1,
        username: "moritz".into(),
        display_name: Some("Moritz".into()),
    }
}

fn loopback_peer() -> ConnectInfo<SocketAddr> {
    ConnectInfo("127.0.0.1:12345".parse().unwrap())
}

fn sample_request_body() -> SubmitPublicRequestsBody {
    SubmitPublicRequestsBody {
        requester_name: Some("Lisa".into()),
        note: None,
        website: None,
        books: vec![RequestedBookItem {
            title: "Der Prozess".into(),
            author: Some("Franz Kafka".into()),
        }],
    }
}

#[tokio::test]
async fn multi_book_requests_mobi_warnings_and_zip_download() {
    let state = test_state("e2e").await;

    assert!(state.config.is_admin("moritz"));
    assert!(state.config.is_admin("Moritz"));
    assert!(!state.config.is_admin("anna"));

    // 1. Visitor submits 2 requested books in one go.
    let reqs = create_requests_db(
        &state.db,
        SubmitPublicRequestsBody {
            requester_name: Some("Lisa".into()),
            note: Some("Für den Urlaub".into()),
            website: None,
            books: vec![
                RequestedBookItem {
                    title: "Der Schwarm".into(),
                    author: Some("Frank Schätzing".into()),
                },
                RequestedBookItem {
                    title: "QualityLand".into(),
                    author: Some("Marc-Uwe Kling".into()),
                },
            ],
        },
    )
    .await
    .unwrap();
    assert_eq!(reqs.len(), 2);
    assert_eq!(count_open_requests(&state.db).await, 2);

    // 2. Admin uploads a .mobi file (no warning) and an .epub file (must emit warning).
    let mobi_res = store_drop_file(&state, None, "Der_Schwarm.mobi", b"fake-mobi-data")
        .await
        .unwrap();
    assert!(mobi_res.ok);
    assert!(mobi_res.is_mobi);
    assert!(mobi_res.warning.is_none());

    let epub_res = store_drop_file(&state, None, "QualityLand.epub", b"fake-epub-data")
        .await
        .unwrap();
    assert!(epub_res.ok);
    assert!(!epub_res.is_mobi);
    assert!(epub_res.warning.as_deref().unwrap_or("").contains(".mobi"));

    // 3. Main library remains completely untouched!
    let book_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM books")
        .fetch_one(&state.db)
        .await
        .unwrap();
    assert_eq!(book_count, 0);

    // 4. Streaming ZIP download packages both files cleanly and deletes temp file after streaming.
    let zip_path = build_all_drops_zip(&state).await.unwrap();
    let zip_file = std::fs::File::open(&zip_path).unwrap();
    let mut archive = zip::ZipArchive::new(zip_file).unwrap();
    assert_eq!(archive.len(), 2);
    let mut names: Vec<String> = (0..archive.len())
        .map(|i| archive.by_index(i).unwrap().name().unwrap().into_owned())
        .collect();
    names.sort();
    assert_eq!(names, vec!["Der_Schwarm.mobi", "QualityLand.epub"]);
    let _ = std::fs::remove_file(&zip_path);

    let resp = serve_drops_zip(&state).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let streamed = axum::body::to_bytes(resp.into_body(), 1024 * 1024).await.unwrap();
    let mut streamed_archive = zip::ZipArchive::new(std::io::Cursor::new(streamed)).unwrap();
    assert_eq!(streamed_archive.len(), 2);
    assert_eq!(streamed_archive.by_index(0).unwrap().name().unwrap().ends_with(".mobi") || streamed_archive.by_index(1).unwrap().name().unwrap().ends_with(".mobi"), true);
    // Temp ZIP file must be cleaned up automatically after body is dropped.
    let remaining_tmp: Vec<_> = std::fs::read_dir(state.config.tmp_dir())
        .unwrap()
        .filter_map(|e| e.ok())
        .collect();
    assert!(remaining_tmp.is_empty(), "temp ZIP must be removed after streaming");

    let _ = std::fs::remove_dir_all(&state.config.data_dir);
}

#[tokio::test]
async fn public_drops_disabled_by_default_but_admin_can_download() {
    let state = test_state("default_closed").await;
    assert!(!state.config.public_drops_allow_anonymous);
    assert!(!state.config.public_drops_public_enabled());
    assert_eq!(state.config.public_drops_access_mode(), "disabled");

    let stored = store_drop_file(&state, None, "Buch.mobi", b"mobi-content")
        .await
        .unwrap()
        .file
        .unwrap();

    // Public list returns disabled and never leaks files.
    let Json(list_val) = list_public_drops(
        State(state.clone()),
        loopback_peer(),
        HeaderMap::new(),
        Query(DropsPinQuery::default()),
    )
    .await
    .unwrap();
    assert_eq!(list_val["enabled"], json!(false));
    assert_eq!(list_val["pin_required"], json!(false));
    assert_eq!(list_val["unlocked"], json!(false));
    assert_eq!(list_val["requires_auth"], json!(true));
    assert_eq!(list_val["files"].as_array().unwrap().len(), 0);

    // Public download, ZIP, and requests are forbidden.
    assert!(matches!(
        download_public_drop(
            State(state.clone()),
            loopback_peer(),
            HeaderMap::new(),
            Query(DropsPinQuery::default()),
            AxumPath(stored.id.clone()),
        )
        .await,
        Err(AppError::Forbidden(_))
    ));
    assert!(matches!(
        download_public_drops_zip(
            State(state.clone()),
            loopback_peer(),
            HeaderMap::new(),
            Query(DropsPinQuery::default()),
        )
        .await,
        Err(AppError::Forbidden(_))
    ));
    assert!(matches!(
        submit_public_requests(
            State(state.clone()),
            loopback_peer(),
            HeaderMap::new(),
            Query(DropsPinQuery::default()),
            Json(sample_request_body()),
        )
        .await,
        Err(AppError::Forbidden(_))
    ));

    // Authenticated admin can still list status and download file & ZIP.
    let Json(admin_val) = admin_list_drops(State(state.clone()), Extension(admin_user()))
        .await
        .unwrap();
    assert_eq!(admin_val["public_access_mode"], json!("disabled"));
    assert_eq!(admin_val["allow_anonymous"], json!(false));

    let dl_resp = admin_download_drop_file(
        State(state.clone()),
        Extension(admin_user()),
        AxumPath(stored.id.clone()),
    )
    .await
    .unwrap();
    assert_eq!(dl_resp.status(), StatusCode::OK);

    let zip_resp = admin_download_drops_zip(State(state.clone()), Extension(admin_user()))
        .await
        .unwrap();
    assert_eq!(zip_resp.status(), StatusCode::OK);

    let _ = std::fs::remove_dir_all(&state.config.data_dir);
}

#[tokio::test]
async fn drops_pin_missing_wrong_and_correct_across_all_endpoints() {
    let mut state = test_state("pin_full").await;
    let mut cfg = (*state.config).clone();
    cfg.public_drops_pin = Some("4829".into());
    state.config = Arc::new(cfg);

    assert_eq!(state.config.public_drops_access_mode(), "pin");
    let stored = store_drop_file(&state, None, "PinBuch.mobi", b"mobi-pin-data")
        .await
        .unwrap()
        .file
        .unwrap();

    let empty_hdrs = HeaderMap::new();
    let mut wrong_hdrs = HeaderMap::new();
    wrong_hdrs.insert("x-drops-pin", HeaderValue::from_static("0000"));
    let mut ok_hdrs = HeaderMap::new();
    ok_hdrs.insert("x-drops-pin", HeaderValue::from_static("4829"));

    // 1. Missing PIN
    let Json(v_missing) = list_public_drops(
        State(state.clone()),
        loopback_peer(),
        empty_hdrs.clone(),
        Query(DropsPinQuery::default()),
    )
    .await
    .unwrap();
    assert_eq!(v_missing["enabled"], json!(true));
    assert_eq!(v_missing["pin_required"], json!(true));
    assert_eq!(v_missing["unlocked"], json!(false));
    assert_eq!(v_missing["files"].as_array().unwrap().len(), 0);
    assert!(matches!(
        download_public_drop(
            State(state.clone()),
            loopback_peer(),
            empty_hdrs.clone(),
            Query(DropsPinQuery::default()),
            AxumPath(stored.id.clone()),
        )
        .await,
        Err(AppError::Forbidden(_))
    ));
    assert!(matches!(
        download_public_drops_zip(
            State(state.clone()),
            loopback_peer(),
            empty_hdrs.clone(),
            Query(DropsPinQuery::default()),
        )
        .await,
        Err(AppError::Forbidden(_))
    ));
    assert!(matches!(
        submit_public_requests(
            State(state.clone()),
            loopback_peer(),
            empty_hdrs.clone(),
            Query(DropsPinQuery::default()),
            Json(sample_request_body()),
        )
        .await,
        Err(AppError::Forbidden(_))
    ));

    // 2. Wrong PIN (header & query)
    let Json(v_wrong_hdr) = list_public_drops(
        State(state.clone()),
        loopback_peer(),
        wrong_hdrs.clone(),
        Query(DropsPinQuery::default()),
    )
    .await
    .unwrap();
    assert_eq!(v_wrong_hdr["unlocked"], json!(false));
    assert_eq!(v_wrong_hdr["files"].as_array().unwrap().len(), 0);

    let Json(v_wrong_q) = list_public_drops(
        State(state.clone()),
        loopback_peer(),
        empty_hdrs.clone(),
        Query(DropsPinQuery { pin: Some("9999".into()) }),
    )
    .await
    .unwrap();
    assert_eq!(v_wrong_q["unlocked"], json!(false));
    assert!(matches!(
        download_public_drop(
            State(state.clone()),
            loopback_peer(),
            wrong_hdrs.clone(),
            Query(DropsPinQuery::default()),
            AxumPath(stored.id.clone()),
        )
        .await,
        Err(AppError::Forbidden(_))
    ));
    assert!(matches!(
        download_public_drops_zip(
            State(state.clone()),
            loopback_peer(),
            empty_hdrs.clone(),
            Query(DropsPinQuery { pin: Some("9999".into()) }),
        )
        .await,
        Err(AppError::Forbidden(_))
    ));
    assert!(matches!(
        submit_public_requests(
            State(state.clone()),
            loopback_peer(),
            wrong_hdrs.clone(),
            Query(DropsPinQuery::default()),
            Json(sample_request_body()),
        )
        .await,
        Err(AppError::Forbidden(_))
    ));

    // 3. Correct PIN (from a fresh client IP not locked out by the 8 failed attempts above)
    let ok_peer = ConnectInfo("127.0.0.2:12345".parse().unwrap());
    let Json(v_ok_hdr) = list_public_drops(
        State(state.clone()),
        ok_peer,
        ok_hdrs.clone(),
        Query(DropsPinQuery::default()),
    )
    .await
    .unwrap();
    assert_eq!(v_ok_hdr["unlocked"], json!(true));
    assert_eq!(v_ok_hdr["files"].as_array().unwrap().len(), 1);

    let dl_ok = download_public_drop(
        State(state.clone()),
        ok_peer,
        ok_hdrs.clone(),
        Query(DropsPinQuery::default()),
        AxumPath(stored.id.clone()),
    )
    .await
    .unwrap();
    assert_eq!(dl_ok.status(), StatusCode::OK);

    let zip_ok = download_public_drops_zip(
        State(state.clone()),
        ok_peer,
        ok_hdrs.clone(),
        Query(DropsPinQuery::default()),
    )
    .await
    .unwrap();
    assert_eq!(zip_ok.status(), StatusCode::OK);

    let (req_status, _) = submit_public_requests(
        State(state.clone()),
        ok_peer,
        ok_hdrs,
        Query(DropsPinQuery::default()),
        Json(sample_request_body()),
    )
    .await
    .unwrap();
    assert_eq!(req_status, StatusCode::CREATED);

    let _ = std::fs::remove_dir_all(&state.config.data_dir);
}

#[tokio::test]
async fn drops_unlock_cookie_works_without_pin_in_url() {
    let mut state = test_state("unlock_cookie").await;
    let mut cfg = (*state.config).clone();
    cfg.public_drops_pin = Some("7319".into());
    state.config = Arc::new(cfg);

    let stored = store_drop_file(&state, None, "CookieBuch.mobi", b"cookie-mobi-data")
        .await
        .unwrap()
        .file
        .unwrap();

    let peer = ConnectInfo("127.0.0.10:4444".parse().unwrap());
    let unlock_resp = unlock_public_drops(
        State(state.clone()),
        peer,
        HeaderMap::new(),
        Some(Json(UnlockDropsBody { pin: Some("7319".into()) })),
    )
    .await
    .unwrap();
    assert_eq!(unlock_resp.status(), StatusCode::OK);

    let set_cookie = unlock_resp
        .headers()
        .get(header::SET_COOKIE)
        .expect("unlock must set cookie")
        .to_str()
        .unwrap()
        .to_string();
    assert!(set_cookie.contains("HttpOnly"));
    assert!(set_cookie.contains("SameSite=Lax"));
    assert!(set_cookie.contains("Path=/api/public/drops"));
    assert!(!set_cookie.contains("7319"), "raw PIN must never appear in cookie");

    let cookie_pair = set_cookie.split(';').next().unwrap().trim();
    let mut cookie_hdrs = HeaderMap::new();
    cookie_hdrs.insert(header::COOKIE, HeaderValue::from_str(cookie_pair).unwrap());

    // List, single download, and ZIP download all work with ONLY the cookie (no ?pin=, no X-Drops-Pin).
    let Json(list_val) = list_public_drops(
        State(state.clone()),
        peer,
        cookie_hdrs.clone(),
        Query(DropsPinQuery::default()),
    )
    .await
    .unwrap();
    assert_eq!(list_val["unlocked"], json!(true));
    assert_eq!(list_val["files"].as_array().unwrap().len(), 1);

    let dl_resp = download_public_drop(
        State(state.clone()),
        peer,
        cookie_hdrs.clone(),
        Query(DropsPinQuery::default()),
        AxumPath(stored.id),
    )
    .await
    .unwrap();
    assert_eq!(dl_resp.status(), StatusCode::OK);

    let zip_resp = download_public_drops_zip(
        State(state.clone()),
        peer,
        cookie_hdrs,
        Query(DropsPinQuery::default()),
    )
    .await
    .unwrap();
    assert_eq!(zip_resp.status(), StatusCode::OK);

    let _ = std::fs::remove_dir_all(&state.config.data_dir);
}

#[tokio::test]
async fn drops_rate_limit_before_pin_and_xff_spoofing_resistance() {
    let mut state = test_state("rate_xff").await;
    let mut cfg = (*state.config).clone();
    cfg.public_drops_pin = Some("2468".into());
    cfg.trusted_proxies = vec!["172.18.0.0/16".parse().unwrap()];
    state.config = Arc::new(cfg);

    let proxy_peer = ConnectInfo("172.18.0.2:5555".parse().unwrap());

    // Attacker rotates spoofed leftmost X-Forwarded-For IP on every attempt,
    // while the trusted proxy appends the real client IP (203.0.113.42) on the right.
    for i in 0..RATE_MAX_PIN_FAILS {
        let mut hdrs = HeaderMap::new();
        hdrs.insert(
            "x-forwarded-for",
            HeaderValue::from_str(&format!("198.51.100.{}, 203.0.113.42, 172.18.0.9", i + 1)).unwrap(),
        );
        let res = unlock_public_drops(
            State(state.clone()),
            proxy_peer,
            hdrs,
            Some(Json(UnlockDropsBody { pin: Some("0000".into()) })),
        )
        .await;
        assert!(matches!(res, Err(AppError::Forbidden(_))), "attempt {i} should fail with 403");
    }

    // Next attempt with the CORRECT PIN and yet another spoofed leftmost IP must be rate-limited BEFORE PIN check!
    let mut hdrs = HeaderMap::new();
    hdrs.insert(
        "x-forwarded-for",
        HeaderValue::from_static("198.51.100.250, 203.0.113.42"),
    );
    let throttled = unlock_public_drops(
        State(state.clone()),
        proxy_peer,
        hdrs.clone(),
        Some(Json(UnlockDropsBody { pin: Some("2468".into()) })),
    )
    .await;
    assert!(
        matches!(throttled, Err(AppError::BadRequest(_))),
        "brute-forced IP must be throttled before PIN validation even when spoofing leftmost XFF"
    );

    let list_throttled = list_public_drops(
        State(state.clone()),
        proxy_peer,
        hdrs,
        Query(DropsPinQuery::default()),
    )
    .await;
    assert!(matches!(list_throttled, Err(AppError::BadRequest(_))));

    let _ = std::fs::remove_dir_all(&state.config.data_dir);
}

#[tokio::test]
async fn public_drops_explicit_anonymous_opt_in_works() {
    let mut state = test_state("open_opt_in").await;
    let mut cfg = (*state.config).clone();
    cfg.public_drops_allow_anonymous = true;
    state.config = Arc::new(cfg);

    assert_eq!(state.config.public_drops_access_mode(), "open");
    let stored = store_drop_file(&state, None, "Offen.mobi", b"open-mobi")
        .await
        .unwrap()
        .file
        .unwrap();

    let Json(list_val) = list_public_drops(
        State(state.clone()),
        loopback_peer(),
        HeaderMap::new(),
        Query(DropsPinQuery::default()),
    )
    .await
    .unwrap();
    assert_eq!(list_val["enabled"], json!(true));
    assert_eq!(list_val["pin_required"], json!(false));
    assert_eq!(list_val["unlocked"], json!(true));
    assert_eq!(list_val["files"].as_array().unwrap().len(), 1);

    let dl = download_public_drop(
        State(state.clone()),
        loopback_peer(),
        HeaderMap::new(),
        Query(DropsPinQuery::default()),
        AxumPath(stored.id),
    )
    .await
    .unwrap();
    assert_eq!(dl.status(), StatusCode::OK);

    let (req_status, _) = submit_public_requests(
        State(state.clone()),
        loopback_peer(),
        HeaderMap::new(),
        Query(DropsPinQuery::default()),
        Json(sample_request_body()),
    )
    .await
    .unwrap();
    assert_eq!(req_status, StatusCode::CREATED);

    let _ = std::fs::remove_dir_all(&state.config.data_dir);
}
