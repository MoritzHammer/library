use crate::util::{new_id, now_iso};

use super::*;

#[test]
fn parses_german_and_english_kindle_clippings() {
    let sample = "\u{feff}Der Zauberberg (Thomas Mann)\r\n- Ihre Markierung auf Seite 42 | Position 610-615 | Hinzugefügt am Montag\r\n\r\nDie Zeit hat in Wirklichkeit keine Einschnitte.\r\n==========\r\nDune (Frank Herbert)\r\n- Your Highlight on page 19 | Location 210-212 | Added on Tuesday\r\n\r\nFear is the mind-killer.\r\n==========\r\n";
    let clips = parse_kindle_clippings(sample);
    assert_eq!(clips.len(), 2);
    assert_eq!(clips[0].book_title, "Der Zauberberg");
    assert_eq!(clips[0].page_ref.as_deref(), Some("S. 42"));
    assert!(clips[0].quote_text.contains("Einschnitte"));
    assert_eq!(clips[1].book_title, "Dune");
    assert_eq!(clips[1].page_ref.as_deref(), Some("S. 19"));
    assert_eq!(clips[1].quote_text, "Fear is the mind-killer.");
}

#[test]
fn extracts_author_date_note_and_range() {
    let sample = "Der Zauberberg (Thomas Mann)\n- Ihre Markierung auf Seite 42 | Position 610-615 | Hinzugefügt am Montag, 3. März 2025 14:02:11\n\nDie Zeit hat keine Einschnitte.\n==========\nDer Zauberberg (Thomas Mann)\n- Ihre Notiz bei Position 615 | Hinzugefügt am Montag, 3. März 2025 14:03:00\n\nSchöner Gedanke\n==========\nDune (Frank Herbert)\n- Your Highlight on page 19 | Location 210-212 | Added on Tuesday, March 4, 2025 2:05:09 PM\n\nFear is the mind-killer.\n==========\n";
    let clips = parse_kindle_clippings(sample);
    assert_eq!(clips.len(), 2, "die Notiz wird an die Markierung gehängt");
    assert_eq!(clips[0].author.as_deref(), Some("Thomas Mann"));
    assert_eq!(clips[0].note.as_deref(), Some("Schöner Gedanke"));
    assert_eq!(clips[0].added_at.as_deref(), Some("2025-03-03T14:02:11Z"));
    assert_eq!(clips[1].author.as_deref(), Some("Frank Herbert"));
    assert_eq!(clips[1].added_at.as_deref(), Some("2025-03-04T14:05:09Z"));
}

#[test]
fn keeps_only_the_longest_version_of_an_extended_highlight() {
    let sample = "Dune (Frank Herbert)\n- Your Highlight on page 19 | Location 210-212 | Added on Tuesday, March 4, 2025 2:05:09 PM\n\nFear is the mind-killer.\n==========\nDune (Frank Herbert)\n- Your Highlight on page 19 | Location 210-214 | Added on Tuesday, March 4, 2025 2:06:00 PM\n\nFear is the mind-killer. Fear is the little-death.\n==========\n";
    let clips = parse_kindle_clippings(sample);
    assert_eq!(clips.len(), 1);
    assert!(clips[0].quote_text.contains("little-death"));
}

#[tokio::test]
async fn import_creates_missing_books_only_when_asked() {
    let (state, uid) = crate::test_support::test_state("clip_create").await;
    let sample = "Dune (Frank Herbert)\n- Your Highlight on page 19 | Location 210-212 | Added on Tuesday, March 4, 2025 2:05:09 PM\n\nFear is the mind-killer.\n==========\n";

    let rep = import_kindle_clippings(&state.db, uid, sample, false).await.unwrap();
    assert_eq!((rep.imported, rep.created_books), (0, 0));
    assert_eq!(rep.unmatched_books, vec!["Dune".to_string()]);

    let rep = import_kindle_clippings(&state.db, uid, sample, true).await.unwrap();
    assert_eq!((rep.imported, rep.created_books), (1, 1));
    let quotes = list_quotes(&state.db, uid, None, false, None, None, None, None).await.unwrap();
    assert_eq!(quotes.len(), 1);
    assert_eq!(quotes[0].book_title, "Dune");
    assert_eq!(quotes[0].book_authors, vec!["Frank Herbert".to_string()]);
    assert_eq!(quotes[0].created_at, "2025-03-04T14:05:09Z");
    assert_eq!(quotes[0].source.as_deref(), Some("kindle"));

    // Zweiter Import: Duplikate werden übersprungen, kein zweites Buch.
    let rep = import_kindle_clippings(&state.db, uid, sample, true).await.unwrap();
    assert_eq!((rep.imported, rep.skipped_duplicates, rep.created_books), (0, 1, 0));
}

