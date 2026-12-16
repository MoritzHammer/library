use crate::util::new_id;

use super::*;
use crate::reader::analyze_chapter;
use crate::state::AppState;

async fn book_with_epub(state: &AppState, uid: i64, title: &str) -> (String, String) {
    let mut tx = state.db.begin().await.unwrap();
    let book_id = crate::books::insert(
        &mut tx,
        &crate::books::BookInput { title: title.into(), ..Default::default() }.normalized().unwrap(),
        uid,
    )
    .await
    .unwrap();
    let file_id = new_id();
    sqlx::query(
        "INSERT INTO book_files (id, book_id, format, file_path, original_name, file_size, sha256)
         VALUES (?, ?, 'epub', 'x.epub', 'x.epub', 1, ?)",
    )
    .bind(&file_id)
    .bind(&book_id)
    .bind(new_id())
    .execute(&mut *tx)
    .await
    .unwrap();
    tx.commit().await.unwrap();
    (book_id, file_id)
}

fn input(file_id: &str, chapter_idx: i64, text: &str, offset: i64, color: Option<&str>) -> ReaderHighlightInput {
    ReaderHighlightInput {
        file_id: file_id.into(),
        chapter_idx,
        text: text.into(),
        offset: Some(offset),
        before: Some("Am Anfang ".into()),
        after: Some(" am Ende".into()),
        color: color.map(str::to_string),
        note: None,
        category: None,
        range_start: None,
        range_end: None,
    }
}

const CHAPTER: &str = "<p>Am Anfang steht Grüße 😀 und dann mehr Text am Ende.</p>";

#[tokio::test]
async fn create_marks_text_dedupes_and_keeps_existing_note() {
    let (state, uid) = crate::test_support::test_state("reader_hl_create").await;
    let (book, file) = book_with_epub(&state, uid, "Hl Buch").await;
    let text = analyze_chapter(CHAPTER).chars;

    let mut inp = input(&file, 0, "Grüße 😀", 12, Some("green"));
    inp.note = Some("Meine Notiz".into());
    let (q, created) = create_reader_highlight(&state.db, uid, &book, inp, &text).await.unwrap();
    assert!(created);
    assert_eq!(q.source.as_deref(), Some("reader"));
    assert_eq!(q.color.as_deref(), Some("green"));
    assert_eq!(q.chapter_idx, Some(0));
    assert_eq!(q.file_id.as_deref(), Some(file.as_str()));

    // Gleicher Text im selben Buch: kein zweiter Eintrag, Notiz bleibt.
    let mut again = input(&file, 0, "Grüße 😀", 12, Some("pink"));
    again.note = Some("Neu".into());
    let (q2, created2) = create_reader_highlight(&state.db, uid, &book, again, &text).await.unwrap();
    assert!(!created2);
    assert_eq!(q2.id, q.id);
    assert_eq!(q2.note.as_deref(), Some("Meine Notiz"));
    assert_eq!(q2.color.as_deref(), Some("green"));
    let all = list_for_book(&state.db, uid, &book).await.unwrap();
    assert_eq!(all.len(), 1);

    // Markierung liegt im Kapiteltext an der richtigen Stelle.
    let ranges = reader_mark_ranges(&state.db, uid, &book, &file, 0, &text).await.unwrap();
    assert_eq!(ranges.len(), 1);
    let s: String = text[ranges[0].start..ranges[0].end].iter().collect();
    assert_eq!(s, "Grüße 😀");
}

#[tokio::test]
async fn create_rejects_unknown_text_bad_color_and_empty_selection() {
    let (state, uid) = crate::test_support::test_state("reader_hl_reject").await;
    let (book, file) = book_with_epub(&state, uid, "Reject Buch").await;
    let text = analyze_chapter(CHAPTER).chars;

    let missing = create_reader_highlight(&state.db, uid, &book, input(&file, 0, "Nicht da", 0, None), &text).await;
    assert!(missing.is_err());
    let bad_color = create_reader_highlight(&state.db, uid, &book, input(&file, 0, "Grüße", 12, Some("rot")), &text).await;
    assert!(bad_color.is_err());
    let empty = create_reader_highlight(&state.db, uid, &book, input(&file, 0, "   ", 0, None), &text).await;
    assert!(empty.is_err());
    assert!(list_for_book(&state.db, uid, &book).await.unwrap().is_empty());
}

#[tokio::test]
async fn highlights_are_private_and_deletable_from_both_places() {
    let (state, uid) = crate::test_support::test_state("reader_hl_iso").await;
    let other: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES ('anna') RETURNING id")
        .fetch_one(&state.db)
        .await
        .unwrap();
    let (book, file) = book_with_epub(&state, uid, "Iso Buch").await;
    let text = analyze_chapter(CHAPTER).chars;
    let (q, _) = create_reader_highlight(&state.db, uid, &book, input(&file, 0, "Grüße", 12, None), &text)
        .await
        .unwrap();
    assert_eq!(q.color.as_deref(), Some("yellow"));

    // Fremder Nutzer sieht und löscht nichts.
    assert!(list_quotes(&state.db, other, None, false, None, None, None, None).await.unwrap().is_empty());
    assert!(reader_anchor_list(&state.db, other, &book, &file).await.is_err());
    assert!(delete_quote(&state.db, other, &q.id).await.is_err());
    assert_eq!(list_for_book(&state.db, uid, &book).await.unwrap().len(), 1);

    // Farbe ändern, dann löschen (wirkt auf denselben Eintrag).
    let patched = update_quote(
        &state.db,
        uid,
        &q.id,
        QuotePatch { color: Some(Some("blue".into())), ..Default::default() },
    )
    .await
    .unwrap();
    assert_eq!(patched.color.as_deref(), Some("blue"));
    assert!(update_quote(
        &state.db,
        uid,
        &q.id,
        QuotePatch { color: Some(Some("rot".into())), ..Default::default() },
    )
    .await
    .is_err());
    delete_quote(&state.db, uid, &q.id).await.unwrap();
    assert!(list_for_book(&state.db, uid, &book).await.unwrap().is_empty());
    assert!(reader_mark_ranges(&state.db, uid, &book, &file, 0, &text).await.unwrap().is_empty());
}

#[tokio::test]
async fn koreader_import_matches_reader_highlight_without_losing_note() {
    let (state, uid) = crate::test_support::test_state("reader_hl_koreader").await;
    let (book, file) = book_with_epub(&state, uid, "Import Buch").await;
    let text = analyze_chapter(CHAPTER).chars;
    let mut inp = input(&file, 0, "Grüße", 12, Some("green"));
    inp.note = Some("Reader-Notiz".into());
    let (q, _) = create_reader_highlight(&state.db, uid, &book, inp, &text).await.unwrap();

    // KOReader-Import ohne Notiz: gleicher Text wird zugeordnet, Notiz bleibt.
    let hl: KoreaderHighlightInput = serde_json::from_value(serde_json::json!({ "text": "Grüße" })).unwrap();
    let report = sync_koreader_highlights(&state.db, uid, "import.epub", Some("Import Buch"), None, &[hl])
        .await
        .unwrap();
    assert_eq!(report.imported, 0);
    let after = get_quote(&state.db, uid, &q.id).await.unwrap();
    assert_eq!(after.note.as_deref(), Some("Reader-Notiz"));
    assert_eq!(after.color.as_deref(), Some("green"));
    assert_eq!(list_for_book(&state.db, uid, &book).await.unwrap().len(), 1);
}
