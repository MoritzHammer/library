use super::*;
use crate::test_support::test_state;

async fn book(db: &SqlitePool, owner: i64, id: &str, author: &str, series: Option<(&str, f64)>) {
    sqlx::query("INSERT INTO books (id, title, authors, series, series_index, page_count, added_by, has_cover) VALUES (?, ?, ?, ?, ?, 300, ?, 1)")
        .bind(id)
        .bind(format!("Titel {id}"))
        .bind(serde_json::json!([author]).to_string())
        .bind(series.map(|s| s.0))
        .bind(series.map(|s| s.1))
        .bind(owner)
        .execute(db)
        .await
        .unwrap();
    sqlx::query("INSERT OR IGNORE INTO genres (name) VALUES ('Roman')").execute(db).await.unwrap();
    sqlx::query("INSERT INTO book_genres (book_id, genre_id) SELECT ?, id FROM genres WHERE name = 'Roman'").bind(id).execute(db).await.unwrap();
}

async fn read(db: &SqlitePool, user: i64, id: &str, day: &str, rating: Option<i64>, private: bool) {
    sqlx::query("INSERT INTO reading_states (user_id, book_id, status, finished_at, rating, is_private) VALUES (?, ?, 'read', ?, ?, ?)")
        .bind(user)
        .bind(id)
        .bind(day)
        .bind(rating)
        .bind(private)
        .execute(db)
        .await
        .unwrap();
}

async fn exec(db: &SqlitePool, sql: &'static str, user: i64) {
    sqlx::query(sql).bind(user).execute(db).await.unwrap();
}

fn user(id: i64) -> Extension<CurrentUser> {
    Extension(CurrentUser { id, username: "x".into(), display_name: None })
}

async fn ids(db: &SqlitePool, user: i64, what: &str) -> Vec<String> {
    shelf(db, user, what, |_| String::new()).await.unwrap().items.into_iter().map(|i| i.id).collect()
}

async fn share(state: &AppState, who: i64, what: &str, expires_days: Option<i64>) -> AppResult<Link> {
    create_handler(State(state.clone()), user(who), Json(CreateIn { what: what.into(), expires_days })).await.map(|Json(l)| l)
}

/// Moritz: drei Bände einer Reihe, zwei 2026 gelesen, eines davon privat. Anna hat ein eigenes Buch.
async fn setup(tag: &str) -> (AppState, i64, i64) {
    let (state, uid) = test_state(tag).await;
    let db = &state.db;
    let anna: i64 = sqlx::query_scalar("INSERT INTO users (username, display_name) VALUES ('anna', 'Anna <b>') RETURNING id").fetch_one(db).await.unwrap();
    for (id, nr) in [("b", 2.0), ("a", 1.0), ("geheim", 3.0)] {
        book(db, uid, id, "Frank Herbert", Some(("Dune", nr))).await;
    }
    book(db, anna, "fremd", "Andere", None).await;
    read(db, uid, "b", "2026-05-01", Some(10), false).await;
    read(db, uid, "a", "2026-02-01", Some(6), false).await;
    read(db, uid, "geheim", "2026-03-01", Some(10), true).await;
    read(db, anna, "fremd", "2026-03-01", None, false).await;
    exec(db, "INSERT INTO shelves (id, user_id, name, color, is_default, created_at) VALUES ('r1', ?, 'Urlaub', 'ink', 0, '')", uid).await;
    sqlx::query("INSERT INTO shelf_books (shelf_id, book_id, added_at) VALUES ('r1', 'b', ''), ('r1', 'geheim', '')").execute(db).await.unwrap();
    exec(db, "INSERT INTO tags (id, user_id, name, color, created_at) VALUES ('t1', ?, 'Sommer', '#112233', '')", uid).await;
    sqlx::query("INSERT INTO book_tags (tag_id, book_id) VALUES ('t1', 'a')").execute(db).await.unwrap();
    exec(db, "INSERT INTO top_ten (user_id, year, book_id, position) VALUES (?1, 2026, 'b', 1), (?1, 2026, 'geheim', 2), (?1, 2026, 'a', 3)", uid).await;
    (state, uid, anna)
}