#[tokio::test]
async fn quote_category_rating_validation_filter_and_sort() {
    let (state, uid) = crate::test_support::test_state("quote_cat_rate").await;
    let mut tx = state.db.begin().await.unwrap();
    let b1 = crate::books::insert(
        &mut tx,
        &crate::books::BookInput { title: "Alpha Buch".into(), ..Default::default() }
            .normalized()
            .unwrap(),
        uid,
    )
    .await
    .unwrap();
    let b2 = crate::books::insert(
        &mut tx,
        &crate::books::BookInput { title: "Beta Buch".into(), ..Default::default() }
            .normalized()
            .unwrap(),
        uid,
    )
    .await
    .unwrap();
    tx.commit().await.unwrap();

    // Reject invalid ratings (0, 11, -1)
    for bad in [0, 11, -1] {
        let err = create_quote(
            &state.db,
            uid,
            &b1,
            QuoteInput {
                quote_text: "Ungültige Bewertung".into(),
                page_ref: None,
                note: None,
                is_favorite: false,
                is_shared: false,
                categories: vec!["Stil".into()],
                rating: Some(bad),
            },
        )
        .await;
        assert!(err.is_err(), "rating {bad} must be rejected");
    }

    let q1 = create_quote(
        &state.db,
        uid,
        &b1,
        QuoteInput {
            quote_text: "Erster Satz".into(),
            page_ref: Some("S. 12".into()),
            note: None,
            is_favorite: false,
            is_shared: false,
            categories: vec!["  Weisheit   pur  ".into(), "Ärger".into(), "ärger".into()],
            rating: Some(9),
        },
    )
    .await
    .unwrap();
    assert_eq!(q1.categories, vec!["Weisheit pur", "Ärger"]);
    assert_eq!(q1.rating, Some(9));
    assert_eq!(q1.source.as_deref(), Some("manual"));

    let q2 = create_quote(
        &state.db,
        uid,
        &b2,
        QuoteInput {
            quote_text: "Zweiter Satz".into(),
            page_ref: None,
            note: None,
            is_favorite: false,
            is_shared: false,
            categories: vec!["Humor".into()],
            rating: Some(6),
        },
    )
    .await
    .unwrap();

    let _q3 = create_quote(
        &state.db,
        uid,
        &b1,
        QuoteInput {
            quote_text: "Ohne Kategorie".into(),
            page_ref: None,
            note: None,
            is_favorite: false,
            is_shared: false,
            categories: vec!["   ".into()],
            rating: None,
        },
    )
    .await
    .unwrap();

    // Distinct categories sorted alphabetically
    let names = |cats: Vec<QuoteCategory>| cats.into_iter().map(|c| (c.name, c.count)).collect::<Vec<_>>();
    let cats = list_quote_categories(&state.db, uid).await.unwrap();
    let stil_leftover = cats.iter().any(|c| c.name == "Stil");
    assert!(!stil_leftover, "abgelehntes Zitat legt keine Kategorie an");
    let id_of = |n: &str| cats.iter().find(|c| c.name == n).unwrap().id;
    let (pur, aerger) = (id_of("Weisheit pur"), id_of("Ärger"));
    assert_eq!(names(list_quote_categories(&state.db, uid).await.unwrap()),
        vec![("Humor".into(), 1), ("Weisheit pur".into(), 1), ("Ärger".into(), 1)]);

    // Filter by category
    let by_cat = list_quotes(&state.db, uid, None, false, None, Some("Weisheit pur"), None, None)
        .await
        .unwrap();
    assert_eq!(by_cat.len(), 1);
    assert_eq!(by_cat[0].id, q1.id);

    // Filter by uncategorized (__none__)
    let uncat = list_quotes(&state.db, uid, None, false, None, Some("__none__"), None, None)
        .await
        .unwrap();
    assert_eq!(uncat.len(), 1);
    assert_eq!(uncat[0].quote_text, "Ohne Kategorie");

    // Filter by min_rating >= 8
    let top = list_quotes(&state.db, uid, None, false, None, None, Some(8), Some("rating"))
        .await
        .unwrap();
    assert_eq!(top.len(), 1);
    assert_eq!(top[0].rating, Some(9));

    // Sort by rating descending (unrated last)
    let by_rating = list_quotes(&state.db, uid, None, false, None, None, None, Some("rating"))
        .await
        .unwrap();
    assert_eq!(by_rating[0].rating, Some(9));
    assert_eq!(by_rating[1].rating, Some(6));
    assert_eq!(by_rating[2].rating, None);

    // Update quote: reject invalid rating, then clear rating and category cleanly
    let bad_patch: QuotePatch = serde_json::from_str(r#"{"rating": 11}"#).unwrap();
    assert!(update_quote(&state.db, uid, &q2.id, bad_patch).await.is_err());

    let clear_patch: QuotePatch = serde_json::from_str(r#"{"categories": [], "rating": null}"#).unwrap();
    let cleared = update_quote(&state.db, uid, &q2.id, clear_patch).await.unwrap();
    assert!(cleared.categories.is_empty());
    assert_eq!(cleared.rating, None);
    // Ohne das Feld bleiben die Kategorien, wie sie sind.
    let kept = update_quote(&state.db, uid, &q1.id, QuotePatch { is_favorite: Some(true), ..Default::default() }).await.unwrap();
    assert_eq!(kept.categories.len(), 2);

    // Eigene Liste: mehrere anlegen, umbenennen, zusammenlegen, löschen.
    add_quote_categories(&state.db, uid, vec!["Trost".into(), "humor".into()]).await.unwrap();
    rename_quote_category(&state.db, uid, pur, "Klugheit".into()).await.unwrap();
    assert_eq!(names(list_quote_categories(&state.db, uid).await.unwrap()),
        vec![("Humor".into(), 0), ("Klugheit".into(), 1), ("Trost".into(), 0), ("Ärger".into(), 1)]);
    rename_quote_category(&state.db, uid, aerger, "KLUGHEIT".into()).await.unwrap();
    assert_eq!(get_quote(&state.db, uid, &q1.id).await.unwrap().categories, vec!["Klugheit"]);
    let other: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES ('anna') RETURNING id").fetch_one(&state.db).await.unwrap();
    assert!(rename_quote_category(&state.db, other, pur, "X".into()).await.is_err());
    assert!(delete_quote_category(&state.db, other, pur).await.is_err());
    delete_quote_category(&state.db, uid, pur).await.unwrap();
    assert!(get_quote(&state.db, uid, &q1.id).await.unwrap().categories.is_empty());
}

#[test]
fn parses_koreader_json_and_lua_sdr_formats() {
    let ko_json = r#"{
        "title": "Dune",
        "author": "Frank Herbert",
        "entries": [
            {
                "text": "Fear is the mind-killer.",
                "note": "Litanei gegen die Angst",
                "chapter": "Kapitel 1",
                "page": 19,
                "time": 1741097109
            }
        ]
    }"#;
    let (title, author, items) = parse_koreader_json(ko_json).unwrap();
    assert_eq!(title.as_deref(), Some("Dune"));
    assert_eq!(author.as_deref(), Some("Frank Herbert"));
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].text, "Fear is the mind-killer.");
    assert_eq!(items[0].note.as_deref(), Some("Litanei gegen die Angst"));
    assert_eq!(items[0].chapter.as_deref(), Some("Kapitel 1"));
    assert_eq!(items[0].page.as_deref(), Some("19"));

    let ko_lua = r#"
