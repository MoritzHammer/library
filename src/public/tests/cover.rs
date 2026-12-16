use axum::{
    extract::{Path, Query, State},
    http::{header, HeaderMap, StatusCode},
};

use crate::{
    covers,
    error::AppError,
    shelves,
    util::{new_id, now_iso},
};

use super::*;

#[tokio::test]
async fn public_cover_respects_privacy_and_serves_public_books() {
    let (state, u1, u2) = test_state().await;
    std::fs::create_dir_all(state.config.covers_dir()).unwrap();

    let now = now_iso();
    let b_pub = new_id();
    let b_wish = new_id();
    let b_priv = new_id();

    for (id, title) in [(&b_pub, "Öffentlich"), (&b_wish, "Wunsch"), (&b_priv, "Privat")] {
        sqlx::query(
            "INSERT INTO books (id, title, has_cover, cover_version, added_by, created_at, updated_at)
             VALUES (?, ?, 1, 1, ?, ?, ?)",
        )
        .bind(id)
        .bind(title)
        .bind(u1)
        .bind(&now)
        .bind(&now)
        .execute(&state.db)
        .await
        .unwrap();
        std::fs::write(covers::cover_path(&state, id, true), b"\xff\xd8\xff\xd9").unwrap();
    }

    // Put b_wish on u1's wishlist (with u1's profile disabled, wishlist enabled).
    let wl_id = shelves::ensure_default_wishlist(&state.db, u1).await.unwrap();
    sqlx::query("INSERT INTO shelf_books (shelf_id, book_id, added_at) VALUES (?, ?, ?)")
        .bind(&wl_id)
        .bind(&b_wish)
        .bind(&now)
        .execute(&state.db)
        .await
        .unwrap();

    // Mark b_priv private.
    sqlx::query(
        "INSERT INTO reading_states (user_id, book_id, status, is_private, updated_at)
         VALUES (?, ?, 'read', 1, ?)",
    )
    .bind(u1)
    .bind(&b_priv)
    .bind(&now)
    .execute(&state.db)
    .await
    .unwrap();

    // Public library book -> 200 OK.
    let r_pub = get_public_cover(
        State(state.clone()),
        Path(b_pub.clone()),
        Query(PublicCoverQuery::default()),
    )
    .await
    .unwrap();
    assert_eq!(r_pub.status(), StatusCode::OK);

    // Private book -> 404 NotFound.
    let r_priv = get_public_cover(
        State(state.clone()),
        Path(b_priv.clone()),
        Query(PublicCoverQuery::default()),
    )
    .await;
    assert!(matches!(r_priv, Err(AppError::NotFound)));

    // Disable public_profile for both users, keep public_wishlist=1 for u1 -> wishlist cover still 200 OK, non-wishlist 404.
    sqlx::query("UPDATE users SET public_profile = 0 WHERE id IN (?, ?)")
        .bind(u1)
        .bind(u2)
        .execute(&state.db)
        .await
        .unwrap();

    let r_wish = get_public_cover(
        State(state.clone()),
        Path(b_wish.clone()),
        Query(PublicCoverQuery::default()),
    )
    .await
    .unwrap();
    assert_eq!(r_wish.status(), StatusCode::OK);

    let r_hidden = get_public_cover(
        State(state.clone()),
        Path(b_pub.clone()),
        Query(PublicCoverQuery::default()),
    )
    .await;
    assert!(matches!(r_hidden, Err(AppError::NotFound)));

    let _ = std::fs::remove_dir_all(&state.config.data_dir);
}