#[tokio::test]
async fn every_kind_shows_the_right_books_and_never_private_ones() {
    let (state, uid, anna) = setup("shelf_kinds").await;
    let db = &state.db;
    for (what, want) in [
        ("jahr/2026", &["a", "b"][..]),
        ("jahr/2025", &[]),
        ("top/2026", &["b", "a"]),
        ("gelesen", &["b", "a"]),
        ("lieblinge", &["b"]),
        ("liest", &[]),
        ("alle", &["a", "b"]),
        ("regal/r1", &["b"]),
        ("tag/t1", &["a"]),
        ("reihe/Dune", &["a", "b"]),
        ("autor/Frank Herbert", &["a", "b"]),
        ("genre/Roman", &["a", "b"]),
    ] {
        assert_eq!(ids(db, uid, what).await, want, "{what}");
    }
    for what in ["", "quatsch", "jahr/", "jahr/26", "jahr/+026", "regal/r2", "tag/t2", "notiz/a"] {
        assert!(matches!(shelf(db, uid, what, |_| String::new()).await, Err(AppError::NotFound)), "{what}");
    }
    // Regal und Tag gehören Moritz, Anna erreicht beides nicht.
    for what in ["regal/r1", "tag/t1"] {
        assert!(matches!(shelf(db, anna, what, |_| String::new()).await, Err(AppError::NotFound)), "{what}");
    }
    assert_eq!(ids(db, anna, "alle").await, ["fremd"]);
}

#[tokio::test]
async fn reread_in_one_year_counts_once() {
    let (state, uid, _) = setup("shelf_reread").await;
    let sql = "INSERT INTO reading_sessions (id, user_id, book_id, finished_at, rating, created_at) VALUES ('s1', ?1, 'b', '2026-01-05', 4, ''), ('s2', ?1, 'b', '2024-01-05', 4, '')";
    exec(&state.db, sql, uid).await;
    assert_eq!(ids(&state.db, uid, "jahr/2026").await, ["a", "b"]);
    let old = shelf(&state.db, uid, "jahr/2024", |_| String::new()).await.unwrap();
    assert_eq!(old.items[0].rating, Some(4), "Bewertung des damaligen Durchgangs");
}

#[tokio::test]
async fn choices_list_what_has_books_and_keep_shared_ones() {
    let (state, uid, _) = setup("shelf_choices").await;
    let library = Library::load(&state.db, uid).await.unwrap();
    let all = |shared: &[&str]| -> Vec<(String, usize)> {
        let shared = shared.iter().map(|s| s.to_string()).collect();
        library.choices(&shared).into_iter().flat_map(|g| g.items).map(|c| (c.what, c.count)).collect()
    };
    let has = |list: &[(String, usize)], what: &str| list.iter().find(|c| c.0 == what).map(|c| c.1);
    let plain = all(&[]);
    for (what, count) in [("jahr/2026", 2), ("top/2026", 2), ("gelesen", 2), ("regal/r1", 1), ("tag/t1", 1), ("reihe/Dune", 2)] {
        assert_eq!(has(&plain, what), Some(count), "{what}");
    }
    for what in ["liest", "autor/Frank Herbert", "genre/Roman", "jahr/2025"] {
        assert_eq!(has(&plain, what), None, "{what}");
    }
    let shared = all(&["autor/Frank Herbert", "jahr/2025", "liest"]);
    assert_eq!([has(&shared, "autor/Frank Herbert"), has(&shared, "jahr/2025"), has(&shared, "liest")], [Some(2), Some(0), Some(0)]);
}