-- we can read Lua syntax here!
return {
["doc_props"] = {
    ["authors"] = "Thomas Mann",
    ["title"] = "Der Zauberberg",
},
["annotations"] = {
    [1] = {
        ["chapter"] = "Ankunft",
        ["datetime"] = "2025-03-03 14:02:11",
        ["drawer"] = "lighten",
        ["note"] = "Zeitbegriff",
        ["pageno"] = 42,
        ["pos0"] = "/body/DocFragment[3]/body/p[2]/text().0",
        ["text"] = "Die Zeit hat in Wirklichkeit keine Einschnitte.",
    },
},
}
"#;
    let (ltitle, lauthor, litems) = parse_koreader_lua_sdr(ko_lua);
    assert_eq!(ltitle.as_deref(), Some("Der Zauberberg"));
    assert_eq!(lauthor.as_deref(), Some("Thomas Mann"));
    assert_eq!(litems.len(), 1);
    assert_eq!(litems[0].text, "Die Zeit hat in Wirklichkeit keine Einschnitte.");
    assert_eq!(litems[0].note.as_deref(), Some("Zeitbegriff"));
    assert_eq!(litems[0].chapter.as_deref(), Some("Ankunft"));
    assert_eq!(litems[0].page.as_deref(), Some("42"));
}