#[tokio::test]
async fn public_cover_does_not_leak_other_users_book_files() {
    let (state, u1, _u2) = test_state().await;
    std::fs::create_dir_all(state.config.covers_dir()).unwrap();
    let now = now_iso();

    // u1 has NO public profile and NO public wishlist; u2 (anna) still has public_profile=1.
    sqlx::query("UPDATE users SET public_profile = 0, public_wishlist = 0 WHERE id = ?")
        .bind(u1)
        .execute(&state.db)
        .await
        .unwrap();

    let b_u1_file = insert_test_book(&state.db, u1, "Geheimes E-Book", &["Autor"], None, true).await;
    std::fs::write(covers::cover_path(&state, &b_u1_file, true), b"\xff\xd8\xff\xd9").unwrap();
    sqlx::query(
        "INSERT INTO book_files (id, book_id, format, file_path, original_name, file_size, sha256, uploaded_at)
         VALUES (?, ?, 'epub', 'x.epub', 'x.epub', 100, 'abc', ?)",
    )
    .bind(new_id())
    .bind(&b_u1_file)
    .bind(&now)
    .execute(&state.db)
    .await
    .unwrap();

    let res = get_public_cover(
        State(state.clone()),
        Path(b_u1_file),
        Query(PublicCoverQuery::default()),
    )
    .await;
    assert!(matches!(res, Err(AppError::NotFound)));

    let _ = std::fs::remove_dir_all(&state.config.data_dir);
}

#[tokio::test]
async fn public_book_page_renders_meta_with_cover_and_forwarded_origin() {
    let (state, u1, _u2) = test_state().await;
    let bid = insert_test_book(
        &state.db,
        u1,
        "Der Wüstenplanet",
        &["Frank Herbert"],
        Some("<p>Ein Klassiker über <b>Arrakis</b> &amp; Gewürz.</p><script>bad()</script>"),
        true,
    )
    .await;

    let mut headers = HeaderMap::new();
    headers.insert("x-forwarded-proto", "https".parse().unwrap());
    headers.insert(header::HOST, "bib.example.org".parse().unwrap());

    let resp = serve_public_book_page(
        State(state.clone()),
        Path(("moritz".into(), bid.clone())),
        headers,
    )
    .await;
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(
        resp.headers().get(header::CONTENT_TYPE).unwrap().to_str().unwrap(),
        "text/html; charset=utf-8"
    );
    assert_eq!(
        resp.headers().get(header::CACHE_CONTROL).unwrap().to_str().unwrap(),
        "no-cache"
    );

    let html = response_html(resp).await;
    assert!(html.contains("<title>Der Wüstenplanet · Frank Herbert · Moritz · Bibliothek</title>"));
    assert!(html.contains("<meta name=\"description\" content=\"Ein Klassiker über Arrakis &amp; Gewürz.\" />"));
    assert!(html.contains(&format!(
        "<link rel=\"canonical\" href=\"https://bib.example.org/u/moritz/book/{bid}\" />"
    )));
    assert!(html.contains("<meta property=\"og:type\" content=\"book\" />"));
    assert!(html.contains("<meta property=\"og:site_name\" content=\"Bibliothek\" />"));
    assert!(html.contains("<meta property=\"og:title\" content=\"Der Wüstenplanet · Frank Herbert\" />"));
    assert!(html.contains("<meta property=\"og:description\" content=\"Ein Klassiker über Arrakis &amp; Gewürz.\" />"));
    assert!(html.contains(&format!(
        "<meta property=\"og:url\" content=\"https://bib.example.org/u/moritz/book/{bid}\" />"
    )));
    assert!(html.contains(&format!(
        "<meta property=\"og:image\" content=\"https://bib.example.org/api/public/covers/{bid}?v=1&amp;size=full\" />"
    )));
    assert!(html.contains("<meta property=\"og:image:alt\" content=\"Cover von Der Wüstenplanet\" />"));
    assert!(html.contains("<meta name=\"twitter:card\" content=\"summary_large_image\" />"));
    assert!(html.contains("<meta name=\"robots\" content=\"noindex, nofollow\" />"));
    assert!(!html.contains("META_HEAD_START"));
    assert!(!html.contains("META_HEAD_END"));

    let _ = std::fs::remove_dir_all(&state.config.data_dir);
}

