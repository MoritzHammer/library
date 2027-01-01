use std::net::SocketAddr;

use axum::{
    extract::{ConnectInfo, Extension, Path, State},
    http::{HeaderMap, StatusCode},
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::{FromRow, SqlitePool};

use crate::{
    auth::CurrentUser,
    books::{self, BookInput},
    covers,
    error::{AppError, AppResult},
    shelves,
    state::AppState,
    util::{clean, new_id, normalize_isbn, now_iso},
};

use super::*;

#[derive(Debug, Default, Deserialize)]
pub struct SubmitSuggestionInput {
    pub target_username: String,
    pub suggester_name: String,
    pub title: String,
    #[serde(default)]
    pub author: Option<String>,
    #[serde(default)]
    pub isbn: Option<String>,
    #[serde(default)]
    pub cover_url: Option<String>,
    #[serde(default)]
    pub page_count: Option<i64>,
    #[serde(default)]
    pub publisher: Option<String>,
    #[serde(default)]
    pub published_date: Option<String>,
    #[serde(default)]
    pub message: Option<String>,
    /// Anti-spam honeypot field (must remain empty).
    #[serde(default)]
    pub website: Option<String>,
}

pub async fn create_suggestion_in_db(
    db: &SqlitePool,
    input: SubmitSuggestionInput,
) -> AppResult<SuggestionRecord> {
    if input.website.as_deref().is_some_and(|w| !w.trim().is_empty()) {
        return Err(AppError::bad("Ungültige Anfrage."));
    }

    let suggester_name = input.suggester_name.trim().to_string();
    if suggester_name.chars().count() < 2 || suggester_name.chars().count() > 80 {
        return Err(AppError::bad(
            "Bitte gib deinen Namen an (2 bis 80 Zeichen), um einen Vorschlag einzureichen.",
        ));
    }

    let title = input.title.trim().to_string();
    if title.is_empty() || title.chars().count() > 200 {
        return Err(AppError::bad("Bitte gib einen gültigen Buchtitel an."));
    }

    let target: UserRow = sqlx::query_as(
        "SELECT id, username, display_name, public_profile, public_reading, public_wishlist, accept_suggestions
         FROM users WHERE username = ? COLLATE NOCASE",
    )
    .bind(input.target_username.trim())
    .fetch_optional(db)
    .await?
    .ok_or_else(|| AppError::bad("Der gewählte Benutzer existiert nicht."))?;

    if !target.accept_suggestions {
        return Err(AppError::bad("Dieser Benutzer nimmt aktuell keine Buchvorschläge an."));
    }

    let author = clean(input.author).map(|s| s.chars().take(160).collect::<String>());
    let isbn13 = clean(input.isbn)
        .as_deref()
        .and_then(normalize_isbn)
        .map(|(i13, _)| i13);
    let cover_url = clean(input.cover_url).filter(|u| u.starts_with("http://") || u.starts_with("https://"));
    let page_count = input.page_count.filter(|&p| (1..=50_000).contains(&p));
    let publisher = clean(input.publisher).map(|s| s.chars().take(120).collect::<String>());
    let published_date = clean(input.published_date).map(|s| s.chars().take(32).collect::<String>());
    let message = clean(input.message).map(|s| s.chars().take(600).collect::<String>());

    let id = new_id();
    let now = now_iso();
    sqlx::query(
        "INSERT INTO book_suggestions
            (id, target_user_id, suggester_name, title, author, isbn13, cover_url, page_count,
             publisher, published_date, message, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)",
    )
    .bind(&id)
    .bind(target.id)
    .bind(&suggester_name)
    .bind(&title)
    .bind(&author)
    .bind(&isbn13)
    .bind(&cover_url)
    .bind(page_count)
    .bind(&publisher)
    .bind(&published_date)
    .bind(&message)
    .bind(&now)
    .execute(db)
    .await?;

    Ok(SuggestionRecord {
        id,
        suggester_name,
        title,
        author,
        isbn13,
        cover_url,
        page_count,
        publisher,
        published_date,
        message,
        status: "pending".into(),
        accepted_book_id: None,
        created_at: now,
        resolved_at: None,
    })
}

pub async fn submit_suggestion(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(input): Json<SubmitSuggestionInput>,
) -> AppResult<(StatusCode, Json<SuggestionRecord>)> {
    let ip = client_ip_key(&state, &headers, peer);
    check_rate_limit(&state, &ip).await?;
    let created = create_suggestion_in_db(&state.db, input).await?;
    Ok((StatusCode::CREATED, Json(created)))
}

// ─── AUTHENTICATED SUGGESTION INBOX & USER PROFILE SETTINGS ───

#[derive(Debug, Serialize, FromRow)]
pub struct SuggestionRecord {
    pub id: String,
    pub suggester_name: String,
    pub title: String,
    pub author: Option<String>,
    pub isbn13: Option<String>,
    pub cover_url: Option<String>,
    pub page_count: Option<i64>,
    pub publisher: Option<String>,
    pub published_date: Option<String>,
    pub message: Option<String>,
    pub status: String,
    pub accepted_book_id: Option<String>,
    pub created_at: String,
    pub resolved_at: Option<String>,
}

pub async fn list_my_suggestions(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
) -> AppResult<Json<Vec<SuggestionRecord>>> {
    let rows: Vec<SuggestionRecord> = sqlx::query_as(
        "SELECT id, suggester_name, title, author, isbn13, cover_url, page_count,
                publisher, published_date, message, status, accepted_book_id, created_at, resolved_at
         FROM book_suggestions
         WHERE target_user_id = ?
         ORDER BY CASE status WHEN 'pending' THEN 0 WHEN 'accepted' THEN 1 ELSE 2 END, created_at DESC",
    )
    .bind(user.id)
    .fetch_all(&state.db)
    .await?;
    Ok(Json(rows))
}

#[derive(Debug, Deserialize)]
pub struct AcceptSuggestionBody {
    #[serde(default = "default_true")]
    pub add_to_wishlist: bool,
    #[serde(default)]
    pub ownership: Option<String>,
}

fn default_true() -> bool {
    true
}

pub async fn accept_suggestion_in_db(
    state: &AppState,
    user_id: i64,
    suggestion_id: &str,
    body: AcceptSuggestionBody,
) -> AppResult<Value> {
    let row: SuggestionRecord = sqlx::query_as(
        "SELECT id, suggester_name, title, author, isbn13, cover_url, page_count,
                publisher, published_date, message, status, accepted_book_id, created_at, resolved_at
         FROM book_suggestions WHERE id = ? AND target_user_id = ?",
    )
    .bind(suggestion_id)
    .bind(user_id)
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;

    let authors: Vec<String> = row
        .author
        .as_deref()
        .unwrap_or("")
        .split([',', ';'])
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect();

    let existing_id = books::find_duplicate(&state.db, user_id, &row.title, &authors, row.isbn13.as_deref()).await?;

    let book_id = if let Some(id) = existing_id {
        id
    } else {
        let input = BookInput {
            title: row.title.clone(),
            authors,
            isbn13: row.isbn13.clone(),
            publisher: row.publisher.clone(),
            published_date: row.published_date.clone(),
            page_count: row.page_count,
            page_count_source: row.page_count.map(|_| "metadata".into()),
            cover_url: row.cover_url.clone(),
            ..Default::default()
        }
        .normalized()?;
        let mut tx = crate::util::begin_write(&state.db).await?;
        let id = books::insert(&mut tx, &input, user_id).await?;
        tx.commit().await?;

        let st = state.clone();
        let bid = id.clone();
        let preferred: Vec<String> = row.cover_url.clone().into_iter().collect();
        let title_clone = row.title.clone();
        let first_author = input.authors.first().cloned();
        let isbn_clone = row.isbn13.clone();
        tokio::spawn(async move {
            let _ = covers::resolve_and_store_cover(
                &st,
                &bid,
                &preferred,
                &title_clone,
                first_author.as_deref(),
                isbn_clone.as_deref(),
            )
            .await;
        });
        id
    };

    if let Some(ref own) = body.ownership {
        if !own.trim().is_empty() && own != "none" {
            let _ = books::set_ownership(&state.db, user_id, &book_id, own).await;
        }
    }
    if body.add_to_wishlist {
        let wl_id = shelves::ensure_default_wishlist(&state.db, user_id).await?;
        let _ = sqlx::query(
            "INSERT OR IGNORE INTO shelf_books (shelf_id, book_id, added_at) VALUES (?, ?, ?)",
        )
        .bind(&wl_id)
        .bind(&book_id)
        .bind(now_iso())
        .execute(&state.db)
        .await;
    }

    // Store who recommended the book in notes if the user has no notes yet.
    let rec_note = match row.message.as_deref() {
        Some(m) => format!("Empfohlen von {}: {}", row.suggester_name, m),
        None => format!("Empfohlen von {}", row.suggester_name),
    };
    let _ = sqlx::query(
        "INSERT INTO reading_states (user_id, book_id, status, notes, updated_at)
         VALUES (?, ?, 'unread', ?, ?)
         ON CONFLICT(user_id, book_id) DO UPDATE SET
            notes = COALESCE(reading_states.notes, excluded.notes),
            updated_at = excluded.updated_at",
    )
    .bind(user_id)
    .bind(&book_id)
    .bind(&rec_note)
    .bind(now_iso())
    .execute(&state.db)
    .await;

    sqlx::query(
        "UPDATE book_suggestions SET status = 'accepted', accepted_book_id = ?, resolved_at = ?
         WHERE id = ? AND target_user_id = ?",
    )
    .bind(&book_id)
    .bind(now_iso())
    .bind(suggestion_id)
    .bind(user_id)
    .execute(&state.db)
    .await?;

    Ok(json!({ "status": "accepted", "book_id": book_id }))
}

pub async fn accept_suggestion(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(id): Path<String>,
    Json(body): Json<AcceptSuggestionBody>,
) -> AppResult<Json<Value>> {
    Ok(Json(accept_suggestion_in_db(&state, user.id, &id, body).await?))
}

pub async fn dismiss_suggestion(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(id): Path<String>,
) -> AppResult<StatusCode> {
    let res = sqlx::query(
        "UPDATE book_suggestions SET status = 'dismissed', resolved_at = ?
         WHERE id = ? AND target_user_id = ?",
    )
    .bind(now_iso())
    .bind(&id)
    .bind(user.id)
    .execute(&state.db)
    .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    Ok(StatusCode::NO_CONTENT)
}

pub async fn delete_suggestion(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(id): Path<String>,
) -> AppResult<StatusCode> {
    let res = sqlx::query("DELETE FROM book_suggestions WHERE id = ? AND target_user_id = ?")
        .bind(&id)
        .bind(user.id)
        .execute(&state.db)
        .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    Ok(StatusCode::NO_CONTENT)
}
