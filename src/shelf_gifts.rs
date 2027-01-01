//! Geschenke auf dem geteilten Wunschregal: Besucher reservieren ein Buch, der Besitzer erfährt nur die Anzahl.
//!
//! Es sind dieselben Reservierungen wie auf der öffentlichen Wunschliste (`public/wishlist.rs`), nur gilt hier der Link
//! des Regals statt der Freigabe im Profil.

use std::net::SocketAddr;

use axum::{
    extract::{ConnectInfo, Path, State},
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::SqlitePool;

use crate::{
    error::{AppError, AppResult},
    net::client_ip,
    shelf_shares::{public_shelf, resolve},
    state::AppState,
    util::{new_id, now_iso},
};

/// `what` des Wunschregals.
pub const WISHES: &str = "wunschliste";
const MAX_REQUESTS: usize = 20;
const WINDOW: std::time::Duration = std::time::Duration::from_secs(600);

/// Wie viele Wünsche gerade reserviert sind, ohne zu sagen, welche.
pub async fn count(db: &SqlitePool, user: i64, books: &[&str]) -> AppResult<usize> {
    let reserved: Vec<String> = sqlx::query_scalar("SELECT book_id FROM wishlist_reservations WHERE owner_user_id = ?").bind(user).fetch_all(db).await?;
    Ok(reserved.iter().filter(|id| books.contains(&id.as_str())).count())
}

/// Besitzer, wenn der Link zum Wunschregal gehört.
async fn owner(state: &AppState, token: &str) -> AppResult<i64> {
    let (user, what) = resolve(&state.db, token).await?;
    if what == WISHES { Ok(user) } else { Err(AppError::NotFound) }
}

pub async fn list_handler(State(state): State<AppState>, Path(token): Path<String>) -> AppResult<Response> {
    let user = owner(&state, &token).await?;
    let on_shelf = public_shelf(&state.db, &token).await?.ids();
    let mut reserved: Vec<String> = sqlx::query_scalar("SELECT book_id FROM wishlist_reservations WHERE owner_user_id = ?").bind(user).fetch_all(&state.db).await?;
    reserved.retain(|id| on_shelf.contains(id));
    Ok(([(header::CACHE_CONTROL, "private, no-store")], Json(json!({ "reserved": reserved }))).into_response())
}

#[derive(Deserialize)]
pub struct Gift {
    id: String,
}

pub async fn reserve_handler(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Path(token): Path<String>,
    headers: HeaderMap,
    Json(gift): Json<Gift>,
) -> AppResult<Json<Value>> {
    let user = owner(&state, &token).await?;
    state.check_rate_limit_bucket(&format!("wlreserve:{}", client_ip(&state, &headers, peer)), MAX_REQUESTS, WINDOW).await?;
    if !public_shelf(&state.db, &token).await?.ids().contains(&gift.id) {
        return Err(AppError::NotFound);
    }
    let cancel = new_id();
    let done = sqlx::query(
        "INSERT INTO wishlist_reservations (id, owner_user_id, book_id, cancel_token, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (owner_user_id, book_id) DO NOTHING",
    )
    .bind(new_id())
    .bind(user)
    .bind(&gift.id)
    .bind(&cancel)
    .bind(now_iso())
    .execute(&state.db)
    .await?;
    if done.rows_affected() == 0 {
        return Err(AppError::bad("Da war jemand schneller. Das Buch ist schon reserviert."));
    }
    Ok(Json(json!({ "token": cancel })))
}

#[derive(Deserialize)]
pub struct Undo {
    id: String,
    token: String,
}

/// Nur mit dem Code, den das Gerät beim Reservieren bekommen hat.
pub async fn undo_handler(State(state): State<AppState>, Path(token): Path<String>, Json(undo): Json<Undo>) -> AppResult<StatusCode> {
    let user = owner(&state, &token).await?;
    let done = sqlx::query("DELETE FROM wishlist_reservations WHERE owner_user_id = ? AND book_id = ? AND cancel_token = ?")
        .bind(user)
        .bind(&undo.id)
        .bind(&undo.token)
        .execute(&state.db)
        .await?;
    if done.rows_affected() == 0 { Err(AppError::bad("Diese Reservierung gibt es nicht mehr.")) } else { Ok(StatusCode::NO_CONTENT) }
}
