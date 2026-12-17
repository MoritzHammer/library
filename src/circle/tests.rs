mod catalog;
mod feed;
mod group_reads;
mod requests;

use sqlx::SqlitePool;

use crate::{
    books,
    state::AppState,
    util::{new_id, now_iso},
};

use super::*;

use crate::books::BookInput;

async fn create_user(db: &SqlitePool, username: &str, display_name: &str) -> i64 {
    sqlx::query_scalar(
        "INSERT INTO users (username, display_name) VALUES (?, ?) RETURNING id",
    )
    .bind(username)
    .bind(display_name)
    .fetch_one(db)
    .await
    .unwrap()
}

async fn add_book_with_file(
    state: &AppState,
    owner_id: i64,
    title: &str,
    isbn13: Option<&str>,
    ownership: &str,
    with_file: bool,
) -> String {
    let input = BookInput {
        title: title.to_string(),
        authors: vec!["Frank Herbert".to_string()],
        isbn13: isbn13.map(str::to_string),
        genres: vec!["Sci-Fi".to_string()],
        ..Default::default()
    };
    let mut tx = state.db.begin().await.unwrap();
    let bid = books::insert(&mut tx, &input, owner_id).await.unwrap();
    tx.commit().await.unwrap();

    if ownership != "none" {
        books::set_ownership(&state.db, owner_id, &bid, ownership)
            .await
            .unwrap();
    }

    if with_file {
        let fid = new_id();
        let rel = format!("{bid}/{fid}.epub");
        let full = state.config.books_dir().join(&rel);
        tokio::fs::create_dir_all(full.parent().unwrap()).await.unwrap();
        tokio::fs::write(&full, b"PK\x03\x04dummy-epub-content").await.unwrap();
        sqlx::query(
            "INSERT INTO book_files (id, book_id, format, file_path, original_name, file_size, sha256, uploaded_by, uploaded_at)
             VALUES (?, ?, 'epub', ?, 'dune.epub', 22, ?, ?, ?)",
        )
        .bind(&fid)
        .bind(&bid)
        .bind(&rel)
        .bind(format!("sha-{bid}"))
        .bind(owner_id)
        .bind(now_iso())
        .execute(&state.db)
        .await
        .unwrap();
    }

    // Write dummy cover
    let cover_path = state.config.covers_dir().join(format!("{bid}.jpg"));
    tokio::fs::write(&cover_path, b"\xFF\xD8\xFFdummy-jpg").await.unwrap();
    sqlx::query("UPDATE books SET has_cover = 1, cover_version = 1 WHERE id = ?")
        .bind(&bid)
        .execute(&state.db)
        .await
        .unwrap();

    bid
}
