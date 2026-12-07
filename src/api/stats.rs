use axum::{
    extract::{Extension, Query, State},
    Json,
};
use serde::Deserialize;

use crate::{
    auth::CurrentUser,
    error::{AppError, AppResult},
    state::AppState,
    stats::{self, PageMode, StatsResponse},
};

#[derive(Deserialize)]
pub struct StatsQuery {
    year: Option<String>,
    mode: Option<String>,
}

pub async fn get_stats(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Query(q): Query<StatsQuery>,
) -> AppResult<Json<StatsResponse>> {
    let year = match q.year.as_deref().map(str::trim) {
        None | Some("") | Some("all") => None,
        Some(raw) => {
            let y: i32 = raw.parse().map_err(|_| AppError::bad("Ungültiges Jahr."))?;
            Some(y)
        }
    };
    let mode = match q.mode.as_deref() {
        Some("spread") => PageMode::Spread,
        _ => PageMode::Finished,
    };
    Ok(Json(stats::compute(&state.db, user.id, year, mode).await?))
}

pub async fn enrich_continents(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
) -> AppResult<Json<stats::EnrichContinentsReport>> {
    Ok(Json(
        stats::enrich_author_continents(&state.http, &state.db, user.id).await?,
    ))
}