#[tokio::test]
async fn public_book_page_cover_fallback_and_description_truncation() {
    let (state, u1, _u2) = test_state().await;
    let long_desc = "Wort ".repeat(60);
    let bid = insert_test_book(
        &state.db,
        u1,
        "Ohne Cover",
        &[],
        Some(&long_desc),
        false,
    )
    .await;

    let resp = serve_public_book_page(
        State(state.clone()),
        Path(("moritz".into(), bid.clone())),
        HeaderMap::new(),
    )
    .await;
    let html = response_html(resp).await;

    assert!(html.contains("<title>Ohne Cover · Moritz · Bibliothek</title>"));
    assert!(html.contains("<meta property=\"og:title\" content=\"Ohne Cover\" />"));
    assert!(html.contains("<meta property=\"og:image\" content=\"/icons/icon-512.png\" />"));
    assert!(html.contains(&format!("<link rel=\"canonical\" href=\"/u/moritz/book/{bid}\" />")));
    assert!(html.contains("<meta name=\"twitter:card\" content=\"summary\" />"));
    assert!(html.contains("...\" />"));

    // Book without description uses fallback sentence.
    let bid_nodesc = insert_test_book(&state.db, u1, "Kurz", &["A. Autor"], None, false).await;
    let resp2 = serve_public_book_page(
        State(state.clone()),
        Path(("moritz".into(), bid_nodesc)),
        HeaderMap::new(),
    )
    .await;
    let html2 = response_html(resp2).await;
    assert!(html2.contains(
        "<meta name=\"description\" content=\"Kurz von A. Autor in der öffentlichen Bibliothek von Moritz.\" />"
    ));

    let _ = std::fs::remove_dir_all(&state.config.data_dir);
}

#[tokio::test]
async fn public_book_page_hides_private_unshared_and_cross_user_books() {
    let (state, u1, u2) = test_state().await;
    let now = now_iso();

    let b_priv = insert_test_book(
        &state.db,
        u1,
        "Geheimes Tagebuch",
        &["Privat Autor"],
        Some("Geheime Beschreibung"),
        true,
    )
    .await;
    sqlx::query(
        "INSERT INTO reading_states (user_id, book_id, status, is_private, updated_at)
         VALUES (?, ?, 'read', 1, ?)",
    )
    .bind(u1)
    .bind(&b_priv)
    .bind(&now)
    .execute(&state.db)
    .await
    .unwrap();

    let b_nonwish = insert_test_book(
        &state.db,
        u2,
        "Annas Bestandsbuch",
        &["Anna Autor"],
        Some("Nur im Bestand"),
        true,
    )
    .await;
    let b_wish = insert_test_book(
        &state.db,
        u2,
        "Annas Wunschbuch",
        &["Wunsch Autor"],
        Some("Auf Wunschliste"),
        false,
    )
    .await;
    let wl_u2 = shelves::ensure_default_wishlist(&state.db, u2).await.unwrap();
    sqlx::query("INSERT INTO shelf_books (shelf_id, book_id, added_at) VALUES (?, ?, ?)")
        .bind(&wl_u2)
        .bind(&b_wish)
        .bind(&now)
        .execute(&state.db)
        .await
        .unwrap();

    // Private book of u1 -> generic HTML, zero leak.
    let html_priv = response_html(
        serve_public_book_page(
            State(state.clone()),
            Path(("moritz".into(), b_priv.clone())),
            HeaderMap::new(),
        )
        .await,
    )
    .await;
    assert!(!html_priv.contains("Geheimes Tagebuch"));
    assert!(!html_priv.contains("Privat Autor"));
    assert!(!html_priv.contains("Geheime Beschreibung"));
    assert!(!html_priv.contains(&b_priv));
    assert!(!html_priv.contains("og:image"));
    assert!(html_priv.contains("<title>Bibliothek · E-Book-Archiv & Lesestatistik</title>"));

    // Cross-user access: u2's book under u1's URL -> generic HTML, zero leak.
    let html_cross = response_html(
        serve_public_book_page(
            State(state.clone()),
            Path(("moritz".into(), b_nonwish.clone())),
            HeaderMap::new(),
        )
        .await,
    )
    .await;
    assert!(!html_cross.contains("Annas Bestandsbuch"));
    assert!(!html_cross.contains(&b_nonwish));

    // u2 with only public_wishlist=1, public_profile=0: non-wishlist book is hidden, wishlist book is visible.
    sqlx::query("UPDATE users SET public_profile = 0, public_wishlist = 1 WHERE id = ?")
        .bind(u2)
        .execute(&state.db)
        .await
        .unwrap();
    let html_nonwish = response_html(
        serve_public_book_page(
            State(state.clone()),
            Path(("anna".into(), b_nonwish.clone())),
            HeaderMap::new(),
        )
        .await,
    )
    .await;
    assert!(!html_nonwish.contains("Annas Bestandsbuch"));
    assert!(!html_nonwish.contains(&b_nonwish));

    let html_wish = response_html(
        serve_public_book_page(
            State(state.clone()),
            Path(("anna".into(), b_wish.clone())),
            HeaderMap::new(),
        )
        .await,
    )
    .await;
    assert!(html_wish.contains("Annas Wunschbuch"));

    // Completely unshared user (public_profile=0, public_wishlist=0) -> wishlist book hidden too.
    sqlx::query("UPDATE users SET public_profile = 0, public_wishlist = 0 WHERE id = ?")
        .bind(u2)
        .execute(&state.db)
        .await
        .unwrap();
    let html_unshared = response_html(
        serve_public_book_page(
            State(state.clone()),
            Path(("anna".into(), b_wish.clone())),
            HeaderMap::new(),
        )
        .await,
    )
    .await;
    assert!(!html_unshared.contains("Annas Wunschbuch"));
    assert!(!html_unshared.contains(&b_wish));
    assert!(!html_unshared.contains("og:title"));

    let _ = std::fs::remove_dir_all(&state.config.data_dir);
}