#[tokio::test]
async fn links_belong_to_their_owner_and_end_when_removed() {
    let (state, uid, anna) = setup("shelf_links").await;
    let db = &state.db;
    let link = share(&state, uid, "jahr/2026", None).await.unwrap();
    assert_eq!(link.path, format!("/s/r/{}", link.id));
    assert_eq!(share(&state, uid, "jahr/2026", None).await.unwrap().id, link.id, "derselbe Link");
    assert_ne!(share(&state, anna, "jahr/2026", None).await.unwrap().id, link.id);
    assert!(matches!(share(&state, anna, "regal/r1", None).await, Err(AppError::NotFound)));

    let shown = public_shelf(db, &link.id).await.unwrap();
    assert_eq!((shown.owner.as_str(), shown.title.as_str(), shown.mark.as_deref()), ("moritz", "Gelesen", Some("2026")));
    let keys: Vec<String> = serde_json::to_value(&shown.items[0]).unwrap().as_object().unwrap().keys().cloned().collect();
    assert_eq!(keys.iter().map(String::as_str).collect::<HashSet<_>>(), HashSet::from(["id", "title", "by", "size", "rating", "cover", "tone", "month"]), "mehr geht nicht nach außen");

    // Anna kann den Link weder sehen noch zurückziehen.
    assert!(links(db, anna).await.unwrap().iter().all(|l| l.id != link.id));
    assert!(remove_handler(State(state.clone()), user(anna), Path(link.id.clone())).await.is_err());
    assert!(public_shelf(db, &link.id).await.is_ok());
    remove_handler(State(state.clone()), user(uid), Path(link.id.clone())).await.unwrap();
    assert!(public_shelf(db, &link.id).await.is_err());
    assert_ne!(share(&state, uid, "jahr/2026", None).await.unwrap().id, link.id, "neuer Link");
}

#[tokio::test]
async fn expiry_can_change_and_ends_the_link() {
    let (state, uid, _) = setup("shelf_expiry").await;
    let db = &state.db;
    let link = share(&state, uid, "gelesen", Some(7)).await.unwrap();
    assert!(link.expires_at.is_some());
    assert!(share(&state, uid, "gelesen", None).await.unwrap().expires_at.is_some(), "ohne Angabe bleibt der Ablauf");
    assert!(share(&state, uid, "gelesen", Some(0)).await.unwrap().expires_at.is_none());
    assert!(share(&state, uid, "gelesen", Some(999)).await.is_err());
    sqlx::query("UPDATE shelf_shares SET expires_at = '2020-01-01T00:00:00Z'").execute(db).await.unwrap();
    assert!(public_shelf(db, &link.id).await.is_err());
    assert!(links(db, uid).await.unwrap().is_empty());
    let fresh = share(&state, uid, "gelesen", None).await.unwrap();
    assert!(fresh.id != link.id && fresh.expires_at.is_none());
}

#[tokio::test]
async fn deleting_the_shelf_or_tag_ends_its_link() {
    let (state, uid, _) = setup("shelf_deleted").await;
    let db = &state.db;
    share(&state, uid, "regal/r1", None).await.unwrap();
    share(&state, uid, "tag/t1", None).await.unwrap();
    share(&state, uid, "alle", None).await.unwrap();
    shelves::delete_shelf(db, uid, "r1").await.unwrap();
    tags::delete_tag(db, uid, "t1").await.unwrap();
    assert_eq!(links(db, uid).await.unwrap().iter().map(|l| l.what.as_str()).collect::<Vec<_>>(), ["alle"]);
}

#[tokio::test]
async fn page_escapes_names_and_covers_stay_inside_the_shelf() {
    let (state, uid, anna) = setup("shelf_page").await;
    let db = &state.db;
    let link = share(&state, anna, "alle", None).await.unwrap();
    let response = page_handler(State(state.clone()), Path(link.id.clone())).await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()[header::REFERRER_POLICY], "no-referrer");
    let body = axum::body::to_bytes(response.into_body(), 1 << 20).await.unwrap();
    let body = String::from_utf8(body.to_vec()).unwrap();
    assert!(body.contains("Alle Bücher · Anna &lt;b&gt;") && body.contains("1 Buch im Regal") && !body.contains("{{"), "{body}");
    assert_eq!(page_handler(State(state.clone()), Path("gibtsnicht".into())).await.status(), StatusCode::NOT_FOUND);

    let mine = share(&state, uid, "alle", None).await.unwrap();
    std::fs::write(covers::cover_path(&state, "a", false), b"jpeg").unwrap();
    std::fs::write(covers::cover_path(&state, "geheim", false), b"jpeg").unwrap();
    std::fs::write(covers::cover_path(&state, "fremd", false), b"jpeg").unwrap();
    let cover = |id: &str| cover_handler(State(state.clone()), Path((mine.id.clone(), id.to_string())));
    assert!(cover("a").await.is_ok());
    assert!(cover("geheim").await.is_err() && cover("fremd").await.is_err());
    sqlx::query("UPDATE reading_states SET is_private = 1 WHERE book_id = 'a'").execute(db).await.unwrap();
    assert!(cover("a").await.is_err(), "wirkt sofort");
}

