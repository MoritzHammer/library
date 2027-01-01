//! Empfehlungen zu einem geteilten Regal: Besucher schlagen ohne Anmeldung etwas vor, der Besitzer sieht es unter „Regale teilen“.
//!
//! Ob ein Link Empfehlungen annimmt, steht in `kit_share_options`. Fehlt die Zeile, nimmt er keine an: So öffnet sich
//! ein Link, der schon verschickt ist, nicht von selbst für Fremde.

use std::time::Duration;

use axum::{extract::{Path, State}, http::StatusCode, routing::{delete, get, post}, Extension, Json, Router};
use serde::{Deserialize, Serialize};

use crate::{ext::Sender, limit::Limit, secrets::fingerprint, AppError, AppResult, CurrentUser, Shares};

const SENT: Limit = Limit { name: "regal-empfehlung", max: 5, window: Duration::from_secs(3600) };
/// Je Nutzer. Danach nimmt die Seite erst wieder etwas an, wenn er aufgeräumt hat.
const MAX_OPEN: i64 = 200;

pub(crate) fn routes() -> Router<Shares> {
    Router::new().route("/shares/tipps", get(list)).route("/shares/tipps/{id}", delete(done))
}

pub(crate) fn links() -> Router<Shares> {
    Router::new().route("/regal/{token}/vorschlag", post(submit))
}

#[derive(Deserialize)]
struct Tip {
    title: String,
    /// Autor, nur bei Büchern.
    #[serde(default)]
    by: String,
    name: String,
    #[serde(default)]
    message: String,
    /// Sieht kein Mensch. Ist das Feld gefüllt, schreibt ein Programm.
    #[serde(default)]
    website: String,
}

/// Eine Zeile ohne Steuerzeichen und höchstens `max` Zeichen lang.
fn line(raw: &str, max: usize) -> String {
    raw.split_whitespace().collect::<Vec<_>>().join(" ").chars().filter(|c| !c.is_control()).take(max).collect()
}

async fn submit(State(shares): State<Shares>, Extension(Sender(ip)): Extension<Sender>, Path(token): Path<String>, Json(tip): Json<Tip>) -> AppResult<StatusCode> {
    let db = &shares.kit.db;
    let user: i64 = sqlx::query_scalar("SELECT s.user_id FROM kit_shares s JOIN kit_share_options o ON o.share_id = s.id WHERE s.hash = ? AND o.tips = 1")
        .bind(fingerprint(&token))
        .fetch_optional(db)
        .await?
        .ok_or(AppError::NotFound)?;
    shares.kit.limiter.hit(SENT, Some(ip))?;
    let (mut title, by, name, message) = (line(&tip.title, 200), line(&tip.by, 160), line(&tip.name, 80), line(&tip.message, 500));
    if title.is_empty() || name.is_empty() {
        return Err(AppError::bad("Bitte gib einen Titel und deinen Namen an."));
    }
    // Ein Programm soll nicht merken, dass es aufgefallen ist.
    if !tip.website.trim().is_empty() {
        return Ok(StatusCode::NO_CONTENT);
    }
    if !by.is_empty() {
        title = format!("{title}, {by}");
    }
    let added = sqlx::query(
        "INSERT INTO kit_share_tips (user_id, title, name, message) SELECT ?1, ?2, ?3, ?4
         WHERE (SELECT COUNT(*) FROM kit_share_tips WHERE user_id = ?1) < ?5",
    )
    .bind(user)
    .bind(title)
    .bind(name)
    .bind(message)
    .bind(MAX_OPEN)
    .execute(db)
    .await?;
    if added.rows_affected() == 0 { Err(AppError::bad("Gerade sind zu viele Empfehlungen offen. Versuch es später noch einmal.")) } else { Ok(StatusCode::NO_CONTENT) }
}

#[derive(Serialize, sqlx::FromRow)]
struct Row {
    id: i64,
    title: String,
    name: String,
    message: String,
    created_at: i64,
}

async fn list(State(shares): State<Shares>, user: CurrentUser) -> AppResult<Json<Vec<Row>>> {
    Ok(Json(sqlx::query_as("SELECT id, title, name, message, created_at FROM kit_share_tips WHERE user_id = ? ORDER BY id DESC").bind(user.id).fetch_all(&shares.kit.db).await?))
}

async fn done(State(shares): State<Shares>, user: CurrentUser, Path(id): Path<i64>) -> AppResult<StatusCode> {
    let gone = sqlx::query("DELETE FROM kit_share_tips WHERE id = ? AND user_id = ?").bind(id).bind(user.id).execute(&shares.kit.db).await?;
    if gone.rows_affected() == 0 { Err(AppError::NotFound) } else { Ok(StatusCode::NO_CONTENT) }
}
