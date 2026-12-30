//! Konto und Verwaltung für die Einstellungsseite: `GET /api/me`, Stand der Einrichtung, Konto löschen, dazu die
//! Sicherungen aus `backup.rs`.

use std::{future::Future, pin::Pin, sync::Arc};

use axum::{extract::State, http::StatusCode, routing::{delete, get, put}, Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::AssertSqlSafe;

use crate::{backup, begin_write, AppError, AppResult, AuthMode, CurrentUser, Kit};

impl Kit {
    /// Erste Zeile jedes Handlers der Verwaltung. Die Oberfläche blendet die Seite nur aus.
    pub fn require_admin(&self, user: &CurrentUser) -> AppResult<()> {
        if self.config.is_admin(&user.username) {
            return Ok(());
        }
        Err(AppError::Forbidden("Das darf nur der Admin.".into()))
    }
}

/// Mit `.merge(account_routes(kit.clone(), env!("CARGO_PKG_VERSION")))` zu den Routen der App nehmen.
/// Bringt eine App ein eigenes `/me` mit, lässt sie das hier weg und liefert dieselben Felder.
pub fn account_routes(kit: Kit, version: &'static str) -> Router {
    Router::new()
        .route("/me", get(move |State(kit): State<Kit>, user: CurrentUser| async move { me(&kit, &user, version).await }))
        .route("/me/progress", put(progress))
        .with_state(kit.clone())
        .merge(backup::routes(kit))
}

async fn me(kit: &Kit, user: &CurrentUser, version: &str) -> AppResult<Json<Value>> {
    let known: Option<(String, bool)> = sqlx::query_as("SELECT setup, tour FROM kit_progress WHERE user_id = ?").bind(user.id).fetch_optional(&kit.db).await?;
    let (setup, tour) = known.unwrap_or_else(|| ("offen".into(), false));
    Ok(Json(json!({
        "username": user.username,
        "display_name": user.display_name,
        "auth_mode": if kit.config.auth_mode == AuthMode::None { "none" } else { "authelia" },
        "is_admin": kit.config.is_admin(&user.username),
        "version": version,
        "logout_url": kit.config.logout_url,
        "setup": setup,
        "tour": tour,
    })))
}

#[derive(Deserialize)]
struct Progress {
    setup: Option<String>,
    tour: Option<bool>,
}

/// Einrichtung und Tour gelten für den Nutzer, nicht für das Gerät. Fehlende Felder bleiben, wie sie sind.
async fn progress(State(kit): State<Kit>, user: CurrentUser, Json(input): Json<Progress>) -> AppResult<StatusCode> {
    if input.setup.as_deref().is_some_and(|s| !["offen", "fertig", "uebersprungen"].contains(&s)) {
        return Err(AppError::bad("Diesen Stand gibt es nicht."));
    }
    sqlx::query(
        "INSERT INTO kit_progress (user_id, setup, tour) VALUES (?1, COALESCE(?2, 'offen'), COALESCE(?3, 0))
         ON CONFLICT(user_id) DO UPDATE SET setup = COALESCE(?2, setup), tour = COALESCE(?3, tour)",
    )
    .bind(user.id)
    .bind(input.setup)
    .bind(input.tour)
    .execute(&kit.db)
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

type Before = Arc<dyn Fn(Kit, CurrentUser) -> Pin<Box<dyn Future<Output = AppResult<()>> + Send>> + Send + Sync>;

/// `DELETE /api/me` löscht den Nutzer und alles, was mit `ON DELETE CASCADE` an ihm hängt.
///
/// `before` läuft vorher und räumt auf, was außerhalb der Datenbank liegt, z. B. Termine in einem Kalender. Ein Fehler
/// darin bricht das Löschen ab. Gibt es nichts zu tun: `|_, _| async { Ok(()) }`.
pub fn delete_account_routes<F, Fut>(kit: Kit, before: F) -> Router
where
    F: Fn(Kit, CurrentUser) -> Fut + Send + Sync + 'static,
    Fut: Future<Output = AppResult<()>> + Send + 'static,
{
    let before: Before = Arc::new(move |kit, user| Box::pin(before(kit, user)));
    Router::new().route("/me", delete(remove)).with_state((kit, before))
}

#[derive(Deserialize)]
struct Confirm {
    /// Der eigene Benutzername, damit kein versehentlicher Aufruf löscht.
    username: String,
}

async fn remove(State((kit, before)): State<(Kit, Before)>, user: CurrentUser, Json(input): Json<Confirm>) -> AppResult<StatusCode> {
    if input.username.trim() != user.username {
        return Err(AppError::bad("Der Benutzername stimmt nicht."));
    }
    before(kit.clone(), user.clone()).await?;

    let mut tx = begin_write(&kit.db).await?;
    sqlx::query("DELETE FROM users WHERE id = ?").bind(user.id).execute(&mut *tx).await?;
    // Fehlt einer Tabelle der Verweis auf users, bliebe etwas übrig. Dann lieber gar nicht löschen, als es zu behaupten.
    let tables: Vec<String> = sqlx::query_scalar(
        "SELECT m.name FROM sqlite_master m JOIN pragma_table_info(m.name) c WHERE m.type = 'table' AND c.name = 'user_id'",
    )
    .fetch_all(&mut *tx)
    .await?;
    for table in tables {
        let sql = format!("SELECT EXISTS(SELECT 1 FROM \"{}\" WHERE user_id = ?)", table.replace('"', "\"\""));
        if sqlx::query_scalar::<_, bool>(AssertSqlSafe(sql)).bind(user.id).fetch_one(&mut *tx).await? {
            return Err(anyhow::anyhow!("Konto nicht gelöscht: Der Tabelle {table} fehlt ON DELETE CASCADE auf users(id)").into());
        }
    }
    tx.commit().await?;
    kit.users.write().await.remove(&user.username);
    tracing::info!(user = user.username, "account deleted");
    Ok(StatusCode::NO_CONTENT)
}
