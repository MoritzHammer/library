use std::net::SocketAddr;

use axum::{
    extract::{ConnectInfo, Extension, Path, Query, State},
    http::{HeaderMap, StatusCode},
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    auth::CurrentUser,
    error::{AppError, AppResult},
    state::AppState,
    util::{clean, new_id, now_iso},
};

use super::*;

#[derive(Debug, Deserialize, Default)]
pub struct ReserveWishlistInput {
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub note: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct CancelReserveQuery {
    pub token: String,
}

/// Public visitor reserves a wishlist book as "Already bought / gift" without spoiling the owner.
pub async fn reserve_wishlist_book(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Path((username, book_id)): Path<(String, String)>,
    Json(input): Json<ReserveWishlistInput>,
) -> AppResult<(StatusCode, Json<Value>)> {
    let ip = client_ip_key(&state, &headers, peer);
    check_rate_limit_bucket(&state, &format!("wlreserve:{ip}"), 15).await?;

    let user: UserRow = sqlx::query_as(
        "SELECT id, username, display_name, public_profile, public_reading, public_wishlist, accept_suggestions
         FROM users WHERE username = ? COLLATE NOCASE",
    )
    .bind(username.trim())
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;

    if !user.public_wishlist {
        return Err(AppError::NotFound);
    }

    // Verify book is actually on the user's non-private public wishlist.
    let (_, _, wishlist) = partition_user_catalog(&state.db, user.id).await?;
    let Some(target) = wishlist.into_iter().find(|b| b.id == book_id) else {
        return Err(AppError::NotFound);
    };
    if target.wishlist_reserved {
        return Err(AppError::bad("Dieses Buch wurde bereits als Geschenk reserviert."));
    }

    let id = new_id();
    let cancel_token = new_id();
    let name = clean(input.name).map(|s| s.chars().take(80).collect::<String>());
    let note = clean(input.note).map(|s| s.chars().take(300).collect::<String>());
    let now = now_iso();

    sqlx::query(
        "INSERT INTO wishlist_reservations (id, owner_user_id, book_id, reserved_by_name, note, cancel_token, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(user.id)
    .bind(&book_id)
    .bind(&name)
    .bind(&note)
    .bind(&cancel_token)
    .bind(&now)
    .execute(&state.db)
    .await
    .map_err(|_| AppError::bad("Dieses Buch wurde bereits als Geschenk reserviert."))?;

    Ok((
        StatusCode::CREATED,
        Json(json!({
            "reserved": true,
            "book_id": book_id,
            "cancel_token": cancel_token,
        })),
    ))
}

/// Visitor can undo their own reservation using the cancel_token saved in their browser.
pub async fn cancel_wishlist_reservation(
    State(state): State<AppState>,
    Path((username, book_id)): Path<(String, String)>,
    Query(q): Query<CancelReserveQuery>,
) -> AppResult<StatusCode> {
    let owner_id: Option<i64> = sqlx::query_scalar(
        "SELECT id FROM users WHERE username = ? COLLATE NOCASE",
    )
    .bind(username.trim())
    .fetch_optional(&state.db)
    .await?;
    let Some(uid) = owner_id else {
        return Err(AppError::NotFound);
    };
    let res = sqlx::query(
        "DELETE FROM wishlist_reservations WHERE owner_user_id = ? AND book_id = ? AND cancel_token = ?",
    )
    .bind(uid)
    .bind(&book_id)
    .bind(q.token.trim())
    .execute(&state.db)
    .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::bad("Reservierung konnte nicht aufgehoben werden (ungültiger Code)."));
    }
    Ok(StatusCode::NO_CONTENT)
}

/// Owner can reset all old gift reservations (e.g. after birthday/Christmas) without ever revealing who reserved what.
pub async fn clear_my_wishlist_reservations(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
) -> AppResult<Json<Value>> {
    let res = sqlx::query("DELETE FROM wishlist_reservations WHERE owner_user_id = ?")
        .bind(user.id)
        .execute(&state.db)
        .await?;
    Ok(Json(json!({ "cleared": res.rows_affected() })))
}
