//! Ein offline gemerkter Auftrag kommt vielleicht zweimal an, weil nur die Antwort verloren ging. Trägt er die Kopfzeile
//! `X-Kit-Once`, führt der Server ihn trotzdem nur einmal aus. Gegenstück: `outbox.js`.

use axum::{
    extract::{Request, State},
    http::Method,
    middleware::Next,
    response::{IntoResponse, Response},
    Json,
};
use serde_json::json;

use crate::{AppError, AppResult, CurrentUser, Kit};

/// So lange gilt ein Auftrag als „läuft noch“, danach als abgestürzt.
const RUNNING_SECONDS: i64 = 120;

pub(crate) async fn once(State(kit): State<Kit>, user: CurrentUser, req: Request, next: Next) -> AppResult<Response> {
    let key = req.headers().get("x-kit-once").and_then(|v| v.to_str().ok()).map(str::to_string);
    let Some(key) = key.filter(|_| !matches!(*req.method(), Method::GET | Method::HEAD | Method::OPTIONS)) else {
        return Ok(next.run(req).await);
    };
    if !(16..=64).contains(&key.len()) {
        return Err(AppError::bad("X-Kit-Once ist ungültig."));
    }
    let fresh = sqlx::query(
        "INSERT INTO kit_once (user_id, key) VALUES (?1, ?2)
         ON CONFLICT(user_id, key) DO UPDATE SET at = unixepoch() WHERE done = 0 AND at < unixepoch() - ?3",
    )
    .bind(user.id)
    .bind(&key)
    .bind(RUNNING_SECONDS)
    .execute(&kit.db)
    .await?
    .rows_affected();
    if fresh == 0 {
        let done: Option<bool> = sqlx::query_scalar("SELECT done FROM kit_once WHERE user_id = ? AND key = ?").bind(user.id).bind(&key).fetch_optional(&kit.db).await?;
        if done == Some(true) {
            return Ok(Json(json!({ "repeated": true })).into_response());
        }
        return Err(AppError::TooMany("Der Auftrag läuft gerade noch.".into()));
    }
    // Als eigene Aufgabe: Bricht die Verbindung ab, läuft der Auftrag trotzdem zu Ende und wird richtig vermerkt.
    tokio::spawn(async move {
        let resp = next.run(req).await;
        let sql = if resp.status().is_success() { "UPDATE kit_once SET done = 1 WHERE user_id = ? AND key = ?" } else { "DELETE FROM kit_once WHERE user_id = ? AND key = ?" };
        sqlx::query(sql).bind(user.id).bind(&key).execute(&kit.db).await?;
        Ok(resp)
    })
    .await?
}