#[tokio::test]
async fn public_book_page_escapes_xss_and_rejects_malicious_host() {
    let (state, u1, _u2) = test_state().await;
    let bid = insert_test_book(
        &state.db,
        u1,
        "Test \"<script>alert(1)</script>\" & 'Mehr'",
        &["A\"<B>&'C'"],
        Some("Text mit \"Anführungszeichen\" & <img src=x onerror=alert(1)> 'Test'"),
        true,
    )
    .await;

    let mut headers = HeaderMap::new();
    headers.insert(header::HOST, "evil.com\" onmouseover=\"alert(1)".parse().unwrap());
    headers.insert("x-forwarded-proto", "https".parse().unwrap());

    let html = response_html(
        serve_public_book_page(
            State(state.clone()),
            Path(("moritz".into(), bid.clone())),
            headers,
        )
        .await,
    )
    .await;

    assert!(!html.contains("evil.com"));
    assert!(!html.contains("onmouseover"));
    assert!(!html.contains("<script>alert(1)</script>"));
    assert!(!html.contains("<img src=x"));
    assert!(html.contains("&lt;script&gt;alert(1)&lt;/script&gt;"));
    assert!(html.contains("&quot;"));
    assert!(html.contains("&#39;"));
    assert!(html.contains(&format!("<link rel=\"canonical\" href=\"/u/moritz/book/{bid}\" />")));
    assert!(html.contains(&format!(
        "<meta property=\"og:image\" content=\"/api/public/covers/{bid}?v=1&amp;size=full\" />"
    )));

    let _ = std::fs::remove_dir_all(&state.config.data_dir);
}

#[test]
fn derive_origin_ignores_spoofed_x_forwarded_host_when_host_present() {
    let mut headers = HeaderMap::new();
    headers.insert(header::HOST, "bib.example.org".parse().unwrap());
    headers.insert("x-forwarded-host", "evil.attacker.invalid".parse().unwrap());
    headers.insert("x-forwarded-proto", "https".parse().unwrap());

    assert_eq!(derive_origin(&headers).as_deref(), Some("https://bib.example.org"));

    // Falls back to X-Forwarded-Host only when Host is absent.
    let mut no_host = HeaderMap::new();
    no_host.insert("x-forwarded-host", "fallback.example.org".parse().unwrap());
    no_host.insert("x-forwarded-proto", "https".parse().unwrap());
    assert_eq!(derive_origin(&no_host).as_deref(), Some("https://fallback.example.org"));
}