#[tokio::test]
async fn sync_koreader_highlights_matches_hash_deduplicates_updates_and_isolates_users() {
    let (state, uid1) = crate::test_support::test_state("ko_hl_sync").await;
    let uid2: i64 = sqlx::query_scalar(
        "INSERT INTO users (username, display_name) VALUES ('ben', 'Ben') RETURNING id",
    )
    .fetch_one(&state.db)
    .await
    .unwrap();

    let mut tx = state.db.begin().await.unwrap();
    let b1 = crate::books::insert(
        &mut tx,
        &crate::books::BookInput { title: "Dune".into(), ..Default::default() }
            .normalized()
            .unwrap(),
        uid1,
    )
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO book_files (id, book_id, format, file_path, original_name, file_size, sha256, koreader_hash, uploaded_at)
         VALUES (?, ?, 'epub', 'dune.epub', 'dune.epub', 1024, 'sha1', 'abc123hash', ?)",
    )
    .bind(new_id())
    .bind(&b1)
    .bind(now_iso())
    .execute(&mut *tx)
    .await
    .unwrap();
    tx.commit().await.unwrap();

    let hl = vec![KoreaderHighlightInput {
        text: "Fear is the mind-killer.".into(),
        note: Some("Erste Notiz".into()),
        chapter: Some("Kapitel 1".into()),
        page: Some("19".into()),
        pos0: Some("/body/p[1]".into()),
        datetime: Some("2025-03-04 14:05:09".into()),
        external_id: Some("ext-1".into()),
        category: Some("Merken".into()),
        rating: None,
    }];

    // 1. First sync imports 1 highlight matched by koreader_hash
    let rep1 = sync_koreader_highlights(&state.db, uid1, "abc123hash", None, None, &hl)
        .await
        .unwrap();
    assert_eq!((rep1.imported, rep1.updated, rep1.skipped), (1, 0, 0));
    assert_eq!(rep1.book_id.as_deref(), Some(b1.as_str()));

    // 2. Identical second sync deduplicates completely
    let rep2 = sync_koreader_highlights(&state.db, uid1, "abc123hash", None, None, &hl)
        .await
        .unwrap();
    assert_eq!((rep2.imported, rep2.updated, rep2.skipped), (0, 0, 1));

    // 3. Updated note triggers update, not duplicate
    let mut hl_upd = hl.clone();
    hl_upd[0].note = Some("Aktualisierte Notiz".into());
    let rep3 = sync_koreader_highlights(&state.db, uid1, "abc123hash", None, None, &hl_upd)
        .await
        .unwrap();
    assert_eq!((rep3.imported, rep3.updated, rep3.skipped), (0, 1, 0));

    let qs1 = list_quotes(&state.db, uid1, None, false, None, None, None, None).await.unwrap();
    assert_eq!(qs1.len(), 1);
    assert_eq!(qs1[0].note.as_deref(), Some("Aktualisierte Notiz"));
    assert_eq!(qs1[0].page_ref.as_deref(), Some("Kapitel 1 · S. 19"));
    assert_eq!(qs1[0].source.as_deref(), Some("koreader"));

    // 4. User 2 does NOT match User 1's book via koreader_hash (strict multi-user isolation)
    let rep_u2 = sync_koreader_highlights(&state.db, uid2, "abc123hash", None, None, &hl)
        .await
        .unwrap();
    assert!(rep_u2.unmatched);
    assert_eq!(rep_u2.book_id, None);
    assert_eq!(rep_u2.imported, 0);
}