#[tokio::test]
async fn year_review_counts_months_and_leaves_private_books_out() {
    let (state, uid, _) = setup("shelf_review").await;
    let db = &state.db;
    let sql = "INSERT INTO reading_sessions (id, user_id, book_id, finished_at, rating, created_at) VALUES ('s1', ?1, 'b', '2026-01-05', 4, '')";
    exec(db, sql, uid).await;
    let year = shelf(db, uid, "jahr/2026", |_| String::new()).await.unwrap();
    let review = year.review.unwrap();
    // „b“ zählt einmal, im Mai. „geheim“ aus dem März fehlt.
    assert_eq!(review.months, [0, 300, 0, 0, 300, 0, 0, 0, 0, 0, 0, 0]);
    assert_eq!(year.items.iter().map(|i| i.month).collect::<Vec<_>>(), [Some(2), Some(5)]);
    assert_eq!((review.favorite.as_deref(), year.order), (Some("b"), "Lesedatum"));
    assert!(shelf(db, uid, "gelesen", |_| String::new()).await.unwrap().review.is_none());
}

#[tokio::test]
async fn covers_give_their_color_until_they_change() {
    let (state, uid, _) = setup("shelf_tones").await;
    let paint = |rgb: [u8; 3]| image::RgbImage::from_pixel(60, 90, image::Rgb(rgb)).save_with_format(covers::cover_path(&state, "a", true), image::ImageFormat::Jpeg).unwrap();
    let tone = || async {
        let found = preview_handler(State(state.clone()), user(uid), Query(What { what: "alle".into() })).await.unwrap().0;
        found.items.into_iter().map(|i| i.tone).collect::<Vec<_>>()
    };
    paint([20, 60, 160]);
    assert_eq!(tone().await, [Some("blue".to_string()), None], "b hat keine Datei");
    paint([200, 30, 30]);
    assert_eq!(tone().await[0].as_deref(), Some("blue"), "gespeichert");
    sqlx::query("UPDATE books SET cover_version = cover_version + 1 WHERE id = 'a'").execute(&state.db).await.unwrap();
    assert_eq!(tone().await[0].as_deref(), Some("red"), "neues Cover");
}

#[tokio::test]
async fn visitors_suggest_books_only_while_the_owner_allows_it() {
    let (state, uid, _) = setup("shelf_tips").await;
    let db = &state.db;
    let link = share(&state, uid, "jahr/2026", None).await.unwrap();
    let send = |token: &str| {
        let tip = Tip { title: "Momo".into(), name: "Uli".into(), by: Some("Michael Ende".into()), message: None, website: None };
        tip_handler(State(state.clone()), ConnectInfo("192.0.2.1:5000".parse().unwrap()), Path(token.to_string()), HeaderMap::new(), Json(tip))
    };
    let found = || sqlx::query_as::<_, (i64, String, String)>("SELECT target_user_id, title, author FROM book_suggestions").fetch_all(db);
    sqlx::query("UPDATE users SET accept_suggestions = 0").execute(db).await.unwrap();
    assert!(send(&link.id).await.is_err() && found().await.unwrap().is_empty());
    sqlx::query("UPDATE users SET accept_suggestions = 1").execute(db).await.unwrap();
    assert!(matches!(send("falsch").await, Err(AppError::NotFound)));
    assert_eq!(send(&link.id).await.unwrap(), StatusCode::NO_CONTENT);
    assert_eq!(found().await.unwrap(), [(uid, "Momo".to_string(), "Michael Ende".to_string())]);
}

