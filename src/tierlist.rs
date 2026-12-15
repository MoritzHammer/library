//! Gespeicherte Tierliste (Rank-Namen und manuelle Reihenfolge) pro Nutzer.

use axum::{extract::{Extension, Query, State}, Json};
use serde::{Deserialize, Serialize};

use crate::{auth::CurrentUser, error::{AppError, AppResult}, state::AppState};

const TIERS: usize = 6;

#[derive(Deserialize)]
pub struct YearQuery {
    #[serde(default)]
    pub year: i64,
}

#[derive(Serialize, Deserialize)]
pub struct Tierlist {
    #[serde(default)]
    pub year: i64,
    pub names: Vec<String>,
    pub layout: Vec<Vec<String>>,
    #[serde(default)]
    pub removed: Vec<String>,
}

pub async fn get_tierlist(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Query(q): Query<YearQuery>,
) -> AppResult<Json<Option<Tierlist>>> {
    let row: Option<(String, String, String)> =
        sqlx::query_as("SELECT names, layout, removed FROM tierlists WHERE user_id = ? AND year = ?")
            .bind(user.id)
            .bind(q.year)
            .fetch_optional(&state.db)
            .await?;
    let parsed = row.and_then(|(n, l, r)| {
        Some(Tierlist {
            year: q.year,
            names: serde_json::from_str(&n).ok()?,
            layout: serde_json::from_str(&l).ok()?,
            removed: serde_json::from_str(&r).unwrap_or_default(),
        })
    });
    Ok(Json(parsed))
}

pub async fn put_tierlist(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Json(input): Json<Tierlist>,
) -> AppResult<Json<Tierlist>> {
    if input.names.len() != TIERS || input.layout.len() != TIERS {
        return Err(AppError::bad("Tierliste braucht genau 6 Ranks."));
    }
    let names: Vec<String> = input
        .names
        .iter()
        .map(|n| n.trim().chars().take(30).collect())
        .collect();
    if input.layout.iter().map(Vec::len).sum::<usize>() + input.removed.len() > 20_000 {
        return Err(AppError::bad("Zu viele Einträge."));
    }
    sqlx::query(
        "INSERT INTO tierlists (user_id, year, names, layout, removed, updated_at) VALUES (?, ?, ?, ?, ?, datetime('now'))
         ON CONFLICT(user_id, year) DO UPDATE SET names = excluded.names, layout = excluded.layout, removed = excluded.removed, updated_at = excluded.updated_at",
    )
    .bind(user.id)
    .bind(input.year)
    .bind(serde_json::to_string(&names).map_err(|e| AppError::Internal(e.into()))?)
    .bind(serde_json::to_string(&input.layout).map_err(|e| AppError::Internal(e.into()))?)
    .bind(serde_json::to_string(&input.removed).map_err(|e| AppError::Internal(e.into()))?)
    .execute(&state.db)
    .await?;
    Ok(Json(Tierlist { year: input.year, names, layout: input.layout, removed: input.removed }))
}