#[tokio::test]
async fn second_shelf_belongs_to_the_link_and_opens_only_its_server() {
    let (state, uid, anna) = setup("shelf_partner").await;
    let link = share(&state, uid, "jahr/2026", None).await.unwrap();
    let set = |who: i64, url: &str, mode: &str| change_handler(State(state.clone()), user(who), Path(link.id.clone()), Json(Change { partner: url.into(), mode: mode.into() }));
    for (url, mode) in [("https://a.de; script-src */x", "eins"), ("javascript:alert(1)", "eins"), ("https://a.de/s/r/x", "quatsch")] {
        assert!(set(uid, url, mode).await.is_err(), "{url}");
    }
    assert!(matches!(set(anna, "https://a.de/s/r/x", "eins").await, Err(AppError::NotFound)));
    set(uid, "https://filme.example.org/ext/regal/abc?ordnung=farbe", "vergleich").await.unwrap();
    let shown = partner(&state.db, &link.id).await.unwrap().unwrap();
    assert_eq!((shown.url.as_str(), shown.mode.as_str()), ("https://filme.example.org/ext/regal/abc", "vergleich"));
    assert!(links(&state.db, uid).await.unwrap()[0].partner.is_some());
    let csp = |response: Response| response.headers()[header::CONTENT_SECURITY_POLICY].to_str().unwrap().to_string();
    let page = csp(page_handler(State(state.clone()), Path(link.id.clone())).await);
    assert!(page.contains("connect-src 'self' https://filme.example.org;") && page.ends_with("frame-ancestors 'self'"), "{page}");
    assert!(csp(embed_handler(State(state.clone()), Path(link.id.clone())).await).ends_with("frame-ancestors *"));
    set(uid, "", "eins").await.unwrap();
    assert!(partner(&state.db, &link.id).await.unwrap().is_none());
}

#[tokio::test]
async fn wishes_can_be_reserved_once_and_the_owner_sees_only_how_many() {
    let (state, uid, _) = setup("shelf_gifts").await;
    let db = &state.db;
    let list = shelves::ensure_default_wishlist(db, uid).await.unwrap();
    sqlx::query("UPDATE books SET added_by = ? WHERE id = 'fremd'").bind(uid).execute(db).await.unwrap();
    for id in ["fremd", "geheim"] {
        sqlx::query("INSERT INTO shelf_books (shelf_id, book_id, added_at) VALUES (?, ?, '')").bind(&list).bind(id).execute(db).await.unwrap();
    }
    sqlx::query("UPDATE reading_states SET ownership = 'none'").execute(db).await.unwrap();
    assert_eq!(ids(db, uid, WISHES).await, ["fremd"], "Privates fehlt auch hier");
    let wishes = share(&state, uid, WISHES, None).await.unwrap();
    let year = share(&state, uid, "jahr/2026", None).await.unwrap();

    let reserve = |token: &str, id: &str| {
        let gift = serde_json::from_value(serde_json::json!({ "id": id })).unwrap();
        shelf_gifts::reserve_handler(State(state.clone()), ConnectInfo("192.0.2.1:5000".parse().unwrap()), Path(token.to_string()), HeaderMap::new(), Json(gift))
    };
    for (token, id) in [(&year.id, "a"), (&wishes.id, "geheim"), (&wishes.id, "a")] {
        assert!(matches!(reserve(token, id).await, Err(AppError::NotFound)), "{id}");
    }
    let token = reserve(&wishes.id, "fremd").await.unwrap().0["token"].as_str().unwrap().to_string();
    assert!(reserve(&wishes.id, "fremd").await.is_err(), "schon reserviert");

    let preview = || async { preview_handler(State(state.clone()), user(uid), Query(What { what: WISHES.into() })).await.unwrap().0 };
    let seen = preview().await;
    assert_eq!((seen.gifts, seen.reserved), (true, Some(1)));
    assert!(!serde_json::to_string(&public_shelf(db, &wishes.id).await.unwrap()).unwrap().contains("reserved"), "erst auf Nachfrage");

    let undo = |code: &str| {
        let input = serde_json::from_value(serde_json::json!({ "id": "fremd", "token": code })).unwrap();
        shelf_gifts::undo_handler(State(state.clone()), Path(wishes.id.clone()), Json(input))
    };
    assert!(undo("falsch").await.is_err());
    undo(&token).await.unwrap();
    assert_eq!(preview().await.reserved, Some(0));
}
